import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, Layers, List, Search, Sparkles, X } from 'lucide-react';

export type RateType =
  | 'giaoHang'
  | 'baoHanh'
  | 'suaChua'
  | 'thayLoc'
  | 'lapDat'
  | 'giaoHangLapDat'
  | 'thaoLapLai';

export type RateTable = Partial<Record<RateType, number>>;

export interface StationTariffItem {
  id: string;
  name: string;
  contactName?: string;
  phones?: string[];
  rates: RateTable;
  kmRate?: number | null;
  freeKm?: number | null;
  noDistanceFee?: boolean;
  note?: string;
}

export interface TariffDefaults {
  partnerRates: Record<RateType, number>;
  kmRate: number;
  freeKm: number;
}

export interface TariffGroup {
  key: string;
  headline: string;
  compactBadge: string;
  distanceLabel: string;
  noDistanceFee: boolean;
  isZero: boolean;
  stations: StationTariffItem[];
  totalAssigned: number;
  representative: StationTariffItem;
  searchTokens: string;
}

/** Chuẩn hóa chuỗi tiếng Việt không dấu để tìm kiếm nhanh */
function normText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

function fmtK(v: number): string {
  if (v === 0) return '0';
  if (v >= 1000 && v % 1000 === 0) return `${v / 1000}k`;
  if (v >= 1000 && v % 100 === 0) return `${(v / 1000).toFixed(1)}k`;
  return v.toLocaleString('vi-VN');
}

function effectiveStationValues(s: StationTariffItem, defaults: TariffDefaults) {
  const r = {
    giaoHang: s.rates.giaoHang ?? defaults.partnerRates.giaoHang,
    baoHanh: s.rates.baoHanh ?? defaults.partnerRates.baoHanh,
    suaChua: s.rates.suaChua ?? defaults.partnerRates.suaChua,
    thayLoc: s.rates.thayLoc ?? defaults.partnerRates.thayLoc,
    lapDat: s.rates.lapDat ?? defaults.partnerRates.lapDat,
    giaoHangLapDat: s.rates.giaoHangLapDat ?? defaults.partnerRates.giaoHangLapDat,
    thaoLapLai: s.rates.thaoLapLai ?? defaults.partnerRates.thaoLapLai,
  };
  const kmRate = s.kmRate ?? defaults.kmRate;
  const freeKm = s.freeKm ?? defaults.freeKm;
  const noDistanceFee = Boolean(s.noDistanceFee);
  return { r, kmRate, freeKm, noDistanceFee };
}

export function formatStationSummary(s: StationTariffItem, defaults: TariffDefaults) {
  const { r, kmRate, freeKm, noDistanceFee } = effectiveStationValues(s, defaults);
  const isZero =
    r.lapDat === 0 &&
    r.giaoHangLapDat === 0 &&
    r.baoHanh === 0 &&
    r.suaChua === 0 &&
    r.thayLoc === 0;

  let headline = '';
  let compactBadge = '';

  if (isZero) {
    headline = 'Chưa có đơn giá (0đ)';
    compactBadge = '0đ';
  } else {
    const installPart =
      r.lapDat === r.giaoHangLapDat
        ? `Lắp ${fmtK(r.lapDat)}`
        : `Lắp ${fmtK(r.lapDat)} · G+L ${fmtK(r.giaoHangLapDat)}`;

    const servicePart =
      r.baoHanh === r.suaChua && r.baoHanh === r.thayLoc
        ? `BH/SC/TL ${fmtK(r.baoHanh)}`
        : `BH ${fmtK(r.baoHanh)} · SC ${fmtK(r.suaChua)} · TL ${fmtK(r.thayLoc)}`;

    headline = `${installPart} · ${servicePart}`;
    compactBadge = `${fmtK(r.lapDat)}/${fmtK(r.baoHanh)}`;
  }

  const distanceLabel = noDistanceFee
    ? 'Không tính km'
    : kmRate === 0
      ? '0đ/km'
      : `${fmtK(kmRate)}/km · miễn ${freeKm}km`;

  const compactDistance = noDistanceFee ? 'Ko km' : kmRate === 0 ? '0đ/km' : `${fmtK(kmRate)}/km`;

  return {
    isZero,
    headline,
    compactBadge: isZero ? '0đ' : `${compactBadge} · ${compactDistance}`,
    distanceLabel,
    noDistanceFee,
    r,
    kmRate,
    freeKm,
  };
}

/** Gom nhóm danh sách biểu phí theo đúng khung giá (chỉ ở tầng hiển thị, không thay đổi dữ liệu) */
export function buildTariffGroups(
  stations: StationTariffItem[],
  assignedCount: Record<string, number>,
  defaults: TariffDefaults
): {
  groups: TariffGroup[];
  zeroGroups: TariffGroup[];
  stationById: Map<string, StationTariffItem>;
  summaryById: Map<string, ReturnType<typeof formatStationSummary>>;
} {
  const stationById = new Map<string, StationTariffItem>();
  const summaryById = new Map<string, ReturnType<typeof formatStationSummary>>();
  const map = new Map<string, { stations: StationTariffItem[]; summary: ReturnType<typeof formatStationSummary> }>();

  for (const s of stations) {
    stationById.set(s.id, s);
    const summary = formatStationSummary(s, defaults);
    summaryById.set(s.id, summary);
    const fp = JSON.stringify({
      r: summary.r,
      kmRate: summary.kmRate,
      freeKm: summary.freeKm,
      noDistanceFee: summary.noDistanceFee,
    });
    const entry = map.get(fp);
    if (entry) {
      entry.stations.push(s);
    } else {
      map.set(fp, { stations: [s], summary });
    }
  }

  const allGroups: TariffGroup[] = [];
  for (const [key, { stations: list, summary }] of map.entries()) {
    const sorted = [...list].sort((a, b) => {
      const diff = (assignedCount[b.id] || 0) - (assignedCount[a.id] || 0);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name, 'vi');
    });
    const totalAssigned = sorted.reduce((acc, s) => acc + (assignedCount[s.id] || 0), 0);
    const priceNums = [
      summary.r.lapDat,
      summary.r.giaoHangLapDat,
      summary.r.baoHanh,
      summary.r.suaChua,
      summary.r.thayLoc,
      summary.kmRate,
      summary.freeKm,
    ]
      .flatMap(n => [String(n), fmtK(n)])
      .join(' ');
    const searchTokens = normText(
      `${summary.headline} ${summary.distanceLabel} ${summary.noDistanceFee ? 'ko km khong tinh km' : ''} ${priceNums}`
    );

    allGroups.push({
      key,
      headline: summary.headline,
      compactBadge: summary.compactBadge,
      distanceLabel: summary.distanceLabel,
      noDistanceFee: summary.noDistanceFee,
      isZero: summary.isZero,
      stations: sorted,
      totalAssigned,
      representative: sorted[0],
      searchTokens,
    });
  }

  allGroups.sort((a, b) => {
    if (a.isZero !== b.isZero) return a.isZero ? 1 : -1;
    if (b.stations.length !== a.stations.length) return b.stations.length - a.stations.length;
    if (b.totalAssigned !== a.totalAssigned) return b.totalAssigned - a.totalAssigned;
    return a.headline.localeCompare(b.headline, 'vi');
  });

  return {
    groups: allGroups.filter(g => !g.isZero),
    zeroGroups: allGroups.filter(g => g.isZero),
    stationById,
    summaryById,
  };
}

function stationMatchesQuery(s: StationTariffItem, qNorm: string, groupTokens?: string): boolean {
  if (!qNorm) return true;
  const hay = normText(
    `${s.name} ${s.contactName || ''} ${(s.phones || []).join(' ')} ${s.note || ''}`
  );
  const terms = qNorm.split(/\s+/).filter(Boolean);
  return terms.every(t => hay.includes(t) || (groupTokens ? groupTokens.includes(t) : false));
}

function matchKtvStation(s: StationTariffItem, ktvStationHint?: string | null, ktvName?: string): number {
  let score = 0;
  const stNorm = normText(s.name);
  const contactNorm = normText(s.contactName || '');
  if (ktvName) {
    const nameNorm = normText(ktvName);
    if (nameNorm && (contactNorm.includes(nameNorm) || stNorm.includes(nameNorm))) {
      score += 3;
    }
  }
  if (ktvStationHint) {
    const hintNorm = normText(ktvStationHint)
      .replace(/^tp\.?\s*/i, '')
      .replace(/^tinh\s+/i, '')
      .trim();
    const stClean = stNorm.replace(/^tp\.?\s*/i, '').replace(/^hcm$/, 'ho chi minh');
    const hintClean = hintNorm === 'ho chi minh' ? 'hcm' : hintNorm;
    if (
      hintNorm &&
      (stNorm.includes(hintNorm) ||
        hintNorm.includes(stClean) ||
        (hintClean && stNorm.includes(hintClean)))
    ) {
      score += 2;
    }
  }
  return score;
}

interface Props {
  value: string | null | undefined;
  stations: StationTariffItem[];
  groups: TariffGroup[];
  zeroGroups: TariffGroup[];
  stationById: Map<string, StationTariffItem>;
  summaryById: Map<string, ReturnType<typeof formatStationSummary>>;
  assignedCount: Record<string, number>;
  ktvStationHint?: string | null;
  ktvName?: string;
  onChange: (stationId: string | null) => void;
}

export default function StationTariffSelect({
  value,
  stations,
  groups,
  zeroGroups,
  stationById,
  summaryById,
  assignedCount,
  ktvStationHint,
  ktvName,
  onChange,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grouped' | 'flat'>('grouped');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [showZero, setShowZero] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; openUp: boolean } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedStation = value ? stationById.get(value) || null : null;
  const selectedSummary = value ? summaryById.get(value) || null : null;

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const panelWidth = Math.min(430, window.innerWidth - 16);
    const panelHeight = 430;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < panelHeight && rect.top > spaceBelow;
    let left = rect.left;
    if (left + panelWidth > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - panelWidth - 8);
    }
    const top = openUp ? Math.max(8, rect.top - panelHeight - 4) : rect.bottom + 4;
    setPos({ top, left, width: panelWidth, openUp });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const t = setTimeout(() => searchInputRef.current?.focus(), 10);

    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScrollOrResize = (e: Event) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) return;
      updatePosition();
    };

    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open]);

  const handleSelect = (stationId: string | null) => {
    onChange(stationId);
    setOpen(false);
    setQuery('');
  };

  const qNorm = useMemo(() => normText(query), [query]);

  // Gợi ý theo trạm / tên KTV (chỉ hiện khi chưa nhập ô tìm kiếm)
  const suggestedStations = useMemo(() => {
    if (!open || qNorm) return [];
    const scored = stations
      .map(s => ({ s, score: matchKtvStation(s, ktvStationHint, ktvName) }))
      .filter(x => x.score > 0 && !summaryById.get(x.s.id)?.isZero)
      .sort((a, b) => b.score - a.score || (assignedCount[b.s.id] || 0) - (assignedCount[a.s.id] || 0));
    return scored.slice(0, 4).map(x => x.s);
  }, [open, qNorm, stations, ktvStationHint, ktvName, summaryById, assignedCount]);

  // Chọn trạm đại diện cho 1 khung giá: ưu tiên trạm khớp tỉnh/tên KTV nếu có trong khung đó
  const pickStationForGroup = (g: TariffGroup): StationTariffItem => {
    if (value && g.stations.some(s => s.id === value)) {
      return stationById.get(value) || g.representative;
    }
    const matched = g.stations
      .map(s => ({ s, score: matchKtvStation(s, ktvStationHint, ktvName) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score);
    if (matched.length > 0) return matched[0].s;
    return g.representative;
  };

  // Lọc nhóm theo từ khóa tìm kiếm
  const filteredGroups = useMemo(() => {
    if (!qNorm) return groups.map(g => ({ group: g, matchedStations: g.stations, matchedByPrice: false }));
    const out: { group: TariffGroup; matchedStations: StationTariffItem[]; matchedByPrice: boolean }[] = [];
    for (const g of groups) {
      const terms = qNorm.split(/\s+/).filter(Boolean);
      const priceMatch = terms.every(t => g.searchTokens.includes(t));
      const matchedStations = g.stations.filter(s => stationMatchesQuery(s, qNorm, g.searchTokens));
      if (priceMatch || matchedStations.length > 0) {
        out.push({
          group: g,
          matchedStations: matchedStations.length > 0 ? matchedStations : g.stations,
          matchedByPrice: priceMatch,
        });
      }
    }
    return out;
  }, [groups, qNorm]);

  const filteredZeroStations = useMemo(() => {
    const allZero = zeroGroups.flatMap(g => g.stations);
    if (!qNorm) return allZero;
    return allZero.filter(s => stationMatchesQuery(s, qNorm, '0 0d chua co gia'));
  }, [zeroGroups, qNorm]);

  const filteredFlatStations = useMemo(() => {
    if (viewMode !== 'flat') return [];
    const nonZero: StationTariffItem[] = [];
    const zero: StationTariffItem[] = [];
    for (const s of stations) {
      const sum = summaryById.get(s.id);
      const tokens = sum ? normText(`${sum.headline} ${sum.distanceLabel} ${sum.compactBadge}`) : '';
      if (!stationMatchesQuery(s, qNorm, tokens)) continue;
      if (sum?.isZero) zero.push(s);
      else nonZero.push(s);
    }
    return [...nonZero, ...zero];
  }, [viewMode, stations, qNorm, summaryById]);

  const toggleGroup = (key: string) => {
    setExpandedGroups(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const tooltipText = selectedStation && selectedSummary
    ? `${selectedStation.name}${selectedStation.contactName ? ` · ${selectedStation.contactName}` : ''}\n${selectedSummary.headline} · ${selectedSummary.distanceLabel}`
    : 'Chưa chọn biểu phí trạm (dùng bảng giá mặc định)';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={tooltipText}
        onClick={() => setOpen(o => !o)}
        className={`group w-[195px] px-2 py-1 rounded-lg border text-left transition-all flex items-center justify-between gap-1.5 cursor-pointer ${
          open
            ? 'border-[#2563EB] ring-2 ring-[#00A3FF]/25 bg-white'
            : selectedStation
              ? 'border-[#1B3A6B]/30 bg-blue-50/40 hover:border-[#2563EB]/60 hover:bg-blue-50/70'
              : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/60'
        }`}
      >
        <div className="min-w-0 flex-1">
          {selectedStation ? (
            <>
              <div className="text-xs font-semibold text-gray-900 truncate leading-tight">
                {selectedStation.name}
                {selectedStation.contactName ? (
                  <span className="font-normal text-gray-500"> · {selectedStation.contactName}</span>
                ) : null}
              </div>
              {selectedSummary && (
                <div className="text-[10px] text-[#1B3A6B]/80 font-medium truncate leading-tight mt-0.5">
                  {selectedSummary.compactBadge}
                </div>
              )}
            </>
          ) : (
            <span className="text-xs text-gray-400">— Không —</span>
          )}
        </div>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-gray-400 transition-transform ${open ? 'rotate-180 text-[#2563EB]' : ''}`}
        />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: 430,
              zIndex: 9999,
            }}
            className="bg-white rounded-xl border border-gray-200 shadow-2xl flex flex-col overflow-hidden text-xs"
          >
            {/* Header: ô tìm kiếm + chuyển chế độ */}
            <div className="p-2.5 border-b border-gray-100 bg-slate-50/80 space-y-2 shrink-0">
              <div className="relative">
                <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder="Tìm tỉnh, tên KTV, hoặc mức giá (VD: 230, hcm, ko km)..."
                  className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-gray-200 rounded-lg outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#00A3FF]/20"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex bg-gray-200/70 p-0.5 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setViewMode('grouped')}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition ${
                      viewMode === 'grouped'
                        ? 'bg-white text-[#1B3A6B] shadow-xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    <Layers className="h-3 w-3" />
                    Khung giá ({groups.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('flat')}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition ${
                      viewMode === 'flat'
                        ? 'bg-white text-[#1B3A6B] shadow-xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    <List className="h-3 w-3" />
                    Tất cả ({stations.length})
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => handleSelect(null)}
                  className={`px-2 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer flex items-center gap-1 ${
                    !value
                      ? 'bg-[#1B3A6B] text-white border-[#1B3A6B]'
                      : 'bg-white text-gray-600 border-gray-200 hover:border-red-200 hover:text-red-600 hover:bg-red-50/50'
                  }`}
                >
                  {!value && <Check className="h-3 w-3" />}
                  — Không —
                </button>
              </div>
            </div>

            {/* Danh sách nội dung */}
            <div className="overflow-y-auto flex-1 divide-y divide-gray-100">
              {viewMode === 'grouped' ? (
                <>
                  {/* Gợi ý khớp tỉnh / tên KTV */}
                  {suggestedStations.length > 0 && (
                    <div className="p-2 bg-blue-50/40">
                      <div className="px-1.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-[#2563EB] flex items-center gap-1">
                        <Sparkles className="h-3 w-3" />
                        Gợi ý khớp KTV / tỉnh ({ktvStationHint || ktvName})
                      </div>
                      <div className="space-y-1">
                        {suggestedStations.map(s => {
                          const sum = summaryById.get(s.id);
                          const active = value === s.id;
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => handleSelect(s.id)}
                              className={`w-full px-2 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                                active
                                  ? 'bg-[#1B3A6B] text-white'
                                  : 'bg-white border border-blue-100 hover:border-blue-300 hover:bg-blue-50/60'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className={`font-semibold truncate ${active ? 'text-white' : 'text-gray-900'}`}>
                                  {s.name}
                                  {s.contactName ? ` · ${s.contactName}` : ''}
                                </div>
                                {sum && (
                                  <div className={`text-[11px] truncate ${active ? 'text-blue-100' : 'text-gray-500'}`}>
                                    {sum.headline} · {sum.distanceLabel}
                                  </div>
                                )}
                              </div>
                              {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Các khung giá đã gộp */}
                  {filteredGroups.length === 0 && filteredZeroStations.length === 0 ? (
                    <div className="p-6 text-center text-gray-400">
                      Không tìm thấy biểu phí khớp "{query}"
                    </div>
                  ) : (
                    <div className="divide-y divide-gray-100">
                      {filteredGroups.map(({ group: g, matchedStations }) => {
                        const isGroupActive = Boolean(value && g.stations.some(s => s.id === value));
                        const isExpanded = Boolean(expandedGroups[g.key] || (qNorm && matchedStations.length <= 8));
                        const pickedForGroup = pickStationForGroup(g);
                        const previewNames = g.stations
                          .slice(0, 3)
                          .map(s => s.name)
                          .join(', ');

                        return (
                          <div
                            key={g.key}
                            className={isGroupActive ? 'bg-blue-50/35' : 'bg-white'}
                          >
                            {/* Dòng khung giá — bấm để chọn nhanh 1 click */}
                            <div className="flex items-stretch">
                              <button
                                type="button"
                                onClick={() => handleSelect(pickedForGroup.id)}
                                className="flex-1 min-w-0 px-3 py-2 text-left hover:bg-slate-50 transition cursor-pointer"
                              >
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className={`font-bold ${isGroupActive ? 'text-[#1B3A6B]' : 'text-gray-900'}`}>
                                    {g.headline}
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                      g.noDistanceFee
                                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                        : 'bg-slate-100 text-slate-600'
                                    }`}
                                  >
                                    {g.distanceLabel}
                                  </span>
                                  {isGroupActive && (
                                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#1B3A6B] text-white text-[10px] font-semibold">
                                      <Check className="h-2.5 w-2.5" /> Đang chọn
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-gray-500 truncate mt-0.5">
                                  {g.stations.length === 1
                                    ? `${g.stations[0].name}${g.stations[0].contactName ? ` · ${g.stations[0].contactName}` : ''}`
                                    : `${previewNames}${g.stations.length > 3 ? ` +${g.stations.length - 3} trạm khác` : ''}`}
                                </div>
                              </button>

                              {g.stations.length > 1 && (
                                <button
                                  type="button"
                                  title="Xem / chọn trạm cụ thể trong khung giá này"
                                  onClick={() => toggleGroup(g.key)}
                                  className="px-2.5 border-l border-gray-100 text-[11px] font-semibold text-gray-500 hover:text-[#1B3A6B] hover:bg-slate-50 flex items-center gap-0.5 shrink-0 cursor-pointer"
                                >
                                  <span>{g.stations.length}</span>
                                  {isExpanded ? (
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              )}
                            </div>

                            {/* Danh sách trạm chi tiết khi mở rộng */}
                            {g.stations.length > 1 && isExpanded && (
                              <div className="bg-slate-50/80 border-t border-gray-100 py-1 px-2 space-y-0.5">
                                {matchedStations.map(s => {
                                  const active = value === s.id;
                                  const cnt = assignedCount[s.id] || 0;
                                  return (
                                    <button
                                      key={s.id}
                                      type="button"
                                      onClick={() => handleSelect(s.id)}
                                      className={`w-full px-2 py-1 rounded-md text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                                        active
                                          ? 'bg-[#1B3A6B] text-white font-semibold'
                                          : 'text-gray-700 hover:bg-white hover:text-gray-900'
                                      }`}
                                    >
                                      <span className="truncate">
                                        {s.name}
                                        {s.contactName ? (
                                          <span className={active ? 'text-blue-200' : 'text-gray-400'}>
                                            {' '}
                                            · {s.contactName}
                                          </span>
                                        ) : null}
                                      </span>
                                      <span className="flex items-center gap-1 shrink-0">
                                        {cnt > 0 && (
                                          <span
                                            className={`text-[10px] px-1.5 py-0.2 rounded ${
                                              active ? 'bg-white/20 text-white' : 'bg-gray-200/70 text-gray-600'
                                            }`}
                                          >
                                            {cnt} KTV
                                          </span>
                                        )}
                                        {active && <Check className="h-3 w-3" />}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Cụm biểu phí 0đ thu gọn ở đáy */}
                  {filteredZeroStations.length > 0 && (
                    <div className="bg-gray-50/70">
                      <button
                        type="button"
                        onClick={() => setShowZero(v => !v)}
                        className="w-full px-3 py-2 text-left text-[11px] font-semibold text-gray-500 hover:text-gray-800 flex items-center justify-between cursor-pointer"
                      >
                        <span>Biểu phí chưa có đơn giá / 0đ ({filteredZeroStations.length})</span>
                        {showZero || qNorm ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </button>
                      {(showZero || Boolean(qNorm)) && (
                        <div className="px-2 pb-2 space-y-0.5">
                          {filteredZeroStations.map(s => {
                            const active = value === s.id;
                            return (
                              <button
                                key={s.id}
                                type="button"
                                onClick={() => handleSelect(s.id)}
                                className={`w-full px-2 py-1 rounded-md text-left flex items-center justify-between gap-2 cursor-pointer ${
                                  active
                                    ? 'bg-[#1B3A6B] text-white font-semibold'
                                    : 'text-gray-500 hover:bg-white hover:text-gray-800'
                                }`}
                              >
                                <span className="truncate">
                                  {s.name}
                                  {s.contactName ? ` · ${s.contactName}` : ''}
                                </span>
                                {active && <Check className="h-3 w-3 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                /* Chế độ xem danh sách phẳng có search */
                <div className="divide-y divide-gray-100">
                  {filteredFlatStations.length === 0 ? (
                    <div className="p-6 text-center text-gray-400">
                      Không tìm thấy biểu phí khớp "{query}"
                    </div>
                  ) : (
                    filteredFlatStations.map(s => {
                      const sum = summaryById.get(s.id);
                      const active = value === s.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => handleSelect(s.id)}
                          className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                            active ? 'bg-blue-50 text-[#1B3A6B]' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-gray-900 truncate">
                              {s.name}
                              {s.contactName ? (
                                <span className="font-normal text-gray-500"> · {s.contactName}</span>
                              ) : null}
                            </div>
                            {sum && (
                              <div
                                className={`text-[11px] truncate ${sum.isZero ? 'text-gray-400 italic' : 'text-gray-500'}`}
                              >
                                {sum.headline} · {sum.distanceLabel}
                              </div>
                            )}
                          </div>
                          {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#1B3A6B]" />}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
