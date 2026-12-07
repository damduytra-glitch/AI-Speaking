import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { dbQuery, dbQueryOne } from '@/lib/server/db';
import { canEditQuestionSet, isUuid } from '@/lib/server/rbac';

export const runtime = 'nodejs';

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { id: questionId } = await context.params;
  if (!isUuid(questionId)) return jsonResponse(400, { error: 'ID câu hỏi không hợp lệ.' });

  const qRow = await dbQueryOne<{ set_id: string }>('SELECT set_id FROM public.questions WHERE id = $1 LIMIT 1', [
    questionId,
  ]);
  if (!qRow) return jsonResponse(404, { error: 'Không tìm thấy câu hỏi.' });
  if (!(await canEditQuestionSet(auth.user, qRow.set_id))) {
    return jsonResponse(403, { error: 'Bạn không có quyền sửa câu hỏi này.' });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu không hợp lệ.' });
  }

  const setClauses: string[] = [];
  const params: unknown[] = [questionId];
  const allowed = [
    'order_num',
    'part_title',
    'question_text',
    'reference_text',
    'hint',
    'prep_time',
    'response_time',
    'task_type',
    'image_url',
  ];
  for (const key of allowed) {
    if (key in body) {
      params.push(body[key]);
      setClauses.push(`${key} = $${params.length}`);
    }
  }
  if (setClauses.length > 0) {
    await dbQuery(`UPDATE public.questions SET ${setClauses.join(', ')} WHERE id = $1`, params);
  }
  return jsonResponse(200, { success: true });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireActiveUser(req, { roles: ['teacher', 'admin'] });
  if (!auth.ok) return auth.response;

  const { id: questionId } = await context.params;
  if (!isUuid(questionId)) return jsonResponse(400, { error: 'ID câu hỏi không hợp lệ.' });

  const qRow = await dbQueryOne<{ set_id: string }>('SELECT set_id FROM public.questions WHERE id = $1 LIMIT 1', [
    questionId,
  ]);
  if (!qRow) return jsonResponse(404, { error: 'Không tìm thấy câu hỏi.' });
  if (!(await canEditQuestionSet(auth.user, qRow.set_id))) {
    return jsonResponse(403, { error: 'Bạn không có quyền xóa câu hỏi này.' });
  }

  await dbQuery('DELETE FROM public.questions WHERE id = $1', [questionId]);
  return jsonResponse(200, { success: true });
}
