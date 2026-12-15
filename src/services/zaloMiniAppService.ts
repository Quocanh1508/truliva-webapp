import axios from 'axios';
import jwt from 'jsonwebtoken';
import prisma from '../config/database';
import logger from '../utils/logger';

export interface ZaloAuthResult {
  token: string;
  user: {
    id: string;
    username: string;
    fullName: string;
    phoneNumber: string;
    role: string;
    avatar?: string | null;
  };
  isNewUser: boolean;
}

/**
 * Chuẩn hóa số điện thoại Zalo / VN (VD: +84915185982, 84915185982, +840915185982 -> 0915185982)
 */
export function normalizePhone(phone: string): string {
  let cleaned = String(phone || '').replace(/[^0-9]/g, '');
  if (cleaned.startsWith('840') && cleaned.length === 12) {
    cleaned = '0' + cleaned.substring(3);
  } else if (cleaned.startsWith('84') && cleaned.length >= 11) {
    cleaned = '0' + cleaned.substring(2);
  }
  return cleaned;
}

/**
 * Giải mã phoneToken từ Zalo SDK thông qua Zalo Graph API
 */
export async function decodeZaloPhoneToken(phoneToken: string, userAccessToken?: string): Promise<{ phone: string; isVerified: boolean }> {
  // Bypass SĐT thô CHỈ bật khi chủ động cấu hình ZALO_DEV_PHONE_BYPASS=true và KHÔNG phải production.
  // (Trước đây chỉ dựa vào NODE_ENV !== 'production' → sandbox chứa dữ liệu thật bị đăng nhập hộ bằng SĐT bất kỳ.)
  const allowDevPhoneBypass =
    process.env.NODE_ENV !== 'production' && process.env.ZALO_DEV_PHONE_BYPASS === 'true';

  // Secret key chỉ đọc từ biến môi trường (không hardcode trong source).
  // ZALO_MINI_APP_SECRET_FALLBACKS: danh sách phân tách dấu phẩy, dùng tạm khi đang xoay vòng khóa.
  const candidateKeys = Array.from(new Set([
    process.env.ZALO_MINI_APP_SECRET,
    ...(process.env.ZALO_MINI_APP_SECRET_FALLBACKS || '').split(',').map(k => k.trim())
  ].filter(Boolean))) as string[];

  if (candidateKeys.length === 0) {
    logger.error('ZALO_MINI_APP_SECRET is not configured in environment');
  }

  let lastError: any = null;

  for (const secretKey of candidateKeys) {
    try {
      const headers: Record<string, string> = {
        secret_key: secretKey,
        code: phoneToken
      };
      if (userAccessToken) {
        headers.access_token = userAccessToken;
      }

      const params: Record<string, string> = {
        code: phoneToken,
        secret_key: secretKey
      };
      if (userAccessToken) {
        params.access_token = userAccessToken;
      }

      const response = await axios.get('https://graph.zalo.me/v2.0/me/info', {
        headers,
        params,
        timeout: 8000
      });

      const data = response.data;
      if (data.error && data.error !== 0) {
        lastError = new Error(`Zalo Phone API Error: ${data.message || data.error}`);
        continue;
      }

      const rawNumber = data.data?.number || data.number;
      if (rawNumber) {
        return { phone: normalizePhone(rawNumber), isVerified: true };
      }
    } catch (error: any) {
      lastError = error;
    }
  }

  // Fallback CHỈ CHO PHÉP khi bật rõ ràng ZALO_DEV_PHONE_BYPASS=true trên máy local
  if (allowDevPhoneBypass) {
    const cleanStr = phoneToken.replace(/[^0-9]/g, '');
    if ((cleanStr.startsWith('0') && cleanStr.length === 10) || (cleanStr.startsWith('84') && cleanStr.length >= 11)) {
      logger.warn('DEVELOPMENT ONLY: Bypassing Zalo Token for local testing phone', { phone: cleanStr });
      return { phone: normalizePhone(cleanStr), isVerified: false };
    }
  }

  logger.error('Failed to decode Zalo Phone Token across candidate keys', { error: lastError?.message, details: lastError?.response?.data });
  throw new Error(`Không thể giải mã số điện thoại Zalo: ${lastError?.message || 'Mã xác thực không hợp lệ'}`);
}

/**
 * Xác thực hoặc Tự động tạo người dùng từ Zalo Mini App
 */
export async function authenticateZaloMiniAppUser(
  phoneToken: string,
  userAccessToken?: string,
  zaloProfile?: { id?: string; name?: string; avatar?: string }
): Promise<ZaloAuthResult> {
  const { phone, isVerified } = await decodeZaloPhoneToken(phoneToken, userAccessToken);
  const cleanPhone = normalizePhone(phone);

  logger.info('Authenticating Zalo Mini App user', { phone: cleanPhone, isVerified, zaloProfile });

  const phoneVariants = Array.from(new Set([
    cleanPhone,
    cleanPhone.startsWith('0') ? '84' + cleanPhone.substring(1) : cleanPhone,
    cleanPhone.startsWith('0') ? cleanPhone.substring(1) : cleanPhone
  ]));

  // 1. Tìm người dùng trong hệ thống theo số điện thoại (so khớp chính xác danh sách định dạng)
  // Nếu có nhiều tài khoản cùng số điện thoại (ví dụ vừa có ADMIN vừa có KTV):
  // Ưu tiên tài khoản ADMIN / DEV / Quản trị trước để người dùng có đầy đủ quyền và xem được thiết bị mẫu
  const matchingUsers = await prisma.user.findMany({
    where: {
      phoneNumber: {
        in: phoneVariants
      }
    }
  });

  let user = matchingUsers.find(u => u.role === 'ADMIN' || u.role === 'DEV')
    || matchingUsers.find(u => u.role !== 'KTV')
    || matchingUsers[0]
    || null;

  // NẾU LÀ TÀI KHOẢN CÓ QUYỀN NỘI BỘ (ADMIN, KTV, STAFF KHÔNG PHẢI CUSTOMER)
  // BẮT BUỘC PHẢI CÓ TOKEN ZALO XÁC THỰC THẬT (isVerified === true)
  if (user && user.group !== 'CUSTOMER' && user.role !== 'STAFF') {
    if (!isVerified) {
      logger.warn('Blocked unverified phone login attempt to privileged user account', {
        userId: user.id,
        role: user.role,
        group: user.group,
        phone: cleanPhone
      });
      throw new Error(`Tài khoản nhân sự/quản trị (${user.role}) bắt buộc phải đăng nhập 1-chạm qua ứng dụng Zalo đã xác thực.`);
    }
  }

  // Cập nhật tên thật và Avatar từ Zalo nếu có
  if (user) {
    const updateData: any = {};
    if (zaloProfile?.name) {
      const isPlaceholder = !user.fullName ||
        user.fullName === 'Admin Truliva' ||
        user.fullName.startsWith('Khách hàng') ||
        user.fullName === 'Khách Hàng Zalo' ||
        user.fullName.startsWith('zalo_');

      if (isPlaceholder) {
        updateData.fullName = zaloProfile.name;
      }
    }
    if (zaloProfile?.avatar && user.avatar !== zaloProfile.avatar) {
      updateData.avatar = zaloProfile.avatar;
    }

    if (Object.keys(updateData).length > 0) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: updateData
      });
      logger.info('Updated user profile with real Zalo data', { userId: user.id, updateData });
    }
  }

  let isNewUser = false;

  // 2. Nếu chưa có tài khoản User:
  if (!user) {
    // Kiểm tra xem số ĐT này có máy trong bảng Serial không để lấy tên thật
    const existingCustomerSerial = await prisma.serial.findFirst({
      where: {
        customerPhone: {
          in: phoneVariants
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const customerName = zaloProfile?.name || existingCustomerSerial?.customerName || `Khách hàng ${cleanPhone.slice(-4)}`;
    const generatedUsername = `zalo_${cleanPhone}`;

    // Tự động khởi tạo tài khoản Khách Hàng mới (chỉ cấp quyền STAFF / group CUSTOMER)
    user = await prisma.user.create({
      data: {
        username: generatedUsername,
        passwordHash: '$2b$10$ZaloMiniAppUserDefaultPasswordHashFallback',
        fullName: customerName,
        phoneNumber: cleanPhone,
        avatar: zaloProfile?.avatar || null,
        role: 'STAFF' as any,
        group: 'CUSTOMER',
        isActive: true
      }
    });

    isNewUser = true;
    logger.info('Created new Zalo Mini App Customer user', { userId: user.id, phone: cleanPhone, name: customerName, hasAvatar: !!zaloProfile?.avatar });
  }

  // 3. Tạo JWT Token đăng nhập Zalo Mini App (giới hạn an toàn 14 ngày, phân tách độc lập với hệ thống nội bộ)
  const miniAppJwtSecret = process.env.ZALO_MINIAPP_JWT_SECRET || process.env.JWT_SECRET;
  if (!miniAppJwtSecret) {
    logger.error('ZALO_MINIAPP_JWT_SECRET is not configured in environment');
    throw new Error('Lỗi cấu hình bảo mật máy chủ (thiếu ZALO_MINIAPP_JWT_SECRET)');
  }

  const token = jwt.sign(
    {
      id: user.id,
      username: user.username,
      role: 'CUSTOMER',
      group: 'CUSTOMER',
      fullName: user.fullName,
      phoneNumber: user.phoneNumber
    },
    miniAppJwtSecret,
    {
      expiresIn: '14d',
      audience: 'truliva-miniapp'
    }
  );

  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      fullName: zaloProfile?.name || user.fullName,
      phoneNumber: user.phoneNumber || cleanPhone,
      role: 'CUSTOMER',
      avatar: user.avatar || zaloProfile?.avatar || null
    },
    isNewUser
  };
}

export const ZaloMiniAppService = {
  authenticate: authenticateZaloMiniAppUser,
  decodeZaloPhoneToken,
  normalizePhone
};
