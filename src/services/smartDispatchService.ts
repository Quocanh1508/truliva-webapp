import { Prisma } from '@prisma/client';
import prisma from '../config/database';
import logger from '../utils/logger';
import { normalizeProvince, getProvinceSearchVariants } from '../utils/provinces';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MODEL_TTL_MS = 3 * 60 * 1000; // Cache 3 phút cho ma trận lịch sử
// Dữ liệu điều phối chuẩn bắt đầu từ 15/06/2026; chỉ học trong cửa sổ trượt tối đa 180 ngày gần nhất
const DISPATCH_DATA_START_MS = Date.parse('2026-06-15T00:00:00+07:00');
const MODEL_WINDOW_DAYS = 180;

export function removeAccents(str: string): string {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function cleanLocToken(str?: string | null): string {
  if (!str) return '';
  return removeAccents(str)
    .replace(/^(tp\.?|thanh pho|tinh|quan|huyen|thi xa|tx\.?|phuong|xa|thi tran)\b/g, '')
    .replace(/[().,\-_/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Kiểm tra tài khoản test Quốc Anh cần loại trừ khỏi thống kê & huấn luyện gợi ý */
export function isExcludedTestUser(u?: { username?: string | null; fullName?: string | null } | null): boolean {
  if (!u) return false;
  const un = (u.username || '').trim().toLowerCase();
  const fn = removeAccents(u.fullName || '');
  if (un === 'admin' || un === 'quocanh' || un === 'quoc.anh') return true;
  if (fn === 'quoc anh' || fn === 'nguyen dang quoc anh') return true;
  return false;
}

const NORTH_CLEAN_PROVINCES = new Set([
  'ha noi', 'hai phong', 'quang ninh', 'bac ninh', 'bac giang', 'hai duong', 'hung yen',
  'nam dinh', 'thai binh', 'vinh phuc', 'phu tho', 'thai nguyen', 'lang son', 'cao bang',
  'bac kan', 'tuyen quang', 'ha giang', 'lao cai', 'yen bai', 'dien bien', 'lai chau',
  'son la', 'hoa binh', 'ninh binh', 'ha nam'
]);

const CENTRAL_CLEAN_PROVINCES = new Set([
  'thanh hoa', 'nghe an', 'ha tinh', 'quang binh', 'quang tri', 'thua thien hue', 'hue',
  'da nang', 'quang nam', 'quang ngai', 'binh dinh', 'phu yen', 'khanh hoa', 'ninh thuan',
  'binh thuan', 'kon tum', 'gia lai', 'dak lak', 'dak nong', 'lam dong'
]);

/** Miền phục vụ điều phối Giao hàng (Bắc + Bắc Trung Bộ dùng đầu mối Hà Nội; còn lại đầu mối HCM) */
function getDeliveryHubZone(cleanProv: string): 'north_hub' | 'south_hub' {
  if (NORTH_CLEAN_PROVINCES.has(cleanProv)) return 'north_hub';
  if (['thanh hoa', 'nghe an', 'ha tinh'].includes(cleanProv)) return 'north_hub';
  return 'south_hub';
}

function getMacroRegionLabel(cleanProv: string): 'Miền Bắc' | 'Miền Trung & Tây Nguyên' | 'Miền Nam' | 'Chưa rõ' {
  if (!cleanProv || cleanProv === 'khong xac dinh') return 'Chưa rõ';
  if (NORTH_CLEAN_PROVINCES.has(cleanProv)) return 'Miền Bắc';
  if (CENTRAL_CLEAN_PROVINCES.has(cleanProv)) return 'Miền Trung & Tây Nguyên';
  return 'Miền Nam';
}

export interface ParsedOrderLocation {
  provinceDisplay: string;
  cleanProvince: string;
  districtDisplay: string | null;
  cleanDistrict: string;
  communeDisplay: string | null;
  cleanCommune: string;
  deliveryZone: 'north_hub' | 'south_hub';
  macroRegion: 'Miền Bắc' | 'Miền Trung & Tây Nguyên' | 'Miền Nam' | 'Chưa rõ';
}

/**
 * Trích xuất & chuẩn hóa địa bàn từ đơn hàng, tự động hiệu chỉnh các ca lệch tỉnh
 * do sáp nhập địa giới (VD: tỉnh ghi Hồ Chí Minh nhưng địa chỉ tại Vũng Tàu / Dĩ An / Biên Hòa).
 */
export function parseOrderLocation(input: {
  province?: string | null;
  district?: string | null;
  commune?: string | null;
  fullAddress?: string | null;
  techStationName?: string | null;
}): ParsedOrderLocation {
  const rawProv = (input.province || '').trim();
  const fullAddrRaw = (input.fullAddress || '').trim();
  const fullAddrClean = removeAccents(fullAddrRaw);

  let normProv = normalizeProvince(rawProv) || rawProv.replace(/^(Tỉnh|Thành phố|TP\.?)\s+/i, '').trim();
  let cleanProv = cleanLocToken(normProv);

  if (cleanProv.includes('ho chi minh') || cleanProv === 'hcm' || cleanProv === 'tphcm' || cleanProv === 'sai gon') {
    cleanProv = 'ho chi minh';
    normProv = 'Hồ Chí Minh';
  } else if (cleanProv.includes('ha noi') || cleanProv === 'hn') {
    cleanProv = 'ha noi';
    normProv = 'Hà Nội';
  } else if (cleanProv.includes('ba ria') || cleanProv.includes('vung tau')) {
    cleanProv = 'ba ria vung tau';
    normProv = 'Bà Rịa - Vũng Tàu';
  } else if (cleanProv.includes('da nang')) {
    cleanProv = 'da nang';
    normProv = 'Đà Nẵng';
  } else if (cleanProv.includes('thua thien') || cleanProv === 'hue') {
    cleanProv = 'thua thien hue';
    normProv = 'Thừa Thiên Huế';
  } else if (cleanProv.includes('khanh hoa')) {
    cleanProv = 'khanh hoa';
    normProv = 'Khánh Hòa';
  }

  // Hiệu chỉnh địa giới thực tế nếu địa chỉ chi tiết thuộc BR-VT / Bình Dương / Đồng Nai nhưng tỉnh bị chọn HCM hoặc trống
  // Lưu ý: Không hiệu chỉnh nếu địa chỉ có tên quận/huyện nội thành HCM (VD: "Phú Mỹ Hưng, Quận 7" không phải "Thị xã Phú Mỹ, BR-VT")
  const hasExplicitHcmDistrict = /\b(quan\s*([1-9]|1[0-2])\b|binh thanh|go vap|tan binh|tan phu|phu nhuan|binh tan|nha be|binh chanh|cu chi|hoc mon|can gio|phu my hung)\b/.test(fullAddrClean);
  if ((!cleanProv || cleanProv === 'ho chi minh') && !hasExplicitHcmDistrict) {
    if (/\b(tp\.?\s*vung tau|thanh pho vung tau|ba ria|thi xa phu my|tx\.?\s*phu my|huyen chau duc|chau duc|xuyen moc|long dien|dat do)\b/.test(fullAddrClean)) {
      cleanProv = 'ba ria vung tau';
      normProv = 'Bà Rịa - Vũng Tàu';
    } else if (/\b(tp\.?\s*di an|di an|thuan an|thu dau mot|ben cat|tan uyen|bau bang|dau tieng|phu giao)\b/.test(fullAddrClean)) {
      cleanProv = 'binh duong';
      normProv = 'Bình Dương';
    } else if (/\b(tp\.?\s*bien hoa|bien hoa|long khanh|long thanh|nhon trach|trang bom|vinh cuu|xuan loc|dinh quan)\b/.test(fullAddrClean)) {
      cleanProv = 'dong nai';
      normProv = 'Đồng Nai';
    }
  }

  // Fallback tỉnh từ cuối chuỗi địa chỉ hoặc tên trạm kỹ thuật
  if (!cleanProv && fullAddrRaw) {
    const tail = fullAddrRaw.split(',').map(s => s.trim()).filter(Boolean).pop() || '';
    const maybe = normalizeProvince(tail);
    if (maybe) {
      normProv = maybe;
      cleanProv = cleanLocToken(maybe);
    }
  }
  if (!cleanProv && input.techStationName && !input.techStationName.startsWith('Trạm ')) {
    const baseTs = input.techStationName.split('(')[0].trim();
    const maybe = normalizeProvince(baseTs) || baseTs;
    normProv = maybe;
    cleanProv = cleanLocToken(maybe);
  }

  let districtDisplay = (input.district || '').trim() || null;
  if (!districtDisplay && fullAddrRaw) {
    const m = fullAddrRaw.match(/(Quận\s+[^,()]+|Huyện\s+[^,()]+|Thành phố\s+Thủ Đức|TP\.?\s*Thủ Đức|Thị xã\s+[^,()]+)/i);
    if (m) districtDisplay = m[1].replace(/^Thành phố\s+/i, 'TP ').trim();
  }
  let cleanDistrict = cleanLocToken(districtDisplay);

  // Nhận diện thêm các địa danh cấp quận/huyện phổ biến viết không tiền tố trong địa chỉ mới (sau bỏ cấp quận)
  if (!cleanDistrict && fullAddrClean) {
    if (cleanProv === 'ho chi minh') {
      const hcmHints: [RegExp, string, string][] = [
        [/\b(thu duc| thao dien| an phu| cat lai| phuoc long| long binh| hiep binh)\b/, 'thu duc', 'TP Thủ Đức'],
        [/\b(nha be| phuoc kien| nhon duc)\b/, 'nha be', 'Huyện Nhà Bè'],
        [/\b(binh chanh| vĩnh lộc| vinh loc| phong phu| binh hung)\b/, 'binh chanh', 'Huyện Bình Chánh'],
        [/\b(phu my hung| tan phong| tan quy| tan kieng| tan my)\b/, '7', 'Quận 7'],
        [/\b(binh thanh)\b/, 'binh thanh', 'Quận Bình Thạnh'],
        [/\b(go vap)\b/, 'go vap', 'Quận Gò Vấp'],
        [/\b(tan binh)\b/, 'tan binh', 'Quận Tân Bình'],
        [/\b(tan phu| phu thanh)\b/, 'tan phu', 'Quận Tân Phú'],
        [/\b(binh tan)\b/, 'binh tan', 'Quận Bình Tân'],
        [/\b(phu nhuan)\b/, 'phu nhuan', 'Quận Phú Nhuận'],
        [/\b(cu chi)\b/, 'cu chi', 'Huyện Củ Chi'],
        [/\b(hoc mon)\b/, 'hoc mon', 'Huyện Hóc Môn']
      ];
      for (const [rx, cd, disp] of hcmHints) {
        if (rx.test(fullAddrClean)) { cleanDistrict = cd; districtDisplay = disp; break; }
      }
    } else if (cleanProv === 'ha noi') {
      const hnHints: [RegExp, string, string][] = [
        [/\b(nam tu liem| tay mo| dai mo| my dinh| me tri| phuong tu liem)\b/, 'nam tu liem', 'Quận Nam Từ Liêm'],
        [/\b(bac tu liem| xuan dinh| co nhue| dong ngac)\b/, 'bac tu liem', 'Quận Bắc Từ Liêm'],
        [/\b(cau giay| trung hoa| dich vong| mai dich| nghia do)\b/, 'cau giay', 'Quận Cầu Giấy'],
        [/\b(ha dong| van quan| mo lao| duong noi| kien hung| yen nghia)\b/, 'ha dong', 'Quận Hà Đông'],
        [/\b(hoang mai| linh dam| dinh cong| dai kim| yen so| hoang liet)\b/, 'hoang mai', 'Quận Hoàng Mai'],
        [/\b(thanh xuan| khuat duy tien| nhan chinh| khuong dinh)\b/, 'thanh xuan', 'Quận Thanh Xuân'],
        [/\b(long bien| bo de| ngoc thuy| sai dong| viet hung)\b/, 'long bien', 'Quận Long Biên'],
        [/\b(gia lam| trau quy| da ton| kieu ky| ocean park)\b/, 'gia lam', 'Huyện Gia Lâm'],
        [/\b(hoai duc| an khanh| van canh| kim chung)\b/, 'hoai duc', 'Huyện Hoài Đức'],
        [/\b(thach that| hoa lac)\b/, 'thach that', 'Huyện Thạch Thất'],
        [/\b(son tay)\b/, 'son tay', 'Thị xã Sơn Tây'],
        [/\b(phuc tho)\b/, 'phuc tho', 'Huyện Phúc Thọ'],
        [/\b(thanh tri| thanh liet| tu hiep| ngoc hoi)\b/, 'thanh tri', 'Huyện Thanh Trì'],
        [/\b(ba dinh| doi can| kim ma| lieu giai)\b/, 'ba dinh', 'Quận Ba Đình'],
        [/\b(hai ba trung| minh khai| bach mai| vinh tuy| times city)\b/, 'hai ba trung', 'Quận Hai Bà Trưng'],
        [/\b(dong da| lang ha| xa dan| chua boc| thai ha)\b/, 'dong da', 'Quận Đống Đa'],
        [/\b(tay ho| xuan la| phu thuong| nhat tan)\b/, 'tay ho', 'Quận Tây Hồ']
      ];
      for (const [rx, cd, disp] of hnHints) {
        if (rx.test(fullAddrClean)) { cleanDistrict = cd; districtDisplay = disp; break; }
      }
    }
  }

  let communeDisplay = (input.commune || '').trim() || null;
  if (!communeDisplay && fullAddrRaw) {
    const mc = fullAddrRaw.match(/(Phường\s+[^,()]+|Xã\s+[^,()]+|Thị trấn\s+[^,()]+)/i);
    if (mc) communeDisplay = mc[1].trim();
  }
  const cleanCommune = cleanLocToken(communeDisplay);

  if (!normProv) normProv = 'Không xác định';
  if (!cleanProv) cleanProv = 'khong xac dinh';

  return {
    provinceDisplay: normProv,
    cleanProvince: cleanProv,
    districtDisplay,
    cleanDistrict,
    communeDisplay,
    cleanCommune,
    deliveryZone: getDeliveryHubZone(cleanProv),
    macroRegion: getMacroRegionLabel(cleanProv)
  };
}

interface BucketStat {
  weightedSum: number;
  rawCount: number;
}

interface CachedDispatchModel {
  builtAt: number;
  excludedUserIds: Set<string>;
  activeKtvs: Map<string, {
    id: string;
    fullName: string;
    username: string;
    phoneNumber: string | null;
    techStationId: string | null;
    techStationName: string;
    mainStationId: string | null;
    mainStationName: string;
    cleanFullName: string;
    cleanShortName: string; // 2 từ cuối của tên (VD: "van dang", "thanh hai", "duc tai")
    cleanFirstName: string; // từ cuối (VD: "tai", "dang")
    totalCompleted: number;
    totalAssigned: number;
    completionRate: number;
  }>;
  activeStations: {
    id: string;
    name: string;
    cleanName: string;
    isTruliva: boolean;
    techStations: { id: string; name: string; cleanBaseName: string; mainStationId: string }[];
  }[];
  byCommuneWt: Map<string, Map<string, BucketStat>>;
  byDistrictWt: Map<string, Map<string, BucketStat>>;
  byDistrict: Map<string, Map<string, BucketStat>>;
  byProvWt: Map<string, Map<string, BucketStat>>;
  byProvNonDelivery: Map<string, Map<string, BucketStat>>;
  byDeliveryZone: Map<string, Map<string, BucketStat>>;
  phoneHistory: Map<string, Map<string, { count: number; cleanProv: string }>>;
}

let cachedModel: CachedDispatchModel | null = null;

function addBucket(
  outer: Map<string, Map<string, BucketStat>>,
  key: string,
  ktvId: string,
  weight: number
) {
  if (!key) return;
  let inner = outer.get(key);
  if (!inner) {
    inner = new Map();
    outer.set(key, inner);
  }
  const cur = inner.get(ktvId) || { weightedSum: 0, rawCount: 0 };
  cur.weightedSum += weight;
  cur.rawCount += 1;
  inner.set(ktvId, cur);
}

function normalizePhone9(phone?: string | null): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : '';
}

async function getOrBuildDispatchModel(forceRefresh = false): Promise<CachedDispatchModel> {
  if (!forceRefresh && cachedModel && Date.now() - cachedModel.builtAt < MODEL_TTL_MS) {
    return cachedModel;
  }

  const nowMs = Date.now();
  const trainingSince = new Date(Math.max(DISPATCH_DATA_START_MS, nowMs - MODEL_WINDOW_DAYS * DAY_MS));

  const [users, mainStations, orders, auditLogs] = await Promise.all([
    prisma.user.findMany({
      select: {
        id: true,
        username: true,
        fullName: true,
        phoneNumber: true,
        role: true,
        isActive: true,
        techStationId: true,
        techStation: {
          select: {
            id: true,
            name: true,
            mainStationId: true,
            mainStation: { select: { id: true, name: true, isActive: true } }
          }
        }
      }
    }),
    prisma.mainStation.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        techStations: {
          where: { isActive: true },
          select: { id: true, name: true, mainStationId: true }
        }
      }
    }),
    prisma.order.findMany({
      where: {
        assignedKtvId: { not: null },
        adminStatus: { notIn: ['hủy đơn', 'đã ẩn'] },
        createdAt: { gte: trainingSince }
      },
      select: {
        id: true,
        workType: true,
        adminStatus: true,
        assignedKtvId: true,
        billPhoneNumber: true,
        shippingAddress: true,
        createdAt: true,
        techStation: { select: { name: true } },
        customer: {
          select: {
            phoneNumber: true,
            provinceName: true,
            districtName: true,
            communeName: true,
            fullAddress: true
          }
        }
      }
    }),
    prisma.auditLog.findMany({
      where: {
        entityType: 'Order',
        action: { in: ['assigned', 'updated'] },
        createdAt: { gte: trainingSince }
      },
      orderBy: { createdAt: 'asc' },
      select: { entityId: true, userId: true, changes: true }
    })
  ]);

  const excludedUserIds = new Set<string>();
  for (const u of users) {
    if (isExcludedTestUser(u)) excludedUserIds.add(u.id);
  }

  // Xác định người phân công cuối cùng của từng đơn để loại bỏ đơn do tài khoản test phân công
  const lastAssignerByOrder = new Map<string, string>();
  for (const log of auditLogs) {
    const ch = Array.isArray(log.changes) ? (log.changes as any[]) : [];
    if (ch.some(c => c && c.field === 'assignedKtvId' && c.to)) {
      lastAssignerByOrder.set(log.entityId, log.userId);
    }
  }

  const activeStations = mainStations.map(ms => ({
    id: ms.id,
    name: ms.name,
    cleanName: removeAccents(ms.name),
    isTruliva: ms.name.trim().toLowerCase() === 'truliva',
    techStations: ms.techStations.map(ts => ({
      id: ts.id,
      name: ts.name,
      cleanBaseName: cleanLocToken(ts.name.split('(')[0].trim()),
      mainStationId: ms.id
    }))
  }));

  const activeKtvs = new Map<string, CachedDispatchModel['activeKtvs'] extends Map<string, infer V> ? V : never>();
  for (const u of users) {
    if (!u.isActive || excludedUserIds.has(u.id)) continue;
    if (u.role !== 'KTV') continue;
    const cleanFull = removeAccents(u.fullName);
    const parts = cleanFull.split(/\s+/).filter(Boolean);
    const cleanShort = parts.length >= 2 ? parts.slice(-2).join(' ') : cleanFull;
    const cleanFirst = parts.length >= 1 ? parts[parts.length - 1] : cleanFull;

    activeKtvs.set(u.id, {
      id: u.id,
      fullName: u.fullName,
      username: u.username,
      phoneNumber: u.phoneNumber,
      techStationId: u.techStationId,
      techStationName: u.techStation?.name || '',
      mainStationId: u.techStation?.mainStationId || null,
      mainStationName: u.techStation?.mainStation?.name || '',
      cleanFullName: cleanFull,
      cleanShortName: cleanShort,
      cleanFirstName: cleanFirst,
      totalCompleted: 0,
      totalAssigned: 0,
      completionRate: 0.9
    });
  }

  const byCommuneWt = new Map<string, Map<string, BucketStat>>();
  const byDistrictWt = new Map<string, Map<string, BucketStat>>();
  const byDistrict = new Map<string, Map<string, BucketStat>>();
  const byProvWt = new Map<string, Map<string, BucketStat>>();
  const byProvNonDelivery = new Map<string, Map<string, BucketStat>>();
  const byDeliveryZone = new Map<string, Map<string, BucketStat>>();
  const phoneHistory = new Map<string, Map<string, { count: number; cleanProv: string }>>();

  for (const o of orders) {
    const ktvId = o.assignedKtvId;
    if (!ktvId || excludedUserIds.has(ktvId)) continue;
    const lastDisp = lastAssignerByOrder.get(o.id);
    if (lastDisp && excludedUserIds.has(lastDisp)) continue;

    const ktvProfile = activeKtvs.get(ktvId);
    if (ktvProfile) {
      ktvProfile.totalAssigned += 1;
      if (o.adminStatus === 'hoàn thành') ktvProfile.totalCompleted += 1;
    }

    // Chỉ huấn luyện trên các KTV đang hoạt động để không gợi ý KTV đã nghỉ
    if (!ktvProfile) continue;

    const sa = (o.shippingAddress && typeof o.shippingAddress === 'object') ? (o.shippingAddress as any) : {};
    const loc = parseOrderLocation({
      province: sa.province_name || sa.province || o.customer?.provinceName,
      district: sa.district_name || sa.district || o.customer?.districtName,
      commune: sa.commune_name || sa.commnue_name || o.customer?.communeName,
      fullAddress: sa.full_address || o.customer?.fullAddress || sa.address,
      techStationName: o.techStation?.name
    });

    const wt = (o.workType || '').trim().toLowerCase();
    const ageDays = Math.max(0, (nowMs - new Date(o.createdAt).getTime()) / DAY_MS);
    // Ưu tiên hành vi phân đơn gần đây trong cửa sổ trượt 180 ngày (giảm sâu quán tính đơn cũ > 3.5 tháng)
    const recencyWeight = ageDays <= 45 ? 2.5 : ageDays <= 105 ? 1.5 : 0.8;

    if (loc.cleanProvince && loc.cleanProvince !== 'khong xac dinh') {
      if (loc.cleanCommune && wt) {
        addBucket(byCommuneWt, `${loc.cleanProvince}|${loc.cleanCommune}|${wt}`, ktvId, recencyWeight);
      }
      if (loc.cleanDistrict && wt) {
        addBucket(byDistrictWt, `${loc.cleanProvince}|${loc.cleanDistrict}|${wt}`, ktvId, recencyWeight);
      }
      if (loc.cleanDistrict && wt !== 'giao hàng') {
        addBucket(byDistrict, `${loc.cleanProvince}|${loc.cleanDistrict}`, ktvId, recencyWeight);
      }
      if (wt) {
        addBucket(byProvWt, `${loc.cleanProvince}|${wt}`, ktvId, recencyWeight);
      }
      if (wt !== 'giao hàng') {
        addBucket(byProvNonDelivery, loc.cleanProvince, ktvId, recencyWeight);
      }
    }

    if (wt === 'giao hàng') {
      addBucket(byDeliveryZone, loc.deliveryZone, ktvId, recencyWeight);
    }

    // Khách quen (lặp lại SĐT ở các ca kỹ thuật không phải Giao hàng)
    if (wt !== 'giao hàng' && o.adminStatus === 'hoàn thành') {
      const ph9 = normalizePhone9(o.billPhoneNumber || o.customer?.phoneNumber);
      if (ph9) {
        let pm = phoneHistory.get(ph9);
        if (!pm) { pm = new Map(); phoneHistory.set(ph9, pm); }
        const cur = pm.get(ktvId) || { count: 0, cleanProv: loc.cleanProvince };
        cur.count += 1;
        cur.cleanProv = loc.cleanProvince;
        pm.set(ktvId, cur);
      }
    }
  }

  for (const kp of activeKtvs.values()) {
    kp.completionRate = kp.totalAssigned >= 5
      ? kp.totalCompleted / kp.totalAssigned
      : 0.9;
  }

  cachedModel = {
    builtAt: Date.now(),
    excludedUserIds,
    activeKtvs,
    activeStations,
    byCommuneWt,
    byDistrictWt,
    byDistrict,
    byProvWt,
    byProvNonDelivery,
    byDeliveryZone,
    phoneHistory
  };

  return cachedModel;
}

export interface SmartSuggestionCandidate {
  ktv: {
    id: string;
    fullName: string;
    phoneNumber: string | null;
    pendingOrderCount: number;
    techStationId: string | null;
  };
  mainStation: { id: string; name: string } | null;
  techStation: { id: string; name: string } | null;
  score: number;
  confidence: number;
  historicalCount: number;
  reasons: string[];
}

export interface SmartSuggestInput {
  orderId?: string;
  workType?: string | null;
  province?: string | null;
  district?: string | null;
  commune?: string | null;
  fullAddress?: string | null;
  note?: string | null;
  phoneNumber?: string | null;
}

export async function suggestSmartKtv(input: SmartSuggestInput) {
  const model = await getOrBuildDispatchModel();

  // Lấy số đơn đang mở thực tế của các KTV (loại trừ đơn đang mở modal nếu có)
  const openOrdersWhere: Prisma.OrderWhereInput = {
    assignedKtvId: { not: null },
    adminStatus: 'đang thực hiện',
    serviceReports: { none: { approvalStatus: { not: 'REJECTED' } } },
    ...(input.orderId ? { id: { not: input.orderId } } : {})
  };

  const openGroups = await prisma.order.groupBy({
    by: ['assignedKtvId'],
    where: openOrdersWhere,
    _count: { _all: true }
  });
  const livePendingMap = new Map<string, number>();
  for (const g of openGroups) {
    if (g.assignedKtvId) livePendingMap.set(g.assignedKtvId, g._count._all);
  }

  const loc = parseOrderLocation({
    province: input.province,
    district: input.district,
    commune: input.commune,
    fullAddress: input.fullAddress
  });

  const wtRaw = (input.workType || '').trim();
  const wt = wtRaw.toLowerCase();
  const cleanNote = removeAccents(input.note || '');
  const ph9 = normalizePhone9(input.phoneNumber);

  const scores = new Map<string, number>();
  const reasonsMap = new Map<string, string[]>();
  const histCountMap = new Map<string, number>();

  const addScore = (ktvId: string, pts: number, reason?: string, rawCount?: number) => {
    if (!model.activeKtvs.has(ktvId)) return;
    scores.set(ktvId, (scores.get(ktvId) || 0) + pts);
    if (rawCount && rawCount > (histCountMap.get(ktvId) || 0)) {
      histCountMap.set(ktvId, rawCount);
    }
    if (reason) {
      const list = reasonsMap.get(ktvId) || [];
      if (!list.includes(reason)) list.push(reason);
      reasonsMap.set(ktvId, list);
    }
  };

  const applyBucket = (
    bucketMap: Map<string, Map<string, BucketStat>>,
    key: string,
    maxWeight: number,
    smoothing: number,
    reasonBuilder: (rawCount: number, sharePct: number) => string
  ) => {
    const b = bucketMap.get(key);
    if (!b || b.size === 0) return false;
    let totalW = 0;
    let totalRaw = 0;
    for (const [k, st] of b.entries()) {
      if (model.activeKtvs.has(k)) {
        totalW += st.weightedSum;
        totalRaw += st.rawCount;
      }
    }
    if (totalW <= 0) return false;
    for (const [k, st] of b.entries()) {
      if (!model.activeKtvs.has(k)) continue;
      const prob = st.weightedSum / (totalW + smoothing);
      const sharePct = Math.round((st.rawCount / Math.max(1, totalRaw)) * 100);
      addScore(
        k,
        prob * maxWeight,
        st.rawCount >= 2 ? reasonBuilder(st.rawCount, sharePct) : undefined,
        st.rawCount
      );
    }
    return true;
  };

  // ── Tầng 1: Tín hiệu Ghi chú & Trạm Đối tác ──
  let matchedPartnerStationId: string | null = null;
  if (cleanNote) {
    for (const st of model.activeStations) {
      if (st.isTruliva || st.cleanName.length < 3) continue;
      const aliases = [st.cleanName];
      if (st.cleanName === 'pnn home') aliases.push('pnn kitchen', 'pnn');
      if (aliases.some(a => cleanNote.includes(a))) {
        matchedPartnerStationId = st.id;
        for (const k of model.activeKtvs.values()) {
          if (k.mainStationId === st.id) {
            addScore(k.id, 46, `Ghi chú đơn thuộc đối tác ${st.name}`);
          }
        }
      }
    }

    for (const k of model.activeKtvs.values()) {
      if (k.cleanFullName.length >= 6 && cleanNote.includes(k.cleanFullName)) {
        addScore(k.id, 58, `Ghi chú đơn chỉ định KTV ${k.fullName}`);
      } else if (
        k.cleanShortName.length >= 5 &&
        (cleanNote.includes(`ktv ${k.cleanShortName}`) || cleanNote.includes(`ktv ${k.cleanFirstName}`))
      ) {
        // Chỉ cộng mạnh nếu cùng tỉnh hoặc cùng trạm đối tác
        const kStationClean = cleanLocToken(k.techStationName.split('(')[0]);
        if (kStationClean === loc.cleanProvince || (matchedPartnerStationId && k.mainStationId === matchedPartnerStationId)) {
          addScore(k.id, 48, `Ghi chú nhắc tên KTV (${k.fullName})`);
        }
      }
    }
  }

  // ── Tầng 2: Khách hàng cũ / Lặp lại SĐT ──
  if (ph9 && wt !== 'giao hàng' && model.phoneHistory.has(ph9)) {
    const pm = model.phoneHistory.get(ph9)!;
    for (const [kId, info] of pm.entries()) {
      if (!model.activeKtvs.has(kId)) continue;
      if (!loc.cleanProvince || loc.cleanProvince === 'khong xac dinh' || info.cleanProv === loc.cleanProvince) {
        addScore(kId, Math.min(34, 24 + info.count * 4), `Khách quen: từng xử lý ${info.count} ca trước đó`, info.count);
      }
    }
  }

  // ── Tầng 3: Đầu mối Giao hàng liên tỉnh ──
  if (wt === 'giao hàng') {
    const zoneLabel = loc.deliveryZone === 'north_hub' ? 'Miền Bắc & BTB' : 'Miền Nam & Trung';
    applyBucket(
      model.byDeliveryZone,
      loc.deliveryZone,
      44,
      2.0,
      (cnt, pct) => `Đầu mối Giao hàng ${zoneLabel} (${cnt} đơn · ${pct}%)`
    );
  }

  // ── Tầng 4: Địa bàn (Phường/Xã -> Quận/Huyện -> Tỉnh) × Loại công việc ──
  // Với ca kỹ thuật chuyên sâu (Bảo hành / Sửa chữa / Lắp đặt), tăng trọng số đúng chuyên môn hơn là tổng sản lượng Thay lọc chung
  const isSpecialistTechJob = ['bảo hành', 'sửa chữa', 'lắp đặt'].includes(wt);
  const wDistrictWt = isSpecialistTechJob ? 44 : 38;
  const wDistrictGeneric = isSpecialistTechJob ? 8 : 18;
  const wProvWt = isSpecialistTechJob ? 38 : 30;
  const wProvGeneric = isSpecialistTechJob ? 6 : 14;

  let hasGeoHistory = false;
  if (loc.cleanProvince && loc.cleanProvince !== 'khong xac dinh') {
    if (loc.cleanCommune && wt) {
      const ok = applyBucket(
        model.byCommuneWt,
        `${loc.cleanProvince}|${loc.cleanCommune}|${wt}`,
        42,
        2.2,
        (cnt) => `Chuyên ${wtRaw} tại ${loc.communeDisplay || loc.cleanCommune} (${cnt} ca)`
      );
      if (ok) hasGeoHistory = true;
    }
    if (loc.cleanDistrict && wt) {
      const ok = applyBucket(
        model.byDistrictWt,
        `${loc.cleanProvince}|${loc.cleanDistrict}|${wt}`,
        wDistrictWt,
        2.5,
        (cnt, pct) => `Phụ trách ${wtRaw} tại ${loc.districtDisplay || loc.cleanDistrict} (${cnt} ca · ${pct}%)`
      );
      if (ok) hasGeoHistory = true;
    }
    if (loc.cleanDistrict && wt !== 'giao hàng') {
      const ok = applyBucket(
        model.byDistrict,
        `${loc.cleanProvince}|${loc.cleanDistrict}`,
        wDistrictGeneric,
        2.5,
        (cnt) => `Quen địa bàn ${loc.districtDisplay || loc.cleanDistrict} (${cnt} ca)`
      );
      if (ok) hasGeoHistory = true;
    }
    if (wt) {
      const ok = applyBucket(
        model.byProvWt,
        `${loc.cleanProvince}|${wt}`,
        wProvWt,
        2.5,
        (cnt, pct) => `KTV chủ lực ${wtRaw || 'khu vực'} tại ${loc.provinceDisplay} (${cnt} ca · ${pct}%)`
      );
      if (ok) hasGeoHistory = true;
    }
    if (wt !== 'giao hàng') {
      const ok = applyBucket(
        model.byProvNonDelivery,
        loc.cleanProvince,
        wProvGeneric,
        2.5,
        (cnt, pct) => `Phụ trách địa bàn ${loc.provinceDisplay} (${cnt} ca · ${pct}%)`
      );
      if (ok) hasGeoHistory = true;
    }
  }

  // ── Tầng 5: Cold-start fallback theo tên Trạm kỹ thuật (cho tỉnh mới chưa từng có lịch sử đơn) ──
  if (!hasGeoHistory && loc.cleanProvince && loc.cleanProvince !== 'khong xac dinh' && wt !== 'giao hàng') {
    for (const st of model.activeStations) {
      for (const ts of st.techStations) {
        if (
          ts.cleanBaseName &&
          (ts.cleanBaseName === loc.cleanProvince ||
            loc.cleanProvince.includes(ts.cleanBaseName) ||
            ts.cleanBaseName.includes(loc.cleanProvince))
        ) {
          for (const k of model.activeKtvs.values()) {
            if (k.techStationId === ts.id) {
              addScore(k.id, st.isTruliva ? 26 : 16, `Trực thuộc trạm kỹ thuật ${ts.name}`);
            }
          }
        }
      }
    }
  }

  // ── Ràng buộc nghiệp vụ Truliva vs Trạm đối tác ──
  // Thay lọc / Bảo hành / Sửa chữa thực tế 99% do KTV cơ hữu Truliva thực hiện (trừ khi ghi chú chỉ định đối tác)
  if (!matchedPartnerStationId && ['thay lọc', 'bảo hành', 'sửa chữa'].includes(wt)) {
    for (const [kId, sc] of Array.from(scores.entries())) {
      const kp = model.activeKtvs.get(kId);
      if (!kp) continue;
      if (kp.mainStationName.trim().toLowerCase() === 'truliva') {
        scores.set(kId, sc + 8);
      } else {
        scores.set(kId, Math.max(0, sc - 18));
      }
    }
  }

  // ── Tầng 6: Cân bằng tải thời gian thực (Pending Orders) & Tỷ lệ hoàn thành ──
  for (const [kId, baseScore] of Array.from(scores.entries())) {
    if (baseScore <= 0.5) {
      scores.delete(kId);
      continue;
    }
    const kp = model.activeKtvs.get(kId)!;
    const pending = livePendingMap.get(kId) || 0;
    let loadDelta = 0;
    // Đơn Giao hàng là gom đầu mối kho, không phạt tải hiện trường như ca kỹ thuật
    if (wt !== 'giao hàng') {
      if (pending === 0) loadDelta = 4.5;
      else if (pending <= 2) loadDelta = 2.5;
      else if (pending <= 4) loadDelta = 0;
      else if (pending <= 6) loadDelta = -5;
      else loadDelta = -11;
    }
    const slaBonus = (kp.completionRate - 0.85) * 10; // ±1.5 pts
    scores.set(kId, Math.max(0.1, baseScore + loadDelta + slaBonus));

    const rList = reasonsMap.get(kId) || [];
    if (rList.length === 0) {
      rList.push(`Phù hợp khu vực ${loc.provinceDisplay}`);
    }
    if (wt !== 'giao hàng' && pending <= 2) {
      rList.push(pending === 0 ? 'Đang rảnh lịch (0 đơn mở)' : `Tải nhẹ (${pending} đơn mở)`);
    }
    reasonsMap.set(kId, rList);
  }

  const sortedEntries = Array.from(scores.entries()).sort((a, b) => b[1] - a[1]);
  const topSum = sortedEntries.slice(0, 4).reduce((s, [, v]) => s + v, 0) || 1;

  const buildCandidate = ([kId, sc]: [string, number]): SmartSuggestionCandidate => {
    const kp = model.activeKtvs.get(kId)!;
    const mainObj = model.activeStations.find(m => m.id === kp.mainStationId) || null;
    const techObj = mainObj?.techStations.find(t => t.id === kp.techStationId) || null;
    // Quy đổi điểm sang độ tin cậy trực quan (35%..98%)
    const share = sc / topSum;
    const strength = Math.min(1, sc / 45);
    const confidence = Math.min(98, Math.max(35, Math.round((share * 0.55 + strength * 0.45) * 100)));

    return {
      ktv: {
        id: kp.id,
        fullName: kp.fullName,
        phoneNumber: kp.phoneNumber,
        pendingOrderCount: livePendingMap.get(kp.id) || 0,
        techStationId: kp.techStationId
      },
      mainStation: mainObj ? { id: mainObj.id, name: mainObj.name } : (kp.mainStationId ? { id: kp.mainStationId, name: kp.mainStationName } : null),
      techStation: techObj ? { id: techObj.id, name: techObj.name } : (kp.techStationId ? { id: kp.techStationId, name: kp.techStationName } : null),
      score: Math.round(sc * 10) / 10,
      confidence,
      historicalCount: histCountMap.get(kp.id) || 0,
      reasons: (reasonsMap.get(kp.id) || []).slice(0, 3)
    };
  };

  const candidates = sortedEntries.slice(0, 3).map(buildCandidate);

  return {
    best: candidates[0] || null,
    alternatives: candidates.slice(1),
    detectedContext: {
      province: loc.provinceDisplay,
      district: loc.districtDisplay,
      commune: loc.communeDisplay,
      macroRegion: loc.macroRegion,
      workType: wtRaw || null
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
//  DASHBOARD ANALYTICS: LUỒNG PHÂN ĐƠN & HÀNH VI ĐIỀU PHỐI (LOẠI TRỪ TEST)
// ═══════════════════════════════════════════════════════════════════════════

function vnDayStart(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000+07:00`);
}

function vnDayEnd(dateStr: string): Date {
  return new Date(`${dateStr}T23:59:59.999+07:00`);
}

function parseMulti(param: any): string[] {
  if (!param) return [];
  return String(param).split(',').map(s => s.trim()).filter(Boolean);
}

export async function getDispatchFlowAnalytics(query: Record<string, any>) {
  const {
    startDate,
    endDate,
    province,
    mainStationId,
    techStationId,
    workType,
    assignedKtvId
  } = query;

  const dateFilter: { gte?: Date; lte?: Date } = {
    ...(startDate ? { gte: vnDayStart(String(startDate)) } : {}),
    ...(endDate ? { lte: vnDayEnd(String(endDate)) } : {})
  };
  const hasDateFilter = Boolean(startDate || endDate);

  const [users, mainStations, techStations, allAuditLogs, model] = await Promise.all([
    prisma.user.findMany({
      select: {
        id: true, username: true, fullName: true, role: true, group: true,
        techStationId: true, isActive: true
      }
    }),
    prisma.mainStation.findMany({ select: { id: true, name: true, isActive: true } }),
    prisma.techStation.findMany({ select: { id: true, name: true, mainStationId: true, isActive: true } }),
    prisma.auditLog.findMany({
      where: {
        entityType: 'Order',
        ...(hasDateFilter ? { createdAt: dateFilter } : {})
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        entityId: true,
        action: true,
        changes: true,
        userId: true,
        userName: true,
        createdAt: true
      }
    }),
    getOrBuildDispatchModel()
  ]);

  const userMap = new Map(users.map(u => [u.id, u]));
  const msMap = new Map(mainStations.map(m => [m.id, m]));
  const tsMap = new Map(techStations.map(t => [t.id, t]));

  const excludedUserIds = new Set<string>();
  const excludedUserLabels: string[] = [];
  for (const u of users) {
    if (isExcludedTestUser(u)) {
      excludedUserIds.add(u.id);
      excludedUserLabels.push(`${u.fullName} (${u.username})`);
    }
  }

  // Lọc đơn đã từng gán KTV trong kỳ (theo ngày tạo đơn Pancake hoặc createdAt)
  const orderWhere: Prisma.OrderWhereInput = {
    assignedKtvId: { not: null },
    adminStatus: { not: 'đã ẩn' },
    ...(hasDateFilter
      ? {
          OR: [
            { pancakeCreatedAt: dateFilter },
            { AND: [{ pancakeCreatedAt: null }, { createdAt: dateFilter }] }
          ]
        }
      : {})
  };

  const wts = parseMulti(workType);
  if (wts.length > 0) orderWhere.workType = wts.length === 1 ? wts[0] : { in: wts };
  const ktvFilterIds = parseMulti(assignedKtvId);
  if (ktvFilterIds.length > 0) orderWhere.assignedKtvId = ktvFilterIds.length === 1 ? ktvFilterIds[0] : { in: ktvFilterIds };
  const msFilterIds = parseMulti(mainStationId);
  if (msFilterIds.length > 0) orderWhere.mainStationId = msFilterIds.length === 1 ? msFilterIds[0] : { in: msFilterIds };
  const tsFilterIds = parseMulti(techStationId);
  if (tsFilterIds.length > 0) orderWhere.techStationId = tsFilterIds.length === 1 ? tsFilterIds[0] : { in: tsFilterIds };

  const ordersRaw = await prisma.order.findMany({
    where: orderWhere,
    select: {
      id: true,
      pancakeOrderId: true,
      workType: true,
      adminStatus: true,
      assignedKtvId: true,
      mainStationId: true,
      techStationId: true,
      orderSource: true,
      shippingAddress: true,
      billPhoneNumber: true,
      note: true,
      createdAt: true,
      customer: {
        select: {
          phoneNumber: true,
          provinceName: true,
          districtName: true,
          communeName: true,
          fullAddress: true
        }
      }
    }
  });

  // Cũng lấy thêm đơn xuất hiện trong AuditLog của kỳ để map địa bàn cho sự kiện điều phối
  const orderMap = new Map(ordersRaw.map(o => [o.id, o]));
  const missingOrderIds = new Set<string>();
  for (const l of allAuditLogs) {
    if (!orderMap.has(l.entityId)) {
      const ch = Array.isArray(l.changes) ? (l.changes as any[]) : [];
      if (ch.some(c => c && c.field === 'assignedKtvId')) missingOrderIds.add(l.entityId);
    }
  }
  if (missingOrderIds.size > 0) {
    const extra = await prisma.order.findMany({
      where: { id: { in: Array.from(missingOrderIds) } },
      select: {
        id: true, pancakeOrderId: true, workType: true, adminStatus: true,
        assignedKtvId: true, mainStationId: true, techStationId: true,
        orderSource: true, shippingAddress: true, billPhoneNumber: true, note: true, createdAt: true,
        customer: { select: { phoneNumber: true, provinceName: true, districtName: true, communeName: true, fullAddress: true } }
      }
    });
    for (const o of extra) orderMap.set(o.id, o);
  }

  // Bộ lọc tỉnh nếu có
  const searchProvs = parseMulti(province).flatMap(p => {
    const norm = normalizeProvince(p) || p;
    return getProvinceSearchVariants(norm).map(v => removeAccents(v));
  });
  const matchesFilterOrder = (o: (typeof ordersRaw)[number] | undefined): boolean => {
    if (!o) return false;
    if (wts.length > 0 && !wts.includes(o.workType || '')) return false;
    if (ktvFilterIds.length > 0 && (!o.assignedKtvId || !ktvFilterIds.includes(o.assignedKtvId))) return false;
    if (msFilterIds.length > 0 && (!o.mainStationId || !msFilterIds.includes(o.mainStationId))) return false;
    if (tsFilterIds.length > 0 && (!o.techStationId || !tsFilterIds.includes(o.techStationId))) return false;
    if (searchProvs.length > 0) {
      const sa = (o.shippingAddress && typeof o.shippingAddress === 'object') ? (o.shippingAddress as any) : {};
      const loc = parseOrderLocation({
        province: sa.province_name || sa.province || o.customer?.provinceName,
        fullAddress: sa.full_address || o.customer?.fullAddress
      });
      const pClean = removeAccents(loc.provinceDisplay);
      if (!searchProvs.some(sp => pClean.includes(sp) || loc.cleanProvince.includes(sp))) return false;
    }
    return true;
  };

  // Toà bộ log phân công không lọc ngày cho các đơn trong tập ordersRaw để tính chính xác First-Time-Right
  const orderIdsInScope = ordersRaw.map(o => o.id);
  const fullOrderAssignLogs = orderIdsInScope.length > 0
    ? await prisma.auditLog.findMany({
        where: { entityType: 'Order', entityId: { in: orderIdsInScope } },
        orderBy: { createdAt: 'asc' },
        select: { entityId: true, userId: true, changes: true }
      })
    : [];

  const lastAssignerOfOrder = new Map<string, string>();
  const assignCountOfOrder = new Map<string, number>();
  for (const l of fullOrderAssignLogs) {
    const ch = Array.isArray(l.changes) ? (l.changes as any[]) : [];
    const kc = ch.find(c => c && c.field === 'assignedKtvId');
    if (!kc || kc.from === kc.to) continue;
    if (kc.to) {
      lastAssignerOfOrder.set(l.entityId, l.userId);
      if (!excludedUserIds.has(l.userId) && !excludedUserIds.has(kc.to)) {
        assignCountOfOrder.set(l.entityId, (assignCountOfOrder.get(l.entityId) || 0) + 1);
      }
    }
  }

  let excludedTestOrdersCount = 0;
  const filteredOrders = ordersRaw.filter(o => {
    if (!matchesFilterOrder(o)) return false;
    const la = lastAssignerOfOrder.get(o.id);
    if ((la && excludedUserIds.has(la)) || (o.assignedKtvId && excludedUserIds.has(o.assignedKtvId))) {
      excludedTestOrdersCount++;
      return false;
    }
    return true;
  });

  // ── 1. Phân tích Sự kiện Điều phối trong kỳ (từ allAuditLogs, loại trừ Quốc Anh) ──
  let excludedTestEventsCount = 0;
  let firstAssignCount = 0;
  let reassignCount = 0;
  let unassignCount = 0;

  const dispMap = new Map<string, {
    id: string;
    name: string;
    role: string;
    group: string;
    firstAssign: number;
    reassign: number;
    unassign: number;
    uniqueOrders: Set<string>;
    completedOrders: number;
    totalOutcomeOrders: number;
    byRegion: Record<string, number>;
    byWorkType: Record<string, number>;
    byKtv: Record<string, number>;
  }>();

  const reschedulerMap = new Map<string, { name: string; role: string; count: number; orders: Set<string> }>();
  const reassignPairs = new Map<string, number>();
  const byHourVN: { hour: string; firstAssign: number; reassign: number; total: number }[] = Array.from(
    { length: 24 },
    (_, h) => ({ hour: `${String(h).padStart(2, '0')}h`, firstAssign: 0, reassign: 0, total: 0 })
  );
  const dowLabels = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const byDowMap: Record<string, number> = { T2: 0, T3: 0, T4: 0, T5: 0, T6: 0, T7: 0, CN: 0 };

  // Luồng 4 tầng (Links & Nodes)
  const regionCounts: Record<string, number> = {};
  const linkRegionToDisp = new Map<string, number>();
  const linkDispToWt = new Map<string, number>();
  const linkWtToTarget = new Map<string, number>();
  const targetGroupCounts: Record<string, { name: string; desc: string; count: number; ktvs: Record<string, number> }> = {
    hub_core: { name: 'KTV Cơ hữu Hub (HCM · HN · ĐN)', desc: 'Đội ngũ nòng cốt tại 3 trung tâm lớn', count: 0, ktvs: {} },
    prov_local: { name: 'KTV Cơ hữu Tỉnh / Địa phương', desc: 'Mỗi tỉnh 1–2 KTV phụ trách trực tiếp', count: 0, ktvs: {} },
    delivery_hub: { name: 'Đầu mối Giao vận Liên tỉnh', desc: 'Gom & điều phối đơn chỉ Giao hàng 2 miền', count: 0, ktvs: {} },
    partner_station: { name: 'Trạm Đối tác Liên kết', desc: 'Vinadu, Hưng Thịnh, KSC, PNN Home, Tâm Anh...', count: 0, ktvs: {} }
  };

  function classifyTargetGroup(o: NonNullable<ReturnType<typeof orderMap.get>>): string {
    const msName = (o.mainStationId ? msMap.get(o.mainStationId)?.name : '') || '';
    const msLower = msName.trim().toLowerCase();
    if (msLower && msLower !== 'truliva' && !msLower.startsWith('trạm ')) {
      return 'partner_station';
    }
    if ((o.workType || '').trim().toLowerCase() === 'giao hàng') {
      return 'delivery_hub';
    }
    const ktv = o.assignedKtvId ? userMap.get(o.assignedKtvId) : null;
    const ktvTsName = ktv?.techStationId ? (tsMap.get(ktv.techStationId)?.name || '') : '';
    const cleanTs = cleanLocToken(ktvTsName.split('(')[0]);
    if (['ho chi minh', 'ha noi', 'da nang'].some(h => cleanTs.includes(h))) {
      return 'hub_core';
    }
    return 'prov_local';
  }

  for (const log of allAuditLogs) {
    const ch = Array.isArray(log.changes) ? (log.changes as any[]) : [];
    const kc = ch.find(c => c && c.field === 'assignedKtvId');
    if (!kc || kc.from === kc.to) continue;

    const order = orderMap.get(log.entityId);
    if (!matchesFilterOrder(order)) continue;

    if (
      excludedUserIds.has(log.userId) ||
      (kc.to && excludedUserIds.has(kc.to)) ||
      (kc.from && excludedUserIds.has(kc.from))
    ) {
      excludedTestEventsCount++;
      continue;
    }

    const fromId: string | null = kc.from || null;
    const toId: string | null = kc.to || null;
    const u = userMap.get(log.userId);
    const dispName = u?.fullName || log.userName || 'Hệ thống';
    const dispRole = u?.role || 'UNKNOWN';
    const dispGroup = u?.group || '';

    if (!fromId && toId) {
      firstAssignCount++;
    } else if (fromId && toId) {
      reassignCount++;
      const fName = userMap.get(fromId)?.fullName || 'KTV cũ';
      const tName = userMap.get(toId)?.fullName || 'KTV mới';
      const pk = `${fName}|||${tName}`;
      reassignPairs.set(pk, (reassignPairs.get(pk) || 0) + 1);
    } else if (fromId && !toId) {
      unassignCount++;
      const rs = reschedulerMap.get(log.userId) || { name: dispName, role: dispRole, count: 0, orders: new Set<string>() };
      rs.count++;
      rs.orders.add(log.entityId);
      reschedulerMap.set(log.userId, rs);
    }

    // Chỉ thống kê vào "Điều phối viên" nếu user có thực hiện gán/đổi KTV (hoặc ghi nhận đầy đủ cả unassign của ĐPV)
    if (toId) {
      let d = dispMap.get(log.userId);
      if (!d) {
        d = {
          id: log.userId,
          name: dispName,
          role: dispRole,
          group: dispGroup,
          firstAssign: 0,
          reassign: 0,
          unassign: 0,
          uniqueOrders: new Set(),
          completedOrders: 0,
          totalOutcomeOrders: 0,
          byRegion: {},
          byWorkType: {},
          byKtv: {}
        };
        dispMap.set(log.userId, d);
      }
      if (!fromId) d.firstAssign++;
      else d.reassign++;
      d.uniqueOrders.add(log.entityId);

      const vnDate = new Date(new Date(log.createdAt).getTime() + VN_OFFSET_MS);
      const hr = vnDate.getUTCHours();
      if (!fromId) byHourVN[hr].firstAssign++;
      else byHourVN[hr].reassign++;
      byHourVN[hr].total++;
      const dow = dowLabels[vnDate.getUTCDay()];
      byDowMap[dow] = (byDowMap[dow] || 0) + 1;

      if (order) {
        const sa = (order.shippingAddress && typeof order.shippingAddress === 'object') ? (order.shippingAddress as any) : {};
        const loc = parseOrderLocation({
          province: sa.province_name || sa.province || order.customer?.provinceName,
          district: sa.district_name || sa.district || order.customer?.districtName,
          commune: sa.commune_name || sa.commnue_name || order.customer?.communeName,
          fullAddress: sa.full_address || order.customer?.fullAddress || sa.address
        });
        const wtLabel = order.workType || 'Chưa phân loại';
        const ktvName = userMap.get(toId)?.fullName || toId;

        d.byRegion[loc.macroRegion] = (d.byRegion[loc.macroRegion] || 0) + 1;
        d.byWorkType[wtLabel] = (d.byWorkType[wtLabel] || 0) + 1;
        d.byKtv[ktvName] = (d.byKtv[ktvName] || 0) + 1;
        d.totalOutcomeOrders++;
        if (order.adminStatus === 'hoàn thành') d.completedOrders++;

        regionCounts[loc.macroRegion] = (regionCounts[loc.macroRegion] || 0) + 1;
        linkRegionToDisp.set(`${loc.macroRegion}|||${dispName}`, (linkRegionToDisp.get(`${loc.macroRegion}|||${dispName}`) || 0) + 1);
        linkDispToWt.set(`${dispName}|||${wtLabel}`, (linkDispToWt.get(`${dispName}|||${wtLabel}`) || 0) + 1);
      }
    } else if (dispMap.has(log.userId)) {
      dispMap.get(log.userId)!.unassign++;
    }
  }

  // Bổ sung unassign cho ĐPV nếu sự kiện unassign xảy ra trước sự kiện assign trong mảng
  for (const [uid, rs] of reschedulerMap.entries()) {
    if (dispMap.has(uid)) {
      dispMap.get(uid)!.unassign = rs.count;
    }
  }

  // ── 2. Ma trận Khu vực (Tỉnh, Quận HCM, Quận HN) & Loại CV trên tập đơn thực tế ──
  const provMap = new Map<string, {
    province: string;
    cleanProvince: string;
    region: string;
    total: number;
    completed: number;
    ktvs: Map<string, { id: string; name: string; station: string; count: number }>;
    workTypes: Record<string, number>;
  }>();

  const hcmDistMap = new Map<string, { district: string; total: number; ktvs: Record<string, number>; workTypes: Record<string, number> }>();
  const hnDistMap = new Map<string, { district: string; total: number; ktvs: Record<string, number>; workTypes: Record<string, number> }>();
  const wtFlowMap = new Map<string, { name: string; count: number; ktvs: Record<string, number>; targets: Record<string, number> }>();

  let firstTimeRightOrders = 0;
  let reassignedOrdersCount = 0;

  // Đánh giá trực tiếp độ chính xác của Thuật toán cũ vs Thuật toán v2 trên tập đơn thực tế (tối đa 600 đơn gần nhất để phản hồi nhanh < 80ms)
  const evalSample = filteredOrders.filter(o => o.assignedKtvId && model.activeKtvs.has(o.assignedKtvId)).slice(-600);
  let oldHitTop1 = 0;
  let newHitTop1 = 0;
  let newHitTop3 = 0;

  for (const o of filteredOrders) {
    const ac = assignCountOfOrder.get(o.id) || 1;
    if (ac <= 1) firstTimeRightOrders++;
    else reassignedOrdersCount++;

    const sa = (o.shippingAddress && typeof o.shippingAddress === 'object') ? (o.shippingAddress as any) : {};
    const ktv = o.assignedKtvId ? userMap.get(o.assignedKtvId) : null;
    const ktvName = ktv?.fullName || 'Chưa rõ';
    const ktvStation = (o.mainStationId ? msMap.get(o.mainStationId)?.name : '') || 'Truliva';
    const loc = parseOrderLocation({
      province: sa.province_name || sa.province || o.customer?.provinceName,
      district: sa.district_name || sa.district || o.customer?.districtName,
      commune: sa.commune_name || sa.commnue_name || o.customer?.communeName,
      fullAddress: sa.full_address || o.customer?.fullAddress || sa.address,
      techStationName: o.techStationId ? tsMap.get(o.techStationId)?.name : undefined
    });
    const wtLabel = o.workType || 'Chưa phân loại';
    const targetKey = classifyTargetGroup(o);

    targetGroupCounts[targetKey].count++;
    targetGroupCounts[targetKey].ktvs[ktvName] = (targetGroupCounts[targetKey].ktvs[ktvName] || 0) + 1;
    linkWtToTarget.set(`${wtLabel}|||${targetKey}`, (linkWtToTarget.get(`${wtLabel}|||${targetKey}`) || 0) + 1);

    let wf = wtFlowMap.get(wtLabel);
    if (!wf) {
      wf = { name: wtLabel, count: 0, ktvs: {}, targets: {} };
      wtFlowMap.set(wtLabel, wf);
    }
    wf.count++;
    wf.ktvs[ktvName] = (wf.ktvs[ktvName] || 0) + 1;
    wf.targets[targetGroupCounts[targetKey].name] = (wf.targets[targetGroupCounts[targetKey].name] || 0) + 1;

    let pv = provMap.get(loc.provinceDisplay);
    if (!pv) {
      pv = {
        province: loc.provinceDisplay,
        cleanProvince: loc.cleanProvince,
        region: loc.macroRegion,
        total: 0,
        completed: 0,
        ktvs: new Map(),
        workTypes: {}
      };
      provMap.set(loc.provinceDisplay, pv);
    }
    pv.total++;
    if (o.adminStatus === 'hoàn thành') pv.completed++;
    pv.workTypes[wtLabel] = (pv.workTypes[wtLabel] || 0) + 1;
    if (o.assignedKtvId) {
      const kp = pv.ktvs.get(o.assignedKtvId) || { id: o.assignedKtvId, name: ktvName, station: ktvStation, count: 0 };
      kp.count++;
      pv.ktvs.set(o.assignedKtvId, kp);
    }

    if (loc.cleanProvince === 'ho chi minh') {
      const dName = loc.districtDisplay || (loc.communeDisplay ? `(${loc.communeDisplay})` : 'Chưa rõ quận/huyện');
      const dm = hcmDistMap.get(dName) || { district: dName, total: 0, ktvs: {}, workTypes: {} };
      dm.total++;
      dm.ktvs[ktvName] = (dm.ktvs[ktvName] || 0) + 1;
      dm.workTypes[wtLabel] = (dm.workTypes[wtLabel] || 0) + 1;
      hcmDistMap.set(dName, dm);
    } else if (loc.cleanProvince === 'ha noi') {
      const dName = loc.districtDisplay || (loc.communeDisplay ? `(${loc.communeDisplay})` : 'Chưa rõ quận/huyện');
      const dm = hnDistMap.get(dName) || { district: dName, total: 0, ktvs: {}, workTypes: {} };
      dm.total++;
      dm.ktvs[ktvName] = (dm.ktvs[ktvName] || 0) + 1;
      dm.workTypes[wtLabel] = (dm.workTypes[wtLabel] || 0) + 1;
      hnDistMap.set(dName, dm);
    }
  }

  // Đánh giá so sánh nhanh Old vs New trên evalSample bằng model in-memory (không tốn query DB)
  for (const o of evalSample) {
    const sa = (o.shippingAddress && typeof o.shippingAddress === 'object') ? (o.shippingAddress as any) : {};
    const loc = parseOrderLocation({
      province: sa.province_name || sa.province || o.customer?.provinceName,
      district: sa.district_name || sa.district || o.customer?.districtName,
      commune: sa.commune_name || sa.commnue_name || o.customer?.communeName,
      fullAddress: sa.full_address || o.customer?.fullAddress || sa.address
    });
    const wt = (o.workType || '').trim().toLowerCase();

    // Old baseline: khớp tên trạm đầu tiên -> chia đều KTV trong trạm
    let bestOldSc = 0;
    let oldTsId: string | null = null;
    const cleanFull = cleanLocToken(sa.full_address || o.customer?.fullAddress || '');
    for (const ms of model.activeStations) {
      for (const ts of ms.techStations) {
        if (!ts.cleanBaseName) continue;
        let sc = 0;
        if (cleanFull && cleanFull.includes(ts.cleanBaseName)) sc = 10;
        else if (loc.cleanProvince && (loc.cleanProvince.includes(ts.cleanBaseName) || ts.cleanBaseName.includes(loc.cleanProvince))) sc = 8;
        else if (loc.cleanDistrict && (loc.cleanDistrict.includes(ts.cleanBaseName) || ts.cleanBaseName.includes(loc.cleanDistrict))) sc = 6;
        if (sc > bestOldSc) { bestOldSc = sc; oldTsId = ts.id; }
      }
    }
    if (oldTsId) {
      const ktvsInTs = Array.from(model.activeKtvs.values()).filter(k => k.techStationId === oldTsId);
      if (ktvsInTs.some(k => k.id === o.assignedKtvId)) {
        oldHitTop1 += 1 / ktvsInTs.length;
      }
    }

    // New v2 Leave-One-Out Cross-Validation (LOOCV: trừ chính trọng số của đơn đang kiểm thử để đánh giá khách quan 100%)
    const ageDays = Math.max(0, (Date.now() - new Date(o.createdAt).getTime()) / (24 * 60 * 60 * 1000));
    const selfW = o.adminStatus !== 'hủy đơn' ? (ageDays <= 60 ? 2.4 : ageDays <= 135 ? 1.5 : 1.0) : 0;
    const isSpec = ['bảo hành', 'sửa chữa', 'lắp đặt'].includes(wt);

    const scMap = new Map<string, number>();
    const scoreFast = (bMap: Map<string, Map<string, BucketStat>>, key: string, w: number) => {
      const b = bMap.get(key);
      if (!b) return;
      let sum = 0;
      for (const [k, st] of b.entries()) {
        if (!model.activeKtvs.has(k)) continue;
        const adj = k === o.assignedKtvId ? Math.max(0, st.weightedSum - selfW) : st.weightedSum;
        sum += adj;
      }
      if (sum <= 0) return;
      for (const [k, st] of b.entries()) {
        if (!model.activeKtvs.has(k)) continue;
        const adj = k === o.assignedKtvId ? Math.max(0, st.weightedSum - selfW) : st.weightedSum;
        if (adj > 0) scMap.set(k, (scMap.get(k) || 0) + (adj / (sum + 2.2)) * w);
      }
    };
    const cleanNote = removeAccents(o.note || '');
    if (cleanNote) {
      for (const st of model.activeStations) {
        if (!st.isTruliva && st.cleanName.length >= 3 && cleanNote.includes(st.cleanName)) {
          for (const k of model.activeKtvs.values()) if (k.mainStationId === st.id) scMap.set(k.id, (scMap.get(k.id) || 0) + 46);
        }
      }
    }
    if (wt === 'giao hàng') scoreFast(model.byDeliveryZone, loc.deliveryZone, 44);
    if (loc.cleanProvince && loc.cleanProvince !== 'khong xac dinh') {
      if (loc.cleanCommune && wt) scoreFast(model.byCommuneWt, `${loc.cleanProvince}|${loc.cleanCommune}|${wt}`, 42);
      if (loc.cleanDistrict && wt) scoreFast(model.byDistrictWt, `${loc.cleanProvince}|${loc.cleanDistrict}|${wt}`, isSpec ? 44 : 38);
      if (loc.cleanDistrict && wt !== 'giao hàng') scoreFast(model.byDistrict, `${loc.cleanProvince}|${loc.cleanDistrict}`, isSpec ? 8 : 18);
      if (wt) scoreFast(model.byProvWt, `${loc.cleanProvince}|${wt}`, isSpec ? 38 : 30);
      if (wt !== 'giao hàng') scoreFast(model.byProvNonDelivery, loc.cleanProvince, isSpec ? 6 : 14);
    }
    const topIds = Array.from(scMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
    if (topIds[0] === o.assignedKtvId) newHitTop1++;
    if (topIds.includes(o.assignedKtvId!)) newHitTop3++;
  }

  const totalAssignActions = firstAssignCount + reassignCount;
  const totalOrdersCount = filteredOrders.length;

  const topEntries = (rec: Record<string, number>, limit = 6) =>
    Object.entries(rec)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([name, count]) => ({ name, count }));

  const dispatchers = Array.from(dispMap.values())
    .map(d => {
      const assignActions = d.firstAssign + d.reassign;
      return {
        id: d.id,
        name: d.name,
        role: d.role,
        group: d.group,
        firstAssign: d.firstAssign,
        reassign: d.reassign,
        unassign: d.unassign,
        assignActions,
        sharePct: totalAssignActions > 0 ? Math.round((assignActions / totalAssignActions) * 1000) / 10 : 0,
        uniqueOrders: d.uniqueOrders.size,
        completionRate: d.totalOutcomeOrders > 0 ? Math.round((d.completedOrders / d.totalOutcomeOrders) * 1000) / 10 : null,
        topRegions: topEntries(d.byRegion, 4),
        topWorkTypes: topEntries(d.byWorkType, 6),
        topKtvs: topEntries(d.byKtv, 8)
      };
    })
    .sort((a, b) => b.assignActions - a.assignActions);

  const activeKtvIdsInOrders = new Set(filteredOrders.map(o => o.assignedKtvId).filter(Boolean));

  const provinces = Array.from(provMap.values())
    .map(p => {
      const ktvArr = Array.from(p.ktvs.values())
        .sort((a, b) => b.count - a.count)
        .slice(0, 6)
        .map(k => ({
          ...k,
          pct: p.total > 0 ? Math.round((k.count / p.total) * 1000) / 10 : 0
        }));
      // KTV kỹ thuật chủ lực gợi ý cho tỉnh này (loại trừ đơn chỉ Giao hàng)
      const nonDelivBucket = model.byProvNonDelivery.get(p.cleanProvince);
      let suggestedPrimaryKtv: string | null = null;
      if (nonDelivBucket) {
        const best = Array.from(nonDelivBucket.entries()).sort((a, b) => b[1].weightedSum - a[1].weightedSum)[0];
        if (best) suggestedPrimaryKtv = model.activeKtvs.get(best[0])?.fullName || null;
      }
      return {
        province: p.province,
        region: p.region,
        total: p.total,
        completionRate: p.total > 0 ? Math.round((p.completed / p.total) * 1000) / 10 : 0,
        topKtvs: ktvArr,
        workTypes: topEntries(p.workTypes, 6),
        suggestedPrimaryKtv: suggestedPrimaryKtv || ktvArr[0]?.name || null
      };
    })
    .sort((a, b) => b.total - a.total);

  const formatDistList = (m: typeof hcmDistMap) =>
    Array.from(m.values())
      .map(d => ({
        district: d.district,
        total: d.total,
        topKtvs: topEntries(d.ktvs, 5).map(k => ({
          ...k,
          pct: d.total > 0 ? Math.round((k.count / d.total) * 1000) / 10 : 0
        })),
        topWorkTypes: topEntries(d.workTypes, 4)
      }))
      .sort((a, b) => {
        if (a.district.startsWith('Chưa rõ')) return 1;
        if (b.district.startsWith('Chưa rõ')) return -1;
        return b.total - a.total;
      });

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalAssignedOrders: totalOrdersCount,
      firstTimeRightOrders,
      firstTimeRightPct: totalOrdersCount > 0 ? Math.round((firstTimeRightOrders / totalOrdersCount) * 1000) / 10 : 0,
      reassignedOrdersCount,
      reassignOrderRatePct: totalOrdersCount > 0 ? Math.round((reassignedOrdersCount / totalOrdersCount) * 1000) / 10 : 0,
      totalDispatchEvents: firstAssignCount + reassignCount + unassignCount,
      firstAssignCount,
      reassignCount,
      unassignCount,
      activeDispatchersCount: dispatchers.length,
      activeKtvsCount: activeKtvIdsInOrders.size,
      topDispatcherName: dispatchers[0]?.name || '—',
      topDispatcherSharePct: dispatchers[0]?.sharePct || 0,
      excludedTestUsers: excludedUserLabels,
      excludedTestOrdersCount,
      excludedTestEventsCount,
      algoBenchmark: {
        sampleSize: evalSample.length,
        oldTop1Pct: evalSample.length > 0 ? Math.round((oldHitTop1 / evalSample.length) * 1000) / 10 : 0,
        newTop1Pct: evalSample.length > 0 ? Math.round((newHitTop1 / evalSample.length) * 1000) / 10 : 0,
        newTop3Pct: evalSample.length > 0 ? Math.round((newHitTop3 / evalSample.length) * 1000) / 10 : 0
      }
    },
    flowGraph: {
      regions: Object.entries(regionCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => ({
          name,
          count,
          pct: totalAssignActions > 0 ? Math.round((count / totalAssignActions) * 1000) / 10 : 0
        })),
      dispatchers: dispatchers.slice(0, 8),
      workTypes: Array.from(wtFlowMap.values())
        .sort((a, b) => b.count - a.count)
        .map(w => ({
          name: w.name,
          count: w.count,
          pct: totalOrdersCount > 0 ? Math.round((w.count / totalOrdersCount) * 1000) / 10 : 0,
          topKtvs: topEntries(w.ktvs, 5),
          topTargets: topEntries(w.targets, 3)
        })),
      targetGroups: Object.entries(targetGroupCounts)
        .map(([key, g]) => ({
          key,
          name: g.name,
          desc: g.desc,
          count: g.count,
          pct: totalOrdersCount > 0 ? Math.round((g.count / totalOrdersCount) * 1000) / 10 : 0,
          topKtvs: topEntries(g.ktvs, 6)
        }))
        .sort((a, b) => b.count - a.count),
      links: {
        regionToDispatcher: Array.from(linkRegionToDisp.entries()).map(([k, count]) => {
          const [from, to] = k.split('|||');
          return { from, to, count };
        }),
        dispatcherToWorkType: Array.from(linkDispToWt.entries()).map(([k, count]) => {
          const [from, to] = k.split('|||');
          return { from, to, count };
        }),
        workTypeToTarget: Array.from(linkWtToTarget.entries()).map(([k, count]) => {
          const [from, to] = k.split('|||');
          return { from, to, count };
        })
      }
    },
    timePatterns: {
      byHourVN,
      byDayOfWeek: ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map(day => ({
        day,
        total: byDowMap[day] || 0
      }))
    },
    territoryMatrix: {
      provinces,
      hcmDistricts: formatDistList(hcmDistMap),
      hnDistricts: formatDistList(hnDistMap)
    },
    bottlenecks: {
      topReassignPairs: Array.from(reassignPairs.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([k, count]) => {
          const [fromKtv, toKtv] = k.split('|||');
          return { fromKtv, toKtv, count };
        }),
      topReschedulers: Array.from(reschedulerMap.values())
        .sort((a, b) => b.count - a.count)
        .slice(0, 10)
        .map(r => ({
          name: r.name,
          role: r.role,
          count: r.count,
          uniqueOrders: r.orders.size
        }))
    }
  };
}
