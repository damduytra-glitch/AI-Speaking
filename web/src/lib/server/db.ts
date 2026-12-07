import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { getServerEnv } from './env';

declare global {
  var __speakaiPgPool: Pool | undefined;
  var __speakaiAdminSeedPromise: Promise<void> | undefined;
}

export function getPool(): Pool {
  if (!globalThis.__speakaiPgPool) {
    const env = getServerEnv();
    const maxConn = Math.max(5, Number(env.PG_POOL_MAX || 20) || 20);
    const stmtTimeout = Math.max(1000, Number(env.PG_STATEMENT_TIMEOUT_MS || 30000) || 30000);
    globalThis.__speakaiPgPool = new Pool({
      connectionString: env.DATABASE_URL,
      max: maxConn,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      statement_timeout: stmtTimeout,
      idle_in_transaction_session_timeout: 30000,
    });
  }
  return globalThis.__speakaiPgPool;
}

export async function dbQuery<T extends QueryResultRow = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<{ rows: T[]; rowCount: number }> {
  const pool = getPool();
  const res = await pool.query<T>(text, params);
  return { rows: res.rows, rowCount: res.rowCount || 0 };
}

export async function dbQueryOne<T extends QueryResultRow = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  const res = await dbQuery<T>(text, params);
  return res.rows[0] || null;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function withBypassTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('app.bypass_session_lock', 'true', true)");
    return fn(client);
  });
}

export async function ensureAdminSeeded(): Promise<void> {
  if (globalThis.__speakaiAdminSeedPromise) {
    return globalThis.__speakaiAdminSeedPromise;
  }

  const run = async () => {
    const env = getServerEnv();
    const adminEmail = String(env.ADMIN_EMAIL || 'admin@speakai.local').trim().toLowerCase();
    const adminPassword = String(env.ADMIN_PASSWORD || 'Admin@123456');
    const adminName = String(env.ADMIN_NAME || 'Quản trị viên Hệ thống').trim();

    await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(94827163)');

      const countRes = await client.query<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM public.profiles WHERE role = 'admin' AND status = 'active'",
      );
      const adminCount = Number(countRes.rows[0]?.cnt || 0);
      if (adminCount > 0) return;

      const existing = await client.query<{ id: string }>(
        'SELECT id FROM public.profiles WHERE lower(email) = lower($1) LIMIT 1',
        [adminEmail],
      );

      let adminId = existing.rows[0]?.id;
      if (!adminId) {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.profiles (role, status, full_name, email, voice_enrolled)
           VALUES ('admin', 'active', $1, $2, false)
           RETURNING id`,
          [adminName, adminEmail],
        );
        adminId = ins.rows[0].id;
      } else {
        await client.query(
          "UPDATE public.profiles SET role = 'admin', status = 'active', full_name = $2 WHERE id = $1",
          [adminId, adminName],
        );
      }

      await client.query(
        `INSERT INTO public.user_credentials (user_id, password_hash)
         VALUES ($1, crypt($2, gen_salt('bf', 10)))
         ON CONFLICT (user_id) DO UPDATE
           SET password_hash = EXCLUDED.password_hash,
               updated_at = timezone('utc'::text, now())`,
        [adminId, adminPassword],
      );
    });
  };

  globalThis.__speakaiAdminSeedPromise = run().catch((err) => {
    globalThis.__speakaiAdminSeedPromise = undefined;
    throw err;
  });

  return globalThis.__speakaiAdminSeedPromise;
}

export function formatPgError(err: unknown): string {
  if (!err) return 'Lỗi cơ sở dữ liệu.';
  const e = err as { code?: string; message?: string; detail?: string; constraint?: string };
  if (e.code === '23505') {
    if (String(e.constraint || e.detail || '').toLowerCase().includes('email')) {
      return 'Email này đã được sử dụng cho một tài khoản khác.';
    }
    if (String(e.constraint || e.detail || '').toLowerCase().includes('student_code')) {
      return 'Mã học viên này đã tồn tại trong hệ thống.';
    }
    if (String(e.constraint || e.detail || '').toLowerCase().includes('classes_code')) {
      return 'Mã lớp học này đã tồn tại.';
    }
    return 'Dữ liệu bị trùng lặp trong hệ thống.';
  }
  return e.message || 'Lỗi xử lý cơ sở dữ liệu.';
}
