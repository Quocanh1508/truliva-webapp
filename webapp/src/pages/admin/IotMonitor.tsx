import React, { useState, useEffect, useCallback } from 'react';
import {
  Cpu,
  Activity,
  AlertTriangle,
  CheckCircle2,
  Wifi,
  WifiOff,
  RefreshCw,
  Search,
  Plus,
  Send,
  Loader2,
  Droplets,
  Clock,
  X,
  ChevronLeft,
  ChevronRight,
  Layers,
  Info,
  Radio,
  Bell,
  BellOff,
  CheckCheck,
  Copy,
  Check,
  Phone,
  User,
  Users,
  MapPin,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  LineChart,
  Line,
  Legend,
} from 'recharts';
import { fetchApi } from '../../api/client';
import { usePermission } from '../../context/PermissionContext';
import RegisterSerialMember from '../ktv/RegisterSerialMember';

interface Telemetry {
  id: string;
  tdsIn: number | null;
  tdsOut: number | null;
  waterFlowLpm: number | null;
  totalLiters: number | null;
  waterPressure: number | null;
  pumpStatus: string | null;
  errorCode: number;
  recordedAt: string;
  // Bóc tách 3 lõi lọc Truliva
  ppc?: number | null;
  ppcBars?: number | null;
  ppcReplace?: boolean;
  ro?: number | null;
  roBars?: number | null;
  roReplace?: boolean;
  cto?: number | null;
  ctoBars?: number | null;
  ctoReplace?: boolean;
  // Thông số phần cứng & mạng
  rssi?: number | null;
  ip?: string | null;
  uptime?: number | null;
  uartOk?: boolean;
  interval?: number;
  statusByte?: number | null;
  fw?: string | null;
}

interface SerialInfo {
  serialNumber: string;
  model: string;
  productLine?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  address?: string | null;
  province?: string | null;
  status?: string | null;
  activationDate?: string | null;
}

// Người xem được máy trên Mini App: chủ máy (theo serial / theo đơn) và người thân được thêm
interface SerialViewer {
  phone: string;
  name: string | null;
  source: 'SERIAL' | 'ORDER' | 'MEMBER';
  orderCode: string | null;
  addedAt: string | null;
}

interface Alert {
  id: string;
  deviceId: string;
  alertType: string;
  severity: string;
  message: string;
  isResolved: boolean;
  resolvedAt: string | null;
  createdAt: string;
  device?: {
    serialNumber: string;
    firmwareVersion: string | null;
    isMuted?: boolean;
  };
}

interface IotDevice {
  id: string;
  serialNumber: string;
  mqttUsername: string | null;
  firmwareVersion: string | null;
  lastSeenAt: string | null;
  isOnline: boolean;
  isMuted?: boolean;
  latestTelemetry: Telemetry | null;
  serialInfo?: SerialInfo | null;
  // Dòng máy do backend xác định (dùng chung với logic cảnh báo lõi lọc)
  modelConfig?: { model: string; filterCount: 2 | 3; indicatorType: 'BARS' | 'LIGHT'; source: string } | null;
  configJson?: { lastCommand?: LastCommand; [key: string]: any } | null;
  unresolvedAlerts: number;
  totalReadings: number;
  createdAt: string;
}

interface LastCommand {
  id: string;
  cmd: string;
  params?: Record<string, any>;
  status: 'sent' | 'acknowledged' | 'in_progress' | 'failed' | 'publish_failed';
  error?: string | null;
  sentAt: string;
  sentBy?: string | null;
  respondedAt?: string;
  // Xác minh bằng telemetry sau lệnh (backend: verifyLastCommand)
  verified?: boolean;
  verifiedAt?: string;
  evidence?: { bootAt?: string; uptime?: number; resetReason?: string | null; firstTelemetryAfterSec?: number; interval?: number; telemetryAfterSec?: number };
}

const COMMAND_LABELS: Record<string, string> = {
  set_interval: 'Đổi tần suất gửi',
  ping: 'Ping',
  reboot: 'Khởi động lại',
  ota: 'Cập nhật firmware (OTA)',
};

function describeLastCommand(c: LastCommand): { text: string; className: string } {
  // Đã đối chiếu được với dữ liệu thật từ chip → mạnh hơn "máy xác nhận"
  if (c.verified && c.evidence) {
    const e = c.evidence;
    if (c.cmd === 'reboot' && e.bootAt) {
      const boot = new Date(e.bootAt).toLocaleTimeString('vi-VN');
      return {
        text: `✔ Chip đã khởi động lại lúc ${boot}${e.resetReason ? ` (reset_reason: ${e.resetReason})` : ''}${e.firstTelemetryAfterSec != null ? ` · có dữ liệu lại sau ${e.firstTelemetryAfterSec}s` : ''}`,
        className: 'text-emerald-700',
      };
    }
    if (c.cmd === 'set_interval' && e.interval != null) return { text: `✔ Chip đang gửi dữ liệu mỗi ${e.interval}s`, className: 'text-emerald-700' };
    if (c.cmd === 'ping' && e.telemetryAfterSec != null) return { text: `✔ Chip gửi dữ liệu mới sau ${e.telemetryAfterSec}s`, className: 'text-emerald-700' };
  }
  const ageMs = Date.now() - new Date(c.sentAt).getTime();
  const verifiable = ['reboot', 'set_interval', 'ping'].includes(c.cmd);
  switch (c.status) {
    case 'acknowledged':
      if (!verifiable) return { text: 'Máy đã xác nhận', className: 'text-emerald-700' };
      return ageMs > 60 * 60_000
        ? { text: 'Máy đã nhận lệnh nhưng chưa xác minh được tác động', className: 'text-amber-700' }
        : { text: 'Máy đã nhận lệnh, đang chờ dữ liệu để xác minh…', className: 'text-blue-700' };
    case 'in_progress': return { text: 'Đang thực hiện', className: 'text-blue-700' };
    case 'failed': return { text: `Máy báo lỗi${c.error ? `: ${c.error}` : ''}`, className: 'text-rose-700' };
    case 'publish_failed': return { text: `Không gửi được${c.error ? ` (${c.error})` : ''}`, className: 'text-rose-700' };
    default: {
      const ageMs = Date.now() - new Date(c.sentAt).getTime();
      return ageMs > 60_000
        ? { text: 'Chưa thấy máy phản hồi', className: 'text-amber-700' }
        : { text: 'Đang chờ máy phản hồi…', className: 'text-gray-600' };
    }
  }
}

// Tên ngắn của các loại cảnh báo do src/services/mqttService.ts tạo
const ALERT_LABELS: Record<string, string> = {
  OFFLINE: 'Mất kết nối',
  UNSTABLE_CONNECTION: 'Kết nối chập chờn',
  UART_ERROR: 'Lỗi UART',
  TDS_HIGH: 'TDS cao',
  TDS_CRITICAL: 'TDS rất cao',
  FILTER_PPC_REPLACE: 'Cần thay lõi PGP',
  FILTER_PCB_REPLACE: 'Cần thay lõi PCB',
  FILTER_RO_REPLACE: 'Cần thay màng RO',
  FILTER_CTO_REPLACE: 'Cần thay lõi CTO',
  PUMP_ERROR: 'Lỗi bơm',
  DEVICE_ERROR: 'Máy báo mã lỗi',
  OTA_ROLLBACK: 'Cập nhật firmware thất bại',
};
const alertLabel = (type: string) => ALERT_LABELS[type] || type;

// ── Helpers ──
function formatUptime(seconds?: number | null): string {
  if (seconds == null) return '--';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} phút`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours < 24) return `${hours}h ${remMinutes}m`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return `${days} ngày ${remHours}h`;
}

function formatShortModel(serialInfo?: SerialInfo | null, modelConfig?: IotDevice['modelConfig']): string | null {
  const raw = (serialInfo?.model || serialInfo?.productLine || '').trim();
  const cleaned = raw
    .replace(/máy\s*lọc\s*nước/gi, '')
    .replace(/truliva/gi, '')
    .replace(/delica/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned) return cleaned;
  if (modelConfig?.source && modelConfig.source !== 'default' && modelConfig.model) {
    return modelConfig.model;
  }
  return null;
}

// Máy 3 lõi (vạch): theo đúng màn hình máy (bảng giải mã QY-KRL5018-P): 0–2 nháy đỏ | 3–24 1 vạch | 25–49 2 | 50–74 3 | 75–100 4.
// Máy 2 lõi (đèn) chưa khảo sát màn hình nên giữ ngưỡng cũ (<10 đỏ, ≤25 sắp thay). Giữ khớp với IotDeviceCard (Mini App) và mqttService.
function getFilterState(percent?: number | null, replace?: boolean, indicatorType: 'BARS' | 'LIGHT' = 'BARS', customBars?: number | null) {
  const val = percent ?? 80;
  const isLight = indicatorType === 'LIGHT';
  if (replace || (percent != null && (isLight ? percent < 10 : percent < 3))) {
    const ind = isLight ? 'Nháy đèn đỏ' : '1 vạch nháy đỏ';
    return { text: 'Cần thay', color: 'text-rose-700', bg: 'bg-rose-100', bar: 'bg-rose-600', isCritical: true, indicator: ind, bars: 1 };
  }
  if (percent != null && (isLight ? percent <= 25 : percent < 25)) {
    const ind = isLight ? 'Sáng đèn trắng' : '1 vạch xanh';
    return { text: 'Sắp thay', color: 'text-amber-700', bg: 'bg-amber-100', bar: 'bg-amber-500', isCritical: false, indicator: ind, bars: 1 };
  }
  const calcBars = customBars ?? (val >= 75 ? 4 : (val >= 50 ? 3 : 2));
  const ind = indicatorType === 'LIGHT' ? 'Sáng đèn trắng' : `${calcBars}/4 vạch`;
  return { text: 'Đang tốt', color: 'text-emerald-700', bg: 'bg-emerald-100', bar: 'bg-emerald-500', isCritical: false, indicator: ind, bars: calcBars };
}

export default function IotMonitor() {
  // Quyền điều khiển (gửi lệnh, đăng ký, tắt chuông, xử lý cảnh báo) — khớp với kiểm tra ở backend
  const { hasPermission } = usePermission();
  const canControl = hasPermission('IOT_DEVICE_CONTROL');
  const canAddSerialMember = hasPermission('SERIAL_MEMBER_ADD_BY_KTV');
  const [devices, setDevices] = useState<IotDevice[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Filters, Search & Pagination
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'online' | 'offline' | 'alerts'>('all');
  const [activeSubTab, setActiveSubTab] = useState<'devices' | 'alerts' | 'members'>('devices');
  const [memberPrefill, setMemberPrefill] = useState<{ serial: string; ownerPhone: string }>({ serial: '', ownerPhone: '' });
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 36;
  const [pagination, setPagination] = useState({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 });
  const [deviceStats, setDeviceStats] = useState({ total: 0, online: 0, offline: 0 });

  // Selected device for details modal
  const [selectedDevice, setSelectedDevice] = useState<IotDevice | null>(null);
  const [deviceTelemetry, setDeviceTelemetry] = useState<Telemetry[]>([]);
  const [loadingTelemetry, setLoadingTelemetry] = useState(false);
  // Gắn kèm serial để không hiện nhầm người của máy vừa xem trước đó
  const [deviceViewers, setDeviceViewers] = useState<{ serial: string; list: SerialViewer[] | null } | null>(null);
  const [modalChartTab, setModalChartTab] = useState<'tds' | 'filters'>('tds');

  // New device modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [newSerial, setNewSerial] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [submittingAdd, setSubmittingAdd] = useState(false);
  const [addResult, setAddResult] = useState<any>(null);

  // Command modal
  const [showCommandModal, setShowCommandModal] = useState(false);
  const [commandDevice, setCommandDevice] = useState<IotDevice | null>(null);
  const [selectedCommand, setSelectedCommand] = useState('set_interval');
  const [commandParam, setCommandParam] = useState('120');
  const [sendingCommand, setSendingCommand] = useState(false);
  const [mutingSerial, setMutingSerial] = useState<string | null>(null);
  const [resolvingAll, setResolvingAll] = useState(false);
  const [copiedSerial, setCopiedSerial] = useState<string | null>(null);
  const [copiedPhoneKey, setCopiedPhoneKey] = useState<string | null>(null);

  const handleCopySerial = (e: React.MouseEvent, serial: string) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(serial);
    setCopiedSerial(serial);
    setTimeout(() => setCopiedSerial(null), 2000);
  };

  const handleCopyPhone = (e: React.MouseEvent, key: string, phone: string) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(phone);
    setCopiedPhoneKey(key);
    setTimeout(() => setCopiedPhoneKey(null), 2000);
  };

  // Debounce search input & reset to page 1 on filter/search change
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchTerm]);

  // Fetch devices data (server-side pagination + search + status filter)
  const fetchData = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    else setRefreshing(true);

    try {
      const qs = new URLSearchParams({
        page: String(page),
        limit: String(PAGE_SIZE),
        status: filterTab,
      });
      if (debouncedSearch) qs.set('search', debouncedSearch);

      const [devicesData, alertData] = await Promise.all([
        fetchApi(`/iot/devices?${qs.toString()}`),
        fetchApi('/iot/alerts?resolved=false')
      ]);

      const nextDevices: IotDevice[] = devicesData?.devices || [];
      setDevices(nextDevices);
      if (devicesData?.pagination) {
        setPagination(devicesData.pagination);
      } else {
        setPagination({ page: 1, limit: PAGE_SIZE, total: nextDevices.length, totalPages: 1 });
      }
      if (devicesData?.stats) {
        setDeviceStats(devicesData.stats);
      } else {
        const on = nextDevices.filter((d) => d.isOnline).length;
        setDeviceStats({ total: nextDevices.length, online: on, offline: nextDevices.length - on });
      }
      setAlerts(alertData?.alerts || []);
      // Đồng bộ máy đang mở chi tiết với dữ liệu mới (trạng thái lệnh, online, chỉ số live)
      setSelectedDevice((prev) => (prev ? nextDevices.find((d) => d.serialNumber === prev.serialNumber) || prev : prev));
    } catch (error) {
      console.error('Error fetching IoT data:', error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [page, filterTab, debouncedSearch]);

  useEffect(() => {
    fetchData();
    // Auto refresh every 8 seconds for real-time monitoring
    const timer = setInterval(() => fetchData(true), 8000);
    return () => clearInterval(timer);
  }, [fetchData]);

  // Fetch telemetry history when a device is selected
  const handleSelectDevice = async (device: IotDevice) => {
    setSelectedDevice(device);
    setLoadingTelemetry(true);
    setDeviceViewers(null);
    fetchApi(`/iot/devices/${device.serialNumber}`)
      .then((d) => setDeviceViewers({ serial: device.serialNumber, list: d.viewers }))
      .catch(() => setDeviceViewers({ serial: device.serialNumber, list: null }));
    try {
      const data = await fetchApi(`/iot/devices/${device.serialNumber}/telemetry?limit=60`);
      // Sort ascending for chart
      const sorted = (data?.telemetry || []).sort(
        (a: Telemetry, b: Telemetry) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime()
      );
      setDeviceTelemetry(sorted);
    } catch (e) {
      console.error('Failed to load telemetry:', e);
    } finally {
      setLoadingTelemetry(false);
    }
  };

  // Register new device
  const handleAddDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSerial.trim()) return;

    setSubmittingAdd(true);
    setAddResult(null);
    try {
      const data = await fetchApi('/iot/devices', {
        method: 'POST',
        body: JSON.stringify({
          serialNumber: newSerial.trim().toUpperCase(),
          mqttPassword: newPassword.trim() || undefined
        })
      });

      setAddResult(data);
      fetchData(true);
    } catch (error: any) {
      alert(error.message || 'Lỗi khi đăng ký thiết bị');
    } finally {
      setSubmittingAdd(false);
    }
  };

  // Send command to ESP32
  const handleSendCommand = async () => {
    if (!commandDevice) return;
    setSendingCommand(true);
    try {
      let params: Record<string, any> = {};
      if (selectedCommand === 'set_interval') {
        const sec = Number(commandParam);
        if (!Number.isInteger(sec) || sec < 1 || sec > 3600) {
          alert('❌ Tần suất phải là số nguyên từ 1 đến 3600 giây');
          return;
        }
        params = { interval: sec };
      }

      const data = await fetchApi(`/iot/devices/${commandDevice.serialNumber}/command`, {
        method: 'POST',
        body: JSON.stringify({ command: selectedCommand, params })
      });

      alert(`✅ ${data?.message || 'Lệnh đã được gửi thành công'}`);
      setShowCommandModal(false);
      fetchData(true);
    } catch (e: any) {
      alert(`❌ ${e.message || 'Lỗi khi gửi lệnh'}`);
    } finally {
      setSendingCommand(false);
    }
  };

  // Resolve alert
  const handleResolveAlert = async (alertId: string) => {
    try {
      await fetchApi(`/iot/alerts/${alertId}/resolve`, {
        method: 'PATCH'
      });
      setAlerts((prev) => prev.filter((a) => a.id !== alertId));
      fetchData(true);
    } catch (e) {
      console.error('Resolve alert error:', e);
    }
  };

  // Toggle mute for a device
  const handleToggleMute = async (serial: string, currentMuted: boolean) => {
    const willMute = !currentMuted;
    const confirmMsg = willMute
      ? `Tắt thông báo cho máy ${serial}?\n\nHệ thống sẽ dừng tạo cảnh báo từ máy này và tự động đánh dấu đã xử lý các cảnh báo đang mở.`
      : `Bật lại nhận thông báo từ máy ${serial}?`;

    if (!window.confirm(confirmMsg)) return;

    setMutingSerial(serial);
    try {
      await fetchApi(`/iot/devices/${serial}/mute`, {
        method: 'PATCH',
        body: JSON.stringify({ muted: willMute, resolveExisting: true })
      });

      // Cập nhật ngay trên UI
      setDevices((prev) =>
        prev.map((d) =>
          d.serialNumber === serial
            ? { ...d, isMuted: willMute, unresolvedAlerts: willMute ? 0 : d.unresolvedAlerts }
            : d
        )
      );

      setSelectedDevice((prev) =>
        prev && prev.serialNumber === serial
          ? { ...prev, isMuted: willMute, unresolvedAlerts: willMute ? 0 : prev.unresolvedAlerts }
          : prev
      );

      if (willMute) {
        setAlerts((prev) => prev.filter((a) => a.device?.serialNumber !== serial && a.deviceId !== serial));
      }

      fetchData(true);
    } catch (err: any) {
      alert(`Lỗi khi đổi trạng thái thông báo: ${err.message || 'Thao tác thất bại'}`);
    } finally {
      setMutingSerial(null);
    }
  };

  // Bulk resolve alerts
  const handleResolveAllAlerts = async (serialNumber?: string) => {
    const confirmMsg = serialNumber
      ? `Đánh dấu đã xử lý tất cả cảnh báo của máy ${serialNumber}?`
      : `Đánh dấu đã xử lý tất cả cảnh báo (${alerts.length} cảnh báo) trên toàn hệ thống?`;

    if (!window.confirm(confirmMsg)) return;

    setResolvingAll(true);
    try {
      await fetchApi('/iot/alerts/resolve-all', {
        method: 'POST',
        body: JSON.stringify({ serialNumber })
      });

      if (serialNumber) {
        setAlerts((prev) => prev.filter((a) => a.device?.serialNumber !== serialNumber && a.deviceId !== serialNumber));
        setDevices((prev) =>
          prev.map((d) => (d.serialNumber === serialNumber ? { ...d, unresolvedAlerts: 0 } : d))
        );
        setSelectedDevice((prev) =>
          prev && prev.serialNumber === serialNumber ? { ...prev, unresolvedAlerts: 0 } : prev
        );
      } else {
        setAlerts([]);
        setDevices((prev) => prev.map((d) => ({ ...d, unresolvedAlerts: 0 })));
        setSelectedDevice((prev) => (prev ? { ...prev, unresolvedAlerts: 0 } : null));
      }

      fetchData(true);
    } catch (err: any) {
      alert(`Lỗi khi xử lý cảnh báo: ${err.message || 'Thao tác thất bại'}`);
    } finally {
      setResolvingAll(false);
    }
  };

  // Filtered devices (server đã lọc theo search & status, chỉ hiển thị trực tiếp)
  const filteredDevices = devices;

  // Calculate statistics (dùng tổng toàn hệ thống từ server)
  const totalDevicesCount = deviceStats.total;
  const onlineCount = deviceStats.online;
  const offlineCount = deviceStats.offline;
  const totalAlerts = alerts.length;

  return (
    <div className="p-2.5 sm:p-5 md:p-8 max-w-7xl mx-auto space-y-4 sm:space-y-6">
      {/* ── HEADER ── */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3.5 sm:gap-4 bg-white p-4 sm:p-6 rounded-2xl border border-gray-100 shadow-xs">
        <div className="flex items-center gap-3 sm:gap-3.5">
          <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-[#1B3A6B] text-white flex items-center justify-center shadow-md shrink-0">
            <Cpu size={22} className="sm:w-6 sm:h-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-2xl font-bold text-gray-900 flex items-center flex-wrap gap-1.5 sm:gap-2">
              <span>Giám Sát Máy IoT</span>
              <span className="text-[11px] sm:text-xs px-2 py-0.5 rounded-full bg-blue-50 text-[#1B3A6B] font-semibold border border-blue-100 font-mono">
                MQTT Live
              </span>
            </h1>
            <p className="text-xs sm:text-sm text-gray-500 mt-0.5 line-clamp-1 sm:line-clamp-none">
              Theo dõi TDS, tuổi thọ 3 lõi lọc (PPC, RO, CTO) & điều khiển từ xa
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 sm:gap-3 w-full sm:w-auto">
          <button
            onClick={() => fetchData(true)}
            disabled={refreshing}
            className="border border-gray-200 bg-white hover:bg-gray-50 active:bg-gray-100 text-gray-700 font-semibold rounded-xl px-3 py-2 sm:px-4 sm:py-2.5 flex items-center justify-center gap-2 transition-all text-xs sm:text-sm shadow-xs cursor-pointer"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin text-blue-600' : 'sm:w-4 sm:h-4'} />
            Làm mới
          </button>
          {canControl && (
          <button
            onClick={() => {
              setNewSerial('');
              setNewPassword('');
              setAddResult(null);
              setShowAddModal(true);
            }}
            className="bg-[#1B3A6B] hover:bg-[#2A518E] text-white font-semibold rounded-xl px-3 py-2 sm:px-4 sm:py-2.5 shadow-xs transition-all active:scale-[0.98] flex items-center justify-center gap-1.5 sm:gap-2 text-xs sm:text-sm cursor-pointer"
          >
            <Plus size={16} className="sm:w-4.5 sm:h-4.5" />
            Đăng ký IoT
          </button>
          )}
        </div>
      </div>

      {/* ── STATS CARDS ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        {/* Total Devices */}
        <div className="bg-white p-3.5 sm:p-5 rounded-xl sm:rounded-2xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[10px] sm:text-xs font-bold text-gray-500 uppercase tracking-wider">Tổng Thiết Bị</p>
            <p className="text-2xl sm:text-3xl font-black text-gray-900 mt-0.5 sm:mt-1">{totalDevicesCount.toLocaleString('vi-VN')}</p>
          </div>
          <div className="w-9 h-9 sm:w-12 sm:h-12 rounded-xl bg-blue-50 text-[#1B3A6B] flex items-center justify-center shrink-0">
            <Cpu size={18} className="sm:w-6 sm:h-6" />
          </div>
        </div>

        {/* Online Devices */}
        <div className="bg-white p-3.5 sm:p-5 rounded-xl sm:rounded-2xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[10px] sm:text-xs font-bold text-gray-500 uppercase tracking-wider">Trực Tuyến</p>
            <p className="text-2xl sm:text-3xl font-black text-emerald-600 mt-0.5 sm:mt-1">{onlineCount.toLocaleString('vi-VN')}</p>
          </div>
          <div className="w-9 h-9 sm:w-12 sm:h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <Wifi size={18} className="sm:w-6 sm:h-6" />
          </div>
        </div>

        {/* Offline Devices */}
        <div className="bg-white p-3.5 sm:p-5 rounded-xl sm:rounded-2xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[10px] sm:text-xs font-bold text-gray-500 uppercase tracking-wider">Mất Kết Nối</p>
            <p className="text-2xl sm:text-3xl font-black text-slate-500 mt-0.5 sm:mt-1">{offlineCount.toLocaleString('vi-VN')}</p>
          </div>
          <div className="w-9 h-9 sm:w-12 sm:h-12 rounded-xl bg-gray-100 text-gray-500 flex items-center justify-center shrink-0">
            <WifiOff size={18} className="sm:w-6 sm:h-6" />
          </div>
        </div>

        {/* Alerts */}
        <div className="bg-white p-3.5 sm:p-5 rounded-xl sm:rounded-2xl border border-gray-100 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[10px] sm:text-xs font-bold text-gray-500 uppercase tracking-wider">Cảnh Báo Lỗi</p>
            <p className="text-2xl sm:text-3xl font-black text-rose-600 mt-0.5 sm:mt-1">{totalAlerts}</p>
          </div>
          <div className="w-9 h-9 sm:w-12 sm:h-12 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
            <AlertTriangle size={18} className="sm:w-6 sm:h-6" />
          </div>
        </div>
      </div>

      {/* ── TABS & NAVIGATION ── */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 border-b border-gray-200 pb-2">
        <div className={`grid ${canAddSerialMember ? 'grid-cols-3' : 'grid-cols-2'} gap-2 w-full sm:w-auto sm:flex sm:items-center`}>
          <button
            onClick={() => setActiveSubTab('devices')}
            className={`px-3 py-2 font-bold text-xs sm:text-sm rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeSubTab === 'devices'
                ? 'bg-[#1B3A6B] text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <Radio size={15} />
            Máy IoT ({totalDevicesCount.toLocaleString('vi-VN')})
          </button>
          <button
            onClick={() => setActiveSubTab('alerts')}
            className={`px-3 py-2 font-bold text-xs sm:text-sm rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeSubTab === 'alerts'
                ? 'bg-rose-600 text-white shadow-xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <AlertTriangle size={15} />
            Cảnh Báo ({alerts.length})
          </button>
          {canAddSerialMember && (
            <button
              onClick={() => setActiveSubTab('members')}
              className={`px-3 py-2 font-bold text-xs sm:text-sm rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                activeSubTab === 'members'
                  ? 'bg-[#1B3A6B] text-white shadow-xs'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <Users size={15} />
              <span>Thêm người thân</span>
            </button>
          )}
        </div>

        {activeSubTab === 'devices' && (
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
            {/* Search Box */}
            <div className="relative flex-1 sm:w-64">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder="Tìm Serial, Model, Khách..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-gray-200 bg-white text-xs sm:text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
            </div>

            {/* Filter Tabs */}
            <div className="grid grid-cols-4 sm:flex bg-gray-100 p-1 rounded-xl text-xs font-semibold text-center">
              <button
                onClick={() => { setFilterTab('all'); setPage(1); }}
                className={`py-1.5 px-2.5 rounded-lg transition-all cursor-pointer ${
                  filterTab === 'all' ? 'bg-white text-gray-800 shadow-2xs font-bold' : 'text-gray-500'
                }`}
              >
                Tất cả
              </button>
              <button
                onClick={() => { setFilterTab('online'); setPage(1); }}
                className={`py-1.5 px-2.5 rounded-lg transition-all cursor-pointer ${
                  filterTab === 'online' ? 'bg-emerald-500 text-white shadow-2xs font-bold' : 'text-gray-500'
                }`}
              >
                Online
              </button>
              <button
                onClick={() => { setFilterTab('offline'); setPage(1); }}
                className={`py-1.5 px-2.5 rounded-lg transition-all cursor-pointer ${
                  filterTab === 'offline' ? 'bg-gray-600 text-white shadow-2xs font-bold' : 'text-gray-500'
                }`}
              >
                Offline
              </button>
              <button
                onClick={() => { setFilterTab('alerts'); setPage(1); }}
                className={`py-1.5 px-2.5 rounded-lg transition-all cursor-pointer ${
                  filterTab === 'alerts' ? 'bg-rose-500 text-white shadow-2xs font-bold' : 'text-gray-500'
                }`}
              >
                Lỗi
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── MAIN CONTENT AREA ── */}
      {activeSubTab === 'members' && canAddSerialMember ? (
        <RegisterSerialMember
          embedded
          prefillSerial={memberPrefill.serial}
          prefillOwnerPhone={memberPrefill.ownerPhone}
        />
      ) : loading ? (
        <div className="flex flex-col items-center justify-center py-16 text-gray-400 gap-3">
          <Loader2 className="animate-spin text-[#1B3A6B]" size={36} />
          <p className="text-sm font-semibold">Đang tải dữ liệu thiết bị IoT...</p>
        </div>
      ) : activeSubTab === 'alerts' ? (
        /* ── ALERTS LIST ── */
        <div className="space-y-3">
          {alerts.length > 0 && (
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between bg-white p-4 rounded-2xl border border-gray-100 shadow-xs gap-3">
              <div>
                <h4 className="font-bold text-gray-800 text-sm">Danh Sách Cảnh Báo Thiết Bị</h4>
                <p className="text-xs text-gray-500">Có {alerts.length} cảnh báo đang chờ xử lý.</p>
              </div>
              {canControl && (
              <button
                onClick={() => handleResolveAllAlerts()}
                disabled={resolvingAll}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2 rounded-xl text-xs transition-colors flex items-center gap-1.5 shadow-xs shrink-0 cursor-pointer"
              >
                {resolvingAll ? <Loader2 size={14} className="animate-spin" /> : <CheckCheck size={14} />}
                Đánh dấu đã xử lý toàn bộ ({alerts.length})
              </button>
              )}
            </div>
          )}

          {alerts.length === 0 ? (
            <div className="bg-white p-12 text-center rounded-2xl border border-gray-100 shadow-sm text-gray-500">
              <CheckCircle2 size={48} className="mx-auto text-emerald-500 mb-3" />
              <h3 className="font-bold text-gray-800 text-lg">Không Có Cảnh Báo Nào</h3>
              <p className="text-sm mt-1">Tất cả máy lọc nước IoT đều đang hoạt động an toàn và ổn định.</p>
            </div>
          ) : (
            alerts.map((alert) => (
              <div
                key={alert.id}
                className={`p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 transition-all shadow-xs ${
                  alert.severity === 'CRITICAL'
                    ? 'bg-rose-50/60 border-rose-200 text-rose-900'
                    : 'bg-amber-50/60 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                      alert.severity === 'CRITICAL'
                        ? 'bg-rose-500 text-white'
                        : 'bg-amber-500 text-white'
                    }`}
                  >
                    <AlertTriangle size={20} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-base">{alert.device?.serialNumber || alert.deviceId}</span>
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-bold uppercase tracking-wider ${
                          alert.severity === 'CRITICAL'
                            ? 'bg-rose-200 text-rose-800'
                            : 'bg-amber-200 text-amber-800'
                        }`}
                      >
                        {alertLabel(alert.alertType)}
                      </span>
                      {alert.device?.isMuted && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-200 text-amber-900">
                          <BellOff size={10} />
                          Đã tắt thông báo
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-medium mt-1">{alert.message}</p>
                    <p className="text-xs text-gray-500 mt-1 flex items-center gap-1">
                      <Clock size={12} />
                      {new Date(alert.createdAt).toLocaleString('vi-VN')}
                    </p>
                  </div>
                </div>

                {canControl && (
                <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                  {alert.device?.serialNumber && !alert.device.isMuted && (
                    <button
                      onClick={() => handleToggleMute(alert.device!.serialNumber, false)}
                      disabled={mutingSerial === alert.device.serialNumber}
                      className="bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 px-3 py-2 rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1 cursor-pointer"
                      title="Tắt cảnh báo máy này để chặn spam"
                    >
                      {mutingSerial === alert.device.serialNumber ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <BellOff size={13} />
                      )}
                      Tắt máy này
                    </button>
                  )}
                  <button
                    onClick={() => handleResolveAlert(alert.id)}
                    className="bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-300 px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <CheckCircle2 size={14} />
                    Đã xử lý
                  </button>
                </div>
                )}
              </div>
            ))
          )}
        </div>
      ) : (
        /* ── COMPACT DEVICES GRID (4 CỘT TRÊN DESKTOP) ── */
        <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
          {filteredDevices.length === 0 ? (
            <div className="col-span-full bg-white p-12 text-center rounded-2xl border border-gray-100 shadow-sm text-gray-500">
              <Cpu size={48} className="mx-auto text-gray-300 mb-3" />
              <h3 className="font-bold text-gray-800 text-lg">Không Tìm Thấy Thiết Bị IoT</h3>
              <p className="text-sm mt-1">Thử đổi bộ lọc trạng thái hoặc từ khóa tìm kiếm.</p>
            </div>
          ) : (
            filteredDevices.map((device) => {
              const tel = device.latestTelemetry;
              const modelKey = (device.serialInfo?.model || device.serialInfo?.productLine || device.serialNumber || '').toUpperCase();
              const isTwoFilter = device.modelConfig
                ? device.modelConfig.filterCount === 2
                : modelKey.includes('61096') || (tel?.cto == null && (tel?.ppc != null || (tel as any)?.pcb != null));
              const indicatorType: 'BARS' | 'LIGHT' = isTwoFilter ? 'LIGHT' : 'BARS';

              const filter1Val = tel?.ppc ?? (tel as any)?.pcb;
              const filter1Replace = tel?.ppcReplace || (tel as any)?.pcbReplace;
              const filter1Bars = tel?.ppcBars ?? (tel as any)?.pcbBars;

              const ppcState = tel ? getFilterState(filter1Val, filter1Replace, indicatorType, filter1Bars) : null;
              const roState = tel ? getFilterState(tel.ro, tel.roReplace, indicatorType, tel.roBars) : null;
              const ctoState = tel && !isTwoFilter ? getFilterState(tel.cto, tel.ctoReplace, indicatorType, tel.ctoBars) : null;

              // Máy đã từng gắn chip kết nối (phân biệt với serial kho chưa gắn chip lần nào)
              const hasEverConnected = Boolean(device.lastSeenAt || tel);
              const isChipDisconnected = !device.isOnline && hasEverConnected;
              const isUartError = tel?.uartOk === false;
              const isTdsCritical = tel?.tdsOut != null && tel.tdsOut > 100;

              const redReasons: string[] = [];
              if (isChipDisconnected) redReasons.push('Chip mất kết nối');
              if (isUartError) redReasons.push('Lỗi UART');
              if (ppcState?.isCritical) redReasons.push(isTwoFilter ? 'Lõi 1 (PCB) báo đỏ' : 'Lõi 1 (PGP) báo đỏ');
              if (roState?.isCritical) redReasons.push('Lõi RO báo đỏ');
              if (ctoState?.isCritical) redReasons.push('Lõi 3 (CTO) báo đỏ');
              if (isTdsCritical) redReasons.push(`TDS cao (${tel!.tdsOut} ppm)`);
              if (redReasons.length === 0 && device.unresolvedAlerts > 0 && !device.isMuted) {
                const labels = alerts
                  .filter((a) => a.device?.serialNumber === device.serialNumber)
                  .map((a) => alertLabel(a.alertType));
                redReasons.push(...(labels.length > 0 ? labels : [`${device.unresolvedAlerts} cảnh báo lỗi`]));
              }

              const isRedCard = redReasons.length > 0;
              const shortModel = formatShortModel(device.serialInfo, device.modelConfig);
              const customerName = device.serialInfo?.customerName?.trim() || null;
              const customerPhone = device.serialInfo?.customerPhone?.trim() || null;
              const customerLocation = [device.serialInfo?.address?.trim(), device.serialInfo?.province?.trim()]
                .filter(Boolean)
                .join(', ');

              const getMiniFilterPillClass = (state: ReturnType<typeof getFilterState> | null) => {
                if (!state) return 'bg-gray-100 text-gray-500 border-gray-200';
                if (state.isCritical) return 'bg-rose-600 text-white border-rose-700 font-bold shadow-2xs';
                if (state.text === 'Sắp thay') return 'bg-amber-100 text-amber-800 border-amber-300 font-bold';
                return isRedCard
                  ? 'bg-white/90 text-gray-700 border-rose-200'
                  : 'bg-slate-50 text-slate-700 border-slate-200';
              };

              return (
                <div
                  key={device.id}
                  onClick={() => handleSelectDevice(device)}
                  className={`rounded-2xl p-3.5 flex flex-col justify-between gap-2.5 transition-all cursor-pointer relative overflow-hidden ${
                    isRedCard
                      ? 'bg-rose-50 border-2 border-rose-400 shadow-sm hover:shadow-md hover:border-rose-500'
                      : device.isOnline
                        ? 'bg-white border border-emerald-200/90 shadow-xs hover:shadow-md hover:border-blue-300'
                        : 'bg-white border border-gray-200/80 shadow-2xs hover:shadow-sm hover:border-gray-300'
                  }`}
                >
                  <div className="space-y-2.5">
                    {/* Row 1: Số Serial + Model gọn + Badge kết nối */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1 min-w-0">
                          <h3
                            className={`font-bold font-mono tracking-tight text-sm truncate ${
                              isRedCard ? 'text-rose-950' : 'text-gray-900'
                            }`}
                            title={device.serialNumber}
                          >
                            {device.serialNumber}
                          </h3>
                          <button
                            type="button"
                            onClick={(e) => handleCopySerial(e, device.serialNumber)}
                            className={`p-1 rounded-md transition-colors cursor-pointer shrink-0 ${
                              isRedCard
                                ? 'text-rose-500 hover:bg-rose-100 hover:text-rose-800'
                                : 'text-gray-400 hover:bg-gray-100 hover:text-gray-700'
                            }`}
                            title="Sao chép số Serial"
                          >
                            {copiedSerial === device.serialNumber ? (
                              <Check size={13} className="text-emerald-600" />
                            ) : (
                              <Copy size={13} />
                            )}
                          </button>
                        </div>
                        {shortModel && (
                          <span
                            className={`inline-block text-[11px] font-semibold truncate max-w-full ${
                              isRedCard ? 'text-rose-700' : 'text-[#1B3A6B]'
                            }`}
                          >
                            {shortModel}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {device.isMuted && (
                          <span
                            className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-amber-100 text-amber-800 border border-amber-300"
                            title="Đang tắt thông báo máy này"
                          >
                            <BellOff size={11} />
                          </span>
                        )}
                        {device.isOnline && !isUartError ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                            Online
                          </span>
                        ) : isUartError ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white whitespace-nowrap shadow-2xs">
                            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse shrink-0" />
                            Lỗi UART
                          </span>
                        ) : isChipDisconnected ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white whitespace-nowrap shadow-2xs">
                            <WifiOff size={11} className="shrink-0" />
                            Mất kết nối
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 text-gray-500 border border-gray-200 whitespace-nowrap">
                            Chưa gắn chip
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Row 2: Trọng tâm Thông tin Khách hàng & Số điện thoại */}
                    <div
                      className={`rounded-xl px-2.5 py-2 border ${
                        isRedCard
                          ? 'bg-white/95 border-rose-200/90'
                          : customerName || customerPhone
                            ? 'bg-slate-50/90 border-slate-200/70'
                            : 'bg-gray-50/60 border-dashed border-gray-200'
                      }`}
                    >
                      {customerName || customerPhone ? (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-1.5">
                            {customerPhone ? (
                              <a
                                href={`tel:${customerPhone}`}
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1.5 font-mono font-bold text-sm text-[#1B3A6B] hover:text-blue-700 hover:underline min-w-0 truncate"
                                title={`Gọi ${customerPhone}`}
                              >
                                <Phone size={13} className="text-blue-600 shrink-0" />
                                <span className="truncate">{customerPhone}</span>
                              </a>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-xs text-gray-400">
                                <Phone size={12} className="shrink-0" />
                                Chưa có SĐT
                              </span>
                            )}

                            {customerPhone && (
                              <button
                                type="button"
                                onClick={(e) => handleCopyPhone(e, device.id, customerPhone)}
                                className="p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors shrink-0 cursor-pointer"
                                title="Sao chép SĐT khách"
                              >
                                {copiedPhoneKey === device.id ? (
                                  <Check size={12} className="text-emerald-600" />
                                ) : (
                                  <Copy size={12} />
                                )}
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 text-xs text-gray-800 font-semibold min-w-0">
                            <User size={12} className="text-gray-400 shrink-0" />
                            <span className="truncate" title={customerName || undefined}>
                              {customerName || 'Khách hàng'}
                            </span>
                          </div>

                          {customerLocation && (
                            <div
                              className="flex items-center gap-1.5 text-[11px] text-gray-500 min-w-0"
                              title={customerLocation}
                            >
                              <MapPin size={11} className="text-gray-400 shrink-0" />
                              <span className="truncate">{customerLocation}</span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 text-xs text-gray-400 py-0.5">
                          <User size={13} className="shrink-0" />
                          <span className="truncate">Chưa có thông tin khách hàng</span>
                        </div>
                      )}
                    </div>

                    {/* Row 3: Lý do báo đỏ (nếu có) + 1 dòng Pill chỉ số mini */}
                    {isRedCard && (
                      <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-bold shadow-2xs">
                        <AlertTriangle size={13} className="shrink-0" />
                        <span className="truncate" title={redReasons.join(' • ')}>
                          {redReasons.join(' • ')}
                        </span>
                      </div>
                    )}

                    {tel && (
                      <div className="flex items-center flex-wrap gap-1 text-[11px]">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border whitespace-nowrap font-mono font-semibold ${
                            tel.tdsOut != null && tel.tdsOut > 100
                              ? 'bg-rose-600 text-white border-rose-700 font-bold'
                              : tel.tdsOut != null && tel.tdsOut > 50
                                ? 'bg-amber-100 text-amber-800 border-amber-300 font-bold'
                                : isRedCard
                                  ? 'bg-white/90 text-[#1B3A6B] border-rose-200'
                                  : 'bg-blue-50/80 text-[#1B3A6B] border-blue-100'
                          }`}
                        >
                          TDS {tel.tdsOut != null ? `${tel.tdsOut}` : '--'} ppm
                        </span>

                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded-md border whitespace-nowrap font-mono ${getMiniFilterPillClass(ppcState)}`}
                          title={`Lõi 1 (${isTwoFilter ? 'PCB' : 'PGP'})`}
                        >
                          L1 {filter1Val != null ? `${filter1Val}%` : '--'}
                        </span>

                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded-md border whitespace-nowrap font-mono ${getMiniFilterPillClass(roState)}`}
                          title="Lõi 2 (Màng RO)"
                        >
                          RO {tel.ro != null ? `${tel.ro}%` : '--'}
                        </span>

                        {!isTwoFilter && (
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded-md border whitespace-nowrap font-mono ${getMiniFilterPillClass(ctoState)}`}
                            title="Lõi 3 (CTO)"
                          >
                            L3 {tel.cto != null ? `${tel.cto}%` : '--'}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Row 4: Thanh nút thao tác gọn 1 hàng */}
                  <div
                    className={`pt-2 border-t flex items-center gap-1.5 ${
                      isRedCard ? 'border-rose-200/80' : 'border-gray-100'
                    }`}
                  >
                    {canControl && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleMute(device.serialNumber, !!device.isMuted);
                          }}
                          disabled={mutingSerial === device.serialNumber}
                          className={`w-9 h-9 rounded-xl transition-all flex items-center justify-center shrink-0 cursor-pointer active:scale-95 border ${
                            device.isMuted
                              ? 'bg-amber-100 hover:bg-amber-200 text-amber-800 border-amber-300'
                              : isRedCard
                                ? 'bg-white hover:bg-rose-100 text-gray-700 border-rose-200'
                                : 'bg-gray-50 hover:bg-gray-100 text-gray-600 border-gray-200'
                          }`}
                          title={device.isMuted ? 'Bật lại chuông thông báo' : 'Tắt chuông thông báo máy này'}
                        >
                          {mutingSerial === device.serialNumber ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : device.isMuted ? (
                            <Bell size={14} className="text-amber-700" />
                          ) : (
                            <BellOff size={14} />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCommandDevice(device);
                            setSelectedCommand('set_interval');
                            setCommandParam(String(tel?.interval || 3600));
                            setShowCommandModal(true);
                          }}
                          className={`w-9 h-9 rounded-xl transition-all flex items-center justify-center shrink-0 cursor-pointer active:scale-95 border ${
                            isRedCard
                              ? 'bg-white hover:bg-rose-100 text-[#1B3A6B] border-rose-200'
                              : 'bg-blue-50 hover:bg-blue-100 text-[#1B3A6B] border-blue-200'
                          }`}
                          title="Gửi lệnh điều khiển từ xa"
                        >
                          <Send size={14} />
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectDevice(device);
                      }}
                      className={`flex-1 h-9 px-3 rounded-xl font-semibold text-xs transition-all flex items-center justify-center gap-1 cursor-pointer shadow-2xs active:scale-[0.98] ${
                        isRedCard
                          ? 'bg-rose-600 hover:bg-rose-700 text-white'
                          : 'bg-[#1B3A6B] hover:bg-[#2A518E] text-white'
                      }`}
                    >
                      <span className="whitespace-nowrap">Xem chi tiết</span>
                      <ChevronRight size={14} className="shrink-0" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
        {pagination.totalPages > 1 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white px-4 py-3 rounded-2xl border border-gray-100 shadow-xs mt-4">
            <p className="text-xs sm:text-sm text-gray-600">
              Hiển thị{' '}
              <span className="font-bold text-gray-900">
                {((pagination.page - 1) * pagination.limit + 1).toLocaleString('vi-VN')}
              </span>
              {' – '}
              <span className="font-bold text-gray-900">
                {Math.min(pagination.page * pagination.limit, pagination.total).toLocaleString('vi-VN')}
              </span>{' '}
              trong tổng{' '}
              <span className="font-bold text-[#1B3A6B]">
                {pagination.total.toLocaleString('vi-VN')}
              </span>{' '}
              thiết bị
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 h-9 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-gray-700 flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft size={14} />
                Trước
              </button>
              <span className="px-3 py-1.5 rounded-xl bg-slate-100 text-xs font-bold text-[#1B3A6B]">
                Trang {pagination.page.toLocaleString('vi-VN')} / {pagination.totalPages.toLocaleString('vi-VN')}
              </span>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="px-3 h-9 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-gray-700 flex items-center gap-1 cursor-pointer"
              >
                Sau
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
        </>
      )}

      {/* ── MODAL 1: DEVICE TELEMETRY DETAIL & CHART ── */}
      {selectedDevice && (() => {
        const detailTel = selectedDevice.latestTelemetry;
        const detailModelKey = (selectedDevice.serialInfo?.model || selectedDevice.serialInfo?.productLine || selectedDevice.serialNumber || '').toUpperCase();
        const detailIsTwoFilter = selectedDevice.modelConfig
          ? selectedDevice.modelConfig.filterCount === 2
          : detailModelKey.includes('61096') || (detailTel?.cto == null && (detailTel?.ppc != null || (detailTel as any)?.pcb != null));
        const detailIndicatorType: 'BARS' | 'LIGHT' = detailIsTwoFilter ? 'LIGHT' : 'BARS';
        const detailF1Val = detailTel?.ppc ?? (detailTel as any)?.pcb;
        const detailF1Replace = detailTel?.ppcReplace || (detailTel as any)?.pcbReplace;
        const detailF1Bars = detailTel?.ppcBars ?? (detailTel as any)?.pcbBars;
        const detailPpc = getFilterState(detailF1Val, detailF1Replace, detailIndicatorType, detailF1Bars);
        const detailRo = getFilterState(detailTel?.ro, detailTel?.roReplace, detailIndicatorType, detailTel?.roBars);
        const detailCto = getFilterState(detailTel?.cto, detailTel?.ctoReplace, detailIndicatorType, detailTel?.ctoBars);
        const detailShortModel = formatShortModel(selectedDevice.serialInfo, selectedDevice.modelConfig);
        const detailViewers = deviceViewers?.serial === selectedDevice.serialNumber ? deviceViewers : null;
        const detailAlerts = alerts.filter((a) => a.device?.serialNumber === selectedDevice.serialNumber);
        const detailLocation = [selectedDevice.serialInfo?.address?.trim(), selectedDevice.serialInfo?.province?.trim()]
          .filter(Boolean)
          .join(', ');

        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl w-full max-w-4xl overflow-hidden shadow-2xl border-t-4 border-[#1B3A6B] flex flex-col max-h-[90vh]">
            {/* Header */}
            <div className="bg-gray-50/80 p-3.5 sm:p-5 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-[#1B3A6B] text-white flex items-center justify-center shrink-0">
                  <Activity size={18} className="sm:w-5 sm:h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="font-bold text-gray-900 text-sm sm:text-lg flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono truncate">{selectedDevice.serialNumber}</span>
                    {detailShortModel && (
                      <span className="text-xs px-2 py-0.5 rounded-md bg-blue-50 text-[#1B3A6B] border border-blue-100 font-semibold">
                        {detailShortModel}
                      </span>
                    )}
                    <span
                      className={`text-[10px] sm:text-xs px-2 py-0.5 rounded-full font-bold ${
                        selectedDevice.isOnline
                          ? 'bg-emerald-100 text-emerald-800'
                          : selectedDevice.lastSeenAt
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-gray-200 text-gray-700'
                      }`}
                    >
                      {selectedDevice.isOnline ? 'Online' : selectedDevice.lastSeenAt ? 'Mất kết nối' : 'Chưa gắn chip'}
                    </span>
                  </h2>
                  <p className="text-xs text-gray-500 truncate mt-0.5">
                    FW {detailTel?.fw || selectedDevice.firmwareVersion || '1.2.0'}
                    {selectedDevice.lastSeenAt
                      ? ` • Cập nhật: ${new Date(selectedDevice.lastSeenAt).toLocaleString('vi-VN')}`
                      : ' • Chưa nhận dữ liệu từ chip'}
                    {detailTel?.uptime != null ? ` • Uptime: ${formatUptime(detailTel.uptime)}` : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-2 w-full sm:w-auto flex-wrap">
                {canAddSerialMember && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = selectedDevice;
                      setSelectedDevice(null);
                      setMemberPrefill({
                        serial: target.serialNumber,
                        ownerPhone: target.serialInfo?.customerPhone || '',
                      });
                      setActiveSubTab('members');
                    }}
                    className="px-2.5 py-1.5 sm:px-3 rounded-xl text-xs font-bold bg-sky-50 hover:bg-sky-100 text-[#1B3A6B] border border-sky-200 transition-colors flex items-center gap-1.5 cursor-pointer flex-1 sm:flex-initial justify-center"
                    title="Mở tab Thêm người thân với Serial máy này"
                  >
                    <Users size={13} />
                    <span>Thêm người thân</span>
                  </button>
                )}
                {canControl && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setCommandDevice(selectedDevice);
                        setSelectedCommand('set_interval');
                        setCommandParam(String(detailTel?.interval || 3600));
                        setShowCommandModal(true);
                      }}
                      className="px-2.5 py-1.5 sm:px-3 rounded-xl text-xs font-bold bg-blue-50 hover:bg-blue-100 text-[#1B3A6B] border border-blue-200 transition-colors flex items-center gap-1.5 cursor-pointer flex-1 sm:flex-initial justify-center"
                    >
                      <Send size={13} />
                      <span>Gửi lệnh</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleMute(selectedDevice.serialNumber, !!selectedDevice.isMuted)}
                      disabled={mutingSerial === selectedDevice.serialNumber}
                      className={`px-2.5 py-1.5 sm:px-3 rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer flex-1 sm:flex-initial justify-center ${
                        selectedDevice.isMuted
                          ? 'bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300'
                          : 'bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-200'
                      }`}
                      title={selectedDevice.isMuted ? 'Bấm để bật lại nhận cảnh báo' : 'Bấm để tắt thông báo cảnh báo máy này'}
                    >
                      {mutingSerial === selectedDevice.serialNumber ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : selectedDevice.isMuted ? (
                        <>
                          <Bell size={13} className="text-amber-700" />
                          <span>Bật chuông</span>
                        </>
                      ) : (
                        <>
                          <BellOff size={13} className="text-gray-500" />
                          <span>Tắt chuông</span>
                        </>
                      )}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setSelectedDevice(null)}
                  className="w-8 h-8 rounded-full bg-gray-200 hover:bg-gray-300 flex items-center justify-center text-gray-600 transition-colors cursor-pointer shrink-0"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Content */}
            <div className="p-3.5 sm:p-6 overflow-y-auto space-y-4 sm:space-y-5">
              {/* Khối Thông Tin Khách Hàng & Cảnh Báo Mở */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200/80">
                  <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block mb-1">Khách Hàng</span>
                  <p className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                    <User size={14} className="text-[#1B3A6B] shrink-0" />
                    <span className="truncate">{selectedDevice.serialInfo?.customerName || 'Chưa cập nhật'}</span>
                  </p>
                </div>

                <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200/80">
                  <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block mb-1">Số Điện Thoại</span>
                  {selectedDevice.serialInfo?.customerPhone ? (
                    <div className="flex items-center justify-between gap-2">
                      <a
                        href={`tel:${selectedDevice.serialInfo.customerPhone}`}
                        className="text-sm font-mono font-bold text-[#1B3A6B] hover:underline flex items-center gap-1.5"
                      >
                        <Phone size={14} className="text-blue-600 shrink-0" />
                        {selectedDevice.serialInfo.customerPhone}
                      </a>
                      <button
                        type="button"
                        onClick={(e) => handleCopyPhone(e, `modal-${selectedDevice.id}`, selectedDevice.serialInfo!.customerPhone!)}
                        className="text-xs px-2 py-1 rounded-lg bg-white border border-gray-200 hover:bg-gray-100 text-gray-600 flex items-center gap-1 cursor-pointer"
                      >
                        {copiedPhoneKey === `modal-${selectedDevice.id}` ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                        Copy
                      </button>
                    </div>
                  ) : (
                    <p className="text-sm text-gray-400">Chưa có SĐT</p>
                  )}
                </div>

                <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200/80">
                  <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block mb-1">Địa Chỉ</span>
                  <p className="text-xs font-medium text-gray-700 flex items-start gap-1.5">
                    <MapPin size={14} className="text-gray-400 shrink-0 mt-0.5" />
                    <span className="line-clamp-2">{detailLocation || 'Chưa cập nhật địa chỉ'}</span>
                  </p>
                </div>
              </div>

              {/* Chủ máy và người thân xem được máy trên Mini App */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200/80">
                <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider flex items-center gap-1.5 mb-1">
                  <Users size={13} className="text-[#1B3A6B] shrink-0" />
                  Người Xem Được Máy{detailViewers?.list ? ` (${detailViewers.list.length})` : ''}
                </span>
                {!detailViewers ? (
                  <p className="text-sm text-gray-400">Đang tải...</p>
                ) : !detailViewers.list ? (
                  <p className="text-sm text-rose-600">Không tải được danh sách người xem được máy</p>
                ) : detailViewers.list.length === 0 ? (
                  <p className="text-sm text-gray-400">Chưa có ai xem được máy này</p>
                ) : (
                  <ul className="divide-y divide-slate-200/80">
                    {detailViewers.list.map((v) => (
                      <li key={v.phone} className="py-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                        <span className="flex flex-wrap items-center gap-x-3 min-w-0">
                          <a href={`tel:${v.phone}`} className="text-sm font-mono font-bold text-[#1B3A6B] hover:underline">
                            {v.phone}
                          </a>
                          <span className="text-sm text-gray-700 truncate">{v.name || 'Chưa có tên'}</span>
                        </span>
                        <span className="text-xs text-gray-500">
                          {v.source === 'MEMBER'
                            ? `Người thân • thêm ngày ${new Date(v.addedAt!).toLocaleDateString('vi-VN')}`
                            : v.source === 'ORDER' ? `Chủ máy • theo đơn ${v.orderCode}` : 'Chủ máy • theo serial'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {selectedDevice.unresolvedAlerts > 0 && (
                <div className="bg-rose-50 border border-rose-200 text-rose-900 text-xs p-3 rounded-xl flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle size={16} className="text-rose-600 shrink-0" />
                    <div className="min-w-0">
                      <p className="font-semibold">Thiết bị đang có <strong>{selectedDevice.unresolvedAlerts}</strong> cảnh báo chưa xử lý.</p>
                      <ul>
                        {detailAlerts.map((a) => (
                          <li key={a.id} className="mt-2">
                            <p className="text-sm font-bold">{alertLabel(a.alertType)}</p>
                            <p className="text-sm break-words">{a.message}</p>
                            <p className="text-gray-600 mt-0.5">Bắt đầu lúc {new Date(a.createdAt).toLocaleString('vi-VN')}</p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  {canControl && (
                    <button
                      type="button"
                      onClick={() => handleResolveAllAlerts(selectedDevice.serialNumber)}
                      disabled={resolvingAll}
                      className="text-xs font-bold text-rose-700 bg-white hover:bg-rose-100 border border-rose-200 px-3 py-1.5 rounded-lg shrink-0 cursor-pointer"
                    >
                      Đã xử lý xong
                    </button>
                  )}
                </div>
              )}

              {/* Chỉ số trực tiếp hiện tại (TDS & Chi tiết từng lõi lọc) */}
              {detailTel && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-blue-50/70 border border-blue-100 rounded-xl p-3">
                    <span className="text-[11px] font-bold text-gray-600 flex items-center gap-1">
                      <Droplets size={13} className="text-[#00A3FF]" />
                      TDS Sau RO
                    </span>
                    <div className="mt-1 flex items-baseline gap-1">
                      <span className="text-2xl font-black font-mono text-[#1B3A6B]">
                        {detailTel.tdsOut != null ? detailTel.tdsOut : '--'}
                      </span>
                      <span className="text-xs font-bold text-gray-500">ppm</span>
                    </div>
                  </div>

                  <div className={`rounded-xl p-3 border ${detailPpc.isCritical ? 'bg-rose-50 border-rose-300' : 'bg-white border-gray-200'}`}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-gray-700">Lõi 1 ({detailIsTwoFilter ? 'PCB' : 'PGP'})</span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${detailPpc.bg} ${detailPpc.color}`}>{detailPpc.text}</span>
                    </div>
                    <div className="mt-1 flex items-baseline justify-between">
                      <span className="text-lg font-extrabold font-mono text-gray-900">{detailF1Val != null ? `${detailF1Val}%` : '--'}</span>
                      <span className="text-[11px] text-gray-500">{detailPpc.indicator}</span>
                    </div>
                    <div className="w-full bg-gray-100 h-1.5 rounded-full overflow-hidden mt-1.5">
                      <div className={`h-full rounded-full ${detailPpc.bar}`} style={{ width: `${Math.min(100, Math.max(0, detailF1Val ?? 0))}%` }} />
                    </div>
                  </div>

                  <div className={`rounded-xl p-3 border ${detailRo.isCritical ? 'bg-rose-50 border-rose-300' : 'bg-white border-gray-200'}`}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-gray-700">Lõi 2 (RO)</span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${detailRo.bg} ${detailRo.color}`}>{detailRo.text}</span>
                    </div>
                    <div className="mt-1 flex items-baseline justify-between">
                      <span className="text-lg font-extrabold font-mono text-gray-900">{detailTel.ro != null ? `${detailTel.ro}%` : '--'}</span>
                      <span className="text-[11px] text-gray-500">{detailRo.indicator}</span>
                    </div>
                    <div className="w-full bg-gray-100 h-1.5 rounded-full overflow-hidden mt-1.5">
                      <div className={`h-full rounded-full ${detailRo.bar}`} style={{ width: `${Math.min(100, Math.max(0, detailTel.ro ?? 0))}%` }} />
                    </div>
                  </div>

                  {!detailIsTwoFilter && (
                    <div className={`rounded-xl p-3 border ${detailCto.isCritical ? 'bg-rose-50 border-rose-300' : 'bg-white border-gray-200'}`}>
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-gray-700">Lõi 3 (CTO)</span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${detailCto.bg} ${detailCto.color}`}>{detailCto.text}</span>
                      </div>
                      <div className="mt-1 flex items-baseline justify-between">
                        <span className="text-lg font-extrabold font-mono text-gray-900">{detailTel.cto != null ? `${detailTel.cto}%` : '--'}</span>
                        <span className="text-[11px] text-gray-500">{detailCto.indicator}</span>
                      </div>
                      <div className="w-full bg-gray-100 h-1.5 rounded-full overflow-hidden mt-1.5">
                        <div className={`h-full rounded-full ${detailCto.bar}`} style={{ width: `${Math.min(100, Math.max(0, detailTel.cto ?? 0))}%` }} />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {loadingTelemetry ? (
                <div className="py-12 text-center text-gray-400">
                  <Loader2 className="animate-spin mx-auto text-[#1B3A6B] mb-2" size={32} />
                  <p className="text-xs font-semibold">Đang tải lịch sử telemetry...</p>
                </div>
              ) : deviceTelemetry.length === 0 ? (
                <div className="py-10 text-center text-gray-400 bg-gray-50 rounded-xl border border-gray-100 text-sm">
                  Chưa có lịch sử bản ghi telemetry nào cho thiết bị này.
                </div>
              ) : (
                <>
                  {/* Chart Selection Tabs */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 border-b border-gray-200 pb-2">
                    <div className="grid grid-cols-2 gap-1.5 sm:flex sm:items-center sm:gap-2">
                      <button
                        onClick={() => setModalChartTab('tds')}
                        className={`px-2.5 py-1.5 sm:px-3 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                          modalChartTab === 'tds'
                            ? 'bg-[#1B3A6B] text-white'
                            : 'text-gray-600 hover:bg-gray-100'
                        }`}
                      >
                        <Droplets size={13} />
                        Biểu Đồ TDS
                      </button>
                      <button
                        onClick={() => setModalChartTab('filters')}
                        className={`px-2.5 py-1.5 sm:px-3 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                          modalChartTab === 'filters'
                            ? 'bg-[#1B3A6B] text-white'
                            : 'text-gray-600 hover:bg-gray-100'
                        }`}
                      >
                        <Layers size={13} />
                        Lịch Sử Lõi Lọc (%)
                      </button>
                    </div>
                    <span className="text-[11px] sm:text-xs text-gray-400 text-right">
                      {deviceTelemetry.length} bản ghi gần nhất
                    </span>
                  </div>

                  {/* Chart Rendering */}
                  {modalChartTab === 'tds' ? (
                    <div className="bg-slate-50 p-4 rounded-2xl border border-gray-100">
                      <h3 className="font-bold text-gray-800 text-sm mb-4 flex items-center gap-2">
                        <Droplets size={16} className="text-[#00A3FF]" />
                        Biểu Đồ Chỉ Số TDS Nước Ra (ppm)
                      </h3>
                      <div className="h-64 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart data={deviceTelemetry}>
                            <defs>
                              <linearGradient id="tdsOutGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#2563EB" stopOpacity={0.4} />
                                <stop offset="95%" stopColor="#2563EB" stopOpacity={0.0} />
                              </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                            <XAxis
                              dataKey="recordedAt"
                              tickFormatter={(str) =>
                                new Date(str).toLocaleTimeString('vi-VN', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              }
                              tick={{ fontSize: 11, fill: '#64748B' }}
                            />
                            <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                            <Tooltip
                              labelFormatter={(str) => new Date(str).toLocaleString('vi-VN')}
                              contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }}
                            />
                            <Area
                              type="monotone"
                              dataKey="tdsOut"
                              name="TDS Nước Ra (ppm)"
                              stroke="#2563EB"
                              strokeWidth={3}
                              fillOpacity={1}
                              fill="url(#tdsOutGrad)"
                            />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-slate-50 p-4 rounded-2xl border border-gray-100">
                      <h3 className="font-bold text-gray-800 text-sm mb-4 flex items-center gap-2">
                        <Layers size={16} className="text-[#1B3A6B]" />
                        Biểu Đồ Tuổi Thọ Lõi Lọc PPC, RO, CTO (%)
                      </h3>
                      <div className="h-64 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={deviceTelemetry}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                            <XAxis
                              dataKey="recordedAt"
                              tickFormatter={(str) =>
                                new Date(str).toLocaleTimeString('vi-VN', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              }
                              tick={{ fontSize: 11, fill: '#64748B' }}
                            />
                            <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748B' }} />
                            <Tooltip
                              labelFormatter={(str) => new Date(str).toLocaleString('vi-VN')}
                              contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }}
                            />
                            <Legend />
                            <Line
                              type="monotone"
                              dataKey="ppc"
                              name="Lõi 1 (PPC %)"
                              stroke="#00A3FF"
                              strokeWidth={2.5}
                              dot={false}
                            />
                            <Line
                              type="monotone"
                              dataKey="ro"
                              name="Lõi 2 (RO %)"
                              stroke="#2563EB"
                              strokeWidth={2.5}
                              dot={false}
                            />
                            <Line
                              type="monotone"
                              dataKey="cto"
                              name="Lõi 3 (CTO %)"
                              stroke="#F59E0B"
                              strokeWidth={2.5}
                              dot={false}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {/* Hardware & Network Details */}
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100 space-y-3">
                    <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider flex items-center gap-1.5">
                      <Info size={14} className="text-blue-600" />
                      Thông Số Phần Cứng & Kết Nối Máy
                    </h4>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                      <div className="bg-white p-3 rounded-lg border border-gray-100">
                        <span className="text-gray-400 block text-[11px]">IP Nội Bộ</span>
                        <span className="font-mono font-bold text-gray-800">{selectedDevice.latestTelemetry?.ip || '--'}</span>
                      </div>
                      <div className="bg-white p-3 rounded-lg border border-gray-100">
                        <span className="text-gray-400 block text-[11px]">Sóng Wi-Fi</span>
                        <span className="font-bold text-gray-800">{selectedDevice.latestTelemetry?.rssi ? `${selectedDevice.latestTelemetry.rssi} dBm` : '--'}</span>
                      </div>
                      <div className="bg-white p-3 rounded-lg border border-gray-100">
                        <span className="text-gray-400 block text-[11px]">Kết Nối Bo Mạch</span>
                        <span className={`font-bold ${selectedDevice.latestTelemetry?.uartOk ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {selectedDevice.latestTelemetry?.uartOk ? 'UART Ổn định' : 'Mất kết nối UART'}
                        </span>
                      </div>
                      <div className="bg-white p-3 rounded-lg border border-gray-100">
                        <span className="text-gray-400 block text-[11px]">Chu Kỳ Truyền</span>
                        <span className="font-bold text-gray-800">{selectedDevice.latestTelemetry?.interval ? `${selectedDevice.latestTelemetry.interval} giây` : '5 giây'}</span>
                      </div>
                    </div>

                    {selectedDevice.configJson?.lastCommand && (() => {
                      const lc = selectedDevice.configJson!.lastCommand!;
                      const st = describeLastCommand(lc);
                      return (
                        <div className="bg-white p-3 rounded-lg border border-gray-100 text-xs flex flex-wrap items-center justify-between gap-2">
                          <span className="text-gray-500">
                            Lệnh gần nhất: <strong className="text-gray-800">{COMMAND_LABELS[lc.cmd] || lc.cmd}</strong>
                            {lc.cmd === 'set_interval' && lc.params?.interval ? ` (${lc.params.interval}s)` : ''}
                            {' • '}
                            {new Date(lc.sentAt).toLocaleString('vi-VN')}
                            {lc.sentBy ? ` • ${lc.sentBy}` : ''}
                          </span>
                          <span className={`font-bold ${st.className}`}>{st.text}</span>
                        </div>
                      );
                    })()}

                    <div className="text-[11px] text-gray-400 bg-white p-2.5 rounded-lg border border-gray-100 space-y-0.5">
                      <p>• <strong>Cảm biến TDS nước thô đầu vào:</strong> Không trang bị trên phần cứng dòng máy này.</p>
                      <p>• <strong>Đồng hồ lưu lượng & cảm biến áp suất:</strong> Không trang bị trên phần cứng dòng máy này.</p>
                    </div>
                  </div>

                  {/* Telemetry Table */}
                  <div>
                    <h3 className="font-bold text-gray-800 text-sm mb-3">Lịch Sử Chi Tiết (60 bản ghi gần nhất)</h3>
                    <div className="overflow-x-auto border border-gray-100 rounded-xl">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-gray-100 text-gray-600 font-bold uppercase tracking-wider">
                          <tr>
                            <th className="p-3">Thời gian</th>
                            <th className="p-3">TDS Ra</th>
                            <th className="p-3">Lõi PPC</th>
                            <th className="p-3">Màng RO</th>
                            <th className="p-3">Lõi CTO</th>
                            <th className="p-3">Bo Mạch</th>
                            <th className="p-3">Sóng Wi-Fi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {deviceTelemetry.slice(-30).reverse().map((t) => (
                            <tr key={t.id} className="hover:bg-gray-50">
                              <td className="p-3 font-mono">
                                {new Date(t.recordedAt).toLocaleString('vi-VN')}
                              </td>
                              <td className={`p-3 font-bold ${t.tdsOut && t.tdsOut > 50 ? 'text-rose-600' : 'text-blue-700'}`}>
                                {t.tdsOut ?? '--'} ppm
                              </td>
                              <td className="p-3 font-semibold text-gray-700">
                                {t.ppc != null ? `${t.ppc}%` : '--'}
                              </td>
                              <td className="p-3 font-semibold text-gray-700">
                                {t.ro != null ? `${t.ro}%` : '--'}
                              </td>
                              <td className={`p-3 font-semibold ${t.cto && t.cto <= 24 ? 'text-amber-700 font-bold' : 'text-gray-700'}`}>
                                {t.cto != null ? `${t.cto}%` : '--'}
                              </td>
                              <td className="p-3">
                                {t.uartOk === false ? (
                                  <span className="text-[10px] font-bold text-rose-600">Lỗi UART</span>
                                ) : (
                                  <span className="text-[10px] font-semibold text-emerald-600">OK</span>
                                )}
                              </td>
                              <td className="p-3 font-mono text-gray-500">
                                {t.rssi ? `${t.rssi} dBm` : '--'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {/* ── MODAL 2: REGISTER NEW IOT DEVICE ── */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl border-t-4 border-[#1B3A6B]">
            <div className="bg-gray-50/80 p-5 border-b border-gray-100 flex justify-between items-center">
              <h2 className="font-bold text-gray-900 text-lg flex items-center gap-2">
                <Plus className="text-blue-600" size={20} />
                Đăng Ký Máy IoT Mới
              </h2>
              <button
                onClick={() => setShowAddModal(false)}
                className="w-8 h-8 rounded-full bg-gray-200 hover:bg-gray-300 flex items-center justify-center text-gray-600"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddDevice} className="p-6 space-y-4">
              {addResult ? (
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-3">
                  <div className="flex items-center gap-2 text-emerald-800 font-bold text-sm">
                    <CheckCircle2 size={18} />
                    {addResult.message}
                  </div>

                  <div className="bg-white p-3 rounded-lg border border-emerald-100 text-xs space-y-1 font-mono text-gray-800">
                    <p><strong>MQTT Broker:</strong> {addResult.mqttConfig.broker}:1883</p>
                    <p><strong>Username:</strong> {addResult.mqttConfig.username}</p>
                    <p><strong>Topic:</strong> {addResult.mqttConfig.topic}</p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setShowAddModal(false);
                      setAddResult(null);
                    }}
                    className="w-full bg-[#1B3A6B] text-white font-bold py-2.5 rounded-xl text-sm"
                  >
                    Hoàn thành
                  </button>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5">
                      Số Serial Thiết Bị (Bắt buộc)
                    </label>
                    <input
                      type="text"
                      placeholder="VD: TRU-MLN-2026070001"
                      value={newSerial}
                      onChange={(e) => setNewSerial(e.target.value)}
                      required
                      className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 bg-white text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 uppercase font-mono"
                    />
                    <p className="text-xs text-gray-400 mt-1">
                      Mỗi thiết bị IoT phải có 1 số Serial duy nhất đã đăng ký trong bảng Serial.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5">
                      Mật Khẩu MQTT Kết Nối (Tùy chọn)
                    </label>
                    <input
                      type="text"
                      placeholder="Nhập mật khẩu cho ESP32..."
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 bg-white text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                    />
                  </div>

                  <div className="pt-2 flex flex-col-reverse sm:flex-row justify-end gap-2 sm:gap-3">
                    <button
                      type="button"
                      onClick={() => setShowAddModal(false)}
                      className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-200 text-gray-700 font-semibold text-sm hover:bg-gray-50 text-center justify-center cursor-pointer"
                    >
                      Hủy
                    </button>
                    <button
                      type="submit"
                      disabled={submittingAdd}
                      className="w-full sm:w-auto bg-[#1B3A6B] hover:bg-[#2A518E] text-white font-semibold rounded-xl px-5 py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer shadow-xs active:scale-95"
                    >
                      {submittingAdd && <Loader2 className="animate-spin" size={16} />}
                      Tạo Thiết Bị
                    </button>
                  </div>
                </>
              )}
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 3: SEND COMMAND TO ESP32 ── */}
      {showCommandModal && commandDevice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border-t-4 border-[#1B3A6B]">
            <div className="bg-gray-50/80 p-5 border-b border-gray-100 flex justify-between items-center">
              <h2 className="font-bold text-gray-900 text-lg flex items-center gap-2">
                <Send className="text-blue-600" size={18} />
                Gửi Lệnh — {commandDevice.serialNumber}
              </h2>
              <button
                onClick={() => setShowCommandModal(false)}
                className="w-8 h-8 rounded-full bg-gray-200 hover:bg-gray-300 flex items-center justify-center text-gray-600"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5">
                  Chọn Lệnh Điều Khiển
                </label>
                <select
                  value={selectedCommand}
                  onChange={(e) => setSelectedCommand(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 bg-white text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 font-semibold"
                >
                  <option value="set_interval">⏱️ Đổi Tần Suất Gửi Data (Seconds)</option>
                  <option value="ping">📡 Ping (Yêu cầu gửi dữ liệu ngay)</option>
                  <option value="reboot">🔄 Reboot (Khởi động lại ESP32)</option>
                </select>
              </div>

              {selectedCommand === 'set_interval' && (
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-gray-600 uppercase tracking-wider">
                    Tần Suất Gửi Telemetry (Giây)
                  </label>
                  <input
                    type="number"
                    placeholder="VD: 60"
                    value={commandParam}
                    onChange={(e) => setCommandParam(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 bg-white text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                  />
                  <div className="flex flex-wrap gap-2">
                    {[
                      { label: '1 phút (60s)', val: '60' },
                      { label: '2 phút (120s)', val: '120' },
                      { label: '5 phút (300s)', val: '300' },
                      { label: '10 phút (600s)', val: '600' },
                      { label: '1 giờ (3600s, mặc định)', val: '3600' },
                    ].map((btn) => (
                      <button
                        key={btn.val}
                        type="button"
                        onClick={() => setCommandParam(btn.val)}
                        className={`text-xs px-2.5 py-1 rounded-lg border transition-all ${
                          commandParam === btn.val
                            ? 'bg-[#1B3A6B] text-white border-[#1B3A6B]'
                            : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-gray-400">
                    Khuyến nghị: 2 phút (120s) để tối ưu hiệu năng và tránh phình dung lượng cơ sở dữ liệu.
                  </p>
                </div>
              )}

              {selectedCommand === 'ping' && (
                <div className="bg-blue-50 p-3 rounded-xl border border-blue-100 text-xs text-blue-800">
                  Thiết bị ESP32 sẽ phản hồi ngay lập tức và gửi về 1 gói tin telemetry mới nhất.
                </div>
              )}

              {selectedCommand === 'reboot' && (
                <div className="bg-amber-50 p-3 rounded-xl border border-amber-100 text-xs text-amber-800">
                  Khởi động lại chip ESP32 từ xa. Thiết bị sẽ tạm thời offline khoảng 3–5 giây trước khi kết nối lại.
                </div>
              )}

              <div className="pt-2 flex flex-col-reverse sm:flex-row justify-end gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={() => setShowCommandModal(false)}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-200 text-gray-700 font-semibold text-sm hover:bg-gray-50 text-center justify-center cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={handleSendCommand}
                  disabled={sendingCommand}
                  className="w-full sm:w-auto bg-[#1B3A6B] hover:bg-[#2A518E] text-white font-semibold rounded-xl px-5 py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer shadow-xs active:scale-95"
                >
                  {sendingCommand && <Loader2 className="animate-spin" size={16} />}
                  Gửi Lệnh MQTT
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
