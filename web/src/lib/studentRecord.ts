import { apiFetch } from './apiClient';
import type {
  Assessment,
  ClassMemberStatus,
  ClassRecord,
  ClassTeacherBasic,
  PracticeSession,
  Profile,
} from './types';

export interface StudentClassHistoryItem {
  membershipId: string;
  classInfo: ClassRecord;
  membershipStatus: ClassMemberStatus;
  joinedAt: string;
  teachers: ClassTeacherBasic[];
}

export interface StudentAttendanceSummary {
  total: number;
  present: number;
  late: number;
  absent: number;
  excused: number;
  rate: number | null;
}

export interface StudentFullRecord {
  profile: Profile;
  classHistory: StudentClassHistoryItem[];
  attendance: StudentAttendanceSummary;
  practiceSessions: PracticeSession[];
  assessments: Assessment[];
  avgBand: number | null;
  totalCompletedCount: number;
}

export async function fetchStudentFullRecord(studentId: string): Promise<StudentFullRecord> {
  const params = new URLSearchParams({
    action: 'record',
    studentId,
  });
  return apiFetch<StudentFullRecord>(`/api/student/data?${params.toString()}`, {
    cache: 'no-store',
  });
}
