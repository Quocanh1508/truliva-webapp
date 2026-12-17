import axios from 'axios';
import logger from '../utils/logger';
import { runAgentTurn } from './agent/agentOrchestrator';
import { extractModelCodes } from './agent/memoryManager';

export interface FacebookAdReferralInput {
  adId?: string;
  ref?: string;
  source?: string;
  adTitle?: string;
  postId?: string;
  photoUrl?: string;
  videoUrl?: string;
  productId?: string;
}

interface StoredAdContext {
  adId?: string;
  postId?: string;
  rawAdTitle?: string;
  summaryText: string;
  photoUrl?: string;
  savedAt: number;
  consumed: boolean;
}

const AD_CONTEXT_TTL_MS = 2 * 60 * 60 * 1000; // 2 giờ
const POST_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 giờ
const BOT_ECHO_TRACK_TTL_MS = 45 * 1000; // 45 giây để nhận diện is_echo của chính AI Bot
const DEFAULT_HUMAN_HANDOVER_MS =
  Math.max(1, Number(process.env.FB_HUMAN_HANDOVER_HOURS || 12)) * 60 * 60 * 1000;

const senderAdContexts = new Map<string, StoredAdContext>();
const postMessageCache = new Map<string, { text: string; cachedAt: number }>();
const humanHandoverUntil = new Map<string, number>();
const recentBotMessageIds = new Set<string>();
const recentBotOutboundTexts = new Map<string, Array<{ normText: string; sentAt: number }>>();
const recentGlobalBotTexts: Array<{ normText: string; sentAt: number }> = [];
// Echo của ảnh không có chữ và có thể về trước khi Graph API trả message_id: đếm số ảnh bot sắp gửi cho từng khách
const pendingBotImageEchoes = new Map<string, number[]>();
const processedCommentIds = new Map<string, number>();
const COMMENT_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000; // 24 giờ

// Các mẫu tin chào tự động của Meta Ads / Welcome Greeting / Private Reply từ bình luận (KHÔNG phải nhân viên Sales gõ tay)
const AUTOMATED_PAGE_ECHO_PATTERNS = [
  /đã trả lời (?:một quảng cáo|tin nhắn chào mừng tự động)/i,
  /replied to your automated welcome message/i,
  /bạn đang tìm máy lọc nước cho gia đình\?\s*Nhắn cho shop nhé/i,
  /Các dòng máy em gửi mình xem qua có ưng máy nào chưa ạ\?/i,
  /Mình để lại số điện thoại em liên hệ tư vấn rõ hơn,\s*phù hợp tài chính và nhu cầu/i,
  /^Truliva\s+xin\s+chào\s+anh\/chị[,!.\s]*$/i,
  /Bạn đang phản hồi bình luận của người dùng|You are responding to a user comment/i,
  /^Đã đặt giai đoạn của khách hàng tiềm năng/i,
  /^Lead stage set to/i,
];

/**
 * Bóc tách post_id / reel_id từ dòng thông báo phản hồi bình luận của Facebook/Pancake
 * (ví dụ: "...Xem bình luận.(https://facebook.com/reel/4857794381119776/?comment_id=...)").
 */
export function extractCommentPostIdFromText(text: string): string | undefined {
  if (!text) return undefined;
  const reelOrVideo = text.match(/facebook\.com\/(?:reel|videos|posts)\/(\d{6,})/i);
  if (reelOrVideo?.[1]) return reelOrVideo[1];
  const pagePost = text.match(/facebook\.com\/(\d{6,})\/posts\/(\d{6,})/i);
  if (pagePost?.[1] && pagePost?.[2]) return `${pagePost[1]}_${pagePost[2]}`;
  const storyFbid = text.match(/story_fbid=(\d{6,})/i);
  if (storyFbid?.[1]) return storyFbid[1];
  return undefined;
}

function normalizeEchoText(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function isAutomatedPageTemplateEcho(text: string): boolean {
  const clean = (text || '').trim();
  if (!clean) return false;
  return AUTOMATED_PAGE_ECHO_PATTERNS.some((re) => re.test(clean));
}

function recordBotOutboundPreSend(recipientId: string, messageText: string): void {
  const normText = normalizeEchoText(messageText);
  if (!normText) return;
  const now = Date.now();
  const list = (recentBotOutboundTexts.get(recipientId) || []).filter(
    (item) => now - item.sentAt < BOT_ECHO_TRACK_TTL_MS
  );
  list.push({ normText, sentAt: now });
  recentBotOutboundTexts.set(recipientId, list);
}

function recordBotOutboundMessageId(messageId?: string): void {
  if (!messageId) return;
  recentBotMessageIds.add(messageId);
  setTimeout(() => {
    recentBotMessageIds.delete(messageId);
  }, BOT_ECHO_TRACK_TTL_MS).unref?.();
}

function recordBotImagePreSend(recipientId: string): void {
  const now = Date.now();
  const list = (pendingBotImageEchoes.get(recipientId) || []).filter((t) => now - t < BOT_ECHO_TRACK_TTL_MS);
  list.push(now);
  pendingBotImageEchoes.set(recipientId, list);
}

/** Echo chỉ có ảnh, không chữ, khớp 1 lượt bot vừa gửi ảnh → của bot (tiêu thụ 1 lượt) */
function consumeBotImageEcho(recipientId: string): boolean {
  const now = Date.now();
  const list = (pendingBotImageEchoes.get(recipientId) || []).filter((t) => now - t < BOT_ECHO_TRACK_TTL_MS);
  if (list.length === 0) return false;
  list.shift();
  pendingBotImageEchoes.set(recipientId, list);
  return true;
}

function recordGlobalBotOutboundPreSend(messageText: string): void {
  const normText = normalizeEchoText(messageText);
  if (!normText) return;
  const now = Date.now();
  while (recentGlobalBotTexts.length > 0 && now - recentGlobalBotTexts[0].sentAt >= BOT_ECHO_TRACK_TTL_MS) {
    recentGlobalBotTexts.shift();
  }
  recentGlobalBotTexts.push({ normText, sentAt: now });
}

export function isOwnBotEcho(recipientId: string, mid?: string, text?: string): boolean {
  if (mid && recentBotMessageIds.has(mid)) {
    return true;
  }
  const normText = normalizeEchoText(text || '');
  if (!normText) return false;
  const now = Date.now();
  const list = recentBotOutboundTexts.get(recipientId);
  if (list && list.some((item) => now - item.sentAt < BOT_ECHO_TRACK_TTL_MS && item.normText === normText)) {
    return true;
  }
  return recentGlobalBotTexts.some(
    (item) => now - item.sentAt < BOT_ECHO_TRACK_TTL_MS && item.normText === normText
  );
}

/**
 * Xử lý sự kiện is_echo từ Facebook Webhook:
 * Nếu tin nhắn phát ra từ Fanpage KHÔNG phải do AI Bot gửi và KHÔNG phải tin chào tự động của Meta Ads,
 * tức là chuyên viên Sales thật vừa nhảy vào chat -> Tự động hủy hàng đợi AI đang chờ và tạm nhường quyền cho Sales.
 */
export function handleFacebookPageEcho(params: {
  recipientId: string;
  mid?: string;
  text?: string;
  hasAttachments?: boolean;
  pauseMs?: number;
}): boolean {
  const { recipientId, mid, text = '', hasAttachments = false, pauseMs = DEFAULT_HUMAN_HANDOVER_MS } = params;
  if (!recipientId) return false;

  // Bỏ qua echo rỗng không có cả chữ lẫn đính kèm
  if (!text.trim() && !hasAttachments) return false;

  // 1. Bỏ qua nếu đây là echo của chính AI Bot vừa gửi
  if (isOwnBotEcho(recipientId, mid, text)) {
    return false;
  }
  if (!text.trim() && hasAttachments && consumeBotImageEcho(recipientId)) {
    return false;
  }

  // 2. Bỏ qua nếu là câu chào tự động của Meta Ads / Welcome message / Private Reply từ bình luận
  if (isAutomatedPageTemplateEcho(text)) {
    // Nếu là dòng thông báo phản hồi bình luận có kèm link bài viết/Reels -> lưu sẵn postId để AI biết khách hỏi máy nào
    const commentPostId = extractCommentPostIdFromText(text);
    if (commentPostId) {
      rememberFacebookAdReferral(recipientId, {
        postId: commentPostId,
        source: 'COMMENT_PRIVATE_REPLY',
      });
    }
    return false;
  }

  // 3. Nhân viên Sales thật đã tham gia hội thoại -> Hủy buffer đang đếm ngược & tạm dừng AI cho khách này
  const pending = pendingBuffers.get(recipientId);
  if (pending) {
    clearTimeout(pending.timer);
    pendingBuffers.delete(recipientId);
  }

  const until = Date.now() + pauseMs;
  humanHandoverUntil.set(recipientId, until);
  logger.info('Human sales reply detected on Fanpage; pausing AI bot for conversation', {
    recipientId,
    pauseMinutes: Math.round(pauseMs / 60000),
  });
  return true;
}

export function isPausedForHumanSales(senderId: string): boolean {
  const until = humanHandoverUntil.get(senderId);
  if (!until) return false;
  if (Date.now() >= until) {
    humanHandoverUntil.delete(senderId);
    return false;
  }
  return true;
}

export function clearFacebookBotRuntimeStateForTests(): void {
  for (const item of pendingBuffers.values()) {
    clearTimeout(item.timer);
  }
  pendingBuffers.clear();
  senderAdContexts.clear();
  postMessageCache.clear();
  humanHandoverUntil.clear();
  recentBotMessageIds.clear();
  recentBotOutboundTexts.clear();
  recentGlobalBotTexts.length = 0;
  pendingBotImageEchoes.clear();
  processedCommentIds.clear();
}

/**
 * Trích xuất thông tin referral từ payload sự kiện Facebook Messenger (event.referral / message.referral / postback.referral)
 */
export function extractFacebookReferral(event: any): FacebookAdReferralInput | null {
  const refObj = event?.message?.referral || event?.postback?.referral || event?.referral;
  if (!refObj || typeof refObj !== 'object') return null;

  const adsCtx = refObj.ads_context_data || {};
  const adId = refObj.ad_id ? String(refObj.ad_id) : undefined;
  const adTitle = adsCtx.ad_title ? String(adsCtx.ad_title).trim() : undefined;
  const postId = adsCtx.post_id ? String(adsCtx.post_id).trim() : undefined;
  const photoUrl = adsCtx.photo_url ? String(adsCtx.photo_url).trim() : undefined;
  const videoUrl = adsCtx.video_url ? String(adsCtx.video_url).trim() : undefined;
  const productId = adsCtx.product_id ? String(adsCtx.product_id).trim() : undefined;
  const ref = refObj.ref ? String(refObj.ref).trim() : undefined;
  const source = refObj.source ? String(refObj.source).trim() : undefined;

  if (!adId && !adTitle && !postId && !ref && !productId) {
    return null;
  }

  return { adId, ref, source, adTitle, postId, photoUrl, videoUrl, productId };
}

/**
 * Tra cứu nội dung đầy đủ của bài viết / Reels qua Facebook Graph API (có cache 24h)
 * (Reels thường lưu caption ở trường `description`, còn bài post thường lưu ở `message`).
 */
export async function fetchFacebookPostCaption(
  postId: string | undefined,
  existingTitle?: string,
  httpGet: typeof axios.get = axios.get
): Promise<string> {
  if (!postId) return '';
  if (existingTitle && extractModelCodes(existingTitle).length > 0) {
    return '';
  }

  const now = Date.now();
  const cached = postMessageCache.get(postId);
  if (cached && now - cached.cachedAt < POST_CACHE_TTL_MS) {
    return cached.text;
  }

  const token = getFbPageAccessToken();
  if (!token) return '';

  try {
    const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(postId)}?fields=message,description&access_token=${encodeURIComponent(token)}`;
    const res = await httpGet(url, { timeout: 3000 });
    const postMsg =
      (typeof res.data?.message === 'string' && res.data.message.trim()) ||
      (typeof res.data?.description === 'string' && res.data.description.trim()) ||
      '';
    postMessageCache.set(postId, { text: postMsg, cachedAt: now });
    return postMsg;
  } catch (err: any) {
    logger.warn('Could not fetch full Facebook post/reel caption, falling back to referral metadata', {
      postId,
      error: err?.message,
    });
    return '';
  }
}

/**
 * Ghi nhận ngữ cảnh bài Quảng cáo cho senderId (dùng khi khách mới mở hộp chat từ Click-to-Messenger Ad hoặc gửi kèm referral).
 */
export function rememberFacebookAdReferral(senderId: string, referral: FacebookAdReferralInput | null): void {
  if (!senderId || !referral) return;

  const parts: string[] = [];
  if (referral.adTitle) parts.push(referral.adTitle);
  if (referral.ref) parts.push(`ref: ${referral.ref}`);
  if (referral.productId) parts.push(`product_id: ${referral.productId}`);
  if (referral.adId) parts.push(`Ad ID: ${referral.adId}`);

  const summary = parts.join(' | ').trim();
  senderAdContexts.set(senderId, {
    adId: referral.adId,
    postId: referral.postId,
    rawAdTitle: referral.adTitle,
    summaryText: summary,
    photoUrl: referral.photoUrl,
    savedAt: Date.now(),
    consumed: false,
  });
}

/**
 * Trích xuất văn bản mô tả từ các thẻ sản phẩm / template / link chia sẻ trong Facebook attachments.
 */
export function extractFacebookAttachmentContext(attachments: any[] | undefined): {
  imageUrls: string[];
  cardDescriptions: string[];
} {
  const imageUrls: string[] = [];
  const cardDescriptions: string[] = [];

  if (!Array.isArray(attachments)) {
    return { imageUrls, cardDescriptions };
  }

  for (const att of attachments) {
    if (!att || typeof att !== 'object') continue;

    if (att.type === 'image' && att.payload?.url) {
      imageUrls.push(String(att.payload.url));
      continue;
    }

    // Thẻ sản phẩm / Generic Template / Link preview (Shopee, Website, Catalog card)
    const directTitle = typeof att.title === 'string' ? att.title.trim() : '';
    const payloadTitle = typeof att.payload?.title === 'string' ? att.payload.title.trim() : '';
    const elements = Array.isArray(att.payload?.elements) ? att.payload.elements : [];

    if (elements.length > 0) {
      for (const el of elements.slice(0, 2)) {
        const elTitle = typeof el?.title === 'string' ? el.title.trim() : '';
        const elSub = typeof el?.subtitle === 'string' ? el.subtitle.trim() : '';
        if (elTitle || elSub) {
          cardDescriptions.push([elTitle, elSub].filter(Boolean).join(' - '));
        }
        if (el?.image_url && imageUrls.length < 3) {
          imageUrls.push(String(el.image_url));
        }
      }
    } else if (directTitle || payloadTitle) {
      cardDescriptions.push(directTitle || payloadTitle);
    }
  }

  return { imageUrls, cardDescriptions };
}

function getFbPageAccessToken(): string {
  return (process.env.FB_PAGE_ACCESS_TOKEN || '').trim();
}

/**
 * Gửi hiệu ứng "đang soạn tin nhắn..." (typing_on) qua Facebook Graph API
 */
export async function sendFacebookTypingIndicator(recipientId: string): Promise<boolean> {
  const token = getFbPageAccessToken();
  if (!token) {
    return false;
  }

  try {
    const url = `https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(token)}`;
    await axios.post(
      url,
      {
        recipient: { id: recipientId },
        sender_action: 'typing_on',
      },
      { timeout: 5000 }
    );
    return true;
  } catch (error: any) {
    logger.warn('Failed to send typing_on to Facebook', { recipientId, error: error.message });
    return false;
  }
}

/**
 * Gửi tin nhắn trả lời lại khách hàng qua Facebook Graph API
 */
export async function sendFacebookReply(recipientId: string, messageText: string): Promise<boolean> {
  const token = getFbPageAccessToken();
  if (!token) {
    logger.warn('FB_PAGE_ACCESS_TOKEN is missing, skipping Facebook reply', { recipientId });
    return false;
  }

  try {
    recordBotOutboundPreSend(recipientId, messageText);
    const url = `https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(token)}`;
    const response = await axios.post(
      url,
      {
        recipient: { id: recipientId },
        message: { text: messageText },
      },
      { timeout: 10000 }
    );

    recordBotOutboundMessageId(response.data?.message_id);
    logger.info('Sent Facebook reply successfully', {
      recipientId,
      messageId: response.data?.message_id,
    });
    return true;
  } catch (error: any) {
    logger.error('Failed to send Facebook reply', {
      recipientId,
      error: error.response?.data || error.message,
    });
    return false;
  }
}

/** Gửi 1 ảnh sản phẩm (URL https công khai) qua Messenger */
export async function sendFacebookImage(recipientId: string, imageUrl: string): Promise<boolean> {
  const token = getFbPageAccessToken();
  if (!token) return false;
  recordBotImagePreSend(recipientId);
  try {
    const response = await axios.post(
      `https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(token)}`,
      {
        recipient: { id: recipientId },
        message: { attachment: { type: 'image', payload: { url: imageUrl, is_reusable: true } } },
      },
      { timeout: 20000 }
    );
    recordBotOutboundMessageId(response.data?.message_id);
    return true;
  } catch (error: any) {
    // Không gửi được thì Facebook không echo: bỏ lượt đã đánh dấu để echo ảnh của Sales sau đó không bị nuốt
    consumeBotImageEcho(recipientId);
    logger.error('Failed to send Facebook image', { recipientId, imageUrl, error: error.response?.data || error.message });
    return false;
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Gửi tuần tự nhiều bong bóng tin nhắn ngắn giống nhân viên Sales đang gõ thật
 * (có hiệu ứng typing_on và nhịp nghỉ ngắn giữa các câu; tự dừng nếu Sales thật vừa nhảy vào).
 */
export async function sendFacebookReplies(
  recipientId: string,
  messages: string[],
  deps?: {
    sendFn?: (recipientId: string, text: string) => Promise<boolean>;
    typingFn?: (recipientId: string) => Promise<boolean>;
    sleepFn?: (ms: number) => Promise<void>;
  }
): Promise<boolean> {
  const cleanMessages = (messages || []).map((m) => (m || '').trim()).filter(Boolean);
  if (cleanMessages.length === 0) return false;

  const sendFn = deps?.sendFn || sendFacebookReply;
  const typingFn = deps?.typingFn || sendFacebookTypingIndicator;
  const sleepFn = deps?.sleepFn || defaultSleep;

  let anySent = false;
  for (let i = 0; i < cleanMessages.length; i++) {
    if (isPausedForHumanSales(recipientId)) {
      logger.info('Stopped remaining AI bubbles because human sales took over mid-sequence', {
        recipientId,
        sentCount: i,
        totalCount: cleanMessages.length,
      });
      break;
    }

    const msg = cleanMessages[i];
    if (i > 0) {
      await typingFn(recipientId).catch(() => false);
      const delayMs = Math.min(1800, Math.max(700, msg.length * 14));
      await sleepFn(delayMs);
      if (isPausedForHumanSales(recipientId)) {
        break;
      }
    }

    const ok = await sendFn(recipientId, msg);
    if (ok) {
      anySent = true;
    } else {
      break;
    }
  }
  return anySent;
}

export interface FacebookFeedCommentInput {
  pageId?: string;
  commentId: string;
  postId?: string;
  parentId?: string;
  commenterId?: string;
  commenterName?: string;
  message?: string;
  photoUrl?: string;
}

/**
 * Gửi tin nhắn riêng (Private Reply) vào Messenger của người vừa bình luận dưới bài viết/Reels/Quảng cáo.
 * Meta chỉ cho phép 1 Private Reply cho mỗi comment_id (trong vòng 7 ngày).
 */
export async function sendFacebookPrivateReply(
  commentId: string,
  messageText: string,
  deps?: { httpPost?: typeof axios.post }
): Promise<{ ok: boolean; recipientId?: string; messageId?: string; error?: string }> {
  const token = getFbPageAccessToken();
  if (!token) {
    logger.warn('FB_PAGE_ACCESS_TOKEN is missing, skipping Facebook private reply', { commentId });
    return { ok: false, error: 'MISSING_TOKEN' };
  }

  try {
    // Ghi nhận trước khi gửi để sự kiện is_echo ngay sau đó không bị nhầm là Sales thật nhảy vào
    recordGlobalBotOutboundPreSend(messageText);
    const httpPost = deps?.httpPost || axios.post;
    const url = `https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(token)}`;
    const response = await httpPost(
      url,
      {
        recipient: { comment_id: commentId },
        message: { text: messageText },
      },
      { timeout: 10000 }
    );

    const recipientId = response.data?.recipient_id ? String(response.data.recipient_id) : undefined;
    const messageId = response.data?.message_id ? String(response.data.message_id) : undefined;
    if (recipientId) {
      recordBotOutboundPreSend(recipientId, messageText);
    }
    recordBotOutboundMessageId(messageId);

    logger.info('Sent Facebook comment private reply successfully', {
      commentId,
      recipientId,
      messageId,
    });
    return { ok: true, recipientId, messageId };
  } catch (error: any) {
    const errData = error?.response?.data || error?.message || String(error);
    logger.error('Failed to send Facebook comment private reply', {
      commentId,
      error: errData,
    });
    return { ok: false, error: typeof errData === 'string' ? errData : JSON.stringify(errData) };
  }
}

function markCommentProcessedIfNew(commentId: string): boolean {
  const now = Date.now();
  // Dọn bớt entry cũ quá 24h nếu Map lớn
  if (processedCommentIds.size > 2000) {
    for (const [id, ts] of processedCommentIds.entries()) {
      if (now - ts >= COMMENT_DEDUPE_TTL_MS) {
        processedCommentIds.delete(id);
      }
    }
  }
  const existing = processedCommentIds.get(commentId);
  if (existing && now - existing < COMMENT_DEDUPE_TTL_MS) {
    return false;
  }
  processedCommentIds.set(commentId, now);
  return true;
}

/**
 * Xử lý bình luận mới dưới bài viết/Reels/Ads của Fanpage (Kiểu 2: chỉ gửi Private Reply vào Messenger).
 */
export async function processFacebookCommentPrivateReply(
  input: FacebookFeedCommentInput,
  deps?: {
    httpGet?: typeof axios.get;
    httpPost?: typeof axios.post;
    runAgentFn?: typeof runAgentTurn;
  }
): Promise<boolean> {
  const commentId = (input.commentId || '').trim();
  const commentText = (input.message || '').trim();
  const photoUrl = (input.photoUrl || '').trim();

  if (!commentId) return false;

  // Bỏ qua bình luận của chính Fanpage để tránh vòng lặp vô hạn
  if (input.pageId && input.commenterId && String(input.pageId) === String(input.commenterId)) {
    return false;
  }

  // Bỏ qua bình luận hoàn toàn trống (không chữ, không ảnh)
  if (!commentText && !photoUrl) {
    return false;
  }

  // Chống xử lý trùng nếu Meta retry webhook
  if (!markCommentProcessedIfNew(commentId)) {
    logger.info('Skipping duplicate Facebook comment webhook', { commentId });
    return false;
  }

  const lockKey = `COMMENT_${input.commenterId || commentId}`;
  let sentOk = false;

  await enqueueSenderTask(lockKey, async () => {
    try {
      const postCaption = await fetchFacebookPostCaption(
        input.postId,
        undefined,
        deps?.httpGet || axios.get
      );
      const captionSnippet = postCaption ? postCaption.replace(/\s+/g, ' ').slice(0, 450) : '';

      const contextHeader = captionSnippet
        ? `[Khách bình luận dưới bài viết/Reels Fanpage: "${captionSnippet}"]`
        : '[Khách bình luận dưới bài viết/Reels Fanpage]';
      const enrichedMessage = `${contextHeader}\n${commentText || 'Tôi muốn tư vấn về sản phẩm trong bài viết'}`;

      const runAgent = deps?.runAgentFn || runAgentTurn;
      const result = await runAgent(
        {
          channel: 'FACEBOOK',
          sessionKey: `FB_COMMENT_${input.commenterId || commentId}`,
          userName: input.commenterName
            ? `Khách FB (${input.commenterName})`
            : `Khách FB comment (${commentId.slice(-4)})`,
          message: enrichedMessage,
          imageUrls: photoUrl ? [photoUrl] : [],
        },
        deps?.httpGet ? { httpGet: deps.httpGet } : undefined
      );

      if (result.skippedDisabled || !result.reply) {
        return;
      }

      const sendRes = await sendFacebookPrivateReply(commentId, result.reply, {
        httpPost: deps?.httpPost,
      });
      sentOk = sendRes.ok;

      // Lưu ngữ cảnh bài viết cho PSID vừa nhận Private Reply để nếu khách nhắn tiếp trong Messenger, AI vẫn nhớ bài nào
      if (sendRes.ok && sendRes.recipientId && (input.postId || captionSnippet)) {
        rememberFacebookAdReferral(sendRes.recipientId, {
          postId: input.postId,
          adTitle: captionSnippet || undefined,
          source: 'COMMENT_PRIVATE_REPLY',
        });
      }
    } catch (error: any) {
      logger.error('Error processing Facebook comment for private reply', {
        commentId,
        postId: input.postId,
        error: error?.response?.data || error?.message || String(error),
      });
    }
  });

  return sentOk;
}

// ── KHÓA TUẦN TỰ THEO TỪNG NGƯỜI GỬI (PER-SENDER MUTEX) ──
const senderLocks = new Map<string, Promise<void>>();

export function getActiveSenderLockCount(): number {
  return senderLocks.size;
}

/**
 * Bảo đảm mọi tác vụ AI của cùng 1 senderId chạy tuần tự, giải phóng khóa trong finally
 * và dọn sạch entry khỏi Map khi hàng đợi rỗng để tránh deadlock hoặc rò rỉ RAM.
 */
export function enqueueSenderTask(senderId: string, task: () => Promise<void>): Promise<void> {
  const previous = senderLocks.get(senderId) || Promise.resolve();

  const current = previous
    .catch(() => {})
    .then(() => task())
    .finally(() => {
      if (senderLocks.get(senderId) === current) {
        senderLocks.delete(senderId);
      }
    });

  senderLocks.set(senderId, current);
  return current;
}

// ── BỘ ĐỆM GOM CỤM TIN NHẮN (MESSAGE DEBOUNCE AGGREGATOR - 5 GIÂY) ──
interface PendingBufferItem {
  texts: string[];
  imageUrls: string[];
  firstReceivedAt: number;
  timer: NodeJS.Timeout;
}

const pendingBuffers: Map<string, PendingBufferItem> = new Map();
const DEBOUNCE_DELAY_MS = 5000;
const MAX_BUFFER_WAIT_MS = 8000;

function dispatchSenderTurn(senderId: string, combinedText: string, combinedImages: string[]): void {
  enqueueSenderTask(senderId, () =>
    processFacebookMessageWithAI(senderId, combinedText, combinedImages)
  ).catch((err) => {
    logger.error('Failed to process queued Facebook message with AI', {
      senderId,
      error: err?.message || String(err),
    });
  });
}

/**
 * Đưa tin nhắn / hình ảnh của khách vào hàng đợi gom tin nhắn 5 giây và chạy qua Per-Sender Mutex.
 */
export function enqueueFacebookMessage(
  senderId: string,
  text: string,
  imageUrls: string[] = [],
  immediate: boolean = false,
  referral?: FacebookAdReferralInput | null
): void {
  if (referral) {
    rememberFacebookAdReferral(senderId, referral);
  }

  // Nếu nhân viên Sales thật đang trực tiếp chăm sóc hội thoại này -> AI tự động nhường quyền
  if (isPausedForHumanSales(senderId)) {
    logger.info('Skipping Facebook AI enqueue because human sales is active on conversation', {
      senderId,
    });
    return;
  }

  sendFacebookTypingIndicator(senderId).catch(() => {});

  const cleanText = text?.trim() || '';

  if (immediate) {
    const existing = pendingBuffers.get(senderId);
    let combinedTexts: string[] = [];
    let combinedImages: string[] = [];

    if (existing) {
      clearTimeout(existing.timer);
      pendingBuffers.delete(senderId);
      combinedTexts = [...existing.texts];
      combinedImages = [...existing.imageUrls];
    }

    if (cleanText && !combinedTexts.includes(cleanText)) {
      combinedTexts.push(cleanText);
    }
    for (const url of imageUrls) {
      if (url && !combinedImages.includes(url)) {
        combinedImages.push(url);
      }
    }

    dispatchSenderTurn(senderId, combinedTexts.join('\n'), combinedImages);
    return;
  }

  const now = Date.now();
  const existing = pendingBuffers.get(senderId);

  if (existing) {
    if (cleanText && !existing.texts.includes(cleanText)) {
      existing.texts.push(cleanText);
    }
    for (const url of imageUrls) {
      if (url && !existing.imageUrls.includes(url)) {
        existing.imageUrls.push(url);
      }
    }
    clearTimeout(existing.timer);

    if (now - existing.firstReceivedAt >= MAX_BUFFER_WAIT_MS) {
      pendingBuffers.delete(senderId);
      const combinedText = existing.texts.join('\n');
      const combinedImages = existing.imageUrls;
      logger.info('Flushing Facebook message buffer (Max wait reached)', {
        senderId,
        textCount: existing.texts.length,
        imageCount: combinedImages.length,
      });
      dispatchSenderTurn(senderId, combinedText, combinedImages);
      return;
    }

    existing.timer = setTimeout(() => {
      pendingBuffers.delete(senderId);
      const combinedText = existing.texts.join('\n');
      const combinedImages = existing.imageUrls;
      logger.info('Flushing Facebook message buffer (Debounce timer elapsed)', {
        senderId,
        textCount: existing.texts.length,
        imageCount: combinedImages.length,
      });
      dispatchSenderTurn(senderId, combinedText, combinedImages);
    }, DEBOUNCE_DELAY_MS);
  } else {
    const item: PendingBufferItem = {
      texts: cleanText ? [cleanText] : [],
      imageUrls: imageUrls.filter(Boolean),
      firstReceivedAt: now,
      timer: setTimeout(() => {
        pendingBuffers.delete(senderId);
        const combinedText = item.texts.join('\n');
        const combinedImages = item.imageUrls;
        logger.info('Flushing Facebook message buffer (Initial timer elapsed)', {
          senderId,
          textCount: item.texts.length,
          imageCount: combinedImages.length,
        });
        dispatchSenderTurn(senderId, combinedText, combinedImages);
      }, DEBOUNCE_DELAY_MS),
    };
    pendingBuffers.set(senderId, item);
  }
}

/**
 * Xử lý tin nhắn và hình ảnh của khách bằng Agent 5 tầng thống nhất.
 */
export async function processFacebookMessageWithAI(
  senderId: string,
  userText: string,
  imageUrls: string[] = [],
  deps?: { httpGet?: typeof axios.get }
): Promise<void> {
  if (isPausedForHumanSales(senderId)) {
    return;
  }

  try {
    let enrichedMessage = (userText || '').trim();
    const finalImages = [...imageUrls];

    // Ghép ngữ cảnh bài Quảng cáo (nếu khách vừa bấm vào từ Click-to-Messenger Ad ở đầu phiên)
    const adCtx = senderAdContexts.get(senderId);
    if (adCtx && !adCtx.consumed && Date.now() - adCtx.savedAt <= AD_CONTEXT_TTL_MS) {
      adCtx.consumed = true;

      if (adCtx.postId && extractModelCodes(adCtx.summaryText).length === 0) {
        const fullPostText = await fetchFacebookPostCaption(
          adCtx.postId,
          adCtx.rawAdTitle,
          deps?.httpGet || axios.get
        );
        if (fullPostText) {
          const snippet = fullPostText.replace(/\s+/g, ' ').slice(0, 450);
          adCtx.summaryText = [
            adCtx.rawAdTitle,
            snippet,
            adCtx.adId ? `Ad ID: ${adCtx.adId}` : '',
          ]
            .filter(Boolean)
            .join(' | ');
        }
      }

      if (adCtx.summaryText) {
        enrichedMessage = `[Ngữ cảnh quảng cáo Fanpage: Khách bấm vào từ bài quảng cáo "${adCtx.summaryText}"]\n${enrichedMessage || 'Tôi muốn tư vấn trực tiếp về sản phẩm'}`;
      }
      // Nếu khách không gửi ảnh riêng mà bài quảng cáo có ảnh sản phẩm -> đính kèm để hỗ trợ nhận diện mẫu máy
      if (finalImages.length === 0 && adCtx.photoUrl) {
        finalImages.push(adCtx.photoUrl);
      }
    }

    const result = await runAgentTurn(
      {
        channel: 'FACEBOOK',
        sessionKey: `FB_${senderId}`,
        userName: `Khách FB (${senderId.slice(-4)})`,
        message: enrichedMessage,
        imageUrls: finalImages,
      },
      deps?.httpGet ? { httpGet: deps.httpGet } : undefined
    );

    if (result.skippedDisabled || !result.reply || isPausedForHumanSales(senderId)) {
      return;
    }

    const bubbles = result.replies?.length ? result.replies : [result.reply];
    const textSent = await sendFacebookReplies(senderId, bubbles);
    for (const url of textSent ? result.imageUrls || [] : []) {
      if (isPausedForHumanSales(senderId)) break;
      await sendFacebookImage(senderId, url);
    }
  } catch (error: any) {
    logger.error('Error processing message with Agent Orchestrator', {
      senderId,
      error: error?.response?.data || error?.message || String(error),
    });
    await sendFacebookReply(
      senderId,
      'Dạ Truliva đã ghi nhận thông tin từ anh/chị rồi ạ. Chuyên viên Truliva sẽ kiểm tra và phản hồi lại anh/chị ngay nhé!'
    );
  }
}
