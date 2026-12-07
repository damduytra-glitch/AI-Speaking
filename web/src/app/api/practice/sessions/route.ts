import { getRangeForPage } from '@/lib/pagination';
import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne, formatPgError } from '@/lib/server/db';
import { canReadQuestionSet, isUuid } from '@/lib/server/rbac';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || 'history';

  if (action === 'active') {
    const setId = searchParams.get('setId') || '';
    const mode = searchParams.get('mode') === 'exam' ? 'exam' : 'practice';
    const assignmentId = searchParams.get('assignmentId') || '';
    if (!isUuid(setId)) return jsonResponse(200, { session: null });

    const sessRow = assignmentId && isUuid(assignmentId)
      ? await dbQueryOne<{
          id: string;
          mode: string;
          status: string;
          started_at: string;
          assignment_id: string | null;
          class_id: string | null;
          is_late: boolean;
        }>(
          `SELECT id, mode, status, started_at, assignment_id, class_id, is_late
           FROM public.practice_sessions
           WHERE student_id = $1 AND set_id = $2 AND mode = $3 AND status = 'in_progress'
             AND assignment_id = $4
           ORDER BY started_at DESC
           LIMIT 1`,
          [auth.user.id, setId, mode, assignmentId],
        )
      : await dbQueryOne<{
          id: string;
          mode: string;
          status: string;
          started_at: string;
          assignment_id: string | null;
          class_id: string | null;
          is_late: boolean;
        }>(
          `SELECT id, mode, status, started_at, assignment_id, class_id, is_late
           FROM public.practice_sessions
           WHERE student_id = $1 AND set_id = $2 AND mode = $3 AND status = 'in_progress'
             AND assignment_id IS NULL
           ORDER BY started_at DESC
           LIMIT 1`,
          [auth.user.id, setId, mode],
        );

    if (!sessRow) return jsonResponse(200, { session: null });
    const ansRes = await dbQuery(
      `SELECT id, question_id, audio_url, transcript, score_total, score_accuracy,
              score_fluency, score_prosodic, score_grammar, score_context, score_lexical,
              result_json, created_at
       FROM public.practice_answers
       WHERE session_id = $1
       ORDER BY created_at ASC`,
      [sessRow.id],
    );
    return jsonResponse(200, {
      session: {
        ...sessRow,
        practice_answers: ansRes.rows,
      },
    });
  }

  const studentId =
    auth.user.role === 'admin' && isUuid(searchParams.get('studentId'))
      ? String(searchParams.get('studentId'))
      : auth.user.id;
  const page = Number(searchParams.get('page') || 1);
  const pageSize = Number(searchParams.get('pageSize') || 8);
  const search = (searchParams.get('search') || '').trim();
  const mode = searchParams.get('mode') || 'all';
  const { safePage, safeSize } = getRangeForPage(page, pageSize);
  const offset = (safePage - 1) * safeSize;

  const conds: string[] = ["ps.student_id = $1", "ps.status IN ('completed', 'reviewed')"];
  const params: unknown[] = [studentId];
  const addParam = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (mode === 'practice' || mode === 'exam') conds.push(`ps.mode = ${addParam(mode)}`);
  if (search) conds.push(`qs.title ILIKE ${addParam(`%${search}%`)}`);

  const whereSql = `WHERE ${conds.join(' AND ')}`;
  const countRow = await dbQueryOne<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM public.practice_sessions ps
     LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
     ${whereSql}`,
    params,
  );
  const res = await dbQuery(
    `SELECT ps.id, ps.mode, ps.status, ps.assignment_id, ps.class_id, ps.is_late,
            ps.score_total, ps.score_accuracy, ps.score_fluency, ps.score_prosodic,
            ps.score_grammar, ps.score_context, ps.score_lexical, ps.exam_band,
            ps.teacher_comment, ps.reviewed_by, ps.reviewed_at, ps.started_at, ps.completed_at,
            json_build_object('id', qs.id, 'title', qs.title, 'level', qs.level, 'exam_type', qs.exam_type) AS question_set
     FROM public.practice_sessions ps
     LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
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

export async function POST(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  let body: {
    set_id?: string;
    mode?: string;
    assignment_id?: string | null;
    class_id?: string | null;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const setId = String(body.set_id || '').trim();
  if (!isUuid(setId)) return jsonResponse(400, { error: 'ID bộ đề không hợp lệ.' });

  const assignmentId = body.assignment_id && isUuid(body.assignment_id) ? body.assignment_id : null;
  const classId = body.class_id && isUuid(body.class_id) ? body.class_id : null;
  const mode = body.mode === 'exam' ? 'exam' : 'practice';

  if (!assignmentId && !(await canReadQuestionSet(auth.user, setId))) {
    return jsonResponse(403, { error: 'Bạn không có quyền làm bài trên bộ đề này.' });
  }

  try {
    const created = await dbQueryOne(
      `INSERT INTO public.practice_sessions (student_id, set_id, mode, status, assignment_id, class_id)
       VALUES ($1, $2, $3, 'in_progress', $4, $5)
       RETURNING *`,
      [auth.user.id, setId, mode, assignmentId, classId],
    );
    return jsonResponse(201, created);
  } catch (err) {
    return jsonResponse(400, { error: formatPgError(err) });
  }
}
