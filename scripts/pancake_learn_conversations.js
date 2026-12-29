#!/usr/bin/env node
/**
 * Cho AI Agent học cách Sales thật tư vấn trên Pancake Pages (page TikTok):
 * tải hội thoại INBOX → ghép cặp "khách hỏi → Sales (người thật) trả lời" → phân loại theo mã máy
 * (trong tin nhắn + bài quảng cáo khách bấm vào) → che SĐT/email/tên/địa chỉ → nạp vào RAG, mỗi cặp 1 chunk.
 *
 *   node scripts/vps_db_tunnel.js sandbox -- node scripts/pancake_learn_conversations.js           # dry-run: chỉ đọc danh mục, ghi báo cáo
 *   node scripts/vps_db_tunnel.js sandbox -- node scripts/pancake_learn_conversations.js --apply
 *   node scripts/vps_db_tunnel.js sandbox -- node scripts/rag_reembed.js --apply   # sinh embedding (Gemini free tier)
 *
 * --apply: tạo tài liệu mới "pancake_qa_<MÃ>.txt" (embedding để trống), rồi tắt (is_active=false) bản cũ cùng tên.
 * Cache (có dữ liệu khách, không đưa lên git): backup_data/pancake_chat_cache/. Báo cáo: <cache>/report/.
 * Quảng cáo TikTok không kèm chữ: sản phẩm của từng ad_id được suy từ hội thoại; gán tay thêm ở <cache>/ad_models.json
 * theo danh sách <cache>/report/unmapped_ads.txt.
 * Env: PANCAKE_PAGES_TIKTOK_PAGE_ID, PANCAKE_PAGES_TOKEN_TIKTOK, PANCAKE_CHAT_ALLOWED_USERNAMES (chat test, bỏ qua).
 */
const path = require('path');
const fs = require('fs');
const assert = require('assert');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true }); // không ghi đè DATABASE_URL của tunnel
const axios = require('axios');

const APPLY = process.argv.includes('--apply');
const API = 'https://pages.fm/api/public_api';
const PAGE_ID = process.env.PANCAKE_PAGES_TIKTOK_PAGE_ID;
const TOKEN = process.env.PANCAKE_PAGES_TOKEN_TIKTOK;
const CACHE = path.resolve(__dirname, '../backup_data/pancake_chat_cache');
const SOURCE_PREFIX = 'pancake_qa_';
const MIN_ANSWER_CHARS = 20;
const MAX_CHUNK_CHARS = 1500;
const TEST_USERS = new Set((process.env.PANCAKE_CHAT_ALLOWED_USERNAMES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

// Giữ khớp với MODEL_CODE_REGEX trong src/services/agent/memoryManager.ts (không import vì file đó kéo theo DB/Gemini)
const MODEL_CODE_REGEX = /\b(?:UR|CR-ZX|CR|UX|W|YDZ|QY\/F)\s*-?\s*[0-9]{3,6}[A-Z0-9-]*\b/gi;
// Giữ khớp với isRealHumanSalesAdmin trong src/services/pancakeChatPoller.ts
// 'public api': tin do chính bot gửi qua API
const NON_HUMAN_ADMIN_NAMES = new Set(['botcake', 'pos', 'system', 'public api']);
function isRealHumanSales(m) {
  const name = (m.from?.admin_name || '').trim().toLowerCase();
  if (name) return !NON_HUMAN_ADMIN_NAMES.has(name);
  return Boolean(m.from?.admin_id);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = (s) => Date.parse(s.endsWith('Z') ? s : `${s}Z`); // Pancake trả giờ UTC không kèm "Z"
const textOf = (m) => (m.original_message || m.message || '').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim();

/** "UR-5840-088" → "UR5840" */
function modelKey(raw) {
  const m = raw.replace(/\s+/g, '').toUpperCase().match(/^(.*?\d{3,6})/);
  return m ? m[1].replace(/[-/]/g, '') : null;
}
/** Đưa mã về mã có trong danh mục; gõ thừa/thiếu số (UR610964, UR6109) thì nhận nếu chỉ khớp 1 mã. Mã lạ → null */
function toKnown(key, known) {
  if (!key) return null;
  if (known.includes(key)) return key;
  const near = known.filter((k) => k.startsWith(key) || key.startsWith(k));
  return near.length === 1 ? near[0] : null;
}
function modelsIn(text, known) {
  const keys = new Set((text.match(MODEL_CODE_REGEX) || []).map((r) => toKnown(modelKey(r), known)).filter(Boolean));
  // Khách hay gõ số trần ("5840"): chỉ nhận số ≥4 chữ số trùng phần số của 1 mã danh mục, và không phải giá tiền (5.840.000)
  for (const [, d] of text.matchAll(/(?<![\d.,])(\d{4,6})(?![\d.,]*\d)/g)) {
    const hit = known.filter((k) => k.replace(/^\D+/, '') === d);
    if (hit.length === 1) keys.add(hit[0]);
  }
  return [...keys];
}

// \b của JS không hiểu chữ có dấu (đ, ã…) nên dùng lookaround \p{L}
const ADDRESS_HINT = /(?<!\p{L})(số nhà|đường|phường|quận|huyện|tỉnh|xã|ngõ|ngách|hẻm|thôn|ấp|tổ dân phố|kđt|chung cư|p\.\s?\d|q\.\s?\d)(?!\p{L})/iu;
function redact(text, names) {
  let t = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/(?<!\d)(?:\+?84|0)[\s.-]*\d(?:[\s.-]*\d){7,9}(?!\d)/g, '[SĐT]')
    .replace(/(?<![\d.,])[35789](?:[\s.-]?\d){8}(?![\d.,]*\d)/g, '[SĐT]'); // khách hay bỏ số 0 đầu: 912345678
  for (const n of names) {
    const name = (n || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (name.length >= 4) t = t.replace(new RegExp(`(?<!\\p{L})${name}(?!\\p{L})`, 'giu'), '[khách]');
  }
  return t.split('\n').map((l) => (ADDRESS_HINT.test(l) && /\d/.test(l) ? '[địa chỉ]' : l)).join('\n');
}

// Câu Sales chỉ để xin SĐT/Zalo không dạy được gì về tư vấn, lại làm loãng kết quả RAG
const CONTACT_ONLY = /(để lại|cho em xin|nhắn (giúp|giùm|lại) em|xin (số|sđt|zalo)|kết bạn|kết nối|liên hệ|\[SĐT\]|zalo|sđt|số điện thoại)/i;
function isUseful(question, answer) {
  const q = question.replace(/\[(SĐT|khách|địa chỉ|email|khách gửi ảnh)\]/g, '').replace(/[\s.,!?ạ]/g, '');
  if (q.length < 3) return false;
  const sentences = answer.split(/\n|(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x.length > 3);
  return sentences.some((x) => !CONTACT_ONLY.test(x) && !/^(truliva )?xin chào|^dạ( vâng| ạ)?\.?$/i.test(x) && x.length >= 15);
}

/** Ghép cặp: khối tin khách liên tiếp → khối tin Sales người thật ngay sau. Tin page không phải Sales (bot, "Tiktok Ads", tin rỗng) bị bỏ qua. */
function buildPairs(msgs, pageId) {
  const pairs = [];
  let q = [], a = [], qAt = null;
  const flush = () => {
    const question = q.join('\n').trim(), answer = a.join('\n').trim();
    if (question.length >= 5 && answer.length >= MIN_ANSWER_CHARS) pairs.push({ question, answer, at: qAt });
    q = []; a = []; qAt = null;
  };
  for (const m of msgs) {
    const atts = m.attachments || [];
    if (atts.some((x) => x.type === 'system_message')) continue;
    const text = textOf(m);
    if (m.from?.id !== pageId) {
      if (a.length) flush();
      const photo = atts.some((x) => x.type === 'photo') ? '[khách gửi ảnh]' : '';
      const addr = atts.some((x) => x.type === 'address') ? '[địa chỉ]' : '';
      const piece = [text, photo, addr].filter(Boolean).join(' ');
      if (piece) { q.push(piece); qAt = qAt || m.inserted_at; }
    } else if (isRealHumanSales(m) && text && q.length) {
      a.push(text);
    }
  }
  flush();
  return pairs;
}

/** Quảng cáo TikTok không kèm chữ, chỉ có ad_id + link video */
function adsOf(msgs) {
  const ads = new Map();
  for (const m of msgs) for (const x of m.attachments || []) if (x.type === 'ad_click' && x.ad_id) ads.set(x.ad_id, x.embed_url || '');
  return ads;
}

/** ad_id → mã máy: gán tay trong ad_models.json, không có thì suy từ hội thoại có nhắc mã (≥2 lần, ≥60% số lần nhắc) */
function inferAdModels(loaded, manual) {
  const votes = {};
  for (const { ads, convModels } of loaded) {
    for (const ad of ads.keys()) for (const mdl of convModels) {
      votes[ad] = votes[ad] || {};
      votes[ad][mdl] = (votes[ad][mdl] || 0) + 1;
    }
  }
  const map = {};
  for (const [ad, v] of Object.entries(votes)) {
    const total = Object.values(v).reduce((s, n) => s + n, 0);
    const [top, n] = Object.entries(v).sort((x, y) => y[1] - x[1])[0];
    if (n >= 2 && n / total >= 0.6) map[ad] = top;
  }
  return { ...map, ...manual };
}

// Self-check
{
  const P = 'page';
  const msgs = [
    { from: { id: 'u' }, message: 'Máy 5840 giá bao nhiêu, sđt 0912 345 678', inserted_at: '2026-03-01T01:00:00' },
    { from: { id: P, admin_name: 'Lan' }, message: 'Dạ UR5840 hiện giá 5.840.000đ, lắp đặt miễn phí ạ', inserted_at: '2026-03-01T01:01:00' },
    { from: { id: 'u' }, message: 'Bảo hành bao lâu', inserted_at: '2026-03-01T01:02:00' },
    { from: { id: P }, message: 'Bot trả lời: bảo hành 12 tháng ạ ạ ạ', inserted_at: '2026-03-01T01:03:00' },
    { from: { id: 'u' }, message: 'Trả góp được không', inserted_at: '2026-03-01T01:04:00' },
    { from: { id: P }, message: '<div></div>', inserted_at: '2026-03-01T01:05:00' },
    { from: { id: P, admin_name: 'Lan' }, message: 'Dạ được trả góp 0% qua thẻ tín dụng ạ', inserted_at: '2026-03-01T01:06:00' },
  ];
  const pairs = buildPairs(msgs, P);
  assert.deepStrictEqual(pairs.map((p) => p.answer.slice(0, 6)), ['Dạ UR5', 'Dạ đượ'], 'chỉ học câu Sales người thật, tin rỗng không làm mất câu hỏi');
  assert.match(pairs[1].question, /Bảo hành bao lâu\nTrả góp/);
  assert.match(redact(pairs[0].question, []), /\[SĐT\]/);
  const known = ['UR5840', 'UR5676', 'UR61096'];
  assert.deepStrictEqual(modelsIn('máy 5840 giá 5.840.000đ, UR-5676A, UR610964, UR16096', known), ['UR5676', 'UR61096', 'UR5840']);
  assert.deepStrictEqual(modelsIn('giá 5840000', known), []);
  const loadedT = [{ ads: new Map([['a1', '']]), convModels: ['UR61096'] }, { ads: new Map([['a1', '']]), convModels: ['UR61096'] }, { ads: new Map([['a2', '']]), convModels: ['UR5840'] }];
  assert.deepStrictEqual(inferAdModels(loadedT, { a3: 'UR5676' }), { a1: 'UR61096', a3: 'UR5676' });
  assert.strictEqual(redact('Chị Nguyễn Thị Hoa ở 12 đường Lê Lợi\nok', ['Nguyễn Thị Hoa']), '[địa chỉ]\nok');
  assert.strictEqual(redact('nhà ở xã Tân 3 nhé', []), '[địa chỉ]');
  assert.strictEqual(redact('zalo 0901....478....632', []), 'zalo [SĐT]');
  assert.strictEqual(redact('sđt 964 402 918, giá 16.900.000, hotline 1900638463', []), 'sđt [SĐT], giá 16.900.000, hotline 1900638463');
  assert.strictEqual(isUseful('Bn tiền', 'Truliva xin chào anh/chị, mình để lại SĐT để em tư vấn hỗ trợ cho mình nha'), false);
  assert.strictEqual(isUseful('[SĐT]', 'Dạ máy UR61096 giá 16.900.000đ, lắp đặt tận nhà miễn phí ạ'), false);
  assert.strictEqual(isUseful('Bn tiền', 'Dạ máy UR61096 giá 16.900.000đ, lắp đặt tận nhà miễn phí ạ. Mình để lại SĐT em tư vấn thêm nha'), true);
  assert.strictEqual(redact('Gửi Nguyễn Thị Hoa, hoa hồng', ['Nguyễn Thị Hoa']), 'Gửi [khách], hoa hồng');
}

async function api(url, params) {
  for (let i = 0; ; i++) {
    await sleep(1200);
    try {
      return (await axios.get(url, { params: { page_access_token: TOKEN, ...params }, timeout: 20000 })).data;
    } catch (e) {
      if (e.response?.status === 429 && i < 6) { await sleep(15000 * (i + 1)); continue; }
      throw new Error(`Pancake ${e.response?.status || ''} ${JSON.stringify(e.response?.data || e.message).slice(0, 200)}`);
    }
  }
}

async function fetchConversations() {
  const convs = [];
  let last;
  for (;;) {
    const data = await api(`${API}/v2/pages/${PAGE_ID}/conversations`, last ? { last_conversation_id: last } : {});
    const batch = data.conversations || [];
    if (!batch.length || batch[batch.length - 1].id === last) break;
    convs.push(...batch);
    last = batch[batch.length - 1].id;
  }
  return convs;
}

/** Tin nhắn của 1 hội thoại, cache theo updated_at; tải thêm tin cũ bằng current_count khi chưa đủ message_count */
async function fetchMessages(conv, stats) {
  const file = path.join(CACHE, 'messages', `${conv.id.replace(/[^\w-]/g, '_')}.json`);
  if (fs.existsSync(file)) {
    const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cached.updated_at === conv.updated_at) { stats.cached++; return cached.messages; }
  }
  const byId = new Map();
  for (let guard = 0; guard < 20; guard++) {
    const before = byId.size;
    const data = await api(`${API}/v1/pages/${PAGE_ID}/conversations/${encodeURIComponent(conv.id)}/messages`, byId.size ? { current_count: byId.size } : {});
    for (const m of data.messages || []) byId.set(m.id, m);
    if (byId.size === before || !conv.message_count || byId.size >= conv.message_count) break;
  }
  const messages = [...byId.values()].sort((x, y) => ts(x.inserted_at) - ts(y.inserted_at));
  if (conv.message_count && messages.length < conv.message_count) stats.incomplete++;
  fs.writeFileSync(file, JSON.stringify({ updated_at: conv.updated_at, messages }));
  stats.fetched++;
  return messages;
}

async function writeToRag(pool, groups) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [model, chunks] of groups) {
      const fileName = `${SOURCE_PREFIX}${model}.txt`;
      const title = model === 'CHUNG' ? 'Hội thoại Sales thật (Pancake) – tư vấn chung' : `Hội thoại Sales thật (Pancake) – ${model}`;
      const size = chunks.reduce((s, c) => s + Buffer.byteLength(c.content), 0);
      const { rows } = await client.query(
        `INSERT INTO rag.document_sources (title, file_name, file_type, file_size, status, uploaded_by, is_active, total_chunks)
         VALUES ($1, $2, 'text/plain', $3, 'READY', 'pancake_learn', true, $4) RETURNING id`,
        [title, fileName, size, chunks.length]);
      const docId = rows[0].id;
      for (let i = 0; i < chunks.length; i++) {
        await client.query(
          `INSERT INTO rag.document_chunks (document_id, chunk_index, section_title, content, metadata) VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [docId, i, chunks[i].section, chunks[i].content, JSON.stringify({ pageNumber: 1, fileName, title, source: 'pancake', month: chunks[i].month })]);
      }
      const old = await client.query(
        `UPDATE rag.document_sources SET is_active = false, updated_at = NOW() WHERE file_name = $1 AND id <> $2 AND is_active RETURNING id`,
        [fileName, docId]);
      console.log(`  ${fileName}: ${chunks.length} chunk (tắt ${old.rowCount} bản cũ)`);
    }
    // Nhóm không còn cặp nào ở lần chạy này: tắt luôn bản cũ
    const keep = [...groups.keys()].map((m) => `${SOURCE_PREFIX}${m}.txt`);
    const stale = await client.query(
      `UPDATE rag.document_sources SET is_active = false, updated_at = NOW() WHERE file_name LIKE $1 AND NOT (file_name = ANY($2)) AND is_active RETURNING file_name`,
      [`${SOURCE_PREFIX}%`, keep]);
    if (stale.rowCount) console.log(`  tắt nhóm cũ: ${stale.rows.map((r) => r.file_name).join(', ')}`);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

/** Mã máy trong danh mục (tên sản phẩm Pancake + shop), để bỏ mã gõ sai/mã lạ */
async function loadKnownModels(pool) {
  const { rows } = await pool.query('SELECT name FROM products UNION SELECT name FROM shop_products');
  const known = new Set();
  for (const { name } of rows) for (const raw of name.match(MODEL_CODE_REGEX) || []) known.add(modelKey(raw));
  return [...known].filter(Boolean).sort();
}

(async () => {
  if (!PAGE_ID || !TOKEN) throw new Error('Thiếu PANCAKE_PAGES_TIKTOK_PAGE_ID / PANCAKE_PAGES_TOKEN_TIKTOK');
  fs.mkdirSync(path.join(CACHE, 'messages'), { recursive: true });
  fs.mkdirSync(path.join(CACHE, 'report'), { recursive: true });
  const url = (process.env.DATABASE_URL || '').split('?')[0];
  if (!url) throw new Error('Thiếu DATABASE_URL: chạy qua scripts/vps_db_tunnel.js (dry-run chỉ đọc danh mục sản phẩm)');
  const pool = new (require('pg').Pool)({ connectionString: url });
  console.log(`Mode: ${APPLY ? 'APPLY' : 'DRY-RUN'} | DB: ${(await pool.query('select current_database() d')).rows[0].d}`);
  const known = await loadKnownModels(pool);
  console.log(`Mã máy trong danh mục: ${known.join(', ')}`);

  const convs = (await fetchConversations()).filter((c) => c.type === 'INBOX');
  const live = convs.filter((c) => !TEST_USERS.has((c.from?.username || '').toLowerCase()));
  console.log(`Hội thoại INBOX: ${convs.length} (bỏ ${convs.length - live.length} chat test)`);

  const stats = { fetched: 0, cached: 0, incomplete: 0 };
  const loaded = [];
  for (const [i, c] of live.entries()) {
    loaded.push({ conv: c, msgs: await fetchMessages(c, stats) });
    if ((i + 1) % 100 === 0) console.log(`  ${i + 1}/${live.length} (tải ${stats.fetched}, cache ${stats.cached})`);
  }
  const senders = {};
  for (const { msgs } of loaded) for (const m of msgs) if (m.from?.id === PAGE_ID) { const k = `${m.from?.admin_name || '(không tên)'}${m.from?.admin_id ? '' : ' [không admin_id]'} → ${isRealHumanSales(m) ? 'Sales' : 'bỏ'}`; senders[k] = (senders[k] || 0) + 1; }
  console.log('Người gửi phía page:', JSON.stringify(senders));
  console.log(`Tin nhắn: tải mới ${stats.fetched}, dùng cache ${stats.cached}, hội thoại thiếu tin cũ ${stats.incomplete}`);

  for (const x of loaded) {
    x.ads = adsOf(x.msgs);
    x.convModels = modelsIn(x.msgs.map(textOf).join(' '), known);
  }
  const manualFile = path.join(CACHE, 'ad_models.json');
  const manual = fs.existsSync(manualFile) ? JSON.parse(fs.readFileSync(manualFile, 'utf8')) : {};
  const adModel = inferAdModels(loaded, manual);
  for (const [ad, mdl] of Object.entries(manual)) assert(known.includes(mdl), `ad_models.json: ${ad} → ${mdl} không có trong danh mục`);

  // Quảng cáo chưa biết sản phẩm: ghi ra để gán tay vào ad_models.json ({"<ad_id>": "UR5840"})
  const unmapped = {};
  for (const { ads } of loaded) for (const [ad, url] of ads) if (!adModel[ad]) (unmapped[ad] = unmapped[ad] || { url, convs: 0 }).convs++;
  const unmappedList = Object.entries(unmapped).sort((x, y) => y[1].convs - x[1].convs);
  fs.writeFileSync(path.join(CACHE, 'report', 'unmapped_ads.txt'), unmappedList.map(([ad, v]) => `${ad}\t${v.convs} hội thoại\t${v.url}`).join('\n'));
  console.log(`Quảng cáo: ${Object.keys(adModel).length} đã biết sản phẩm (${Object.keys(manual).length} gán tay), ${unmappedList.length} chưa biết → report/unmapped_ads.txt`);

  const groups = new Map();
  const stat = { pairs: 0, skipped: 0, byText: 0, byAd: 0, byConv: 0, general: 0 };
  for (const { conv, msgs, ads, convModels } of loaded) {
    const names = [conv.from?.name, conv.page_customer?.name, ...(conv.customers || []).map((x) => x.name)].filter(Boolean);
    const adModels = [...new Set([...ads.keys()].map((ad) => adModel[ad]).filter(Boolean))];
    for (const p of buildPairs(msgs, PAGE_ID)) {
      const question = redact(p.question, names), answer = redact(p.answer, names);
      if (!isUseful(question, answer)) { stat.skipped++; continue; }
      let models = modelsIn(`${p.question} ${p.answer}`, known);
      if (models.length) stat.byText++;
      else if (adModels.length) { models = adModels; stat.byAd++; }
      else if (convModels.length === 1) { models = convModels; stat.byConv++; }
      else { models = ['CHUNG']; stat.general++; }
      stat.pairs++;
      const month = p.at.slice(0, 7);
      const label = `${models.join(', ')} – ${month.slice(5)}/${month.slice(0, 4)}`;
      const body = `Khách: ${question}\nSales: ${answer}`;
      const content = `[Cách Sales thật tư vấn – ${label}. Giá/khuyến mãi có thể đã thay đổi, giá hiện hành theo bảng sản phẩm]\n${body}`.slice(0, MAX_CHUNK_CHARS);
      for (const m of models) {
        if (!groups.has(m)) groups.set(m, []);
        groups.get(m).push({ content, section: `Hội thoại Sales ${label}`, month });
      }
    }
  }

  const summary = [...groups].map(([m, c]) => `${m}: ${c.length}`).sort();
  console.log(`Cặp hỏi–đáp: ${stat.pairs}, bỏ ${stat.skipped} cặp chỉ xin SĐT/Zalo (theo tin nhắn ${stat.byText}, theo quảng cáo ${stat.byAd}, theo mã cả hội thoại ${stat.byConv}, chung ${stat.general})`);
  console.log(`Nhóm: ${summary.join(' | ')}`);
  for (const old of fs.readdirSync(path.join(CACHE, 'report'))) if (old.startsWith(SOURCE_PREFIX)) fs.unlinkSync(path.join(CACHE, 'report', old));
  for (const [m, chunks] of groups) {
    fs.writeFileSync(path.join(CACHE, 'report', `${SOURCE_PREFIX}${m}.txt`), chunks.map((c) => c.content).join('\n\n---\n\n'));
  }
  console.log(`Báo cáo từng nhóm: ${path.join(CACHE, 'report')}`);

  if (APPLY) await writeToRag(pool, groups);
  else console.log('DRY-RUN: chưa ghi DB. Đọc báo cáo rồi chạy lại với --apply.');
  await pool.end();
})().catch((e) => { console.error('LỖI:', e.message); process.exit(1); });
