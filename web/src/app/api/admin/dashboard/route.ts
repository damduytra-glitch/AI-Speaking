import { getRangeForPage } from '@/lib/pagination';
import { jsonResponse, PROFILE_SELECT_FIELDS, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne, withBypassTransaction } from '@/lib/server/db';
import { isUuid } from '@/lib/server/rbac';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['admin'] });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const resource = searchParams.get('resource') || 'overview';

  if (resource === 'overview') {
    const [
      userCountsRes,
      pendingListRes,
      qsetCountsRes,
      assessCountsRes,
      assessScoresRes,
      sessionCountsRes,
      activeClassRes,
    ] = await Promise.all([
      dbQueryOne<{
        total_users: string;
        student_count: string;
        active_teacher_count: string;
        pending_teacher_count: string;
        non_admin_total: string;
        non_admin_voice: string;
      }>(`SELECT
            count(*)::text AS total_users,
            count(*) FILTER (WHERE role = 'student')::text AS student_count,
            count(*) FILTER (WHERE role = 'teacher' AND status = 'active')::text AS active_teacher_count,
            count(*) FILTER (WHERE role = 'teacher' AND status = 'pending')::text AS pending_teacher_count,
            count(*) FILTER (WHERE role <> 'admin')::text AS non_admin_total,
            count(*) FILTER (WHERE role <> 'admin' AND voice_enrolled = true)::text AS non_admin_voice
          FROM public.profiles`),
      dbQuery(
        `SELECT id, role, status, full_name, email, phone, teacher_id, voice_enrolled, created_at
         FROM public.profiles
         WHERE role = 'teacher' AND status = 'pending'
         ORDER BY created_at DESC
         LIMIT 20`,
      ),
      dbQueryOne<{
        total_sets: string;
        ielts_sets: string;
        vstep_sets: string;
        toeic_sets: string;
        general_sets: string;
      }>(`SELECT
            count(*)::text AS total_sets,
            count(*) FILTER (WHERE exam_type = 'ielts')::text AS ielts_sets,
            count(*) FILTER (WHERE exam_type = 'vstep')::text AS vstep_sets,
            count(*) FILTER (WHERE exam_type = 'toeic')::text AS toeic_sets,
            count(*) FILTER (WHERE exam_type = 'general')::text AS general_sets
          FROM public.question_sets`),
      dbQueryOne<{ saved_count: string; draft_count: string }>(
        `SELECT
           count(*) FILTER (WHERE saved = true)::text AS saved_count,
           count(*) FILTER (WHERE saved = false)::text AS draft_count
         FROM public.assessments`,
      ),
      dbQuery<{ score_total: number }>(
        `SELECT score_total FROM public.assessments
         WHERE saved = true AND score_total IS NOT NULL
         ORDER BY created_at DESC LIMIT 300`,
      ),
      dbQueryOne<{ practice_count: string; exam_count: string }>(
        `SELECT
           count(*) FILTER (WHERE mode = 'practice')::text AS practice_count,
           count(*) FILTER (WHERE mode = 'exam')::text AS exam_count
         FROM public.practice_sessions
         WHERE status IN ('completed', 'reviewed')`,
      ),
      dbQueryOne<{ cnt: string }>("SELECT count(*)::text AS cnt FROM public.classes WHERE status = 'active'"),
    ]);

    const totalUsers = Number(userCountsRes?.total_users || 0);
    const studentCount = Number(userCountsRes?.student_count || 0);
    const activeTeacherCount = Number(userCountsRes?.active_teacher_count || 0);
    const pendingTeacherCount = Number(userCountsRes?.pending_teacher_count || 0);
    const otherUserCount = Math.max(0, totalUsers - studentCount - activeTeacherCount - pendingTeacherCount);
    const avgAssessmentScore = assessScoresRes.rows.length
      ? (
          assessScoresRes.rows.reduce((sum, r) => sum + Number(r.score_total || 0), 0) /
          assessScoresRes.rows.length
        ).toFixed(1)
      : '0.0';

    return jsonResponse(200, {
      totalUsers,
      studentCount,
      activeTeacherCount,
      pendingTeacherCount,
      activeClassCount: Number(activeClassRes?.cnt || 0),
      otherUserCount,
      voiceReadyNonAdminCount: Number(userCountsRes?.non_admin_voice || 0),
      nonAdminTotalCount: Number(userCountsRes?.non_admin_total || 0),
      questionSetCount: Number(qsetCountsRes?.total_sets || 0),
      formatCounts: {
        ielts: Number(qsetCountsRes?.ielts_sets || 0),
        vstep: Number(qsetCountsRes?.vstep_sets || 0),
        toeic: Number(qsetCountsRes?.toeic_sets || 0),
        general: Number(qsetCountsRes?.general_sets || 0),
      },
      savedAssessmentCount: Number(assessCountsRes?.saved_count || 0),
      draftAssessmentCount: Number(assessCountsRes?.draft_count || 0),
      avgAssessmentScore,
      practiceSessionCount: Number(sessionCountsRes?.practice_count || 0),
      examSessionCount: Number(sessionCountsRes?.exam_count || 0),
      pendingTeachers: pendingListRes.rows,
    });
  }

  if (resource === 'teachers') {
    const includeEmbeddings = searchParams.get('includeVoiceEmbeddings') === 'true';
    const cols = includeEmbeddings
      ? PROFILE_SELECT_FIELDS
      : 'id, role, status, full_name, email, phone, teacher_id, voice_enrolled, created_at';
    const res = await dbQuery(
      `SELECT ${cols} FROM public.profiles WHERE role IN ('teacher', 'admin') ORDER BY full_name ASC`,
    );
    return jsonResponse(200, { items: res.rows });
  }

  if (resource === 'users') {
    const page = Number(searchParams.get('page') || 1);
    const pageSize = Number(searchParams.get('pageSize') || 10);
    const search = (searchParams.get('search') || '').trim();
    const role = (searchParams.get('role') || '').trim();
    const status = (searchParams.get('status') || '').trim();
    const voice = (searchParams.get('voice') || '').trim();
    const { safePage, safeSize } = getRangeForPage(page, pageSize);
    const offset = (safePage - 1) * safeSize;

    const conds: string[] = [];
    const params: unknown[] = [];
    const addParam = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (role) conds.push(`role = ${addParam(role)}`);
    if (status) conds.push(`status = ${addParam(status)}`);
    if (voice === 'ready') conds.push('voice_enrolled = true');
    if (voice === 'missing') conds.push('voice_enrolled = false');
    if (search) {
      const p = addParam(`%${search}%`);
      conds.push(`(full_name ILIKE ${p} OR email ILIKE ${p} OR coalesce(student_code, '') ILIKE ${p})`);
    }
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const countRow = await dbQueryOne<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.profiles ${whereSql}`,
      params,
    );
    const listRes = await dbQuery(
      `SELECT ${PROFILE_SELECT_FIELDS}
       FROM public.profiles
       ${whereSql}
       ORDER BY created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, safeSize, offset],
    );
    return jsonResponse(200, {
      items: listRes.rows,
      total: Number(countRow?.cnt || 0),
      page: safePage,
      pageSize: safeSize,
    });
  }

  if (resource === 'question-sets') {
    const page = Number(searchParams.get('page') || 1);
    const pageSize = Number(searchParams.get('pageSize') || 8);
    const search = (searchParams.get('search') || '').trim();
    const publishFilter = (searchParams.get('publishFilter') || '').trim();
    const { safePage, safeSize } = getRangeForPage(page, pageSize);
    const offset = (safePage - 1) * safeSize;

    const conds: string[] = [];
    const params: unknown[] = [];
    const addParam = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (publishFilter === 'published') conds.push('qs.is_published = true');
    if (publishFilter === 'draft') conds.push('qs.is_published = false');
    if (search) {
      const p = addParam(`%${search}%`);
      conds.push(`(qs.title ILIKE ${p} OR coalesce(qs.description, '') ILIKE ${p} OR c.full_name ILIKE ${p})`);
    }
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const countRow = await dbQueryOne<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM public.question_sets qs
       LEFT JOIN public.profiles c ON c.id = qs.teacher_id
       ${whereSql}`,
      params,
    );
    const res = await dbQuery(
      `SELECT qs.id, qs.teacher_id, qs.title, qs.description, qs.level, qs.exam_type,
              qs.time_limit, qs.is_published, qs.created_at,
              json_build_object('id', c.id, 'full_name', c.full_name, 'email', c.email) AS creator,
              coalesce(c.full_name, 'Giáo viên') AS creator_name,
              coalesce(c.email, '') AS creator_email,
              (SELECT count(*)::int FROM public.questions q WHERE q.set_id = qs.id) AS question_count
       FROM public.question_sets qs
       LEFT JOIN public.profiles c ON c.id = qs.teacher_id
       ${whereSql}
       ORDER BY qs.created_at DESC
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

  if (resource === 'practice-sessions') {
    const page = Number(searchParams.get('page') || 1);
    const pageSize = Number(searchParams.get('pageSize') || 10);
    const search = (searchParams.get('search') || '').trim();
    const mode = (searchParams.get('mode') || '').trim();
    const { safePage, safeSize } = getRangeForPage(page, pageSize);
    const offset = (safePage - 1) * safeSize;

    const conds: string[] = ["ps.status IN ('completed', 'reviewed')"];
    const params: unknown[] = [];
    const addParam = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (mode === 'practice' || mode === 'exam') conds.push(`ps.mode = ${addParam(mode)}`);
    if (search) {
      const p = addParam(`%${search}%`);
      conds.push(`(s.full_name ILIKE ${p} OR s.email ILIKE ${p} OR qs.title ILIKE ${p})`);
    }
    const whereSql = `WHERE ${conds.join(' AND ')}`;

    const countRow = await dbQueryOne<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM public.practice_sessions ps
       LEFT JOIN public.profiles s ON s.id = ps.student_id
       LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
       ${whereSql}`,
      params,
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

  if (resource === 'assessments') {
    const page = Number(searchParams.get('page') || 1);
    const pageSize = Number(searchParams.get('pageSize') || 10);
    const search = (searchParams.get('search') || '').trim();
    const teacherId = (searchParams.get('teacherId') || '').trim();
    const savedFilter = (searchParams.get('savedFilter') || '').trim();
    const scoreFilter = (searchParams.get('scoreFilter') || '').trim();
    const { safePage, safeSize } = getRangeForPage(page, pageSize);
    const offset = (safePage - 1) * safeSize;

    const conds: string[] = [];
    const params: unknown[] = [];
    const addParam = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    if (teacherId && isUuid(teacherId)) conds.push(`a.teacher_id = ${addParam(teacherId)}`);
    if (savedFilter === 'saved') conds.push('a.saved = true');
    if (savedFilter === 'draft') conds.push('a.saved = false');
    if (scoreFilter === 'excellent') conds.push('a.score_total >= 8');
    if (scoreFilter === 'good') conds.push('a.score_total >= 6.5 AND a.score_total < 8');
    if (scoreFilter === 'fair') conds.push('a.score_total >= 5 AND a.score_total < 6.5');
    if (scoreFilter === 'needsWork') conds.push('a.score_total < 5');
    if (search) {
      const p = addParam(`%${search}%`);
      conds.push(
        `(coalesce(a.teacher_note, '') ILIKE ${p} OR coalesce(a.result_json->>'title', '') ILIKE ${p} OR coalesce(s.full_name, '') ILIKE ${p} OR coalesce(s.email, '') ILIKE ${p} OR coalesce(t.full_name, '') ILIKE ${p} OR coalesce(t.email, '') ILIKE ${p})`,
      );
    }
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const countRow = await dbQueryOne<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM public.assessments a
       LEFT JOIN public.profiles s ON s.id = a.student_id
       LEFT JOIN public.profiles t ON t.id = a.teacher_id
       ${whereSql}`,
      params,
    );
    const res = await dbQuery(
      `SELECT a.id, a.teacher_id, a.student_id, a.audio_url, a.created_at,
              a.score_total, a.score_accuracy, a.score_fluency, a.score_prosodic,
              a.score_grammar, a.score_context, a.score_lexical,
              a.llm_feedback, a.teacher_note, a.status, a.saved, a.result_json,
              CASE WHEN s.id IS NOT NULL THEN json_build_object('id', s.id, 'full_name', s.full_name, 'email', s.email) ELSE NULL END AS student,
              CASE WHEN t.id IS NOT NULL THEN json_build_object('id', t.id, 'full_name', t.full_name, 'email', t.email) ELSE NULL END AS teacher
       FROM public.assessments a
       LEFT JOIN public.profiles s ON s.id = a.student_id
       LEFT JOIN public.profiles t ON t.id = a.teacher_id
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

  return jsonResponse(400, { error: 'Resource không hợp lệ.' });
}

export async function PATCH(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['admin'] });
  if (!auth.ok) return auth.response;

  let body: {
    assessment_id?: string;
    title?: string;
    teacher_note?: string | null;
    saved?: boolean;
    existing_result_json?: Record<string, unknown> | null;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const id = String(body.assessment_id || '').trim();
  if (!isUuid(id)) return jsonResponse(400, { error: 'ID assessment không hợp lệ.' });

  const saved = Boolean(body.saved);
  const teacherNote = body.teacher_note?.trim() ? body.teacher_note.trim() : null;
  const nextJson =
    body.title !== undefined
      ? { ...(body.existing_result_json || {}), title: body.title.trim() || undefined }
      : undefined;

  if (nextJson !== undefined) {
    await dbQuery(
      `UPDATE public.assessments
       SET saved = $2, status = $3, teacher_note = $4, result_json = $5::jsonb
       WHERE id = $1`,
      [id, saved, saved ? 'done' : 'pending', teacherNote, JSON.stringify(nextJson)],
    );
  } else {
    await dbQuery(
      `UPDATE public.assessments
       SET saved = $2, status = $3, teacher_note = $4
       WHERE id = $1`,
      [id, saved, saved ? 'done' : 'pending', teacherNote],
    );
  }

  return jsonResponse(200, { success: true });
}

export async function DELETE(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['admin'] });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || '';
  const id = searchParams.get('id') || '';

  if (action === 'cleanup-drafts') {
    const res = await dbQuery<{ id: string }>('DELETE FROM public.assessments WHERE saved = false RETURNING id');
    return jsonResponse(200, { deletedCount: res.rows.length });
  }
  if (action === 'session' && isUuid(id)) {
    await withBypassTransaction((client) => client.query('DELETE FROM public.practice_sessions WHERE id = $1', [id]));
    return jsonResponse(200, { success: true });
  }
  if (action === 'assessment' && isUuid(id)) {
    await dbQuery('DELETE FROM public.assessments WHERE id = $1', [id]);
    return jsonResponse(200, { success: true });
  }

  return jsonResponse(400, { error: 'Thao tác xóa không hợp lệ.' });
}
