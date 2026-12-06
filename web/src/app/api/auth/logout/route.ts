import { buildClearAuthCookieHeader, jsonResponse } from '@/lib/server/auth';

export const runtime = 'nodejs';

export async function POST(): Promise<Response> {
  return jsonResponse(
    200,
    { success: true },
    { 'Set-Cookie': buildClearAuthCookieHeader() },
  );
}
