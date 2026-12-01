// Verify (chỉ đọc): từ 11/2026 tiền tăng ca 100k nằm ở cột "Phí khác" thay vì cột dịch vụ; tổng mỗi ca không đổi; tháng cũ y hệt.
// Chạy trên VPS: node scripts/verify_salary_overtime_column.js --save <file>     (trước khi build bản mới)
//                node scripts/verify_salary_overtime_column.js --compare <file>  (sau khi build)
//                node scripts/verify_salary_overtime_column.js --http           (sau restart: gọi API thật)
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const prisma = require('../dist/config/database').default;
const { computeFullSalariesForMonth } = require('../dist/services/salaryService');

const MONTHS = ['9/2026', '10/2026', '11/2026', '12/2026'];
const STRICT = new Set(['11/2026', '12/2026']);
const SERVICE_COLS = ['baoHanhCost', 'suaChuaCost', 'giaoHangCost', 'lapDatCost', 'giaoLapCost', 'thayLocCost'];

(async () => {
  console.log('DB:', (process.env.DATABASE_URL || '').split('/').pop().split('?')[0]);
  const [mode, file] = process.argv.slice(2);

  if (mode === '--http') {
    const jwt = require('jsonwebtoken');
    const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true } });
    const token = jwt.sign({ id: admin.id, role: admin.role, group: admin.group, tv: admin.tokenVersion },process.env.JWT_SECRET, { expiresIn: '5m' });
    const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/salaries/calculate?month=11/2026`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json();
    const cases = (body.salaries || []).flatMap(s => s.cases || []);
    const okKeys = cases.every(c => typeof c.otherCost === 'number' && typeof c.totalCost === 'number');
    console.log(`HTTP ${res.status}: ${body.salaries?.length} KTV, ${cases.length} ca, key otherCost/totalCost ${okKeys ? 'đủ' : 'THIẾU'}`);
    process.exit(res.status === 200 && okKeys ? 0 : 1);
  }

  const snap = {};
  for (const m of MONTHS) {
    snap[m] = {};
    for (const k of await computeFullSalariesForMonth(m)) {
      for (const c of k.cases) {
        snap[m][c.reportId] = { t: c.totalCost, o: c.otherCost, s: SERVICE_COLS.reduce((a, f) => a + (c[f] || 0), 0), d: c.distanceCost };
      }
    }
    console.log(`${m}: ${Object.keys(snap[m]).length} ca`);
  }
  if (mode === '--save') { fs.writeFileSync(file, JSON.stringify(snap)); console.log('Đã lưu mốc:', file); process.exit(0); }
  if (mode !== '--compare') { console.log('Dùng --save|--compare <file> hoặc --http'); process.exit(1); }

  const base = JSON.parse(fs.readFileSync(file, 'utf8'));
  let fail = 0;
  const bad = (msg) => { fail++; console.log('✗', msg); };
  for (const m of MONTHS) {
    let moved = 0;
    const ids = new Set([...Object.keys(base[m]), ...Object.keys(snap[m])]);
    for (const id of ids) {
      const a = base[m][id], b = snap[m][id];
      if (!a || !b) { bad(`${m} ca ${id} ${a ? 'mất' : 'mới xuất hiện'}`); continue; }
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      // Chỉ cho phép ở tháng strict: 100k chuyển từ cột dịch vụ sang Phí khác, tổng và phí km giữ nguyên
      if (STRICT.has(m) && a.t === b.t && a.d === b.d && b.o - a.o === 100000 && a.s - b.s === 100000) { moved++; continue; }
      bad(`${m} ca ${id}: trước ${JSON.stringify(a)} sau ${JSON.stringify(b)}`);
    }
    console.log(`${m}: ${moved} ca tăng ca đã chuyển sang Phí khác`);
  }
  console.log(fail ? `FAIL: ${fail}` : 'PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
