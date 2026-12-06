import { randomBytes } from 'node:crypto';
import { jsonResponse, PROFILE_SELECT_FIELDS, requireActiveUser } from './auth';
import { dbQueryOne, formatPgError, withTransaction } from './db';
import type { Profile } from '@/lib/types';

function generateStudentCode(): string {
  const year = new Date().getFullYear();
  const suffix = randomBytes(3).toString('hex').slice(0, 5).toUpperCase();
  return `HV-${year}-${suffix}`;
}

export async function handleAdminCreateUser(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse(405, { success: false, error: 'Phương thức không được hỗ trợ.' });
  }

  const authCheck = await requireActiveUser(req, { roles: ['admin'] });
  if (!authCheck.ok) return authCheck.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { success: false, error: 'Dữ liệu gửi lên không hợp lệ.' });
  }

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const fullName = String(body.full_name || '').trim();
  const phone = String(body.phone || '').trim() || null;
  const roleRaw = String(body.role || 'student').trim().toLowerCase();
  const role: 'student' | 'teacher' = roleRaw === 'teacher' ? 'teacher' : 'student';

  if (!fullName) {
    return jsonResponse(400, { success: false, error: 'Vui lòng nhập họ và tên.' });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse(400, { success: false, error: 'Địa chỉ email không hợp lệ.' });
  }
  if (password.length < 6) {
    return jsonResponse(400, { success: false, error: 'Mật khẩu ban đầu phải có ít nhất 6 ký tự.' });
  }

  let studentCode: string | null = null;
  let dateOfBirth: string | null = null;
  let entryLevel: 'beginner' | 'intermediate' | 'advanced' | null = null;
  let targetBand: number | null = null;
  let guardianName: string | null = null;
  let guardianPhone: string | null = null;
  let enrollmentNote: string | null = null;

  if (role === 'student') {
    const rawCode = String(body.student_code || '').trim();
    studentCode = rawCode || generateStudentCode();

    const rawDob = String(body.date_of_birth || '').trim();
    if (rawDob) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDob)) {
        return jsonResponse(400, { success: false, error: 'Ngày sinh không đúng định dạng.' });
      }
      dateOfBirth = rawDob;
    }

    const rawLevel = String(body.entry_level || '').trim().toLowerCase();
    if (rawLevel) {
      if (!['beginner', 'intermediate', 'advanced'].includes(rawLevel)) {
        return jsonResponse(400, { success: false, error: 'Trình độ đầu vào không hợp lệ.' });
      }
      entryLevel = rawLevel as 'beginner' | 'intermediate' | 'advanced';
    }

    if (body.target_band !== undefined && body.target_band !== null && String(body.target_band).trim() !== '') {
      const parsed = Number(body.target_band);
      if (Number.isNaN(parsed) || parsed < 1.0 || parsed > 9.0) {
        return jsonResponse(400, {
          success: false,
          error: 'Mục tiêu Band IELTS phải nằm trong khoảng từ 1.0 đến 9.0.',
        });
      }
      targetBand = Math.round(parsed * 2) / 2;
    }

    guardianName = String(body.guardian_name || '').trim() || null;
    guardianPhone = String(body.guardian_phone || '').trim() || null;
    enrollmentNote = String(body.enrollment_note || '').trim() || null;
  }

  try {
    const insertedUser = await withTransaction(async (client) => {
      const profileRes = await client.query<Profile>(
        `INSERT INTO public.profiles (
           role, status, full_name, email, phone, teacher_id, voice_enrolled,
           student_code, date_of_birth, entry_level, target_band,
           guardian_name, guardian_phone, enrolled_at, enrollment_note
         )
         VALUES (
           $1, 'active', $2, $3, $4, NULL, false,
           $5, $6, $7, $8, $9, $10, timezone('utc'::text, now()), $11
         )
         RETURNING ${PROFILE_SELECT_FIELDS}`,
        [
          role,
          fullName,
          email,
          phone,
          studentCode,
          dateOfBirth,
          entryLevel,
          targetBand,
          guardianName,
          guardianPhone,
          enrollmentNote,
        ],
      );
      const user = profileRes.rows[0];
      await client.query(
        `INSERT INTO public.user_credentials (user_id, password_hash)
         VALUES ($1, crypt($2, gen_salt('bf', 10)))`,
        [user.id, password],
      );
      return user;
    });

    return jsonResponse(201, { success: true, user: insertedUser });
  } catch (err) {
    return jsonResponse(400, { success: false, error: formatPgError(err) });
  }
}

export async function handleAdminResetPassword(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse(405, { success: false, error: 'Phương thức không được hỗ trợ.' });
  }

  const authCheck = await requireActiveUser(req, { roles: ['admin'] });
  if (!authCheck.ok) return authCheck.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { success: false, error: 'Dữ liệu gửi lên không hợp lệ.' });
  }

  const userId = String(body.user_id || '').trim();
  const newPassword = String(body.new_password || '');

  if (!userId) {
    return jsonResponse(400, { success: false, error: 'Thiếu mã tài khoản cần đặt lại mật khẩu.' });
  }
  if (newPassword.length < 6) {
    return jsonResponse(400, { success: false, error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
  }

  const target = await dbQueryOne<{ id: string; role: string }>(
    'SELECT id, role FROM public.profiles WHERE id = $1 LIMIT 1',
    [userId],
  );
  if (!target) {
    return jsonResponse(404, { success: false, error: 'Không tìm thấy tài khoản.' });
  }
  if (target.role === 'admin' && target.id !== authCheck.user.id) {
    return jsonResponse(403, {
      success: false,
      error: 'Không thể đặt lại mật khẩu của tài khoản Quản trị viên khác.',
    });
  }

  await dbQueryOne(
    `INSERT INTO public.user_credentials (user_id, password_hash, updated_at)
     VALUES ($1, crypt($2, gen_salt('bf', 10)), timezone('utc'::text, now()))
     ON CONFLICT (user_id) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           updated_at = timezone('utc'::text, now())`,
    [userId, newPassword],
  );

  return jsonResponse(200, { success: true });
}
