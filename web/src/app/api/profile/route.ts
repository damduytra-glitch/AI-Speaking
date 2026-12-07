import { jsonResponse, PROFILE_SELECT_FIELDS, requireActiveUser } from '@/lib/server/auth';
import { dbQueryOne } from '@/lib/server/db';
import type { Profile } from '@/lib/types';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { allowInactiveSelf: true });
  if (!auth.ok) return auth.response;
  return jsonResponse(200, { profile: auth.user });
}

export async function PATCH(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { allowInactiveSelf: true });
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const targetUserId =
    auth.user.role === 'admin' && typeof body.user_id === 'string' && body.user_id.trim()
      ? body.user_id.trim()
      : auth.user.id;

  const setClauses: string[] = [];
  const params: unknown[] = [targetUserId];

  const pushUpdate = (col: string, val: unknown) => {
    params.push(val);
    setClauses.push(`${col} = $${params.length}`);
  };

  if (typeof body.full_name === 'string' && body.full_name.trim()) {
    pushUpdate('full_name', body.full_name.trim());
  }
  if (body.phone !== undefined) {
    pushUpdate('phone', typeof body.phone === 'string' ? body.phone.trim() || null : null);
  }
  if (body.voice_sample_url !== undefined) {
    pushUpdate('voice_sample_url', typeof body.voice_sample_url === 'string' ? body.voice_sample_url : null);
  }
  if (body.voice_embeddings !== undefined) {
    pushUpdate('voice_embeddings', JSON.stringify(body.voice_embeddings));
  }
  if (typeof body.voice_enrolled === 'boolean') {
    pushUpdate('voice_enrolled', body.voice_enrolled);
  }

  if (setClauses.length === 0) {
    return jsonResponse(200, { profile: auth.user });
  }

  const updated = await dbQueryOne<Profile>(
    `UPDATE public.profiles
     SET ${setClauses.join(', ')}
     WHERE id = $1
     RETURNING ${PROFILE_SELECT_FIELDS}`,
    params,
  );
  if (!updated) {
    return jsonResponse(404, { error: 'Không tìm thấy hồ sơ tài khoản.' });
  }
  return jsonResponse(200, { profile: updated });
}
