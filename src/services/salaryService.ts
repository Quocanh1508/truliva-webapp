import prisma from '../config/database';
import { getSalaryConfigForMonth, resolveKtv, ResolvedKtv, SalaryConfig } from './salaryConfig';

/** "11/2026" | "2026-11" → 2026*12+11; sai định dạng → null */
export function monthKeyOf(month: string | null | undefined): number | null {
  const m = String(month || '').trim().match(/^(\d{1,2})\/(\d{4})$|^(\d{4})-(\d{1,2})$/);
  if (!m) return null;
  const mo = Number(m[1] ?? m[4]);
  return mo >= 1 && mo <= 12 ? Number(m[2] ?? m[3]) * 12 + mo : null;
}

/** Tháng (giờ VN) của một thời điểm, cùng dạng với monthKeyOf */
export function vnMonthKeyOf(d: Date): number {
  const s = d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }); // YYYY-MM-DD
  return Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7));
}

// Từ 11/2026 mỗi ca lương / đơn hoa hồng chỉ thuộc đúng 1 tháng. Tháng trước giữ cách tính cũ để khớp số đã chi.
const STRICT_MONTH_FROM = 2026 * 12 + 11;
export const isStrictMonth = (key: number | null): boolean => key !== null && key >= STRICT_MONTH_FROM;

// Từ 12/2026 ca được tính phí km trong ngày là ca có phí cao nhất; tháng trước giữ ca xa nhất để khớp số đã chi.
const MAX_FEE_PICK_FROM = 2026 * 12 + 12;

export function getRateType(workType: string | null | undefined): 'giaoHang' | 'baoHanh' | 'suaChua' | 'thayLoc' | 'lapDat' | 'giaoHangLapDat' | 'thaoLapLai' | 'other' {
  if (!workType) return 'baoHanh';
  const normalized = workType.toLowerCase().trim();
  if (normalized.includes('phí khác') || normalized.includes('phi_khac') || normalized.includes('phí bổ sung')) {
    return 'other';
  }
  if (normalized.includes('tháo máy & lắp đặt lại') || normalized.includes('tháo máy và lắp đặt lại') || normalized.includes('tháo lắp') || normalized.includes('thao_lap_lai')) {
    return 'thaoLapLai';
  }
  if (normalized.includes('giao hàng và lắp đặt') || normalized.includes('giao_hang_lap_dat') || normalized.includes('giao lắp')) {
    return 'giaoHangLapDat';
  }
  if (normalized.includes('giao hàng') || normalized.includes('giao_hang')) {
    return 'giaoHang';
  }
  if (normalized.includes('thay lọc') || normalized.includes('thay_loc') || normalized.includes('thay lõi')) {
    return 'thayLoc';
  }
  if (normalized.includes('lắp đặt') || normalized.includes('lap_dat') || normalized.includes('lắp mới') || normalized.includes('lắp lại')) {
    return 'lapDat';
  }
  if (normalized.includes('sửa chữa') || normalized.includes('sua_chua') || normalized.includes('sửa máy')) {
    return 'suaChua';
  }
  return 'baoHanh';
}

// Giá ca theo cấu hình lương của tháng (xem salaryConfig.ts)
export function calculateReportCost(
  report: any,
  ktv: ResolvedKtv,
  config: SalaryConfig,
  options?: { isEligibleForDistanceFee?: boolean }
) {
  let baseCost = 0;
  let distanceCost = 0;
  let overtimeCost = 0;
  const workType = report.workType || report.order?.workType || 'Bảo hành';
  const rateType = getRateType(workType);
  const notes = (report.notes || report.order?.note || '').toLowerCase();

  if (report.customBaseCost !== null && report.customBaseCost !== undefined) {
    baseCost = report.customBaseCost;
  } else {
    baseCost = rateType === 'other' ? 0 : ktv.rates[rateType];
    if (ktv.overtime && config.overtime.keywords.some(k => notes.includes(k))) {
      // Từ 11/2026 tiền tăng ca nằm ở cột Phí khác; tháng trước giữ gộp vào giá ca để khớp số đã chi
      if (isStrictMonth(monthKeyOf(report.month))) overtimeCost = config.overtime.amount;
      else baseCost += config.overtime.amount;
    }
  }

  const distance = report.distanceKm ?? 0;
  const threshold = rateType === 'thayLoc' || rateType === 'suaChua' ? ktv.freeKmTLSC : ktv.freeKm;
  const isEligible = options?.isEligibleForDistanceFee ?? true;
  if (isEligible && !ktv.noDistanceFee && ktv.kmRate > 0 && distance > threshold) {
    distanceCost = (distance - threshold) * ktv.kmRate;
  }

  return {
    workType,
    rateType,
    baseCost,
    distance,
    distanceCost,
    overtimeCost,
    totalCost: baseCost + distanceCost + overtimeCost
  };
}

export function getReportCostBreakdown(
  report: any,
  ktv: ResolvedKtv,
  config: SalaryConfig,
  options?: { isEligibleForDistanceFee?: boolean }
) {
  const costResult = calculateReportCost(report, ktv, config, options);
  const customCostsObj = (report.customCosts as any) || {};
  const baoHanhCost = customCostsObj.baoHanhCost !== undefined
    ? Number(customCostsObj.baoHanhCost)
    : (costResult.rateType === 'baoHanh' ? costResult.baseCost : 0);

  const suaChuaCost = customCostsObj.suaChuaCost !== undefined
    ? Number(customCostsObj.suaChuaCost)
    : (costResult.rateType === 'suaChua' ? costResult.baseCost : 0);

  const giaoHangCost = customCostsObj.giaoHangCost !== undefined
    ? Number(customCostsObj.giaoHangCost)
    : (costResult.rateType === 'giaoHang' ? costResult.baseCost : 0);

  const lapDatCost = customCostsObj.lapDatCost !== undefined
    ? Number(customCostsObj.lapDatCost)
    : (costResult.rateType === 'lapDat' ? costResult.baseCost : 0);

  const giaoLapCost = customCostsObj.giaoLapCost !== undefined
    ? Number(customCostsObj.giaoLapCost)
    : (costResult.rateType === 'giaoHangLapDat' ? costResult.baseCost : 0);

  const thayLocCost = customCostsObj.thayLocCost !== undefined
    ? Number(customCostsObj.thayLocCost)
    : (costResult.rateType === 'thayLoc' ? costResult.baseCost : 0);

  const distanceCost = customCostsObj.distanceCost !== undefined
    ? Number(customCostsObj.distanceCost)
    : costResult.distanceCost;

  const otherCost = customCostsObj.otherCost !== undefined
    ? Number(customCostsObj.otherCost)
    : (report.additionalCost || 0) + costResult.overtimeCost;

  const totalReportCost = baoHanhCost + suaChuaCost + giaoHangCost + lapDatCost + giaoLapCost + thayLocCost + distanceCost + otherCost;

  return {
    workType: costResult.workType,
    rateType: costResult.rateType,
    baseCost: costResult.baseCost,
    distance: costResult.distance,
    distanceCost,
    baoHanhCost,
    suaChuaCost,
    giaoHangCost,
    lapDatCost,
    giaoLapCost,
    thayLocCost,
    otherCost,
    totalCost: totalReportCost
  };
}

export async function computeFullSalariesForMonth(month: string) {
  const ktvs = await prisma.user.findMany({
    where: { role: 'KTV', isActive: true },
    select: {
      id: true,
      fullName: true,
      username: true,
      phoneNumber: true,
      techStation: {
        select: {
          name: true,
          mainStation: { select: { name: true } }
        }
      }
    }
  });

  const config = await getSalaryConfigForMonth(monthKeyOf(month));

  let mNum = NaN;
  let yNum = NaN;
  if (month.includes('/')) {
    const parts = month.split('/');
    mNum = Number(parts[0]);
    yNum = Number(parts[1]);
  } else if (month.includes('-')) {
    const parts = month.split('-');
    yNum = Number(parts[0]);
    mNum = Number(parts[1]);
  }

  const monthVariants = [
    month,
    !isNaN(mNum) && !isNaN(yNum) ? `${mNum}/${yNum}` : '',
    !isNaN(mNum) && !isNaN(yNum) ? `${String(mNum).padStart(2, '0')}/${yNum}` : '',
    !isNaN(mNum) && !isNaN(yNum) ? `${yNum}-${String(mNum).padStart(2, '0')}` : '',
    !isNaN(mNum) && !isNaN(yNum) ? `${yNum}-${mNum}` : ''
  ].filter(Boolean);

  const startDate = (!isNaN(mNum) && !isNaN(yNum) && mNum >= 1 && mNum <= 12)
    ? new Date(Date.UTC(yNum, mNum - 1, 1, 0, 0, 0, 0))
    : new Date(Date.UTC(2000, 0, 1));
  const endDate = (!isNaN(mNum) && !isNaN(yNum) && mNum >= 1 && mNum <= 12)
    ? new Date(Date.UTC(yNum, mNum, 0, 23, 59, 59, 999))
    : new Date(Date.UTC(2099, 11, 31, 23, 59, 59, 999));

  // Tháng strict chỉ lọc theo cột month: khung createdAt tính theo UTC nên ca nộp 0h–7h ngày 1 lọt vào cả tháng trước
  const strict = isStrictMonth(monthKeyOf(month));
  const pickByFee = (monthKeyOf(month) ?? 0) >= MAX_FEE_PICK_FROM;

  const savedRecords = await prisma.salaryRecord.findMany({
    where: { month: { in: monthVariants } }
  });
  const savedRecordsMap = new Map(savedRecords.map(r => [r.userId, r]));

  const result = [];
  for (const ktv of ktvs) {
    const reports = await prisma.serviceReport.findMany({
      where: {
        approvalStatus: 'APPROVED',
        OR: [
          { month: { in: monthVariants } },
          ...(strict ? [] : [{ createdAt: { gte: startDate, lte: endDate } }])
        ],
        AND: [
          {
            OR: [
              { ktvUserId: ktv.id },
              {
                AND: [
                  { order: { assignedKtvId: ktv.id } },
                  { ktvUser: { role: { not: 'KTV' } } }
                ]
              }
            ]
          }
        ]
      },
      include: {
        order: true,
        ktvUser: true
      },
      orderBy: { createdAt: 'asc' }
    });

    // ── NGHIỆP VỤ: 1 Đơn hàng = tối đa 1 Ca tính lương ──
    // Nếu một đơn hàng có nhiều báo cáo nghiệm thu APPROVED (ví dụ KTV nộp đợt 1 rồi đợt 2 nộp bổ sung trên cùng đơn),
    // chỉ lấy 1 báo cáo mới nhất làm ca nghiệm thu chính thức của đơn đó.
    // Các báo cáo đơn lẻ không gắn orderId (orderId === null) vẫn được giữ nguyên đầy đủ.
    const orderReportsMap = new Map<string, any>();
    const adHocReports: any[] = [];
    for (const report of reports) {
      if (report.orderId) {
        // Do reports được sắp xếp createdAt: 'asc', báo cáo nộp sau sẽ ghi đè báo cáo nộp trước -> lấy báo cáo mới nhất
        orderReportsMap.set(report.orderId, report);
      } else {
        adHocReports.push(report);
      }
    }
    const finalReports = [...orderReportsMap.values(), ...adHocReports].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );

    const resolved = resolveKtv(config, ktv.id);
    const stationProvince = resolved.station?.name;

    // Tất cả KTV: Mỗi ngày chỉ lấy 1 ca để tính phí khoảng cách (từ 12/2026: ca có phí cao nhất, trước đó: ca xa nhất)
    // (Phương án A - áp dụng toàn bộ KTV, không phân biệt chính thức hay ngoài trạm)
    const eligibleDistanceReportIds = new Set<string>();
    const reportsByDay = new Map<string, any[]>();
    for (const r of finalReports) {
      const dayKey = r.createdAt ? new Date(r.createdAt).toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }) : 'no-date';
      if (!reportsByDay.has(dayKey)) {
        reportsByDay.set(dayKey, []);
      }
      reportsByDay.get(dayKey)!.push(r);
    }

    for (const [_dayKey, dayReports] of reportsByDay.entries()) {
      let maxScore = -1;
      let maxReportId: string | null = null;
      for (const r of dayReports) {
        const score = pickByFee ? calculateReportCost(r, resolved, config).distanceCost : r.distanceKm ?? 0;
        if (score > maxScore) {
          maxScore = score;
          maxReportId = r.id;
        }
      }
      if (maxReportId) {
        eligibleDistanceReportIds.add(maxReportId);
      }
    }

    let calculatedCost = 0;
    const reportsDetail = [];

    for (const report of finalReports) {
      const isEligibleForDistance = !config.distance.oncePerDay || eligibleDistanceReportIds.has(report.id);

      const breakdown = getReportCostBreakdown(report, resolved, config, {
        isEligibleForDistanceFee: isEligibleForDistance
      });
      const isSunday = new Date(report.createdAt).getDay() === 0;

      calculatedCost += breakdown.totalCost;

      reportsDetail.push({
        reportId: report.id,
        orderId: report.orderId,
        pancakeOrderId: report.order?.pancakeOrderId,
        customerName: report.customerName,
        customerPhone: report.customerPhone || report.order?.billPhoneNumber || '',
        province: report.province || '',
        address: report.address || '',
        orderNote: report.order?.note || null,
        reportNote: report.notes || null,
        workType: breakdown.workType,
        serviceType: report.serviceType || report.order?.serviceType || null,
        isSunday,
        baseCost: breakdown.baseCost,
        distance: breakdown.distance,
        distanceCost: breakdown.distanceCost,
        baoHanhCost: breakdown.baoHanhCost,
        suaChuaCost: breakdown.suaChuaCost,
        giaoHangCost: breakdown.giaoHangCost,
        lapDatCost: breakdown.lapDatCost,
        giaoLapCost: breakdown.giaoLapCost,
        thayLocCost: breakdown.thayLocCost,
        otherCost: breakdown.otherCost,
        customBaseCost: report.customBaseCost,
        customCosts: report.customCosts,
        totalCost: breakdown.totalCost,
        createdAt: report.createdAt,
        products: (() => {
          let prods: string[] = [];
          if (Array.isArray(report.products) && report.products.length > 0) {
            prods = report.products.map((p: any) => (typeof p === 'string' ? p : (p?.name || p?.productName || ''))).filter(Boolean);
          }
          if (prods.length === 0 && report.order?.items && Array.isArray(report.order.items)) {
            prods = (report.order.items as any[])
              .map((it: any) => it?.productName || it?.name || it?.title || '')
              .filter(Boolean);
          }
          return Array.from(new Set(prods));
        })()
      });
    }

    const savedRecord = savedRecordsMap.get(ktv.id);
    const adjustedCost = savedRecord ? savedRecord.adjustedCost : calculatedCost;
    const adjustmentNote = savedRecord ? savedRecord.adjustmentNote : null;

    result.push({
      userId: ktv.id,
      fullName: ktv.fullName,
      username: ktv.username,
      phoneNumber: ktv.phoneNumber,
      province: stationProvince || ktv.techStation?.name || 'Chưa cập nhật',
      stationName: ktv.techStation?.name || stationProvince || 'Không có',
      mainStationName: ktv.techStation?.mainStation?.name || 'Không có',
      casesCount: finalReports.length,
      isStationPaid: Boolean(resolved.station),
      calculatedCost,
      adjustedCost,
      adjustmentNote,
      cases: reportsDetail
    });
  }
  return result;
}
