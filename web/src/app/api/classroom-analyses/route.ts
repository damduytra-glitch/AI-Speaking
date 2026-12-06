import { getRangeForPage } from '@/lib/pagination';
import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne } from '@/lib/server/db';
import { getTeacherManagedClassIds, isClassTeacher, isUuid } from '@/lib/server/rbac';
import type { ClassroomAnalysisResult } from '@/lib/types';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const page = Number(searchParams.get('page') || 1);
  const pageSize = Number(searchParams.get('pageSize') || 10);
  const classId = (searchParams.get('classId') || '').trim();
  const { safePage, safeSize } = getRangeForPage(page, pageSize);
  const offset = (safePage - 1) * safeSize;

  const conds: string[] = [];
  const params: unknown[] = [];
  const addParam = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (auth.user.role === 'teacher') {
    const classIds = await getTeacherManagedClassIds(auth.user.id);
    const pUid = addParam(auth.user.id);
    if (classIds.length > 0) {
      const pCls = addParam(classIds);
      conds.push(`(ca.teacher_id = ${pUid} OR ca.class_id = ANY(${pCls}::uuid[]))`);
    } else {
      conds.push(`ca.teacher_id = ${pUid}`);
    }
  }

  if (classId && isUuid(classId)) {
    conds.push(`ca.class_id = ${addParam(classId)}`);
  }

  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const countRow = await dbQueryOne<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM public.classroom_analyses ca ${whereSql}`,
    params,
  );
  const res = await dbQuery(
    `SELECT ca.*,
            CASE WHEN c.id IS NOT NULL THEN json_build_object('id', c.id, 'name', c.name, 'code', c.code) ELSE NULL END AS class_info,
            CASE WHEN l.id IS NOT NULL THEN json_build_object('id', l.id, 'lesson_no', l.lesson_no, 'title', l.title) ELSE NULL END AS lesson,
            CASE WHEN t.id IS NOT NULL THEN json_build_object('id', t.id, 'full_name', t.full_name, 'email', t.email) ELSE NULL END AS teacher
     FROM public.classroom_analyses ca
     LEFT JOIN public.classes c ON c.id = ca.class_id
     LEFT JOIN public.lessons l ON l.id = ca.lesson_id
     LEFT JOIN public.profiles t ON t.id = ca.teacher_id
     ${whereSql}
     ORDER BY ca.created_at DESC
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
    class_id?: string | null;
    lesson_id?: string | null;
    teacher_id?: string;
    file_name?: string;
    result?: ClassroomAnalysisResult;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const classId = body.class_id && isUuid(body.class_id) ? body.class_id : null;
  const lessonId = body.lesson_id && isUuid(body.lesson_id) ? body.lesson_id : null;
  const teacherId =
    auth.user.role === 'admin' && body.teacher_id && isUuid(body.teacher_id)
      ? body.teacher_id
      : auth.user.id;

  if (classId && auth.user.role === 'teacher' && !(await isClassTeacher(auth.user.id, classId))) {
    return jsonResponse(403, { error: 'Bạn không phụ trách lớp học này.' });
  }

  const ov = body.result?.overall || {};
  const dur = body.result?.duration || {};

  const inserted = await dbQueryOne(
    `WITH ins AS (
       INSERT INTO public.classroom_analyses (
         class_id, lesson_id, teacher_id, file_name,
         en_percent, vi_percent, en_time_percent, vi_time_percent,
         speech_ratio_percent, total_audio_sec, total_words, result_json
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
       RETURNING *
     )
     SELECT ins.*,
            CASE WHEN c.id IS NOT NULL THEN json_build_object('id', c.id, 'name', c.name, 'code', c.code) ELSE NULL END AS class_info,
            CASE WHEN l.id IS NOT NULL THEN json_build_object('id', l.id, 'lesson_no', l.lesson_no, 'title', l.title) ELSE NULL END AS lesson,
            CASE WHEN t.id IS NOT NULL THEN json_build_object('id', t.id, 'full_name', t.full_name, 'email', t.email) ELSE NULL END AS teacher
     FROM ins
     LEFT JOIN public.classes c ON c.id = ins.class_id
     LEFT JOIN public.lessons l ON l.id = ins.lesson_id
     LEFT JOIN public.profiles t ON t.id = ins.teacher_id`,
    [
      classId,
      lessonId,
      teacherId,
      String(body.file_name || 'lesson_audio.webm'),
      Number(ov.en_percent || 0),
      Number(ov.vi_percent || 0),
      ov.en_time_percent != null ? Number(ov.en_time_percent) : null,
      ov.vi_time_percent != null ? Number(ov.vi_time_percent) : null,
      dur.speech_ratio_percent != null ? Number(dur.speech_ratio_percent) : null,
      dur.total_audio_sec != null ? Number(dur.total_audio_sec) : null,
      Number(ov.total_words || 0),
      JSON.stringify(body.result || {}),
    ],
  );

  return jsonResponse(201, inserted);
}

export async function DELETE(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const id = String(searchParams.get('id') || '').trim();
  if (!isUuid(id)) return jsonResponse(400, { error: 'ID bản ghi không hợp lệ.' });

  const existing = await dbQueryOne<{ teacher_id: string | null }>(
    'SELECT teacher_id FROM public.classroom_analyses WHERE id = $1 LIMIT 1',
    [id],
  );
  if (!existing) return jsonResponse(200, { success: true });
  if (auth.user.role !== 'admin' && existing.teacher_id !== auth.user.id) {
    return jsonResponse(403, { error: 'Không có quyền xóa bản ghi phân tích này.' });
  }

  await dbQuery('DELETE FROM public.classroom_analyses WHERE id = $1', [id]);
  return jsonResponse(200, { success: true });
}
