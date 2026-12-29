// Verify (chỉ đọc, HTTP thật trên VPS): từ 12/2026 mỗi KTV mỗi ngày được đúng phí km của ca có phí cao nhất.
//   node scripts/verify_salary_distance_pick.js [MM/YYYY]
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const jwt = require('jsonwebtoken');
const prisma = require('../dist/config/database').default;
const { resolveKtv } = require('../dist/services/salaryConfig');
const { getRateType } = require('../dist/services/salaryService');

(async () => {
  console.log('DB:', (process.env.DATABASE_URL || '').split('/').pop().split('?')[0]);
  const month = process.argv[2] || '12/2026';
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true } });
  const token = jwt.sign({ id: admin.id, role: admin.role, group: admin.group, tv: admin.tokenVersion }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const get = async (p) => {
    const r = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/salaries${p}?month=${month}`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status !== 200) throw new Error(`GET ${p} → ${r.status}`);
    return r.json();
  };
  const [{ config }, { salaries }] = await Promise.all([get('/config'), get('/calculate')]);
  if (!config.distance.oncePerDay) { console.log('Tháng này tính phí km mọi ca, không áp dụng'); process.exit(0); }
  let days = 0, skipped = 0, fail = 0;
  for (const s of salaries) {
    const k = resolveKtv(config, s.userId);
    const fee = (c) => k.noDistanceFee ? 0
      : Math.max(0, c.distance - (['thayLoc', 'suaChua'].includes(getRateType(c.workType)) ? k.freeKmTLSC : k.freeKm)) * k.kmRate;
    const byDay = {};
    for (const c of s.cases) (byDay[new Date(c.createdAt).toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })] ??= []).push(c);
    for (const [day, cases] of Object.entries(byDay)) {
      if (cases.some(c => c.customCosts?.distanceCost !== undefined)) { skipped++; continue; } // Admin nhập tay
      days++;
      const got = cases.reduce((a, c) => a + c.distanceCost, 0);
      const want = Math.max(...cases.map(fee));
      if (Math.abs(got - want) > 0.01) { fail++; console.log(`✗ ${s.fullName} ${day}: ${got}, đáng ra ${want}`); }
    }
  }
  console.log(`${month}: ${days} ngày công, bỏ qua ${skipped} ngày nhập tay, tổng lương ${salaries.reduce((a, s) => a + s.calculatedCost, 0)}`);
  console.log(fail || !days ? `FAIL: ${fail}` : 'PASS');
  process.exit(fail || !days ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
