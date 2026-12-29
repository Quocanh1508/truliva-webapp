import axios from 'axios';
import logger from '../utils/logger';
import { runAgentTurn } from './agent/agentOrchestrator';
import { stripMarkdown } from './agent/outputFallback';
import {
  isAutomatedPageTemplateEcho,
  extractCommentPostIdFromText,
  fetchFacebookPostCaption,
} from './facebookAiBot';

// Chatbot cho page trên Pancake Pages (chat) bằng polling: gói hiện tại không có webhook (tốn 2 slot),
// còn public API đọc/gửi tin thì dùng được. Đang thử nghiệm: chỉ trả lời các username trong allowlist.
const API = 'https://pages.fm/api/public_api';

export interface PancakeConv {
  id: string;
  type: string;
  updated_at: string;
  snippet?: string;
  from?: { id?: string; name?: string; username?: string };
  last_sent_by?: { id?: string };
}

export interface PancakeAttachment {
  type?: string;
  url?: string;
  name?: string;
  title?: string;
  description?: string;
  ad_id?: string;
  post_attachments?: Array<{
    type?: string;
    url?: string;
    title?: string;
    description?: string;
  }>;
}

export interface PancakeMsg {
  id: string;
  from?: { id?: string; admin_id?: string | null; admin_name?: string | null };
  inserted_at: string;
  message?: string;
  original_message?: string;
  attachments?: PancakeAttachment[];
}

interface PollerConfig {
  pageId: string;
  token: string;
  allowedUsernames: Set<string>;
  intervalMs: number;
  /** Tên thẻ (tạo sẵn trên Pancake) gắn vào hội thoại khi bot không đọc được tin, để nhân viên mở TikTok xem */
  unreadableTagName?: string;
  /** Thời gian tạm nhường quyền khi phát hiện nhân viên Sales thật đã chat trong hội thoại (mặc định 12h) */
  humanHandoverMs?: number;
}

const DEFAULT_PANCAKE_HANDOVER_MS = 12 * 60 * 60 * 1000;
// 'public api': tin do chính bot gửi qua API
const NON_HUMAN_ADMIN_NAMES = new Set(['botcake', 'pos', 'system', 'public api']);

// Pancake trả giờ UTC không kèm "Z"
const ts = (s: string) => Date.parse(s.endsWith('Z') ? s : `${s}Z`);

function isRealHumanSalesAdmin(msg: PancakeMsg): boolean {
  const adminName = (msg.from?.admin_name || '').trim().toLowerCase();
  if (adminName && !NON_HUMAN_ADMIN_NAMES.has(adminName)) {
    return true;
  }
  return Boolean(msg.from?.admin_id && !adminName);
}

/**
 * Kiểm tra xem nhân viên Sales con người đã trực tiếp trả lời trong hội thoại này gần đây chưa.
 */
export function hasRecentHumanSalesTakeover(
  msgs: PancakeMsg[],
  pageId: string,
  nowMs: number = Date.now(),
  handoverWindowMs: number = DEFAULT_PANCAKE_HANDOVER_MS
): boolean {
  return msgs.some(
    (m) =>
      m.from?.id === pageId &&
      isRealHumanSalesAdmin(m) &&
      nowMs - ts(m.inserted_at) <= handoverWindowMs
  );
}

/**
 * Tin của khách gửi sau tin trả lời thực sự cuối cùng của Page (bỏ qua câu auto-reply rập khuôn của Meta Ads)
 * và sau mốc `since` (bỏ tin cũ có trước khi bật bot).
 */
export function pickPendingCustomerMessages(msgs: PancakeMsg[], pageId: string, since: number): PancakeMsg[] {
  let lastPageIdx = -1;
  msgs.forEach((m, i) => {
    if (m.from?.id !== pageId) return;
    const rawText = (m.original_message || '').trim();
    const isAdClickEvent = (m.attachments || []).some((a) => a.type === 'ad_click');
    // Không coi sự kiện ad_click hay câu chào tự động Meta Ads là câu trả lời đã xử lý xong của Page
    if (isAdClickEvent || isAutomatedPageTemplateEcho(rawText)) {
      return;
    }
    lastPageIdx = i;
  });
  return msgs.slice(lastPageIdx + 1).filter((m) => m.from?.id !== pageId && ts(m.inserted_at) > since);
}

/**
 * Trích xuất ngữ cảnh bài Quảng cáo (ad_click) và Thẻ sản phẩm/Link đính kèm trên Pancake.
 */
export function extractPancakeAdAndCardContext(allMsgs: PancakeMsg[], pendingMsgs: PancakeMsg[]): {
  adContextText: string;
  adImageUrl?: string;
  commentPostId?: string;
  cardTexts: string[];
} {
  let adContextText = '';
  let adImageUrl: string | undefined;
  let commentPostId: string | undefined;

  // Lấy bài quảng cáo hoặc bài viết/Reels bình luận gần nhất trong hội thoại
  for (let i = allMsgs.length - 1; i >= 0; i--) {
    const atts = allMsgs[i].attachments || [];
    const adAtt = atts.find((a) => a.type === 'ad_click');
    if (adAtt) {
      const postDesc = (adAtt.post_attachments || [])
        .map((pa) => (pa.description || pa.title || '').trim())
        .filter(Boolean)
        .join(' | ');
      const firstImg = (adAtt.post_attachments || []).find((pa) => pa.url)?.url;
      const parts = [
        postDesc ? postDesc.replace(/\s+/g, ' ').slice(0, 450) : '',
        adAtt.ad_id ? `Ad ID: ${adAtt.ad_id}` : '',
      ].filter(Boolean);
      if (parts.length > 0) {
        adContextText = parts.join(' | ');
        adImageUrl = firstImg;
        break;
      }
    }

    if (!commentPostId) {
      const extractedPostId = extractCommentPostIdFromText(allMsgs[i].original_message || '');
      if (extractedPostId) {
        commentPostId = extractedPostId;
      }
    }
  }

  // Lấy tiêu đề thẻ sản phẩm / link sản phẩm khách gửi trong các tin đang chờ
  const cardTexts: string[] = [];
  for (const m of pendingMsgs) {
    for (const a of m.attachments || []) {
      if (a.type === 'photo' || a.type === 'ad_click' || a.type === 'sticker') continue;
      const label = [a.title || a.name, a.description]
        .map((s) => (s || '').trim())
        .filter(Boolean)
        .join(' - ');
      if (label && !cardTexts.includes(label)) {
        cardTexts.push(label.slice(0, 300));
      }
    }
  }

  return { adContextText, adImageUrl, commentPostId, cardTexts };
}

export function startPancakeChatPoller(cfg: PollerConfig): () => void {
  const startedAt = Date.now();
  // Danh sách hội thoại của Pancake cập nhật trễ (>20s khi thử): nhớ updated_at đã xử lý để không trả lời 2 lần
  const handledUpTo = new Map<string, number>();
  const inFlight = new Set<string>();
  const params = { page_access_token: cfg.token };

  // Tra id thẻ theo tên một lần lúc khởi động; không có thẻ thì vẫn chạy, chỉ không gắn
  const unreadableTagId: Promise<number | null> = (async () => {
    const name = (cfg.unreadableTagName || '').trim().toLowerCase();
    if (!name) return null;
    try {
      const { data } = await axios.get(`${API}/v1/pages/${cfg.pageId}/tags`, { params, timeout: 15000 });
      const tag = (data.tags || []).find((t: any) => !t.is_deactive && String(t.text || '').trim().toLowerCase() === name);
      if (!tag) logger.warn('Pancake chat: không tìm thấy thẻ, sẽ không gắn thẻ', { tag: cfg.unreadableTagName });
      return tag ? tag.id : null;
    } catch (err: any) {
      logger.error('Pancake chat: lỗi lấy danh sách thẻ', { error: err?.response?.status || err?.message });
      return null;
    }
  })();

  async function tagUnreadable(convId: string): Promise<void> {
    const tagId = await unreadableTagId;
    if (tagId === null) return;
    try {
      const { data } = await axios.post(
        `${API}/v1/pages/${cfg.pageId}/conversations/${encodeURIComponent(convId)}/tags`,
        { action: 'add', tag_id: tagId },
        { params, timeout: 15000 }
      );
      if (data?.success === false) throw new Error(JSON.stringify(data).slice(0, 200));
      logger.info('Pancake chat: đã gắn thẻ bot không đọc được', { conv: convId, tagId });
    } catch (err: any) {
      // Không chặn câu trả lời cho khách nếu gắn thẻ lỗi
      logger.error('Pancake chat: lỗi gắn thẻ', { conv: convId, error: err?.response?.data || err?.message });
    }
  }

  // Pancake trả HTTP 200 kèm success:false khi TikTok từ chối (vd. bình luận không đủ điều kiện nhắn riêng)
  async function send(convId: string, body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    const { data } = await axios.post(
      `${API}/v1/pages/${cfg.pageId}/conversations/${encodeURIComponent(convId)}/messages`,
      body,
      { params, timeout: 20000 }
    );
    return data?.success === false ? { ok: false, error: String(data.message || data.e_code || 'unknown') } : { ok: true };
  }

  async function handle(conv: PancakeConv, convUpdatedAt: number, allConvs: PancakeConv[]): Promise<void> {
    const detectedAt = Date.now();
    const isComment = conv.type === 'COMMENT';
    const { data } = await axios.get(
      `${API}/v1/pages/${cfg.pageId}/conversations/${encodeURIComponent(conv.id)}/messages`,
      { params, timeout: 15000 }
    );
    const allMsgs: PancakeMsg[] = data.messages || [];

    // Nếu nhân viên Sales thật đã nhảy vào hội thoại -> tự động nhường quyền cho Sales
    if (
      hasRecentHumanSalesTakeover(
        allMsgs,
        cfg.pageId,
        Date.now(),
        cfg.humanHandoverMs ?? DEFAULT_PANCAKE_HANDOVER_MS
      )
    ) {
      logger.info('Pancake chat: nhân viên Sales đã tham gia hội thoại, tạm nhường quyền', {
        conv: conv.id,
      });
      return;
    }

    const pending = pickPendingCustomerMessages(allMsgs, cfg.pageId, startedAt);
    if (!pending.length) return;

    // Chỉ lấy original_message: field `message` là HTML (<div>…</div>)
    const rawUserText = pending.map(m => (m.original_message || '').trim()).filter(Boolean).join('\n');
    const imageUrls = pending.flatMap(m => (m.attachments || []).filter(a => a.type === 'photo' && a.url).map(a => a.url!));
    const { adContextText, adImageUrl, commentPostId, cardTexts } = extractPancakeAdAndCardContext(
      allMsgs,
      pending
    );

    const contextLines: string[] = [];
    if (adContextText) {
      contextLines.push(`[Ngữ cảnh quảng cáo Fanpage: Khách bấm vào từ bài quảng cáo "${adContextText}"]`);
      if (imageUrls.length === 0 && adImageUrl) {
        imageUrls.push(adImageUrl);
      }
    } else if (commentPostId) {
      const postCaption = await fetchFacebookPostCaption(commentPostId);
      if (postCaption) {
        const snippet = postCaption.replace(/\s+/g, ' ').slice(0, 450);
        contextLines.push(
          `[Ngữ cảnh quảng cáo Fanpage: Khách nhắn tin sau khi bình luận ở bài viết/Reels "${snippet}"]`
        );
      }
    }
    if (cardTexts.length > 0) {
      contextLines.push(`[Khách gửi kèm thẻ sản phẩm/liên kết: "${cardTexts.join(' | ')}"]`);
    }
    if (rawUserText) {
      contextLines.push(rawUserText);
    }
    const text = contextLines.join('\n');

    const agentStart = Date.now();
    if (!text && !imageUrls.length) {
      // Thẻ sản phẩm, video, ghi âm… TikTok không chuyển nội dung qua API (Pancake chỉ thấy "tiktok_unsupported_message"):
      // bot không trả lời, chỉ gắn thẻ để nhân viên mở TikTok xem và trả lời
      await tagUnreadable(conv.id);
      return;
    }

    // Bình luận chỉ được trả lời RIÊNG (không trả lời công khai dưới video). TikTok chỉ cho nhắn riêng với bình luận
    // nó xếp là "high intent" (can_reply_privately); không được thì nhắn vào hộp thư sẵn có của khách, không có thì để nhân viên.
    const lastComment = pending[pending.length - 1] as PancakeMsg & { can_reply_privately?: boolean };
    const inboxConv = isComment
      ? allConvs.find(c => c.type === 'INBOX' && c.from?.id && c.from.id === conv.from?.id)
      : undefined;
    if (isComment && !lastComment.can_reply_privately && !inboxConv) {
      await tagUnreadable(conv.id);
      logger.info('Pancake chat: bình luận không nhắn riêng được, để nhân viên', { conv: conv.id });
      return;
    }

    const caption = isComment ? String(data.post?.message || '').trim().slice(0, 300) : '';
    const result = await runAgentTurn({
      channel: 'TIKTOK',
      // Theo khách (không theo hội thoại) để bình luận và tin nhắn riêng của cùng một người dùng chung trí nhớ
      sessionKey: `PANCAKE_${conv.from?.id || conv.id}`,
      userName: `Khách TikTok (${conv.from?.username || conv.from?.name || 'ẩn'})`,
      message: isComment ? `[Khách bình luận dưới video TikTok${caption ? `: "${caption}"` : ''}]\n${text}` : text,
      imageUrls,
    });
    const rawBubbles = result.replies?.length ? result.replies : (result.reply ? [result.reply] : []);
    const bubbles = rawBubbles.map((b) => stripMarkdown(b).trim()).filter(Boolean);
    const reply = bubbles.join('\n\n');
    const agentMs = Date.now() - agentStart;
    if (!reply) return;

    async function sendInboxBubbles(targetConvId: string): Promise<{ ok: boolean; error?: string }> {
      let lastRes: { ok: boolean; error?: string } = { ok: false, error: 'empty' };
      for (let i = 0; i < bubbles.length; i++) {
        if (i > 0) {
          const delayMs = Math.min(1600, Math.max(700, bubbles[i].length * 12));
          await new Promise((r) => setTimeout(r, delayMs));
        }
        lastRes = await send(targetConvId, { action: 'reply_inbox', message: bubbles[i] });
        if (!lastRes.ok) {
          return i > 0 ? { ok: true } : lastRes;
        }
      }
      return lastRes;
    }

    let sent: { ok: boolean; error?: string };
    let via = 'inbox';
    if (!isComment) {
      sent = await sendInboxBubbles(conv.id);
    } else {
      sent = { ok: false, error: 'not eligible' };
      if (lastComment.can_reply_privately) {
        // TikTok chỉ cho phép 1 private_reply cho mỗi bình luận nên gửi gộp
        via = 'private_reply';
        sent = await send(conv.id, {
          action: 'private_replies', post_id: data.post?.id, message_id: lastComment.id, from_id: lastComment.from?.id, message: reply,
        });
      }
      if (!sent.ok && inboxConv) {
        via = 'existing_inbox';
        sent = await sendInboxBubbles(inboxConv.id);
      }
    }
    if (!sent.ok) {
      logger.warn('Pancake chat: gửi trả lời bị từ chối, để nhân viên', { conv: conv.id, via, error: sent.error });
      await tagUnreadable(conv.id);
      return;
    }
    const sentAt = Date.now();
    const firstMsgAt = ts(pending[0].inserted_at);
    const lastMsgAt = ts(pending[pending.length - 1].inserted_at);

    logger.info('Pancake chat timing', {
      username: conv.from?.username,
      type: conv.type,
      via,
      msgCount: pending.length,
      detectDelayMs: detectedAt - lastMsgAt, // khách gửi tin cuối → poller thấy
      agentMs,                               // bot suy nghĩ
      sendMs: sentAt - agentStart - agentMs, // gọi API gửi
      totalMs: sentAt - lastMsgAt,           // khách gửi tin cuối → bot gửi xong
      sinceFirstMsgMs: sentAt - firstMsgAt,
      convUpdatedAt: new Date(convUpdatedAt).toISOString(),
    });
  }

  async function pollOnce(): Promise<void> {
    const { data } = await axios.get(`${API}/v2/pages/${cfg.pageId}/conversations`, { params, timeout: 15000 });
    const convs = (data.conversations || []) as PancakeConv[];
    for (const conv of convs) {
      if (conv.type !== 'INBOX' && conv.type !== 'COMMENT') continue;
      if (!cfg.allowedUsernames.has((conv.from?.username || '').toLowerCase())) continue;
      if (
        conv.last_sent_by?.id === cfg.pageId &&
        !isAutomatedPageTemplateEcho(conv.snippet || '')
      ) {
        continue;
      }
      const updatedAt = ts(conv.updated_at);
      if (updatedAt <= Math.max(startedAt, handledUpTo.get(conv.id) || 0) || inFlight.has(conv.id)) continue;

      inFlight.add(conv.id);
      handle(conv, updatedAt, convs)
        .catch(err => logger.error('Pancake chat: lỗi xử lý hội thoại', {
          conv: conv.id, error: err?.response?.data || err?.message || String(err),
        }))
        .finally(() => {
          // Đánh dấu đã xử lý cả khi lỗi: tránh chạy bot + gửi lại mỗi 5s; lỗi đã có log và nhân viên vẫn thấy tin trên Pancake
          handledUpTo.set(conv.id, updatedAt);
          inFlight.delete(conv.id);
        });
    }
  }

  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    pollOnce()
      .catch(err => logger.error('Pancake chat: lỗi poll', { error: err?.response?.status || err?.message }))
      .finally(() => { running = false; });
  }, cfg.intervalMs);

  logger.info('Pancake chat poller started', {
    pageId: cfg.pageId, intervalMs: cfg.intervalMs, allowed: [...cfg.allowedUsernames],
  });
  return () => clearInterval(timer);
}
