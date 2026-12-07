import { dbQuery, dbQueryOne } from './db';
import type {
  Assessment,
  AssignmentCellSummary,
  AssignmentRecord,
  ClassMemberRecord,
  ClassMemberRole,
  ClassMemberStatus,
  ClassRecord,
  ClassStudentSummaryRow,
  ClassroomAnalysisRecord,
  LessonAttendanceRecord,
  LessonRecord,
  PracticeSession,
  Profile,
} from '@/lib/types';

function avgNums(nums: Array<number | null | undefined>): number | null {
  const valid = nums
    .filter((v): v is number => v != null && !Number.isNaN(Number(v)))
    .map(Number);
  if (valid.length === 0) return null;
  return Number((valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(1));
}

export async function enrichClassesWithStats(
  classes: ClassRecord[],
  currentUserId?: string,
): Promise<ClassRecord[]> {
  if (classes.length === 0) return [];
  const classIds = classes.map((c) => c.id);

  const [membersRes, assignmentsRes, sessionsRes, analysesRes] = await Promise.all([
    dbQuery<{
      class_id: string;
      user_id: string;
      member_role: ClassMemberRole;
      status: ClassMemberStatus;
      full_name: string | null;
    }>(
      `SELECT cm.class_id, cm.user_id, cm.member_role, cm.status, p.full_name
       FROM public.class_members cm
       LEFT JOIN public.profiles p ON p.id = cm.user_id
       WHERE cm.class_id = ANY($1::uuid[]) AND cm.status IN ('active', 'completed')`,
      [classIds],
    ),
    dbQuery<{ id: string; class_id: string }>(
      'SELECT id, class_id FROM public.assignments WHERE class_id = ANY($1::uuid[])',
      [classIds],
    ),
    dbQuery<{
      id: string;
      class_id: string;
      student_id: string;
      assignment_id: string | null;
      status: string;
      score_total: number | null;
      completed_at: string | null;
      started_at: string | null;
    }>(
      `SELECT id, class_id, student_id, assignment_id, status, score_total, completed_at, started_at
       FROM public.practice_sessions
       WHERE class_id = ANY($1::uuid[]) AND status IN ('completed', 'reviewed')`,
      [classIds],
    ),
    dbQuery<{ class_id: string }>(
      'SELECT class_id FROM public.classroom_analyses WHERE class_id = ANY($1::uuid[])',
      [classIds],
    ),
  ]);

  return classes.map((cls) => {
    const clsMembers = membersRes.rows.filter((m) => m.class_id === cls.id);
    const activeTeachers = clsMembers.filter(
      (m) => (m.member_role === 'lead_teacher' || m.member_role === 'assistant') && m.status === 'active',
    );
    const activeStudents = clsMembers.filter(
      (m) => m.member_role === 'student' && m.status === 'active',
    );
    const clsAssignments = assignmentsRes.rows.filter((a) => a.class_id === cls.id);
    const clsSessions = sessionsRes.rows.filter((s) => s.class_id === cls.id);

    const bestByStudentAssignment = new Map<string, (typeof clsSessions)[number]>();
    const looseSessions: typeof clsSessions = [];
    for (const s of clsSessions) {
      if (!s.assignment_id) {
        looseSessions.push(s);
        continue;
      }
      const key = `${s.student_id}:${s.assignment_id}`;
      const existing = bestByStudentAssignment.get(key);
      if (
        !existing ||
        Number(s.score_total ?? -1) > Number(existing.score_total ?? -1) ||
        (Number(s.score_total ?? -1) === Number(existing.score_total ?? -1) &&
          new Date(s.completed_at || s.started_at || 0).getTime() >
            new Date(existing.completed_at || existing.started_at || 0).getTime())
      ) {
        bestByStudentAssignment.set(key, s);
      }
    }
    const avgBand = avgNums([
      ...Array.from(bestByStudentAssignment.values()).map((s) => s.score_total),
      ...looseSessions.map((s) => s.score_total),
    ]);
    const pendingReview = clsSessions.filter(
      (s) => s.status === 'completed' && s.assignment_id != null,
    ).length;

    const leadTeacher = activeTeachers.find((t) => t.member_role === 'lead_teacher') || activeTeachers[0];
    const myMem = currentUserId ? clsMembers.find((m) => m.user_id === currentUserId) : undefined;

    return {
      ...cls,
      student_count: activeStudents.length,
      teacher_count: activeTeachers.length,
      assignment_count: clsAssignments.length,
      analysis_count: analysesRes.rows.filter((a) => a.class_id === cls.id).length,
      pending_review_count: pendingReview,
      avg_band: avgBand,
      lead_teacher_name: leadTeacher?.full_name || null,
      my_member_role: myMem?.member_role ?? undefined,
    };
  });
}

export async function fetchClassMembersList(classId: string): Promise<ClassMemberRecord[]> {
  const res = await dbQuery<ClassMemberRecord & { profile: Profile | null }>(
    `SELECT cm.*,
            CASE WHEN p.id IS NOT NULL THEN json_build_object(
              'id', p.id, 'role', p.role, 'status', p.status,
              'full_name', p.full_name, 'email', p.email, 'phone', p.phone,
              'voice_enrolled', p.voice_enrolled, 'student_code', p.student_code,
              'entry_level', p.entry_level, 'target_band', p.target_band
            ) ELSE NULL END AS profile
     FROM public.class_members cm
     LEFT JOIN public.profiles p ON p.id = cm.user_id
     WHERE cm.class_id = $1
     ORDER BY cm.member_role ASC, cm.joined_at ASC`,
    [classId],
  );
  return res.rows;
}

export async function fetchClassLessonsList(classId: string): Promise<LessonRecord[]> {
  const res = await dbQuery<LessonRecord>(
    'SELECT * FROM public.lessons WHERE class_id = $1 ORDER BY lesson_no ASC, created_at ASC',
    [classId],
  );
  return res.rows;
}

export async function fetchClassAssignmentsList(classId: string): Promise<AssignmentRecord[]> {
  const res = await dbQuery<AssignmentRecord>(
    `SELECT a.*,
            json_build_object(
              'id', qs.id, 'title', qs.title, 'level', qs.level,
              'exam_type', qs.exam_type, 'is_published', qs.is_published
            ) AS question_set,
            CASE WHEN l.id IS NOT NULL THEN json_build_object('id', l.id, 'lesson_no', l.lesson_no, 'title', l.title) ELSE NULL END AS lesson
     FROM public.assignments a
     LEFT JOIN public.question_sets qs ON qs.id = a.set_id
     LEFT JOIN public.lessons l ON l.id = a.lesson_id
     WHERE a.class_id = $1
     ORDER BY a.created_at DESC`,
    [classId],
  );
  return res.rows;
}

export async function buildClassWorkspaceBundle(classId: string) {
  const [classInfo, members, lessons, assignments, sessionsRes, assessmentsRes, analysesRes] =
    await Promise.all([
      dbQueryOne<ClassRecord>('SELECT * FROM public.classes WHERE id = $1 LIMIT 1', [classId]),
      fetchClassMembersList(classId),
      fetchClassLessonsList(classId),
      fetchClassAssignmentsList(classId),
      dbQuery<PracticeSession>(
        `SELECT ps.id, ps.student_id, ps.set_id, ps.assignment_id, ps.class_id, ps.is_late,
                ps.mode, ps.status, ps.score_total, ps.score_accuracy, ps.score_fluency,
                ps.score_prosodic, ps.score_grammar, ps.score_context, ps.score_lexical,
                ps.exam_band, ps.teacher_comment, ps.reviewed_by, ps.reviewed_at,
                ps.started_at, ps.completed_at,
                json_build_object('id', qs.id, 'title', qs.title, 'level', qs.level, 'exam_type', qs.exam_type) AS question_set
         FROM public.practice_sessions ps
         LEFT JOIN public.question_sets qs ON qs.id = ps.set_id
         WHERE ps.class_id = $1 AND ps.status IN ('completed', 'reviewed')
         ORDER BY ps.completed_at DESC NULLS LAST`,
        [classId],
      ),
      dbQuery<Assessment>(
        `SELECT a.*,
                CASE WHEN t.id IS NOT NULL THEN json_build_object('id', t.id, 'full_name', t.full_name, 'email', t.email) ELSE NULL END AS teacher,
                CASE WHEN s.id IS NOT NULL THEN json_build_object('id', s.id, 'full_name', s.full_name, 'email', s.email) ELSE NULL END AS student
         FROM public.assessments a
         LEFT JOIN public.profiles t ON t.id = a.teacher_id
         LEFT JOIN public.profiles s ON s.id = a.student_id
         WHERE a.class_id = $1 AND a.saved = true
         ORDER BY a.created_at DESC`,
        [classId],
      ),
      dbQuery<ClassroomAnalysisRecord>(
        `SELECT ca.*,
                CASE WHEN l.id IS NOT NULL THEN json_build_object('id', l.id, 'lesson_no', l.lesson_no, 'title', l.title) ELSE NULL END AS lesson,
                CASE WHEN t.id IS NOT NULL THEN json_build_object('id', t.id, 'full_name', t.full_name, 'email', t.email) ELSE NULL END AS teacher
         FROM public.classroom_analyses ca
         LEFT JOIN public.lessons l ON l.id = ca.lesson_id
         LEFT JOIN public.profiles t ON t.id = ca.teacher_id
         WHERE ca.class_id = $1
         ORDER BY ca.created_at DESC`,
        [classId],
      ),
    ]);

  if (!classInfo) {
    throw new Error('Không tìm thấy lớp học.');
  }

  const lessonIds = lessons.map((l) => l.id);
  const attendance =
    lessonIds.length > 0
      ? (
          await dbQuery<LessonAttendanceRecord>(
            'SELECT * FROM public.lesson_attendance WHERE lesson_id = ANY($1::uuid[])',
            [lessonIds],
          )
        ).rows
      : [];

  const sessions = sessionsRes.rows;
  const assessments = assessmentsRes.rows;
  const analyses = analysesRes.rows;

  const studentMembers = members.filter((m) => m.member_role === 'student' && m.profile);
  const activeStudentIdsSet = new Set(
    studentMembers.filter((m) => m.status !== 'dropped').map((m) => m.user_id),
  );
  const effectiveClassSessions: PracticeSession[] = [];
  const nowMs = Date.now();

  const studentRows: ClassStudentSummaryRow[] = studentMembers.map((m) => {
    const stu = m.profile as Profile;
    const isDropped = m.status === 'dropped';
    const stuAtt = attendance.filter((a) => a.student_id === stu.id);
    const presentCount = stuAtt.filter((a) => a.status === 'present' || a.status === 'late').length;
    const attTotal = stuAtt.length;
    const attRate = attTotal > 0 ? Math.round((presentCount / attTotal) * 100) : null;

    const stuSessions = sessions.filter((s) => s.student_id === stu.id);
    const stuAssessments = assessments.filter((a) => a.student_id === stu.id);

    const cells: Record<string, AssignmentCellSummary> = {};
    let assignmentsCompleted = 0;
    let overdueMissingCount = 0;

    for (const asg of assignments) {
      const attempts = stuSessions.filter((s) => s.assignment_id === asg.id);
      if (attempts.length === 0) {
        cells[asg.id] = {
          assignmentId: asg.id,
          bestSessionId: null,
          bestScore: null,
          attemptsUsed: 0,
          status: 'not_submitted',
          isLate: false,
        };
        if (asg.due_at && new Date(asg.due_at).getTime() < nowMs) {
          overdueMissingCount++;
        }
      } else {
        assignmentsCompleted++;
        const sortedByBest = [...attempts].sort(
          (a, b) => Number(b.score_total || 0) - Number(a.score_total || 0),
        );
        const best = sortedByBest[0];
        const anyReviewed = attempts.some((s) => s.status === 'reviewed');
        cells[asg.id] = {
          assignmentId: asg.id,
          bestSessionId: best.id,
          bestScore: best.score_total != null ? Number(best.score_total) : null,
          attemptsUsed: attempts.length,
          status: anyReviewed ? 'reviewed' : 'pending_review',
          isLate: Boolean(best.is_late),
        };
      }
    }

    const bestAssignmentSessions = assignments
      .map((asg) => {
        const bestId = cells[asg.id]?.bestSessionId;
        return bestId ? stuSessions.find((s) => s.id === bestId) || null : null;
      })
      .filter((s): s is PracticeSession => Boolean(s));
    const nonAssignmentSessions = stuSessions.filter((s) => !s.assignment_id);
    const effectiveStuSessions = [...bestAssignmentSessions, ...nonAssignmentSessions];

    if (activeStudentIdsSet.has(stu.id)) {
      effectiveClassSessions.push(...effectiveStuSessions);
    }

    const combinedScores = [
      ...effectiveStuSessions.map((s) => ({
        total: s.score_total,
        p: s.score_accuracy,
        fc: s.score_context,
        lr: s.score_lexical,
        gra: s.score_grammar,
      })),
      ...stuAssessments.map((a) => ({
        total: a.score_total,
        p: a.score_accuracy,
        fc: a.score_context,
        lr: a.score_lexical,
        gra: a.score_grammar,
      })),
    ];

    const avgBand = avgNums(combinedScores.map((r) => r.total));
    const avgP = avgNums(combinedScores.map((r) => r.p));
    const avgFC = avgNums(combinedScores.map((r) => r.fc));
    const avgLR = avgNums(combinedScores.map((r) => r.lr));
    const avgGRA = avgNums(combinedScores.map((r) => r.gra));

    const riskReasons: string[] = [];
    if (!isDropped) {
      if (classInfo.target_band != null && avgBand != null && avgBand <= Number(classInfo.target_band) - 1.0) {
        riskReasons.push(`Thấp hơn mục tiêu (${avgBand.toFixed(1)} / ${Number(classInfo.target_band).toFixed(1)})`);
      }
      if (overdueMissingCount > 0) {
        riskReasons.push(`Chưa nộp ${overdueMissingCount} bài quá hạn`);
      }
      if (attRate != null && attRate < 75) {
        riskReasons.push(`Chuyên cần thấp (${attRate}%)`);
      }
    }

    return {
      student: stu,
      memberStatus: m.status,
      attendancePresent: presentCount,
      attendanceTotal: attTotal,
      attendanceRate: attRate,
      assignmentsCompleted,
      assignmentsTotal: assignments.length,
      avgBand,
      avgP,
      avgFC,
      avgLR,
      avgGRA,
      cells,
      isAtRisk: riskReasons.length > 0,
      riskReasons,
    };
  });

  const allScoreItems = [
    ...effectiveClassSessions.map((s) => ({
      total: s.score_total,
      p: s.score_accuracy,
      fc: s.score_context,
      lr: s.score_lexical,
      gra: s.score_grammar,
    })),
    ...assessments.map((a) => ({
      total: a.score_total,
      p: a.score_accuracy,
      fc: a.score_context,
      lr: a.score_lexical,
      gra: a.score_grammar,
    })),
  ];

  return {
    classInfo,
    members,
    lessons,
    attendance,
    assignments,
    sessions,
    assessments,
    analyses,
    studentRows,
    skillAverages: {
      avgTotal: avgNums(allScoreItems.map((x) => x.total)),
      avgP: avgNums(allScoreItems.map((x) => x.p)),
      avgFC: avgNums(allScoreItems.map((x) => x.fc)),
      avgLR: avgNums(allScoreItems.map((x) => x.lr)),
      avgGRA: avgNums(allScoreItems.map((x) => x.gra)),
    },
  };
}
