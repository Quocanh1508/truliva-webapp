/**
 * Verify sửa lỗi mở lại đơn hàng đã "hoàn thành" (ORDER_REOPEN + isExplicitUnassign).
 * Tuân thủ Rule 7 (Zero Hard-Delete): KHÔNG sử dụng delete/deleteMany/DELETE SQL.
 *
 * Chạy trên VPS trong thư mục dự án:
 *   node scripts/verify_order_reopen.js          # Chỉ đọc + test RBAC (an toàn cả Prod)
 *   node scripts/verify_order_reopen.js --write  # CHỈ SANDBOX: test trọn luồng reopen → cancel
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

  const adminUser = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true, NOT: { group: 'CUSTOMER' } } });
  const ktvUser = await prisma.user.findFirst({ where: { role: 'KTV', isActive: true, NOT: { group: 'CUSTOMER' } } });
  const salerUser = await prisma.user.findFirst({ where: { role: 'SALER', isActive: true, NOT: { group: 'CUSTOMER' } } });

  if (salerUser) {
    const sampleCompleted = await prisma.order.findFirst({ where: { adminStatus: 'hoàn thành', pancakeOrderId: { lt: 0 } }, select: { id: true } });
    if (sampleCompleted) {
      const hasReopen = await prisma.userPermission.findUnique({
        where: { userId_featureKey: { userId: salerUser.id, featureKey: 'ORDER_REOPEN' } },
      });
      if (!hasReopen) {
        const res = await call(`/orders/${sampleCompleted.id}`, tokenFor(salerUser), {
          method: 'PATCH',
          body: JSON.stringify({ adminStatus: 'chờ xử lý', assignedKtvId: null, isExplicitUnassign: true }),
        });
        expect('SALER không có quyền ORDER_REOPEN bị chặn → 403', res.s, 403);
      }
    }
  }

  if (adminUser && !process.argv.includes('--write')) {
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
    if (!adminUser || !ktvUser) {
      console.error('Thiếu user ADMIN hoặc KTV active trên Sandbox!');
      process.exit(2);
    }
    const tAdmin = tokenFor(adminUser);
    const station = await prisma.techStation.findFirst({ select: { id: true, mainStationId: true } });
    const fakeId = -Number(`98${String(Date.now()).slice(-5)}`);
    const order = await prisma.order.create({
      data: {
        pancakeOrderId: fakeId,
        billFullName: 'ZZ TEST REOPEN',
        billPhoneNumber: '0399888777',
        adminStatus: 'hoàn thành',
        workType: 'Bảo hành',
        assignedKtvId: ktvUser.id,
        mainStationId: station?.mainStationId || null,
        techStationId: station?.id || null,
        appointmentTime: new Date(),
      },
    });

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

      // 2. Mở lại đơn chủ động (isExplicitUnassign: true + adminStatus: 'chờ xử lý')
      const reopenRes = await call(`/orders/${order.id}`, tAdmin, {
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
      expect('Mở lại đơn hoàn thành (isExplicitUnassign:true) → 200', reopenRes.s, 200);
      expect('response.order.adminStatus === chờ xử lý', reopenRes.j.order?.adminStatus, 'chờ xử lý');
      expect('response.order.assignedKtvId === null', reopenRes.j.order?.assignedKtvId, null);

      const afterReopen = await prisma.order.findUnique({ where: { id: order.id } });
      expect('DB adminStatus === chờ xử lý', afterReopen?.adminStatus, 'chờ xử lý');
      expect('DB assignedKtvId === null', afterReopen?.assignedKtvId, null);
      expect('DB mainStationId === null', afterReopen?.mainStationId, null);
      expect('DB techStationId === null', afterReopen?.techStationId, null);
      expect('DB appointmentTime === null', afterReopen?.appointmentTime, null);

      const log = await prisma.auditLog.findFirst({
        where: { entityType: 'Order', entityId: order.id, action: 'restored' },
      });
      expect('AuditLog action === restored đã được ghi', Boolean(log), true);

      // 3. Sau khi mở lại → Hủy đơn thành công
      const cancelRes = await call(`/orders/${order.id}`, tAdmin, {
        method: 'PATCH',
        body: JSON.stringify({ adminStatus: 'hủy đơn', cancelReason: 'ZZ verify reopen then cancel' }),
      });
      expect('Hủy đơn sau khi mở lại → 200', cancelRes.s, 200);
      const afterCancel = await prisma.order.findUnique({ where: { id: order.id } });
      expect('DB adminStatus === hủy đơn', afterCancel?.adminStatus, 'hủy đơn');
    } finally {
      // Rule 7: Zero Hard-Delete — đảm bảo đơn test ở trạng thái hủy đơn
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
