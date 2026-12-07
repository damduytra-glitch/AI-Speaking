import { getRangeForPage } from '@/lib/pagination';
import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne, formatPgError } from '@/lib/server/db';
import { canEditQuestionSet, canReadQuestionSet, isUuid } from '@/lib/server/rbac';

export const runtime = 'nodejs';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const { id: setId } = await context.params;
  if (!isUuid(setId)) return jsonResponse(400, { error: 'ID bộ đề không hợp lệ.' });

  const { searchParams } = new URL(req.url);
  const sub = searchParams.get('sub') || '';

  if (sub === 'submissions') {
    if (!(await canEditQuestionSet(auth.user, setId))) {
      return jsonResponse(403, { error: 'Bạn không có quyền xem bài nộp của bộ đề này.' });
    }
    const page = Number(searchParams.get('page') || 1);
    const pageSize = Number(searchParams.get('pageSize') || 8);
    const { safePage, safeSize } = getRangeForPage(page, pageSize);
    const offset = (safePage - 1) * safeSize;

    const countRow = await dbQueryOne<{ cnt: string }>(
      "SELECT count(*)::text AS cnt FROM public.practice_sessions WHERE set_id = $1 AND status IN ('completed', 'reviewed')",
      [setId],
    );
    const res = await dbQuery(
      `SELECT ps.id, ps.student_id, ps.set_id, ps.mode, ps.status, ps.score_total,
              ps.score_accuracy, ps.score_fluency, ps.score_prosodic, ps.score_grammar,
              ps.score_context, ps.score_lexical, ps.exam_band, ps.teacher_comment,
              ps.started_at, ps.completed_at,
              json_build_object('id', s.id, 'full_name', s.full_name, 'email', s.email) AS student,
              json_build_object('id', qs.id, 'title', qs.title, 'level', qs.level, 'exam_type', qs.exam_type) AS question_set
       FROM public.practice_sessions ps
       LEFT JOIN public.profiles s ON s.id = ps.student_id
       LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
       WHERE ps.set_id = $1 AND ps.status IN ('completed', 'reviewed')
       ORDER BY ps.completed_at DESC NULLS LAST
       LIMIT $2 OFFSET $3`,
      [setId, safeSize, offset],
    );
    return jsonResponse(200, {
      items: res.rows,
      total: Number(countRow?.cnt || 0),
      page: safePage,
      pageSize: safeSize,
    });
  }

  if (!(await canReadQuestionSet(auth.user, setId))) {
    return jsonResponse(403, { error: 'Bạn không có quyền truy cập bộ đề này.' });
  }

  const setRow = await dbQueryOne(
    `SELECT id, teacher_id, title, description, level, exam_type, time_limit, is_published, created_at
     FROM public.question_sets WHERE id = $1 LIMIT 1`,
    [setId],
  );
  if (!setRow) return jsonResponse(404, { error: 'Không tìm thấy bộ đề.' });

  const qRes = await dbQuery(
    'SELECT * FROM public.questions WHERE set_id = $1 ORDER BY order_num ASC',
    [setId],
  );
  return jsonResponse(200, { ...setRow, questions: qRes.rows });
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { id: setId } = await context.params;
  if (!isUuid(setId)) return jsonResponse(400, { error: 'ID bộ đề không hợp lệ.' });
  if (!(await canEditQuestionSet(auth.user, setId))) {
    return jsonResponse(403, { error: 'Bạn không có quyền chỉnh sửa bộ đề này.' });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const setClauses: string[] = [];
  const params: unknown[] = [setId];
  const allowed = ['title', 'description', 'level', 'exam_type', 'time_limit', 'is_published', 'allowed_teacher_ids'];
  for (const key of allowed) {
    if (key in body) {
      params.push(body[key]);
      setClauses.push(`${key} = $${params.length}`);
    }
  }
  if (setClauses.length === 0) return jsonResponse(200, { id: setId });

  try {
    const updated = await dbQueryOne(
      `UPDATE public.question_sets SET ${setClauses.join(', ')} WHERE id = $1 RETURNING id, is_published`,
      params,
    );
    return jsonResponse(200, updated || { id: setId });
  } catch (err) {
    return jsonResponse(400, { error: formatPgError(err) });
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { id: setId } = await context.params;
  if (!isUuid(setId)) return jsonResponse(400, { error: 'ID bộ đề không hợp lệ.' });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  if (body.action === 'clone') {
    if (!(await canReadQuestionSet(auth.user, setId))) {
      return jsonResponse(403, { error: 'Bạn không có quyền nhân bản bộ đề này.' });
    }
    const row = await dbQueryOne<{ id: string }>(
      'SELECT public.clone_question_set($1, $2) AS id',
      [setId, auth.user.id],
    );
    return jsonResponse(201, { id: row?.id });
  }

  // Default POST action: add question to set
  if (!(await canEditQuestionSet(auth.user, setId))) {
    return jsonResponse(403, { error: 'Bạn không có quyền thêm câu hỏi vào bộ đề này.' });
  }

  try {
    const inserted = await dbQueryOne(
      `INSERT INTO public.questions (
         set_id, question_text, reference_text, image_url, hint,
         order_num, part_title, prep_time, response_time, task_type
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        setId,
        String(body.question_text || ''),
        body.reference_text || null,
        body.image_url || null,
        body.hint || null,
        Number(body.order_num || 1),
        body.part_title || null,
        Number(body.prep_time ?? 15),
        Number(body.response_time ?? 45),
        String(body.task_type || 'short_qa'),
      ],
    );
    return jsonResponse(201, inserted);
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

  const { id: setId } = await context.params;
  if (!isUuid(setId)) return jsonResponse(400, { error: 'ID bộ đề không hợp lệ.' });
  if (!(await canEditQuestionSet(auth.user, setId, true))) {
    return jsonResponse(403, { error: 'Chỉ chủ sở hữu bộ đề hoặc Admin mới được xóa.' });
  }

  await dbQuery('DELETE FROM public.question_sets WHERE id = $1', [setId]);
  return jsonResponse(200, { success: true });
}
