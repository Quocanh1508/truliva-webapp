#!/usr/bin/env node
/**
 * Tra cứu khách hàng ở Hotline không được lẫn đơn của khách lạ khi đơn sàn bị che SĐT (0****50). CHỈ ĐỌC, chạy được trên production.
 *   node scripts/verify_masked_phone_search.js
 * - Tra mã đơn sàn của 8 đơn có SĐT che trùng nhiều nhất: chỉ được ra đúng đơn đó và các ca có ghi mã đơn này.
 * - Tra thẳng bằng SĐT che: không ra gì.
 * - Tra bằng SĐT thật và mã đơn của khách không bị che: vẫn ra đơn và hồ sơ khách như cũ.
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
require('ts-node/register/transpile-only');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database').default;

const BASE = `http://127.0.0.1:${process.env.PORT || 3000}/api/hotlines/search-customer`;
let failures = 0;
function check(cond, label) {
  console.log(`${cond ? '✅' : '❌'} ${label}`);
  if (!cond) failures++;
}

async function main() {
  console.log(`DB: ${new URL(process.env.DATABASE_URL).pathname.slice(1)} · API: ${BASE}`);
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true }, select: { id: true, role: true, group: true, tokenVersion: true } });
  if (!admin) throw new Error('Không tìm thấy tài khoản ADMIN đang hoạt động');
  const tok = jwt.sign({ id: admin.id, role: admin.role, group: admin.group, tv: admin.tokenVersion }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const search = async (q) => {
    const r = await fetch(`${BASE}?q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${tok}` } });
    if (r.status !== 200) throw new Error(`q=${q} → HTTP ${r.status}`);
    return r.json();
  };

  const masked = await prisma.$queryRaw`
    SELECT DISTINCT ON (bill_phone_number) id, bill_phone_number AS phone, raw_data->>'id' AS code, n::int
    FROM (SELECT *, COUNT(*) OVER (PARTITION BY bill_phone_number) AS n FROM orders WHERE bill_phone_number LIKE '%*%') t
    WHERE length(raw_data->>'id') >= 12
    ORDER BY bill_phone_number, created_at DESC`;
  const samples = masked.sort((a, b) => b.n - a.n).slice(0, 8);
  check(samples.length > 0 && samples[0].n > 1, `có đơn bị che SĐT trùng nhau để thử (${samples.length} mẫu)`);

  for (const s of samples) {
    const r = await search(s.code);
    const strangers = r.serviceOrders.filter(o => o.id !== s.id && !(o.note || '').includes(s.code) && !(o.ecomOrderCode || '').includes(s.code));
    // Đơn cùng SĐT thật với ca có ghi mã đơn này là của chính khách đó, không phải khách lạ
    const realPhones = new Set(r.serviceOrders.filter(o => (o.note || '').includes(s.code)).map(o => o.billPhoneNumber).filter(p => p && !p.includes('*')));
    const wrong = strangers.filter(o => !realPhones.has(o.billPhoneNumber));
    check(r.serviceOrders.some(o => o.id === s.id) && wrong.length === 0,
      `mã ${s.code} (${s.phone} trùng ${s.n} đơn) → ra đúng đơn, ${wrong.length} đơn khách lạ`);
    check(!r.customers.some(c => (c.phoneNumber || '').includes('*')), '  không hiện hồ sơ khách gộp theo SĐT che');
  }

  if (samples[0]) {
    const r = await search(samples[0].phone);
    check(!r.customers.length && !r.serviceOrders.length && !r.serials.length && !r.hotlineTickets.length, `tra thẳng "${samples[0].phone}" → không có kết quả`);
  }

  const [real] = await prisma.$queryRaw`
    SELECT o.id, o.customer_id AS "customerId", o.bill_phone_number AS phone, o.pancake_order_id AS pid
    FROM orders o JOIN customers c ON c.id = o.customer_id AND c.phone_number = o.bill_phone_number
    WHERE o.bill_phone_number ~ '^0[0-9]{9}$' AND o.pancake_order_id > 0
    ORDER BY o.created_at DESC LIMIT 1`;
  for (const [label, q] of [['SĐT thật', real.phone], ['mã đơn của khách không bị che', `#${real.pid}`]]) {
    const r = await search(q);
    check(r.serviceOrders.some(o => o.id === real.id) && r.customers.some(c => c.phoneNumber === real.phone), `tra bằng ${label} → vẫn ra đơn và hồ sơ khách`);
  }
}

main()
  .catch(e => { console.error('❌', e.message); failures++; })
  .finally(async () => {
    await prisma.$disconnect();
    console.log(failures ? `\n❌ ${failures} lỗi` : '\n✅ Tất cả OK');
    process.exit(failures ? 1 : 0);
  });
