import { extractModelCodes } from './memoryManager';
import { AgentIntent, ToolName } from './types';

// Khách hay gõ số trần "máy 5840": chỉ nhận khi đứng sau từ chỉ máy để không nhầm giá (5.840.000), năm, SĐT
const BARE_MODEL_NUMBER_RE =
  /(?:^|[^\p{L}\p{N}])(?:máy|may|mã|ma|mẫu|mau|dòng|dong|model|loại|loai|con)(?:\s+lọc\s+nước|\s+loc\s+nuoc)?\s+(\d{4,6})(?![\d.,]*\d)/giu;

/** Mã có tiền tố (UR5840) + số trần sau "máy/mã/mẫu…" (5840) chưa nằm trong mã có tiền tố */
export function detectModelsInText(text: string): string[] {
  const codes = extractModelCodes(text);
  for (const [, digits] of (text || '').matchAll(BARE_MODEL_NUMBER_RE)) {
    if (!codes.some((c) => c.includes(digits))) codes.push(digits);
  }
  return codes;
}

export interface RoutePlan {
  intent: AgentIntent;
  detectedModels: string[];
  primaryModel: string;
  toolsToRun: ToolName[];
  ragQuery: string;
  allowHotlineEscalation: boolean;
  includeAlternatives?: boolean;
  isHesitationAfterQuote?: boolean;
}

// Sử dụng ranh giới Unicode thay cho \b vì \b trong JS không nhận diện đúng ký tự có dấu tiếng Việt
const INQUIRY_DOMAIN_KEYWORD_RE =
  /(?:^|[^\p{L}\p{N}])(giá|gia|bao\s*nhiêu|bao\s*nhieu|bn|bnhiu|ib|thông\s*số|thong\s*so|kích\s*thước|kich\s*thuoc|công\s*suất|cong\s*suat|bảo\s*hành|bao\s*hanh|kích\s*hoạt|kich\s*hoat|serial|lõi|loi|màng|ro|thay|sửa|sua|lỗi|rò|chảy|xì|kêu|hỏng|tư\s*vấn|tu\s*van|hỏi|cho\s*xin|mua|đặt|combo|khuyến\s*mãi|khuyen\s*mai|ưu\s*đãi|uu\s*dai|voucher|giảm|giam|đổi|trả|trả\s*góp|tra\s*gop|địa\s*chỉ|dia\s*chi|showroom|cửa\s*hàng|cua\s*hang|tỉnh|tinh|khoan\s*đá|khoan\s*da|âm\s*tủ|am\s*tu|treo\s*tường|treo\s*tuong|để\s*bàn|de\s*ban|nóng|nong|lạnh|lanh|uống|uong|đun|dun|nấu|nau|giếng|gieng|phèn|phen|khoáng|khoang|tốn\s*điện|ton\s*dien|ổ\s*điện|o\s*dien|trừa|trua|chừa|chua|thu\s*cũ|thu\s*cu|đắt|dat|mắc|mac|rẻ|re|tài\s*chính|tai\s*chinh|tham\s*khảo|tham\s*khao|hotline|tổng\s*đài|số\s*điện\s*thoại|liên\s*hệ|lien\s*he|còn\s*hàng|máy|may|vòi|voi|bơm|tds|wifi|iot|lắp|lap)(?=$|[^\p{L}\p{N}])/iu;

const PURE_GREETING_PHRASE_RE =
  /^(?:xin\s+chào|xin\s+chao|chào|chao|alo|hi|hello|hey|cảm\s+ơn|cám\s+ơn|cam\s+on|thanks|thank\s+you|tks|ok|oki|oke|okay|dạ|da|vâng|vang|ừ|tuyệt|tốt\s+quá|bye|tạm\s+biệt|shop|ad|admin|truliva|em|anh|chị|chi|bạn|ban|ơi|oi|nhé|nhe|nha|ạ|a|rồi|roi|\s)+$/iu;

const POLITE_THANKS_HESITATION_RE =
  /(?:cảm\s*ơn|cám\s*ơn|cam\s*on|thanks|thank\s*you|tks|tham\s*khảo|tham\s*khao|quá\s*tài\s*chính|qua\s*tai\s*chinh|tài\s*chính|tai\s*chinh|đắt|dat\s*qua|mắc|mac\s*qua|cao\s*quá|cao\s*qua)/iu;

const ALTERNATIVE_OR_COMPARISON_RE =
  /(?:tham\s*khảo|tham\s*khao|tài\s*chính|tai\s*chinh|đắt|dat\s*qua|mắc|mac\s*qua|cao\s*quá|cao\s*qua|rẻ\s*hơn|re\s*hon|tiết\s*kiệm|tiet\s*kiem|ít\s*người|it\s*nguoi|ít\s*thành\s*viên|it\s*thanh\s*vien|[1-4]\s*(?:người|nguoi|thành\s*viên|thanh\s*vien)|mẫu\s*khác|mau\s*khac|loại\s*khác|loai\s*khac|dòng\s*khác|dong\s*khac|mẫu\s*nào|mau\s*nao|loại\s*nào|loai\s*nao|dòng\s*nào|dong\s*nao|so\s*sánh|so\s*sanh|khác\s*nhau|khac\s*nhau)/iu;

const URGENT_TROUBLESHOOT_RE =
  /(?:rò\s*(?:rỉ|nước)|chảy\s*nước|xì\s*nước|chập\s*điện|mùi\s*khét|bốc\s*khói|kêu\s*to|không\s*ra\s*nước|báo\s*lỗi|mã\s*lỗi|sửa\s*gấp|cần\s*thợ)/iu;

const WARRANTY_CONTACT_RE =
  /(?:bảo\s*hành|kích\s*hoạt|serial|đổi\s*trả|địa\s*chỉ|hotline|tổng\s*đài|giờ\s*làm\s*việc|liên\s*hệ)/iu;

const PRICE_SPEC_RE =
  /(?:giá|bao\s*nhiêu|thông\s*số|kích\s*thước|công\s*suất|mua|đặt|combo|ưu\s*đãi|lõi|màng|vòi)/iu;

function isPureGreetingOrChitchat(cleanText: string, imageCount: number, detectedModels: string[]): boolean {
  if (imageCount > 0) return false;
  if (!cleanText || cleanText.length > 40) return false;
  if (/[?？]/.test(cleanText)) return false;
  if (detectedModels.length > 0) return false;
  if (INQUIRY_DOMAIN_KEYWORD_RE.test(cleanText)) return false;

  const strippedPunctuation = cleanText
    .replace(/[!.,~…:;'"()\[\]{}\-_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!strippedPunctuation) return false;
  return PURE_GREETING_PHRASE_RE.test(strippedPunctuation);
}

/**
 * Phân loại ý định & lập kế hoạch công cụ tối thiểu cho lượt hội thoại.
 */
export function routeIntent(params: {
  text: string;
  imageCount: number;
  activeModels: string[];
  blocked?: boolean;
}): RoutePlan {
  const cleanText = (params.text || '').trim();
  const detectedModels = detectModelsInText(cleanText);
  const primaryModel =
    detectedModels[detectedModels.length - 1] ||
    params.activeModels[params.activeModels.length - 1] ||
    '';

  if (params.blocked) {
    return {
      intent: 'INJECTION_BLOCKED',
      detectedModels,
      primaryModel,
      toolsToRun: [],
      ragQuery: '',
      allowHotlineEscalation: false,
    };
  }

  // Khi khách đã đang xem một model (activeModels > 0) mà chỉ đáp "Chị cảm ơn em" / "Cảm ơn shop",
  // đó thường là tín hiệu ngợp giá/chần chừ trên thực tế Pancake -> mở bảng giá các mẫu tiết kiệm để gợi ý khéo
  const isHesitationAfterQuote =
    params.activeModels.length > 0 &&
    detectedModels.length === 0 &&
    params.imageCount === 0 &&
    cleanText.length <= 80 &&
    POLITE_THANKS_HESITATION_RE.test(cleanText);

  if (!isHesitationAfterQuote && isPureGreetingOrChitchat(cleanText, params.imageCount, detectedModels)) {
    return {
      intent: 'GREETING_CHITCHAT',
      detectedModels,
      primaryModel,
      toolsToRun: [],
      ragQuery: '',
      allowHotlineEscalation: false,
    };
  }

  const includeAlternatives =
    isHesitationAfterQuote || ALTERNATIVE_OR_COMPARISON_RE.test(cleanText);

  let ragQuery = cleanText;
  if (!ragQuery && params.imageCount > 0) {
    ragQuery = primaryModel
      ? `${primaryModel} thông số giá bán bảo hành`
      : 'Máy lọc nước Truliva bảng giá thông số';
  } else if (primaryModel && !ragQuery.toUpperCase().includes(primaryModel)) {
    ragQuery = `${primaryModel} ${ragQuery}`;
  }

  if (params.imageCount > 0) {
    return {
      intent: 'VISUAL_INQUIRY',
      detectedModels,
      primaryModel,
      toolsToRun: ['lookup_catalog', 'search_rag', 'match_faq'],
      ragQuery,
      allowHotlineEscalation: URGENT_TROUBLESHOOT_RE.test(cleanText),
    };
  }

  if (URGENT_TROUBLESHOOT_RE.test(cleanText)) {
    return {
      intent: 'TROUBLESHOOT_URGENT',
      detectedModels,
      primaryModel,
      toolsToRun: ['search_rag', 'match_faq', 'lookup_catalog'],
      ragQuery,
      allowHotlineEscalation: true,
    };
  }

  if (WARRANTY_CONTACT_RE.test(cleanText) && !PRICE_SPEC_RE.test(cleanText)) {
    return {
      intent: 'WARRANTY_POLICY_CONTACT',
      detectedModels,
      primaryModel,
      toolsToRun: ['match_faq', 'search_rag', 'lookup_catalog'],
      ragQuery,
      allowHotlineEscalation: false,
    };
  }

  if (PRICE_SPEC_RE.test(cleanText) || detectedModels.length > 0) {
    return {
      intent: 'PRODUCT_PRICE_SPEC',
      detectedModels,
      primaryModel,
      toolsToRun: ['lookup_catalog', 'search_rag', 'match_faq'],
      ragQuery,
      allowHotlineEscalation: false,
      includeAlternatives,
      isHesitationAfterQuote,
    };
  }

  return {
    intent: 'GENERAL_INQUIRY',
    detectedModels,
    primaryModel,
    toolsToRun: ['lookup_catalog', 'search_rag', 'match_faq'],
    ragQuery,
    allowHotlineEscalation: false,
    includeAlternatives,
    isHesitationAfterQuote,
  };
}
