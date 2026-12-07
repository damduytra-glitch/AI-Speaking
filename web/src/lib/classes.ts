import { apiFetch } from './apiClient';
import type { PaginatedResult } from './pagination';
import type {
  Assessment,
  AssignmentRecord,
  AttendanceStatus,
  ClassMemberRecord,
  ClassMemberRole,
  ClassMemberStatus,
  ClassRecord,
  ClassStatus,
  ClassStudentSummaryRow,
  ClassroomAnalysisRecord,
  ClassroomAnalysisResult,
  ExamType,
  LessonAttendanceRecord,
  LessonRecord,
  LessonStatus,
  PracticeSession,
  Profile,
  QuestionSet,
  SessionMode,
} from './types';

export function generateClassCode(courseType: ExamType = 'ielts'): string {
  const prefix =
    courseType === 'ielts'
      ? 'IELTS'
      : courseType === 'vstep'
        ? 'VSTEP'
        : courseType === 'toeic'
          ? 'TOEIC'
          : 'CLS';
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${rand}`;
}

/* ── ADMIN: CLASSES CRUD & ROSTER ────────────────────────── */
export async function fetchClassesPage({
  page = 1,
  pageSize = 10,
  search = '',
  courseType = '',
  status = '',
}: {
  page?: number;
  pageSize?: number;
  search?: string;
  courseType?: '' | ExamType;
  status?: '' | ClassStatus;
} = {}): Promise<PaginatedResult<ClassRecord>> {
  const params = new URLSearchParams({
    mode: 'page',
    page: String(page),
    pageSize: String(pageSize),
    search,
    courseType,
    status,
  });
  return apiFetch<PaginatedResult<ClassRecord>>(`/api/classes?${params.toString()}`, {
    cache: 'no-store',
  });
}

export async function createClass(payload: {
  name: string;
  code: string;
  description?: string | null;
  course_type: ExamType;
  target_band?: number | null;
  schedule_text?: string | null;
  status?: ClassStatus;
  start_date?: string | null;
  end_date?: string | null;
  created_by: string;
}): Promise<ClassRecord> {
  return apiFetch<ClassRecord>('/api/classes', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateClass(
  classId: string,
  payload: Partial<{
    name: string;
    code: string;
    description: string | null;
    course_type: ExamType;
    target_band: number | null;
    schedule_text: string | null;
    status: ClassStatus;
    start_date: string | null;
    end_date: string | null;
  }>,
): Promise<ClassRecord> {
  return apiFetch<ClassRecord>(`/api/classes/${encodeURIComponent(classId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'update_class', ...payload }),
  });
}

export async function deleteClass(classId: string): Promise<void> {
  await apiFetch(`/api/classes/${encodeURIComponent(classId)}?action=delete_class`, {
    method: 'DELETE',
  });
}

export async function fetchClassMembers(classId: string): Promise<ClassMemberRecord[]> {
  const res = await apiFetch<{ items: ClassMemberRecord[] }>(
    `/api/classes/${encodeURIComponent(classId)}?resource=members`,
    { cache: 'no-store' },
  );
  return res.items || [];
}

export async function addClassMembersBulk(
  classId: string,
  userIds: string[],
  memberRole: ClassMemberRole,
): Promise<void> {
  if (userIds.length === 0) return;
  await apiFetch(`/api/classes/${encodeURIComponent(classId)}`, {
    method: 'POST',
    body: JSON.stringify({
      action: 'add_members',
      user_ids: userIds,
      member_role: memberRole,
    }),
  });
}

export async function updateClassMember(
  memberId: string,
  updates: Partial<{ member_role: ClassMemberRole; status: ClassMemberStatus }>,
  classId?: string,
): Promise<void> {
  // classId optional fallback uses placeholder UUID only if provided; look up via passed classId or endpoint
  const targetClassId = classId || memberId;
  await apiFetch(`/api/classes/${encodeURIComponent(targetClassId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      action: 'update_member',
      member_id: memberId,
      ...updates,
    }),
  });
}

export async function removeClassMember(memberId: string, classId?: string): Promise<void> {
  const targetClassId = classId || memberId;
  await apiFetch(
    `/api/classes/${encodeURIComponent(targetClassId)}?action=remove_member&targetId=${encodeURIComponent(memberId)}`,
    { method: 'DELETE' },
  );
}

export async function fetchActiveProfilesForRoster(): Promise<{
  teachers: Profile[];
  students: Profile[];
  assignedStudentIds: Set<string>;
}> {
  const res = await apiFetch<{
    teachers: Profile[];
    students: Profile[];
    assignedStudentIds: string[];
  }>('/api/classes?mode=roster-profiles', { cache: 'no-store' });
  return {
    teachers: res.teachers || [],
    students: res.students || [],
    assignedStudentIds: new Set(res.assignedStudentIds || []),
  };
}

/* ── TEACHER & ADMIN: MY CLASSES ─────────────────────────── */
export async function fetchMyManagedClasses(
  userId: string,
  role: 'admin' | 'teacher',
): Promise<ClassRecord[]> {
  void userId;
  void role;
  const res = await apiFetch<{ items: ClassRecord[] }>('/api/classes?mode=managed', {
    cache: 'no-store',
  });
  return res.items || [];
}

/* ── LESSONS & ATTENDANCE ────────────────────────────────── */
export async function fetchClassLessons(classId: string): Promise<LessonRecord[]> {
  const res = await apiFetch<{ items: LessonRecord[] }>(
    `/api/classes/${encodeURIComponent(classId)}?resource=lessons`,
    { cache: 'no-store' },
  );
  return res.items || [];
}

export async function createLesson(payload: {
  class_id: string;
  lesson_no: number;
  title: string;
  scheduled_at?: string | null;
  summary_notes?: string | null;
  status?: LessonStatus;
  created_by: string;
}): Promise<LessonRecord> {
  return apiFetch<LessonRecord>(`/api/classes/${encodeURIComponent(payload.class_id)}`, {
    method: 'POST',
    body: JSON.stringify({ action: 'create_lesson', ...payload }),
  });
}

export async function updateLesson(
  lessonId: string,
  payload: Partial<{
    lesson_no: number;
    title: string;
    scheduled_at: string | null;
    summary_notes: string | null;
    status: LessonStatus;
  }>,
  classId?: string,
): Promise<LessonRecord> {
  return apiFetch<LessonRecord>(`/api/classes/${encodeURIComponent(classId || lessonId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'update_lesson', lesson_id: lessonId, ...payload }),
  });
}

export async function deleteLesson(lessonId: string, classId?: string): Promise<void> {
  await apiFetch(
    `/api/classes/${encodeURIComponent(classId || lessonId)}?action=delete_lesson&targetId=${encodeURIComponent(lessonId)}`,
    { method: 'DELETE' },
  );
}

export async function saveLessonAttendanceBulk(
  lessonId: string,
  _markedBy: string,
  entries: Array<{ student_id: string; status: AttendanceStatus; note?: string | null }>,
  classId?: string,
): Promise<LessonAttendanceRecord[]> {
  if (entries.length === 0) return [];
  const res = await apiFetch<{ items: LessonAttendanceRecord[] }>(
    `/api/classes/${encodeURIComponent(classId || lessonId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        action: 'save_attendance',
        lesson_id: lessonId,
        entries,
      }),
    },
  );
  return res.items || [];
}

/* ── ASSIGNMENTS ─────────────────────────────────────────── */
export async function fetchClassAssignments(classId: string): Promise<AssignmentRecord[]> {
  const res = await apiFetch<{ items: AssignmentRecord[] }>(
    `/api/classes/${encodeURIComponent(classId)}?resource=assignments`,
    { cache: 'no-store' },
  );
  return res.items || [];
}

export async function fetchAssignableQuestionSets(): Promise<QuestionSet[]> {
  const res = await apiFetch<{ items: QuestionSet[] }>('/api/classes?mode=assignable-sets', {
    cache: 'no-store',
  });
  return res.items || [];
}

export async function createAssignment(payload: {
  class_id: string;
  lesson_id?: string | null;
  set_id: string;
  title: string;
  instructions?: string | null;
  mode: SessionMode;
  due_at?: string | null;
  max_attempts: number;
  min_band_target?: number | null;
  assigned_by: string;
}): Promise<AssignmentRecord> {
  return apiFetch<AssignmentRecord>(`/api/classes/${encodeURIComponent(payload.class_id)}`, {
    method: 'POST',
    body: JSON.stringify({ action: 'create_assignment', ...payload }),
  });
}

export async function updateAssignment(
  assignmentId: string,
  payload: Partial<{
    lesson_id: string | null;
    set_id: string;
    title: string;
    instructions: string | null;
    mode: SessionMode;
    due_at: string | null;
    max_attempts: number;
    min_band_target: number | null;
  }>,
  classId?: string,
): Promise<AssignmentRecord> {
  return apiFetch<AssignmentRecord>(`/api/classes/${encodeURIComponent(classId || assignmentId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'update_assignment', assignment_id: assignmentId, ...payload }),
  });
}

export async function deleteAssignment(assignmentId: string, classId?: string): Promise<void> {
  await apiFetch(
    `/api/classes/${encodeURIComponent(classId || assignmentId)}?action=delete_assignment&targetId=${encodeURIComponent(assignmentId)}`,
    { method: 'DELETE' },
  );
}

/* ── CLASS WORKSPACE AGGREGATION & MATRIX ────────────────── */
export interface ClassWorkspaceBundle {
  classInfo: ClassRecord;
  members: ClassMemberRecord[];
  lessons: LessonRecord[];
  attendance: LessonAttendanceRecord[];
  assignments: AssignmentRecord[];
  sessions: PracticeSession[];
  assessments: Assessment[];
  analyses: ClassroomAnalysisRecord[];
  studentRows: ClassStudentSummaryRow[];
  skillAverages: {
    avgTotal: number | null;
    avgP: number | null;
    avgFC: number | null;
    avgLR: number | null;
    avgGRA: number | null;
  };
}

export async function fetchClassWorkspaceBundle(classId: string): Promise<ClassWorkspaceBundle> {
  return apiFetch<ClassWorkspaceBundle>(
    `/api/classes/${encodeURIComponent(classId)}?resource=workspace`,
    { cache: 'no-store' },
  );
}

/* ── TEACHER GLOBAL REVIEW INBOX ─────────────────────────── */
export async function fetchTeacherReviewInbox({
  page = 1,
  pageSize = 10,
  status = 'completed',
  scope = 'assignments',
  classId = '',
  search = '',
}: {
  teacherId?: string;
  role?: 'admin' | 'teacher';
  page?: number;
  pageSize?: number;
  status?: 'completed' | 'reviewed' | 'all';
  scope?: 'assignments' | 'self_practice';
  classId?: string;
  search?: string;
} = {}): Promise<PaginatedResult<PracticeSession>> {
  const params = new URLSearchParams({
    mode: 'list',
    page: String(page),
    pageSize: String(pageSize),
    status,
    scope,
    classId,
    search,
  });
  return apiFetch<PaginatedResult<PracticeSession>>(
    `/api/classes/review-inbox?${params.toString()}`,
    { cache: 'no-store' },
  );
}

export async function countPendingReviewsForTeacher(
  teacherId?: string,
  role: 'admin' | 'teacher' = 'teacher',
): Promise<number> {
  void role;
  try {
    const params = new URLSearchParams({
      mode: 'count',
      ...(teacherId ? { teacherId } : {}),
    });
    const res = await apiFetch<{ count: number }>(
      `/api/classes/review-inbox?${params.toString()}`,
      { cache: 'no-store' },
    );
    return res.count || 0;
  } catch {
    return 0;
  }
}

/* ── CLASSROOM EN/VI ANALYSIS PERSISTENCE ────────────────── */
export async function saveClassroomAnalysis(payload: {
  class_id?: string | null;
  lesson_id?: string | null;
  teacher_id: string;
  file_name: string;
  result: ClassroomAnalysisResult;
}): Promise<ClassroomAnalysisRecord> {
  return apiFetch<ClassroomAnalysisRecord>('/api/classroom-analyses', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchClassroomAnalysesPage({
  page = 1,
  pageSize = 10,
  classId = '',
}: {
  page?: number;
  pageSize?: number;
  classId?: string;
} = {}): Promise<PaginatedResult<ClassroomAnalysisRecord>> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    classId,
  });
  return apiFetch<PaginatedResult<ClassroomAnalysisRecord>>(
    `/api/classroom-analyses?${params.toString()}`,
    { cache: 'no-store' },
  );
}

export async function deleteClassroomAnalysis(id: string): Promise<void> {
  await apiFetch(`/api/classroom-analyses?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/* ── STUDENT: MY CLASSES & ASSIGNMENTS ───────────────────── */
export interface StudentClassEnrollment {
  classInfo: ClassRecord;
  memberStatus: ClassMemberStatus;
  joinedAt: string;
  teachers: Array<{ user_id: string; full_name: string; email: string; member_role: string }>;
  attendancePresent: number;
  attendanceTotal: number;
}

export async function fetchStudentClassEnrollments(studentId: string): Promise<StudentClassEnrollment[]> {
  const params = new URLSearchParams({ action: 'enrollments', studentId });
  const res = await apiFetch<{ items: StudentClassEnrollment[] }>(
    `/api/student/data?${params.toString()}`,
    { cache: 'no-store' },
  );
  return res.items || [];
}

export const fetchStudentClasses = fetchStudentClassEnrollments;

export async function fetchStudentAssignments(studentId: string): Promise<AssignmentRecord[]> {
  const params = new URLSearchParams({ action: 'assignments', studentId });
  const res = await apiFetch<{ items: AssignmentRecord[] }>(
    `/api/student/data?${params.toString()}`,
    { cache: 'no-store' },
  );
  return res.items || [];
}

/* ── CSV EXPORT (UTF-8 BOM FOR EXCEL) ────────────────────── */
export function exportClassReportCsv(bundle: ClassWorkspaceBundle): void {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const headers = [
    'Họ tên Học viên',
    'Email',
    'Mẫu giọng',
    'Chuyên cần',
    'Bài tập hoàn thành',
    'Band TB',
    'P (Phát âm)',
    'FC (Trôi chảy)',
    'LR (Từ vựng)',
    'GRA (Ngữ pháp)',
    ...bundle.assignments.map((a) => `BT: ${a.title}`),
    'Cảnh báo',
  ];

  const rows = bundle.studentRows.map((row) => {
    const attStr =
      row.attendanceRate != null
        ? `${row.attendancePresent}/${row.attendanceTotal} (${row.attendanceRate}%)`
        : '--';
    const asgStr = `${row.assignmentsCompleted}/${row.assignmentsTotal}`;
    return [
      esc(row.student.full_name),
      esc(row.student.email),
      esc(row.student.voice_enrolled ? 'Đã có' : 'Chưa có'),
      esc(attStr),
      esc(asgStr),
      esc(row.avgBand != null ? row.avgBand.toFixed(1) : '--'),
      esc(row.avgP != null ? row.avgP.toFixed(1) : '--'),
      esc(row.avgFC != null ? row.avgFC.toFixed(1) : '--'),
      esc(row.avgLR != null ? row.avgLR.toFixed(1) : '--'),
      esc(row.avgGRA != null ? row.avgGRA.toFixed(1) : '--'),
      ...bundle.assignments.map((a) => {
        const cell = row.cells[a.id];
        if (!cell || cell.status === 'not_submitted') return esc('Chưa nộp');
        const scoreStr = cell.bestScore != null ? cell.bestScore.toFixed(1) : '--';
        const lateTag = cell.isLate ? ' (Trễ)' : '';
        return esc(`${scoreStr}${lateTag}`);
      }),
      esc(row.riskReasons.join('; ')),
    ].join(',');
  });

  const csvContent = '\uFEFF' + [headers.map(esc).join(','), ...rows].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safeCode = (bundle.classInfo.code || 'class').replace(/[^a-zA-Z0-9_-]/g, '_');
  a.download = `BaoCao_Lop_${safeCode}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
