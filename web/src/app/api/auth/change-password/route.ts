import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQueryOne } from '@/lib/server/db';

export const runtime = 'nodejs';

export async function POST(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { allowInactiveSelf: false });
  if (!auth.ok) return auth.response;

  let body: { current_password?: string; new_password?: string };
  try {
    body = (await req.json()) as { current_password?: string; new_password?: string };
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const currentPassword = String(body.current_password || '');
  const newPassword = String(body.new_password || '');

  if (!currentPassword) {
    return jsonResponse(400, { error: 'Vui lòng nhập mật khẩu hiện tại.' });
  }
  if (newPassword.length < 6) {
    return jsonResponse(400, { error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
  }
  if (newPassword === currentPassword) {
    return jsonResponse(400, { error: 'Mật khẩu mới phải khác mật khẩu hiện tại.' });
  }

  const check = await dbQueryOne<{ pw_match: boolean }>(
    `SELECT (password_hash = crypt($2, password_hash)) AS pw_match
     FROM public.user_credentials
     WHERE user_id = $1
     LIMIT 1`,
    [auth.user.id, currentPassword],
  );
  if (!check?.pw_match) {
    return jsonResponse(400, { error: 'Mật khẩu hiện tại không chính xác.' });
  }

  await dbQueryOne(
    `UPDATE public.user_credentials
     SET password_hash = crypt($2, gen_salt('bf', 10)),
         updated_at = timezone('utc'::text, now())
     WHERE user_id = $1`,
    [auth.user.id, newPassword],
  );

  return jsonResponse(200, { success: true });
}
