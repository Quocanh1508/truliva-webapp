/**
 * Verify HTTP & JSON payload cho tính năng KTV đăng ký người thân xem chip IoT.
 * Tuân thủ Rule 7 (Zero Hard-Delete): KHÔNG sử dụng delete/deleteMany/DELETE SQL.
 *
 * Chạy trên VPS trong thư mục dự án:
 *   node scripts/verify_serial_member_ktv.js          # Chỉ đọc + test validation/RBAC (an toàn cả Prod)
 *   node scripts/verify_serial_member_ktv.js --write  # CHỈ SANDBOX: test trọn luồng thêm người thân + Mini App + AuditLog
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const jwt = require('jsonwebtoken');
const prisma = require('../dist/config/database').default;

const DB = (process.env.DATABASE_URL || '').split('/').pop().split('?')[0];
const PORT = process.env.PORT || 3000;
const BASE = `http://127.0.0.1:${PORT}/api`;
const JWT_SECRET = process.env.JWT_SECRET;
const MINIAPP_SECRET = process.env.ZALO_MINIAPP_JWT_SECRET || JWT_SECRET;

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

function staffToken(user) {
  return jwt.sign({ id: user.id, role: user.role, tv: user.tokenVersion ?? 0 }, JWT_SECRET, { expiresIn: '5m' });
}

function miniappToken(user) {
  return jwt.sign({ id: user.id, role: 'CUSTOMER', group: 'CUSTOMER' }, MINIAPP_SECRET, {
    audience: 'truliva-miniapp',
    expiresIn: '5m',
  });
}

(async () => {
  console.log('DB:', DB, '| PORT:', PORT);

  // 1. Auth guards
  expect('lookup không token → 401', (await call('/serials/members/lookup?serialNumber=TEST123456', null)).s, 401);
  expect('register không token → 401', (await call('/serials/members/register', null, { method: 'POST', body: '{}' })).s, 401);
  expect('history không token → 401', (await call('/serials/members/history', null)).s, 401);

  // 2. Lấy tài khoản mẫu đang active trong DB để test RBAC
  const adminUser = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true, NOT: { group: 'CUSTOMER' } } });
  const ktvUser = await prisma.user.findFirst({ where: { role: 'KTV', isActive: true, NOT: { group: 'CUSTOMER' } } });
  const salerUser = await prisma.user.findFirst({ where: { role: 'SALER', isActive: true, NOT: { group: 'CUSTOMER' } } });
  const customerUser = await prisma.user.findFirst({ where: { group: 'CUSTOMER' } });

  if (customerUser) {
    const tCust = miniappToken(customerUser);
    expect('token Mini App CUSTOMER bị chặn → 403', (await call('/serials/members/register', tCust, { method: 'POST', body: '{}' })).s, 403);
  }

  if (salerUser) {
    const tSaler = staffToken(salerUser);
    const hasOverride = await prisma.userPermission.findUnique({
      where: { userId_featureKey: { userId: salerUser.id, featureKey: 'SERIAL_MEMBER_ADD_BY_KTV' } },
    });
    if (!hasOverride) {
      expect('role SALER không có quyền → 403', (await call('/serials/members/register', tSaler, { method: 'POST', body: '{}' })).s, 403);
      expect('role SALER tra cứu lookup → 403', (await call('/serials/members/lookup?serialNumber=TEST123456', tSaler)).s, 403);
      expect('role SALER xem history → 403', (await call('/serials/members/history', tSaler)).s, 403);
    }
  }

  if (adminUser) {
    const tAdmin = staffToken(adminUser);
    const hist = await call('/serials/members/history', tAdmin);
    expect('ADMIN GET /members/history → 200', hist.s, 200);
    expect('ADMIN history.success === true', hist.j.success, true);
    expect('ADMIN history.records là array', Array.isArray(hist.j.records), true);
  } else {
    console.log('⚠️ Không tìm thấy user ADMIN active');
  }

  if (ktvUser) {
    const tKtv = staffToken(ktvUser);
    const hist = await call('/serials/members/history', tKtv);
    expect('KTV GET /members/history → 200', hist.s, 200);
    expect('KTV history.records là array', Array.isArray(hist.j.records), true);

    // Validation tests (không ghi DB)
    expect(
      'thiếu ownerConfirmed → 400',
      (await call('/serials/members/register', tKtv, {
        method: 'POST',
        body: JSON.stringify({ serialNumber: 'TEST123456', ownerPhone: '0912345678', memberPhone: '0987654321', ownerConfirmed: false }),
      })).s,
      400
    );
    expect(
      'SĐT người mua sai → 400',
      (await call('/serials/members/register', tKtv, {
        method: 'POST',
        body: JSON.stringify({ serialNumber: 'TEST123456', ownerPhone: '12345', memberPhone: '0987654321', ownerConfirmed: true }),
      })).s,
      400
    );
    expect(
      'SĐT người thân trùng SĐT người mua → 400',
      (await call('/serials/members/register', tKtv, {
        method: 'POST',
        body: JSON.stringify({ serialNumber: 'TEST123456', ownerPhone: '0912345678', memberPhone: '0912 345 678', ownerConfirmed: true }),
      })).s,
      400
    );
    const mismatch = await call('/serials/members/register', tKtv, {
      method: 'POST',
      body: JSON.stringify({ serialNumber: 'NONEXISTENT99999', ownerPhone: '0912345678', memberPhone: '0987654321', ownerConfirmed: true }),
    });
    expect('Serial không khớp/không tồn tại → 400', mismatch.s, 400);
    expect('thông báo chung không lộ tồn tại serial', String(mismatch.j.error || '').includes('không khớp'), true);

    const lookupMiss = await call('/serials/members/lookup?serialNumber=NONEXISTENT99999', tKtv);
    expect('lookup không tìm thấy → 200 exists:false', lookupMiss.s === 200 && lookupMiss.j.exists === false, true);
  } else {
    console.log('⚠️ Không tìm thấy user KTV active');
  }

  // 3. Full write flow on SANDBOX ONLY
  if (process.argv.includes('--write')) {
    if (!DB.includes('sandbox')) {
      console.error('Từ chối --write: DB không phải sandbox!');
      process.exit(2);
    }

    const suffix = String(Date.now()).slice(-6);
    const ownerPhone = `0391${suffix}`;
    const memberPhone = `0392${suffix}`;
    const serialNumber = `ZZKTVMEM${suffix}`;

    const [ktvAssigned, ktvOther, familyUser] = await Promise.all([
      prisma.user.create({ data: { username: `zz_ktv_a_${suffix}`, passwordHash: 'x', fullName: `ZZ KTV A ${suffix}`, role: 'KTV', isActive: true } }),
      prisma.user.create({ data: { username: `zz_ktv_b_${suffix}`, passwordHash: 'x', fullName: `ZZ KTV B ${suffix}`, role: 'KTV', isActive: true } }),
      prisma.user.create({ data: { username: `zz_fam_${suffix}`, passwordHash: 'x', fullName: `ZZ Family ${suffix}`, role: 'KTV', group: 'CUSTOMER', phoneNumber: memberPhone, isActive: true } }),
    ]);

    const serial = await prisma.serial.create({
      data: {
        serialNumber,
        model: 'Truliva Test Model',
        status: 'Đã kích hoạt',
        customerPhone: ownerPhone,
        customerName: 'ZZ PRIVATE OWNER NAME',
        address: 'ZZ PRIVATE ADDRESS 123',
      },
    });

    // Ca dịch vụ gắn KTV A khớp SĐT chủ máy (serial.orderId = null — mô phỏng đúng thực tế đi lắp chip)
    const order = await prisma.order.create({
      data: {
        pancakeOrderId: -Number(`9${suffix}`),
        billPhoneNumber: ownerPhone,
        billFullName: 'ZZ PRIVATE OWNER NAME',
        assignedKtvId: ktvAssigned.id,
        adminStatus: 'đang thực hiện',
        workType: 'Lắp đặt',
      },
    });

    try {
      const tKtvA = staffToken(ktvAssigned);
      const tKtvB = staffToken(ktvOther);
      const tFam = miniappToken(familyUser);

      // KTV A tra cứu Serial → thấy đúng tên + SĐT chủ máy, KHÔNG lộ địa chỉ/hóa đơn
      const lookupA = await call(`/serials/members/lookup?serialNumber=${serialNumber}`, tKtvA);
      expect('KTV A lookup → 200', lookupA.s, 200);
      expect('lookupA exists === true', lookupA.j.exists, true);
      expect('lookupA ownerName khớp', lookupA.j.serial?.ownerName, 'ZZ PRIVATE OWNER NAME');
      expect('lookupA ownerPhone khớp', lookupA.j.serial?.ownerPhone, ownerPhone);
      expect('lookupA isAssignedToMe === true', lookupA.j.serial?.isAssignedToMe, true);
      expect('lookupA không lộ địa chỉ/hóa đơn/email', !('address' in (lookupA.j.serial || {})) && !('invoiceImageUrl' in (lookupA.j.serial || {})) && !('email' in (lookupA.j.serial || {})), true);

      // KTV B tra cứu thấy tên/SĐT để xác minh nhưng isAssignedToMe === false và vẫn bị chặn POST 403
      const lookupB = await call(`/serials/members/lookup?serialNumber=${serialNumber}`, tKtvB);
      expect('KTV B lookup isAssignedToMe === false', lookupB.j.serial?.isAssignedToMe, false);

      // KTV B (không được giao ca) bị chặn 403
      const blocked = await call('/serials/members/register', tKtvB, {
        method: 'POST',
        body: JSON.stringify({ serialNumber, ownerPhone, memberPhone, ownerConfirmed: true }),
      });
      expect('KTV không phụ trách ca bị chặn → 403', blocked.s, 403);

      // KTV A (được giao ca, dù serial.orderId = null) thêm thành công
      const okRes = await call('/serials/members/register', tKtvA, {
        method: 'POST',
        body: JSON.stringify({
          serialNumber,
          ownerPhone: '84' + ownerPhone.slice(1),
          memberPhone: `${memberPhone.slice(0, 4)} ${memberPhone.slice(4, 7)} ${memberPhone.slice(7)}`,
          ownerConfirmed: true,
          note: 'Vợ chủ máy test',
        }),
      });
      expect('KTV phụ trách thêm người thân → 200', okRes.s, 200);
      expect('payload.success === true', okRes.j.success, true);
      expect('payload.serial.serialNumber khớp', okRes.j.serial?.serialNumber, serialNumber);
      expect('payload.serial.memberCount === 1', okRes.j.serial?.memberCount, 1);
      expect('payload.member.phone chuẩn hóa 10 số', okRes.j.member?.phone, memberPhone);
      expect(
        'không lộ PII chủ máy trong response',
        !('customerName' in (okRes.j.serial || {})) && !('address' in (okRes.j.serial || {})) && !('customerPhone' in (okRes.j.serial || {})),
        true
      );

      // Thêm trùng → 409
      const dupRes = await call('/serials/members/register', tKtvA, {
        method: 'POST',
        body: JSON.stringify({ serialNumber, ownerPhone, memberPhone, ownerConfirmed: true }),
      });
      expect('thêm trùng số người thân → 409', dupRes.s, 409);

      // AuditLog được ghi đầy đủ
      const audit = await prisma.auditLog.findFirst({
        where: { entityType: 'Serial', entityId: serial.id, action: 'add_serial_member_by_ktv' },
      });
      expect('AuditLog đã được ghi', Boolean(audit), true);
      expect('AuditLog ghi đúng userId KTV A', audit?.userId, ktvAssigned.id);

      // Lịch sử của KTV A có bản ghi mới
      const histA = await call('/serials/members/history', tKtvA);
      expect('KTV A thấy lượt vừa thêm trong history', (histA.j.records || []).some(r => r.serialNumber === serialNumber), true);

      // Người thân mở Zalo Mini App thấy máy ngay (isShared: true, không lộ PII chủ máy)
      const famSerials = await call('/zalo-miniapp/my-serials', tFam);
      expect('Mini App my-serials → 200', famSerials.s, 200);
      const shared = (famSerials.j.serials || []).find(s => s.serialNumber === serialNumber);
      expect('người thân thấy máy ngay trên Mini App', shared?.isShared, true);
      expect('Mini App không lộ tên/địa chỉ/SĐT đầy đủ chủ máy', Boolean(shared) && !('customerName' in shared) && !('address' in shared) && !('customerPhone' in shared), true);
    } finally {
      // Rule 7: Zero Hard-Delete — chỉ soft-disable dữ liệu test trên Sandbox
      await prisma.order.update({ where: { id: order.id }, data: { adminStatus: 'hủy đơn', cancelReason: 'Sandbox verification test done' } });
      await prisma.user.updateMany({ where: { id: { in: [ktvAssigned.id, ktvOther.id, familyUser.id] } }, data: { isActive: false } });
      await prisma.serial.update({ where: { id: serial.id }, data: { status: 'Chưa kích hoạt' } });
    }
  }

  await prisma.$disconnect();
  console.log(fail ? `\nFAIL: ${fail}` : '\nPASS');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
