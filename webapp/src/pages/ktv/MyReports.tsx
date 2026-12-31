import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { fetchApi } from '../../api/client';
import {
  Calendar,
  MapPin,
  Phone,
  Wrench,
  Droplets,
  DollarSign,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Tag,
  FileText,
  BarChart3,
  Edit,
  CheckCircle,
  Loader2,
  ShieldCheck,
  Send,
  Search,
  Copy,
  Check,
  AlertCircle,
  X
} from 'lucide-react';
import PullToRefresh from '../../components/PullToRefresh';
import { formatOrderId, matchesSearchTerm } from '../../utils/text';

/** Lấy ngày hiện tại theo múi giờ Việt Nam (Asia/Ho_Chi_Minh) tránh lỗi lùi 1 ngày do UTC. */
const getVnDateParts = () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const year = Number(parts.find(p => p.type === 'year')?.value || new Date().getFullYear());
  const month = Number(parts.find(p => p.type === 'month')?.value || (new Date().getMonth() + 1));
  const day = Number(parts.find(p => p.type === 'day')?.value || new Date().getDate());
  const pad = (n: number) => String(n).padStart(2, '0');
  return { year, month, day, pad };
};

const getFirstDayOfMonth = () => {
  const { year, month, pad } = getVnDateParts();
  return `${year}-${pad(month)}-01`;
};

const getTodayStr = () => {
  const { year, month, day, pad } = getVnDateParts();
  return `${year}-${pad(month)}-${pad(day)}`;
};

/**
 * Tính mốc đầu tháng trước (00:00:00 giờ Việt Nam +07:00) và nhãn hiển thị 2 tháng (tháng trước – tháng hiện tại).
 */
const getTwoMonthHistoryWindow = () => {
  const { year, month, pad } = getVnDateParts();
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  return {
    startDateIso: `${prevYear}-${pad(prevMonth)}-01T00:00:00+07:00`,
    label: `${pad(prevMonth)}/${prevYear} – ${pad(month)}/${year}`,
  };
};

/** Tính thang trục X gọn gàng (tối đa 5–6 mốc, không bị đè chữ khi số lượng ca lớn). */
function computeAxisScale(maxTotal: number): { limitVal: number; ticks: number[] } {
  const safeMax = Math.max(maxTotal, 4);
  if (safeMax <= 5) {
    return { limitVal: 5, ticks: [1, 2, 3, 4, 5] };
  }
  if (safeMax <= 10) {
    return { limitVal: 10, ticks: [2, 4, 6, 8, 10] };
  }
  const niceSteps = [2, 5, 10, 15, 20, 25, 50, 100, 200, 500];
  const step = niceSteps.find(s => Math.ceil(safeMax / s) <= 5) || Math.ceil(safeMax / 5);
  const count = Math.max(2, Math.ceil(safeMax / step));
  const limitVal = count * step;
  const ticks: number[] = [];
  for (let i = step; i <= limitVal; i += step) {
    ticks.push(i);
  }
  return { limitVal, ticks };
}

function formatShortWorkTypeLabel(name: string): string {
  const trimmed = (name || '').trim();
  if (/^giao hàng\s*(và|&)\s*lắp đặt$/i.test(trimmed)) return 'Giao & Lắp đặt';
  return trimmed || 'Khác';
}

function normalizeWorkTypeGroup(workType?: string | null): 'ALL' | 'INSTALL' | 'WARRANTY' | 'REPAIR' | 'FILTER' | 'OTHER' {
  const wt = (workType || '').trim().toLowerCase();
  if (wt === 'lắp đặt' || wt === 'giao hàng và lắp đặt') return 'INSTALL';
  if (wt === 'bảo hành') return 'WARRANTY';
  if (wt === 'sửa chữa') return 'REPAIR';
  if (wt === 'thay lọc' || wt === 'thay lõi') return 'FILTER';
  return 'OTHER';
}

function matchesReportQuery(r: any, rawQuery: string): boolean {
  const q = rawQuery.trim();
  if (!q) return true;

  const pancakeId = r.order?.pancakeOrderId;
  const formattedCode = pancakeId != null ? formatOrderId(pancakeId) : '';

  // Khớp chính xác mã đơn nếu KTV gõ đúng dạng #8263 hoặc M1188
  if (/^(#|M)\d+$/i.test(q)) {
    return formattedCode.toUpperCase() === q.toUpperCase();
  }

  const rawAbsId = pancakeId != null ? String(Math.abs(Number(pancakeId))) : '';
  const searchableBlob = [
    formattedCode,
    rawAbsId,
    r.customerName,
    r.customerPhone,
    r.znsPhone,
    r.serialNumber,
    r.address,
    r.province,
    r.workType,
    r.serviceType,
    r.issueType,
    r.handlingMethod,
    r.notes,
    Array.isArray(r.products) ? r.products.join(' ') : '',
    Array.isArray(r.spareParts) ? r.spareParts.join(' ') : '',
  ]
    .filter(Boolean)
    .join(' ');

  return matchesSearchTerm(searchableBlob, q);
}

export default function MyReports() {
  const navigate = useNavigate();
  const [reports, setReports] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedReports, setExpandedReports] = useState<Record<string, boolean>>({});
  const [copiedSerialId, setCopiedSerialId] = useState<string | null>(null);

  // ── Tìm kiếm & lọc nhanh báo cáo ──
  const [searchQuery, setSearchQuery] = useState('');
  const [workTypeFilter, setWorkTypeFilter] = useState<'ALL' | 'INSTALL' | 'WARRANTY' | 'REPAIR' | 'FILTER'>('ALL');
  const [remoteSearchReports, setRemoteSearchReports] = useState<any[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const searchReqIdRef = useRef(0);

  // ── Tab state ──
  const [activeTab, setActiveTab] = useState<'list' | 'stats'>('list');

  // ── Thống kê state ──
  const [startDate, setStartDate] = useState(getFirstDayOfMonth());
  const [endDate, setEndDate] = useState(getTodayStr());
  const [showPending, setShowPending] = useState(true);
  const [showProgress, setShowProgress] = useState(true);
  const [showCompleted, setShowCompleted] = useState(true);

  const [stats, setStats] = useState<any>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  // ── Kích hoạt bảo hành (ZNS) state ──
  const [showActivationModal, setShowActivationModal] = useState(false);
  const [activationData, setActivationData] = useState<any>(null);
  const [znsPhone, setZnsPhone] = useState('');
  const [znsSending, setZnsSending] = useState(false);
  const [activationStep, setActivationStep] = useState(1);
  const [warrantyDurationText, setWarrantyDurationText] = useState('12 tháng');
  const [warrantyExpiryDateStr, setWarrantyExpiryDateStr] = useState('');

  const handleCopySerial = (reportId: string, serial: string) => {
    if (!serial) return;
    navigator.clipboard?.writeText(serial).catch(() => {});
    setCopiedSerialId(reportId);
    setTimeout(() => {
      setCopiedSerialId(prev => (prev === reportId ? null : prev));
    }, 1800);
  };

  const handleOpenActivation = (report: any) => {
    const workTypeLower = (report.workType || '').trim().toLowerCase();
    const isServiceJob = ['thay lọc', 'thay lõi', 'bảo hành', 'sửa chữa'].includes(workTypeLower);
    const isFilterJob = workTypeLower === 'thay lọc' || workTypeLower === 'thay lõi';

    let modelName = 'Máy lọc nước Truliva';
    if (isFilterJob) {
      const filterNames = (report.spareParts || report.products || []).join(', ');
      modelName = filterNames || 'Lõi lọc nước Truliva';
    } else if (['bảo hành', 'sửa chữa'].includes(workTypeLower)) {
      const itemNames = (report.spareParts || report.products || []).join(', ');
      modelName = itemNames || (report.workType ? `Dịch vụ ${report.workType}` : 'Dịch vụ kỹ thuật');
    } else if (report.products && report.products.length > 0) {
      modelName = report.products[0];
    }

    const pancakeId = report.order?.pancakeOrderId;
    let serviceCodeStr = '';
    if (pancakeId !== null && pancakeId !== undefined) {
      serviceCodeStr = pancakeId < 0 ? `M${Math.abs(pancakeId)}` : String(pancakeId);
    } else if (report.orderId) {
      serviceCodeStr = report.orderId.slice(-6).toUpperCase();
    }

    const totalCollectedVal =
      report.actualAmount !== undefined && report.actualAmount !== null
        ? Number(report.actualAmount)
        : 0;

    setActivationData({
      reportId: report.id,
      serialNumber: report.serialNumber,
      customerName: report.customerName,
      customerPhone: report.customerPhone,
      address: report.address || '',
      model: modelName,
      productName: modelName,
      workType: report.workType,
      orderId: report.orderId,
      serviceCode: serviceCodeStr,
      totalCollected: totalCollectedVal,
      isServiceJob
    });
    setZnsPhone(report.znsPhone || report.customerPhone);
    setActivationStep(1);
    setShowActivationModal(true);

    if (isServiceJob) {
      setWarrantyDurationText(report.workType || 'Dịch vụ');
      setWarrantyExpiryDateStr('');
    } else {
      const initExp = new Date();
      initExp.setMonth(initExp.getMonth() + 12);
      const initDay = String(initExp.getDate()).padStart(2, '0');
      const initMonth = String(initExp.getMonth() + 1).padStart(2, '0');
      const initYear = initExp.getFullYear();
      setWarrantyExpiryDateStr(`${initDay}/${initMonth}/${initYear}`);

      setWarrantyDurationText('Đang tính toán...');
      fetchApi(`/serials/public/preview-duration?model=${encodeURIComponent(modelName)}&orderId=${report.orderId || ''}`)
        .then(res => {
          const totalM = res && res.totalMonths ? res.totalMonths : 12;
          setActivationData((prev: any) => ({ ...prev, totalMonths: totalM }));
          let text = `${totalM} tháng`;
          if (res && res.promoMonths > 0) {
            text += ` (${res.standardMonths} tháng tiêu chuẩn + ${res.promoMonths} tháng khuyến mãi)`;
          }
          setWarrantyDurationText(text);

          const exp = new Date();
          exp.setMonth(exp.getMonth() + totalM);
          const expDay = String(exp.getDate()).padStart(2, '0');
          const expMonth = String(exp.getMonth() + 1).padStart(2, '0');
          const expYear = exp.getFullYear();
          setWarrantyExpiryDateStr(`${expDay}/${expMonth}/${expYear}`);
        })
        .catch(() => {
          setWarrantyDurationText('12 tháng');
          const exp = new Date();
          exp.setMonth(exp.getMonth() + 12);
          const expDay = String(exp.getDate()).padStart(2, '0');
          const expMonth = String(exp.getMonth() + 1).padStart(2, '0');
          const expYear = exp.getFullYear();
          setWarrantyExpiryDateStr(`${expDay}/${expMonth}/${expYear}`);
        });
    }
  };

  const handleSendZns = async () => {
    if (!znsPhone.trim()) {
      alert('Vui lòng nhập Số điện thoại nhận tin nhắn Zalo');
      return;
    }
    setZnsSending(true);
    const send = (force: boolean) =>
      fetchApi(`/reports/${activationData.reportId}/send-zns`, {
        method: 'POST',
        body: JSON.stringify({ phone: znsPhone.trim(), force })
      });
    try {
      try {
        await send(false);
      } catch (err: any) {
        if (err.status === 409 && window.confirm(`${err.message}\n\nBạn có chắc muốn gửi lại tin nhắn cho khách hàng?`)) {
          await send(true);
        } else {
          throw err;
        }
      }
      setActivationStep(2);
    } catch (err: any) {
      if (err.status !== 409) {
        alert(err.message || 'Lỗi khi gửi yêu cầu gửi tin Zalo.');
      }
    } finally {
      setZnsSending(false);
    }
  };

  useEffect(() => {
    loadReports();
  }, []);

  const loadReports = async () => {
    try {
      const { startDateIso } = getTwoMonthHistoryWindow();
      const buildParams = (pageNum: number) =>
        new URLSearchParams({
          limit: '100',
          page: String(pageNum),
          startDate: startDateIso,
        }).toString();

      const firstPage = await fetchApi(`/reports?${buildParams(1)}`);
      let allReports = Array.isArray(firstPage?.reports) ? firstPage.reports : [];
      const totalPages = Math.min(Number(firstPage?.pagination?.totalPages || 1), 10);

      if (totalPages > 1) {
        const restPages = await Promise.all(
          Array.from({ length: totalPages - 1 }, (_, i) => fetchApi(`/reports?${buildParams(i + 2)}`))
        );
        for (const pageData of restPages) {
          if (Array.isArray(pageData?.reports)) {
            allReports = allReports.concat(pageData.reports);
          }
        }
      }

      setReports(allReports);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  // Khi KTV gõ từ khóa >= 2 ký tự: tự động tìm thêm các báo cáo cũ hơn 2 tháng trên Server
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setRemoteSearchReports([]);
      setSearchingRemote(false);
      return;
    }

    const reqId = ++searchReqIdRef.current;
    setSearchingRemote(true);

    const timer = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ limit: '100', search: trimmed }).toString();
        const data = await fetchApi(`/reports?${qs}`);
        if (searchReqIdRef.current === reqId) {
          setRemoteSearchReports(Array.isArray(data?.reports) ? data.reports : []);
        }
      } catch {
        if (searchReqIdRef.current === reqId) {
          setRemoteSearchReports([]);
        }
      } finally {
        if (searchReqIdRef.current === reqId) {
          setSearchingRemote(false);
        }
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Gộp kết quả lọc tức thì (hỗ trợ không dấu) trong 2 tháng với kết quả toàn lịch sử từ Server
  const { filteredReports, olderMatchedCount, categoryCounts } = useMemo(() => {
    const q = searchQuery.trim();
    const baseIds = new Set(reports.map(r => r.id));

    let searchMatched: any[];
    let olderHits = 0;

    if (!q) {
      searchMatched = reports;
    } else {
      const localMatches = reports.filter(r => matchesReportQuery(r, q));
      const mergedMap = new Map<string, any>();
      for (const r of localMatches) mergedMap.set(r.id, r);
      for (const r of remoteSearchReports) {
        if (!mergedMap.has(r.id)) {
          mergedMap.set(r.id, r);
          if (!baseIds.has(r.id)) olderHits++;
        }
      }
      searchMatched = Array.from(mergedMap.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    }

    const counts = {
      ALL: searchMatched.length,
      INSTALL: 0,
      WARRANTY: 0,
      REPAIR: 0,
      FILTER: 0,
    };
    for (const r of searchMatched) {
      const grp = normalizeWorkTypeGroup(r.workType);
      if (grp === 'INSTALL' || grp === 'WARRANTY' || grp === 'REPAIR' || grp === 'FILTER') {
        counts[grp]++;
      }
    }

    const afterWorkType =
      workTypeFilter === 'ALL'
        ? searchMatched
        : searchMatched.filter(r => normalizeWorkTypeGroup(r.workType) === workTypeFilter);

    return {
      filteredReports: afterWorkType,
      olderMatchedCount: olderHits,
      categoryCounts: counts,
    };
  }, [reports, remoteSearchReports, searchQuery, workTypeFilter]);

  const loadStats = async () => {
    setStatsLoading(true);
    try {
      const data = await fetchApi(`/reports/my-stats?startDate=${startDate}&endDate=${endDate}`);
      setStats(data);
    } catch (e) {
      console.error('Lỗi tải thống kê', e);
    } finally {
      setStatsLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'stats') {
      loadStats();
    }
  }, [activeTab, startDate, endDate]);

  const handleRefresh = async () => {
    if (activeTab === 'list') {
      await loadReports();
    } else {
      await loadStats();
    }
  };

  const toggleExpand = (id: string) => {
    setExpandedReports(prev => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  const getWorkTypeColor = (workType: string) => {
    const wt = (workType || '').trim().toLowerCase();
    if (wt === 'lắp đặt' || wt === 'giao hàng và lắp đặt') {
      return 'text-amber-700 bg-amber-50 border-amber-200';
    }
    if (wt === 'bảo hành') {
      return 'text-rose-700 bg-rose-50 border-rose-200';
    }
    if (wt === 'sửa chữa') {
      return 'text-purple-700 bg-purple-50 border-purple-200';
    }
    if (wt === 'thay lọc' || wt === 'thay lõi') {
      return 'text-teal-700 bg-teal-50 border-teal-200';
    }
    return 'text-blue-700 bg-blue-50 border-blue-200';
  };

  // ── Lọc thống kê theo checkbox trạng thái ở Client ──
  const getFilteredSummary = () => {
    if (!stats || !stats.summary) return { total: 0, pending: 0, progress: 0, completed: 0 };
    const pending = showPending ? stats.summary.pending : 0;
    const progress = showProgress ? stats.summary.progress : 0;
    const completed = showCompleted ? stats.summary.completed : 0;
    const total = pending + progress + completed;
    return { total, pending, progress, completed };
  };

  const getFilteredWorkTypeStats = () => {
    if (!stats || !stats.workTypeStats) return [];
    return stats.workTypeStats
      .map((item: any) => {
        const pending = showPending ? item.pending : 0;
        const progress = showProgress ? item.progress : 0;
        const completed = showCompleted ? item.completed : 0;
        const total = pending + progress + completed;
        return {
          name: item.name,
          pending,
          progress,
          completed,
          total
        };
      })
      .filter((item: any) => item.total > 0);
  };

  const getChart1Data = () => {
    const data = getFilteredWorkTypeStats();
    if (data.length === 0) return { list: [], limitVal: 10, ticks: [2, 4, 6, 8, 10] };
    const maxTotal = Math.max(...data.map((item: any) => item.total), 4);
    const { limitVal, ticks } = computeAxisScale(maxTotal);
    return { list: data, limitVal, ticks };
  };

  const getChart2Data = () => {
    if (!stats || !stats.delayStats) return { list: [], limitVal: 10, ticks: [2, 4, 6, 8, 10] };
    const data = stats.delayStats
      .map((item: any) => {
        const total = (item.onTime || 0) + (item.late || 0);
        return {
          name: item.name,
          onTime: item.onTime || 0,
          late: item.late || 0,
          total
        };
      })
      .filter((item: any) => item.total > 0);

    if (data.length === 0) return { list: [], limitVal: 10, ticks: [2, 4, 6, 8, 10] };
    const maxTotal = Math.max(...data.map((item: any) => item.total), 4);
    const { limitVal, ticks } = computeAxisScale(maxTotal);
    return { list: data, limitVal, ticks };
  };

  const hasActiveFilter = Boolean(searchQuery.trim() || workTypeFilter !== 'ALL');
  const twoMonthLabel = getTwoMonthHistoryWindow().label;

  return (
    <>
      <PullToRefresh onRefresh={handleRefresh}>
        <div className="animate-fade-in max-w-3xl mx-auto w-full px-2 sm:px-4 pb-10">
          <h2 className="font-bold text-xl sm:text-2xl mb-4 sm:mb-5 text-[#1B3A6B] flex items-center gap-2">
            <FileText className="w-6 h-6 shrink-0" />
            <span>Báo cáo công việc</span>
          </h2>

          {/* Tabs */}
          <div className="flex bg-slate-100 p-1 rounded-xl mb-5 border border-slate-200/70">
            <button
              type="button"
              onClick={() => setActiveTab('list')}
              className={`flex-1 flex items-center justify-center gap-1.5 sm:gap-2 min-h-[42px] px-2 py-2 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap transition-all ${
                activeTab === 'list'
                  ? 'bg-white text-[#1B3A6B] shadow-sm'
                  : 'text-gray-500 hover:text-gray-800'
              }`}
            >
              <FileText className="w-4 h-4 shrink-0" />
              <span>Lịch sử báo cáo</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('stats')}
              className={`flex-1 flex items-center justify-center gap-1.5 sm:gap-2 min-h-[42px] px-2 py-2 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap transition-all ${
                activeTab === 'stats'
                  ? 'bg-white text-[#1B3A6B] shadow-sm'
                  : 'text-gray-500 hover:text-gray-800'
              }`}
            >
              <BarChart3 className="w-4 h-4 shrink-0" />
              <span>Thống kê công việc</span>
            </button>
          </div>

          {/* ──────────────────────────────────────────────────────── */}
          {/* Tab 1: Lịch sử báo cáo */}
          {/* ──────────────────────────────────────────────────────── */}
          {activeTab === 'list' && (
            <div className="flex flex-col gap-3.5">
              {/* Thanh tìm kiếm & lọc nhanh theo loại công việc */}
              <div className="bg-white rounded-2xl border border-gray-200/80 shadow-sm p-3 sm:p-3.5 space-y-2.5">
                <div className="relative">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="Tìm mã đơn (#8263, M1188), tên KH, SĐT, serial, địa chỉ..."
                    className="w-full pl-9 pr-9 py-2.5 rounded-xl border border-gray-200 bg-slate-50/70 focus:bg-white text-xs sm:text-sm text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 transition-all"
                  />
                  {searchingRemote ? (
                    <Loader2 className="w-4 h-4 text-[#1B3A6B] animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                  ) : searchQuery ? (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="p-1 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 absolute right-2.5 top-1/2 -translate-y-1/2 transition-colors"
                      title="Xóa tìm kiếm"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  ) : null}
                </div>

                {/* Quick Filter Pills */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                  {([
                    { id: 'ALL', label: 'Tất cả', count: categoryCounts.ALL },
                    { id: 'INSTALL', label: 'Lắp đặt', count: categoryCounts.INSTALL },
                    { id: 'WARRANTY', label: 'Bảo hành', count: categoryCounts.WARRANTY },
                    { id: 'REPAIR', label: 'Sửa chữa', count: categoryCounts.REPAIR },
                    { id: 'FILTER', label: 'Thay lọc', count: categoryCounts.FILTER },
                  ] as const).map(pill => {
                    const active = workTypeFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => setWorkTypeFilter(pill.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all shrink-0 border ${
                          active
                            ? 'bg-[#1B3A6B] text-white border-[#1B3A6B] shadow-sm'
                            : 'bg-slate-50 text-gray-600 border-gray-200 hover:bg-gray-100'
                        }`}
                      >
                        <span>{pill.label}</span>
                        <span
                          className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                            active ? 'bg-white/20 text-white' : 'bg-white text-gray-500 border border-gray-200/80'
                          }`}
                        >
                          {pill.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {loading ? (
                <div className="bg-white rounded-2xl border border-gray-100 shadow-sm py-14 flex flex-col items-center justify-center gap-2.5">
                  <Loader2 className="w-7 h-7 animate-spin text-[#1B3A6B]" />
                  <span className="text-xs text-gray-500 font-medium">Đang tải lịch sử báo cáo...</span>
                </div>
              ) : filteredReports.length === 0 ? (
                <div className="bg-white rounded-2xl border border-gray-200/80 shadow-sm text-center py-12 px-4 space-y-2.5">
                  <p className="text-sm font-semibold text-gray-600">
                    {hasActiveFilter
                      ? 'Không tìm thấy báo cáo nào khớp với bộ lọc.'
                      : `Chưa có báo cáo nào trong 2 tháng (${twoMonthLabel}).`}
                  </p>
                  {hasActiveFilter && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setWorkTypeFilter('ALL');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Xóa bộ lọc tìm kiếm</span>
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {/* Thanh trạng thái danh sách */}
                  <div className="flex items-center justify-between gap-2 text-xs text-gray-500 px-1 flex-wrap">
                    <span>
                      {searchQuery.trim() ? (
                        <>
                          Kết quả tìm kiếm
                          {olderMatchedCount > 0 && (
                            <span className="text-blue-600 font-medium">
                              {' '}
                              (có {olderMatchedCount} ca cũ hơn 2 tháng)
                            </span>
                          )}
                        </>
                      ) : (
                        `Lịch sử tháng ${twoMonthLabel}`
                      )}
                    </span>
                    <div className="flex items-center gap-2.5">
                      <span className="font-semibold text-[#1B3A6B]">{filteredReports.length} báo cáo</span>
                      {hasActiveFilter && (
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setWorkTypeFilter('ALL');
                          }}
                          className="text-blue-600 hover:underline font-semibold"
                        >
                          Đặt lại
                        </button>
                      )}
                    </div>
                  </div>

                  {filteredReports.map(r => {
                    const isExpanded = !!expandedReports[r.id];
                    const fullAddress = [r.address, r.province].filter(Boolean).join(', ') || 'N/A';
                    const hasTechnicalData =
                      Boolean(r.waterSource) || r.tdsIn != null || r.tdsOut != null || r.waterPressure != null;
                    const hasProblemData = Boolean(r.issueType || r.handlingMethod);
                    const workTypeLower = (r.workType || '').trim().toLowerCase();
                    const isInstallJob = ['lắp đặt', 'giao hàng và lắp đặt'].includes(workTypeLower);
                    const isServiceZnsJob = ['thay lọc', 'thay lõi', 'bảo hành', 'sửa chữa'].includes(workTypeLower);
                    const hasValidSerial =
                      Boolean(r.serialNumber) &&
                      r.serialNumber !== 'XXXXX' &&
                      r.serialNumber !== 'XXXXXXXXXXXXXXX' &&
                      !/^x+$/i.test(String(r.serialNumber).trim());

                    return (
                      <div
                        key={r.id}
                        className="bg-white rounded-2xl border border-gray-200/80 shadow-sm hover:shadow-md transition-all duration-200 p-4 sm:p-5"
                      >
                        {/* Header */}
                        <div className="flex justify-between items-start gap-3 mb-3 border-b pb-3 border-gray-100">
                          <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                            <div className="flex items-center flex-wrap gap-1.5">
                              <span className="text-[11px] text-blue-700 bg-blue-50 border border-blue-200/80 px-2 py-0.5 rounded-md font-bold">
                                {r.order?.pancakeOrderId != null ? formatOrderId(r.order.pancakeOrderId) : 'Đơn lẻ'}
                              </span>
                              {r.workType && (
                                <span
                                  className={`text-[11px] border px-2 py-0.5 rounded-md font-semibold ${getWorkTypeColor(
                                    r.workType
                                  )}`}
                                >
                                  {r.workType}
                                </span>
                              )}
                              {r.approvalStatus === 'REJECTED' && (
                                <span className="text-[11px] bg-rose-50 text-rose-700 border border-rose-200 px-2 py-0.5 rounded-md font-bold">
                                  Từ chối duyệt
                                </span>
                              )}
                            </div>
                            <span className="font-bold text-base text-gray-900 break-words leading-snug">
                              {r.customerName}
                            </span>
                          </div>
                          <div className="text-right text-xs text-gray-400 flex flex-col items-end gap-0.5 shrink-0">
                            <span className="flex items-center gap-1 font-medium text-gray-500 whitespace-nowrap">
                              <Calendar className="w-3.5 h-3.5 shrink-0" />
                              {new Date(r.createdAt).toLocaleDateString('vi-VN')}
                            </span>
                            <span className="text-[11px] whitespace-nowrap">
                              {new Date(r.createdAt).toLocaleTimeString('vi-VN', {
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </span>
                          </div>
                        </div>

                        {/* Reject reason alert if rejected */}
                        {r.approvalStatus === 'REJECTED' && r.rejectReason && (
                          <div className="mb-3 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                            <div className="min-w-0 break-words">
                              <span className="font-bold">Lý do từ chối: </span>
                              <span>{r.rejectReason}</span>
                            </div>
                          </div>
                        )}

                        {/* Quick Info Grid */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-gray-600 mb-3">
                          <div className="flex items-center gap-2 min-w-0">
                            <Phone className="w-4 h-4 text-gray-400 shrink-0" />
                            <div className="min-w-0">
                              <span className="text-gray-400 mr-1">SĐT:</span>
                              <a
                                href={`tel:${r.customerPhone}`}
                                className="font-semibold text-blue-600 hover:underline break-all"
                              >
                                {r.customerPhone}
                              </a>
                            </div>
                          </div>
                          <div className="flex items-start gap-2 min-w-0">
                            <MapPin className="w-4 h-4 text-gray-400 shrink-0 mt-0.5" />
                            <div className={`min-w-0 flex-1 ${isExpanded ? 'break-words' : 'truncate'}`}>
                              <span className="text-gray-400 mr-1">Địa chỉ:</span>
                              <span className="font-semibold text-gray-800" title={fullAddress}>
                                {fullAddress}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-start gap-2 min-w-0">
                            <Wrench className="w-4 h-4 text-gray-400 shrink-0 mt-0.5" />
                            <div className="min-w-0 flex-1 break-words">
                              <span className="text-gray-400 mr-1">Dịch vụ:</span>
                              <span className="font-semibold text-gray-800">{r.serviceType || 'N/A'}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 min-w-0">
                            <DollarSign className="w-4 h-4 text-gray-400 shrink-0" />
                            <div className="min-w-0">
                              <span className="text-gray-400 mr-1">Thu thực tế:</span>
                              <span className="font-bold text-emerald-600">
                                {Number(r.actualAmount || 0).toLocaleString('vi-VN')} đ
                              </span>
                            </div>
                          </div>
                          {r.serialNumber && (
                            <div className="flex items-center gap-2 sm:col-span-2 min-w-0">
                              <Tag className="w-4 h-4 text-gray-400 shrink-0" />
                              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                <span className="text-gray-400">Số serial:</span>
                                <span className="font-mono font-bold text-gray-800 break-all">{r.serialNumber}</span>
                                <button
                                  type="button"
                                  onClick={() => handleCopySerial(r.id, r.serialNumber)}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-gray-600 text-[10px] font-semibold transition-colors"
                                  title="Sao chép số serial"
                                >
                                  {copiedSerialId === r.id ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-600" />
                                      <span className="text-emerald-700">Đã chép</span>
                                    </>
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Call Customer status */}
                        {r.order?.ktvCalledAt && (
                          <div className="mb-3">
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-md">
                              📞 Đã gọi khách lúc:{' '}
                              {new Date(r.order.ktvCalledAt).toLocaleTimeString('vi-VN', {
                                hour: '2-digit',
                                minute: '2-digit'
                              })}{' '}
                              - {new Date(r.order.ktvCalledAt).toLocaleDateString('vi-VN')}
                            </span>
                          </div>
                        )}

                        {/* Collapsible Section */}
                        {isExpanded && (
                          <div className="border-t pt-3 mt-3 border-dashed border-gray-200 text-xs text-gray-600 animate-fade-in flex flex-col gap-3">
                            {/* Products */}
                            {r.products && r.products.length > 0 && (
                              <div>
                                <span className="font-bold text-gray-500 block mb-1">Sản phẩm:</span>
                                <div className="flex flex-wrap gap-1.5">
                                  {r.products.map((p: string, idx: number) => (
                                    <span
                                      key={idx}
                                      className="bg-slate-100 text-gray-700 px-2.5 py-0.5 rounded-md font-medium break-words"
                                    >
                                      {p}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Water and pressure measurements */}
                            {hasTechnicalData && (
                              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/70">
                                <span className="font-bold text-slate-700 mb-1.5 flex items-center gap-1">
                                  <Droplets className="w-3.5 h-3.5 text-blue-500" /> Thông số nước & Áp suất
                                </span>
                                <div className="grid grid-cols-2 gap-2 text-[11px]">
                                  {r.waterSource && (
                                    <div>
                                      <span className="text-gray-400">Nguồn nước:</span>{' '}
                                      <span className="font-medium text-gray-700">{r.waterSource}</span>
                                    </div>
                                  )}
                                  {r.waterPressure != null && (
                                    <div>
                                      <span className="text-gray-400">Áp suất vào:</span>{' '}
                                      <span className="font-medium text-gray-700">{r.waterPressure} psi</span>
                                    </div>
                                  )}
                                  {r.tdsIn != null && (
                                    <div>
                                      <span className="text-gray-400">TDS vào:</span>{' '}
                                      <span className="font-medium text-gray-700">{r.tdsIn} ppm</span>
                                    </div>
                                  )}
                                  {r.tdsOut != null && (
                                    <div>
                                      <span className="text-gray-400">TDS ra:</span>{' '}
                                      <span className="font-medium text-gray-700">{r.tdsOut} ppm</span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* Spare Parts */}
                            {r.spareParts && r.spareParts.length > 0 && (
                              <div>
                                <span className="font-bold text-gray-500 block mb-1">Linh kiện thay thế:</span>
                                <div className="flex flex-wrap gap-1.5">
                                  {r.spareParts.map((part: string, idx: number) => (
                                    <span
                                      key={idx}
                                      className="bg-amber-50 text-amber-800 border border-amber-200/70 px-2.5 py-0.5 rounded-md font-medium break-words"
                                    >
                                      {part}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Issue Cause & Method */}
                            {hasProblemData && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-gray-50 p-3 rounded-xl border border-gray-200/70">
                                {r.issueType && (
                                  <div>
                                    <span className="font-bold text-gray-500 block mb-0.5">Sự cố / Nguyên nhân:</span>
                                    <span className="font-medium text-gray-700 break-words">{r.issueType}</span>
                                  </div>
                                )}
                                {r.handlingMethod && (
                                  <div>
                                    <span className="font-bold text-gray-500 block mb-0.5">Cách xử lý:</span>
                                    <span className="font-medium text-gray-700 break-words">{r.handlingMethod}</span>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Notes */}
                            {r.notes && (
                              <div className="bg-amber-50/60 p-3 rounded-xl border border-amber-200/60">
                                <span className="font-bold text-amber-800 block mb-0.5">Ghi chú:</span>
                                <p className="text-gray-700 italic font-medium whitespace-pre-wrap break-words">
                                  {r.notes}
                                </p>
                              </div>
                            )}

                            {/* Distance */}
                            {r.distanceKm != null && (
                              <div>
                                <span className="text-gray-400">Khoảng cách di chuyển:</span>{' '}
                                <span className="font-semibold text-gray-700">{r.distanceKm} km</span>
                              </div>
                            )}

                            {/* Images */}
                            {r.imageUrls && r.imageUrls.length > 0 && (
                              <div>
                                <span className="font-bold text-gray-500 block mb-1.5">
                                  Hình ảnh báo cáo ({r.imageUrls.length}):
                                </span>
                                <div className="grid grid-cols-3 gap-2">
                                  {r.imageUrls.map((url: string, index: number) => (
                                    <a
                                      key={index}
                                      href={url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="relative aspect-square rounded-xl overflow-hidden border border-gray-200 hover:border-blue-500 transition-all flex items-center justify-center bg-gray-50 group"
                                    >
                                      <img
                                        src={url}
                                        alt={`Báo cáo ảnh ${index + 1}`}
                                        loading="lazy"
                                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                                      />
                                      <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                        <ExternalLink className="w-4 h-4 text-white drop-shadow" />
                                      </div>
                                    </a>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Action Buttons */}
                        <div className="flex flex-col gap-2 mt-3 pt-3 border-t border-gray-100">
                          {isInstallJob && hasValidSerial && (
                            <button
                              type="button"
                              onClick={() => handleOpenActivation(r)}
                              className="w-full min-h-[40px] flex items-center justify-center gap-1.5 text-xs text-white bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] font-bold py-2.5 px-3 rounded-xl transition-all shadow-sm"
                            >
                              <CheckCircle className="w-4 h-4 shrink-0" />
                              <span>Kích hoạt bảo hành (ZNS)</span>
                            </button>
                          )}
                          {isServiceZnsJob && (
                            <button
                              type="button"
                              onClick={() => handleOpenActivation(r)}
                              className="w-full min-h-[40px] flex items-center justify-center gap-1.5 text-xs text-white bg-blue-600 hover:bg-blue-700 active:scale-[0.99] font-bold py-2.5 px-3 rounded-xl transition-all shadow-sm"
                            >
                              <Send className="w-3.5 h-3.5 shrink-0" />
                              <span>Gửi tin Zalo hoàn thành dịch vụ</span>
                            </button>
                          )}
                          <div className="flex items-center gap-2.5 w-full">
                            <button
                              type="button"
                              onClick={() => navigate('/ktv/report', { state: { editReportId: r.id } })}
                              className="flex-1 min-h-[40px] flex items-center justify-center gap-1.5 text-xs text-blue-700 hover:text-blue-800 font-bold py-2 px-3 bg-blue-50 hover:bg-blue-100 rounded-xl transition-colors border border-blue-200/70"
                            >
                              <Edit className="w-3.5 h-3.5 shrink-0" />
                              <span>Sửa báo cáo</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleExpand(r.id)}
                              className="flex-1 min-h-[40px] flex items-center justify-center gap-1.5 text-xs text-gray-600 hover:text-gray-800 font-bold py-2 px-3 bg-gray-50 hover:bg-gray-100 rounded-xl transition-colors border border-gray-200"
                            >
                              {isExpanded ? (
                                <>
                                  <span>Thu gọn</span>
                                  <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                                </>
                              ) : (
                                <>
                                  <span>Chi tiết</span>
                                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {/* ──────────────────────────────────────────────────────── */}
          {/* Tab 2: Thống kê công việc */}
          {/* ──────────────────────────────────────────────────────── */}
          {activeTab === 'stats' && (
            <div className="flex flex-col gap-5">
              {/* Bộ lọc Thống kê */}
              <div className="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col gap-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-center justify-between bg-slate-50 border border-gray-200 rounded-xl px-3 py-2 focus-within:bg-white focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 transition-all">
                    <span className="text-xs font-semibold text-gray-500 mr-2 shrink-0">Từ ngày</span>
                    <input
                      type="date"
                      className="bg-transparent border-none outline-none text-gray-800 cursor-pointer focus:ring-0 text-xs sm:text-sm font-bold text-right"
                      value={startDate}
                      onChange={e => setStartDate(e.target.value)}
                    />
                  </label>
                  <label className="flex items-center justify-between bg-slate-50 border border-gray-200 rounded-xl px-3 py-2 focus-within:bg-white focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 transition-all">
                    <span className="text-xs font-semibold text-gray-500 mr-2 shrink-0">Đến ngày</span>
                    <input
                      type="date"
                      className="bg-transparent border-none outline-none text-gray-800 cursor-pointer focus:ring-0 text-xs sm:text-sm font-bold text-right"
                      value={endDate}
                      onChange={e => setEndDate(e.target.value)}
                    />
                  </label>
                </div>

                {/* Checkboxes inline */}
                <div className="flex items-center justify-start gap-4 sm:gap-6 flex-wrap pt-2.5 border-t border-gray-100">
                  <label className="flex items-center gap-2 cursor-pointer select-none text-xs sm:text-sm text-gray-700 font-semibold group">
                    <input
                      type="checkbox"
                      className="rounded border-gray-300 accent-[#1B3A6B] w-4 h-4 cursor-pointer"
                      checked={showPending}
                      onChange={e => setShowPending(e.target.checked)}
                    />
                    <span className="group-hover:text-[#1B3A6B] transition-colors">Chưa làm</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none text-xs sm:text-sm text-gray-700 font-semibold group">
                    <input
                      type="checkbox"
                      className="rounded border-gray-300 accent-[#1B3A6B] w-4 h-4 cursor-pointer"
                      checked={showProgress}
                      onChange={e => setShowProgress(e.target.checked)}
                    />
                    <span className="group-hover:text-[#1B3A6B] transition-colors">Đang làm</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none text-xs sm:text-sm text-gray-700 font-semibold group">
                    <input
                      type="checkbox"
                      className="rounded border-gray-300 accent-[#1B3A6B] w-4 h-4 cursor-pointer"
                      checked={showCompleted}
                      onChange={e => setShowCompleted(e.target.checked)}
                    />
                    <span className="group-hover:text-[#1B3A6B] transition-colors">Hoàn thành</span>
                  </label>
                </div>
              </div>

              {statsLoading ? (
                <div className="bg-white rounded-2xl border border-gray-100 shadow-sm py-14 flex flex-col items-center justify-center gap-2.5">
                  <Loader2 className="w-7 h-7 animate-spin text-[#1B3A6B]" />
                  <span className="text-xs text-gray-500 font-medium">Đang tải thống kê công việc...</span>
                </div>
              ) : !stats ? (
                <div className="bg-white rounded-2xl border border-gray-200/80 shadow-sm text-center py-10 text-gray-500 text-sm">
                  Không thể tải dữ liệu thống kê. Vui lòng thử lại.
                </div>
              ) : (
                <>
                  {/* Thống kê Tổng quan (4 hộp màu, 2x2 trên mobile hẹp & 4 cột trên sm+) */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3.5">
                    <div className="bg-[#F64E60] text-white rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col items-center justify-center text-center">
                      <strong className="text-2xl sm:text-3xl font-extrabold leading-tight">
                        {getFilteredSummary().total}
                      </strong>
                      <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider opacity-95 mt-1">
                        Tổng cộng
                      </span>
                    </div>
                    <div className="bg-[#FFA800] text-white rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col items-center justify-center text-center">
                      <strong className="text-2xl sm:text-3xl font-extrabold leading-tight">
                        {getFilteredSummary().pending}
                      </strong>
                      <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider opacity-95 mt-1">
                        Chưa làm
                      </span>
                    </div>
                    <div className="bg-[#1BC5BD] text-white rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col items-center justify-center text-center">
                      <strong className="text-2xl sm:text-3xl font-extrabold leading-tight">
                        {getFilteredSummary().progress}
                      </strong>
                      <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider opacity-95 mt-1">
                        Đang làm
                      </span>
                    </div>
                    <div className="bg-[#3699FF] text-white rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col items-center justify-center text-center">
                      <strong className="text-2xl sm:text-3xl font-extrabold leading-tight">
                        {getFilteredSummary().completed}
                      </strong>
                      <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider opacity-95 mt-1">
                        Hoàn thành
                      </span>
                    </div>
                  </div>

                  {/* Chart 1: Trạng thái theo loại công việc */}
                  <div className="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5 shadow-sm">
                    <h3 className="font-bold text-sm text-gray-800 border-b pb-3 mb-4">
                      📊 Phân loại công việc theo trạng thái
                    </h3>

                    {(() => {
                      const { list, limitVal, ticks } = getChart1Data();
                      if (list.length === 0) {
                        return (
                          <p className="text-center py-6 text-xs text-gray-400">
                            Không có dữ liệu công việc trong khoảng thời gian này
                          </p>
                        );
                      }

                      return (
                        <div className="flex flex-col gap-4">
                          <div className="relative pl-24 sm:pl-32 pr-3 pb-1">
                            {/* Grid Lines */}
                            <div className="absolute inset-y-0 left-24 sm:left-32 right-3 pointer-events-none">
                              {ticks.map(tick => {
                                const leftPercent = (tick / limitVal) * 100;
                                return (
                                  <div
                                    key={tick}
                                    className="absolute top-0 bottom-0 border-l border-gray-200 border-dashed h-full"
                                    style={{ left: `${leftPercent}%` }}
                                  />
                                );
                              })}
                            </div>

                            {/* Bars */}
                            <div className="flex flex-col gap-3 relative z-10 pt-1">
                              {list.map((item: any) => {
                                const total = item.total || 1;
                                const barWidthPercent = Math.min(100, (total / limitVal) * 100);
                                const pendingW = (item.pending / total) * 100;
                                const progressW = (item.progress / total) * 100;
                                const completedW = (item.completed / total) * 100;
                                const shortLabel = formatShortWorkTypeLabel(item.name);

                                return (
                                  <div key={item.name} className="flex items-center min-h-[26px]">
                                    <div
                                      className="w-24 sm:w-32 -ml-24 sm:-ml-32 pr-2.5 text-[11px] font-bold text-gray-600 text-right leading-tight line-clamp-2"
                                      title={item.name}
                                    >
                                      {shortLabel}
                                    </div>
                                    <div className="flex-1 h-5 relative">
                                      <div
                                        className="h-full bg-gray-50 rounded-md overflow-hidden flex border border-gray-100"
                                        style={{ width: `${barWidthPercent}%`, minWidth: '18px' }}
                                      >
                                        {item.pending > 0 && (
                                          <div
                                            style={{ width: `${pendingW}%` }}
                                            className="bg-[#FFA800] h-full flex items-center justify-center text-[10px] font-bold text-white overflow-hidden"
                                            title={`Chưa làm: ${item.pending}`}
                                          >
                                            {(barWidthPercent * pendingW) / 100 >= 8 ? item.pending : ''}
                                          </div>
                                        )}
                                        {item.progress > 0 && (
                                          <div
                                            style={{ width: `${progressW}%` }}
                                            className="bg-[#1BC5BD] h-full flex items-center justify-center text-[10px] font-bold text-white overflow-hidden"
                                            title={`Đang làm: ${item.progress}`}
                                          >
                                            {(barWidthPercent * progressW) / 100 >= 8 ? item.progress : ''}
                                          </div>
                                        )}
                                        {item.completed > 0 && (
                                          <div
                                            style={{ width: `${completedW}%` }}
                                            className="bg-[#3699FF] h-full flex items-center justify-center text-[10px] font-bold text-white overflow-hidden"
                                            title={`Hoàn thành: ${item.completed}`}
                                          >
                                            {(barWidthPercent * completedW) / 100 >= 8 ? item.completed : ''}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>

                          {/* X-Axis Labels */}
                          <div className="relative ml-24 sm:ml-32 mr-3 h-4 text-[10px] text-gray-400">
                            {ticks.map(tick => {
                              const leftPercent = (tick / limitVal) * 100;
                              return (
                                <span
                                  key={tick}
                                  className="absolute -translate-x-1/2 font-bold whitespace-nowrap"
                                  style={{ left: `${leftPercent}%` }}
                                >
                                  {tick}
                                </span>
                              );
                            })}
                          </div>
                          <div className="text-center text-[11px] font-bold text-gray-400 uppercase tracking-wider -mt-1">
                            Số lượng công việc
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Chart 2: Đúng hẹn vs Trễ hẹn */}
                  {stats.delaySummary && (
                    <div className="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5 shadow-sm">
                      <h3 className="font-bold text-sm text-gray-800 border-b pb-3 mb-4">
                        📅 Tỷ lệ Đúng hẹn / Trễ hẹn so với lịch hẹn
                      </h3>

                      {/* Legend (2 boxes side-by-side) */}
                      <div className="grid grid-cols-2 gap-3 sm:gap-4 mb-5">
                        <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-3 flex flex-col items-center justify-center text-center">
                          <span className="text-[10px] font-bold text-emerald-800 mb-1 uppercase tracking-wider flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded bg-[#1BC5BD]"></span> Đúng hẹn
                          </span>
                          <strong className="text-base sm:text-lg font-extrabold text-[#1BC5BD]">
                            {stats.delaySummary.onTime} ({stats.delaySummary.onTimePercent}%)
                          </strong>
                        </div>
                        <div className="bg-rose-50 border border-rose-100 rounded-xl p-3 flex flex-col items-center justify-center text-center">
                          <span className="text-[10px] font-bold text-rose-800 mb-1 uppercase tracking-wider flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded bg-[#F64E60]"></span> Trễ hẹn
                          </span>
                          <strong className="text-base sm:text-lg font-extrabold text-[#F64E60]">
                            {stats.delaySummary.late} ({stats.delaySummary.latePercent}%)
                          </strong>
                        </div>
                      </div>

                      {(() => {
                        const { list, limitVal, ticks } = getChart2Data();
                        if (list.length === 0) {
                          return (
                            <p className="text-center py-6 text-xs text-gray-400">
                              Không có dữ liệu lịch hẹn trong khoảng thời gian này
                            </p>
                          );
                        }

                        return (
                          <div className="flex flex-col gap-4">
                            <div className="relative pl-24 sm:pl-32 pr-3 pb-1">
                              {/* Grid Lines */}
                              <div className="absolute inset-y-0 left-24 sm:left-32 right-3 pointer-events-none">
                                {ticks.map(tick => {
                                  const leftPercent = (tick / limitVal) * 100;
                                  return (
                                    <div
                                      key={tick}
                                      className="absolute top-0 bottom-0 border-l border-gray-200 border-dashed h-full"
                                      style={{ left: `${leftPercent}%` }}
                                    />
                                  );
                                })}
                              </div>

                              {/* Bars */}
                              <div className="flex flex-col gap-3 relative z-10 pt-1">
                                {list.map((item: any) => {
                                  const total = item.total || 1;
                                  const barWidthPercent = Math.min(100, (total / limitVal) * 100);
                                  const onTimeW = (item.onTime / total) * 100;
                                  const lateW = (item.late / total) * 100;
                                  const shortLabel = formatShortWorkTypeLabel(item.name);

                                  return (
                                    <div key={item.name} className="flex items-center min-h-[26px]">
                                      <div
                                        className="w-24 sm:w-32 -ml-24 sm:-ml-32 pr-2.5 text-[11px] font-bold text-gray-600 text-right leading-tight line-clamp-2"
                                        title={item.name}
                                      >
                                        {shortLabel}
                                      </div>
                                      <div className="flex-1 h-5 relative">
                                        <div
                                          className="h-full bg-gray-50 rounded-md overflow-hidden flex border border-gray-100"
                                          style={{ width: `${barWidthPercent}%`, minWidth: '18px' }}
                                        >
                                          {item.onTime > 0 && (
                                            <div
                                              style={{ width: `${onTimeW}%` }}
                                              className="bg-[#1BC5BD] h-full flex items-center justify-center text-[10px] font-bold text-white overflow-hidden"
                                              title={`Đúng hẹn: ${item.onTime}`}
                                            >
                                              {(barWidthPercent * onTimeW) / 100 >= 8 ? item.onTime : ''}
                                            </div>
                                          )}
                                          {item.late > 0 && (
                                            <div
                                              style={{ width: `${lateW}%` }}
                                              className="bg-[#F64E60] h-full flex items-center justify-center text-[10px] font-bold text-white overflow-hidden"
                                              title={`Trễ hẹn: ${item.late}`}
                                            >
                                              {(barWidthPercent * lateW) / 100 >= 8 ? item.late : ''}
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>

                            {/* X-Axis Labels */}
                            <div className="relative ml-24 sm:ml-32 mr-3 h-4 text-[10px] text-gray-400">
                              {ticks.map(tick => {
                                const leftPercent = (tick / limitVal) * 100;
                                return (
                                  <span
                                    key={tick}
                                    className="absolute -translate-x-1/2 font-bold whitespace-nowrap"
                                    style={{ left: `${leftPercent}%` }}
                                  >
                                    {tick}
                                  </span>
                                );
                              })}
                            </div>
                            <div className="text-center text-[11px] font-bold text-gray-400 uppercase tracking-wider -mt-1">
                              Số lượng công việc
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* Accordion List: Số ca hoàn thành hàng ngày */}
                  {stats.dailyBreakdown && stats.dailyBreakdown.length > 0 && (
                    <div className="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5 shadow-sm">
                      <h3 className="font-bold text-sm text-gray-800 border-b pb-3 mb-4">
                        📋 Số ca hoàn thành hàng ngày trong kỳ
                      </h3>
                      <div className="flex flex-col gap-2.5 max-h-[350px] overflow-y-auto pr-1">
                        {stats.dailyBreakdown.map((day: any) => (
                          <div
                            key={day.date}
                            className="flex flex-col p-3.5 bg-slate-50 border border-gray-200/80 rounded-xl gap-2 hover:bg-slate-100/70 transition-all duration-200"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full bg-blue-500 shrink-0"></span>
                                <strong className="text-sm text-gray-800">{day.date}</strong>
                              </div>
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800 shrink-0">
                                {day.total} ca hoàn thành
                              </span>
                            </div>
                            {day.workTypes && day.workTypes.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5 mt-0.5">
                                {day.workTypes.map((wt: any, idx: number) => (
                                  <span
                                    key={idx}
                                    className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-white border border-gray-200 text-gray-700 shadow-sm"
                                  >
                                    {wt.name}: <span className="ml-1 font-bold text-blue-600">{wt.count}</span>
                                  </span>
                                ))}
                              </div>
                            ) : (
                              day.details && (
                                <span className="text-[11px] text-gray-400 font-normal italic">
                                  ({day.details})
                                </span>
                              )
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </PullToRefresh>

      {/* Modal Kích hoạt Bảo hành ZNS */}
      {showActivationModal &&
        activationData &&
        createPortal(
          <div className="fixed inset-0 z-[9999] overflow-y-auto bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6">
            <div className="bg-white rounded-2xl max-w-md w-full my-auto overflow-hidden shadow-2xl border border-gray-200 border-t-4 border-t-[#1B3A6B] flex flex-col max-h-[90vh] animate-fade-in">
              {activationStep === 1 ? (
                <>
                  {/* Step 1: Xác nhận thông tin gửi */}
                  <div className="p-4 sm:p-5 border-b border-gray-100 flex justify-between items-center bg-gray-50/80 shrink-0">
                    <div className="text-left min-w-0 pr-2">
                      <h3 className="font-bold text-gray-800 text-base">
                        {activationData.isServiceJob ? 'Xác Nhận Hoàn Thành Dịch Vụ' : 'Kích Hoạt Bảo Hành'}
                      </h3>
                      <p className="text-[11px] text-gray-500 mt-0.5">
                        {activationData.isServiceJob
                          ? `Xác nhận gửi tin nhắn Zalo cho Khách hàng (${
                              activationData.workType?.trim().toLowerCase() === 'thay lọc' ||
                              activationData.workType?.trim().toLowerCase() === 'thay lõi'
                                ? 'Mẫu Zalo OA 643643'
                                : 'Mẫu Zalo OA 663746'
                            })`
                          : 'Xác nhận thông tin gửi tin nhắn Zalo ZNS'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowActivationModal(false)}
                      className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-400 hover:text-gray-600 transition-colors shrink-0"
                    >
                      <X size={20} />
                    </button>
                  </div>

                  <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-4 text-left min-h-0">
                    {activationData.isServiceJob ? (
                      <div className="border border-blue-100 rounded-xl p-3.5 sm:p-4 bg-blue-50/30 space-y-2 text-left">
                        <div className="flex items-center justify-between gap-2 border-b border-blue-100/70 pb-1.5">
                          <h4 className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">
                            THÔNG TIN DỊCH VỤ HOÀN THÀNH
                          </h4>
                          <span className="text-[10px] font-bold text-blue-700 bg-blue-100 px-2 py-0.5 rounded-full shrink-0">
                            {activationData.workType?.trim().toLowerCase() === 'thay lọc' ||
                            activationData.workType?.trim().toLowerCase() === 'thay lõi'
                              ? 'Zalo OA 643643'
                              : 'Zalo OA 663746'}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5 text-xs text-gray-600 pt-1">
                          <span className="font-medium text-gray-500">Mã dịch vụ:</span>
                          <span className="col-span-2 font-mono font-bold text-blue-700 text-sm tracking-wider">
                            {activationData.serviceCode || '---'}
                          </span>

                          <span className="font-medium text-gray-500">Loại ca:</span>
                          <span className="col-span-2 font-semibold text-gray-800">{activationData.workType}</span>

                          <span className="font-medium text-gray-500">Tổng tiền thu:</span>
                          <span className="col-span-2 font-bold text-emerald-600 text-sm">
                            {new Intl.NumberFormat('vi-VN').format(activationData.totalCollected || 0)} đ
                          </span>

                          {activationData.productName && (
                            <>
                              <span className="font-medium text-gray-500">Linh kiện/máy:</span>
                              <span className="col-span-2 text-gray-700 font-medium leading-relaxed break-words">
                                {activationData.productName}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="border border-blue-100 rounded-xl p-3.5 sm:p-4 bg-blue-50/30 space-y-2 text-left">
                        <h4 className="text-[10px] font-bold text-gray-400 uppercase tracking-wider border-b border-blue-100/70 pb-1.5">
                          THÔNG TIN SẢN PHẨM
                        </h4>
                        <p className="text-sm font-bold text-gray-800 leading-snug break-words">
                          {activationData.productName || activationData.model}
                        </p>
                        <div className="grid grid-cols-3 gap-1.5 text-xs text-gray-600 pt-1.5 border-t border-blue-100/50 mt-2">
                          <span className="font-medium text-gray-500">Serial:</span>
                          <span className="col-span-2 font-mono font-bold text-blue-700 break-all">
                            {activationData.serialNumber}
                          </span>

                          {activationData.model &&
                            activationData.model !== (activationData.productName || activationData.model) && (
                              <>
                                <span className="font-medium text-gray-500">Model:</span>
                                <span className="col-span-2 font-semibold text-gray-800">{activationData.model}</span>
                              </>
                            )}

                          <span className="font-medium text-gray-500">Bảo hành:</span>
                          <span className="col-span-2 font-semibold text-gray-800">{warrantyDurationText}</span>

                          <span className="font-medium text-gray-500">Đến ngày:</span>
                          <span className="col-span-2 font-bold text-red-600">{warrantyExpiryDateStr || '---'}</span>
                        </div>
                      </div>
                    )}

                    {/* THÔNG TIN KHÁCH HÀNG Card */}
                    <div className="border border-gray-100 rounded-xl p-3.5 sm:p-4 space-y-2 bg-white text-left">
                      <h4 className="text-[10px] font-bold text-gray-400 uppercase tracking-wider border-b border-gray-100 pb-1.5">
                        THÔNG TIN KHÁCH HÀNG
                      </h4>

                      <div className="grid grid-cols-3 gap-1.5 text-xs text-gray-600">
                        <span className="font-medium text-gray-500">Họ tên:</span>
                        <span className="col-span-2 font-semibold text-gray-800 break-words">
                          {activationData.customerName || '---'}
                        </span>

                        <span className="font-medium text-gray-500">Số điện thoại:</span>
                        <span className="col-span-2 font-semibold text-gray-800">
                          {activationData.customerPhone || znsPhone || '---'}
                        </span>

                        <span className="font-medium text-gray-500">Địa chỉ:</span>
                        <span className="col-span-2 text-gray-700 leading-relaxed break-words">
                          {activationData.address || '---'}
                        </span>
                      </div>
                    </div>

                    {/* Gửi tin nhắn Input */}
                    <div className="space-y-1.5 text-left">
                      <label className="block text-xs font-bold text-gray-600 uppercase tracking-wider">
                        SỐ ĐIỆN THOẠI NHẬN TIN ZALO
                      </label>
                      <input
                        type="tel"
                        className="w-full font-semibold text-sm tracking-wider px-3.5 py-2.5 border border-gray-200 rounded-xl bg-white text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 transition-all"
                        value={znsPhone}
                        onChange={e => setZnsPhone(e.target.value)}
                        placeholder="Nhập số điện thoại nhận Zalo..."
                      />
                      <p className="text-[10px] text-gray-400 leading-relaxed mt-1">
                        ⚠️ KTV có thể thay đổi SĐT này nếu khách hàng dùng số Zalo khác SĐT đăng ký đơn hàng.
                      </p>
                    </div>
                  </div>

                  <div className="p-4 bg-gray-50 border-t border-gray-100 shrink-0 flex">
                    <button
                      type="button"
                      className="w-full min-h-[44px] py-2.5 px-4 text-sm bg-[#1B3A6B] hover:bg-[#2A518E] active:scale-[0.98] text-white rounded-xl font-semibold flex justify-center items-center gap-2 shadow-sm transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                      onClick={handleSendZns}
                      disabled={znsSending}
                    >
                      {znsSending ? (
                        <>
                          <Loader2 size={16} className="animate-spin" />
                          <span>Đang phát tin...</span>
                        </>
                      ) : activationData.isServiceJob ? (
                        <>
                          <Send size={17} />
                          <span>Xác nhận & Gửi tin nhắn Zalo</span>
                        </>
                      ) : (
                        <>
                          <ShieldCheck size={18} />
                          <span>Kích hoạt bảo hành</span>
                        </>
                      )}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* Step 2: Gửi tin nhắn thành công! */}
                  <div className="p-6 text-center space-y-4 overflow-y-auto flex-1 min-h-0">
                    <div className="w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center mx-auto text-emerald-600 shadow-sm shrink-0">
                      <CheckCircle size={36} />
                    </div>

                    <div className="space-y-1">
                      <h3 className="font-bold text-gray-800 text-lg">
                        {activationData.isServiceJob
                          ? 'Gửi tin nhắn dịch vụ thành công!'
                          : 'Kích hoạt bảo hành thành công!'}
                      </h3>
                      <p className="text-xs text-gray-500 px-4 leading-relaxed">
                        {activationData.isServiceJob
                          ? `Tin nhắn xác nhận hoàn thành dịch vụ (Mã ${activationData.serviceCode || ''}) đã gửi đến Zalo:`
                          : 'Tin nhắn thông báo kích hoạt bảo hành đã được gửi đến số Zalo:'}
                      </p>
                      <p className="text-base font-bold text-blue-600 tracking-wider mt-1">{znsPhone}</p>
                    </div>

                    <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-4 text-left text-xs text-emerald-900 leading-relaxed max-w-sm mx-auto space-y-1">
                      <p className="font-medium">
                        KTV hướng dẫn khách hàng kiểm tra tin nhắn Zalo từ OA <strong>Pure Vita</strong>.
                      </p>
                      <p className="font-semibold text-emerald-800 pt-1">Xin cảm ơn!</p>
                    </div>
                  </div>

                  <div className="p-4 bg-gray-50 border-t border-gray-100 shrink-0 flex gap-3">
                    <button
                      type="button"
                      className="flex-1 min-h-[44px] py-2.5 text-sm bg-[#1B3A6B] hover:bg-[#2A518E] text-white rounded-xl font-semibold transition-all"
                      onClick={() => {
                        setShowActivationModal(false);
                        loadReports();
                      }}
                    >
                      Đóng
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
