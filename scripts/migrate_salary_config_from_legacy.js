// Tạo phiên bản cấu hình lương đầu tiên (áp dụng từ 01/2000) tái hiện đúng cách tính cũ:
//   - bảng ktv_service_rates (đơn giá riêng của KTV)
//   - file Excel trạm SalaryDoc/cơ cấu tính lương.xlsx (gán KTV vào trạm theo SĐT, giá trạm, phí km, "không khoảng cách")
//   - KTV chính thức nhận diện theo SĐT/tên như code cũ (checkIsOfficialTrulivaKtv)
// Chạy trên VPS sau khi đã db push + tsc:
//   node scripts/migrate_salary_config_from_legacy.js           (dry-run: in báo cáo, không ghi)
//   node scripts/migrate_salary_config_from_legacy.js --apply   (ghi phiên bản; từ chối nếu đã có phiên bản nào)
// Kiểm tra kết quả: scripts/verify_salary_config_parity.js
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const ExcelJS = require('exceljs');
const prisma = require('../dist/config/database').default;
const { sanitizeSalaryConfig, DEFAULT_SALARY_CONFIG, RATE_TYPES } = require('../dist/services/salaryConfig');

const EFFECTIVE_FROM = 2000 * 12 + 1;

// ── Chép nguyên logic cũ (salaryService.ts trước 01/12/2026) ──
function normalizePhone(phone) {
  if (phone === null || phone === undefined) return '';
  const str = String(phone).replace(/\D/g, '');
  if (str.startsWith('84')) return str.substring(2);
  if (str.startsWith('0')) return str.substring(1);
  return str;
}

function checkIsOfficialTrulivaKtv(ktv) {
  const phoneNorm = normalizePhone(ktv.phoneNumber || ktv.username);
  if (phoneNorm === '392110073' || phoneNorm === '706710688' ||
    (ktv.phoneNumber && (ktv.phoneNumber.includes('392110073') || ktv.phoneNumber.includes('0706710688')))) return true;
  const nameNorm = (ktv.fullName || '').toLowerCase();
  return nameNorm.includes('nguyễn minh') && (nameNorm.includes('thuận') || nameNorm.includes('thọ'));
}

async function loadStationRows() {
  let filePath = path.join(process.cwd(), 'SalaryDoc', 'cơ cấu tính lương.xlsx');
  if (!fs.existsSync(filePath)) filePath = path.join(process.cwd(), 'SalaryDoc', 'Cơ cấu tính chi phí Trạm KT_KTV Truliva.xlsx');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath); // thiếu file thì dừng hẳn, không tạo cấu hình sai
  const sheet = workbook.worksheets[0];
  const getStr = (val) => (val === null || val === undefined ? '' : typeof val === 'object' && val.result !== undefined ? String(val.result) : String(val));
  const getNum = (val) => {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'object' && val.result !== undefined) val = val.result;
    const n = Number(String(val).replace(/,/g, ''));
    return isNaN(n) ? 0 : n;
  };
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber < 4) return;
    const province = getStr(row.getCell(1).value).trim();
    const status = getStr(row.getCell(2).value).trim();
    const contactName = getStr(row.getCell(4).value).trim();
    const contactPhoneRaw = row.getCell(5).value;
    if (status === 'Ngừng HĐ' || !contactPhoneRaw) return;
    const phones = getStr(contactPhoneRaw).split(/[\n,;/\\&]+/).map(p => normalizePhone(p.trim())).filter(p => p.length > 0);
    const notes = (getStr(row.getCell(30).value) || getStr(row.getCell(29).value) || '').trim();
    let kmRate = getNum(row.getCell(29).value) || getNum(row.getCell(28).value) || 3000;
    let freeKm = 20;
    let noDistanceFee = false;
    if (phones.includes('913092258')) { freeKm = 40; kmRate = 4000; }
    else if (phones.includes('949601622')) { freeKm = 20; kmRate = 4000; }
    else if (notes.toLowerCase().includes('không khoảng cách')) noDistanceFee = true;
    const baoHanh = getNum(row.getCell(18).value);
    rows.push({
      id: `excel_row_${rowNumber}`,
      name: province || `Trạm dòng ${rowNumber}`,
      contactName,
      phones,
      rates: {
        giaoHang: getNum(row.getCell(17).value),
        baoHanh,
        suaChua: baoHanh, // code cũ: ca sửa chữa của trạm lấy giá bảo hành
        thayLoc: getNum(row.getCell(19).value),
        lapDat: getNum(row.getCell(20).value),
        giaoHangLapDat: getNum(row.getCell(21).value),
      },
      kmRate,
      freeKm,
      noDistanceFee,
      note: notes,
    });
  });
  return { filePath, rows };
}

(async () => {
  const apply = process.argv.includes('--apply');
  console.log('DB:', (process.env.DATABASE_URL || '').split('/').pop().split('?')[0], apply ? '(APPLY)' : '(dry-run)');

  const existing = await prisma.salaryConfigVersion.count();
  if (existing > 0) {
    console.log(`Đã có ${existing} phiên bản cấu hình lương → không tạo lại.`);
    process.exit(apply ? 1 : 0);
  }

  const { filePath, rows } = await loadStationRows();
  console.log('Excel:', filePath, '→', rows.length, 'dòng trạm');
  const stationByPhone = new Map();
  for (const r of rows) for (const p of r.phones) stationByPhone.set(p, r); // dòng sau ghi đè dòng trước như code cũ

  const customByUser = new Map();
  for (const r of await prisma.ktvServiceRate.findMany()) {
    if (!customByUser.has(r.userId)) customByUser.set(r.userId, {});
    customByUser.get(r.userId)[r.workType] = r.rate;
  }

  const users = await prisma.user.findMany({ select: { id: true, username: true, fullName: true, phoneNumber: true, role: true, isActive: true } });
  const ktvs = {};
  const hcmRisk = [];
  for (const u of users) {
    const station = stationByPhone.get(normalizePhone(u.phoneNumber));
    const isOfficial = u.role === 'KTV' ? checkIsOfficialTrulivaKtv(u) : false; // code cũ: commission không xét chính thức
    const custom = customByUser.get(u.id);
    if (!station && !isOfficial && !custom) continue;

    const rates = {};
    for (const t of RATE_TYPES) if (custom && custom[t] !== undefined && custom[t] !== null) rates[t] = custom[t];
    if (!isOfficial && rates.suaChua === undefined && rates.baoHanh !== undefined) rates.suaChua = rates.baoHanh; // code cũ: sửa chữa lấy giá bảo hành riêng
    if (!isOfficial && station && ['TP.HCM', 'Hồ Chí Minh', 'TP Hồ Chí Minh'].includes(station.name) && rates.giaoHangLapDat === undefined) hcmRisk.push(u.fullName);

    ktvs[u.id] = {
      isOfficial,
      stationId: station ? station.id : null,
      rates,
      kmRate: custom?.kmRate ?? null,
      freeKm: custom?.freeKmThreshold ?? null,
      freeKmTLSC: isOfficial ? null : (custom?.freeKmThresholdTLSC ?? null), // KTV chính thức: mọi loại ca dùng chung ngưỡng
      noDistanceFee: false,
      overtime: isOfficial,
    };
  }

  const config = sanitizeSalaryConfig({ ...DEFAULT_SALARY_CONFIG, stations: rows, ktvs });
  const profiles = Object.values(config.ktvs);
  console.log(`Hồ sơ KTV: ${profiles.length} (chính thức ${profiles.filter(p => p.isOfficial).length}, có trạm ${profiles.filter(p => p.stationId).length}, có giá riêng ${profiles.filter(p => Object.keys(p.rates).length).length})`);
  console.log('KTV chính thức:', users.filter(u => config.ktvs[u.id]?.isOfficial).map(u => u.fullName).join(', '));
  console.log('Trạm không tính km:', config.stations.filter(s => s.noDistanceFee).map(s => s.name).join(', ') || '(không)');
  if (hcmRisk.length) console.log('⚠️ KTV trạm TP.HCM không có giá giao lắp riêng (quy tắc 250k cũ không còn):', hcmRisk.join(', '));

  if (!apply) { console.log('Dry-run xong. Chạy lại với --apply để ghi.'); process.exit(0); }
  const v = await prisma.salaryConfigVersion.create({
    data: { effectiveMonth: EFFECTIVE_FROM, config, note: 'Phiên bản đầu: chuyển từ ktv_service_rates + Excel trạm + quy tắc trong code', createdByName: 'migrate_salary_config_from_legacy' },
  });
  console.log('Đã tạo phiên bản', v.id);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
