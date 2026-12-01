import { useMemo, useState } from 'react';
import {
  GitBranch, Sparkles, Users, MapPin, Wrench, Clock, RefreshCw,
  CheckCircle2, ShieldCheck, Search, ArrowRight, UserCheck, AlertTriangle, Loader2
} from 'lucide-react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip as RechartsTooltip,
  ResponsiveContainer, CartesianGrid, Legend
} from 'recharts';

export interface DispatchFlowData {
  generatedAt: string;
  summary: {
    totalAssignedOrders: number;
    firstTimeRightOrders: number;
    firstTimeRightPct: number;
    reassignedOrdersCount: number;
    reassignOrderRatePct: number;
    totalDispatchEvents: number;
    firstAssignCount: number;
    reassignCount: number;
    unassignCount: number;
    activeDispatchersCount: number;
    activeKtvsCount: number;
    topDispatcherName: string;
    topDispatcherSharePct: number;
    excludedTestUsers: string[];
    excludedTestOrdersCount: number;
    excludedTestEventsCount: number;
    algoBenchmark: {
      sampleSize: number;
      oldTop1Pct: number;
      newTop1Pct: number;
      newTop3Pct: number;
    };
  };
  flowGraph: {
    regions: { name: string; count: number; pct: number }[];
    dispatchers: {
      id: string;
      name: string;
      role: string;
      group: string;
      firstAssign: number;
      reassign: number;
      unassign: number;
      assignActions: number;
      sharePct: number;
      uniqueOrders: number;
      completionRate: number | null;
      topRegions: { name: string; count: number }[];
      topWorkTypes: { name: string; count: number }[];
      topKtvs: { name: string; count: number }[];
    }[];
    workTypes: {
      name: string;
      count: number;
      pct: number;
      topKtvs: { name: string; count: number }[];
      topTargets: { name: string; count: number }[];
    }[];
    targetGroups: {
      key: string;
      name: string;
      desc: string;
      count: number;
      pct: number;
      topKtvs: { name: string; count: number }[];
    }[];
    links: {
      regionToDispatcher: { from: string; to: string; count: number }[];
      dispatcherToWorkType: { from: string; to: string; count: number }[];
      workTypeToTarget: { from: string; to: string; count: number }[];
    };
  };
  timePatterns: {
    byHourVN: { hour: string; firstAssign: number; reassign: number; total: number }[];
    byDayOfWeek: { day: string; total: number }[];
  };
  territoryMatrix: {
    provinces: {
      province: string;
      region: string;
      total: number;
      completionRate: number;
      topKtvs: { id: string; name: string; station: string; count: number; pct: number }[];
      workTypes: { name: string; count: number }[];
      suggestedPrimaryKtv: string | null;
    }[];
    hcmDistricts: {
      district: string;
      total: number;
      topKtvs: { name: string; count: number; pct: number }[];
      topWorkTypes: { name: string; count: number }[];
    }[];
    hnDistricts: {
      district: string;
      total: number;
      topKtvs: { name: string; count: number; pct: number }[];
      topWorkTypes: { name: string; count: number }[];
    }[];
  };
  bottlenecks: {
    topReassignPairs: { fromKtv: string; toKtv: string; count: number }[];
    topReschedulers: { name: string; role: string; count: number; uniqueOrders: number }[];
  };
}

type TerritorySubTab = 'provinces' | 'hcm' | 'hn' | 'workTypes';
type SelectedNode = { stage: 'region' | 'dispatcher' | 'workType' | 'target'; key: string; label: string } | null;

const fmt = (n: number | null | undefined) => (n == null ? '—' : Math.round(n).toLocaleString('vi-VN'));

export default function DispatchFlowTab({
  data,
  loading
}: {
  data: DispatchFlowData | null;
  loading: boolean;
}) {
  const [selectedNode, setSelectedNode] = useState<SelectedNode>(null);
  const [subTab, setSubTab] = useState<TerritorySubTab>('provinces');
  const [searchTerm, setSearchTerm] = useState('');

  // Tính tỷ trọng highlight tương tác trên sơ đồ 4 cột khi quản lý bấm chọn 1 nút
  const highlightedCounts = useMemo(() => {
    if (!data || !selectedNode) return null;
    const { regionToDispatcher, dispatcherToWorkType, workTypeToTarget } = data.flowGraph.links;
    const reg = new Map<string, number>();
    const disp = new Map<string, number>();
    const wt = new Map<string, number>();
    const tgt = new Map<string, number>();

    if (selectedNode.stage === 'region') {
      reg.set(selectedNode.key, 1);
      for (const l of regionToDispatcher) {
        if (l.from === selectedNode.key) disp.set(l.to, (disp.get(l.to) || 0) + l.count);
      }
      for (const l of dispatcherToWorkType) {
        if (disp.has(l.from)) wt.set(l.to, (wt.get(l.to) || 0) + l.count);
      }
      for (const l of workTypeToTarget) {
        if (wt.has(l.from)) tgt.set(l.to, (tgt.get(l.to) || 0) + l.count);
      }
    } else if (selectedNode.stage === 'dispatcher') {
      disp.set(selectedNode.key, 1);
      for (const l of regionToDispatcher) {
        if (l.to === selectedNode.key) reg.set(l.from, (reg.get(l.from) || 0) + l.count);
      }
      for (const l of dispatcherToWorkType) {
        if (l.from === selectedNode.key) wt.set(l.to, (wt.get(l.to) || 0) + l.count);
      }
      for (const l of workTypeToTarget) {
        if (wt.has(l.from)) tgt.set(l.to, (tgt.get(l.to) || 0) + l.count);
      }
    } else if (selectedNode.stage === 'workType') {
      wt.set(selectedNode.key, 1);
      for (const l of dispatcherToWorkType) {
        if (l.to === selectedNode.key) disp.set(l.from, (disp.get(l.from) || 0) + l.count);
      }
      for (const l of regionToDispatcher) {
        if (disp.has(l.to)) reg.set(l.from, (reg.get(l.from) || 0) + l.count);
      }
      for (const l of workTypeToTarget) {
        if (l.from === selectedNode.key) tgt.set(l.to, (tgt.get(l.to) || 0) + l.count);
      }
    } else if (selectedNode.stage === 'target') {
      tgt.set(selectedNode.key, 1);
      for (const l of workTypeToTarget) {
        if (l.to === selectedNode.key) wt.set(l.from, (wt.get(l.from) || 0) + l.count);
      }
      for (const l of dispatcherToWorkType) {
        if (wt.has(l.to)) disp.set(l.from, (disp.get(l.from) || 0) + l.count);
      }
      for (const l of regionToDispatcher) {
        if (disp.has(l.to)) reg.set(l.from, (reg.get(l.from) || 0) + l.count);
      }
    }

    return { reg, disp, wt, tgt };
  }, [data, selectedNode]);

  const filteredProvinces = useMemo(() => {
    if (!data) return [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return data.territoryMatrix.provinces;
    return data.territoryMatrix.provinces.filter(p =>
      p.province.toLowerCase().includes(q) ||
      p.topKtvs.some(k => k.name.toLowerCase().includes(q))
    );
  }, [data, searchTerm]);

  const filteredHcm = useMemo(() => {
    if (!data) return [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return data.territoryMatrix.hcmDistricts;
    return data.territoryMatrix.hcmDistricts.filter(d =>
      d.district.toLowerCase().includes(q) ||
      d.topKtvs.some(k => k.name.toLowerCase().includes(q))
    );
  }, [data, searchTerm]);

  const filteredHn = useMemo(() => {
    if (!data) return [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return data.territoryMatrix.hnDistricts;
    return data.territoryMatrix.hnDistricts.filter(d =>
      d.district.toLowerCase().includes(q) ||
      d.topKtvs.some(k => k.name.toLowerCase().includes(q))
    );
  }, [data, searchTerm]);

  if (loading && !data) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-[#1B3A6B]" />
        <p className="text-slate-500 text-xs font-medium">Đang phân tích luồng phân đơn & hành vi điều phối...</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-rose-50 border border-rose-200 text-rose-700 p-4 rounded-xl text-sm">
        Không thể tải dữ liệu phân tích luồng phân đơn.
      </div>
    );
  }

  const { summary, flowGraph, timePatterns, bottlenecks } = data;
  const activeHours = timePatterns.byHourVN.filter((_h, idx) => idx >= 6 && idx <= 22);

  const toggleNode = (stage: NonNullable<SelectedNode>['stage'], key: string, label: string) => {
    if (selectedNode && selectedNode.stage === stage && selectedNode.key === key) {
      setSelectedNode(null);
    } else {
      setSelectedNode({ stage, key, label });
    }
  };

  return (
    <div className={`space-y-6 animate-fade-in ${loading ? 'opacity-60 pointer-events-none' : ''}`}>
      {/* ── Banner minh bạch dữ liệu vận hành thực tế ── */}
      <div className="bg-gradient-to-r from-[#1B3A6B] via-[#214885] to-[#2563EB] text-white rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm sm:text-base font-bold">
            <GitBranch size={18} className="text-[#00A3FF] shrink-0" />
            <span>Bản Đồ Luồng Điều Phối & Thuật Toán Gợi Ý KTV Thông Minh (v2)</span>
          </div>
          <p className="text-xs text-blue-100 leading-relaxed max-w-3xl">
            Tổng hợp trực tiếp từ lịch sử phân công thực tế (`AuditLog` & `Order`) theo bộ lọc kỳ hiện tại.
            Giúp quản lý nắm bắt ai đang điều phối khu vực nào, loại công việc nào chảy về nhóm KTV nào và giám sát độ chính xác của bộ gợi ý tự động.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 bg-white/15 backdrop-blur-xs border border-white/20 text-white text-[11px] font-semibold px-3 py-1.5 rounded-xl">
            <ShieldCheck size={14} className="text-emerald-300 shrink-0" />
            <span>Đã lọc bỏ tài khoản test Quốc Anh ({summary.excludedTestEventsCount} tác vụ / {summary.excludedTestOrdersCount} đơn test)</span>
          </span>
        </div>
      </div>

      {/* ── TẦNG 1: 5 KPI CỐT LÕI ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-500">
            <span>Đơn đã phân công</span>
            <UserCheck size={15} className="text-[#1B3A6B]" />
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5 tabular-nums">{fmt(summary.totalAssignedOrders)}</div>
          <div className="mt-1.5 flex items-center gap-1.5 text-[11px]">
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
              {summary.firstTimeRightPct}% trúng đích ngay lần 1
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-500">
            <span>Tổng tác vụ điều phối</span>
            <RefreshCw size={15} className="text-blue-600" />
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5 tabular-nums">{fmt(summary.totalDispatchEvents)}</div>
          <div className="text-[11px] text-slate-500 mt-1.5">
            Phân mới: <b className="text-slate-800">{fmt(summary.firstAssignCount)}</b> · Đổi: <b className="text-amber-700">{fmt(summary.reassignCount)}</b> · Gỡ: <b className="text-rose-700">{fmt(summary.unassignCount)}</b>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-500">
            <span>Tỷ lệ xoay vòng KTV</span>
            <AlertTriangle size={15} className={summary.reassignOrderRatePct > 15 ? 'text-rose-600' : 'text-amber-500'} />
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5 tabular-nums">{summary.reassignOrderRatePct}%</div>
          <div className="text-[11px] text-slate-500 mt-1.5">
            <b>{fmt(summary.reassignedOrdersCount)}</b> đơn phải phân lại ≥ 2 lần
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-blue-200 bg-gradient-to-br from-white to-blue-50/40 shadow-sm">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-[#1B3A6B]">
            <span>Độ khớp Gợi ý KTV v2</span>
            <Sparkles size={15} className="text-blue-600" />
          </div>
          <div className="flex items-baseline gap-2 mt-1.5">
            <span className="text-2xl font-bold text-[#1B3A6B] tabular-nums">{summary.algoBenchmark.newTop3Pct}%</span>
            <span className="text-xs font-semibold text-emerald-700">Top-3</span>
            <span className="text-xs text-slate-500">({summary.algoBenchmark.newTop1Pct}% Top-1)</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1.5">
            Cải thiện mạnh so với thuật toán cũ (<b className="text-slate-700">{summary.algoBenchmark.oldTop1Pct}%</b> Top-1)
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-500">
            <span>Nhân sự tham gia</span>
            <Users size={15} className="text-indigo-600" />
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1.5 tabular-nums">
            {summary.activeDispatchersCount} <span className="text-sm font-normal text-slate-500">ĐPV</span> · {summary.activeKtvsCount} <span className="text-sm font-normal text-slate-500">KTV</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1.5 truncate" title={`${summary.topDispatcherName}: ${summary.topDispatcherSharePct}%`}>
            Chủ lực: <b className="text-slate-800">{summary.topDispatcherName}</b> ({summary.topDispatcherSharePct}%)
          </div>
        </div>
      </div>

      {/* ── TẦNG 2: SƠ ĐỒ LUỒNG PHÂN ĐƠN TƯƠNG TÁC 4 CỘT ── */}
      <section className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-base text-[#1B3A6B] flex items-center gap-2">
              <GitBranch size={17} className="text-blue-600" />
              <span>Luồng Chảy Phân Công Hiện Tại (Từ Vùng Miền → Điều Phối Viên → Loại Công Việc → Nhóm KTV Đích)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Bấm vào <b>bất kỳ thẻ nào</b> ở 1 trong 4 cột bên dưới để soi đường đi thực tế của dòng đơn hàng qua các khâu còn lại.
            </p>
          </div>
          {selectedNode && (
            <button
              type="button"
              onClick={() => setSelectedNode(null)}
              className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-[#1B3A6B] text-xs font-semibold border border-blue-200 cursor-pointer transition-colors"
            >
              <span>Đang soi: <b>{selectedNode.label}</b></span>
              <span className="text-rose-600 font-bold ml-1">✕ Bỏ chọn</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* Cột 1: Vùng miền */}
          <div className="bg-slate-50/80 rounded-xl p-3.5 border border-slate-200/80 space-y-2.5">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700 uppercase tracking-wider pb-1 border-b border-slate-200">
              <span>1. Khu vực nguồn đơn</span>
              <ArrowRight size={14} className="text-slate-400 hidden xl:block" />
            </div>
            {flowGraph.regions.map(r => {
              const isSel = selectedNode?.stage === 'region' && selectedNode.key === r.name;
              const linkedCount = highlightedCounts ? (highlightedCounts.reg.get(r.name) || 0) : r.count;
              const dimmed = highlightedCounts && linkedCount === 0;
              return (
                <button
                  key={r.name}
                  type="button"
                  onClick={() => toggleNode('region', r.name, r.name)}
                  className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer ${
                    isSel
                      ? 'bg-[#1B3A6B] text-white border-[#1B3A6B] shadow-md'
                      : dimmed
                        ? 'bg-white/50 border-slate-200 opacity-35'
                        : 'bg-white hover:border-blue-400 border-slate-200 shadow-2xs'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span>{r.name}</span>
                    <span className="tabular-nums">{fmt(selectedNode && !isSel ? linkedCount : r.count)} lượt</span>
                  </div>
                  <div className="mt-2 h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${isSel ? 'bg-[#00A3FF]' : 'bg-[#2563EB]'}`}
                      style={{ width: `${Math.min(100, r.pct)}%` }}
                    />
                  </div>
                  <div className={`text-[11px] mt-1 ${isSel ? 'text-blue-100' : 'text-slate-500'}`}>
                    Chiếm <b>{r.pct}%</b> tổng lượt điều phối
                  </div>
                </button>
              );
            })}
          </div>

          {/* Cột 2: Điều phối viên */}
          <div className="bg-slate-50/80 rounded-xl p-3.5 border border-slate-200/80 space-y-2.5">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700 uppercase tracking-wider pb-1 border-b border-slate-200">
              <span>2. User phân đơn</span>
              <ArrowRight size={14} className="text-slate-400 hidden xl:block" />
            </div>
            {flowGraph.dispatchers.length === 0 ? (
              <div className="text-xs text-slate-400 py-6 text-center">Chưa có lượt gán mới trong kỳ</div>
            ) : (
              flowGraph.dispatchers.map(d => {
                const isSel = selectedNode?.stage === 'dispatcher' && selectedNode.key === d.name;
                const linkedCount = highlightedCounts ? (highlightedCounts.disp.get(d.name) || 0) : d.assignActions;
                const dimmed = highlightedCounts && linkedCount === 0;
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => toggleNode('dispatcher', d.name, d.name)}
                    className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer ${
                      isSel
                        ? 'bg-[#1B3A6B] text-white border-[#1B3A6B] shadow-md'
                        : dimmed
                          ? 'bg-white/50 border-slate-200 opacity-35'
                          : 'bg-white hover:border-blue-400 border-slate-200 shadow-2xs'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-bold">
                      <span className="truncate">{d.name}</span>
                      <span className="tabular-nums shrink-0">{d.sharePct}%</span>
                    </div>
                    <div className={`text-[11px] mt-0.5 ${isSel ? 'text-blue-100' : 'text-slate-500'}`}>
                      {d.role}{d.group ? ` • ${d.group}` : ''} · <b>{fmt(selectedNode && !isSel ? linkedCount : d.assignActions)}</b> lượt gán
                    </div>
                    <div className="mt-2 h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${isSel ? 'bg-[#00A3FF]' : 'bg-indigo-600'}`}
                        style={{ width: `${Math.min(100, d.sharePct)}%` }}
                      />
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Cột 3: Loại công việc */}
          <div className="bg-slate-50/80 rounded-xl p-3.5 border border-slate-200/80 space-y-2.5">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700 uppercase tracking-wider pb-1 border-b border-slate-200">
              <span>3. Loại công việc</span>
              <ArrowRight size={14} className="text-slate-400 hidden xl:block" />
            </div>
            {flowGraph.workTypes.map(w => {
              const isSel = selectedNode?.stage === 'workType' && selectedNode.key === w.name;
              const linkedCount = highlightedCounts ? (highlightedCounts.wt.get(w.name) || 0) : w.count;
              const dimmed = highlightedCounts && linkedCount === 0;
              return (
                <button
                  key={w.name}
                  type="button"
                  onClick={() => toggleNode('workType', w.name, w.name)}
                  className={`w-full text-left p-2.5 rounded-xl border transition-all cursor-pointer ${
                    isSel
                      ? 'bg-[#1B3A6B] text-white border-[#1B3A6B] shadow-md'
                      : dimmed
                        ? 'bg-white/50 border-slate-200 opacity-35'
                        : 'bg-white hover:border-blue-400 border-slate-200 shadow-2xs'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span className="truncate">{w.name}</span>
                    <span className="tabular-nums shrink-0">{fmt(selectedNode && !isSel ? linkedCount : w.count)} ({w.pct}%)</span>
                  </div>
                  <div className={`text-[11px] mt-1 truncate ${isSel ? 'text-blue-100' : 'text-slate-500'}`}>
                    Top: {w.topKtvs.slice(0, 2).map(k => `${k.name} (${k.count})`).join(', ')}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Cột 4: Mô hình nhóm KTV / Trạm đích */}
          <div className="bg-slate-50/80 rounded-xl p-3.5 border border-slate-200/80 space-y-2.5">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700 uppercase tracking-wider pb-1 border-b border-slate-200">
              <span>4. Nhóm KTV / Trạm nhận đơn</span>
              <CheckCircle2 size={14} className="text-emerald-600" />
            </div>
            {flowGraph.targetGroups.map(tg => {
              const isSel = selectedNode?.stage === 'target' && selectedNode.key === tg.key;
              const linkedCount = highlightedCounts ? (highlightedCounts.tgt.get(tg.key) || 0) : tg.count;
              const dimmed = highlightedCounts && linkedCount === 0;
              return (
                <button
                  key={tg.key}
                  type="button"
                  onClick={() => toggleNode('target', tg.key, tg.name)}
                  className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer ${
                    isSel
                      ? 'bg-[#1B3A6B] text-white border-[#1B3A6B] shadow-md'
                      : dimmed
                        ? 'bg-white/50 border-slate-200 opacity-35'
                        : 'bg-white hover:border-emerald-400 border-slate-200 shadow-2xs'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-bold">
                    <span className="truncate">{tg.name}</span>
                    <span className="tabular-nums shrink-0">{tg.pct}%</span>
                  </div>
                  <div className={`text-[11px] mt-0.5 ${isSel ? 'text-blue-100' : 'text-slate-500'}`}>
                    <b>{fmt(selectedNode && !isSel ? linkedCount : tg.count)}</b> đơn · {tg.desc}
                  </div>
                  {tg.topKtvs.length > 0 && (
                    <div className={`text-[10px] mt-1.5 truncate font-medium ${isSel ? 'text-sky-200' : 'text-emerald-700'}`}>
                      Nổi bật: {tg.topKtvs.slice(0, 3).map(k => `${k.name} (${k.count})`).join(' • ')}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* ── TẦNG 3: HÀNH VI ĐIỀU PHỐI VIÊN & NHỊP ĐỘ KHUNG GIỜ ── */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Bảng chi tiết hành vi từng Điều phối viên */}
        <div className="xl:col-span-7 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <div>
            <h3 className="font-bold text-base text-[#1B3A6B] flex items-center gap-2">
              <Users size={17} className="text-blue-600" />
              <span>Hành Vi Phân Đơn Chi Tiết Của Từng Điều Phối Viên</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Phân tích xu hướng vùng miền, loại công việc và nhóm KTV quen thuộc của từng user thực hiện phân đơn.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                  <th className="text-left py-2.5 pr-3">Điều phối viên</th>
                  <th className="text-right py-2.5 px-2">Phân mới</th>
                  <th className="text-right py-2.5 px-2">Đổi KTV</th>
                  <th className="text-right py-2.5 px-2">Tỷ trọng</th>
                  <th className="text-left py-2.5 px-3">Vùng miền & Công việc chính</th>
                  <th className="text-left py-2.5 pl-3">Top KTV thường gán</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {flowGraph.dispatchers.map(d => (
                  <tr key={d.id} className="hover:bg-slate-50/80">
                    <td className="py-3 pr-3">
                      <div className="font-bold text-slate-900">{d.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {d.role}{d.group ? ` / ${d.group}` : ''} · {fmt(d.uniqueOrders)} đơn
                        {d.completionRate != null && <span className="text-emerald-700 font-semibold"> ({d.completionRate}% HT)</span>}
                      </div>
                    </td>
                    <td className="py-3 px-2 text-right font-semibold text-slate-800 tabular-nums">{fmt(d.firstAssign)}</td>
                    <td className="py-3 px-2 text-right font-semibold text-amber-700 tabular-nums">{fmt(d.reassign)}</td>
                    <td className="py-3 px-2 text-right">
                      <span className="inline-block px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-bold tabular-nums">
                        {d.sharePct}%
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-slate-800 font-medium">
                        {d.topRegions.slice(0, 2).map(r => `${r.name} (${r.count})`).join(' · ')}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {d.topWorkTypes.slice(0, 3).map(w => `${w.name}: ${w.count}`).join(', ')}
                      </div>
                    </td>
                    <td className="py-3 pl-3 max-w-[230px]">
                      <div className="flex flex-wrap gap-1">
                        {d.topKtvs.slice(0, 4).map(k => (
                          <span key={k.name} className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded-md text-[11px] font-medium">
                            {k.name} ({k.count})
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Biểu đồ khung giờ điều phối */}
        <div className="xl:col-span-5 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between space-y-4">
          <div>
            <h3 className="font-bold text-base text-[#1B3A6B] flex items-center gap-2">
              <Clock size={17} className="text-blue-600" />
              <span>Nhịp Độ Phân Đơn Theo Giờ (VN) & Thứ</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Giúp bố trí ca trực điều phối phù hợp khung giờ dồn đơn cao điểm (08h–11h sáng & đầu tuần).
            </p>
          </div>

          <div className="h-[210px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={activeHours} margin={{ top: 6, right: 6, left: -22, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#eceae6" />
                <XAxis dataKey="hour" tickLine={false} axisLine={false} tick={{ fill: '#64748b', fontSize: 10 }} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: '#64748b', fontSize: 10 }} />
                <RechartsTooltip formatter={(v) => [`${v} lượt`]} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="firstAssign" name="Phân mới" stackId="a" fill="#1B3A6B" radius={[0, 0, 0, 0]} />
                <Bar dataKey="reassign" name="Đổi KTV" stackId="a" fill="#F59E0B" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="grid grid-cols-7 gap-1.5 pt-2 border-t border-slate-100">
            {timePatterns.byDayOfWeek.map(d => {
              const maxDow = Math.max(1, ...timePatterns.byDayOfWeek.map(x => x.total));
              const intensity = d.total / maxDow;
              return (
                <div
                  key={d.day}
                  className={`rounded-xl p-2 text-center border ${
                    intensity >= 0.85
                      ? 'bg-blue-50 border-blue-200 text-[#1B3A6B]'
                      : 'bg-slate-50 border-slate-200/70 text-slate-700'
                  }`}
                >
                  <div className="text-[10px] font-bold uppercase text-slate-500">{d.day}</div>
                  <div className="text-xs font-bold mt-0.5 tabular-nums">{fmt(d.total)}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── TẦNG 4: MA TRẬN KHU VỰC × LOẠI CÔNG VIỆC → KTV ĐẢM NHIỆM ── */}
      <section className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="font-bold text-base text-[#1B3A6B] flex items-center gap-2">
              <MapPin size={17} className="text-blue-600" />
              <span>Bản Đồ Phân Công KTV Theo Khu Vực & Loại Công Việc</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Tra cứu nhanh KTV nào đang phụ trách chính ở từng Tỉnh/Thành, từng Quận/Huyện tại TP.HCM & Hà Nội và từng Loại công việc.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs">
              {([
                ['provinces', 'Theo Tỉnh/Thành'],
                ['hcm', 'Quận/Huyện TP.HCM'],
                ['hn', 'Quận/Huyện Hà Nội'],
                ['workTypes', 'Theo Loại Công Việc']
              ] as [TerritorySubTab, string][]).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSubTab(id)}
                  className={`px-3 py-1.5 rounded-lg font-semibold transition-all cursor-pointer ${
                    subTab === id ? 'bg-[#1B3A6B] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {subTab !== 'workTypes' && (
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="Tìm khu vực hoặc tên KTV..."
                  className="pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-blue-500 bg-white w-56"
                />
              </div>
            )}
          </div>
        </div>

        {subTab === 'provinces' && (
          <div className="overflow-x-auto max-h-[460px] custom-scrollbar">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-white z-10 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                <tr>
                  <th className="text-left py-2.5 pr-3">Tỉnh / Thành phố</th>
                  <th className="text-right py-2.5 px-2">Số đơn</th>
                  <th className="text-right py-2.5 px-2">Hoàn thành</th>
                  <th className="text-left py-2.5 px-3">Các KTV được phân công (Tỷ trọng)</th>
                  <th className="text-left py-2.5 px-3">Loại công việc phổ biến</th>
                  <th className="text-left py-2.5 pl-3">KTV kỹ thuật gợi ý #1</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredProvinces.map(p => (
                  <tr key={p.province} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-3">
                      <div className="font-bold text-slate-900">{p.province}</div>
                      <div className="text-[10px] text-slate-400">{p.region}</div>
                    </td>
                    <td className="py-2.5 px-2 text-right font-bold text-slate-900 tabular-nums">{fmt(p.total)}</td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-emerald-700 font-semibold">{p.completionRate}%</td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1.5">
                        {p.topKtvs.slice(0, 4).map(k => (
                          <span
                            key={k.id}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-blue-50/80 border border-blue-100 text-slate-800"
                          >
                            <b className="font-semibold">{k.name}</b>
                            <span className="text-slate-500">({k.count} · {k.pct}%)</span>
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {p.workTypes.slice(0, 3).map(w => `${w.name} (${w.count})`).join(', ')}
                    </td>
                    <td className="py-2.5 pl-3">
                      {p.suggestedPrimaryKtv ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                          <Sparkles size={12} className="text-emerald-600 shrink-0" />
                          <span>{p.suggestedPrimaryKtv}</span>
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(subTab === 'hcm' || subTab === 'hn') && (
          <div className="overflow-x-auto max-h-[460px] custom-scrollbar">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-white z-10 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                <tr>
                  <th className="text-left py-2.5 pr-3">Quận / Huyện / Phường ({subTab === 'hcm' ? 'TP. Hồ Chí Minh' : 'Hà Nội'})</th>
                  <th className="text-right py-2.5 px-2">Số đơn</th>
                  <th className="text-left py-2.5 px-3">Phân bổ KTV phụ trách thực tế</th>
                  <th className="text-left py-2.5 pl-3">Loại công việc chính</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(subTab === 'hcm' ? filteredHcm : filteredHn).map(d => (
                  <tr key={d.district} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-3 font-bold text-slate-900">{d.district}</td>
                    <td className="py-2.5 px-2 text-right font-bold text-slate-900 tabular-nums">{fmt(d.total)}</td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1.5">
                        {d.topKtvs.map((k, idx) => (
                          <span
                            key={k.name}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border ${
                              idx === 0
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-900 font-semibold'
                                : 'bg-slate-50 border-slate-200 text-slate-700'
                            }`}
                          >
                            <span>{k.name}</span>
                            <span className="text-slate-500 font-normal">({k.count} · {k.pct}%)</span>
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 pl-3 text-slate-600">
                      {d.topWorkTypes.map(w => `${w.name} (${w.count})`).join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {subTab === 'workTypes' && (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {flowGraph.workTypes.map(w => (
              <div key={w.name} className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-sm text-[#1B3A6B] flex items-center gap-1.5">
                    <Wrench size={14} className="text-blue-600" />
                    <span>{w.name}</span>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-xs font-bold text-slate-800">
                    {fmt(w.count)} đơn ({w.pct}%)
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">
                  Nhóm nhận chính: <b className="text-slate-700">{w.topTargets.map(t => `${t.name} (${t.count})`).join(' · ')}</b>
                </div>
                <div className="space-y-1 pt-1 border-t border-slate-200/80">
                  <div className="text-[10px] font-bold uppercase text-slate-400">Top KTV thực hiện</div>
                  <div className="flex flex-wrap gap-1.5">
                    {w.topKtvs.map(k => (
                      <span key={k.name} className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-xs font-medium text-slate-800">
                        {k.name}: <b>{k.count}</b>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── TẦNG 5: ĐIỂM NGHẼN ĐỔI KTV & HẸN LẠI ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <div>
            <h3 className="font-bold text-sm text-[#1B3A6B] flex items-center gap-2">
              <RefreshCw size={15} className="text-amber-600" />
              <span>Top Luồng Đổi KTV Qua Lại Nhiều Nhất (Tái cân bằng tải)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Các cặp KTV thường xuyên chuyển nhượng ca cho nhau do kẹt lịch hoặc chồng lấn địa bàn.
            </p>
          </div>
          {bottlenecks.topReassignPairs.length === 0 ? (
            <div className="text-xs text-slate-400 py-6 text-center">Không có ca đổi KTV trong kỳ lọc</div>
          ) : (
            <div className="space-y-1.5 max-h-[260px] overflow-y-auto custom-scrollbar pr-1">
              {bottlenecks.topReassignPairs.map((p, idx) => (
                <div key={idx} className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-200/70 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-semibold text-slate-700 truncate">{p.fromKtv}</span>
                    <ArrowRight size={13} className="text-amber-600 shrink-0" />
                    <span className="font-bold text-[#1B3A6B] truncate">{p.toKtv}</span>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-bold shrink-0 ml-2 tabular-nums">
                    {p.count} lần
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <div>
            <h3 className="font-bold text-sm text-[#1B3A6B] flex items-center gap-2">
              <AlertTriangle size={15} className="text-rose-600" />
              <span>Thống Kê Gỡ Lịch / Báo Hẹn Lại (`unassign`)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Phát sinh khi KTV, CSKH hoặc Điều phối bấm Hẹn lại làm đơn quay về trạng thái chờ phân công lại.
            </p>
          </div>
          {bottlenecks.topReschedulers.length === 0 ? (
            <div className="text-xs text-slate-400 py-6 text-center">Không phát sinh gỡ lịch trong kỳ lọc</div>
          ) : (
            <div className="space-y-1.5 max-h-[260px] overflow-y-auto custom-scrollbar pr-1">
              {bottlenecks.topReschedulers.map((r, idx) => (
                <div key={idx} className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-200/70 text-xs">
                  <div>
                    <span className="font-bold text-slate-800">{r.name}</span>
                    <span className="ml-2 text-[10px] uppercase px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-600 font-semibold">{r.role}</span>
                  </div>
                  <span className="text-slate-600 tabular-nums">
                    <b className="text-rose-700">{r.count}</b> lần ({r.uniqueOrders} đơn)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
