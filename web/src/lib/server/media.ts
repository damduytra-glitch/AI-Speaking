import fs from 'node:fs/promises';
import path from 'node:path';
import { getServerEnv } from './env';

export type MediaFolder = 'voice_samples' | 'practice' | 'conversations';

const ALLOWED_FOLDERS = new Set<MediaFolder>(['voice_samples', 'practice', 'conversations']);

const MIME_MAP: Record<string, string> = {
  '.webm': 'audio/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export function getMediaRoot(): string {
  const env = getServerEnv();
  return path.resolve(env.MEDIA_ROOT || path.resolve(process.cwd(), '..', 'uploads', 'media'));
}

export function sanitizeFilename(rawName: string, fallback = 'audio.webm'): string {
  const base = path.basename(rawName || fallback).replace(/[^A-Za-z0-9._-]/g, '_');
  return base || fallback;
}

export function resolveSafeMediaPath(segments: string[]): string | null {
  if (!Array.isArray(segments) || segments.length < 3 || segments.length > 5) return null;
  const cleaned = segments.map((s) => String(s || '').trim());
  if (cleaned.some((s) => !s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0'))) {
    return null;
  }
  const root = getMediaRoot();
  const target = path.resolve(root, ...cleaned);
  if (!target.startsWith(root + path.sep)) return null;
  return target;
}

export function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

export async function saveMediaFile(
  folder: string,
  ownerId: string,
  rawFilename: string,
  data: Buffer,
): Promise<{ publicUrl: string; absolutePath: string }> {
  if (!ALLOWED_FOLDERS.has(folder as MediaFolder)) {
    throw new Error('Thư mục lưu trữ không hợp lệ.');
  }
  const safeOwner = sanitizeFilename(ownerId, 'unknown');
  const safeFile = sanitizeFilename(rawFilename, `media_${Date.now()}.webm`);
  const relSegments = [folder, safeOwner, safeFile];
  const absolutePath = resolveSafeMediaPath(relSegments);
  if (!absolutePath) {
    throw new Error('Đường dẫn tệp không hợp lệ.');
  }

  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, data);
  return {
    publicUrl: `/api/media/${relSegments.map(encodeURIComponent).join('/')}`,
    absolutePath,
  };
}
