import { apiFetch } from './apiClient';
import type { PaginatedResult } from './pagination';
import type { Assessment, PracticeSession } from './types';

export async function fetchStudentAssessmentsPage(
  _studentId: string,
  { page = 1, pageSize = 8 }: { page?: number; pageSize?: number } = {},
): Promise<PaginatedResult<Assessment>> {
  const params = new URLSearchParams({
    scope: 'student',
    page: String(page),
    pageSize: String(pageSize),
  });
  return apiFetch<PaginatedResult<Assessment>>(`/api/assessments?${params.toString()}`, {
    cache: 'no-store',
  });
}

export interface StudentOverviewData {
  stats: {
    totalCompleted: number;
    practiceCount: number;
    assessCount: number;
    avgTotal: string;
    avgPR: string;
    avgFC: string;
  };
  skillMetrics: {
    acc: number | null;
    ctx: number | null;
    lex: number | null;
    gra: number | null;
  };
  trendSourceSessions: PracticeSession[];
  trendSourceAssessments: Assessment[];
  recentSessions: PracticeSession[];
  recentAssessments: Assessment[];
  totalSessions: number;
  totalAssessments: number;
}

export async function fetchStudentOverviewData(studentId: string): Promise<StudentOverviewData> {
  const params = new URLSearchParams({
    action: 'overview',
    studentId,
  });
  return apiFetch<StudentOverviewData>(`/api/student/data?${params.toString()}`, {
    cache: 'no-store',
  });
}
