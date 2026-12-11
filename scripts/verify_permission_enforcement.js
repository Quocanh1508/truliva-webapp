#!/usr/bin/env node
/**
 * Kiểm tra backend chặn đúng theo ma trận phân quyền (không chỉ ẩn nút ở webapp).
 * Với mỗi (role, group) có user đang hoạt động: tính quyền mong đợi bằng checkDynamicPermission (đọc DB),
 * gọi HTTP thật tới http://127.0.0.1:<PORT>/api/... và so khớp.
 *   - Route đọc: có quyền → 200 + đúng key JSON webapp dùng; không quyền → 403.
 *   - Route ghi: CHỈ gọi bằng user không có quyền (middleware chặn trước khi ghi) → 403.
 *     Bài nào lỡ lọt chốt sẽ gây tác dụng phụ thật (đồng bộ Pancake, huỷ đơn…) thì chỉ chạy trên sandbox.
 *
 *   node scripts/verify_permission_enforcement.js     (chỉ đọc, chạy được trên production)
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
require('ts-node/register/transpile-only');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database').default;
const { checkDynamicPermission } = require('../src/middleware/authSession');
const { isSandboxEnvironment } = require('../src/utils/sandboxGuard');

const PORT = process.env.PORT || 3000;
const BASE = `http://127.0.0.1:${PORT}/api`;
const SANDBOX = isSandboxEnvironment();
const FAKE_ID = '00000000-0000-0000-0000-000000000000';
const MONTH = '11/2026';

// keys: một trong các key là đủ (OR), giống requirePermission(...keys)
const READS = [
  { keys: ['DASHBOARD_VIEW'], path: '/dashboard/overview' },
  { keys: ['DASHBOARD_VIEW'], path: '/reports/stats' },
  { keys: ['FEEDBACK_VIEW', 'DEV_FEEDBACK_MANAGE'], path: '/feedbacks', json: ['feedbacks'] },
  { keys: ['SALARY_VIEW'], path: `/salaries/calculate?month=${MONTH}`, json: ['salaries'] },
  { keys: ['SALARY_UPDATE_COST'], path: `/salaries/config?month=${MONTH}`, json: ['month', 'version', 'config', 'users'] },
  { keys: ['SALARY_UPDATE_COST'], path: '/salaries/config/versions', json: ['versions'] },
  { keys: ['AI_ASSISTANT_VIEW'], path: '/ai-assistant/config', json: ['config'] },
  { keys: ['AI_ASSISTANT_VIEW'], path: '/ai-assistant/documents', json: ['documents'] },
  { keys: ['AI_CHAT_SESSION_MANAGE'], path: '/ai-assistant/sessions', json: ['sessions'] },
  { keys: ['USER_EXPORT_EXCEL'], path: '/users/export', excel: true },
  { keys: ['SERIAL_IMPORT_EXCEL'], path: '/serials/import-template', excel: true },
];

const WRITES = [
  { keys: ['ORDER_CREATE'], method: 'POST', path: '/orders' },
  { keys: ['ORDER_SYNC_PANCAKE'], method: 'POST', path: '/orders/sync', sandboxOnly: true },
  { keys: ['ORDER_ASSIGN_KTV'], method: 'PATCH', path: '/orders/bulk/assign' },
  { keys: ['ORDER_CANCEL'], method: 'PATCH', path: '/orders/bulk/cancel' },
  { keys: ['ORDER_SYNC_SINGLE'], method: 'POST', path: `/orders/${FAKE_ID}/sync` },
  { keys: ['REPORT_APPROVE_REJECT'], method: 'POST', path: `/reports/${FAKE_ID}/approve` },
  { keys: ['REPORT_APPROVE_REJECT'], method: 'POST', path: `/reports/${FAKE_ID}/reject` },
  { keys: ['REPORT_EDIT_DELETE'], method: 'DELETE', path: `/reports/${FAKE_ID}` },
  { keys: ['HOTLINE_TICKET_VERIFY'], method: 'POST', path: `/hotlines/${FAKE_ID}/verify` },
  { keys: ['SERIAL_EDIT'], method: 'PATCH', path: `/serials/${FAKE_ID}` },
  { keys: ['STATION_MANAGE'], method: 'POST', path: '/stations/main' },
  { keys: ['SAMPLE_IMAGE_MANAGE'], method: 'POST', path: '/sample-images' },
  { keys: ['PROMO_MANAGE'], method: 'POST', path: '/promos' },
  { keys: ['BROADCAST_MANAGE'], method: 'POST', path: '/notifications/broadcast' },
  { keys: ['INVENTORY_SYNC_POS'], method: 'POST', path: '/inventory/sync', sandboxOnly: true },
  { keys: ['SALARY_LOCK_MONTH'], method: 'POST', path: '/salaries/lock' },
  { keys: ['SALARY_UPDATE_COST'], method: 'POST', path: '/salaries/config' },
  { keys: ['SALARY_ADD_CUSTOM_CASE'], method: 'POST', path: '/salaries/add-custom-case' },
  { keys: ['AI_ASSISTANT_CONFIG'], method: 'PUT', path: '/ai-assistant/config' },
  { keys: ['AI_DOCUMENT_MANAGE'], method: 'DELETE', path: `/ai-assistant/documents/${FAKE_ID}` },
];

let failures = 0;
function check(cond, label) {
  if (!cond) { failures++; console.log(`❌ ${label}`); }
  return cond;
}

async function main() {
  console.log(`DB: ${new URL(process.env.DATABASE_URL).pathname.slice(1)} · API: ${BASE} · sandbox=${SANDBOX}`);
  const users = await prisma.user.findMany({
    where: { isActive: true, NOT: { group: 'CUSTOMER' } },
    select: { id: true, username: true, role: true, group: true, tokenVersion: true },
    orderBy: { createdAt: 'asc' },
  });
  const seen = new Set();
  const picks = users.filter(u => { const k = `${u.role}|${u.group ?? ''}`; if (seen.has(k)) return false; seen.add(k); return true; });

  const allowedFor = async (u, keys) => {
    for (const k of keys) if (await checkDynamicPermission(u.role, k, u.group, u.id)) return true;
    return false;
  };

  let passed = 0;
  for (const u of picks) {
    const tok = jwt.sign({ id: u.id, role: u.role, group: u.group, tv: u.tokenVersion ?? 0 }, process.env.JWT_SECRET, { expiresIn: '5m' });
    const call = async (method, p) => {
      const r = await fetch(BASE + p, { method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
      const ct = r.headers.get('content-type') || '';
      const body = ct.includes('json') ? await r.json().catch(() => null) : (await r.arrayBuffer(), null);
      return { status: r.status, ct, body };
    };
    const who = `${u.role}${u.group ? '/' + u.group : ''}`;

    for (const t of READS) {
      const allowed = await allowedFor(u, t.keys);
      const r = await call('GET', t.path);
      let ok;
      if (!allowed) ok = check(r.status === 403, `${who} GET ${t.path}: mong 403, nhận ${r.status}`);
      else {
        ok = check(r.status === 200, `${who} GET ${t.path}: mong 200, nhận ${r.status} ${JSON.stringify(r.body)?.slice(0, 120)}`);
        if (ok && t.json) for (const k of t.json) ok = check(r.body && k in r.body, `${who} GET ${t.path}: thiếu key "${k}"`) && ok;
        if (ok && t.excel) ok = check(r.ct.includes('spreadsheet'), `${who} GET ${t.path}: content-type ${r.ct}`);
      }
      if (ok) passed++;
    }
    for (const t of WRITES) {
      if (await allowedFor(u, t.keys)) continue; // có quyền: không gọi để khỏi ghi dữ liệu
      if (t.sandboxOnly && !SANDBOX) continue;
      const r = await call(t.method, t.path);
      if (check(r.status === 403, `${who} ${t.method} ${t.path}: mong 403, nhận ${r.status} ${JSON.stringify(r.body)?.slice(0, 120)}`)) passed++;
    }
    console.log(`· ${who} (${u.username})`);
  }

  // Chốt giữa handler: đổi trạng thái đơn sang "hủy đơn" khi không có ORDER_CANCEL (chỉ sandbox: lọt chốt sẽ huỷ đơn thật)
  if (SANDBOX) {
    const order = await prisma.order.findFirst({ where: { adminStatus: { notIn: ['hủy đơn', 'hoàn thành'] } }, select: { id: true, adminStatus: true } });
    const candidates = [];
    for (const x of picks) if (!['KTV', 'STAFF'].includes(x.role) && !(await allowedFor(x, ['ORDER_CANCEL']))) candidates.push(x);
    if (order && candidates[0]) {
      const c = candidates[0];
      const tok = jwt.sign({ id: c.id, role: c.role, group: c.group, tv: c.tokenVersion ?? 0 }, process.env.JWT_SECRET, { expiresIn: '5m' });
      const r = await fetch(`${BASE}/orders/${order.id}`, { method: 'PATCH', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ adminStatus: 'hủy đơn' }) });
      const after = await prisma.order.findUnique({ where: { id: order.id }, select: { adminStatus: true } });
      if (check(r.status === 403 && after.adminStatus === order.adminStatus, `${c.role} PATCH /orders/:id hủy đơn: mong 403 + không đổi, nhận ${r.status}, trạng thái ${after.adminStatus}`)) passed++;
    } else console.log(`(bỏ qua bài huỷ đơn giữa handler: ${order ? 'mọi role ngoài KTV/STAFF đều có ORDER_CANCEL' : 'không có đơn đang mở'})`);
  }

  console.log(`\n${picks.length} nhóm user · ${passed} kiểm tra đạt · ${failures} lỗi`);
  await prisma.$disconnect();
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
