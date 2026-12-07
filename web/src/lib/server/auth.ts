import { createHmac, timingSafeEqual } from 'node:crypto';
import { dbQueryOne, ensureAdminSeeded } from './db';
import { getServerEnv } from './env';
import type { Profile, UserRole } from '@/lib/types';

export const AUTH_COOKIE_NAME = 'speakai_token';
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

export interface JwtPayload {
  sub: string;
  role: UserRole;
  email: string;
  iat: number;
  exp: number;
}

export const PROFILE_SELECT_FIELDS = `
  id, role, status, full_name, email, phone,
  voice_sample_url, voice_embeddings, voice_enrolled,
  teacher_id, student_code, date_of_birth, entry_level,
  target_band, guardian_name, guardian_phone, enrolled_at,
  enrollment_note, created_at
`;

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

export function signJwt(user: Pick<Profile, 'id' | 'role' | 'email'>, ttlSec = TOKEN_TTL_SECONDS): string {
  const env = getServerEnv();
  const secret = String(env.JWT_SECRET || 'speakai_jwt_secret_key_2026_local');
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      role: user.role,
      email: user.email,
      iat: now,
      exp: now + ttlSec,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const sig = base64UrlEncode(createHmac('sha256', secret).update(signingInput).digest());
  return `${signingInput}.${sig}`;
}

export function verifyJwt(token: string): JwtPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const env = getServerEnv();
    const secret = String(env.JWT_SECRET || 'speakai_jwt_secret_key_2026_local');
    const expectedSig = base64UrlEncode(
      createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest(),
    );
    const a = Buffer.from(sigB64, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as JwtPayload;
    if (!payload?.sub) return null;
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp && now > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function extractTokenFromRequest(req: Request): string {
  const authHeader = String(req.headers.get('authorization') || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (match && match[1].trim()) {
    return match[1].trim();
  }

  const cookieHeader = String(req.headers.get('cookie') || '');
  if (!cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const [rawKey, ...rest] = part.split('=');
    if (rawKey?.trim() === AUTH_COOKIE_NAME) {
      return decodeURIComponent(rest.join('=').trim());
    }
  }
  return '';
}

export function buildAuthCookieHeader(token: string, maxAge = TOKEN_TTL_SECONDS): string {
  const env = getServerEnv();
  const secure = env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  return `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function buildClearAuthCookieHeader(): string {
  const env = getServerEnv();
  const secure = env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  return `${AUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export function jsonResponse(status: number, payload: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export async function getAuthenticatedProfile(req: Request): Promise<{
  profile: Profile | null;
  errorStatus?: number;
  errorMessage?: string;
}> {
  const token = extractTokenFromRequest(req);
  if (!token) {
    return { profile: null, errorStatus: 401, errorMessage: 'Phiên đăng nhập chưa được cung cấp.' };
  }
  const claims = verifyJwt(token);
  if (!claims) {
    return { profile: null, errorStatus: 401, errorMessage: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' };
  }

  await ensureAdminSeeded().catch(() => {});

  const profile = await dbQueryOne<Profile>(
    `SELECT ${PROFILE_SELECT_FIELDS} FROM public.profiles WHERE id = $1 LIMIT 1`,
    [claims.sub],
  );
  if (!profile) {
    return { profile: null, errorStatus: 401, errorMessage: 'Tài khoản không tồn tại trong hệ thống.' };
  }
  return { profile };
}

export async function requireActiveUser(
  req: Request,
  options?: { roles?: UserRole[]; allowInactiveSelf?: boolean },
): Promise<{ ok: true; user: Profile; token: string } | { ok: false; response: Response }> {
  const token = extractTokenFromRequest(req);
  const { profile, errorStatus, errorMessage } = await getAuthenticatedProfile(req);
  if (!profile) {
    return {
      ok: false,
      response: jsonResponse(errorStatus || 401, {
        success: false,
        error: errorMessage || 'Vui lòng đăng nhập lại.',
      }),
    };
  }

  if (!options?.allowInactiveSelf && profile.status !== 'active') {
    return {
      ok: false,
      response: jsonResponse(403, {
        success: false,
        error:
          profile.status === 'pending'
            ? 'Tài khoản đang chờ kích hoạt.'
            : 'Tài khoản của bạn hiện đang bị tạm khóa.',
      }),
    };
  }

  if (options?.roles && !options.roles.includes(profile.role)) {
    return {
      ok: false,
      response: jsonResponse(403, {
        success: false,
        error: 'Bạn không có quyền thực hiện thao tác này.',
      }),
    };
  }

  return { ok: true, user: profile, token };
}
