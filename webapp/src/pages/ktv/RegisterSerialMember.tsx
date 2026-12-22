import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Html5Qrcode } from 'html5-qrcode';
import {
  Users,
  Camera,
  X,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Wifi,
  WifiOff,
  Clock,
  ChevronLeft,
  History,
  UserPlus,
  Smartphone,
  Phone,
  Search,
} from 'lucide-react';
import { fetchApi } from '../../api/client';
import { formatPhoneInput, normalizePhone, isValidPhone } from '../../utils/phone';
import { useAuth } from '../../context/AuthContext';

interface RegisterResult {
  message: string;
  serial: {
    id: string;
    serialNumber: string;
    model: string;
    memberCount: number;
    maxMembers: number;
    hasIotDevice: boolean;
    isIotOnline: boolean;
    iotLastSeenAt: string | null;
  };
  member: {
    id: string;
    phone: string;
    createdAt: string;
  };
}

interface HistoryRecord {
  id: string;
  serialId: string;
  serialNumber: string;
  memberPhone: string;
  ownerPhoneMasked: string;
  note: string | null;
  addedByRole: string | null;
  addedByName: string;
  matchedOrderId: string | null;
  createdAt: string;
}

interface LookupSerialInfo {
  id: string;
  serialNumber: string;
  model: string;
  status: string;
  activationDate: string | null;
  ownerName: string | null;
  ownerPhone: string | null;
  memberCount: number;
  maxMembers: number;
  hasIotDevice: boolean;
  isIotOnline: boolean;
  isAssignedToMe: boolean;
}

const formatSerialDisplay = (value: string): string => {
  const clean = value.replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 30).toUpperCase();
  if (clean.includes('-') || clean.includes('_')) return clean;
  if (clean.length <= 15) {
    let formatted = '';
    if (clean.length > 0) formatted += clean.substring(0, 4);
    if (clean.length > 4) formatted += ' ' + clean.substring(4, 7);
    if (clean.length > 7) formatted += ' ' + clean.substring(7, 10);
    if (clean.length > 10) formatted += ' ' + clean.substring(10, 15);
    return formatted.trim();
  }
  return (clean.match(/.{1,4}/g) || []).join(' ');
};

const formatPhoneNice = (p: string): string => {
  const clean = normalizePhone(p);
  return clean.length === 10 ? `${clean.slice(0, 4)} ${clean.slice(4, 7)} ${clean.slice(7)}` : clean;
};

export interface RegisterSerialMemberProps {
  embedded?: boolean;
  prefillSerial?: string;
  prefillOwnerPhone?: string;
}

export default function RegisterSerialMember({
  embedded = false,
  prefillSerial,
  prefillOwnerPhone,
}: RegisterSerialMemberProps = {}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const isKtv = user?.role === 'KTV';

  const initialSerial = prefillSerial ?? searchParams.get('serial') ?? '';
  const initialOwnerPhone = prefillOwnerPhone ?? searchParams.get('ownerPhone') ?? '';
  const initialOrderId = searchParams.get('orderId') || '';

  const [serialNumber, setSerialNumber] = useState(() => (initialSerial ? formatSerialDisplay(initialSerial) : ''));
  const [ownerPhone, setOwnerPhone] = useState(() => (initialOwnerPhone ? formatPhoneInput(initialOwnerPhone) : ''));
  const [ownerPhoneTouched, setOwnerPhoneTouched] = useState(() => Boolean(initialOwnerPhone));
  const [memberPhone, setMemberPhone] = useState('');
  const [note, setNote] = useState('');
  const [ownerConfirmed, setOwnerConfirmed] = useState(false);

  const [showScanner, setShowScanner] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RegisterResult | null>(null);

  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);

  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupInfo, setLookupInfo] = useState<LookupSerialInfo | null>(null);
  const [lookupNotFound, setLookupNotFound] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const lookupTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lookupSeqRef = useRef(0);

  const lookupSerial = async (rawValue: string) => {
    const clean = rawValue.replace(/\s+/g, '').trim().toUpperCase();
    if (clean.length < 8) {
      setLookupInfo(null);
      setLookupNotFound(false);
      setLookupError(null);
      return;
    }

    const seq = ++lookupSeqRef.current;
    setLookupLoading(true);
    setLookupNotFound(false);
    setLookupError(null);
    try {
      const params = new URLSearchParams({ serialNumber: clean });
      if (initialOrderId) params.set('orderId', initialOrderId);
      const res = await fetchApi(`/serials/members/lookup?${params.toString()}`);
      if (seq !== lookupSeqRef.current) return;

      if (res && res.exists && res.serial) {
        const info = res.serial as LookupSerialInfo;
        setLookupInfo(info);
        setLookupNotFound(false);
        if (info.ownerPhone) {
          setOwnerPhone((prev) => (!prev.trim() || !ownerPhoneTouched ? formatPhoneInput(info.ownerPhone!) : prev));
        }
      } else {
        setLookupInfo(null);
        setLookupNotFound(true);
      }
    } catch (err: any) {
      if (seq !== lookupSeqRef.current) return;
      setLookupInfo(null);
      setLookupError(err?.message || 'Không tra cứu được số Serial lúc này.');
    } finally {
      if (seq === lookupSeqRef.current) {
        setLookupLoading(false);
      }
    }
  };

  const scheduleLookup = (val: string) => {
    if (lookupTimeoutRef.current) clearTimeout(lookupTimeoutRef.current);
    const clean = val.replace(/\s+/g, '').trim();
    if (clean.length < 8) {
      setLookupInfo(null);
      setLookupNotFound(false);
      setLookupError(null);
      return;
    }
    lookupTimeoutRef.current = setTimeout(() => {
      lookupSerial(val);
    }, 400);
  };

  useEffect(() => {
    return () => {
      if (lookupTimeoutRef.current) clearTimeout(lookupTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    if (initialSerial && initialSerial.replace(/\s+/g, '').length >= 8) {
      lookupSerial(initialSerial);
    }
  }, []);

  useEffect(() => {
    if (prefillSerial !== undefined) {
      const formatted = prefillSerial ? formatSerialDisplay(prefillSerial) : '';
      setSerialNumber(formatted);
      setResult(null);
      setError(null);
      if (prefillOwnerPhone) {
        setOwnerPhone(formatPhoneInput(prefillOwnerPhone));
        setOwnerPhoneTouched(false);
      } else {
        setOwnerPhone('');
        setOwnerPhoneTouched(false);
      }
      if (prefillSerial && prefillSerial.replace(/\s+/g, '').length >= 8) {
        lookupSerial(prefillSerial);
      } else {
        setLookupInfo(null);
        setLookupNotFound(false);
      }
    }
  }, [prefillSerial, prefillOwnerPhone]);

  const loadHistory = async () => {
    try {
      setHistoryLoading(true);
      const res = await fetchApi('/serials/members/history');
      if (res && Array.isArray(res.records)) {
        setHistory(res.records);
      }
    } catch {
      // Giữ im lặng nếu tải lịch sử thất bại để không chặn form chính
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  // Camera QR/Barcode scanner (cùng cơ chế với ReportForm)
  useEffect(() => {
    let html5QrCode: Html5Qrcode | null = null;
    if (showScanner) {
      html5QrCode = new Html5Qrcode('member-serial-reader');
      html5QrCode
        .start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 250, height: 100 } },
          (decodedText) => {
            const formatted = formatSerialDisplay(decodedText);
            setSerialNumber(formatted);
            setError(null);
            setShowScanner(false);
            lookupSerial(formatted);
            if (html5QrCode) {
              html5QrCode.stop().catch(() => {});
            }
          },
          () => {}
        )
        .catch(() => {
          setError('Không mở được camera. Vui lòng cấp quyền camera hoặc nhập số Serial thủ công.');
          setShowScanner(false);
        });
    }

    return () => {
      if (html5QrCode && html5QrCode.isScanning) {
        html5QrCode.stop().catch(() => {});
      }
    };
  }, [showScanner]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);

    const cleanSerial = serialNumber.replace(/\s+/g, '').trim().toUpperCase();
    const cleanOwner = normalizePhone(ownerPhone);
    const cleanMember = normalizePhone(memberPhone);

    if (cleanSerial.length < 5) {
      setError('Vui lòng nhập hoặc quét đầy đủ số Serial trên tem máy.');
      return;
    }
    if (!isValidPhone(cleanOwner)) {
      setError('SĐT người mua chưa đúng định dạng di động 10 số (VD: 0912 345 678).');
      return;
    }
    if (!isValidPhone(cleanMember)) {
      setError('SĐT người thân chưa đúng định dạng di động 10 số (VD: 0987 654 321).');
      return;
    }
    if (cleanOwner === cleanMember) {
      setError('SĐT người thân phải khác SĐT người mua.');
      return;
    }
    if (!ownerConfirmed) {
      setError('Vui lòng tick xác nhận đã liên hệ hoặc được chủ máy đồng ý.');
      return;
    }

    try {
      setSubmitting(true);
      const res = await fetchApi('/serials/members/register', {
        method: 'POST',
        body: JSON.stringify({
          serialNumber: cleanSerial,
          ownerPhone: cleanOwner,
          memberPhone: cleanMember,
          orderId: initialOrderId || undefined,
          note: note.trim() || undefined,
          ownerConfirmed,
        }),
      });
      setResult(res as RegisterResult);
      setMemberPhone('');
      setNote('');
      setOwnerConfirmed(false);
      await loadHistory();
    } catch (err: any) {
      setError(err?.message || 'Không thể thêm số người thân lúc này. Vui lòng thử lại.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={embedded ? 'space-y-4' : 'max-w-2xl mx-auto px-3 sm:px-4 py-4 pb-10 space-y-4'}>
      {/* Header */}
      {!embedded && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-50 active:scale-[0.98] transition cursor-pointer shrink-0"
            aria-label="Quay lại"
          >
            <ChevronLeft size={20} />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-extrabold text-[#1B3A6B] leading-tight flex items-center gap-2">
              <Users size={20} className="text-[#00A3FF] shrink-0" />
              <span>Thêm người thân xem chip</span>
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Đăng ký SĐT người thân / giúp việc hộ chủ máy để xem ngay trên Zalo Mini App Truliva.
            </p>
          </div>
        </div>
      )}

      {/* Security & Privacy Banner */}
      <div className="bg-blue-50/80 border border-blue-200/80 rounded-2xl p-3.5 flex items-start gap-2.5">
        <ShieldCheck size={18} className="text-[#1B3A6B] shrink-0 mt-0.5" />
        <div className="text-xs text-slate-700 leading-relaxed space-y-1">
          <p className="font-bold text-[#1B3A6B]">Lưu ý bảo mật khi thêm hộ chủ máy</p>
          <p>
            Chỉ thêm khi đã gọi xác nhận hoặc được chủ máy đồng ý. Người thân đăng nhập Zalo bằng số của họ chỉ xem được
            tình trạng máy, lõi lọc và chỉ số chip — <strong>không</strong> xem được tên, địa chỉ hay đơn hàng của chủ máy.
            Chủ máy có thể tự gỡ bất kỳ lúc nào trên Zalo Mini App.
          </p>
        </div>
      </div>

      {/* Result Banner */}
      {result && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 space-y-3 shadow-xs">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 size={20} className="text-emerald-600 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-bold text-emerald-900">Đăng ký thành công!</p>
              <p className="text-xs text-emerald-800 leading-relaxed">{result.message}</p>
            </div>
          </div>

          <div className="bg-white/90 border border-emerald-100 rounded-xl p-3 space-y-2 text-xs text-slate-700">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Serial máy</span>
              <span className="font-mono font-bold text-slate-900">{result.serial.serialNumber}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Dòng máy</span>
              <span className="font-semibold text-slate-800 text-right">{result.serial.model}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Số người thân đã thêm</span>
              <span className="font-mono font-bold text-[#1B3A6B]">{formatPhoneNice(result.member.phone)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Số slot đang dùng</span>
              <span className="font-semibold text-slate-800">
                {result.serial.memberCount}/{result.serial.maxMembers} người
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
              <span className="text-slate-500">Trạng thái chip IoT</span>
              {result.serial.hasIotDevice ? (
                result.serial.isIotOnline ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <Wifi size={12} /> Online
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                    <WifiOff size={12} /> Đang ngoại tuyến
                  </span>
                )
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                  Chưa ghi nhận chip
                </span>
              )}
            </div>
          </div>

          <div className="flex items-start gap-2 text-[11px] text-emerald-800 bg-emerald-100/60 rounded-xl px-3 py-2">
            <Smartphone size={14} className="shrink-0 mt-0.5" />
            <span>
              Hướng dẫn người thân: Mở <strong>Zalo</strong> → tìm Mini App <strong>Truliva</strong> → đăng nhập bằng SĐT{' '}
              <strong className="font-mono">{formatPhoneNice(result.member.phone)}</strong> để xem ngay thông tin máy.
            </span>
          </div>
        </div>
      )}

      <div className={embedded ? 'grid grid-cols-1 lg:grid-cols-12 gap-4 items-start' : 'space-y-4'}>
        <div className={embedded ? 'lg:col-span-7 space-y-4' : 'space-y-4'}>
      {/* Main Form Card */}
      <form
        onSubmit={handleSubmit}
        noValidate
        className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-4"
      >
        {initialOrderId && (
          <div className="text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-xl px-3 py-2">
            Đang liên kết với ca dịch vụ đã chọn — SĐT người mua được điền sẵn để bạn đối chiếu.
          </div>
        )}

        {/* Serial Number */}
        <div>
          <label htmlFor="reg-serial" className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5">
            Số Serial máy <span className="text-rose-500">*</span>
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <input
                id="reg-serial"
                type="text"
                value={serialNumber}
                onChange={(e) => {
                  const formatted = formatSerialDisplay(e.target.value);
                  setSerialNumber(formatted);
                  setError(null);
                  scheduleLookup(formatted);
                }}
                onBlur={() => {
                  if (lookupTimeoutRef.current) clearTimeout(lookupTimeoutRef.current);
                  const clean = serialNumber.replace(/\s+/g, '').trim();
                  if (clean.length >= 8 && (!lookupInfo || lookupInfo.serialNumber !== clean.toUpperCase().replace(/[-_]/g, ''))) {
                    lookupSerial(serialNumber);
                  }
                }}
                placeholder="VD: 1858 260 207 12345"
                autoComplete="off"
                className="w-full h-12 sm:h-10 pl-3.5 pr-9 rounded-xl border border-gray-200 bg-white text-sm font-mono tracking-wider text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 transition-all"
              />
              {lookupLoading ? (
                <Loader2 size={16} className="animate-spin text-blue-500 absolute right-3 top-1/2 -translate-y-1/2" />
              ) : (
                <button
                  type="button"
                  onClick={() => lookupSerial(serialNumber)}
                  aria-label="Tra cứu chủ máy"
                  className="text-slate-400 hover:text-[#1B3A6B] absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <Search size={16} />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowScanner(true)}
              className="h-12 sm:h-10 px-3.5 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
              aria-label="Quét mã vạch Serial"
            >
              <Camera size={16} />
              <span className="hidden sm:inline">Quét mã</span>
            </button>
          </div>

          {/* Gợi ý Tên & SĐT chủ máy sau khi nhập Serial */}
          {lookupInfo && (
            <div className="mt-2.5 rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <p className="font-bold text-[#1B3A6B] flex items-center gap-1.5">
                    <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                    <span>Gợi ý chủ máy gốc</span>
                  </p>
                  <p className="text-slate-700">
                    Tên: <strong className="text-slate-900">{lookupInfo.ownerName || 'Chưa ghi nhận'}</strong>
                  </p>
                  <p className="text-slate-700">
                    SĐT: <strong className="font-mono text-[#1B3A6B]">{lookupInfo.ownerPhone ? formatPhoneNice(lookupInfo.ownerPhone) : 'Chưa ghi nhận'}</strong>
                  </p>
                </div>
                {lookupInfo.ownerPhone && (
                  <div className="flex flex-col gap-1.5 shrink-0">
                    <a
                      href={`tel:${lookupInfo.ownerPhone}`}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 font-semibold text-[11px]"
                    >
                      <Phone size={12} />
                      <span>Gọi chủ máy</span>
                    </a>
                    {normalizePhone(ownerPhone) !== normalizePhone(lookupInfo.ownerPhone) && (
                      <button
                        type="button"
                        onClick={() => {
                          setOwnerPhone(formatPhoneInput(lookupInfo.ownerPhone!));
                          setOwnerPhoneTouched(false);
                          setError(null);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-[#1B3A6B] hover:bg-[#2A518E] text-white font-semibold text-[11px] cursor-pointer"
                      >
                        Dùng số này
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-sky-200/70 text-[11px] text-slate-600">
                <span>Model: <strong className="text-slate-800">{lookupInfo.model}</strong></span>
                <span>·</span>
                <span>Đang dùng: <strong>{lookupInfo.memberCount}/{lookupInfo.maxMembers}</strong> người</span>
                <span>·</span>
                {lookupInfo.hasIotDevice ? (
                  lookupInfo.isIotOnline ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                      <Wifi size={12} /> Chip Online
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                      <WifiOff size={12} /> Chip Offline
                    </span>
                  )
                ) : (
                  <span className="text-slate-500">Chưa gắn chip</span>
                )}
              </div>

              {lookupInfo.ownerPhone && ownerPhone.trim() && normalizePhone(ownerPhone) !== normalizePhone(lookupInfo.ownerPhone) && (
                <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 flex items-start gap-1.5">
                  <AlertCircle size={13} className="shrink-0 mt-0.5" />
                  <span>SĐT bạn đang nhập khác với SĐT gốc trên Serial. Bấm <strong>"Dùng số này"</strong> để xác nhận đúng chủ máy.</span>
                </div>
              )}

              {isKtv && !lookupInfo.isAssignedToMe && (
                <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 flex items-start gap-1.5">
                  <AlertCircle size={13} className="shrink-0 mt-0.5" />
                  <span>
                    Máy này chưa gắn với ca được giao của bạn (hoặc ca đặt bằng SĐT khác). Hãy kiểm tra lại ca hoặc liên hệ Điều phối/Hotline nếu không gửi được.
                  </span>
                </div>
              )}
            </div>
          )}

          {lookupNotFound && !lookupLoading && (
            <div className="mt-2 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex items-start gap-1.5">
              <AlertCircle size={14} className="shrink-0 mt-0.5" />
              <span>Chưa tìm thấy số Serial này trên hệ thống. Vui lòng kiểm tra lại tem máy hoặc liên hệ Điều phối/Hotline.</span>
            </div>
          )}

          {lookupError && !lookupLoading && (
            <div className="mt-2 text-[11px] text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 flex items-start gap-1.5">
              <AlertCircle size={14} className="shrink-0 mt-0.5" />
              <span>{lookupError}</span>
            </div>
          )}
        </div>

        {/* Owner Phone */}
        <div>
          <label htmlFor="reg-owner-phone" className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5">
            SĐT người mua (chủ máy) <span className="text-rose-500">*</span>
          </label>
          <input
            id="reg-owner-phone"
            type="tel"
            inputMode="numeric"
            value={ownerPhone}
            onChange={(e) => {
              setOwnerPhone(formatPhoneInput(e.target.value));
              setOwnerPhoneTouched(true);
              setError(null);
            }}
            placeholder="0912 345 678"
            maxLength={13}
            className="w-full h-12 sm:h-10 px-3.5 rounded-xl border border-gray-200 bg-white text-sm font-mono text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 transition-all"
          />
          <p className="text-[11px] text-slate-500 mt-1">
            Phải khớp với SĐT đã đăng ký bảo hành hoặc SĐT trên đơn hàng gắn với Serial.
          </p>
        </div>

        {/* Member Phone */}
        <div>
          <label htmlFor="reg-member-phone" className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5">
            SĐT người thân / giúp việc (dùng Zalo) <span className="text-rose-500">*</span>
          </label>
          <input
            id="reg-member-phone"
            type="tel"
            inputMode="numeric"
            value={memberPhone}
            onChange={(e) => {
              setMemberPhone(formatPhoneInput(e.target.value));
              setError(null);
            }}
            placeholder="0987 654 321"
            maxLength={13}
            className="w-full h-12 sm:h-10 px-3.5 rounded-xl border border-gray-200 bg-white text-sm font-mono text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 transition-all"
          />
        </div>

        {/* Note */}
        <div>
          <label htmlFor="reg-note" className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5">
            Ghi chú mối quan hệ (không bắt buộc)
          </label>
          <input
            id="reg-note"
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={250}
            placeholder="VD: Chị Lan (vợ chủ nhà), Cô Hoa (giúp việc)..."
            className="w-full h-12 sm:h-10 px-3.5 rounded-xl border border-gray-200 bg-white text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 transition-all"
          />
        </div>

        {/* Explicit Confirmation */}
        <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={ownerConfirmed}
            onChange={(e) => {
              setOwnerConfirmed(e.target.checked);
              setError(null);
            }}
            className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#1B3A6B] focus:ring-[#1B3A6B] shrink-0"
          />
          <span className="text-xs text-slate-700 leading-relaxed">
            Tôi xác nhận đã liên hệ hoặc được chủ máy đồng ý cho số điện thoại người thân trên xem thông tin máy & chip IoT.
          </span>
        </label>

        {error && (
          <div role="alert" className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-xl p-3 font-medium flex items-start gap-2">
            <AlertCircle size={16} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full h-12 bg-[#1B3A6B] hover:bg-[#2A518E] text-white font-semibold rounded-xl px-4 py-2.5 shadow-xs transition-all active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {submitting ? (
            <>
              <Loader2 size={18} className="animate-spin" />
              <span>Đang xác minh & đăng ký...</span>
            </>
          ) : (
            <>
              <UserPlus size={18} />
              <span>Xác nhận thêm người thân</span>
            </>
          )}
        </button>
      </form>
        </div>

      {/* History Card */}
      <div className={`${embedded ? 'lg:col-span-5 ' : ''}bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden`}>
        <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
          <h2 className="text-sm font-bold text-[#1B3A6B] flex items-center gap-1.5">
            <History size={16} className="text-[#00A3FF]" />
            <span>{isKtv ? 'Lượt đăng ký gần đây của bạn' : 'Lịch sử thêm người thân gần đây'}</span>
          </h2>
          <span className="text-[11px] font-semibold text-slate-500">{history.length} lượt</span>
        </div>

        {historyLoading ? (
          <div className="p-6 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 size={16} className="animate-spin" />
            <span>Đang tải lịch sử...</span>
          </div>
        ) : history.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            Chưa có lượt đăng ký người thân nào được ghi nhận.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {history.map((item) => (
              <li key={item.id} className="px-4 py-3 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-slate-900">{item.serialNumber}</span>
                  <span className="text-[11px] text-slate-400 flex items-center gap-1 shrink-0">
                    <Clock size={11} />
                    {new Date(item.createdAt).toLocaleString('vi-VN', {
                      day: '2-digit',
                      month: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600">
                  <span>
                    Người thân: <strong className="font-mono text-[#1B3A6B]">{formatPhoneNice(item.memberPhone)}</strong>
                  </span>
                  {item.ownerPhoneMasked && (
                    <span className="text-slate-400">
                      Chủ máy: <span className="font-mono">{item.ownerPhoneMasked}</span>
                    </span>
                  )}
                </div>
                {(item.note || !isKtv) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                    {!isKtv && <span>Thêm bởi: <strong>{item.addedByName}</strong></span>}
                    {item.note && <span>Ghi chú: {item.note}</span>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      </div>

      {/* Scanner Modal */}
      {showScanner &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
            onClick={() => setShowScanner(false)}
          >
            <div
              className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border-t-4 border-[#1B3A6B] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/80">
                <h3 className="font-bold text-gray-800 text-sm">Quét mã vạch Serial</h3>
                <button
                  type="button"
                  onClick={() => setShowScanner(false)}
                  className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-200 transition-colors cursor-pointer"
                  aria-label="Đóng camera quét"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="p-4 flex flex-col items-center justify-center bg-white">
                <div
                  id="member-serial-reader"
                  className="w-full bg-black rounded-lg overflow-hidden border border-gray-100"
                  style={{ minHeight: '220px' }}
                />
                <p className="text-[11px] text-gray-500 mt-3 text-center leading-relaxed">
                  Đưa camera điện thoại song song và căn chỉnh mã vạch hoặc QR trên tem máy vào khung quét.
                </p>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
