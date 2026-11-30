/**
 * Verify GET /api/inventory/stock?live=1 (chỉ đọc, chạy được trên production).
 * - live=1 với ADMIN: stockSource='live' và tồn kho từng kho khớp số POS đang có.
 * - Không có live=1: stockSource='db' (bản sao đồng bộ 30 phút/lần).
 * - KTV gửi live=1: không được tồn kho chi tiết, không gọi POS (stockSource='db').
 * Chạy trên VPS: node scripts/verify_inventory_live_stock.js  (PORT lấy từ .env, mặc định 3000)
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
require('ts-node/register/transpile-only');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database').default;

const BASE = `http://127.0.0.1:${process.env.PORT || 3000}/api`;
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? '✅' : '❌'} ${msg}`); if (!ok) failed++; };

(async () => {
  console.log('DB:', (process.env.DATABASE_URL || '').split('/').pop().split('?')[0], '| API:', BASE);
  // `tv` phải khớp users.token_version (authSession.ts), nếu không token bị từ chối 401
  const sign = u => jwt.sign({ id: u.id, role: u.role, group: u.group, tv: u.tokenVersion }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const get = async (u, q) => {
    const r = await fetch(`${BASE}/inventory/stock${q}`, { headers: { Authorization: `Bearer ${sign(u)}` } });
    return { status: r.status, body: await r.json() };
  };

  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true }, select: { id: true, role: true, group: true, tokenVersion: true } });

  const t0 = Date.now();
  const live = await get(admin, '?live=1');
  check(live.status === 200 && live.body.stockSource === 'live', `ADMIN ?live=1 → stockSource=${live.body.stockSource} (${Date.now() - t0}ms)`);

  // Đối chiếu trực tiếp với POS
  const pos = new Map();
  for (let page = 1; page <= 20; page++) {
    const r = await axios.get(`https://pos.pages.fm/api/v1/shops/1635300067/products/variations`, { params: { api_key: process.env.PANCAKE_API_KEY, page_size: 100, page }, timeout: 15000 });
    for (const v of r.data.data || []) pos.set(String(v.id), v.variations_warehouses || []);
    if ((r.data.data || []).length === 0 || page >= (r.data.total_pages || 1)) break;
  }
  let compared = 0, mismatched = 0;
  for (const p of live.body.products || []) {
    for (const vw of pos.get(String(p.pancakeProductId)) || []) {
      compared++;
      if ((p.stocks?.[vw.warehouse_id] ?? 0) !== (Number(vw.remain_quantity) || 0)) mismatched++;
    }
  }
  // Tồn kho có thể đổi trong vài giây giữa 2 lần đọc -> cho phép lệch rất ít
  check(compared > 0 && mismatched <= 2, `Tồn kho live khớp POS: ${compared - mismatched}/${compared} cặp (sản phẩm, kho)`);

  const db = await get(admin, '');
  check(db.status === 200 && db.body.stockSource === 'db', `ADMIN không có live → stockSource=${db.body.stockSource}`);

  const ktv = await prisma.user.findFirst({ where: { role: 'KTV', isActive: true }, select: { id: true, role: true, group: true, tokenVersion: true } });
  if (ktv) {
    const k = await get(ktv, '?live=1');
    const leaked = (k.body.products || []).some(p => p.stocks || p.costPrice !== undefined);
    check(k.status === 200 && k.body.stockSource === 'db' && !leaked, `KTV ?live=1 → stockSource=${k.body.stockSource}, có lộ tồn kho/giá vốn: ${leaked}`);
  }

  await prisma.$disconnect();
  console.log(failed ? `\n${failed} kiểm tra THẤT BẠI` : '\nTất cả kiểm tra đạt');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
