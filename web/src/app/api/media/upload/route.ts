import { jsonResponse, requireActiveUser } from '@/lib/server/auth';
import { getServerEnv } from '@/lib/server/env';
import { saveMediaFile } from '@/lib/server/media';

export const runtime = 'nodejs';

export async function POST(req: Request): Promise<Response> {
  const auth = await requireActiveUser(req);
  if (!auth.ok) return auth.response;

  const contentType = String(req.headers.get('content-type') || '').toLowerCase();

  // JSON mode: import temporary turn clip from AI backend into persistent media volume
  if (contentType.includes('application/json')) {
    let body: { url?: string; suffix?: string; folder?: string };
    try {
      body = (await req.json()) as { url?: string; suffix?: string; folder?: string };
    } catch {
      return jsonResponse(400, { error: 'Payload JSON không hợp lệ.' });
    }

    const rawUrl = String(body.url || '').trim();
    if (!rawUrl) {
      return jsonResponse(400, { error: 'Thiếu đường dẫn tệp audio cần lưu.' });
    }
    if (rawUrl.startsWith('/api/media/')) {
      return jsonResponse(200, { success: true, url: rawUrl });
    }

    const env = getServerEnv();
    const internalBase = String(env.INTERNAL_SPEAKAI_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
    let fetchTarget = rawUrl;
    if (rawUrl.startsWith('/gpu/')) {
      fetchTarget = `${internalBase}${rawUrl.slice(4)}`;
    } else if (rawUrl.startsWith('/audio/')) {
      fetchTarget = `${internalBase}${rawUrl}`;
    } else if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/audio\//i.test(rawUrl)) {
      const parsed = new URL(rawUrl);
      fetchTarget = `${internalBase}${parsed.pathname}`;
    }

    try {
      const resp = await fetch(fetchTarget, { signal: AbortSignal.timeout(20000) });
      if (!resp.ok) {
        return jsonResponse(200, { success: true, url: rawUrl });
      }
      const arr = await resp.arrayBuffer();
      const ext = rawUrl.split('.').pop()?.split('?')[0]?.replace(/[^A-Za-z0-9]/g, '') || 'wav';
      const suffix = String(body.suffix || 'clip').replace(/[^A-Za-z0-9._-]/g, '_');
      const saved = await saveMediaFile(
        'conversations',
        auth.user.id,
        `extracted_${Date.now()}_${suffix}.${ext}`,
        Buffer.from(arr),
      );
      return jsonResponse(200, { success: true, url: saved.publicUrl });
    } catch {
      return jsonResponse(200, { success: true, url: rawUrl });
    }
  }

  // Multipart form upload mode
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jsonResponse(400, { error: 'Dữ liệu form upload không hợp lệ.' });
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return jsonResponse(400, { error: 'Không tìm thấy tệp âm thanh tải lên.' });
  }

  const folder = String(form.get('folder') || 'practice').trim();
  const rawName = String(form.get('filename') || file.name || `audio_${Date.now()}.webm`);
  const useUniquePrefix = String(form.get('unique') || 'false') === 'true';
  const finalName = useUniquePrefix ? `${Date.now()}_${rawName}` : rawName;

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const saved = await saveMediaFile(folder, auth.user.id, finalName, buffer);
    return jsonResponse(200, { success: true, url: saved.publicUrl });
  } catch (err) {
    return jsonResponse(400, {
      error: err instanceof Error ? err.message : 'Lỗi lưu tệp âm thanh.',
    });
  }
}
