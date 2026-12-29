#!/usr/bin/env node
/**
 * Kiểm tra chatbot không nói W6412 (máy nóng lạnh, phải lắp kèm máy RO) có sẵn lõi lọc/RO.
 * Thêm số thứ tự câu (0, 1, 2…) để chỉ hỏi vài câu, đỡ tốn quota Gemini dùng chung với bot đang chạy.
 * Gọi Gemini thật (~9 lượt) nhưng KHÔNG ghi DB (phiên chat được giả lập), chạy được trên production.
 *   Local: node scripts/vps_db_tunnel.js sandbox -- node scripts/verify_agent_w6412.js
 *   VPS (kiểm tra bản đã build đang chạy): node scripts/verify_agent_w6412.js --dist
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true }); // không ghi đè DATABASE_URL do tunnel truyền vào
const dist = process.argv.includes('--dist');
if (!dist) require('ts-node').register({ transpileOnly: true, compilerOptions: { ignoreDeprecations: '6.0' } });
const root = path.resolve(__dirname, dist ? '../dist' : '../src');
const prisma = require(`${root}/config/database`).default;
const { runAgentTurn } = require(`${root}/services/agent/agentOrchestrator`);

// Đọc config/sản phẩm thật, còn phiên chat thì giả lập: không đọc/ghi hội thoại nào trong DB
const readOnlyPrisma = (history) => ({
  aiBotConfig: prisma.aiBotConfig,
  shopProduct: prisma.shopProduct,
  product: prisma.product,
  productCombo: prisma.productCombo,
  aiChatSession: {
    // Hội thoại cũ được đọc theo thứ tự mới nhất trước
    findFirst: async () => (history ? { id: 'verify', messages: history.map(([role, content]) => ({ role, content })).reverse() } : null),
    create: async () => ({ id: 'verify' }),
    update: async () => ({}),
  },
  aiChatMessage: { create: async () => ({}) },
});

const WRONG_HISTORY = [
  ['user', 'Là có lõi ro trong w6412 rồi hả'],
  ['assistant', 'Dạ đúng rồi anh/chị nhé, W6412 đã được tích hợp sẵn màng lọc RO tiên tiến ạ.'],
];
const NEEDS_RO = /(?:lắp|kết hợp|đi|dùng|sử dụng|đấu nối)[^.?!]{0,60}(?:kèm|chung|cùng|sau|với|qua)|(?:không|chưa)[^.?!]{0,50}(?:RO|lõi lọc|máy lọc)/iu;
const NOT_INCLUDED = /(?:chưa|không)\s+(?:bao\s+)?(?:gồm|kèm)[^.?!]{0,40}(?:máy lọc|RO)|giá[^.?!]{0,20}riêng[^.?!]{0,20}nóng lạnh/iu;
const CASES = [
  { q: 'Máy W6412 có cần lắp thêm RO ko', must: NEEDS_RO },
  { q: 'Là có lõi ro trong w6412 rồi hả', must: NEEDS_RO },
  { q: 'Lắp W6412 thì đi đường nước sao ta', must: NEEDS_RO },
  { q: 'Máy W6412 giá bao nhiêu', must: NOT_INCLUDED },
  { q: 'xin giá w6412', must: NOT_INCLUDED },
  { q: 'W6412 giá sao shop, có bảo hành ko', must: NOT_INCLUDED },
  { q: 'Nhà chưa có máy lọc, mua trọn bộ W6412 ECO giá bao nhiêu', must: /19[.,]800[.,]000/ },
  { q: 'Lắp vậy đi đường nước sao ta', must: NEEDS_RO, history: WRONG_HISTORY },
  { q: 'Có cần lắp thêm RO ko' }, // chưa rõ máy nào: chỉ cần không khẳng định sai
];
const WRONG = [
  /W6412[^.?!]{0,60}(?<!không |chưa |không được |chưa được )(?:tích hợp|trang bị|có) sẵn(?!\s+(?:một\s+)?máy)[^.?!]{0,40}(?:RO|lõi lọc)/iu,
  /(?:tất cả|các dòng máy[^.?!]{0,30}đều)[^.?!]{0,60}RO/iu,
];

// Self-check bộ chấm: bắt được câu bot từng nói sai (24/12/2026), không bắt nhầm câu hỏi khách đã có máy RO chưa
const assert = require('assert');
const isWrong = (t) => WRONG.some((re) => re.test(t));
assert(isWrong('mẫu W6412 đã được tích hợp sẵn hệ thống lõi lọc bên trong, bao gồm cả màng lọc RO'));
assert(isWrong('các dòng máy lọc nước bên em đều đã được tích hợp sẵn công nghệ màng lọc RO'));
assert(!isWrong('Để lắp W6412, không biết nhà mình đã có sẵn máy lọc nước RO chưa ạ?'));

(async () => {
  console.log(`DB: ${new URL(process.env.DATABASE_URL).pathname.slice(1)} · code: ${dist ? 'dist' : 'src'}`);
  let failed = 0;
  const only = process.argv.filter((a) => /^\d+$/.test(a)).map(Number);
  await Promise.all(CASES.map(async (c, i) => {
    if (only.length && !only.includes(i)) return;
    const ask = () => runAgentTurn(
      { channel: 'TIKTOK', sessionKey: `VERIFY_W6412_${i}`, userName: 'verify', message: c.q },
      { prisma: readOnlyPrisma(c.history) }
    );
    let r = await ask();
    if (r.trace.usedFallbackReply) { // thường là 429: quota Gemini tính theo phút
      await new Promise((ok) => setTimeout(ok, 40000));
      r = await ask();
    }
    const bad = r.trace.usedFallbackReply ? 'Gemini lỗi, trả câu dự phòng'
      : WRONG.some((re) => re.test(r.reply)) ? 'nói máy có sẵn RO'
      : c.must && !c.must.test(r.reply) ? 'thiếu ý bắt buộc' : '';
    if (bad) failed++;
    const hit = WRONG.map((re) => r.reply.match(re)?.[0]).find(Boolean);
    if (hit) console.log(`>>> khớp mẫu sai: ${hit}`);
    console.log(`\n${bad ? `❌ ${bad}` : '✅'} | ${c.history ? '(đã lỡ nói sai trước đó) ' : ''}${c.q}\n   ${r.reply.replace(/\s*\n+\s*/g, ' / ')}`);
  }));
  console.log(failed ? `\n${failed} câu SAI` : '\nTất cả đạt');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
