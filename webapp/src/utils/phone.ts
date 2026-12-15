/**
 * Chuẩn hóa số điện thoại Việt Nam về định dạng 10 chữ số (bắt đầu bằng 0).
 * Hỗ trợ các định dạng phổ biến: +84384779779, 84384779779, +840384779779, 0384 779 779, 0384.779.779
 */
export function normalizePhone(phone: string | null | undefined): string {
  if (!phone) return '';
  let cleaned = String(phone).replace(/[^0-9]/g, '');
  if (cleaned.startsWith('840') && cleaned.length === 12) {
    cleaned = '0' + cleaned.substring(3);
  } else if (cleaned.startsWith('84') && cleaned.length === 11) {
    cleaned = '0' + cleaned.substring(2);
  }
  return cleaned;
}

/**
 * Chuẩn hóa giá trị khi người dùng nhập/dán vào ô input SĐT.
 * Cho phép dán +84... hoặc gõ 84... và tự chuyển sang 0... (tối đa 10 số khi bắt đầu bằng 0).
 */
export function formatPhoneInput(raw: string): string {
  const normalized = normalizePhone(raw);
  if (normalized.startsWith('0')) {
    return normalized.slice(0, 10);
  }
  return normalized.slice(0, 11);
}

/**
 * Utility kiểm tra định dạng Số điện thoại Việt Nam chuẩn 10 chữ số tự nhiên.
 * Tự động chuẩn hóa các đầu số +84 / 84 và dấu phân cách trước khi kiểm tra.
 */
export function isValidPhone(phone: string | null | undefined, allowEmpty = false): boolean {
  if (!phone || !phone.trim()) {
    return allowEmpty;
  }
  const cleaned = normalizePhone(phone);
  return /^\d{10}$/.test(cleaned);
}

export const PHONE_ERROR_MSG = 'Số điện thoại không hợp lệ. Vui lòng nhập đúng 10 chữ số tự nhiên liền kề (ví dụ: 0912345678).';
