import React, { useState, useEffect } from 'react';
import {
  X,
  UserPen,
  ShieldCheck,
  EyeOff,
  Loader2,
  AlertCircle,
  User,
  Phone,
  MapPin,
  FileText,
  Lock,
  History,
  Plus,
} from 'lucide-react';
import { fetchApi } from '../api/client';
import ProvinceSelect from './ProvinceSelect';
import { EcomPlatformAvatar, detectEcomPlatform } from './EcomPlatformAvatar';
import { formatOrderId } from '../utils/text';
import { normalizeProvince } from '../utils/provinces';

export function isMaskedText(val?: string | null): boolean {
  if (!val) return false;
  return String(val).includes('*');
}

export function isOrderCustomerOverridden(order: any): boolean {
  return Boolean(order?.shippingAddress?.manualCustomerOverride === true);
}

export function isOrderCustomerMasked(order: any): boolean {
  if (!order) return false;
  const sa = order.shippingAddress || {};
  if (!order.billFullName || !order.billPhoneNumber) return true;
  if (isMaskedText(order.billFullName) || isMaskedText(order.billPhoneNumber)) return true;
  if (
    isMaskedText(sa.full_address) ||
    isMaskedText(sa.address) ||
    isMaskedText(sa.marketplace_address) ||
    isMaskedText(sa.full_name) ||
    isMaskedText(sa.phone_number)
  ) {
    return true;
  }
  return false;
}

/**
 * Kiểm tra đơn có đủ điều kiện hiển thị nút "Ghi đè thông tin khách hàng bị che" hay không:
 * - Bắt buộc là đơn sàn TMĐT (Shopee, TikTok, Lazada, Tiki) có pancakeOrderId > 0
 * - Đang bị che dữ liệu khách hàng (chứa '*') HOẶC đã từng được ghi đè (để chỉnh sửa lại nếu cần)
 * - Tại Quản lý dịch vụ ('order_list'): chỉ áp dụng cho đơn eCom đã hoàn thành
 * - Tại Tra cứu lịch sử khách hàng ('customer_history'): áp dụng cho các đơn eCom bị che dữ liệu
 */
export function canOverrideMaskedEcomOrder(
  order: any,
  context: 'order_list' | 'customer_history'
): boolean {
  if (!order || !(Number(order.pancakeOrderId) > 0)) return false;
  if (!detectEcomPlatform(order.orderSource)) return false;
  if (context === 'order_list' && order.adminStatus !== 'hoàn thành') return false;
  return isOrderCustomerMasked(order) || isOrderCustomerOverridden(order);
}

interface MaskedCustomerOverrideModalProps {
  order: any;
  context: 'order_list' | 'customer_history';
  onClose: () => void;
  onSuccess: (updatedOrder: any) => void;
}

export const MaskedCustomerOverrideModal: React.FC<MaskedCustomerOverrideModalProps> = ({
  order,
  context,
  onClose,
  onSuccess,
}) => {
  const sa = order?.shippingAddress || {};
  const ecomPlatform = detectEcomPlatform(order?.orderSource);
  const alreadyOverridden = isOrderCustomerOverridden(order);

  const rawExistingName = order?.billFullName || order?.customer?.fullName || '';
  const rawExistingPhone = order?.billPhoneNumber || order?.customer?.phoneNumber || '';
  const rawExistingAddress = sa.full_address || sa.address || order?.customer?.fullAddress || '';
  const rawExistingProvince =
    normalizeProvince(sa.province_name || sa.province || order?.customer?.provinceName || '') ||
    sa.province_name ||
    sa.province ||
    '';

  const quickAreaSuffix = [
    sa.commune_name || sa.commnue_name,
    sa.district_name,
    rawExistingProvince,
  ]
    .filter((v) => v && !isMaskedText(v))
    .join(', ');

  const [customerName, setCustomerName] = useState(
    isMaskedText(rawExistingName) ? '' : rawExistingName
  );
  const [customerPhone, setCustomerPhone] = useState(
    isMaskedText(rawExistingPhone) ? '' : rawExistingPhone
  );
  const [province, setProvince] = useState(rawExistingProvince);
  const [address, setAddress] = useState(
    isMaskedText(rawExistingAddress) ? '' : rawExistingAddress
  );
  const [reason, setReason] = useState(sa.overriddenReason || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saving, onClose]);

  const handleAppendQuickArea = () => {
    if (!quickAreaSuffix) return;
    const trimmed = address.trim().replace(/,\s*$/, '');
    if (trimmed.toLowerCase().includes(quickAreaSuffix.toLowerCase())) return;
    setAddress(trimmed ? `${trimmed}, ${quickAreaSuffix}` : quickAreaSuffix);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanName = customerName.trim();
    const cleanPhone = customerPhone.replace(/[\s.\-()]/g, '').trim();
    const normalizedPhone = cleanPhone.startsWith('+84')
      ? `0${cleanPhone.slice(3)}`
      : cleanPhone.startsWith('84') && cleanPhone.length === 11
        ? `0${cleanPhone.slice(2)}`
        : cleanPhone;

    if (!cleanName || cleanName.length < 2) {
      setError('Vui lòng nhập họ tên khách hàng hợp lệ (tối thiểu 2 ký tự).');
      return;
    }
    if (cleanName.includes('*')) {
      setError('Họ tên khách hàng không được chứa ký tự che (*).');
      return;
    }
    if (!normalizedPhone || normalizedPhone.includes('*') || !/^0\d{9,10}$/.test(normalizedPhone)) {
      setError('Vui lòng nhập số điện thoại Việt Nam hợp lệ (10-11 số, bắt đầu bằng 0).');
      return;
    }
    if (address.trim().includes('*')) {
      setError('Địa chỉ không được chứa ký tự che (*).');
      return;
    }

    setSaving(true);
    try {
      const res = await fetchApi(`/orders/${order.id}/customer-override`, {
        method: 'PATCH',
        body: JSON.stringify({
          customerName: cleanName,
          customerPhone: normalizedPhone,
          address: address.trim(),
          province: province.trim(),
          reason: reason.trim(),
          context,
        }),
      });
      if (!res?.success || !res?.order) {
        throw new Error(res?.error || 'Không thể ghi đè thông tin khách hàng');
      }
      onSuccess(res.order);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Lỗi khi ghi đè thông tin khách hàng');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-3 sm:p-5"
      onClick={() => !saving && onClose()}
    >
      <div
        className="w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-slate-200/80 overflow-hidden flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Gradient Thương Hiệu Truliva */}
        <div className="relative bg-gradient-to-r from-[#1B3A6B] via-[#1E4480] to-[#2563EB] text-white px-5 sm:px-6 py-4 flex items-center justify-between gap-3 overflow-hidden shrink-0">
          <div className="pointer-events-none absolute -right-10 -top-10 w-36 h-36 rounded-full bg-[#00A3FF]/20 blur-2xl" />
          <div className="flex items-center gap-3.5 min-w-0 relative z-10">
            <div className="w-11 h-11 rounded-xl bg-white/95 shadow-sm flex items-center justify-center shrink-0 ring-2 ring-white/25">
              {ecomPlatform ? (
                <EcomPlatformAvatar platform={ecomPlatform.key} size={30} />
              ) : (
                <UserPen size={20} className="text-[#1B3A6B]" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-[15px] sm:text-base font-bold tracking-tight leading-snug truncate">
                {alreadyOverridden
                  ? 'Cập nhật lại thông tin khách eCom'
                  : 'Ghi đè thông tin khách bị sàn che'}
              </h3>
              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white/15 text-[11px] font-mono font-semibold text-white">
                  {formatOrderId(order.pancakeOrderId)}
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white/15 text-[11px] font-medium text-blue-50">
                  {order.orderSource || 'Sàn TMĐT'}
                </span>
                {order.adminStatus && (
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                      order.adminStatus === 'hoàn thành'
                        ? 'bg-emerald-400/20 text-emerald-100 border border-emerald-300/30'
                        : 'bg-amber-400/20 text-amber-100 border border-amber-300/30'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        order.adminStatus === 'hoàn thành' ? 'bg-emerald-300' : 'bg-amber-300'
                      }`}
                    />
                    {order.adminStatus}
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => !saving && onClose()}
            className="relative z-10 w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 text-white/90 hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
            aria-label="Đóng"
          >
            <X size={17} />
          </button>
        </div>

        {/* Nội dung biểu mẫu */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 sm:p-6 space-y-5 overflow-y-auto flex-1">
            {/* Thẻ đối chiếu dữ liệu hiện tại trên đơn */}
            <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  Dữ liệu hiện tại trên đơn
                </span>
                {alreadyOverridden ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <ShieldCheck size={12} />
                    Đã ghi đè nội bộ
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                    <EyeOff size={12} />
                    Đang bị sàn che
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className="flex items-center gap-2 bg-white rounded-xl px-3 py-2 border border-slate-200/70">
                  <User size={14} className="text-slate-400 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] text-slate-400 font-medium">Họ tên</div>
                    <div
                      className={`truncate font-semibold mt-0.5 ${
                        isMaskedText(rawExistingName)
                          ? 'text-amber-800 bg-amber-100/80 px-1.5 py-0.2 rounded font-mono inline-block'
                          : 'text-slate-800'
                      }`}
                    >
                      {rawExistingName || 'Chưa có'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 bg-white rounded-xl px-3 py-2 border border-slate-200/70">
                  <Phone size={14} className="text-slate-400 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] text-slate-400 font-medium">Số điện thoại</div>
                    <div
                      className={`truncate font-semibold font-mono mt-0.5 ${
                        isMaskedText(rawExistingPhone)
                          ? 'text-amber-800 bg-amber-100/80 px-1.5 py-0.2 rounded inline-block'
                          : 'text-slate-800'
                      }`}
                    >
                      {rawExistingPhone || 'Chưa có'}
                    </div>
                  </div>
                </div>
              </div>

              {rawExistingAddress && (
                <div className="flex items-start gap-2 bg-white rounded-xl px-3 py-2 border border-slate-200/70 text-xs">
                  <MapPin size={14} className="text-slate-400 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] text-slate-400 font-medium">Địa chỉ</div>
                    <div
                      className={`mt-0.5 leading-relaxed ${
                        isMaskedText(rawExistingAddress)
                          ? 'text-amber-800 font-medium'
                          : 'text-slate-700 font-medium'
                      }`}
                    >
                      {rawExistingAddress}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {error && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-700 font-medium flex items-start gap-2">
                <AlertCircle size={15} className="shrink-0 mt-0.5 text-rose-500" />
                <span>{error}</span>
              </div>
            )}

            {/* Nhập thông tin khách hàng thật */}
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <span className="w-1 h-4 rounded-full bg-[#2563EB]" />
                <span className="text-xs font-bold text-[#1B3A6B] uppercase tracking-wider">
                  Thông tin khách hàng thật để ghi đè
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                    Họ tên khách hàng <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <User
                      size={15}
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                    />
                    <input
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="VD: Nguyễn Văn An"
                      className={`w-full pl-9 pr-3.5 py-2.5 text-sm bg-white border rounded-xl text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-4 transition-all ${
                        customerName.includes('*')
                          ? 'border-rose-300 focus:border-rose-500 focus:ring-rose-500/15'
                          : 'border-slate-200 focus:border-[#2563EB] focus:ring-[#2563EB]/10'
                      }`}
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                    Số điện thoại <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <Phone
                      size={15}
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                    />
                    <input
                      type="tel"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="VD: 0912345678"
                      className={`w-full pl-9 pr-3.5 py-2.5 text-sm font-mono bg-white border rounded-xl text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-4 transition-all ${
                        customerPhone.includes('*')
                          ? 'border-rose-300 focus:border-rose-500 focus:ring-rose-500/15'
                          : 'border-slate-200 focus:border-[#2563EB] focus:ring-[#2563EB]/10'
                      }`}
                      required
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                  Tỉnh / Thành phố
                </label>
                <ProvinceSelect
                  value={province}
                  onChange={(val) => setProvince(val)}
                  placeholder="Chọn hoặc gõ Tỉnh/Thành phố..."
                />
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    Địa chỉ chi tiết
                  </label>
                  {quickAreaSuffix && (
                    <button
                      type="button"
                      onClick={handleAppendQuickArea}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold text-[#2563EB] bg-blue-50 hover:bg-blue-100 border border-blue-200/70 transition-colors cursor-pointer"
                      title="Ghép nhanh khu vực Phường/Xã/Tỉnh từ đơn gốc"
                    >
                      <Plus size={11} />
                      <span>Ghép: {quickAreaSuffix}</span>
                    </button>
                  )}
                </div>
                <div className="relative">
                  <MapPin
                    size={15}
                    className="absolute left-3.5 top-3 text-slate-400 pointer-events-none"
                  />
                  <textarea
                    rows={2}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder={
                      quickAreaSuffix
                        ? `Nhập số nhà, tên đường (${quickAreaSuffix})...`
                        : 'Nhập số nhà, tên đường, phường/xã...'
                    }
                    className={`w-full pl-9 pr-3.5 py-2.5 text-sm bg-white border rounded-xl text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-4 transition-all resize-none ${
                      address.includes('*')
                        ? 'border-rose-300 focus:border-rose-500 focus:ring-rose-500/15'
                        : 'border-slate-200 focus:border-[#2563EB] focus:ring-[#2563EB]/10'
                    }`}
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                  Nguồn đối chiếu / Ghi chú (tuỳ chọn)
                </label>
                <div className="relative">
                  <FileText
                    size={15}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  />
                  <input
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="VD: Đối chiếu từ phiếu lắp đặt KTV / Khách gọi Hotline"
                    className="w-full pl-9 pr-3.5 py-2.5 text-sm bg-white border border-slate-200 rounded-xl text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-4 focus:ring-[#2563EB]/10 focus:border-[#2563EB] transition-all"
                  />
                </div>
              </div>
            </div>

            {/* 3 Cam kết bảo vệ dữ liệu dạng pill hiện đại */}
            <div className="flex flex-wrap gap-2 pt-1">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 text-[11px] font-medium">
                <Lock size={12} className="text-[#1B3A6B]" />
                Chỉ lưu nội bộ, không đẩy lên POS
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 text-[#1B3A6B] text-[11px] font-medium">
                <ShieldCheck size={12} className="text-[#2563EB]" />
                Chống POS ghi đè lại dấu *
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 text-[11px] font-medium">
                <History size={12} className="text-slate-500" />
                Tự động ghi Audit Log
              </span>
            </div>
          </div>

          {/* Footer chuẩn UI Design System */}
          <div className="px-5 sm:px-6 py-3.5 bg-slate-50/90 border-t border-slate-200/70 flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 h-11 text-sm font-semibold text-slate-600 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors cursor-pointer"
            >
              Hủy bỏ
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 h-11 text-sm font-semibold text-white bg-gradient-to-r from-[#1B3A6B] to-[#2563EB] hover:from-[#16305a] hover:to-[#1d4ed8] disabled:opacity-60 rounded-xl shadow-md shadow-blue-900/15 transition-all active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer"
            >
              {saving ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>Đang lưu...</span>
                </>
              ) : (
                <>
                  <ShieldCheck size={16} />
                  <span>{alreadyOverridden ? 'Cập nhật thông tin' : 'Lưu ghi đè dữ liệu'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default MaskedCustomerOverrideModal;
