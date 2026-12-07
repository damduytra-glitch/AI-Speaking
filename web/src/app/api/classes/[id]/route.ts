import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import {
  buildClassWorkspaceBundle,
  fetchClassAssignmentsList,
  fetchClassLessonsList,
  fetchClassMembersList,
} from '@/lib/server/classStats';
import { dbQuery, dbQueryOne, formatPgError, withTransaction } from '@/lib/server/db';
import { isClassMember, isClassTeacher, isUuid } from '@/lib/server/rbac';

export const runtime = 'nodejs';

async function requireClassTeacherOrAdmin(
  user: { id: string; role: string },
  classId: string,
): Promise<boolean> {
  if (user.role === 'admin') return true;
  if (user.role !== 'teacher') return false;
  return isClassTeacher(user.id, classId);
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const { id: classId } = await context.params;
  if (!isUuid(classId)) return jsonResponse(400, { error: 'ID lớp học không hợp lệ.' });

  const { searchParams } = new URL(req.url);
  const resource = searchParams.get('resource') || 'workspace';

  if (resource === 'members') {
    const allowed =
      auth.user.role === 'admin' || (await isClassMember(auth.user.id, classId));
    if (!allowed) return jsonResponse(403, { error: 'Bạn không phải thành viên lớp này.' });
    return jsonResponse(200, { items: await fetchClassMembersList(classId) });
  }

  if (resource === 'lessons') {
    const allowed =
      auth.user.role === 'admin' || (await isClassMember(auth.user.id, classId));
    if (!allowed) return jsonResponse(403, { error: 'Bạn không phải thành viên lớp này.' });
    return jsonResponse(200, { items: await fetchClassLessonsList(classId) });
  }

  if (resource === 'assignments') {
    const allowed =
      auth.user.role === 'admin' || (await isClassMember(auth.user.id, classId));
    if (!allowed) return jsonResponse(403, { error: 'Bạn không phải thành viên lớp này.' });
    return jsonResponse(200, { items: await fetchClassAssignmentsList(classId) });
  }

  if (!(await requireClassTeacherOrAdmin(auth.user, classId))) {
    return jsonResponse(403, { error: 'Chỉ Quản trị viên hoặc Giáo viên lớp mới được xem workspace này.' });
  }
  try {
    return jsonResponse(200, await buildClassWorkspaceBundle(classId));
  } catch (err) {
    return jsonResponse(404, { error: err instanceof Error ? err.message : 'Không tìm thấy lớp học.' });
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { id: classId } = await context.params;
  if (!isUuid(classId)) return jsonResponse(400, { error: 'ID lớp học không hợp lệ.' });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const action = String(body.action || '');

  if (action === 'add_members') {
    if (auth.user.role !== 'admin') {
      return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được xếp thành viên vào lớp.' });
    }
    const userIds = Array.isArray(body.user_ids) ? body.user_ids.filter(isUuid) : [];
    const memberRole = String(body.member_role || 'student').trim();
    if (!['lead_teacher', 'assistant', 'student'].includes(memberRole)) {
      return jsonResponse(400, { error: 'Vai trò thành viên lớp không hợp lệ.' });
    }
    if (userIds.length === 0) return jsonResponse(200, { success: true });

    try {
      await withTransaction(async (client) => {
        for (const uid of userIds) {
          await client.query(
            `INSERT INTO public.class_members (class_id, user_id, member_role, status)
             VALUES ($1, $2, $3, 'active')
             ON CONFLICT (class_id, user_id) DO UPDATE
               SET member_role = EXCLUDED.member_role,
                   status = 'active'`,
            [classId, uid, memberRole],
          );
        }
      });
      return jsonResponse(200, { success: true });
    } catch (err) {
      return jsonResponse(400, { error: formatPgError(err) });
    }
  }

  if (!(await requireClassTeacherOrAdmin(auth.user, classId))) {
    return jsonResponse(403, { error: 'Bạn không phụ trách lớp học này.' });
  }

  if (action === 'create_lesson') {
    try {
      const created = await dbQueryOne(
        `INSERT INTO public.lessons (class_id, lesson_no, title, scheduled_at, summary_notes, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          classId,
          Math.max(1, Number(body.lesson_no || 1)),
          String(body.title || '').trim(),
          body.scheduled_at || null,
          typeof body.summary_notes === 'string' ? body.summary_notes.trim() || null : null,
          body.status || 'planned',
          auth.user.id,
        ],
      );
      return jsonResponse(201, created);
    } catch (err) {
      return jsonResponse(400, { error: formatPgError(err) });
    }
  }

  if (action === 'create_assignment') {
    try {
      const created = await dbQueryOne(
        `WITH ins AS (
           INSERT INTO public.assignments (
             class_id, lesson_id, set_id, title, instructions, mode,
             due_at, max_attempts, min_band_target, assigned_by
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *
         )
         SELECT ins.*,
                json_build_object('id', qs.id, 'title', qs.title, 'level', qs.level, 'exam_type', qs.exam_type, 'is_published', qs.is_published) AS question_set,
                CASE WHEN l.id IS NOT NULL THEN json_build_object('id', l.id, 'lesson_no', l.lesson_no, 'title', l.title) ELSE NULL END AS lesson
         FROM ins
         LEFT JOIN public.question_sets qs ON qs.id = ins.set_id
         LEFT JOIN public.lessons l ON l.id = ins.lesson_id`,
        [
          classId,
          body.lesson_id && isUuid(body.lesson_id) ? body.lesson_id : null,
          body.set_id,
          String(body.title || '').trim(),
          typeof body.instructions === 'string' ? body.instructions.trim() || null : null,
          body.mode || 'practice',
          body.due_at || null,
          Math.max(0, Number(body.max_attempts || 0)),
          body.min_band_target ?? null,
          auth.user.id,
        ],
      );
      return jsonResponse(201, created);
    } catch (err) {
      return jsonResponse(400, { error: formatPgError(err) });
    }
  }

  return jsonResponse(400, { error: 'Action không hợp lệ.' });
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { id: classId } = await context.params;
  if (!isUuid(classId)) return jsonResponse(400, { error: 'ID lớp học không hợp lệ.' });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const action = String(body.action || '');

  try {
    if (action === 'update_class') {
      if (auth.user.role !== 'admin') {
        return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được sửa thông tin lớp học.' });
      }
      const setClauses: string[] = [];
      const params: unknown[] = [classId];
      const allowed = [
        'name',
        'code',
        'description',
        'course_type',
        'target_band',
        'schedule_text',
        'status',
        'start_date',
        'end_date',
      ];
      for (const k of allowed) {
        if (k in body) {
          let v = body[k];
          if (k === 'name' && typeof v === 'string') v = v.trim();
          if (k === 'code' && typeof v === 'string') v = v.trim().toUpperCase();
          params.push(v === '' ? null : v);
          setClauses.push(`${k} = $${params.length}`);
        }
      }
      const updated = setClauses.length
        ? await dbQueryOne(
            `UPDATE public.classes SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
            params,
          )
        : await dbQueryOne('SELECT * FROM public.classes WHERE id = $1 LIMIT 1', [classId]);
      return jsonResponse(200, updated);
    }

    if (action === 'update_member') {
      if (auth.user.role !== 'admin') {
        return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được cập nhật thành viên.' });
      }
      const memberId = String(body.member_id || '');
      if (!isUuid(memberId)) return jsonResponse(400, { error: 'ID thành viên không hợp lệ.' });
      const setClauses: string[] = [];
      const params: unknown[] = [memberId];
      if (typeof body.member_role === 'string') {
        params.push(body.member_role);
        setClauses.push(`member_role = $${params.length}`);
      }
      if (typeof body.status === 'string') {
        params.push(body.status);
        setClauses.push(`status = $${params.length}`);
      }
      if (setClauses.length > 0) {
        await dbQuery(
          `UPDATE public.class_members SET ${setClauses.join(', ')} WHERE id = $1`,
          params,
        );
      }
      return jsonResponse(200, { success: true });
    }

    if (action === 'update_lesson') {
      const lessonId = String(body.lesson_id || '');
      if (!isUuid(lessonId)) return jsonResponse(400, { error: 'ID buổi học không hợp lệ.' });
      const row = await dbQueryOne<{ class_id: string }>(
        'SELECT class_id FROM public.lessons WHERE id = $1 LIMIT 1',
        [lessonId],
      );
      if (!row) return jsonResponse(404, { error: 'Không tìm thấy buổi học.' });
      if (!(await requireClassTeacherOrAdmin(auth.user, row.class_id))) {
        return jsonResponse(403, { error: 'Bạn không phụ trách lớp học này.' });
      }
      const setClauses: string[] = [];
      const params: unknown[] = [lessonId];
      for (const k of ['lesson_no', 'title', 'scheduled_at', 'summary_notes', 'status']) {
        if (k in body) {
          params.push(body[k] === '' ? null : body[k]);
          setClauses.push(`${k} = $${params.length}`);
        }
      }
      const updated = setClauses.length
        ? await dbQueryOne(
            `UPDATE public.lessons SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
            params,
          )
        : await dbQueryOne('SELECT * FROM public.lessons WHERE id = $1', [lessonId]);
      return jsonResponse(200, updated);
    }

    if (action === 'save_attendance') {
      const lessonId = String(body.lesson_id || '');
      const entries = Array.isArray(body.entries)
        ? (body.entries as Array<{ student_id: string; status: string; note?: string | null }>)
        : [];
      if (!isUuid(lessonId)) return jsonResponse(400, { error: 'ID buổi học không hợp lệ.' });
      const row = await dbQueryOne<{ class_id: string }>(
        'SELECT class_id FROM public.lessons WHERE id = $1 LIMIT 1',
        [lessonId],
      );
      if (!row) return jsonResponse(404, { error: 'Không tìm thấy buổi học.' });
      if (!(await requireClassTeacherOrAdmin(auth.user, row.class_id))) {
        return jsonResponse(403, { error: 'Bạn không phụ trách lớp học này.' });
      }

      const rows = await withTransaction(async (client) => {
        const out = [];
        for (const e of entries) {
          if (!isUuid(e.student_id)) continue;
          const res = await client.query(
            `INSERT INTO public.lesson_attendance (lesson_id, student_id, status, note, marked_by, updated_at)
             VALUES ($1, $2, $3, $4, $5, timezone('utc'::text, now()))
             ON CONFLICT (lesson_id, student_id) DO UPDATE
               SET status = EXCLUDED.status,
                   note = EXCLUDED.note,
                   marked_by = EXCLUDED.marked_by,
                   updated_at = timezone('utc'::text, now())
             RETURNING *`,
            [lessonId, e.student_id, e.status, e.note?.trim() || null, auth.user.id],
          );
          if (res.rows[0]) out.push(res.rows[0]);
        }
        return out;
      });
      return jsonResponse(200, { items: rows });
    }

    if (action === 'update_assignment') {
      const assignmentId = String(body.assignment_id || '');
      if (!isUuid(assignmentId)) return jsonResponse(400, { error: 'ID bài tập không hợp lệ.' });
      const row = await dbQueryOne<{ class_id: string }>(
        'SELECT class_id FROM public.assignments WHERE id = $1 LIMIT 1',
        [assignmentId],
      );
      if (!row) return jsonResponse(404, { error: 'Không tìm thấy bài tập.' });
      if (!(await requireClassTeacherOrAdmin(auth.user, row.class_id))) {
        return jsonResponse(403, { error: 'Bạn không phụ trách lớp học này.' });
      }
      const setClauses: string[] = [];
      const params: unknown[] = [assignmentId];
      for (const k of ['lesson_id', 'set_id', 'title', 'instructions', 'mode', 'due_at', 'max_attempts', 'min_band_target']) {
        if (k in body) {
          let val = body[k];
          if (k === 'title' && typeof val === 'string') val = val.trim();
          if (k === 'instructions') val = typeof val === 'string' ? val.trim() || null : null;
          if (k === 'max_attempts') val = Math.max(0, Number(val || 0));
          params.push(val === '' ? null : val);
          setClauses.push(`${k} = $${params.length}`);
        }
      }
      if (setClauses.length > 0) {
        await dbQuery(
          `UPDATE public.assignments SET ${setClauses.join(', ')} WHERE id = $1`,
          params,
        );
      }
      const updated = await dbQueryOne(
        `SELECT a.*,
                json_build_object('id', qs.id, 'title', qs.title, 'level', qs.level, 'exam_type', qs.exam_type, 'is_published', qs.is_published) AS question_set,
                CASE WHEN l.id IS NOT NULL THEN json_build_object('id', l.id, 'lesson_no', l.lesson_no, 'title', l.title) ELSE NULL END AS lesson
         FROM public.assignments a
         LEFT JOIN public.question_sets qs ON qs.id = a.set_id
         LEFT JOIN public.lessons l ON l.id = a.lesson_id
         WHERE a.id = $1`,
        [assignmentId],
      );
      return jsonResponse(200, updated);
    }

    return jsonResponse(400, { error: 'Action không hợp lệ.' });
  } catch (err) {
    return jsonResponse(400, { error: formatPgError(err) });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { id: classId } = await context.params;
  if (!isUuid(classId)) return jsonResponse(400, { error: 'ID lớp học không hợp lệ.' });

  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || 'delete_class';
  const targetId = searchParams.get('targetId') || '';

  if (action === 'delete_class') {
    if (auth.user.role !== 'admin') {
      return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được xóa lớp học.' });
    }
    await dbQuery('DELETE FROM public.classes WHERE id = $1', [classId]);
    return jsonResponse(200, { success: true });
  }

  if (action === 'remove_member' && isUuid(targetId)) {
    if (auth.user.role !== 'admin') {
      return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được gỡ thành viên khỏi lớp.' });
    }
    await dbQuery('DELETE FROM public.class_members WHERE id = $1', [targetId]);
    return jsonResponse(200, { success: true });
  }

  if (action === 'delete_lesson' && isUuid(targetId)) {
    const row = await dbQueryOne<{ class_id: string }>(
      'SELECT class_id FROM public.lessons WHERE id = $1 LIMIT 1',
      [targetId],
    );
    if (!row) return jsonResponse(200, { success: true });
    if (!(await requireClassTeacherOrAdmin(auth.user, row.class_id))) {
      return jsonResponse(403, { error: 'Bạn không phụ trách lớp học này.' });
    }
    await dbQuery('DELETE FROM public.lessons WHERE id = $1', [targetId]);
    return jsonResponse(200, { success: true });
  }
  if (action === 'delete_assignment' && isUuid(targetId)) {
    const row = await dbQueryOne<{ class_id: string }>(
      'SELECT class_id FROM public.assignments WHERE id = $1 LIMIT 1',
      [targetId],
    );
    if (!row) return jsonResponse(200, { success: true });
    if (!(await requireClassTeacherOrAdmin(auth.user, row.class_id))) {
      return jsonResponse(403, { error: 'Bạn không phụ trách lớp học này.' });
    }
    await dbQuery('DELETE FROM public.assignments WHERE id = $1', [targetId]);
    return jsonResponse(200, { success: true });
  }

  return jsonResponse(400, { error: 'Thao tác xóa không hợp lệ.' });
}
