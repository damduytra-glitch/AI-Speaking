-- Idempotent PostgreSQL index optimization (foreign keys & hot filtered queries)
create index if not exists idx_classes_created_by on public.classes(created_by);
create index if not exists idx_lessons_created_by on public.lessons(created_by);
create index if not exists idx_lesson_attendance_marked_by on public.lesson_attendance(marked_by);
create index if not exists idx_assignments_assigned_by on public.assignments(assigned_by);

create index if not exists idx_practice_sessions_completed_at
  on public.practice_sessions(completed_at desc)
  where status in ('completed', 'reviewed');

create index if not exists idx_profiles_pending_teachers
  on public.profiles(created_at desc)
  where role = 'teacher' and status = 'pending';

create index if not exists idx_assessments_saved_created
  on public.assessments(created_at desc)
  where saved = true;
