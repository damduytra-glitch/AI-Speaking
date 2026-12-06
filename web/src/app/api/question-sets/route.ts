import { getRangeForPage } from '@/lib/pagination';
import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne, formatPgError } from '@/lib/server/db';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('mode') || 'sets';
  const page = Number(searchParams.get('page') || 1);
  const pageSize = Number(searchParams.get('pageSize') || 9);
  const search = (searchParams.get('search') || '').trim();
  const examType = (searchParams.get('examType') || '').trim();
  const level = (searchParams.get('level') || '').trim();
  const scope = searchParams.get('scope') === 'others' ? 'others' : 'mine';
  const publishFilter = (searchParams.get('publishFilter') || '').trim();

  const { safePage, safeSize } = getRangeForPage(page, pageSize);
  const offset = (safePage - 1) * safeSize;

  const conds: string[] = [];
  const params: unknown[] = [];
  const addParam = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (mode === 'published') {
    conds.push('qs.is_published = true');
    if (examType) conds.push(`qs.exam_type = ${addParam(examType)}`);
  } else {
    if (!['teacher', 'admin'].includes(auth.user.role)) {
      return jsonResponse(403, { error: 'Chỉ Giáo viên hoặc Quản trị viên mới được quản lý bộ đề.' });
    }
    if (scope === 'mine') {
      conds.push(`qs.teacher_id = ${addParam(auth.user.id)}`);
      if (publishFilter === 'published') conds.push('qs.is_published = true');
      if (publishFilter === 'draft') conds.push('qs.is_published = false');
    } else {
      conds.push(`qs.teacher_id <> ${addParam(auth.user.id)}`);
      conds.push('qs.is_published = true');
    }
  }

  if (level) conds.push(`qs.level = ${addParam(level)}`);
  if (search) {
    const p = addParam(`%${search}%`);
    conds.push(`(qs.title ILIKE ${p} OR coalesce(qs.description, '') ILIKE ${p} OR coalesce(c.full_name, '') ILIKE ${p})`);
  }

  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const countRow = await dbQueryOne<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM public.question_sets qs
     LEFT JOIN public.profiles c ON c.id = qs.teacher_id
     ${whereSql}`,
    params,
  );

  const res = await dbQuery(
    `SELECT qs.id, qs.teacher_id, qs.title, qs.description, qs.level, qs.exam_type,
            qs.time_limit, qs.is_published, qs.allowed_teacher_ids, qs.created_at,
            json_build_object('id', c.id, 'full_name', c.full_name, 'email', c.email) AS creator,
            coalesce(c.full_name, 'Giáo viên') AS teacher_name,
            coalesce(c.full_name, 'Giáo viên') AS creator_name,
            coalesce(c.email, '') AS creator_email,
            (SELECT count(*)::int FROM public.questions q WHERE q.set_id = qs.id) AS question_count
     FROM public.question_sets qs
     LEFT JOIN public.profiles c ON c.id = qs.teacher_id
     ${whereSql}
     ORDER BY qs.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, safeSize, offset],
  );

  return jsonResponse(200, {
    items: res.rows,
    total: Number(countRow?.cnt || 0),
    page: safePage,
    pageSize: safeSize,
  });
}

export async function POST(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  let body: {
    title?: string;
    description?: string;
    level?: string;
    exam_type?: string;
    time_limit?: number;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu tạo bộ đề không hợp lệ.' });
  }

  const title = String(body.title || '').trim();
  if (!title) {
    return jsonResponse(400, { error: 'Vui lòng nhập tiêu đề bộ đề.' });
  }

  try {
    const created = await dbQueryOne(
      `INSERT INTO public.question_sets (teacher_id, title, description, level, exam_type, time_limit, allowed_teacher_ids)
       VALUES ($1, $2, $3, $4, $5, $6, '{}')
       RETURNING *`,
      [
        auth.user.id,
        title,
        String(body.description || ''),
        body.level || 'intermediate',
        body.exam_type || 'general',
        Number(body.time_limit || 0),
      ],
    );
    return jsonResponse(201, created);
  } catch (err) {
    return jsonResponse(400, { error: formatPgError(err) });
  }
}
