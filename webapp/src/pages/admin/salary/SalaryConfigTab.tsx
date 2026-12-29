import { useEffect, useMemo, useState } from 'react';
import { Save, Download, History, Search, Plus, Trash2, RotateCcw, Loader2, Users, Building2, Sliders, AlertTriangle } from 'lucide-react';
import { fetchApi } from '../../../api/client';
import { useConfirm } from '../../../context/ConfirmContext';
import StationTariffSelect, { buildTariffGroups } from './StationTariffSelect';

// Cấu hình lương theo phiên bản (backend: src/services/salaryConfig.ts). Logic tra giá ở resolve() phải khớp resolveKtv().

const RATE_TYPES = [
  ['giaoHang', 'Giao hàng'],
  ['baoHanh', 'Bảo hành'],
  ['suaChua', 'Sửa chữa'],
  ['thayLoc', 'Thay lọc'],
  ['lapDat', 'Lắp đặt'],
  ['giaoHangLapDat', 'Giao + lắp'],
  ['thaoLapLai', 'Tháo & lắp lại'],
] as const;
type RateType = typeof RATE_TYPES[number][0];
type RateTable = Partial<Record<RateType, number>>;

interface Station {
  id: string; name: string; contactName?: string; phones?: string[]; rates: RateTable;
  kmRate?: number | null; freeKm?: number | null; noDistanceFee?: boolean; note?: string;
}
interface Profile {
  isOfficial: boolean; stationId?: string | null; rates: RateTable; kmRate?: number | null; freeKm?: number | null;
  freeKmTLSC?: number | null; noDistanceFee: boolean; overtime: boolean;
}
interface Config {
  defaults: { officialRates: Record<RateType, number>; partnerRates: Record<RateType, number>; kmRate: number; freeKm: number; freeKmTLSC: number };
  distance: { oncePerDay: boolean };
  overtime: { amount: number; keywords: string[] };
  commission: { deviceRate: number; filterRate: number; vatDivisor: number; installDeduction: number };
  stations: Station[];
  ktvs: Record<string, Profile>;
}
interface UserRow {
  id: string; fullName: string; phoneNumber: string | null; role: string; isActive: boolean;
  techStation?: { name: string; mainStation?: { name: string } | null } | null;
}
interface VersionMeta { id: string; effectiveMonth: string; note: string | null; createdByName: string | null; createdAt: string }

const EMPTY_PROFILE: Profile = { isOfficial: false, stationId: null, rates: {}, noDistanceFee: false, overtime: false };

const vnMonthKey = () => {
  const s = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
  return Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7));
};
const keyOf = (m: string) => { const [mm, yy] = m.split('/').map(Number); return yy * 12 + mm; };
const labelOf = (k: number) => `${String(((k - 1) % 12) + 1).padStart(2, '0')}/${Math.floor((k - 1) / 12)}`;
const MONTHS = (() => { const now = vnMonthKey(); const out: string[] = []; for (let k = now + 3; k >= now - 24; k--) out.push(labelOf(k)); return out; })();

function resolve(config: Config, userId: string) {
  const p = config.ktvs[userId] || EMPTY_PROFILE;
  const station = (p.stationId && config.stations.find(s => s.id === p.stationId)) || null;
  const defaults = p.isOfficial ? config.defaults.officialRates : config.defaults.partnerRates;
  const rates = {} as Record<RateType, number>;
  for (const [t] of RATE_TYPES) rates[t] = p.rates[t] ?? (p.isOfficial ? undefined : station?.rates[t]) ?? defaults[t];
  const freeKm = p.freeKm ?? station?.freeKm ?? config.defaults.freeKm;
  return {
    rates,
    kmRate: p.kmRate ?? station?.kmRate ?? config.defaults.kmRate,
    freeKm,
    freeKmTLSC: p.freeKmTLSC ?? (p.isOfficial ? freeKm : config.defaults.freeKmTLSC),
    stationNoKm: Boolean(station?.noDistanceFee),
  };
}

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? '' : n.toLocaleString('vi-VN'));

/** Ô số nguyên (VNĐ, km). Để trống = kế thừa (hiện giá kế thừa mờ). */
function NumCell({ value, inherited, onChange, width = 'w-24' }: {
  value: number | null | undefined; inherited?: number; onChange: (v: number | undefined) => void; width?: string;
}) {
  const explicit = value !== null && value !== undefined;
  return (
    <input
      inputMode="numeric"
      className={`${width} px-2 py-1 text-right text-xs rounded border outline-none focus:ring-2 focus:ring-[#00A3FF]/40 ${explicit ? 'border-[#1B3A6B]/40 bg-blue-50/60 font-semibold text-gray-900' : 'border-gray-200 bg-white text-gray-900'}`}
      value={explicit ? fmt(value) : ''}
      placeholder={inherited === undefined ? '' : fmt(inherited)}
      onChange={e => {
        const digits = e.target.value.replace(/\D/g, '');
        onChange(digits === '' ? undefined : Number(digits));
      }}
    />
  );
}

/** Ô số thập phân (tỉ lệ %, hệ số VAT) */
function DecimalCell({ value, onChange, suffix }: { value: number; onChange: (v: number) => void; suffix?: string }) {
  const [text, setText] = useState<string | null>(null); // chỉ giữ chữ đang gõ khi ô đang focus
  return (
    <div className="flex items-center gap-1">
      <input
        inputMode="decimal"
        className="w-24 px-2 py-1 text-right text-xs rounded border border-gray-200 outline-none focus:ring-2 focus:ring-[#00A3FF]/40"
        value={text ?? String(value)}
        onFocus={() => setText(String(value))}
        onBlur={() => setText(null)}
        onChange={e => {
          setText(e.target.value);
          const n = Number(e.target.value.replace(',', '.'));
          if (e.target.value !== '' && Number.isFinite(n)) onChange(n);
        }}
      />
      {suffix && <span className="text-xs text-gray-500">{suffix}</span>}
    </div>
  );
}

export default function SalaryConfigTab({ initialMonth, onSaved }: { initialMonth: string; onSaved?: () => void }) {
  const { confirm } = useConfirm();
  const [viewMonth, setViewMonth] = useState(initialMonth);
  const [section, setSection] = useState<'ktv' | 'stations' | 'rules' | 'history'>('ktv');
  const [loading, setLoading] = useState(true);
  const [reloadTick, setReloadTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [original, setOriginal] = useState('');
  const [users, setUsers] = useState<UserRow[]>([]);
  const [version, setVersion] = useState<VersionMeta | null>(null);
  const [versions, setVersions] = useState<VersionMeta[]>([]);
  const [effectiveMonth, setEffectiveMonth] = useState(labelOf(vnMonthKey()));
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'active' | 'all' | 'official' | 'station' | 'noKm' | 'custom'>('active');

  const dirty = config !== null && JSON.stringify(config) !== original;

  const errText = (err: unknown, fallback: string) => (err instanceof Error && err.message) || fallback;

  useEffect(() => {
    let cancelled = false; // đổi tháng nhanh: bỏ kết quả của lần tải cũ
    Promise.all([
      fetchApi(`/salaries/config?month=${encodeURIComponent(viewMonth)}`),
      fetchApi('/salaries/config/versions'),
    ])
      .then(([data, hist]) => {
        if (cancelled) return;
        setConfig(data.config);
        setOriginal(JSON.stringify(data.config));
        setUsers(data.users || []);
        setVersion(data.version);
        setVersions(hist.versions || []);
      })
      .catch(err => { if (!cancelled) setMessage({ type: 'error', text: errText(err, 'Lỗi khi tải cấu hình lương') }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [viewMonth, reloadTick]);

  const changeViewMonth = async (m: string) => {
    if (m === viewMonth) return;
    if (dirty && !(await confirm({ title: 'Bỏ thay đổi?', message: 'Các thay đổi chưa lưu sẽ bị mất.', confirmText: 'Bỏ thay đổi', type: 'warning' }))) return;
    setLoading(true);
    setMessage(null);
    setViewMonth(m);
  };

  const update = (fn: (c: Config) => Config) => setConfig(c => (c ? fn(c) : c));
  const setProfile = (userId: string, patch: Partial<Profile>) =>
    update(c => ({ ...c, ktvs: { ...c.ktvs, [userId]: { ...(c.ktvs[userId] || EMPTY_PROFILE), ...patch } } }));
  const setProfileRate = (userId: string, t: RateType, v: number | undefined) =>
    update(c => {
      const p = c.ktvs[userId] || EMPTY_PROFILE;
      const rates = { ...p.rates };
      if (v === undefined) delete rates[t]; else rates[t] = v;
      return { ...c, ktvs: { ...c.ktvs, [userId]: { ...p, rates } } };
    });
  const removeProfile = (userId: string) => update(c => { const ktvs = { ...c.ktvs }; delete ktvs[userId]; return { ...c, ktvs }; });
  const setStation = (id: string, patch: Partial<Station>) =>
    update(c => ({ ...c, stations: c.stations.map(s => (s.id === id ? { ...s, ...patch } : s)) }));

  const assignedCount = useMemo(() => {
    const m: Record<string, number> = {};
    for (const p of Object.values(config?.ktvs || {})) if (p.stationId) m[p.stationId] = (m[p.stationId] || 0) + 1;
    return m;
  }, [config]);

  const tariffData = useMemo(() => {
    if (!config) {
      return {
        groups: [],
        zeroGroups: [],
        stationById: new Map(),
        summaryById: new Map(),
      };
    }
    return buildTariffGroups(config.stations, assignedCount, config.defaults);
  }, [config, assignedCount]);

  const rows = useMemo(() => {
    if (!config) return [];
    const q = search.trim().toLowerCase();
    return users.filter(u => {
      const p = config.ktvs[u.id];
      if (q && !(u.fullName.toLowerCase().includes(q) || (u.phoneNumber || '').includes(q))) return false;
      switch (filter) {
        case 'active': return u.role === 'KTV' && u.isActive;
        case 'official': return Boolean(p?.isOfficial);
        case 'station': return Boolean(p?.stationId);
        case 'noKm': return Boolean(p?.noDistanceFee) || resolve(config, u.id).stationNoKm;
        case 'custom': return Object.keys(p?.rates || {}).length > 0;
        default: return true;
      }
    });
  }, [config, users, search, filter]);

  const save = async () => {
    if (!config) return;
    const effKey = keyOf(effectiveMonth);
    const later = versions.filter(v => keyOf(v.effectiveMonth) > effKey).map(v => v.effectiveMonth);
    const lines = [
      `Cấu hình sẽ áp dụng từ tháng ${effectiveMonth}.`,
      later.length ? `Đã có phiên bản áp dụng từ ${later[later.length - 1]}: các tháng từ đó vẫn theo phiên bản ấy.` : 'Các tháng sau cũng dùng cấu hình này cho tới khi có phiên bản mới.',
      effKey < vnMonthKey() ? `⚠️ ${effectiveMonth} là tháng đã qua: số thù lao tự động của tháng này sẽ tính lại (phần "Thực nhận" đã lưu nháp/chốt giữ nguyên).` : '',
    ].filter(Boolean);
    if (!(await confirm({ title: 'Lưu cấu hình lương', message: lines.join('\n'), confirmText: 'Lưu phiên bản', type: effKey < vnMonthKey() ? 'warning' : 'info' }))) return;
    setSaving(true);
    setMessage(null);
    try {
      await fetchApi('/salaries/config', { method: 'POST', body: JSON.stringify({ effectiveMonth, note, config }) });
      setNote('');
      setMessage({ type: 'success', text: `Đã lưu phiên bản cấu hình áp dụng từ ${effectiveMonth}.` });
      setLoading(true);
      setReloadTick(t => t + 1);
      onSaved?.();
    } catch (err) {
      setMessage({ type: 'error', text: errText(err, 'Lỗi khi lưu cấu hình lương') });
    } finally {
      setSaving(false);
    }
  };

  const exportExcel = async () => {
    setExporting(true);
    try {
      const res = await fetch(`/api/salaries/export?month=${encodeURIComponent(viewMonth)}&tab=rates`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('session_token') || ''}` },
      });
      if (!res.ok) throw new Error('Lỗi xuất file Excel');
      const url = window.URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `Cau_hinh_luong_T${viewMonth.replace('/', '_')}.xlsx`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setMessage({ type: 'error', text: errText(err, 'Lỗi xuất file Excel') });
    } finally {
      setExporting(false);
    }
  };

  if (!config) {
    return (
      <div className="bg-white rounded-xl border border-gray-100 p-10 text-center text-sm text-gray-500">
        {loading ? <Loader2 className="h-5 w-5 animate-spin inline mr-2" /> : null}
        {message?.text || 'Đang tải cấu hình lương...'}
      </div>
    );
  }

  const th = 'px-2 py-2 text-[11px] font-bold text-gray-600 uppercase tracking-wide whitespace-nowrap bg-gray-50 border-b border-gray-200';
  const td = 'px-2 py-1.5 border-b border-gray-100 align-middle';
  const tabBtn = (key: typeof section, label: string, Icon: typeof Users) => (
    <button
      onClick={() => setSection(key)}
      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${section === key ? 'bg-white text-[#1B3A6B] shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}
    >
      <Icon className="h-3.5 w-3.5" />{label}
    </button>
  );

  return (
    <div className="space-y-4 pb-24">
      {/* Thanh trên: tháng xem + phiên bản + xuất Excel */}
      <div className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="text-gray-600 font-semibold">Xem cấu hình của tháng</label>
          <select className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" value={viewMonth} onChange={e => changeViewMonth(e.target.value)}>
            {MONTHS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          {loading && <Loader2 className="h-4 w-4 animate-spin text-gray-400" />}
          <span className="text-xs text-gray-500">
            {version
              ? <>Đang áp dụng phiên bản từ <b className="text-gray-800">{version.effectiveMonth}</b>{version.createdByName ? ` · ${version.createdByName}` : ''} · {new Date(version.createdAt).toLocaleString('vi-VN')}{version.note ? ` · "${version.note}"` : ''}</>
              : 'Chưa có phiên bản nào: đang dùng mặc định hệ thống'}
          </span>
        </div>
        <button onClick={exportExcel} disabled={exporting} className="px-3 py-2 rounded-lg text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer w-fit">
          {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          Xuất Excel đối chiếu (đã lưu, tháng {viewMonth})
        </button>
      </div>

      {message && (
        <div className={`p-3 rounded-lg text-sm ${message.type === 'success' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>{message.text}</div>
      )}

      <div className="flex items-center bg-gray-100 p-1 rounded-xl w-fit">
        {tabBtn('ktv', `KTV (${Object.keys(config.ktvs).length} hồ sơ)`, Users)}
        {tabBtn('stations', `Biểu phí trạm (${config.stations.length})`, Building2)}
        {tabBtn('rules', 'Giá mặc định & quy tắc', Sliders)}
        {tabBtn('history', `Lịch sử (${versions.length})`, History)}
      </div>

      {/* ── KTV ── */}
      {section === 'ktv' && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm">
          <div className="p-3 flex flex-wrap items-center gap-3 border-b border-gray-100">
            <div className="relative">
              <Search className="h-3.5 w-3.5 absolute left-2 top-2.5 text-gray-400" />
              <input className="pl-7 pr-2 py-1.5 text-sm border border-gray-200 rounded-lg w-64" placeholder="Tìm tên / SĐT" value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <select className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" value={filter} onChange={e => setFilter(e.target.value as typeof filter)}>
              <option value="active">KTV đang hoạt động</option>
              <option value="all">Tất cả (kể cả đã khoá / người bán hàng)</option>
              <option value="official">KTV chính thức</option>
              <option value="station">Có biểu phí trạm</option>
              <option value="noKm">Không tính phí km</option>
              <option value="custom">Có giá riêng</option>
            </select>
            <span className="text-xs text-gray-500">{rows.length} người · Ô trống = kế thừa (số mờ là giá đang được áp dụng)</span>
          </div>
          <div className="overflow-auto max-h-[70vh]">
            <table className="text-xs min-w-full">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className={`${th} text-left sticky left-0 z-20`}>KTV</th>
                  <th className={th} title="Bảng giá chuẩn chính thức; ngưỡng km chung cho mọi loại ca">Chính thức</th>
                  <th className={th}>Biểu phí trạm</th>
                  {RATE_TYPES.map(([t, label]) => <th key={t} className={th}>{label}</th>)}
                  <th className={th}>Đ/km</th>
                  <th className={th} title="Số km đầu không tính phí">Miễn km</th>
                  <th className={th} title="Ngưỡng km cho ca Thay lọc / Sửa chữa">Miễn km TL/SC</th>
                  <th className={th}>Không tính km</th>
                  <th className={th} title="Được cộng tiền tăng ca khi ghi chú có từ khoá">Tăng ca</th>
                  <th className={th}></th>
                </tr>
              </thead>
              <tbody>
                {rows.map(u => {
                  const p = config.ktvs[u.id];
                  const prof = p || EMPTY_PROFILE;
                  const r = resolve(config, u.id);
                  return (
                    <tr key={u.id} className={p ? '' : 'opacity-80'}>
                      <td className={`${td} sticky left-0 bg-white z-[5] min-w-[200px]`}>
                        <div className="font-semibold text-gray-900">{u.fullName}{!u.isActive && <span className="ml-1 text-[10px] text-red-500">(đã khoá)</span>}</div>
                        <div className="text-[11px] text-gray-500">{u.phoneNumber || '—'}{u.techStation?.name ? ` · ${u.techStation.name}` : ''}{u.role !== 'KTV' ? ` · ${u.role}` : ''}</div>
                      </td>
                      <td className={`${td} text-center`}>
                        <input type="checkbox" checked={prof.isOfficial} onChange={e => setProfile(u.id, { isOfficial: e.target.checked })} />
                      </td>
                      <td className={td}>
                        <StationTariffSelect
                          value={prof.stationId}
                          stations={config.stations}
                          groups={tariffData.groups}
                          zeroGroups={tariffData.zeroGroups}
                          stationById={tariffData.stationById}
                          summaryById={tariffData.summaryById}
                          assignedCount={assignedCount}
                          ktvStationHint={u.techStation?.name}
                          ktvName={u.fullName}
                          onChange={stationId => setProfile(u.id, { stationId })}
                        />
                      </td>
                      {RATE_TYPES.map(([t]) => (
                        <td key={t} className={td}><NumCell value={prof.rates[t]} inherited={r.rates[t]} onChange={v => setProfileRate(u.id, t, v)} /></td>
                      ))}
                      <td className={td}><NumCell width="w-16" value={prof.kmRate} inherited={r.kmRate} onChange={v => setProfile(u.id, { kmRate: v ?? null })} /></td>
                      <td className={td}><NumCell width="w-14" value={prof.freeKm} inherited={r.freeKm} onChange={v => setProfile(u.id, { freeKm: v ?? null })} /></td>
                      <td className={td}><NumCell width="w-14" value={prof.freeKmTLSC} inherited={r.freeKmTLSC} onChange={v => setProfile(u.id, { freeKmTLSC: v ?? null })} /></td>
                      <td className={`${td} text-center`}>
                        <input type="checkbox" checked={prof.noDistanceFee} onChange={e => setProfile(u.id, { noDistanceFee: e.target.checked })} />
                        {r.stationNoKm && !prof.noDistanceFee && <div className="text-[10px] text-amber-600">theo trạm</div>}
                      </td>
                      <td className={`${td} text-center`}>
                        <input type="checkbox" checked={prof.overtime} onChange={e => setProfile(u.id, { overtime: e.target.checked })} />
                      </td>
                      <td className={td}>
                        {p && (
                          <button title="Xoá hồ sơ riêng, dùng giá mặc định" onClick={() => removeProfile(u.id)} className="p-1 text-gray-400 hover:text-red-600 cursor-pointer">
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Biểu phí trạm ── */}
      {section === 'stations' && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm">
          <div className="p-3 flex items-center justify-between border-b border-gray-100">
            <span className="text-xs text-gray-500">Giá trạm dùng cho KTV không chính thức thuộc trạm khi KTV đó không có giá riêng. Phí km / miễn km / "không tính km" của trạm áp dụng cho mọi KTV thuộc trạm.</span>
            <button
              onClick={() => update(c => ({ ...c, stations: [...c.stations, { id: `st_${Date.now()}`, name: 'Trạm mới', rates: {}, phones: [] }] }))}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#1B3A6B] text-white flex items-center gap-1 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />Thêm trạm
            </button>
          </div>
          <div className="overflow-auto max-h-[70vh]">
            <table className="text-xs min-w-full">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className={`${th} text-left`}>Tên trạm / tỉnh</th>
                  <th className={`${th} text-left`}>Liên hệ</th>
                  {RATE_TYPES.map(([t, label]) => <th key={t} className={th}>{label}</th>)}
                  <th className={th}>Đ/km</th>
                  <th className={th}>Miễn km</th>
                  <th className={th}>Không tính km</th>
                  <th className={`${th} text-left`}>Ghi chú</th>
                  <th className={th}>KTV</th>
                  <th className={th}></th>
                </tr>
              </thead>
              <tbody>
                {config.stations.map(s => (
                  <tr key={s.id}>
                    <td className={td}><input className="w-40 px-2 py-1 border border-gray-200 rounded text-xs" value={s.name} onChange={e => setStation(s.id, { name: e.target.value })} /></td>
                    <td className={td}>
                      <input className="w-32 px-2 py-1 border border-gray-200 rounded text-xs" placeholder="Tên" value={s.contactName || ''} onChange={e => setStation(s.id, { contactName: e.target.value })} />
                      <input className="w-32 px-2 py-1 mt-1 border border-gray-200 rounded text-xs block" placeholder="SĐT, cách nhau dấu phẩy" value={(s.phones || []).join(', ')} onChange={e => setStation(s.id, { phones: e.target.value.split(',').map(x => x.trim()) })} />
                    </td>
                    {RATE_TYPES.map(([t]) => (
                      <td key={t} className={td}>
                        <NumCell value={s.rates[t]} inherited={config.defaults.partnerRates[t]} onChange={v => {
                          const rates = { ...s.rates };
                          if (v === undefined) delete rates[t]; else rates[t] = v;
                          setStation(s.id, { rates });
                        }} />
                      </td>
                    ))}
                    <td className={td}><NumCell width="w-16" value={s.kmRate} inherited={config.defaults.kmRate} onChange={v => setStation(s.id, { kmRate: v ?? null })} /></td>
                    <td className={td}><NumCell width="w-14" value={s.freeKm} inherited={config.defaults.freeKm} onChange={v => setStation(s.id, { freeKm: v ?? null })} /></td>
                    <td className={`${td} text-center`}><input type="checkbox" checked={Boolean(s.noDistanceFee)} onChange={e => setStation(s.id, { noDistanceFee: e.target.checked })} /></td>
                    <td className={td}><input className="w-48 px-2 py-1 border border-gray-200 rounded text-xs" value={s.note || ''} onChange={e => setStation(s.id, { note: e.target.value })} /></td>
                    <td className={`${td} text-center font-semibold`}>{assignedCount[s.id] || 0}</td>
                    <td className={td}>
                      <button
                        disabled={Boolean(assignedCount[s.id])}
                        title={assignedCount[s.id] ? 'Còn KTV thuộc trạm này' : 'Xoá trạm'}
                        onClick={() => update(c => ({ ...c, stations: c.stations.filter(x => x.id !== s.id) }))}
                        className="p-1 text-gray-400 hover:text-red-600 disabled:opacity-30 disabled:hover:text-gray-400 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Giá mặc định & quy tắc ── */}
      {section === 'rules' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 xl:col-span-2 text-xs text-gray-600 leading-relaxed">
            <div className="font-bold text-gray-800 mb-1">Thứ tự lấy giá một ca</div>
            1. Giá Admin sửa tay trên ca (nếu có) → 2. Giá riêng của KTV → 3. Giá của biểu phí trạm (chỉ KTV không chính thức) → 4. Bảng giá mặc định bên dưới (chính thức / cộng tác).
            Phí km = (số km − số km miễn) × đơn giá/km; ca Thay lọc / Sửa chữa dùng "miễn km TL/SC" (KTV chính thức dùng chung một ngưỡng).
            KTV hoặc trạm bật "Không tính km", hoặc đơn giá/km = 0, thì không có phí km.
          </div>

          <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
            <div className="font-bold text-sm text-[#1B3A6B] mb-3">Bảng giá mặc định (VNĐ/ca)</div>
            <table className="text-xs w-full">
              <thead><tr><th className={`${th} text-left`}>Loại ca</th><th className={th}>KTV chính thức</th><th className={th}>KTV trạm / cộng tác</th></tr></thead>
              <tbody>
                {RATE_TYPES.map(([t, label]) => (
                  <tr key={t}>
                    <td className={td}>{label}</td>
                    <td className={td}><NumCell value={config.defaults.officialRates[t]} onChange={v => update(c => ({ ...c, defaults: { ...c.defaults, officialRates: { ...c.defaults.officialRates, [t]: v ?? 0 } } }))} /></td>
                    <td className={td}><NumCell value={config.defaults.partnerRates[t]} onChange={v => update(c => ({ ...c, defaults: { ...c.defaults, partnerRates: { ...c.defaults.partnerRates, [t]: v ?? 0 } } }))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 space-y-2 text-xs">
              <div className="font-bold text-sm text-[#1B3A6B] mb-1">Phí khoảng cách (mặc định)</div>
              <label className="flex items-center justify-between gap-2">Đơn giá mỗi km vượt (VNĐ)<NumCell value={config.defaults.kmRate} onChange={v => update(c => ({ ...c, defaults: { ...c.defaults, kmRate: v ?? 0 } }))} /></label>
              <label className="flex items-center justify-between gap-2">Số km miễn phí<NumCell value={config.defaults.freeKm} onChange={v => update(c => ({ ...c, defaults: { ...c.defaults, freeKm: v ?? 0 } }))} /></label>
              <label className="flex items-center justify-between gap-2">Số km miễn phí ca Thay lọc / Sửa chữa (KTV không chính thức)<NumCell value={config.defaults.freeKmTLSC} onChange={v => update(c => ({ ...c, defaults: { ...c.defaults, freeKmTLSC: v ?? 0 } }))} /></label>
              <label className="flex items-center gap-2 pt-1">
                <input type="checkbox" checked={config.distance.oncePerDay} onChange={e => update(c => ({ ...c, distance: { oncePerDay: e.target.checked } }))} />
                Mỗi ngày chỉ tính phí km cho 1 ca có phí km cao nhất của KTV (trước 12/2026: ca xa nhất)
              </label>
            </div>

            <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 space-y-2 text-xs">
              <div className="font-bold text-sm text-[#1B3A6B] mb-1">Tăng ca</div>
              <label className="flex items-center justify-between gap-2">Số tiền cộng mỗi ca (VNĐ)<NumCell value={config.overtime.amount} onChange={v => update(c => ({ ...c, overtime: { ...c.overtime, amount: v ?? 0 } }))} /></label>
              <label className="flex items-center justify-between gap-2">
                Từ khoá trong ghi chú (cách nhau dấu phẩy)
                <input className="w-64 px-2 py-1 border border-gray-200 rounded text-xs" value={config.overtime.keywords.join(', ')} onChange={e => update(c => ({ ...c, overtime: { ...c.overtime, keywords: e.target.value.split(',').map(x => x.trim()) } }))} />
              </label>
              <div className="text-gray-500">Chỉ cộng cho KTV bật cột "Tăng ca". Từ 11/2026 khoản này nằm ở cột Phí khác. Admin tự soát điều kiện 17:50 + đủ 300.000đ/ngày.</div>
            </div>

            <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 space-y-2 text-xs">
              <div className="font-bold text-sm text-[#1B3A6B] mb-1">Hoa hồng bán hàng</div>
              <label className="flex items-center justify-between gap-2">Tỉ lệ trên doanh thu máy (chưa VAT)<DecimalCell value={Math.round(config.commission.deviceRate * 10000) / 100} suffix="%" onChange={v => update(c => ({ ...c, commission: { ...c.commission, deviceRate: v / 100 } }))} /></label>
              <label className="flex items-center justify-between gap-2">Tỉ lệ trên doanh thu lõi lọc / linh kiện / khác<DecimalCell value={Math.round(config.commission.filterRate * 10000) / 100} suffix="%" onChange={v => update(c => ({ ...c, commission: { ...c.commission, filterRate: v / 100 } }))} /></label>
              <label className="flex items-center justify-between gap-2">Hệ số VAT (doanh thu chia cho)<DecimalCell value={config.commission.vatDivisor} onChange={v => update(c => ({ ...c, commission: { ...c.commission, vatDivisor: v } }))} /></label>
              <label className="flex items-center justify-between gap-2">Mức trừ giao lắp mặc định khi đơn có máy (VNĐ)<NumCell value={config.commission.installDeduction} onChange={v => update(c => ({ ...c, commission: { ...c.commission, installDeduction: v ?? 0 } }))} /></label>
              <div className="text-gray-500">Mức trừ thực tế: giá "Giao + lắp" riêng của KTV bán hàng (nếu &gt; 0) → giá giao lắp của trạm (nếu &gt; 0) → mức mặc định này.</div>
            </div>
          </div>
        </div>
      )}

      {/* ── Lịch sử ── */}
      {section === 'history' && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-auto">
          <table className="text-xs min-w-full">
            <thead><tr>
              <th className={`${th} text-left`}>Áp dụng từ</th><th className={`${th} text-left`}>Ghi chú</th><th className={`${th} text-left`}>Người lưu</th><th className={`${th} text-left`}>Thời điểm lưu</th><th className={th}></th>
            </tr></thead>
            <tbody>
              {versions.map(v => (
                <tr key={v.id} className={version?.id === v.id ? 'bg-blue-50/60' : ''}>
                  <td className={`${td} font-semibold`}>{v.effectiveMonth}</td>
                  <td className={td}>{v.note || '—'}</td>
                  <td className={td}>{v.createdByName || '—'}</td>
                  <td className={td}>{new Date(v.createdAt).toLocaleString('vi-VN')}</td>
                  <td className={td}>
                    <button className="text-[#00A3FF] font-semibold cursor-pointer" onClick={() => changeViewMonth(v.effectiveMonth)}>Xem tháng này</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Thanh lưu ── */}
      {dirty && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 bg-white border border-amber-300 shadow-xl rounded-xl px-4 py-3 flex flex-wrap items-center gap-3 text-sm max-w-[95vw]">
          <AlertTriangle className="h-4 w-4 text-amber-500" />
          <span className="font-semibold text-gray-800">Có thay đổi chưa lưu</span>
          <label className="text-gray-600">Áp dụng từ tháng</label>
          <select className="border border-gray-200 rounded-lg px-2 py-1 text-sm" value={effectiveMonth} onChange={e => setEffectiveMonth(e.target.value)}>
            {MONTHS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <input className="border border-gray-200 rounded-lg px-2 py-1 text-sm w-56" placeholder="Ghi chú thay đổi" value={note} onChange={e => setNote(e.target.value)} />
          <button onClick={() => { if (config) setConfig(JSON.parse(original)); }} className="px-3 py-1.5 rounded-lg text-xs font-bold text-gray-600 hover:bg-gray-100 cursor-pointer">Huỷ</button>
          <button onClick={save} disabled={saving} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#1B3A6B] text-white hover:bg-[#15305a] disabled:opacity-50 flex items-center gap-1.5 cursor-pointer">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}Lưu phiên bản
          </button>
        </div>
      )}
    </div>
  );
}
