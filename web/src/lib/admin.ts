import { apiFetch } from './apiClient';
import type { PaginatedResult } from './pagination';
import type {
  Assessment,
  AssessmentResultJson,
  ExamType,
  PracticeSession,
  Profile,
  QuestionSet,
} from './types';

export interface AdminOverviewStats {
  totalUsers: number;
  studentCount: number;
  activeTeacherCount: number;
  pendingTeacherCount: number;
  activeClassCount: number;
  otherUserCount: number;
  voiceReadyNonAdminCount: number;
  nonAdminTotalCount: number;
  questionSetCount: number;
  formatCounts: Record<ExamType, number>;
  savedAssessmentCount: number;
  draftAssessmentCount: number;
  avgAssessmentScore: string;
  practiceSessionCount: number;
  examSessionCount: number;
  pendingTeachers: Profile[];
}

export async function fetchAdminOverviewStats(): Promise<AdminOverviewStats> {
  return apiFetch<AdminOverviewStats>('/api/admin/dashboard?resource=overview', {
    cache: 'no-store',
  });
}

export async function fetchAdminTeacherDirectory(includeVoiceEmbeddings = false): Promise<Profile[]> {
  const params = new URLSearchParams({
    resource: 'teachers',
    includeVoiceEmbeddings: String(includeVoiceEmbeddings),
  });
  const res = await apiFetch<{ items: Profile[] }>(`/api/admin/dashboard?${params.toString()}`, {
    cache: 'no-store',
  });
  return res.items || [];
}

export async function fetchAdminUsersPage({
  page = 1,
  pageSize = 10,
  search = '',
  role = '',
  status = '',
  voice = '',
}: {
  page?: number;
  pageSize?: number;
  search?: string;
  role?: string;
  status?: string;
  voice?: string;
} = {}): Promise<PaginatedResult<Profile>> {
  const params = new URLSearchParams({
    resource: 'users',
    page: String(page),
    pageSize: String(pageSize),
    search,
    role,
    status,
    voice,
  });
  return apiFetch<PaginatedResult<Profile>>(`/api/admin/dashboard?${params.toString()}`, {
    cache: 'no-store',
  });
}

export async function fetchAdminQuestionSetsPage({
  page = 1,
  pageSize = 8,
  search = '',
  publishFilter = '',
}: {
  page?: number;
  pageSize?: number;
  search?: string;
  publishFilter?: string;
} = {}): Promise<PaginatedResult<QuestionSet>> {
  const params = new URLSearchParams({
    resource: 'question-sets',
    page: String(page),
    pageSize: String(pageSize),
    search,
    publishFilter,
  });
  return apiFetch<PaginatedResult<QuestionSet>>(`/api/admin/dashboard?${params.toString()}`, {
    cache: 'no-store',
  });
}

export async function fetchAdminPracticeSessionsPage({
  page = 1,
  pageSize = 10,
  search = '',
  mode = '',
}: {
  page?: number;
  pageSize?: number;
  search?: string;
  mode?: string;
} = {}): Promise<PaginatedResult<PracticeSession>> {
  const params = new URLSearchParams({
    resource: 'practice-sessions',
    page: String(page),
    pageSize: String(pageSize),
    search,
    mode,
  });
  return apiFetch<PaginatedResult<PracticeSession>>(`/api/admin/dashboard?${params.toString()}`, {
    cache: 'no-store',
  });
}

export async function deletePracticeSessionByAdmin(sessionId: string): Promise<void> {
  await apiFetch(`/api/admin/dashboard?action=session&id=${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}

export async function fetchAdminAssessmentsPage({
  page = 1,
  pageSize = 10,
  search = '',
  teacherId = '',
  savedFilter = '',
  scoreFilter = '',
}: {
  page?: number;
  pageSize?: number;
  search?: string;
  teacherId?: string;
  savedFilter?: '' | 'saved' | 'draft';
  scoreFilter?: '' | 'excellent' | 'good' | 'fair' | 'needsWork';
} = {}): Promise<PaginatedResult<Assessment>> {
  const params = new URLSearchParams({
    resource: 'assessments',
    page: String(page),
    pageSize: String(pageSize),
    search,
    teacherId,
    savedFilter,
    scoreFilter,
  });
  return apiFetch<PaginatedResult<Assessment>>(`/api/admin/dashboard?${params.toString()}`, {
    cache: 'no-store',
  });
}

export async function adminUpdateAssessment(
  assessmentId: string,
  {
    title,
    teacherNote,
    saved,
    existingResultJson,
  }: {
    title?: string;
    teacherNote?: string | null;
    saved: boolean;
    existingResultJson?: AssessmentResultJson | null;
  },
): Promise<void> {
  await apiFetch('/api/admin/dashboard', {
    method: 'PATCH',
    body: JSON.stringify({
      assessment_id: assessmentId,
      title,
      teacher_note: teacherNote ?? null,
      saved,
      existing_result_json: existingResultJson ?? null,
    }),
  });
}

export async function adminDeleteAssessment(assessmentId: string): Promise<void> {
  await apiFetch(`/api/admin/dashboard?action=assessment&id=${encodeURIComponent(assessmentId)}`, {
    method: 'DELETE',
  });
}

export async function adminCleanupDraftAssessments(): Promise<number> {
  const res = await apiFetch<{ deletedCount: number }>(
    '/api/admin/dashboard?action=cleanup-drafts',
    { method: 'DELETE' },
  );
  return res.deletedCount || 0;
}
