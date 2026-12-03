import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../config/database';
import logger from '../utils/logger';
import { requireAuth, authenticate, authorize, blockInProduction, signSessionToken } from '../middleware/authSession';
import { sendPasswordResetEmail } from '../utils/emailService';

const router = Router();

// Hash giả cùng cost 10 với hash thật, dùng khi username không tồn tại
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

// IP thật (trust proxy 1 + X-Forwarded-For của nginx) và UA, để điều tra đăng nhập lạ
const clientInfo = (req: Request) => ({ ip: req.ip, userAgent: String(req.headers['user-agent'] || '').slice(0, 300) });

const defaultAllowedOrigins = [
  'https://trulivaofficial.com',
  'https://www.trulivaofficial.com',
  'https://trulivaofficial.com:8443',
  'https://h5.zdn.vn',
  'https://zalo.me',
  'capacitor://localhost'
];

function isTrustedAuthOrigin(origin?: string): boolean {
  if (!origin) return true;
  const envOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const allowedOrigins = Array.from(new Set([...defaultAllowedOrigins, ...envOrigins]));
  if (allowedOrigins.includes(origin)) return true;
  if (
    /^https:\/\/([a-z0-9-]+\.)?trulivaofficial\.com(?::\d+)?$/i.test(origin) ||
    /^https:\/\/([a-z0-9-]+\.)?zdn\.vn$/i.test(origin) ||
    /^https:\/\/([a-z0-9-]+\.)?zalo\.me$/i.test(origin) ||
    origin.startsWith('zalo://')
  ) {
    return true;
  }
  if (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin)) {
    return true;
  }
  return false;
}

function verifyTrustedOrigin(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (!isTrustedAuthOrigin(origin)) {
    logger.warn('Blocked cross-origin auth request from untrusted origin', { origin, path: req.originalUrl });
    res.status(403).json({ error: 'Origin not allowed' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  next();
}

/**
 * POST /api/auth/login
 * Đăng nhập bằng username + password
 */
router.post('/login', async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      res.status(400).json({ error: 'Vui lòng nhập username và password' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { username: String(username).toLowerCase().trim() },
    });

    // Luôn chạy bcrypt (kể cả khi không có user) và trả chung 1 thông báo để không dò được username
    const isValid = await bcrypt.compare(String(password), user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !isValid) {
      logger.warn('Login failed', { ...clientInfo(req), username: String(username).slice(0, 100), reason: user ? 'wrong_password' : 'unknown_user' });
      res.status(401).json({ error: 'Sai tên đăng nhập hoặc mật khẩu' });
      return;
    }

    // Chỉ người biết đúng mật khẩu mới biết tài khoản bị khoá
    if (!user.isActive) {
      logger.warn('Login failed', { ...clientInfo(req), userId: user.id, username: user.username, reason: 'inactive' });
      res.status(401).json({ error: 'Tài khoản đã bị vô hiệu hóa. Vui lòng liên hệ Admin.' });
      return;
    }

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      logger.error('JWT_SECRET is not configured in environment');
      res.status(500).json({ error: 'Lỗi hệ thống' });
      return;
    }

    // Generate JWT token
    const token = signSessionToken(user, jwtSecret);

    // Set session cookie with JWT token (httpOnly, 7 ngày)
    res.cookie('session_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    });

    logger.info('User logged in with JWT', { ...clientInfo(req), userId: user.id, username: user.username, role: user.role });

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        group: user.group,
        pancakeAccountName: user.pancakeAccountName,
      },
    });
  } catch (error: any) {
    logger.error('Login error', { error: error.message, stack: error.stack });
    res.status(500).json({ error: error.message || 'Lỗi đăng nhập' });
  }
});

/**
 * POST /api/auth/logout
 */
router.post('/logout', verifyTrustedOrigin, (_req: Request, res: Response): void => {
  // Chỉ đăng xuất thiết bị này: không tăng tokenVersion, để shortcut web của KTV trên máy khác không bị đá ra.
  // Muốn thu hồi mọi token (nghi lộ token) thì đổi mật khẩu hoặc admin đổi mật khẩu/vô hiệu hoá.
  res.clearCookie('session_token');
  res.json({ message: 'Đã đăng xuất' });
});

/**
 * GET /api/auth/me
 * Lấy thông tin user hiện tại đầy đủ từ Database
 */
router.get('/me', verifyTrustedOrigin, requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        group: true,
        pancakeAccountName: true,
        email: true,
        phoneNumber: true,
        address: true,
        cccdNumber: true,
        cccdDate: true,
        cccdPlace: true,
        bankAccount: true,
        bankName: true,
        bankAccountName: true,
        techStationId: true,
        tokenVersion: true,
        techStation: {
          select: {
            name: true,
            mainStation: {
              select: {
                name: true
              }
            }
          }
        }
      },
    });

    if (!user) {
      res.status(404).json({ error: 'Không tìm thấy người dùng' });
      return;
    }

    const { tokenVersion, ...profile } = user;
    const jwtSecret = process.env.JWT_SECRET;
    let token: string | undefined;
    if (jwtSecret) {
      token = signSessionToken({ id: user.id, role: user.role, tokenVersion }, jwtSecret);

      // Thiết lập lại (làm mới) cookie để tự động gia hạn phiên đăng nhập (sliding expiration)
      res.cookie('session_token', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 ngày
      });
    }

    res.json({ user: profile, token });
  } catch (error: any) {
    logger.error('Get profile me error', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống' });
  }
});

/**
 * PUT /api/auth/profile
 * Cập nhật thông tin cá nhân đầy đủ
 */
router.put('/profile', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { 
      fullName, 
      email, 
      phoneNumber,
      address,
      cccdNumber,
      cccdDate,
      cccdPlace,
      bankAccount,
      bankName,
      bankAccountName
    } = req.body;

    if (!fullName || !fullName.trim()) {
      res.status(400).json({ error: 'Họ và tên không được để trống' });
      return;
    }

    const updatedUser = await prisma.user.update({
      where: { id: req.user!.id },
      data: {
        fullName: fullName.trim(),
        email: email ? email.trim() : null,
        phoneNumber: phoneNumber ? phoneNumber.trim() : null,
        address: address !== undefined ? (address.trim() || null) : undefined,
        cccdNumber: cccdNumber !== undefined ? (cccdNumber.trim() || null) : undefined,
        cccdDate: cccdDate !== undefined ? (cccdDate.trim() || null) : undefined,
        cccdPlace: cccdPlace !== undefined ? (cccdPlace.trim() || null) : undefined,
        bankAccount: bankAccount !== undefined ? (bankAccount.trim() || null) : undefined,
        bankName: bankName !== undefined ? (bankName.trim() || null) : undefined,
        bankAccountName: bankAccountName !== undefined ? (bankAccountName.trim() || null) : undefined,
      },
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        email: true,
        phoneNumber: true,
        address: true,
        cccdNumber: true,
        cccdDate: true,
        cccdPlace: true,
        bankAccount: true,
        bankName: true,
        bankAccountName: true,
        techStationId: true,
        techStation: {
          select: {
            name: true,
            mainStation: {
              select: {
                name: true
              }
            }
          }
        }
      },
    });

    logger.info('User updated their own profile', { userId: updatedUser.id });
    res.json({ message: 'Cập nhật thông tin cá nhân thành công', user: updatedUser });
  } catch (error: any) {
    logger.error('Update profile error', { error: error.message });
    res.status(500).json({ error: 'Lỗi khi cập nhật thông tin cá nhân' });
  }
});

/**
 * POST /api/auth/change-password
 * KTV hoặc Admin tự thay đổi mật khẩu của mình
 */
router.post('/change-password', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: 'Vui lòng nhập mật khẩu hiện tại và mật khẩu mới' });
      return;
    }

    if (newPassword.length < 8) {
      res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 8 ký tự' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { id: true, passwordHash: true },
    });

    if (!user) {
      res.status(404).json({ error: 'Không tìm thấy người dùng' });
      return;
    }

    const isValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isValid) {
      logger.warn('Change password failed: wrong current password', { ...clientInfo(req), userId: user.id });
      res.status(400).json({ error: 'Mật khẩu hiện tại không đúng' });
      return;
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 10);

    // Đổi mật khẩu thu hồi mọi phiên cũ; cấp token mới cho phiên đang dùng
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: newPasswordHash, tokenVersion: { increment: 1 } },
      select: { id: true, role: true, tokenVersion: true },
    });
    const token = signSessionToken(updated, process.env.JWT_SECRET!);
    res.cookie('session_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    logger.info('Password changed by user', { ...clientInfo(req), userId: user.id });

    res.json({ message: 'Thay đổi mật khẩu thành công', token });
  } catch (error: any) {
    logger.error('Change password error', { error: error.message });
    res.status(500).json({ error: 'Lỗi khi thay đổi mật khẩu' });
  }
});

/**
 * POST /api/auth/forgot-password
 * Yêu cầu gửi email reset password
 */
router.post('/forgot-password', async (req: Request, res: Response): Promise<void> => {
  try {
    const { usernameOrEmail } = req.body;

    if (!usernameOrEmail) {
      res.status(400).json({ error: 'Vui lòng nhập username hoặc email' });
      return;
    }

    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { username: usernameOrEmail.toLowerCase().trim() },
          { email: { equals: usernameOrEmail.trim(), mode: 'insensitive' } },
        ],
      },
    });

    // Mọi trường hợp đều trả cùng một câu, để không dò được username/email nào tồn tại
    const genericMessage = 'Nếu tài khoản tồn tại và đã có email, liên kết khôi phục mật khẩu đã được gửi vào email đó. Nếu không nhận được, vui lòng liên hệ Admin để đặt lại mật khẩu.';
    if (!user || !user.isActive || !user.email) {
      logger.info('Password reset request ignored', { ...clientInfo(req), reason: !user ? 'not_found' : !user.isActive ? 'inactive' : 'no_email', userId: user?.id });
      res.json({ message: genericMessage });
      return;
    }

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      logger.error('JWT_SECRET is not configured in environment');
      res.status(500).json({ error: 'Lỗi hệ thống' });
      return;
    }

    // Generate JWT token valid for 15 minutes, with signature containing passwordHash fragment for single-use logic
    const signature = user.passwordHash.substring(0, 15);
    const token = jwt.sign(
      { id: user.id, sig: signature },
      jwtSecret,
      { expiresIn: '15m' }
    );

    const appUrl = process.env.APP_URL || 'http://localhost:5173';
    const resetLink = `${appUrl}/reset-password?token=${token}`;

    // Không chờ gửi mail: thời gian phản hồi cũng không được lộ là tài khoản có tồn tại
    const logInfo = { ...clientInfo(req), userId: user.id, email: user.email };
    sendPasswordResetEmail(user.email, resetLink, user.fullName)
      .then((sent) => sent ? logger.info('Password reset request successful', logInfo) : logger.error('Password reset email failed', logInfo))
      .catch((err) => logger.error('Password reset email failed', { ...logInfo, error: err.message }));
    res.json({ message: genericMessage });
  } catch (error: any) {
    logger.error('Forgot password error', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi yêu cầu khôi phục mật khẩu' });
  }
});

/**
 * POST /api/auth/reset-password
 * Thực hiện đặt lại mật khẩu mới bằng reset token
 */
router.post('/reset-password', async (req: Request, res: Response): Promise<void> => {
  try {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      res.status(400).json({ error: 'Thiếu thông tin yêu cầu' });
      return;
    }

    if (newPassword.length < 8) {
      res.status(400).json({ error: 'Mật khẩu mới phải có ít nhất 8 ký tự' });
      return;
    }

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      logger.error('JWT_SECRET is not configured in environment');
      res.status(500).json({ error: 'Lỗi hệ thống' });
      return;
    }

    let decoded: any;
    try {
      decoded = jwt.verify(token, jwtSecret);
    } catch (err: any) {
      logger.warn('Invalid or expired reset token used', { ...clientInfo(req), error: err.message });
      res.status(400).json({ error: 'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn' });
      return;
    }

    const { id, sig } = decoded;
    if (!id || !sig) {
      res.status(400).json({ error: 'Liên kết không hợp lệ' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, passwordHash: true, username: true },
    });

    if (!user) {
      res.status(404).json({ error: 'Người dùng không tồn tại' });
      return;
    }

    // Verify signature fragment (check if token was already used)
    const currentSignature = user.passwordHash.substring(0, 15);
    if (currentSignature !== sig) {
      res.status(400).json({ error: 'Liên kết này đã được sử dụng hoặc đã hết hiệu lực' });
      return;
    }

    // Hash new password and update
    const newPasswordHash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: newPasswordHash, tokenVersion: { increment: 1 } },
    });

    logger.info('Password reset successfully via email link', { ...clientInfo(req), userId: user.id, username: user.username });
    res.json({ message: 'Đặt lại mật khẩu thành công. Vui lòng đăng nhập lại.' });
  } catch (error: any) {
    logger.error('Reset password error', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi đặt lại mật khẩu' });
  }
});

router.get(['/check-nga', '/debug-users'], blockInProduction, authenticate, authorize('ADMIN'), async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await prisma.user.findFirst({
      where: { fullName: { contains: 'Phạm Thị Nga' } }
    });
    if (!user) {
      res.json({ error: 'Nga not found' });
      return;
    }

    const creatorName = user.pancakeAccountName || '';
    
    const createdManualLogs = await prisma.auditLog.findMany({
      where: {
        entityType: 'Order',
        action: 'created_manual',
        userId: user.id
      },
      select: { entityId: true }
    });
    const createdManualOrderIds = createdManualLogs.map(log => log.entityId);

    const specificOrders = await prisma.order.findMany({
      where: { pancakeOrderId: { in: [-38, -37, -36, -30, -29, -45] } },
      select: {
        id: true,
        pancakeOrderId: true,
        billFullName: true,
        adminStatus: true,
        rawData: true,
        serviceReports: {
          select: { id: true, customerName: true, approvalStatus: true }
        }
      }
    });

    res.json({
      user: {
        id: user.id,
        fullName: user.fullName,
        role: user.role,
        group: user.group,
        pancakeAccountName: user.pancakeAccountName
      },
      createdManualOrderIds,
      specificOrders
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
