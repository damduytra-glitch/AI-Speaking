import {
  extractTokenFromRequest,
  getAuthenticatedProfile,
  jsonResponse,
} from '@/lib/server/auth';

export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const token = extractTokenFromRequest(req);
  if (!token) {
    return jsonResponse(200, { session: null });
  }
  const { profile } = await getAuthenticatedProfile(req);
  if (!profile) {
    return jsonResponse(200, { session: null });
  }
  return jsonResponse(200, {
    session: {
      access_token: token,
      user: profile,
    },
  });
}
