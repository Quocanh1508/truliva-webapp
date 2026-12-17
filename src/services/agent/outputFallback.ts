import { OFFICIAL_TRULIVA_HOTLINE } from './promptBuilder';
import { AgentIntent } from './types';

const LEAKED_SECTION_MARKERS = [
  /\[SYSTEM_INSTRUCTION\][\s\S]*$/i,
  /BẢNG GIÁ & DANH MỤC SẢN PHẨM TRULIVA CHÍNH THỨC:[\s\S]*$/i,
  /TÀI LIỆU CHÍNH HÃNG TRULIVA TRA CỨU ĐƯỢC \(HYBRID RAG\):[\s\S]*$/i,
];

const REPETITIVE_GREETING_RE =
  /^Dạ\s+Truliva\s+(?:Pure\s+Vita\s+)?xin\s+chào\s+(?:anh\/chị|anh\s+chị|bạn|quý\s+khách)[!,. ]*\s*/i;

/**
 * Hậu kiểm câu trả lời LLM: lọc rò rỉ marker hệ thống và bỏ lời chào lặp ở lượt > 1.
 */
const IMAGE_STAGE_DIRECTION_RE = /[*_]*[\[(][^\])\n]{0,40}(?:gửi|đính\s*kèm|ảnh|hình)[^\])\n]{0,80}(?:ảnh|hình|catalog)[^\])\n]{0,80}[\])][*_]*/giu;

export function sanitizeAgentOutput(rawReply: string, turnCount: number): string {
  let clean = (rawReply || '').trim();
  if (!clean) return '';

  for (const marker of LEAKED_SECTION_MARKERS) {
    clean = clean.replace(marker, '').trim();
  }
  // Gemini hay chèn dòng mô tả hành động kiểu "[Gửi ảnh catalog ...]" / "(Truliva gửi hình ảnh ...)": ảnh thật đã gửi riêng
  clean = clean.replace(IMAGE_STAGE_DIRECTION_RE, ' ').replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+/gm, '').trim();

  if (turnCount > 0) {
    const stripped = clean.replace(REPETITIVE_GREETING_RE, '').trim();
    if (stripped.length >= 12) {
      clean = stripped.charAt(0).toUpperCase() + stripped.slice(1);
    }
  }

  return stripMarkdown(clean).trim();
}

/**
 * Bỏ markdown (**đậm**, *nghiêng*, `code`, # tiêu đề, gạch đầu dòng *) để tránh lộ dấu * trên Facebook Messenger / TikTok / Playground.
 */
export function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*\*([^*]+?)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+?)\*\*/g, '$1')
    .replace(/__([^_]+?)__/g, '$1')
    .replace(/`([^`\n]+?)`/g, '$1')
    .replace(/^(\s*)[*+]\s+/gm, '$1- ')
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/gm, '$1$2')
    .replace(/(^|\|\|\|\s*)#{1,6}\s+/gm, '$1')
    .replace(/\*\*/g, '');
}

const MESSAGE_SPLIT_DELIMITER_RE = /\s*\|\|\|\s*/;

/**
 * Tách một đoạn văn thành danh sách các câu tiếng Việt an toàn
 * (không cắt nhầm giá tiền 12.900.000, số thập phân 1.5L, danh sách 1. 2., URL hay TP.HCM).
 */
function splitVietnameseSentences(paragraph: string): string[] {
  const trimmed = paragraph.trim();
  if (!trimmed) return [];

  // Thay tạm các chuỗi chứa dấu chấm không phải kết câu bằng placeholder
  const protectedTokens: string[] = [];
  const protect = (match: string): string => {
    const idx = protectedTokens.push(match) - 1;
    return `__PT${idx}__`;
  };

  let masked = trimmed
    .replace(/https?:\/\/\S+/gi, protect)
    .replace(/\b(?:TP|Q|P|TT|TX|Mr|Mrs|Ms|Dr|St|v\d+)\.[A-Za-zÀ-ỹ0-9]+/g, protect)
    .replace(/\d+(?:\.\d+)+/g, protect)
    .replace(/(^|\n)\s*\d+\.\s+/g, protect);

  // Tách sau dấu . ! ? (kể cả dấu ngoặc đóng theo sau) khi tiếp theo là khoảng trắng + chữ hoa/emoji/ký tự mở câu
  const rawParts = masked
    .split(/(?<=[.!?…][)"'”’]?)\s+(?=[A-ZÀ-Ỹ0-9"“'(]|[\u{1F300}-\u{1FAFF}])/u)
    .map((part) => part.trim())
    .filter(Boolean);

  return rawParts.map((part) =>
    part.replace(/__PT(\d+)__/g, (_, idx) => protectedTokens[Number(idx)] ?? '')
  );
}

/**
 * Gộp các khối quá ngắn (vd. dòng tiêu đề kết thúc bằng ":" như "Điểm nổi bật:") vào khối kế tiếp.
 */
function mergeOrphanHeaders(chunks: string[]): string[] {
  const merged: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const curr = chunks[i].trim();
    if (!curr) continue;
    const isHeader = curr.endsWith(':') && curr.length <= 90 && i + 1 < chunks.length;
    if (isHeader) {
      chunks[i + 1] = `${curr}\n${chunks[i + 1].trim()}`;
      continue;
    }
    merged.push(curr);
  }
  return merged;
}

/**
 * Tách một khối văn bản dài (> maxChars) hoặc gồm nhiều đoạn cách dòng trống thành các bong bóng câu ngắn tự nhiên.
 */
function splitLongBlockIntoBubbles(block: string, targetChars: number): string[] {
  const clean = block.trim();
  if (!clean) return [];

  // Nếu có nhiều đoạn cách dòng trống -> ưu tiên tách theo đoạn (kể cả khi tổng < targetChars)
  const paragraphs = mergeOrphanHeaders(clean.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean));
  if (paragraphs.length > 1) {
    const expanded: string[] = [];
    for (const p of paragraphs) {
      if (p.length > targetChars * 1.4 && !/^[-•*]\s/m.test(p)) {
        expanded.push(...splitLongBlockIntoBubbles(p, targetChars));
      } else {
        expanded.push(p);
      }
    }
    return expanded;
  }

  if (clean.length <= targetChars) return [clean];

  // Nếu là danh sách bullet nhiều dòng mà dòng đầu là câu mở và dòng cuối là câu hỏi -> tách nhẹ
  const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 3) {
    const lastLine = lines[lines.length - 1];
    const isLastLineQuestion = lastLine.endsWith('?') && !/^[-•*\d]/.test(lastLine);
    if (isLastLineQuestion) {
      const body = lines.slice(0, -1).join('\n').trim();
      if (body.length >= 40) {
        return [body, lastLine];
      }
    }
    return [clean];
  }

  // Tách theo câu tiếng Việt tự nhiên
  const sentences = splitVietnameseSentences(clean);
  if (sentences.length <= 1) return [clean];

  const bubbles: string[] = [];
  let current = '';

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    const isLast = i === sentences.length - 1;
    const isClosingQuestion = isLast && sentence.endsWith('?') && current.length >= 50;

    if (isClosingQuestion) {
      if (current) bubbles.push(current);
      bubbles.push(sentence);
      current = '';
      continue;
    }

    if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= targetChars) {
      current = `${current} ${sentence}`;
    } else {
      bubbles.push(current);
      current = sentence;
    }
  }
  if (current) bubbles.push(current);

  return bubbles;
}

/**
 * Giới hạn tối đa số bong bóng tin nhắn (mặc định 4) để tránh spam khách.
 * Ưu tiên giữ riêng câu hỏi chốt ở bong bóng cuối nếu có.
 */
function capMessageCount(bubbles: string[], maxMessages: number): string[] {
  if (bubbles.length <= maxMessages) return bubbles;

  const result = [...bubbles];
  while (result.length > maxMessages) {
    // Gộp 2 bong bóng gần cuối (tránh nuốt mất câu hỏi chốt ở vị trí cuối cùng nếu có thể)
    const lastIsQuestion = result[result.length - 1].endsWith('?');
    const mergeIdx = lastIsQuestion && result.length >= 3 ? result.length - 3 : result.length - 2;
    result[mergeIdx] = `${result[mergeIdx]}\n${result[mergeIdx + 1]}`;
    result.splice(mergeIdx + 1, 1);
  }
  return result;
}

/**
 * Tách câu trả lời của AI thành nhiều bong bóng tin nhắn ngắn gọn như nhân viên Sales nhắn chat thật.
 * - Ưu tiên dấu phân cách `|||` do LLM sinh ra theo prompt.
 * - Fallback tự tách thông minh theo đoạn/câu nếu LLM lỡ trả về 1 cục dài.
 */
export function splitAgentReplyIntoMessages(
  rawReply: string,
  options?: { maxMessages?: number; targetCharsPerMessage?: number }
): string[] {
  const maxMessages = Math.max(1, options?.maxMessages ?? 3);
  const targetChars = Math.max(80, options?.targetCharsPerMessage ?? 200);

  const clean = (rawReply || '').trim();
  if (!clean) return [];

  let bubbles: string[];

  if (clean.includes('|||')) {
    const explicitParts = mergeOrphanHeaders(
      clean
        .split(MESSAGE_SPLIT_DELIMITER_RE)
        .map((part) => part.replace(/\|\|\|/g, '').trim())
        .filter(Boolean)
    );
    bubbles = explicitParts.flatMap((part) =>
      part.length > targetChars * 1.6 ? splitLongBlockIntoBubbles(part, targetChars) : [part]
    );
  } else if (clean.length <= 165 && !/\n\s*\n/.test(clean)) {
    bubbles = [clean];
  } else {
    bubbles = splitLongBlockIntoBubbles(clean, targetChars);
  }

  const cleaned = bubbles
    .map((b) => b.replace(/\s*\|\|\|\s*/g, ' ').trim())
    .filter(Boolean);

  return capMessageCount(cleaned, maxMessages);
}

/**
 * Sinh phản hồi dự phòng lịch sự theo ngữ cảnh Intent (không bao giờ trả rỗng hoặc 500).
 */
export function buildFallbackReply(params: {
  intent: AgentIntent;
  reason?: string;
  hotline?: string;
}): string {
  const hotline = params.hotline || OFFICIAL_TRULIVA_HOTLINE;

  if (params.intent === 'INJECTION_BLOCKED') {
    return 'Dạ em là Trợ lý AI tư vấn máy lọc nước và dịch vụ chăm sóc khách hàng của Truliva. Anh/chị cần tư vấn dòng máy, giá bán hay hỗ trợ bảo hành có thể nhắn thông tin để em hỗ trợ ngay nhé!';
  }

  if (params.intent === 'TROUBLESHOOT_URGENT') {
    return `Dạ với sự cố kỹ thuật khẩn cấp trên máy lọc nước, anh/chị vui lòng tạm khóa van nước cấp đầu vào và ngắt nguồn điện của máy để đảm bảo an toàn, sau đó liên hệ ngay Hotline kỹ thuật Truliva ${hotline} để được điều phối kỹ thuật viên hỗ trợ sớm nhất ạ!`;
  }

  return 'Dạ Truliva đã ghi nhận câu hỏi của anh/chị. Hiện kết nối tra cứu tự động đang bận trong giây lát, anh/chị vui lòng nhắn lại sau ít phút hoặc để lại Số điện thoại để chuyên viên Truliva tư vấn chi tiết ngay nhé!';
}
