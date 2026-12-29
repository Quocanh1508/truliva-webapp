import prisma from '../config/database';

/**
 * Cấu hình tính lương KTV (lưu theo phiên bản trong bảng salary_config_versions).
 * Tháng M dùng phiên bản có effectiveMonth lớn nhất ≤ M; cùng tháng thì bản lưu sau cùng.
 */

export const RATE_TYPES = ['giaoHang', 'baoHanh', 'suaChua', 'thayLoc', 'lapDat', 'giaoHangLapDat', 'thaoLapLai'] as const;
export type RateType = typeof RATE_TYPES[number];
export type RateTable = Partial<Record<RateType, number>>;

export interface StationGroup {
  id: string;
  name: string;             // Tỉnh / tên trạm
  contactName?: string;
  phones?: string[];
  rates: RateTable;         // Giá ca của trạm (dùng khi KTV không có giá riêng)
  kmRate?: number | null;
  freeKm?: number | null;
  noDistanceFee?: boolean;  // Trạm không tính phí khoảng cách
  note?: string;
}

export interface KtvProfile {
  isOfficial: boolean;          // KTV chính thức Truliva: bảng giá chuẩn chính thức, ngưỡng km chung cho mọi loại ca
  stationId?: string | null;    // Thuộc biểu phí trạm nào
  rates: RateTable;             // Giá riêng (ghi đè trạm / mặc định)
  kmRate?: number | null;
  freeKm?: number | null;
  freeKmTLSC?: number | null;   // Ngưỡng km cho ca Thay lọc / Sửa chữa
  noDistanceFee: boolean;       // Không nhận phí khoảng cách
  overtime: boolean;            // Được cộng tiền tăng ca theo từ khoá ghi chú
}

export interface SalaryConfig {
  defaults: {
    officialRates: Record<RateType, number>;
    partnerRates: Record<RateType, number>;
    kmRate: number;
    freeKm: number;
    freeKmTLSC: number;
  };
  distance: { oncePerDay: boolean };              // Mỗi ngày chỉ 1 ca được tính phí km (từ 12/2026: ca có phí cao nhất)
  overtime: { amount: number; keywords: string[] };
  commission: { deviceRate: number; filterRate: number; vatDivisor: number; installDeduction: number };
  stations: StationGroup[];
  ktvs: Record<string, KtvProfile>;
}

export const DEFAULT_SALARY_CONFIG: SalaryConfig = {
  defaults: {
    officialRates: { giaoHang: 20000, baoHanh: 60000, suaChua: 60000, thayLoc: 40000, lapDat: 100000, giaoHangLapDat: 120000, thaoLapLai: 160000 },
    partnerRates: { giaoHang: 20000, baoHanh: 60000, suaChua: 60000, thayLoc: 40000, lapDat: 100000, giaoHangLapDat: 120000, thaoLapLai: 100000 },
    kmRate: 3000,
    freeKm: 20,
    freeKmTLSC: 50,
  },
  distance: { oncePerDay: true },
  overtime: { amount: 100000, keywords: ['hoàn thành', 'tăng ca'] },
  commission: { deviceRate: 0.15, filterRate: 0.10, vatDivisor: 1.08, installDeduction: 120000 },
  stations: [],
  ktvs: {},
};

export const DEFAULT_KTV_PROFILE: KtvProfile = { isOfficial: false, stationId: null, rates: {}, noDistanceFee: false, overtime: false };

/** "11/2026" ↔ 24323 */
export const monthKeyToLabel = (key: number): string => `${String(((key - 1) % 12) + 1).padStart(2, '0')}/${Math.floor((key - 1) / 12)}`;

// ── Kiểm tra dữ liệu Admin gửi lên (trust boundary): chỉ giữ field biết, số phải ≥ 0 ──
const num = (v: any, path: string, max = 1e9): number => {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < 0 || n > max) throw new Error(`Giá trị không hợp lệ: ${path}`);
  return n;
};
const optNum = (v: any, path: string): number | null => (v === '' || v === null || v === undefined ? null : num(v, path));
const rateTable = (v: any, path: string, full: boolean): any => {
  const out: any = {};
  for (const t of RATE_TYPES) {
    if (v?.[t] === '' || v?.[t] === null || v?.[t] === undefined) {
      if (full) throw new Error(`Thiếu giá: ${path}.${t}`);
      continue;
    }
    out[t] = num(v[t], `${path}.${t}`);
  }
  return out;
};
const str = (v: any, max = 200): string => String(v ?? '').trim().slice(0, max);

export function sanitizeSalaryConfig(input: any): SalaryConfig {
  if (!input || typeof input !== 'object') throw new Error('Thiếu cấu hình');
  const d = input.defaults || {};
  const stations: StationGroup[] = (Array.isArray(input.stations) ? input.stations : []).map((s: any, i: number) => {
    const id = str(s?.id, 64);
    if (!id || !str(s?.name)) throw new Error(`Biểu phí trạm #${i + 1} thiếu mã hoặc tên`);
    return {
      id,
      name: str(s.name),
      contactName: str(s.contactName),
      phones: (Array.isArray(s.phones) ? s.phones : []).map((p: any) => str(p, 20)).filter(Boolean),
      rates: rateTable(s.rates, `stations.${id}`, false),
      kmRate: optNum(s.kmRate, `stations.${id}.kmRate`),
      freeKm: optNum(s.freeKm, `stations.${id}.freeKm`),
      noDistanceFee: Boolean(s.noDistanceFee),
      note: str(s.note, 500),
    };
  });
  if (new Set(stations.map(s => s.id)).size !== stations.length) throw new Error('Trùng mã biểu phí trạm');
  const stationIds = new Set(stations.map(s => s.id));

  const ktvs: Record<string, KtvProfile> = {};
  for (const [userId, p] of Object.entries<any>(input.ktvs || {})) {
    const stationId = p?.stationId ? str(p.stationId, 64) : null;
    if (stationId && !stationIds.has(stationId)) throw new Error(`KTV ${userId} gán vào biểu phí trạm không tồn tại`);
    ktvs[str(userId, 64)] = {
      isOfficial: Boolean(p?.isOfficial),
      stationId,
      rates: rateTable(p?.rates, `ktvs.${userId}`, false),
      kmRate: optNum(p?.kmRate, `ktvs.${userId}.kmRate`),
      freeKm: optNum(p?.freeKm, `ktvs.${userId}.freeKm`),
      freeKmTLSC: optNum(p?.freeKmTLSC, `ktvs.${userId}.freeKmTLSC`),
      noDistanceFee: Boolean(p?.noDistanceFee),
      overtime: Boolean(p?.overtime),
    };
  }

  const keywords = (Array.isArray(input.overtime?.keywords) ? input.overtime.keywords : [])
    .map((k: any) => str(k, 50).toLowerCase()).filter(Boolean);
  const vatDivisor = num(input.commission?.vatDivisor, 'commission.vatDivisor', 10);
  if (vatDivisor < 1) throw new Error('Hệ số VAT phải ≥ 1');

  return {
    defaults: {
      officialRates: rateTable(d.officialRates, 'defaults.officialRates', true),
      partnerRates: rateTable(d.partnerRates, 'defaults.partnerRates', true),
      kmRate: num(d.kmRate, 'defaults.kmRate'),
      freeKm: num(d.freeKm, 'defaults.freeKm'),
      freeKmTLSC: num(d.freeKmTLSC, 'defaults.freeKmTLSC'),
    },
    distance: { oncePerDay: input.distance?.oncePerDay !== false },
    overtime: { amount: num(input.overtime?.amount, 'overtime.amount'), keywords },
    commission: {
      deviceRate: num(input.commission?.deviceRate, 'commission.deviceRate', 1),
      filterRate: num(input.commission?.filterRate, 'commission.filterRate', 1),
      vatDivisor,
      installDeduction: num(input.commission?.installDeduction, 'commission.installDeduction'),
    },
    stations,
    ktvs,
  };
}

/** Phiên bản cấu hình đang hiệu lực cho tháng (monthKey). Chưa có phiên bản nào → mặc định. */
export async function getSalaryConfigVersion(monthKey: number | null) {
  if (monthKey === null) return null;
  return prisma.salaryConfigVersion.findFirst({
    where: { effectiveMonth: { lte: monthKey } },
    orderBy: [{ effectiveMonth: 'desc' }, { createdAt: 'desc' }],
  });
}

export async function getSalaryConfigForMonth(monthKey: number | null): Promise<SalaryConfig> {
  const v = await getSalaryConfigVersion(monthKey);
  return (v?.config as unknown as SalaryConfig) || DEFAULT_SALARY_CONFIG;
}

export interface ResolvedKtv {
  isOfficial: boolean;
  station: StationGroup | null;
  rates: Record<RateType, number>;
  kmRate: number;
  freeKm: number;
  freeKmTLSC: number;
  noDistanceFee: boolean;
  overtime: boolean;
  hasProfile: boolean;
}

/** Thông số tính lương của 1 KTV: giá riêng → biểu phí trạm (trừ KTV chính thức) → bảng giá mặc định. */
export function resolveKtv(config: SalaryConfig, userId: string | null | undefined): ResolvedKtv {
  const p = (userId && config.ktvs[userId]) || DEFAULT_KTV_PROFILE;
  const station = (p.stationId && config.stations.find(s => s.id === p.stationId)) || null;
  const defaults = p.isOfficial ? config.defaults.officialRates : config.defaults.partnerRates;
  const rates = {} as Record<RateType, number>;
  for (const t of RATE_TYPES) rates[t] = p.rates[t] ?? (p.isOfficial ? undefined : station?.rates[t]) ?? defaults[t];
  const freeKm = p.freeKm ?? station?.freeKm ?? config.defaults.freeKm;
  return {
    isOfficial: p.isOfficial,
    station,
    rates,
    kmRate: p.kmRate ?? station?.kmRate ?? config.defaults.kmRate,
    freeKm,
    freeKmTLSC: p.freeKmTLSC ?? (p.isOfficial ? freeKm : config.defaults.freeKmTLSC),
    noDistanceFee: p.noDistanceFee || Boolean(station?.noDistanceFee),
    overtime: p.overtime,
    hasProfile: Boolean(userId && config.ktvs[userId]),
  };
}

/** Tiền trừ giao lắp trong hoa hồng của KTV bán hàng: giá riêng > 0 → giá trạm > 0 → mức chung. */
export function installDeductionOf(config: SalaryConfig, userId: string | null | undefined): { rate: number; source: string } {
  const p = (userId && config.ktvs[userId]) || DEFAULT_KTV_PROFILE;
  const own = p.rates.giaoHangLapDat;
  if (own !== undefined && own > 0) return { rate: own, source: 'Đơn giá KTV tùy chỉnh (GH & Lắp đặt)' };
  const station = p.stationId ? config.stations.find(s => s.id === p.stationId) : null;
  const st = station?.rates.giaoHangLapDat;
  if (st !== undefined && st > 0) return { rate: st, source: `Đơn giá Trạm ${station!.name}` };
  const d = config.commission.installDeduction;
  return { rate: d, source: `Chuẩn Truliva (${Math.round(d / 1000)}k)` };
}

/** Chép hồ sơ lương của KTV cũ sang KTV mới thành một phiên bản áp dụng từ tháng hiện tại (luồng thay người kế nhiệm). */
export async function copyKtvSalaryProfile(fromUserId: string, toUserId: string, by: { id?: string; name?: string }) {
  const vn = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }); // YYYY-MM-DD
  const key = Number(vn.slice(0, 4)) * 12 + Number(vn.slice(5, 7));
  const config = await getSalaryConfigForMonth(key);
  if (!config.ktvs[fromUserId]) return;
  const next: SalaryConfig = { ...config, ktvs: { ...config.ktvs, [toUserId]: { ...config.ktvs[fromUserId] } } };
  await prisma.salaryConfigVersion.create({
    data: {
      effectiveMonth: key,
      config: next as any,
      note: `Chép cấu hình lương từ KTV cũ sang KTV kế nhiệm`,
      createdById: by.id || null,
      createdByName: by.name || null,
    },
  });
}
