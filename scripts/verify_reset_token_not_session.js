// Verify (chỉ đọc): token đặt lại mật khẩu (có `sig`) không được dùng làm phiên đăng nhập.
// Chạy trên VPS: node scripts/verify_reset_token_not_session.js
// confirm-payment dùng mã đơn không tồn tại nên không ghi gì; chỉ kiểm được trên production (sandbox bỏ qua bước kiểm admin).
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const jwt = require('jsonwebtoken');
const prisma = require('../dist/config/database').default;

(async () => {
  console.log('DB:', (process.env.DATABASE_URL || '').split('/').pop().split('?')[0]);
  const base = `http://127.0.0.1:${process.env.PORT || 3000}/api`;
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true } });
  const sign = (p) => jwt.sign(p, process.env.JWT_SECRET, { expiresIn: '5m' });
  const session = sign({ id: admin.id, role: admin.role, tv: admin.tokenVersion });
  const reset = sign({ id: admin.id, sig: admin.passwordHash.substring(0, 15) }); // y như /forgot-password
  const call = async (p, tok, method = 'GET') => (await fetch(base + p, { method, headers: { Authorization: `Bearer ${tok}` } })).status;

  const isProd = String(process.env.PORT || '3000') !== '3001' && process.env.IS_SANDBOX !== 'true';
  const checks = [
    ['GET /auth/me bằng token phiên', await call('/auth/me', session), 200],
    ['GET /auth/me bằng token reset', await call('/auth/me', reset), 401],
    ...(isProd ? [
      ['confirm-payment bằng token phiên (đơn giả → 404)', await call('/zalo-miniapp/shop/orders/TRU-000000-0000/confirm-payment', session, 'POST'), 404],
      ['confirm-payment bằng token reset', await call('/zalo-miniapp/shop/orders/TRU-000000-0000/confirm-payment', reset, 'POST'), 403],
    ] : []),
  ];
  let fail = 0;
  for (const [name, got, want] of checks) { const ok = got === want; if (!ok) fail++; console.log(`${ok ? '✓' : '✗'} ${name}: ${got} (cần ${want})`); }
  console.log(fail ? `FAIL: ${fail}` : 'PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
