import { jsonResponse, PROFILE_SELECT_FIELDS, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne } from '@/lib/server/db';
import { isTeacherOf, isUuid } from '@/lib/server/rbac';
import type {
  Assessment,
  AssignmentRecord,
  AttendanceStatus,
  ClassMemberStatus,
  ClassRecord,
  ClassTeacherBasic,
  PracticeSession,
  Profile,
} from '@/lib/types';

export const runtime = 'nodejs';

async function getClassTeachers(classId: string): Promise<ClassTeacherBasic[]> {
  const res = await dbQuery<ClassTeacherBasic>(
    `SELECT p.id AS user_id, p.full_name, p.email, cm.member_role
     FROM public.class_members cm
     JOIN public.profiles p ON p.id = cm.user_id
     WHERE cm.class_id = $1
       AND cm.member_role IN ('lead_teacher', 'assistant')
       AND cm.status = 'active'
     ORDER BY CASE WHEN cm.member_role = 'lead_teacher' THEN 0 ELSE 1 END, p.full_name ASC`,
    [classId],
  );
  return res.rows;
}

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const action = searchParams.get('action') || 'overview';
  const requestedStudentId = searchParams.get('studentId') || auth.user.id;
  if (!isUuid(requestedStudentId)) return jsonResponse(400, { error: 'ID học viên không hợp lệ.' });

  const canViewTarget =
    requestedStudentId === auth.user.id ||
    auth.user.role === 'admin' ||
    (auth.user.role === 'teacher' && (await isTeacherOf(auth.user.id, requestedStudentId)));
  if (!canViewTarget) {
    return jsonResponse(403, { error: 'Bạn không có quyền xem dữ liệu của học viên này.' });
  }

  if (action === 'overview') {
    const [sessionsRes, sessionCountRow, assessRes, assessCountRow, recentAssessRes] = await Promise.all([
      dbQuery<PracticeSession>(
        `SELECT ps.id, ps.mode, ps.status, ps.score_total, ps.score_accuracy, ps.score_context,
                ps.score_lexical, ps.score_grammar, ps.exam_band, ps.teacher_comment,
                ps.started_at, ps.completed_at,
                json_build_object('id', qs.id, 'title', qs.title, 'level', qs.level, 'exam_type', qs.exam_type) AS question_set
         FROM public.practice_sessions ps
         LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
         WHERE ps.student_id = $1 AND ps.status IN ('completed', 'reviewed')
         ORDER BY ps.completed_at DESC NULLS LAST
         LIMIT 100`,
        [requestedStudentId],
      ),
      dbQueryOne<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM public.practice_sessions WHERE student_id = $1 AND status IN ('completed', 'reviewed')",
        [requestedStudentId],
      ),
      dbQuery<Assessment>(
        `SELECT id, teacher_id, student_id, created_at, score_total, score_accuracy,
                score_context, score_lexical, score_grammar, status, saved
         FROM public.assessments
         WHERE student_id = $1 AND saved = true
         ORDER BY created_at DESC LIMIT 100`,
        [requestedStudentId],
      ),
      dbQueryOne<{ cnt: string }>(
        'SELECT count(*)::text AS cnt FROM public.assessments WHERE student_id = $1 AND saved = true',
        [requestedStudentId],
      ),
      dbQuery<Assessment>(
        `SELECT id, teacher_id, student_id, created_at, score_total, score_accuracy, score_fluency,
                score_prosodic, score_grammar, score_context, score_lexical, llm_feedback,
                teacher_note, status, saved, result_json
         FROM public.assessments
         WHERE student_id = $1 AND saved = true
         ORDER BY created_at DESC LIMIT 2`,
        [requestedStudentId],
      ),
    ]);

    const sessionRows = sessionsRes.rows;
    const assessRows = assessRes.rows;
    const totalSessions = Number(sessionCountRow?.cnt || sessionRows.length);
    const totalAssessments = Number(assessCountRow?.cnt || assessRows.length);

    const assessScores = assessRows.filter((a) => a.score_total != null);
    const sessionScores = sessionRows.filter((s) => s.score_total != null);
    const allTotal = [
      ...assessScores.map((a) => Number(a.score_total || 0)),
      ...sessionScores.map((s) => Number(s.score_total || 0)),
    ];
    const allPR = [
      ...assessScores.map((a) => Number(a.score_accuracy ?? a.score_total ?? 0)),
      ...sessionScores.map((s) => Number(s.score_accuracy ?? s.score_total ?? 0)),
    ];
    const allFC = [
      ...assessScores.filter((a) => a.score_context != null).map((a) => Number(a.score_context)),
      ...sessionScores.filter((s) => s.score_context != null).map((s) => Number(s.score_context)),
    ];
    const avgStr = (arr: number[]) =>
      arr.length ? (arr.reduce((sum, v) => sum + v, 0) / arr.length).toFixed(1) : '0.0';
    const avgOf = (vals: number[]) =>
      vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : null;

    const allSkillRows = [
      ...sessionRows.map((s) => ({
        acc: s.score_accuracy ?? s.score_total,
        ctx: s.score_context,
        lex: s.score_lexical,
        gra: s.score_grammar,
      })),
      ...assessRows.map((a) => ({
        acc: a.score_accuracy ?? a.score_total,
        ctx: a.score_context,
        lex: a.score_lexical,
        gra: a.score_grammar,
      })),
    ];

    return jsonResponse(200, {
      stats: {
        totalCompleted: totalSessions + totalAssessments,
        practiceCount: totalSessions,
        assessCount: totalAssessments,
        avgTotal: avgStr(allTotal),
        avgPR: avgStr(allPR),
        avgFC: avgStr(allFC),
      },
      skillMetrics: {
        acc: avgOf(allSkillRows.filter((r) => r.acc != null).map((r) => Number(r.acc))),
        ctx: avgOf(allSkillRows.filter((r) => r.ctx != null).map((r) => Number(r.ctx))),
        lex: avgOf(allSkillRows.filter((r) => r.lex != null).map((r) => Number(r.lex))),
        gra: avgOf(allSkillRows.filter((r) => r.gra != null).map((r) => Number(r.gra))),
      },
      trendSourceSessions: sessionRows.slice(0, 12),
      trendSourceAssessments: assessRows.slice(0, 12),
      recentSessions: sessionRows.slice(0, 3),
      recentAssessments: recentAssessRes.rows,
      totalSessions,
      totalAssessments,
    });
  }

  if (action === 'enrollments') {
    const memRes = await dbQuery<{
      class_id: string;
      status: ClassMemberStatus;
      joined_at: string;
    }>(
      `SELECT class_id, status, joined_at
       FROM public.class_members
       WHERE user_id = $1 AND member_role = 'student'
       ORDER BY joined_at DESC`,
      [requestedStudentId],
    );
    const memberships = memRes.rows;
    if (memberships.length === 0) return jsonResponse(200, { items: [] });

    const classIds = memberships.map((m) => m.class_id);
    const [classesRes, lessonsRes, attendanceRes, teachersLists] = await Promise.all([
      dbQuery<ClassRecord>('SELECT * FROM public.classes WHERE id = ANY($1::uuid[])', [classIds]),
      dbQuery<{ id: string; class_id: string }>('SELECT id, class_id FROM public.lessons WHERE class_id = ANY($1::uuid[])', [
        classIds,
      ]),
      dbQuery<{ lesson_id: string; status: AttendanceStatus }>(
        'SELECT lesson_id, status FROM public.lesson_attendance WHERE student_id = $1',
        [requestedStudentId],
      ),
      Promise.all(classIds.map((cid) => getClassTeachers(cid))),
    ]);

    const classMap = new Map(classesRes.rows.map((c) => [c.id, c]));
    const lessonToClass = new Map(lessonsRes.rows.map((l) => [l.id, l.class_id]));

    const out = memberships
      .map((m, idx) => {
        const cls = classMap.get(m.class_id);
        if (!cls) return null;
        const clsAtt = attendanceRes.rows.filter((a) => lessonToClass.get(a.lesson_id) === m.class_id);
        const present = clsAtt.filter((a) => a.status === 'present' || a.status === 'late').length;
        return {
          classInfo: cls,
          memberStatus: m.status,
          joinedAt: m.joined_at,
          teachers: teachersLists[idx] || [],
          attendancePresent: present,
          attendanceTotal: clsAtt.length,
        };
      })
      .filter(Boolean);

    return jsonResponse(200, { items: out });
  }

  if (action === 'assignments') {
    const [asgRes, sessRes] = await Promise.all([
      dbQuery<AssignmentRecord>(
        `SELECT a.*,
                json_build_object(
                  'id', qs.id, 'title', qs.title, 'level', qs.level,
                  'exam_type', qs.exam_type, 'is_published', qs.is_published
                ) AS question_set,
                json_build_object(
                  'id', c.id, 'name', c.name, 'code', c.code,
                  'course_type', c.course_type, 'status', c.status
                ) AS class_info,
                CASE WHEN l.id IS NOT NULL THEN json_build_object('id', l.id, 'lesson_no', l.lesson_no, 'title', l.title) ELSE NULL END AS lesson
         FROM public.assignments a
         JOIN public.class_members cm ON cm.class_id = a.class_id
         JOIN public.classes c ON c.id = a.class_id
         LEFT JOIN public.question_sets qs ON qs.id = a.set_id
         LEFT JOIN public.lessons l ON l.id = a.lesson_id
         WHERE cm.user_id = $1
           AND cm.member_role = 'student'
           AND cm.status = 'active'
           AND c.status = 'active'
         ORDER BY a.due_at ASC NULLS LAST`,
        [requestedStudentId],
      ),
      dbQuery<PracticeSession>(
        `SELECT id, assignment_id, mode, status, score_total, is_late,
                started_at, completed_at, teacher_comment
         FROM public.practice_sessions
         WHERE student_id = $1
           AND assignment_id IS NOT NULL
           AND status IN ('in_progress', 'completed', 'reviewed')
         ORDER BY completed_at DESC NULLS LAST`,
        [requestedStudentId],
      ),
    ]);

    const items = asgRes.rows.map((a) => {
      const allMine = sessRes.rows.filter((s) => s.assignment_id === a.id);
      const completedMine = allMine.filter((s) => s.status === 'completed' || s.status === 'reviewed');
      const hasDraft = allMine.some((s) => s.status === 'in_progress' && s.mode === a.mode);
      const scores = completedMine
        .map((s) => s.score_total)
        .filter((v): v is number => v != null && !Number.isNaN(Number(v)));
      const bestScore = scores.length > 0 ? Math.max(...scores) : null;
      return {
        ...a,
        used_attempts: completedMine.length,
        best_score: bestScore,
        latest_session: completedMine[0] || null,
        has_late_submission: completedMine.some((s) => Boolean(s.is_late)),
        has_draft: hasDraft,
      };
    });

    return jsonResponse(200, { items });
  }

  if (action === 'record') {
    const [profile, membershipsRes, attendanceRes, sessionsRes, assessmentsRes] = await Promise.all([
      dbQueryOne<Profile>(`SELECT ${PROFILE_SELECT_FIELDS} FROM public.profiles WHERE id = $1 LIMIT 1`, [
        requestedStudentId,
      ]),
      dbQuery<{
        id: string;
        class_id: string;
        status: ClassMemberStatus;
        joined_at: string;
        class_info: ClassRecord | null;
      }>(
        `SELECT cm.id, cm.class_id, cm.status, cm.joined_at, row_to_json(c.*) AS class_info
         FROM public.class_members cm
         JOIN public.classes c ON c.id = cm.class_id
         WHERE cm.user_id = $1 AND cm.member_role = 'student'
         ORDER BY cm.joined_at DESC`,
        [requestedStudentId],
      ),
      dbQuery<{ status: string }>(
        'SELECT status FROM public.lesson_attendance WHERE student_id = $1',
        [requestedStudentId],
      ),
      dbQuery<PracticeSession>(
        `SELECT ps.id, ps.student_id, ps.set_id, ps.assignment_id, ps.class_id, ps.is_late,
                ps.mode, ps.status, ps.score_total, ps.score_accuracy, ps.score_context,
                ps.score_lexical, ps.score_grammar, ps.exam_band, ps.teacher_comment,
                ps.started_at, ps.completed_at,
                json_build_object('id', qs.id, 'title', qs.title, 'exam_type', qs.exam_type, 'level', qs.level) AS question_set,
                CASE WHEN c.id IS NOT NULL THEN json_build_object('id', c.id, 'name', c.name, 'code', c.code) ELSE NULL END AS class_info
         FROM public.practice_sessions ps
         LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
         LEFT JOIN public.classes c ON c.id = ps.class_id
         WHERE ps.student_id = $1 AND ps.status IN ('completed', 'reviewed')
         ORDER BY ps.completed_at DESC NULLS LAST
         LIMIT 50`,
        [requestedStudentId],
      ),
      dbQuery<Assessment>(
        `SELECT a.*,
                CASE WHEN t.id IS NOT NULL THEN json_build_object('id', t.id, 'full_name', t.full_name, 'email', t.email) ELSE NULL END AS teacher,
                CASE WHEN s.id IS NOT NULL THEN json_build_object('id', s.id, 'full_name', s.full_name, 'email', s.email) ELSE NULL END AS student
         FROM public.assessments a
         LEFT JOIN public.profiles t ON t.id = a.teacher_id
         LEFT JOIN public.profiles s ON s.id = a.student_id
         WHERE a.student_id = $1 AND a.saved = true
         ORDER BY a.created_at DESC LIMIT 50`,
        [requestedStudentId],
      ),
    ]);

    if (!profile) return jsonResponse(404, { error: 'Không tìm thấy học viên.' });

    const classHistory = await Promise.all(
      membershipsRes.rows
        .filter((m) => Boolean(m.class_info))
        .map(async (m) => ({
          membershipId: m.id,
          classInfo: m.class_info as ClassRecord,
          membershipStatus: m.status,
          joinedAt: m.joined_at,
          teachers: await getClassTeachers(m.class_id),
        })),
    );

    let present = 0;
    let late = 0;
    let absent = 0;
    let excused = 0;
    for (const r of attendanceRes.rows) {
      if (r.status === 'present') present++;
      else if (r.status === 'late') late++;
      else if (r.status === 'absent') absent++;
      else if (r.status === 'excused') excused++;
    }
    const attTotal = attendanceRes.rows.length;
    const attRate = attTotal > 0 ? Math.round(((present + late) / attTotal) * 100) : null;

    const allScores = [
      ...sessionsRes.rows.map((s) => s.score_total),
      ...assessmentsRes.rows.map((a) => a.score_total),
    ]
      .map((v) => (v != null && !Number.isNaN(Number(v)) ? Number(v) : null))
      .filter((v): v is number => v !== null);

    const avgBand =
      allScores.length > 0
        ? Math.round((allScores.reduce((a, b) => a + b, 0) / allScores.length) * 10) / 10
        : null;

    return jsonResponse(200, {
      profile,
      classHistory,
      attendance: { total: attTotal, present, late, absent, excused, rate: attRate },
      practiceSessions: sessionsRes.rows,
      assessments: assessmentsRes.rows,
      avgBand,
      totalCompletedCount: sessionsRes.rows.length + assessmentsRes.rows.length,
    });
  }

  return jsonResponse(400, { error: 'Action không hợp lệ.' });
}
