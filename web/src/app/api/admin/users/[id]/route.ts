import { jsonResponse, PROFILE_SELECT_FIELDS, requireActiveUser } from '@/lib/server/auth';
import { dbQueryOne, formatPgError, withTransaction } from '@/lib/server/db';
import { isUuid } from '@/lib/server/rbac';
import type { Profile } from '@/lib/types';

export const runtime = 'nodejs';

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['admin'] });
  if (!auth.ok) return auth.response;

  const { id: userId } = await context.params;
  if (!isUuid(userId)) {
    return jsonResponse(400, { error: 'ID tài khoản không hợp lệ.' });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  try {
    // Mode A: Role / Status update (`admin_update_user`)
    if (body.action === 'role_status' || (body.role !== undefined && body.status !== undefined)) {
      const role = String(body.role || '').trim();
      const status = String(body.status || '').trim();
      const teacherId = typeof body.teacher_id === 'string' && body.teacher_id.trim() ? body.teacher_id.trim() : null;

      if (!['admin', 'teacher', 'student'].includes(role)) {
        return jsonResponse(400, { error: `Vai trò không hợp lệ: ${role}` });
      }
      if (!['pending', 'active', 'suspended'].includes(status)) {
        return jsonResponse(400, { error: `Trạng thái không hợp lệ: ${status}` });
      }

      const target = await dbQueryOne<Profile>(
        `SELECT ${PROFILE_SELECT_FIELDS} FROM public.profiles WHERE id = $1 LIMIT 1`,
        [userId],
      );
      if (!target) {
        return jsonResponse(404, { error: 'Không tìm thấy người dùng.' });
      }
      if (userId === auth.user.id && (role !== 'admin' || status !== 'active')) {
        return jsonResponse(400, { error: 'Không thể tự hạ quyền hoặc tự khóa tài khoản Admin đang đăng nhập.' });
      }
      if (target.role === 'admin' && target.status === 'active' && (role !== 'admin' || status !== 'active')) {
        const cntRow = await dbQueryOne<{ cnt: string }>(
          "SELECT count(*)::text AS cnt FROM public.profiles WHERE role = 'admin' AND status = 'active' AND id <> $1",
          [userId],
        );
        if (Number(cntRow?.cnt || 0) < 1) {
          return jsonResponse(400, { error: 'Hệ thống phải có ít nhất 1 Quản trị viên đang hoạt động.' });
        }
      }

      let finalTeacherId: string | null = null;
      if (role === 'student' && teacherId) {
        const tRow = await dbQueryOne<{ id: string }>(
          "SELECT id FROM public.profiles WHERE id = $1 AND role = 'teacher' AND status = 'active' LIMIT 1",
          [teacherId],
        );
        if (!tRow) {
          return jsonResponse(400, { error: 'Giáo viên phụ trách được chọn không hợp lệ hoặc chưa kích hoạt.' });
        }
        finalTeacherId = teacherId;
      }

      const updated = await dbQueryOne<{ id: string; role: string; status: string; teacher_id: string | null }>(
        `UPDATE public.profiles
         SET role = $2, status = $3, teacher_id = $4
         WHERE id = $1
         RETURNING id, role, status, teacher_id`,
        [userId, role, status, finalTeacherId],
      );
      return jsonResponse(200, updated);
    }

    // Mode B: Student enrollment profile metadata update
    const setClauses: string[] = [];
    const params: unknown[] = [userId];
    const pushField = (col: string, val: unknown) => {
      params.push(val);
      setClauses.push(`${col} = $${params.length}`);
    };

    const allowedKeys = [
      'full_name',
      'phone',
      'student_code',
      'date_of_birth',
      'entry_level',
      'target_band',
      'guardian_name',
      'guardian_phone',
      'enrollment_note',
    ] as const;

    for (const key of allowedKeys) {
      if (key in body) {
        const val = body[key];
        pushField(key, val === '' ? null : val);
      }
    }

    if (setClauses.length === 0) {
      const existing = await dbQueryOne<Profile>(
        `SELECT ${PROFILE_SELECT_FIELDS} FROM public.profiles WHERE id = $1 LIMIT 1`,
        [userId],
      );
      return jsonResponse(200, existing);
    }

    const updated = await dbQueryOne<Profile>(
      `UPDATE public.profiles
       SET ${setClauses.join(', ')}
       WHERE id = $1
       RETURNING ${PROFILE_SELECT_FIELDS}`,
      params,
    );
    if (!updated) {
      return jsonResponse(404, { error: 'Không tìm thấy học viên.' });
    }
    return jsonResponse(200, updated);
  } catch (err) {
    return jsonResponse(400, { error: formatPgError(err) });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['admin'] });
  if (!auth.ok) return auth.response;

  const { id: userId } = await context.params;
  if (!isUuid(userId)) {
    return jsonResponse(400, { error: 'ID tài khoản không hợp lệ.' });
  }
  if (userId === auth.user.id) {
    return jsonResponse(400, { error: 'Không thể tự xóa tài khoản Admin đang đăng nhập.' });
  }

  try {
    await withTransaction(async (client) => {
      const targetRes = await client.query<{ role: string; status: string }>(
        'SELECT role, status FROM public.profiles WHERE id = $1 LIMIT 1',
        [userId],
      );
      const target = targetRes.rows[0];
      if (!target) return;

      if (target.role === 'admin' && target.status === 'active') {
        const cntRes = await client.query<{ cnt: string }>(
          "SELECT count(*)::text AS cnt FROM public.profiles WHERE role = 'admin' AND status = 'active' AND id <> $1",
          [userId],
        );
        if (Number(cntRes.rows[0]?.cnt || 0) < 1) {
          throw new Error('Không thể xóa Quản trị viên cuối cùng của hệ thống.');
        }
      }

      await client.query('DELETE FROM public.assessments WHERE student_id = $1 OR teacher_id = $1', [userId]);
      await client.query('DELETE FROM public.profiles WHERE id = $1', [userId]);
    });
    return jsonResponse(200, { success: true });
  } catch (err) {
    return jsonResponse(400, {
      error: err instanceof Error ? err.message : 'Lỗi xóa tài khoản.',
    });
  }
}
