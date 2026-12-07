import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne } from '@/lib/server/db';
import { getTeacherManagedClassIds, getTeacherStudentIds, isUuid } from '@/lib/server/rbac';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || 'stats';
  const teacherId =
    auth.user.role === 'admin' && isUuid(searchParams.get('teacherId'))
      ? String(searchParams.get('teacherId'))
      : auth.user.id;

  if (action === 'signup-teachers') {
    const res = await dbQuery(
      "SELECT id, full_name FROM public.profiles WHERE role = 'teacher' AND status = 'active' ORDER BY full_name ASC",
    );
    return jsonResponse(200, { items: res.rows });
  }

  if (action === 'my-teacher-info') {
    const res = await dbQuery(
      `SELECT DISTINCT t.id, t.full_name, t.email
       FROM (
         SELECT t1.id, t1.full_name, t1.email
         FROM public.class_members sm
         JOIN public.classes c ON c.id = sm.class_id
         JOIN public.class_members tm ON tm.class_id = sm.class_id
         JOIN public.profiles t1 ON t1.id = tm.user_id
         WHERE sm.user_id = $1
           AND sm.member_role = 'student'
           AND sm.status = 'active'
           AND c.status = 'active'
           AND tm.member_role IN ('lead_teacher', 'assistant')
           AND tm.status = 'active'
           AND t1.role IN ('teacher', 'admin')
           AND t1.status = 'active'
         UNION
         SELECT t2.id, t2.full_name, t2.email
         FROM public.profiles s
         JOIN public.profiles t2 ON t2.id = s.teacher_id
         WHERE s.id = $1
           AND t2.role IN ('teacher', 'admin')
           AND t2.status = 'active'
       ) t`,
      [auth.user.id],
    );
    return jsonResponse(200, { items: res.rows });
  }

  if (action === 'collaborator-teachers') {
    if (!['teacher', 'admin'].includes(auth.user.role)) {
      return jsonResponse(403, { error: 'Chỉ Giáo viên hoặc Quản trị viên mới có quyền.' });
    }
    const res = await dbQuery(
      `SELECT id, full_name, email, role
       FROM public.profiles
       WHERE status = 'active' AND role IN ('teacher', 'admin') AND id <> $1
       ORDER BY full_name ASC`,
      [auth.user.id],
    );
    return jsonResponse(200, { items: res.rows });
  }

  if (!['teacher', 'admin'].includes(auth.user.role)) {
    return jsonResponse(403, { error: 'Chỉ Giáo viên hoặc Quản trị viên mới có quyền.' });
  }

  if (action === 'student-ids') {
    const ids = await getTeacherStudentIds(teacherId);
    return jsonResponse(200, { ids });
  }

  if (action === 'student-options') {
    const ids = await getTeacherStudentIds(teacherId);
    if (ids.length === 0) return jsonResponse(200, { items: [] });
    const res = await dbQuery(
      `SELECT id, role, status, full_name, email, phone, teacher_id, voice_enrolled, voice_embeddings, created_at
       FROM public.profiles
       WHERE id = ANY($1::uuid[])
       ORDER BY full_name ASC`,
      [ids],
    );
    return jsonResponse(200, { items: res.rows });
  }

  if (action === 'stats') {
    const [studentIds, assessCountRow, assessScoresRes, qsetsRow] = await Promise.all([
      getTeacherStudentIds(teacherId),
      dbQueryOne<{ cnt: string }>(
        'SELECT count(*)::text AS cnt FROM public.assessments WHERE teacher_id = $1 AND saved = true',
        [teacherId],
      ),
      dbQuery<{ score_total: number }>(
        `SELECT score_total FROM public.assessments
         WHERE teacher_id = $1 AND saved = true AND score_total IS NOT NULL
         ORDER BY created_at DESC LIMIT 300`,
        [teacherId],
      ),
      dbQueryOne<{ cnt: string }>(
        'SELECT count(*)::text AS cnt FROM public.question_sets WHERE teacher_id = $1',
        [teacherId],
      ),
    ]);
    const avgScore = assessScoresRes.rows.length
      ? (
          assessScoresRes.rows.reduce((a, b) => a + Number(b.score_total || 0), 0) /
          assessScoresRes.rows.length
        ).toFixed(1)
      : '0.0';
    return jsonResponse(200, {
      studentCount: studentIds.length,
      assessmentCount: Number(assessCountRow?.cnt || 0),
      questionSetsCount: Number(qsetsRow?.cnt || 0),
      avgScore,
    });
  }

  if (action === 'class-analytics') {
    const classIdsParam = (searchParams.get('classIds') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(isUuid);
    const studentIdsParam = (searchParams.get('studentIds') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(isUuid);

    const targetClassIds =
      classIdsParam.length > 0 ? classIdsParam : await getTeacherManagedClassIds(teacherId);

    type Row = {
      student_id?: string | null;
      assignment_id?: string | null;
      score_total?: number | null;
      score_accuracy?: number | null;
      score_context?: number | null;
      score_lexical?: number | null;
      score_grammar?: number | null;
      completed_at?: string | null;
      started_at?: string | null;
    };

    const [assessRes, sessRows] = await Promise.all([
      dbQuery<Row>(
        `SELECT score_total, score_accuracy, score_context, score_lexical, score_grammar
         FROM public.assessments
         WHERE teacher_id = $1 AND saved = true
         ORDER BY created_at DESC LIMIT 300`,
        [teacherId],
      ),
      targetClassIds.length > 0
        ? dbQuery<Row>(
            `SELECT student_id, assignment_id, score_total, score_accuracy, score_context,
                    score_lexical, score_grammar, completed_at, started_at
             FROM public.practice_sessions
             WHERE class_id = ANY($1::uuid[]) AND status IN ('completed', 'reviewed')
             ORDER BY completed_at DESC LIMIT 500`,
            [targetClassIds],
          ).then((r) => r.rows)
        : studentIdsParam.length > 0
          ? dbQuery<Row>(
              `SELECT student_id, assignment_id, score_total, score_accuracy, score_context,
                      score_lexical, score_grammar, completed_at, started_at
               FROM public.practice_sessions
               WHERE student_id = ANY($1::uuid[]) AND status IN ('completed', 'reviewed')
               ORDER BY completed_at DESC LIMIT 300`,
              [studentIdsParam],
            ).then((r) => r.rows)
          : Promise.resolve([] as Row[]),
    ]);

    const bestByStudentAssignment = new Map<string, Row>();
    const looseSessions: Row[] = [];
    for (const s of sessRows) {
      if (!s.assignment_id || !s.student_id) {
        looseSessions.push(s);
        continue;
      }
      const key = `${s.student_id}:${s.assignment_id}`;
      const cur = bestByStudentAssignment.get(key);
      if (!cur || Number(s.score_total ?? -1) > Number(cur.score_total ?? -1)) {
        bestByStudentAssignment.set(key, s);
      }
    }

    const rows: Row[] = [
      ...assessRes.rows,
      ...bestByStudentAssignment.values(),
      ...looseSessions,
    ];

    const avgOf = (vals: number[]) =>
      vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : null;

    const accList = rows
      .filter((r) => (r.score_accuracy ?? r.score_total) != null)
      .map((r) => Number(r.score_accuracy ?? r.score_total));
    const ctxList = rows.filter((r) => r.score_context != null).map((r) => Number(r.score_context));
    const lexList = rows.filter((r) => r.score_lexical != null).map((r) => Number(r.score_lexical));
    const graList = rows.filter((r) => r.score_grammar != null).map((r) => Number(r.score_grammar));

    const distribution = { excellent: 0, good: 0, fair: 0, needsWork: 0 };
    for (const r of rows) {
      if (r.score_total == null) continue;
      const sc = Number(r.score_total);
      if (sc >= 8) distribution.excellent += 1;
      else if (sc >= 6.5) distribution.good += 1;
      else if (sc >= 5) distribution.fair += 1;
      else distribution.needsWork += 1;
    }

    return jsonResponse(200, {
      avgAccuracy: avgOf(accList),
      avgContext: avgOf(ctxList),
      avgLexical: avgOf(lexList),
      avgGrammar: avgOf(graList),
      distribution,
      totalRecords: rows.length,
    });
  }

  return jsonResponse(400, { error: 'Action không hợp lệ.' });
}
