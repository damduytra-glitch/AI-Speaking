import { apiFetch, getMemoryAccessToken, setMemoryAccessToken } from './apiClient';
import type {
  AccountStatus,
  Profile,
  PublicRuntimeConfig,
  QuestionLevel,
  UserRole,
} from './types';

export interface AuthSession {
  access_token: string;
  user: Profile;
}

export async function getPublicRuntimeConfig(): Promise<PublicRuntimeConfig | null> {
  try {
    return await apiFetch<PublicRuntimeConfig>('/api/runtime-config', { cache: 'no-store' });
  } catch (err) {
    console.warn('Lỗi lấy cấu hình hệ thống công khai:', err);
    return null;
  }
}

export async function signIn({ email, password }: { email: string; password: string }) {
  const data = await apiFetch<AuthSession>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  setMemoryAccessToken(data.access_token || null);
  if (data.user?.role) {
    setCachedUserRole(data.user.role);
  }
  return { session: data, user: data.user };
}

export async function signOut(): Promise<void> {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' });
  } finally {
    setMemoryAccessToken(null);
    setCachedUserRole(null);
  }
}

export async function getSession(): Promise<AuthSession | null> {
  try {
    const res = await apiFetch<{ session: AuthSession | null }>('/api/auth/session', {
      cache: 'no-store',
    });
    if (res?.session?.access_token) {
      setMemoryAccessToken(res.session.access_token);
      if (res.session.user?.role) {
        setCachedUserRole(res.session.user.role);
      }
      return res.session;
    }
    setMemoryAccessToken(null);
    return null;
  } catch {
    return null;
  }
}

export async function getAccessToken(): Promise<string> {
  const cached = getMemoryAccessToken();
  if (cached) return cached;
  const session = await getSession();
  return session?.access_token || '';
}

let cachedUserRole: string | null = null;

export function setCachedUserRole(role: string | null) {
  cachedUserRole = role;
}

export async function getAuthHeaders(role?: string): Promise<Record<string, string>> {
  const token = await getAccessToken();
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const effectiveRole = role || cachedUserRole;
  if (effectiveRole) {
    headers['X-User-Role'] = effectiveRole;
  }
  return headers;
}

export async function getProfile(userId?: string): Promise<Profile> {
  void userId;
  const res = await apiFetch<{ profile: Profile }>('/api/profile', { cache: 'no-store' });
  if (res.profile?.role) {
    setCachedUserRole(res.profile.role);
  }
  return res.profile;
}

export async function updateProfile(userId: string, updates: Partial<Profile>): Promise<Profile> {
  const res = await apiFetch<{ profile: Profile }>('/api/profile', {
    method: 'PATCH',
    body: JSON.stringify({ ...updates, user_id: userId }),
  });
  return res.profile;
}

export async function changeMyPassword(
  _email: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await apiFetch('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
    }),
  });
}

export interface AdminCreateUserParams {
  email: string;
  password: string;
  full_name: string;
  phone?: string;
  role: 'student' | 'teacher';
  student_code?: string;
  date_of_birth?: string;
  entry_level?: QuestionLevel | '';
  target_band?: number | '' | null;
  guardian_name?: string;
  guardian_phone?: string;
  enrollment_note?: string;
}

export async function adminCreateUser(params: AdminCreateUserParams): Promise<Profile> {
  const json = await apiFetch<{ success?: boolean; user?: Profile; error?: string }>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  if (!json.user) {
    throw new Error(json.error || 'Không thể tạo tài khoản mới.');
  }
  return json.user;
}

export async function adminResetUserPassword(userId: string, newPassword: string): Promise<void> {
  await apiFetch('/api/admin/users/reset-password', {
    method: 'POST',
    body: JSON.stringify({ user_id: userId, new_password: newPassword }),
  });
}

export interface StudentEnrollmentUpdates {
  full_name?: string;
  phone?: string | null;
  student_code?: string | null;
  date_of_birth?: string | null;
  entry_level?: QuestionLevel | null;
  target_band?: number | null;
  guardian_name?: string | null;
  guardian_phone?: string | null;
  enrollment_note?: string | null;
}

export async function adminUpdateStudentEnrollment(
  userId: string,
  updates: StudentEnrollmentUpdates,
): Promise<Profile> {
  return apiFetch<Profile>(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export async function updateGlobalGpuUrl(apiUrl: string): Promise<{ api_url?: string }> {
  return apiFetch<{ api_url?: string }>('/api/runtime-config', {
    method: 'PUT',
    body: JSON.stringify({ api_url: apiUrl.trim() }),
  });
}

export async function adminUpdateUser(
  userId: string,
  { role, status, teacherId = null }: { role: UserRole; status: AccountStatus; teacherId?: string | null },
) {
  return apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      action: 'role_status',
      role,
      status,
      teacher_id: teacherId || null,
    }),
  });
}

export async function deleteUserByAdmin(userId: string): Promise<void> {
  await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
}
