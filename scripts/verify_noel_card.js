// Chỉ đọc. Trên VPS: node scripts/verify_noel_card.js — mỗi role lấy 1 người, gọi GET /api/notifications và kiểm tra thiệp Noel.
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const jwt = require('jsonwebtoken');
const prisma = require('../dist/config/database').default;
const TYPE = 'NOEL_CARD_2026';

(async () => {
  console.log('DB:', process.env.DATABASE_URL.split('/').pop().split('?')[0]);
  let fail = 0;
  const where = { rawData: { path: ['type'], equals: TYPE } };
  const rows = await prisma.notification.findMany({ where, select: { userId: true, user: { select: { role: true, group: true, tokenVersion: true } } } });
  const dup = rows.length - new Set(rows.map((r) => r.userId)).size;
  const customers = rows.filter((r) => r.user.group === 'CUSTOMER').length;
  if (!rows.length || dup || customers) fail++;
  console.log(`Tổng thiệp: ${rows.length} | trùng: ${dup} | nhóm khách hàng: ${customers}`);
  const seen = new Set();
  for (const r of rows) {
    if (seen.has(r.user.role)) continue;
    seen.add(r.user.role);
    const token = jwt.sign({ id: r.userId, role: r.user.role, group: r.user.group, tv: r.user.tokenVersion ?? 0 }, process.env.JWT_SECRET, { expiresIn: '2m' });
    const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/notifications`, { headers: { Authorization: `Bearer ${token}` } });
    const card = (await res.json()).notifications?.find((n) => n.rawData?.type === TYPE);
    const ok = res.status === 200 && card?.content.split('\n').length === 3 && 'isRead' in card && !!card.createdAt;
    if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} ${r.user.role}: ${res.status} ${card?.content.split('\n')[0]} ${card?.createdAt}`);
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
