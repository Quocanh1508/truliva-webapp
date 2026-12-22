#!/usr/bin/env node
/**
 * Kiểm tra API thêm serial nhập tay POST /api/serials trên VPS (http://127.0.0.1:<PORT>).
 *
 *   node scripts/verify_serial_create.js          → không ghi dữ liệu (lỗi 400/409/403), chạy được trên production
 *   node scripts/verify_serial_create.js --write  → tạo 1 serial test, kiểm tra rồi xoá (CHỈ sandbox)
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
require('ts-node/register/transpile-only');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database').default;
const { isSandboxEnvironment } = require('../src/utils/sandboxGuard');

const PORT = process.env.PORT || 3000;
const BASE = `http://127.0.0.1:${PORT}/api/serials`;
const WRITE = process.argv.includes('--write');

let failures = 0;
function check(cond, label) {
  console.log(`${cond ? '✅' : '❌'} ${label}`);
  if (!cond) failures++;
}

async function main() {
  console.log(`DB: ${new URL(process.env.DATABASE_URL).pathname.slice(1)} · API: ${BASE}`);
  const sel = { id: true, role: true, group: true, tokenVersion: true };
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true }, select: sel });
  const signFor = (u) => jwt.sign({ id: u.id, role: u.role, group: u.group, tv: u.tokenVersion ?? 0 }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const post = async (tok, body) => {
    const r = await fetch(BASE, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const adminTok = signFor(admin);

  // Các ca lỗi: không ghi gì vào DB
  let r = await post(adminTok, { model: 'X' });
  check(r.status === 400, `Thiếu serial → 400 (${r.status} ${r.json?.error})`);
  r = await post(adminTok, { serialNumber: 'ZZVERIFYNOMODEL' });
  check(r.status === 400, `Thiếu model → 400 (${r.status} ${r.json?.error})`);
  r = await post(adminTok, { serialNumber: 'ZZVERIFYPHONE', model: 'X', customerPhone: '123' });
  check(r.status === 400, `SĐT sai → 400 (${r.status} ${r.json?.error})`);
  r = await post(adminTok, { serialNumber: 'ZZVERIFYSTATUS', model: 'X', status: 'Bậy' });
  check(r.status === 400, `Trạng thái lạ → 400 (${r.status} ${r.json?.error})`);
  const existing = await prisma.serial.findFirst({ select: { serialNumber: true } });
  r = await post(adminTok, { serialNumber: existing.serialNumber, model: 'X' });
  check(r.status === 409, `Serial đã có (${existing.serialNumber}) → 409 (${r.status} ${r.json?.error})`);

  const ktv = await prisma.user.findFirst({ where: { role: 'KTV', isActive: true }, select: sel });
  if (ktv) {
    r = await post(signFor(ktv), {}); // body rỗng: kể cả có quyền cũng chỉ ra 400, không ghi
    check(r.status === 403, `KTV không có quyền SERIAL_IMPORT_EXCEL → 403 (${r.status})`);
  }

  if (WRITE) {
    if (!isSandboxEnvironment()) throw new Error('--write chỉ chạy trên sandbox');
    const sn = `ZZTEST${Date.now()}`;
    try {
      r = await post(adminTok, {
        serialNumber: ` ${sn.toLowerCase()} `, model: 'Máy lọc nước Truliva UR5840', status: 'Đã kích hoạt',
        customerName: 'Khách Test', customerPhone: '0912345678', address: '1 Test', province: 'Hà Nội',
        activationDate: '2026-12-01T00:00:00.000Z', activatedBy: 'ADMIN'
      });
      const s = r.json?.serial;
      check(r.status === 200 && r.json?.success === true, `Tạo serial → 200 success (${r.status} ${r.json?.error || ''})`);
      check(s?.serialNumber === sn, `Serial được làm sạch: ${s?.serialNumber}`);
      check(s?.importBatchId === 'Nhập tay', `Lô nhập = "Nhập tay" (${s?.importBatchId})`);
      check(!!s?.warrantyExpiryDate && new Date(s.warrantyExpiryDate) > new Date(s.activationDate), `Tự tính hạn BH: ${s?.warrantyExpiryDate}`);
      check(s?.importedById === admin.id, 'importedById = người tạo');
      const audit = await prisma.auditLog.count({ where: { entityType: 'Serial', entityId: s?.id, action: 'created_manual' } });
      check(audit === 1, 'Có audit log created_manual');
      r = await post(adminTok, { serialNumber: sn, model: 'X' });
      check(r.status === 409, `Tạo lại cùng serial → 409 (${r.status})`);
    } finally {
      const del = await prisma.serial.findUnique({ where: { serialNumber: sn }, select: { id: true } });
      if (del) {
        await prisma.auditLog.deleteMany({ where: { entityType: 'Serial', entityId: del.id } });
        await prisma.serial.delete({ where: { id: del.id } });
        console.log(`🧹 Đã xoá serial test ${sn}`);
      }
    }
  }

  console.log(failures ? `\n❌ ${failures} kiểm tra lỗi` : '\n✅ Tất cả kiểm tra đạt');
  await prisma.$disconnect();
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
