import { getRangeForPage } from '@/lib/pagination';
import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne } from '@/lib/server/db';
import { getTeacherStudentIds, isTeacherOf, isUuid } from '@/lib/server/rbac';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const scope = searchParams.get('scope') || 'teacher';
  const page = Number(searchParams.get('page') || 1);
  const pageSize = Number(searchParams.get('pageSize') || 8);
  const search = (searchParams.get('search') || '').trim();
  const { safePage, safeSize } = getRangeForPage(page, pageSize);
  const offset = (safePage - 1) * safeSize;

  if (scope === 'student') {
    const countRow = await dbQueryOne<{ cnt: string }>(
      'SELECT count(*)::text AS cnt FROM public.assessments WHERE student_id = $1 AND saved = true',
      [auth.user.id],
    );
    const res = await dbQuery(
      `SELECT id, teacher_id, student_id, audio_url, created_at, score_total,
              score_accuracy, score_fluency, score_prosodic, score_grammar,
              score_context, score_lexical, llm_feedback, teacher_note,
              status, saved, result_json
       FROM public.assessments
       WHERE student_id = $1 AND saved = true
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [auth.user.id, safeSize, offset],
    );
    return jsonResponse(200, {
      items: res.rows,
      total: Number(countRow?.cnt || 0),
      page: safePage,
      pageSize: safeSize,
    });
  }

  if (!['teacher', 'admin'].includes(auth.user.role)) {
    return jsonResponse(403, { error: 'Chỉ Giáo viên hoặc Quản trị viên mới được xem lịch sử chấm 1-1.' });
  }

  const conds: string[] = ['a.teacher_id = $1', 'a.saved = true'];
  const params: unknown[] = [auth.user.id];

  if (search) {
    const myStudents = auth.user.role === 'admin' ? [] : await getTeacherStudentIds(auth.user.id);
    params.push(`%${search}%`);
    const pTerm = `$${params.length}`;
    if (auth.user.role === 'admin' || myStudents.length === 0) {
      conds.push(
        `(coalesce(a.teacher_note, '') ILIKE ${pTerm} OR coalesce(a.result_json->>'title', '') ILIKE ${pTerm} OR coalesce(s.full_name, '') ILIKE ${pTerm} OR coalesce(s.email, '') ILIKE ${pTerm})`,
      );
    } else {
      params.push(myStudents);
      const pIds = `$${params.length}`;
      conds.push(
        `(coalesce(a.teacher_note, '') ILIKE ${pTerm} OR coalesce(a.result_json->>'title', '') ILIKE ${pTerm} OR (a.student_id = ANY(${pIds}::uuid[]) AND (coalesce(s.full_name, '') ILIKE ${pTerm} OR coalesce(s.email, '') ILIKE ${pTerm})))`,
      );
    }
  }

  const whereSql = `WHERE ${conds.join(' AND ')}`;
  const countRow = await dbQueryOne<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM public.assessments a
     LEFT JOIN public.profiles s ON s.id = a.student_id
     ${whereSql}`,
    params,
  );
  const res = await dbQuery(
    `SELECT a.id, a.teacher_id, a.student_id, a.audio_url, a.created_at,
            a.score_total, a.score_accuracy, a.score_fluency, a.score_prosodic,
            a.score_grammar, a.score_context, a.score_lexical,
            a.llm_feedback, a.teacher_note, a.status, a.saved, a.result_json,
            json_build_object('full_name', s.full_name, 'email', s.email) AS student
     FROM public.assessments a
     LEFT JOIN public.profiles s ON s.id = a.student_id
     ${whereSql}
     ORDER BY a.created_at DESC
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

export async function POST(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const studentId = String(body.student_id || '').trim();
  if (!isUuid(studentId)) return jsonResponse(400, { error: 'Học viên không hợp lệ.' });

  if (auth.user.role === 'teacher' && !(await isTeacherOf(auth.user.id, studentId))) {
    return jsonResponse(403, { error: 'Học viên này không thuộc lớp bạn phụ trách.' });
  }

  const saved = body.saved !== false;
  const classId = body.class_id && isUuid(body.class_id) ? body.class_id : null;
  const lessonId = body.lesson_id && isUuid(body.lesson_id) ? body.lesson_id : null;

  const created = await dbQueryOne(
    `INSERT INTO public.assessments (
       teacher_id, student_id, class_id, lesson_id, audio_url, status, saved,
       score_total, score_accuracy, score_fluency, score_prosodic,
       score_grammar, score_context, score_lexical, llm_feedback, result_json
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb)
     RETURNING *`,
    [
      auth.user.id,
      studentId,
      classId,
      lessonId,
      String(body.audio_url || ''),
      saved ? 'done' : 'pending',
      saved,
      body.score_total ?? null,
      body.score_accuracy ?? null,
      body.score_fluency ?? null,
      body.score_prosodic ?? null,
      body.score_grammar ?? null,
      body.score_context ?? null,
      body.score_lexical ?? null,
      body.llm_feedback || null,
      body.result_json ? JSON.stringify(body.result_json) : null,
    ],
  );
  return jsonResponse(201, created);
}

export async function PATCH(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const assessmentId = String(body.id || '').trim();
  if (!isUuid(assessmentId)) return jsonResponse(400, { error: 'ID bản đánh giá không hợp lệ.' });

  const existing = await dbQueryOne<{ teacher_id: string | null }>(
    'SELECT teacher_id FROM public.assessments WHERE id = $1 LIMIT 1',
    [assessmentId],
  );
  if (!existing) return jsonResponse(404, { error: 'Không tìm thấy bản đánh giá.' });
  if (auth.user.role !== 'admin' && existing.teacher_id !== auth.user.id) {
    return jsonResponse(403, { error: 'Bạn không có quyền cập nhật bản đánh giá này.' });
  }

  await dbQuery(
    `UPDATE public.assessments
     SET saved = true,
         status = 'done',
         score_total = $2,
         score_accuracy = $3,
         score_fluency = $4,
         score_prosodic = $5,
         score_grammar = $6,
         score_context = $7,
         score_lexical = $8,
         llm_feedback = $9,
         result_json = $10::jsonb
     WHERE id = $1`,
    [
      assessmentId,
      Number(body.score_total ?? 0),
      Number(body.score_accuracy ?? 0),
      Number(body.score_fluency ?? 0),
      Number(body.score_prosodic ?? 0),
      body.score_grammar ?? null,
      body.score_context ?? null,
      body.score_lexical ?? null,
      body.llm_feedback || null,
      JSON.stringify(body.result_json || {}),
    ],
  );

  return jsonResponse(200, { success: true });
}

export async function DELETE(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const id = String(searchParams.get('id') || '').trim();
  if (!isUuid(id)) return jsonResponse(400, { error: 'ID bản đánh giá không hợp lệ.' });

  const existing = await dbQueryOne<{ teacher_id: string | null }>(
    'SELECT teacher_id FROM public.assessments WHERE id = $1 LIMIT 1',
    [id],
  );
  if (!existing) return jsonResponse(200, { success: true });
  if (auth.user.role !== 'admin' && existing.teacher_id !== auth.user.id) {
    return jsonResponse(403, { error: 'Không có quyền xóa bản đánh giá này.' });
  }

  await dbQuery('DELETE FROM public.assessments WHERE id = $1', [id]);
  return jsonResponse(200, { success: true });
}
