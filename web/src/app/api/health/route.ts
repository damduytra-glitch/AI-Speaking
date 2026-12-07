import { dbQueryOne, ensureAdminSeeded } from '@/lib/server/db';

export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  let dbStatus = 'disconnected';
  try {
    await dbQueryOne('SELECT 1 AS ok');
    await ensureAdminSeeded();
    dbStatus = 'connected';
  } catch (err) {
    return Response.json(
      {
        status: 'degraded',
        service: 'speakai-web',
        db: dbStatus,
        error: err instanceof Error ? err.message : 'Database connection error',
        timestamp: new Date().toISOString(),
      },
      { status: 503 },
    );
  }

  return Response.json(
    {
      status: 'ok',
      service: 'speakai-web',
      db: dbStatus,
      timestamp: new Date().toISOString(),
    },
    { status: 200 },
  );
}
