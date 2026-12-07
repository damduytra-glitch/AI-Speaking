import {
  buildAuthCookieHeader,
  jsonResponse,
  PROFILE_SELECT_FIELDS,
  signJwt,
} from '@/lib/server/auth';
import { dbQueryOne, ensureAdminSeeded } from '@/lib/server/db';
import type { Profile } from '@/lib/types';

export const runtime = 'nodejs';

export async function POST(req: Request): Promise<Response> {
  await ensureAdminSeeded().catch(() => {});

  let body: { email?: string; password?: string };
  try {
    body = (await req.json()) as { email?: string; password?: string };
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu đăng nhập không hợp lệ.' });
  }

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!email || !password) {
    return jsonResponse(400, { error: 'Vui lòng nhập đầy đủ email và mật khẩu.' });
  }

  const row = await dbQueryOne<Profile & { pw_match: boolean }>(
    `SELECT ${PROFILE_SELECT_FIELDS.split(',').map((f) => `p.${f.trim()}`).join(', ')},
            (c.password_hash = crypt($2, c.password_hash)) AS pw_match
     FROM public.profiles p
     JOIN public.user_credentials c ON c.user_id = p.id
     WHERE lower(p.email) = lower($1)
     LIMIT 1`,
    [email, password],
  );

  if (!row || !row.pw_match) {
    return jsonResponse(401, { error: 'Email hoặc mật khẩu không chính xác.' });
  }

  const { pw_match: _ignored, ...profile } = row;
  void _ignored;

  const accessToken = signJwt({
    id: profile.id,
    role: profile.role,
    email: profile.email,
  });

  return jsonResponse(
    200,
    {
      access_token: accessToken,
      user: profile,
    },
    { 'Set-Cookie': buildAuthCookieHeader(accessToken) },
  );
}
