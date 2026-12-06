import { getRangeForPage } from '@/lib/pagination';
import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { enrichClassesWithStats } from '@/lib/server/classStats';
import { dbQuery, dbQueryOne, formatPgError } from '@/lib/server/db';
import { getTeacherManagedClassIds } from '@/lib/server/rbac';
import type { ClassRecord, Profile, QuestionSet } from '@/lib/types';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('mode') || 'page';

  if (mode === 'managed') {
    if (!['teacher', 'admin'].includes(auth.user.role)) {
      return jsonResponse(403, { error: 'Chỉ Giáo viên hoặc Quản trị viên mới có quyền.' });
    }
    if (auth.user.role === 'admin') {
      const res = await dbQuery<ClassRecord>(
        'SELECT * FROM public.classes ORDER BY status ASC, created_at DESC LIMIT 100',
      );
      return jsonResponse(200, { items: await enrichClassesWithStats(res.rows, auth.user.id) });
    }
    const classIds = await getTeacherManagedClassIds(auth.user.id);
    if (classIds.length === 0) return jsonResponse(200, { items: [] });
    const res = await dbQuery<ClassRecord>(
      'SELECT * FROM public.classes WHERE id = ANY($1::uuid[]) ORDER BY status ASC, created_at DESC',
      [classIds],
    );
    return jsonResponse(200, { items: await enrichClassesWithStats(res.rows, auth.user.id) });
  }

  if (mode === 'roster-profiles') {
    if (auth.user.role !== 'admin') {
      return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được xem danh sách xếp lớp.' });
    }
    const [teachersRes, studentsRes, membershipsRes] = await Promise.all([
      dbQuery<Profile>(
        `SELECT id, role, status, full_name, email, phone, voice_enrolled, created_at
         FROM public.profiles WHERE role = 'teacher' AND status = 'active' ORDER BY full_name ASC`,
      ),
      dbQuery<Profile>(
        `SELECT id, role, status, full_name, email, phone, voice_enrolled, created_at
         FROM public.profiles WHERE role = 'student' AND status = 'active' ORDER BY full_name ASC`,
      ),
      dbQuery<{ user_id: string }>(
        "SELECT user_id FROM public.class_members WHERE member_role = 'student' AND status = 'active'",
      ),
    ]);
    return jsonResponse(200, {
      teachers: teachersRes.rows,
      students: studentsRes.rows,
      assignedStudentIds: membershipsRes.rows.map((r) => r.user_id),
    });
  }

  if (mode === 'assignable-sets') {
    if (!['teacher', 'admin'].includes(auth.user.role)) {
      return jsonResponse(403, { error: 'Chỉ Giáo viên hoặc Quản trị viên mới có quyền.' });
    }
    const res = await dbQuery<QuestionSet & { question_count: number }>(
      `SELECT qs.id, qs.teacher_id, qs.title, qs.description, qs.level, qs.exam_type,
              qs.is_published, qs.created_at,
              (SELECT count(*)::int FROM public.questions q WHERE q.set_id = qs.id) AS question_count
       FROM public.question_sets qs
       WHERE ($1 = 'admin' OR qs.teacher_id = $2 OR $2 = ANY(qs.allowed_teacher_ids) OR qs.is_published = true)
       ORDER BY qs.created_at DESC
       LIMIT 200`,
      [auth.user.role, auth.user.id],
    );
    return jsonResponse(200, { items: res.rows });
  }

  // Default: Admin paginated classes list
  if (auth.user.role !== 'admin') {
    return jsonResponse(403, { error: 'Chỉ Quản trị viên mới được xem danh sách toàn bộ lớp học.' });
  }
  const page = Number(searchParams.get('page') || 1);
  const pageSize = Number(searchParams.get('pageSize') || 10);
  const search = (searchParams.get('search') || '').trim();
  const courseType = (searchParams.get('courseType') || '').trim();
  const status = (searchParams.get('status') || '').trim();
  const { safePage, safeSize } = getRangeForPage(page, pageSize);
  const offset = (safePage - 1) * safeSize;

  const conds: string[] = [];
  const params: unknown[] = [];
  const addParam = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (courseType) conds.push(`course_type = ${addParam(courseType)}`);
  if (status) conds.push(`status = ${addParam(status)}`);
  if (search) {
    const p = addParam(`%${search}%`);
    conds.push(`(name ILIKE ${p} OR code ILIKE ${p} OR coalesce(schedule_text, '') ILIKE ${p})`);
  }

  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const countRow = await dbQueryOne<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM public.classes ${whereSql}`,
    params,
  );
  const rowsRes = await dbQuery<ClassRecord>(
    `SELECT * FROM public.classes ${whereSql}
     ORDER BY created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, safeSize, offset],
  );
  const enriched = await enrichClassesWithStats(rowsRes.rows);
  return jsonResponse(200, {
    items: enriched,
    total: Number(countRow?.cnt || 0),
    page: safePage,
    pageSize: safeSize,
  });
}

export async function POST(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['admin'] });
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu tạo lớp học không hợp lệ.' });
  }

  const name = String(body.name || '').trim();
  const code = String(body.code || '').trim().toUpperCase();
  if (!name || !code) {
    return jsonResponse(400, { error: 'Vui lòng nhập đầy đủ tên lớp và mã lớp.' });
  }

  try {
    const created = await dbQueryOne<ClassRecord>(
      `INSERT INTO public.classes (
         name, code, description, course_type, target_band,
         schedule_text, status, start_date, end_date, created_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        name,
        code,
        typeof body.description === 'string' ? body.description.trim() || null : null,
        body.course_type || 'ielts',
        body.target_band ?? null,
        typeof body.schedule_text === 'string' ? body.schedule_text.trim() || null : null,
        body.status || 'active',
        body.start_date || null,
        body.end_date || null,
        auth.user.id,
      ],
    );
    return jsonResponse(201, created);
  } catch (err) {
    return jsonResponse(400, { error: formatPgError(err) });
  }
}
