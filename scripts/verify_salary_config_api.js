// Verify API cấu hình lương bằng HTTP thật trên VPS.
//   node scripts/verify_salary_config_api.js            (chỉ đọc, chạy được trên production; POST sai dữ liệu bị 400 nên không ghi)
//   node scripts/verify_salary_config_api.js --write    (chỉ sandbox: lưu thử 1 phiên bản y hệt áp dụng từ 03/2027)
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const jwt = require('jsonwebtoken');
const prisma = require('../dist/config/database').default;
const { isSandboxEnvironment } = require('../dist/utils/sandboxGuard');

(async () => {
  console.log('DB:', (process.env.DATABASE_URL || '').split('/').pop().split('?')[0]);
  const base = `http://127.0.0.1:${process.env.PORT || 3000}/api/salaries`;
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true } });
  const token = jwt.sign({ id: admin.id, role: admin.role, tv: admin.tokenVersion }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const call = async (p, body) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, ct, body: ct.includes('json') ? await r.json() : null };
  };
  let fail = 0;
  const check = (ok, msg) => { if (!ok) fail++; console.log(`${ok ? '✓' : '✗'} ${msg}`); };

  const g = await call('/config?month=11/2026');
  const c = g.body?.config;
  check(g.status === 200 && c && Array.isArray(g.body.users) && 'version' in g.body, `GET /config 11/2026 → ${g.status}, ${g.body?.users?.length} user, phiên bản ${g.body?.version?.effectiveMonth}`);
  check(c && ['defaults', 'distance', 'overtime', 'commission', 'stations', 'ktvs'].every(k => k in c), `config đủ key (${Object.keys(c?.ktvs || {}).length} hồ sơ KTV, ${c?.stations?.length} trạm)`);
  const v = await call('/config/versions');
  check(v.status === 200 && Array.isArray(v.body?.versions) && v.body.versions.length > 0, `GET /config/versions → ${v.status}, ${v.body?.versions?.length} phiên bản`);
  const bad1 = await call('/config', { effectiveMonth: '03/2027', config: { ...c, defaults: { ...c.defaults, kmRate: -5 } } });
  check(bad1.status === 400, `POST số âm → ${bad1.status} (${bad1.body?.error})`);
  const bad2 = await call('/config', { effectiveMonth: '13/2027', config: c });
  check(bad2.status === 400, `POST tháng sai → ${bad2.status}`);
  const ex = await call('/export?month=11/2026&tab=rates');
  check(ex.status === 200 && ex.ct.includes('spreadsheetml'), `GET /export tab=rates → ${ex.status} ${ex.ct.split(';')[0]}`);
  const old = await call('/rates');
  check(old.status === 404, `API cũ /rates đã gỡ → ${old.status}`);

  if (process.argv.includes('--write')) {
    if (!isSandboxEnvironment()) { console.log('--write chỉ chạy trên sandbox'); process.exit(1); }
    const w = await call('/config', { effectiveMonth: '03/2027', note: 'verify_salary_config_api (sandbox)', config: c });
    check(w.status === 200 && w.body?.version?.effectiveMonth === '03/2027', `POST phiên bản 03/2027 → ${w.status}`);
    const g27 = await call('/config?month=04/2027');
    check(g27.body?.version?.id === w.body?.version?.id, 'Tháng 04/2027 dùng phiên bản vừa lưu');
    const g11 = await call('/config?month=11/2026');
    check(g11.body?.version?.id === g.body?.version?.id, 'Tháng 11/2026 vẫn dùng phiên bản cũ');
    check(JSON.stringify(g27.body?.config) === JSON.stringify(c), 'Cấu hình lưu vào đọc ra không đổi');
  }
  console.log(fail ? `FAIL: ${fail}` : 'PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
