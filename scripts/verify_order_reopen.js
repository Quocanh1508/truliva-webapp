/**
 * Verify sửa lỗi mở lại đơn hàng đã "hoàn thành" (ORDER_REOPEN + isExplicitUnassign).
 * Tuân thủ Rule 7 (Zero Hard-Delete): KHÔNG sử dụng delete/deleteMany/DELETE SQL.
 *
 * Chạy trên VPS trong thư mục dự án:
 *   node scripts/verify_order_reopen.js          # Chỉ đọc: 401 + 404, không đụng đơn thật (an toàn cả Prod)
 *   node scripts/verify_order_reopen.js --write  # CHỈ SANDBOX: test quyền + trọn luồng reopen → cancel trên đơn ZZ tự tạo
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const jwt = require('jsonwebtoken');
const prisma = require('../dist/config/database').default;

const DB = (process.env.DATABASE_URL || '').split('/').pop().split('?')[0];
const PORT = process.env.PORT || 3000;
const BASE = `http://127.0.0.1:${PORT}/api`;
const JWT_SECRET = process.env.JWT_SECRET;

let fail = 0;
function expect(label, got, want) {
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? '✓' : '✗'} ${label}: ${JSON.stringify(got)} (mong đợi ${JSON.stringify(want)})`);
}

async function call(p, token, opt = {}) {
  const r = await fetch(BASE + p, {
    ...opt,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opt.headers || {}),
    },
  });
  return { s: r.status, j: await r.json().catch(() => ({})) };
}

function tokenFor(user) {
  return jwt.sign({ id: user.id, role: user.role, tv: user.tokenVersion ?? 0 }, JWT_SECRET, { expiresIn: '5m' });
}

(async () => {
  console.log('DB:', DB, '| PORT:', PORT);
  expect('PATCH /orders/fake không token → 401', (await call('/orders/fake-id', null, { method: 'PATCH', body: '{}' })).s, 401);

  // group null phải liệt kê riêng: SQL coi NOT (NULL = 'CUSTOMER') là không khớp
  const activeStaff = (role) =>
    prisma.user.findFirst({ where: { role, isActive: true, OR: [{ group: null }, { NOT: { group: 'CUSTOMER' } }] } });
  const adminUser = await activeStaff('ADMIN');
  expect('có user ADMIN active để test', Boolean(adminUser), true);

  if (adminUser) {
    const res = await call('/orders/non-existent-id-check', tokenFor(adminUser), {
      method: 'PATCH',
      body: JSON.stringify({ adminStatus: 'chờ xử lý', isExplicitUnassign: true }),
    });
    expect('ADMIN PATCH đơn không tồn tại → 404', res.s, 404);
  }

  if (process.argv.includes('--write')) {
    if (!DB.includes('sandbox')) {
      console.error('Từ chối --write: DB không phải sandbox!');
      process.exit(2);
    }
    const ktvUser = await activeStaff('KTV');
    if (!adminUser || !ktvUser) {
      console.error('Thiếu user ADMIN hoặc KTV active trên Sandbox!');
      process.exit(2);
    }
    const tAdmin = tokenFor(adminUser);
    const station = await prisma.techStation.findFirst({ select: { id: true, mainStationId: true } });
    const fakeId = -Number(`98${String(Date.now()).slice(-5)}`);
    const completedState = {
      adminStatus: 'hoàn thành',
      assignedKtvId: ktvUser.id,
      mainStationId: station?.mainStationId || null,
      techStationId: station?.id || null,
      appointmentTime: new Date(),
    };
    const order = await prisma.order.create({
      data: {
        ...completedState,
        pancakeOrderId: fakeId,
        billFullName: 'ZZ TEST REOPEN',
        billPhoneNumber: '0399888777',
        workType: 'Bảo hành',
      },
    });

    const reopen = (token) =>
      call(`/orders/${order.id}`, token, {
        method: 'PATCH',
        body: JSON.stringify({
          adminStatus: 'chờ xử lý',
          mainStationId: null,
          techStationId: null,
          assignedKtvId: null,
          appointmentTime: null,
          rescheduleReason: null,
          isExplicitUnassign: true,
        }),
      });
    const expectReopened = async (who, token, userId) => {
      const res = await reopen(token);
      expect(`${who} mở lại đơn hoàn thành → 200`, res.s, 200);
      expect(`${who}: response.order.adminStatus`, res.j.order?.adminStatus, 'chờ xử lý');
      expect(`${who}: response.order.assignedKtvId`, res.j.order?.assignedKtvId, null);
      const after = await prisma.order.findUnique({ where: { id: order.id } });
      expect(`${who}: DB adminStatus`, after?.adminStatus, 'chờ xử lý');
      for (const f of ['assignedKtvId', 'mainStationId', 'techStationId', 'appointmentTime']) {
        expect(`${who}: DB ${f}`, after?.[f], null);
      }
      const logs = await prisma.auditLog.count({
        where: { entityType: 'Order', entityId: order.id, action: 'restored', userId },
      });
      expect(`${who}: số AuditLog restored`, logs, 1);
    };

    let limitedUser;
    try {
      // 1. Update thường (KHÔNG có isExplicitUnassign) phải BẢO TỒN trạng thái hoàn thành + KTV cũ
      const guardRes = await call(`/orders/${order.id}`, tAdmin, {
        method: 'PATCH',
        body: JSON.stringify({ adminStatus: 'chờ xử lý', assignedKtvId: null }),
      });
      expect('PATCH thiếu isExplicitUnassign → 200', guardRes.s, 200);
      const afterGuard = await prisma.order.findUnique({ where: { id: order.id } });
      expect('không có isExplicitUnassign: giữ nguyên hoàn thành', afterGuard?.adminStatus, 'hoàn thành');
      expect('không có isExplicitUnassign: giữ nguyên assignedKtvId', afterGuard?.assignedKtvId, ktvUser.id);

      // 2. User sửa được đơn thủ công nhưng KHÔNG có ORDER_REOPEN lẫn ORDER_ASSIGN_KTV (quyền cá nhân đè ma trận role)
      const suffix = Date.now();
      limitedUser = await prisma.user.create({
        data: { username: `zz_reopen_${suffix}`, passwordHash: 'x', fullName: `ZZ Reopen ${suffix}`, role: 'HOTLINE', isActive: true },
      });
      await prisma.userPermission.createMany({
        data: [
          { userId: limitedUser.id, featureKey: 'ORDER_EDIT_MANUAL', isAllowed: true },
          { userId: limitedUser.id, featureKey: 'ORDER_REOPEN', isAllowed: false },
          { userId: limitedUser.id, featureKey: 'ORDER_ASSIGN_KTV', isAllowed: false },
        ],
      });
      const tLimited = tokenFor(limitedUser);
      const denied = await reopen(tLimited);
      expect('thiếu ORDER_REOPEN → 403', denied.s, 403);
      // So nội dung lỗi vì chốt đơn thủ công cũng trả 403
      expect('403 đến từ chốt ORDER_REOPEN', denied.j.error, 'Tài khoản của bạn không có quyền thực hiện thao tác này');
      const afterDenied = await prisma.order.findUnique({ where: { id: order.id } });
      expect('bị chặn: DB adminStatus không đổi', afterDenied?.adminStatus, 'hoàn thành');
      expect('bị chặn: DB assignedKtvId không đổi', afterDenied?.assignedKtvId, ktvUser.id);

      // Cấp ORDER_REOPEN, vẫn không có ORDER_ASSIGN_KTV → phải mở lại và gỡ được KTV
      await prisma.userPermission.update({
        where: { userId_featureKey: { userId: limitedUser.id, featureKey: 'ORDER_REOPEN' } },
        data: { isAllowed: true },
      });
      await expectReopened('Chỉ có ORDER_REOPEN', tLimited, limitedUser.id);

      await prisma.order.update({ where: { id: order.id }, data: completedState });
      await expectReopened('ADMIN', tAdmin, adminUser.id);

      // 3. Sau khi mở lại → Hủy đơn thành công
      const cancelRes = await call(`/orders/${order.id}`, tAdmin, {
        method: 'PATCH',
        body: JSON.stringify({ adminStatus: 'hủy đơn', cancelReason: 'ZZ verify reopen then cancel' }),
      });
      expect('Hủy đơn sau khi mở lại → 200', cancelRes.s, 200);
      const afterCancel = await prisma.order.findUnique({ where: { id: order.id } });
      expect('DB adminStatus === hủy đơn', afterCancel?.adminStatus, 'hủy đơn');
    } finally {
      // Rule 7: Zero Hard-Delete — khóa user test, đưa đơn test về trạng thái hủy đơn
      if (limitedUser) await prisma.user.update({ where: { id: limitedUser.id }, data: { isActive: false } });
      await prisma.order.update({
        where: { id: order.id },
        data: { adminStatus: 'hủy đơn', cancelReason: 'ZZ sandbox reopen verify done' },
      });
    }
  }

  await prisma.$disconnect();
  console.log(fail ? `\nFAIL: ${fail}` : '\nPASS');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
