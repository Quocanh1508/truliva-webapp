// Verify (chỉ đọc): chuyển cách tính lương sang cấu hình theo phiên bản không làm đổi bất kỳ số nào.
// Chạy trên VPS:
//   node scripts/verify_salary_config_parity.js --save <file>     (bằng dist cũ, trước khi build bản mới)
//   node scripts/verify_salary_config_parity.js --compare <file>  (sau khi build + chạy migrate --apply)
// So từng ca lương (mọi cột tiền), cờ trạm/tên trạm của từng KTV và hoa hồng từng đơn, 01/2025 → 12/2026.
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const prisma = require('../dist/config/database').default;
const { computeFullSalariesForMonth } = require('../dist/services/salaryService');
const { computeCommissionsForMonth } = require('../dist/services/commissionService');

const MONTHS = [];
for (let y = 2025; y <= 2026; y++) for (let m = 1; m <= 12; m++) MONTHS.push(`${String(m).padStart(2, '0')}/${y}`);
const MONEY = ['totalCost', 'baoHanhCost', 'suaChuaCost', 'giaoHangCost', 'lapDatCost', 'giaoLapCost', 'thayLocCost', 'distanceCost', 'otherCost'];

(async () => {
  console.log('DB:', (process.env.DATABASE_URL || '').split('/').pop().split('?')[0]);
  const [mode, file] = process.argv.slice(2);
  if (!['--save', '--compare'].includes(mode) || !file) { console.log('Dùng --save|--compare <file>'); process.exit(1); }

  const snap = {};
  for (const m of MONTHS) {
    const s = { ktv: {}, cases: {}, orders: {} };
    for (const k of await computeFullSalariesForMonth(m)) {
      s.ktv[k.userId] = [k.calculatedCost, k.isStationPaid, k.province, k.stationName];
      for (const c of k.cases) s.cases[c.reportId] = MONEY.map(f => c[f]);
    }
    const com = await computeCommissionsForMonth(m);
    for (const o of com.commissions) s.orders[o.orderId] = [o.calculatedCommission, o.finalCommission, o.lapDatCostDeducted, o.deviceCommissionGross, o.filterCommissionGross];
    snap[m] = s;
    const n = Object.keys(s.cases).length + Object.keys(s.orders).length;
    if (n) console.log(`${m}: ${Object.keys(s.cases).length} ca, ${Object.keys(s.orders).length} đơn hoa hồng`);
  }
  if (mode === '--save') { fs.writeFileSync(file, JSON.stringify(snap)); console.log('Đã lưu mốc:', file); process.exit(0); }

  const base = JSON.parse(fs.readFileSync(file, 'utf8'));
  let fail = 0;
  const bad = (msg) => { if (++fail <= 30) console.log('✗', msg); };
  for (const m of MONTHS) {
    for (const part of ['ktv', 'cases', 'orders']) {
      const a = base[m][part], b = snap[m][part];
      for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (JSON.stringify(a[id]) !== JSON.stringify(b[id])) bad(`${m} ${part} ${id}: trước ${JSON.stringify(a[id])} sau ${JSON.stringify(b[id])}`);
      }
    }
  }
  console.log(fail ? `FAIL: ${fail} khác biệt` : 'PASS: mọi tháng y hệt mốc');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
