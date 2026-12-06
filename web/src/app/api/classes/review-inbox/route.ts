import { getRangeForPage } from '@/lib/pagination';
import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne } from '@/lib/server/db';
import { getTeacherManagedClassIds, isUuid } from '@/lib/server/rbac';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('mode') || 'list';
  const effectiveTeacherId =
    auth.user.role === 'admin' && isUuid(searchParams.get('teacherId'))
      ? String(searchParams.get('teacherId'))
      : auth.user.id;
  const effectiveRole = auth.user.role === 'admin' ? 'admin' : 'teacher';

  if (mode === 'count') {
    if (effectiveRole === 'admin') {
      const row = await dbQueryOne<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM public.practice_sessions WHERE status = 'completed' AND assignment_id IS NOT NULL",
      );
      return jsonResponse(200, { count: Number(row?.cnt || 0) });
    }
    const classIds = await getTeacherManagedClassIds(effectiveTeacherId);
    if (classIds.length === 0) return jsonResponse(200, { count: 0 });
    const row = await dbQueryOne<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM public.practice_sessions
       WHERE status = 'completed' AND assignment_id IS NOT NULL AND class_id = ANY($1::uuid[])`,
      [classIds],
    );
    return jsonResponse(200, { count: Number(row?.cnt || 0) });
  }

  const page = Number(searchParams.get('page') || 1);
  const pageSize = Number(searchParams.get('pageSize') || 10);
  const status = (searchParams.get('status') || 'completed') as 'completed' | 'reviewed' | 'all';
  const scope = searchParams.get('scope') === 'self_practice' ? 'self_practice' : 'assignments';
  const classId = (searchParams.get('classId') || '').trim();
  const search = (searchParams.get('search') || '').trim();

  const { safePage, safeSize } = getRangeForPage(page, pageSize);
  const offset = (safePage - 1) * safeSize;

  let allowedClassIds: string[] = [];
  let myStudentIds: string[] = [];
  if (effectiveRole === 'teacher') {
    allowedClassIds = await getTeacherManagedClassIds(effectiveTeacherId);
    if (scope === 'assignments') {
      if (allowedClassIds.length === 0 || (classId && !allowedClassIds.includes(classId))) {
        return jsonResponse(200, { items: [], total: 0, page: safePage, pageSize: safeSize });
      }
    } else {
      if (allowedClassIds.length === 0) {
        return jsonResponse(200, { items: [], total: 0, page: safePage, pageSize: safeSize });
      }
      const stuRes = await dbQuery<{ user_id: string }>(
        `SELECT DISTINCT user_id
         FROM public.class_members
         WHERE class_id = ANY($1::uuid[]) AND member_role = 'student' AND status IN ('active', 'completed')`,
        [allowedClassIds],
      );
      myStudentIds = stuRes.rows.map((r) => r.user_id);
      if (myStudentIds.length === 0) {
        return jsonResponse(200, { items: [], total: 0, page: safePage, pageSize: safeSize });
      }
    }
  }

  const conds: string[] = [];
  const params: unknown[] = [];
  const addParam = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (status === 'all') {
    conds.push("ps.status IN ('completed', 'reviewed')");
  } else {
    conds.push(`ps.status = ${addParam(status)}`);
  }

  if (scope === 'assignments') {
    conds.push('ps.assignment_id IS NOT NULL');
    if (classId && isUuid(classId)) {
      conds.push(`ps.class_id = ${addParam(classId)}`);
    } else if (effectiveRole === 'teacher') {
      conds.push(`ps.class_id = ANY(${addParam(allowedClassIds)}::uuid[])`);
    }
  } else {
    conds.push('ps.assignment_id IS NULL');
    if (effectiveRole === 'teacher') {
      conds.push(`ps.student_id = ANY(${addParam(myStudentIds)}::uuid[])`);
    }
  }

  if (search) {
    const p = addParam(`%${search}%`);
    conds.push(
      `(coalesce(s.full_name, '') ILIKE ${p} OR coalesce(s.email, '') ILIKE ${p} OR coalesce(qs.title, '') ILIKE ${p} OR coalesce(a.title, '') ILIKE ${p} OR coalesce(c.name, '') ILIKE ${p} OR coalesce(c.code, '') ILIKE ${p})`,
    );
  }

  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const countRow = await dbQueryOne<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM public.practice_sessions ps
     LEFT JOIN public.profiles s ON s.id = ps.student_id
     LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
     LEFT JOIN public.assignments a ON a.id = ps.assignment_id
     LEFT JOIN public.classes c ON c.id = ps.class_id
     ${whereSql}`,
    params,
  );

  const res = await dbQuery(
    `SELECT ps.id, ps.student_id, ps.set_id, ps.assignment_id, ps.class_id, ps.is_late,
            ps.mode, ps.status, ps.score_total, ps.score_accuracy, ps.score_context,
            ps.score_lexical, ps.score_grammar, ps.exam_band, ps.teacher_comment,
            ps.reviewed_by, ps.reviewed_at, ps.started_at, ps.completed_at,
            json_build_object('id', qs.id, 'title', qs.title, 'level', qs.level, 'exam_type', qs.exam_type) AS question_set,
            json_build_object('id', s.id, 'full_name', s.full_name, 'email', s.email) AS student,
            CASE WHEN a.id IS NOT NULL THEN json_build_object('id', a.id, 'title', a.title, 'due_at', a.due_at, 'max_attempts', a.max_attempts) ELSE NULL END AS assignment,
            CASE WHEN c.id IS NOT NULL THEN json_build_object('id', c.id, 'name', c.name, 'code', c.code) ELSE NULL END AS class_info
     FROM public.practice_sessions ps
     LEFT JOIN public.profiles s ON s.id = ps.student_id
     LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
     LEFT JOIN public.assignments a ON a.id = ps.assignment_id
     LEFT JOIN public.classes c ON c.id = ps.class_id
     ${whereSql}
     ORDER BY ps.completed_at DESC NULLS LAST
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, safeSize, offset],
  );

  return jsonResponse(200, {
    items: res.rows,
    total: Number(countRow?.cnt || 0),
    page: safePage,
    pageSize: safeSize,
  });
}
