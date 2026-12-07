import { dbQuery, dbQueryOne } from './db';
import type { Profile } from '@/lib/types';

export async function isClassTeacher(userId: string, classId: string): Promise<boolean> {
  const row = await dbQueryOne<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM public.class_members cm
       JOIN public.profiles p ON p.id = cm.user_id
       WHERE cm.class_id = $1
         AND cm.user_id = $2
         AND cm.member_role IN ('lead_teacher', 'assistant')
         AND cm.status = 'active'
         AND p.status = 'active'
         AND p.role IN ('teacher', 'admin')
     ) AS ok`,
    [classId, userId],
  );
  return Boolean(row?.ok);
}

export async function isClassMember(userId: string, classId: string): Promise<boolean> {
  const row = await dbQueryOne<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM public.class_members cm
       JOIN public.profiles p ON p.id = cm.user_id
       WHERE cm.class_id = $1
         AND cm.user_id = $2
         AND cm.status IN ('active', 'completed')
         AND p.status = 'active'
     ) AS ok`,
    [classId, userId],
  );
  return Boolean(row?.ok);
}

export async function getTeacherManagedClassIds(teacherId: string): Promise<string[]> {
  const res = await dbQuery<{ class_id: string }>(
    `SELECT class_id
     FROM public.class_members
     WHERE user_id = $1
       AND member_role IN ('lead_teacher', 'assistant')
       AND status = 'active'`,
    [teacherId],
  );
  return res.rows.map((r) => r.class_id);
}

export async function getTeacherStudentIds(teacherId: string): Promise<string[]> {
  const res = await dbQuery<{ id: string }>(
    `SELECT DISTINCT s_id AS id FROM (
       SELECT cm_s.user_id AS s_id
       FROM public.class_members cm_t
       JOIN public.class_members cm_s ON cm_s.class_id = cm_t.class_id
       WHERE cm_t.user_id = $1
         AND cm_t.member_role IN ('lead_teacher', 'assistant')
         AND cm_t.status = 'active'
         AND cm_s.member_role = 'student'
         AND cm_s.status IN ('active', 'completed')
       UNION
       SELECT p.id AS s_id
       FROM public.profiles p
       WHERE p.role = 'student'
         AND p.teacher_id = $1
     ) sub`,
    [teacherId],
  );
  return res.rows.map((r) => r.id);
}

export async function isTeacherOf(teacherId: string, studentId: string): Promise<boolean> {
  const row = await dbQueryOne<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM public.class_members cm_t
       JOIN public.class_members cm_s ON cm_s.class_id = cm_t.class_id
       WHERE cm_t.user_id = $1
         AND cm_t.member_role IN ('lead_teacher', 'assistant')
         AND cm_t.status = 'active'
         AND cm_s.user_id = $2
         AND cm_s.member_role = 'student'
         AND cm_s.status IN ('active', 'completed')
       UNION ALL
       SELECT 1
       FROM public.profiles s
       WHERE s.id = $2 AND s.teacher_id = $1
     ) AS ok`,
    [teacherId, studentId],
  );
  return Boolean(row?.ok);
}

export async function canReadQuestionSet(user: Profile, setId: string): Promise<boolean> {
  if (user.role === 'admin') return true;
  const row = await dbQueryOne<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM public.question_sets qs
       WHERE qs.id = $1
         AND (
           qs.teacher_id = $2
           OR ($3 = 'teacher' AND $2 = ANY(qs.allowed_teacher_ids))
           OR qs.is_published = true
           OR EXISTS (
             SELECT 1
             FROM public.assignments a
             JOIN public.class_members cm ON cm.class_id = a.class_id
             WHERE a.set_id = qs.id
               AND cm.user_id = $2
               AND cm.member_role = 'student'
               AND cm.status IN ('active', 'completed')
           )
         )
     ) AS ok`,
    [setId, user.id, user.role],
  );
  return Boolean(row?.ok);
}

export async function canEditQuestionSet(
  user: Profile,
  setId: string,
  requireOwnerForDelete = false,
): Promise<boolean> {
  if (user.role === 'admin') return true;
  if (user.role !== 'teacher') return false;
  const row = await dbQueryOne<{ teacher_id: string; allowed_teacher_ids: string[] | null }>(
    'SELECT teacher_id, allowed_teacher_ids FROM public.question_sets WHERE id = $1 LIMIT 1',
    [setId],
  );
  if (!row) return false;
  if (row.teacher_id === user.id) return true;
  if (requireOwnerForDelete) return false;
  return Array.isArray(row.allowed_teacher_ids) && row.allowed_teacher_ids.includes(user.id);
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim())
  );
}
