#!/usr/bin/env node
/**
 * Chạy thử chatbot Pancake Pages (TikTok page) ở máy local, chỉ trả lời username trong allowlist.
 * Phải chạy qua tunnel tới DB SANDBOX (từ chối production):
 *   node scripts/vps_db_tunnel.js sandbox -- node scripts/run_pancake_chat_poller.js
 * Env (.env local): PANCAKE_PAGES_TIKTOK_PAGE_ID, PANCAKE_PAGES_TOKEN_TIKTOK,
 *   PANCAKE_CHAT_ALLOWED_USERNAMES (phân cách dấu phẩy), PANCAKE_CHAT_POLL_MS (mặc định 5000)
 *   PANCAKE_CHAT_HANDOVER_MS (tuỳ chọn, rút ngắn thời gian nhường Sales khi test)
 * Thời gian mỗi lượt được log ở dòng "Pancake chat timing".
 */
require('dotenv').config({ quiet: true }); // không ghi đè DATABASE_URL do tunnel truyền vào
require('ts-node').register({ transpileOnly: true, compilerOptions: { ignoreDeprecations: '6.0' } });
const assert = require('assert');
const { Client } = require('pg');
const { startPancakeChatPoller, pickPendingCustomerMessages, hasRecentHumanSalesTakeover } = require('../src/services/pancakeChatPoller');

// Self-check: chỉ lấy tin khách sau tin cuối của page và sau mốc bật bot
const P = 'page', t = s => `2026-12-03T08:0${s}:00.000000`;
assert.deepStrictEqual(
  pickPendingCustomerMessages([
    { id: '1', from: { id: 'u' }, inserted_at: t(1) },
    { id: '2', from: { id: P }, inserted_at: t(2) },
    { id: '3', from: { id: 'u' }, inserted_at: t(3) },
    { id: '4', from: { id: 'u' }, inserted_at: t(5) },
  ], P, Date.parse('2026-12-03T08:04:00Z')).map(m => m.id),
  ['4']
);

// Self-check: tin bot tự gửi ("Public API") không được tính là Sales đã tham gia
const takeover = admin_name => hasRecentHumanSalesTakeover(
  [{ id: '1', from: { id: P, admin_name }, inserted_at: t(1) }], P, Date.parse('2026-12-03T08:04:00Z'));
assert.strictEqual(takeover('Public API'), false);
assert.strictEqual(takeover('Nguyễn Văn A'), true);

const { stripMarkdown } = require('../src/services/agent/outputFallback');
assert.strictEqual(
  stripMarkdown('Gồm **lắp đặt 0 đồng, trả góp 0%** ạ.\n    - *Bảo hành:* 12 tháng.\n* Dòng A\n### Giá\nSố 2*3*4'),
  'Gồm lắp đặt 0 đồng, trả góp 0% ạ.\n    - Bảo hành: 12 tháng.\n- Dòng A\nGiá\nSố 2*3*4'
);

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const { rows } = await db.query('select current_database() as name');
  await db.end();
  console.log(`DB đang dùng: ${rows[0].name}`);
  if (!/sandbox/i.test(rows[0].name)) {
    console.error('Từ chối: chỉ chạy thử trên DB sandbox.');
    process.exit(1);
  }

  const allowed = (process.env.PANCAKE_CHAT_ALLOWED_USERNAMES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length || !process.env.PANCAKE_PAGES_TIKTOK_PAGE_ID || !process.env.PANCAKE_PAGES_TOKEN_TIKTOK) {
    console.error('Thiếu PANCAKE_CHAT_ALLOWED_USERNAMES / PANCAKE_PAGES_TIKTOK_PAGE_ID / PANCAKE_PAGES_TOKEN_TIKTOK');
    process.exit(1);
  }
  startPancakeChatPoller({
    pageId: process.env.PANCAKE_PAGES_TIKTOK_PAGE_ID,
    token: process.env.PANCAKE_PAGES_TOKEN_TIKTOK,
    allowedUsernames: new Set(allowed),
    intervalMs: Number(process.env.PANCAKE_CHAT_POLL_MS) || 5000,
    unreadableTagName: process.env.PANCAKE_CHAT_UNREADABLE_TAG || 'Bot không đọc được',
    humanHandoverMs: Number(process.env.PANCAKE_CHAT_HANDOVER_MS) || undefined, // trống = mặc định 12h
  });
})().catch(err => { console.error(err); process.exit(1); });
