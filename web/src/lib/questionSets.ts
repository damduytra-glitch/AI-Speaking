import { apiFetch } from './apiClient';
import type { PaginatedResult } from './pagination';
import type {
  ExamType,
  PracticeSession,
  Question,
  QuestionLevel,
  QuestionSet,
  TaskType,
} from './types';

export interface TaskTypeMeta {
  id: TaskType;
  label: string;
  title: string;
  includes: string;
  badgeClass: string;
  defaultPrep: number;
  defaultResponse: number;
}

export const TASK_TYPES: Record<TaskType, TaskTypeMeta> = {
  read_aloud: {
    id: 'read_aloud',
    label: 'Read Aloud',
    title: 'Đọc to đoạn văn',
    includes: 'Read Aloud',
    badgeClass: 'badge-task-read_aloud',
    defaultPrep: 45,
    defaultResponse: 45,
  },
  picture_description: {
    id: 'picture_description',
    label: 'Picture Description',
    title: 'Miêu tả tranh / hình ảnh',
    includes: 'Picture Description',
    badgeClass: 'badge-task-picture_description',
    defaultPrep: 45,
    defaultResponse: 45,
  },
  short_qa: {
    id: 'short_qa',
    label: 'Personal Q&A',
    title: 'Hỏi đáp cá nhân & thói quen',
    includes: 'Personal Q&A, preference, frequency, routine',
    badgeClass: 'badge-task-short_qa',
    defaultPrep: 15,
    defaultResponse: 30,
  },
  information_qa: {
    id: 'information_qa',
    label: 'Information-based Q&A',
    title: 'Hỏi đáp theo thông tin cho sẵn',
    includes: 'Information-based Q&A',
    badgeClass: 'badge-task-information_qa',
    defaultPrep: 30,
    defaultResponse: 30,
  },
  description: {
    id: 'description',
    label: 'Description',
    title: 'Miêu tả chi tiết đối tượng',
    includes: 'Person, place, object, event, activity',
    badgeClass: 'badge-task-description',
    defaultPrep: 30,
    defaultResponse: 45,
  },
  experience_future: {
    id: 'experience_future',
    label: 'Experience & Future',
    title: 'Trải nghiệm & Kế hoạch tương lai',
    includes: 'Experience, future plan, prediction',
    badgeClass: 'badge-task-experience_future',
    defaultPrep: 30,
    defaultResponse: 45,
  },
  opinion: {
    id: 'opinion',
    label: 'Opinion & Argument',
    title: 'Bày tỏ quan điểm & Lập luận',
    includes: 'Opinion, agree/disagree, reason, comparison, advantages/disadvantages',
    badgeClass: 'badge-task-opinion',
    defaultPrep: 45,
    defaultResponse: 60,
  },
  problem_solution: {
    id: 'problem_solution',
    label: 'Problem & Solution',
    title: 'Vấn đề & Đề xuất giải pháp',
    includes: 'Problem, solution, recommendation, choice',
    badgeClass: 'badge-task-problem_solution',
    defaultPrep: 45,
    defaultResponse: 60,
  },
  long_turn: {
    id: 'long_turn',
    label: 'Long Turn / Cue Card',
    title: 'Trình bày chủ đề dài 1-2 phút',
    includes: 'Long Turn, Cue Card, Topic Development',
    badgeClass: 'badge-task-long_turn',
    defaultPrep: 60,
    defaultResponse: 120,
  },
  discussion: {
    id: 'discussion',
    label: 'Discussion',
    title: 'Thảo luận chuyên sâu & Trừu tượng',
    includes: 'Abstract Discussion, cause/effect, speculation, evaluation, follow-up',
    badgeClass: 'badge-task-discussion',
    defaultPrep: 15,
    defaultResponse: 60,
  },
};

export const EXAM_TASK_MATRIX: Record<
  ExamType,
  { name: string; primary: TaskType[] }
> = {
  toeic: {
    name: 'TOEIC Speaking',
    primary: ['read_aloud', 'picture_description', 'short_qa', 'information_qa', 'opinion'],
  },
  vstep: {
    name: 'VSTEP Speaking',
    primary: [
      'short_qa',
      'description',
      'experience_future',
      'problem_solution',
      'long_turn',
      'opinion',
      'discussion',
    ],
  },
  ielts: {
    name: 'IELTS Speaking',
    primary: [
      'short_qa',
      'description',
      'experience_future',
      'long_turn',
      'discussion',
      'opinion',
      'problem_solution',
    ],
  },
  general: {
    name: 'Luyện tập chung',
    primary: [
      'read_aloud',
      'picture_description',
      'short_qa',
      'information_qa',
      'description',
      'experience_future',
      'opinion',
      'problem_solution',
      'long_turn',
      'discussion',
    ],
  },
};

export function getAvailableTaskTypes(examType: string = 'general'): TaskTypeMeta[] {
  const norm = ((examType || 'general').toLowerCase() as ExamType);
  const rule = EXAM_TASK_MATRIX[norm] || EXAM_TASK_MATRIX.general;
  return rule.primary.map((id) => TASK_TYPES[id]).filter(Boolean);
}

function encodeMetaHint(taskType: string, originalHint?: string | null): string {
  return `__META__:${JSON.stringify({ task_type: taskType, hint: originalHint || null })}`;
}

function decodeMetaHint(hintValue?: string | null): { task_type: TaskType | null; hint: string | null } {
  if (hintValue && typeof hintValue === 'string' && hintValue.startsWith('__META__:')) {
    try {
      const parsed = JSON.parse(hintValue.slice(9)) as { task_type?: TaskType; hint?: string | null };
      return {
        task_type: parsed.task_type || null,
        hint: parsed.hint || null,
      };
    } catch {
      // ignore parse errors
    }
  }
  return { task_type: null, hint: hintValue || null };
}

export async function fetchQuestionSetsPage({
  scope = 'mine',
  page = 1,
  pageSize = 9,
  search = '',
  level = '',
  publishFilter = '',
}: {
  currentUserId?: string;
  scope?: 'mine' | 'others';
  page?: number;
  pageSize?: number;
  search?: string;
  level?: string;
  publishFilter?: '' | 'published' | 'draft';
}): Promise<PaginatedResult<QuestionSet>> {
  const params = new URLSearchParams({
    mode: 'sets',
    scope,
    page: String(page),
    pageSize: String(pageSize),
    search,
    level,
    publishFilter,
  });
  return apiFetch<PaginatedResult<QuestionSet>>(`/api/question-sets?${params.toString()}`, {
    cache: 'no-store',
  });
}

export async function fetchSetSubmissionsPage(
  setId: string,
  { page = 1, pageSize = 8 }: { page?: number; pageSize?: number } = {},
): Promise<PaginatedResult<PracticeSession>> {
  const params = new URLSearchParams({
    sub: 'submissions',
    page: String(page),
    pageSize: String(pageSize),
  });
  return apiFetch<PaginatedResult<PracticeSession>>(
    `/api/question-sets/${encodeURIComponent(setId)}?${params.toString()}`,
    { cache: 'no-store' },
  );
}

export async function fetchQuestionSetById(setId: string): Promise<QuestionSet | null> {
  try {
    return await apiFetch<QuestionSet>(`/api/question-sets/${encodeURIComponent(setId)}`, {
      cache: 'no-store',
    });
  } catch {
    return null;
  }
}

export async function createQuestionSet(
  _teacherId: string,
  {
    title,
    description,
    level,
    exam_type,
    time_limit,
  }: {
    title: string;
    description?: string;
    level?: QuestionLevel;
    exam_type?: ExamType;
    time_limit?: number;
  },
): Promise<QuestionSet> {
  return apiFetch<QuestionSet>('/api/question-sets', {
    method: 'POST',
    body: JSON.stringify({
      title,
      description: description || '',
      level: level || 'intermediate',
      exam_type: exam_type || 'general',
      time_limit: time_limit ? Number(time_limit) : 0,
    }),
  });
}

export async function updateQuestionSet(setId: string, updates: Partial<QuestionSet>): Promise<void> {
  const rest = { ...updates };
  delete rest.teacher_id;
  delete rest.id;
  delete rest.created_at;
  delete rest.creator;
  delete rest.questions;
  await apiFetch(`/api/question-sets/${encodeURIComponent(setId)}`, {
    method: 'PATCH',
    body: JSON.stringify(rest),
  });
}

export async function cloneQuestionSet(sourceSetId: string): Promise<string> {
  const res = await apiFetch<{ id: string }>(`/api/question-sets/${encodeURIComponent(sourceSetId)}`, {
    method: 'POST',
    body: JSON.stringify({ action: 'clone' }),
  });
  return String(res.id);
}

export async function deleteQuestionSet(setId: string): Promise<void> {
  await apiFetch(`/api/question-sets/${encodeURIComponent(setId)}`, { method: 'DELETE' });
}

export async function togglePublishSet(
  setId: string,
  isPublished: boolean,
): Promise<{ id: string; is_published: boolean }> {
  return apiFetch<{ id: string; is_published: boolean }>(
    `/api/question-sets/${encodeURIComponent(setId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ is_published: isPublished }),
    },
  );
}

export async function fetchQuestions(setId: string): Promise<Question[]> {
  const data = await apiFetch<{ questions?: Question[] }>(
    `/api/question-sets/${encodeURIComponent(setId)}`,
    { cache: 'no-store' },
  );
  return (data.questions || []).map((q) => {
    const meta = decodeMetaHint(q.hint);
    return {
      ...q,
      task_type: (q.task_type || meta.task_type || 'short_qa') as TaskType,
      hint: meta.hint !== null ? meta.hint : q.hint && !q.hint.startsWith('__META__:') ? q.hint : null,
      image_url: q.image_url || null,
      reference_text: q.reference_text || null,
      prep_time: q.prep_time ?? 15,
      response_time: q.response_time ?? 45,
    };
  });
}

export async function addQuestion(
  setId: string,
  {
    question_text,
    order_num,
    part_title,
    prep_time,
    response_time,
    task_type,
    image_url,
    reference_text,
    hint,
  }: {
    question_text: string;
    order_num?: number;
    part_title?: string | null;
    prep_time?: number;
    response_time?: number;
    task_type?: TaskType;
    image_url?: string | null;
    reference_text?: string | null;
    hint?: string | null;
  },
): Promise<Question> {
  const tType: TaskType = task_type || 'short_qa';
  const data = await apiFetch<Question>(`/api/question-sets/${encodeURIComponent(setId)}`, {
    method: 'POST',
    body: JSON.stringify({
      question_text,
      reference_text: reference_text || null,
      image_url: image_url || null,
      hint: encodeMetaHint(tType, hint),
      order_num: order_num || 1,
      part_title: part_title || null,
      prep_time: prep_time ?? 15,
      response_time: response_time ?? 45,
      task_type: tType,
    }),
  });
  return { ...data, task_type: data.task_type || tType, hint: hint || null };
}

export async function updateQuestion(questionId: string, updates: Partial<Question>): Promise<void> {
  const safeUpdates: Record<string, unknown> = { ...updates };
  if (updates.task_type) {
    safeUpdates.hint = encodeMetaHint(updates.task_type, updates.hint);
  }
  await apiFetch(`/api/questions/${encodeURIComponent(questionId)}`, {
    method: 'PATCH',
    body: JSON.stringify(safeUpdates),
  });
}

export async function deleteQuestion(questionId: string): Promise<void> {
  await apiFetch(`/api/questions/${encodeURIComponent(questionId)}`, { method: 'DELETE' });
}

export async function compressImageFile(
  file: File,
  maxDimension = 1280,
  quality = 0.85,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('Tệp tải lên không phải là hình ảnh hợp lệ!'));
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Không thể khởi tạo canvas xử lý ảnh!'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('Không thể đọc dữ liệu hình ảnh!'));
      img.src = String(e.target?.result || '');
    };
    reader.onerror = () => reject(new Error('Lỗi khi đọc file ảnh!'));
    reader.readAsDataURL(file);
  });
}
