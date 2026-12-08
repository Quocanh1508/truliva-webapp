import prisma from '../config/database';
import logger from '../utils/logger';
import axios from 'axios';
import { broadcastEvent } from './websocketService';
import { isSandboxEnvironment, logSandboxBlockedAction } from '../utils/sandboxGuard';
import { PANCAKE_API_BASE } from '../config/pancake';
import { normalizeProvince } from '../utils/provinces';

/**
 * Xử lý event "orders" từ Pancake webhook.
 * 
 * Bóc tách thông tin đơn hàng từ raw payload:
 *   1. Upsert Customer (nếu có thông tin khách)
 *   2. Upsert Order
 *   3. Thay thế OrderItems (xóa cũ, tạo mới)
 *   4. Đánh dấu WebhookRawEvent = PROCESSED
 */
const orderLocks = new Map<string, Promise<void>>();

export async function processOrderEvent(rawEventId: string | null, payload: any): Promise<void> {
  const systemId = payload.system_id;

  if (!systemId) {
    logger.warn('Order event missing system_id, skipping', { rawEventId });
    if (rawEventId) {
      await markProcessed(rawEventId);
    }
    return;
  }

  // ── MUTEX LOCK TO PREVENT CONCURRENT SYNC/WEBHOOK RACE CONDITIONS ──
  const lockKey = String(systemId);
  while (orderLocks.has(lockKey)) {
    await orderLocks.get(lockKey);
  }

  let resolveLock: () => void = () => {};
  const lockPromise = new Promise<void>((resolve) => {
    resolveLock = resolve;
  });
  orderLocks.set(lockKey, lockPromise);

  try {

    // ══════════════════════════════════════
    // 1. Upsert Customer từ thông tin đơn hàng
    // ══════════════════════════════════════
    let customerId: string | null = null;
    const shippingAddr = payload.shipping_address || {};
    const billPhone = payload.bill_phone_number || shippingAddr.phone_number || null;
    const billName = payload.bill_full_name || shippingAddr.full_name || null;

    if (billPhone) {
      // Dùng SĐT làm key tìm khách (vì Pancake không luôn gửi customer ID trong order event)
      const existingCustomer = await prisma.customer.findFirst({
        where: { phoneNumber: billPhone },
      });

      if (existingCustomer) {
        customerId = existingCustomer.id;

        const updateCustData: any = {};
        // Cập nhật tên nếu trước đó bị che (Shopee che tên)
        if (billName && !existingCustomer.fullName.includes('*')) {
          // Không ghi đè tên đã rõ bằng tên bị che
        } else if (billName && !billName.includes('*')) {
          updateCustData.fullName = billName;
        }
        if (!existingCustomer.provinceName && shippingAddr.province_name) {
          updateCustData.provinceName = normalizeProvince(shippingAddr.province_name) || shippingAddr.province_name;
        }
        if (Object.keys(updateCustData).length > 0) {
          await prisma.customer.update({
            where: { id: existingCustomer.id },
            data: updateCustData,
          });
        }
      } else {
        // Tạo customer mới từ thông tin đơn hàng
        const normProv = shippingAddr.province_name ? (normalizeProvince(shippingAddr.province_name) || shippingAddr.province_name) : null;
        const newCustomer = await prisma.customer.create({
          data: {
            fullName: billName || 'Không rõ',
            phoneNumber: billPhone,
            address: shippingAddr.address || null,
            fullAddress: shippingAddr.full_address || null,
            provinceId: shippingAddr.province_id || null,
            districtId: shippingAddr.district_id || null,
            communeId: shippingAddr.commune_id || null,
            provinceName: normProv,
            districtName: shippingAddr.district_name || null,
            communeName: shippingAddr.commune_name || shippingAddr.commnue_name || null,
            source: payload.order_sources_name || null,
          },
        });
        customerId = newCustomer.id;
      }
    }

    // ══════════════════════════════════════
    // 2. Upsert Order
    // ══════════════════════════════════════

    // Parse status code từ status hoặc status_history
    let statusCode: number | null = null;
    if (typeof payload.status === 'number') {
      statusCode = payload.status;
    } else if (payload.status_history && payload.status_history.length > 0) {
      const lastStatus = payload.status_history[payload.status_history.length - 1];
      statusCode = lastStatus.status ?? null;
    }

    // Parse dates (Pancake POS returns UTC times without timezone designation, causing them to be parsed as local time)
    const parsePancakeDate = (dateStr: string | null | undefined): Date | null => {
      if (!dateStr) return null;
      let normalized = String(dateStr).trim();
      
      // 1. Replace space with 'T' if present
      if (!normalized.includes('T')) {
        normalized = normalized.replace(' ', 'T');
      }
      
      // 2. If it contains a dot (milliseconds), let's normalize the milliseconds to exactly 3 digits
      const dotIndex = normalized.indexOf('.');
      if (dotIndex !== -1) {
        // Find where timezone starts
        let tzStart = normalized.length;
        for (let i = dotIndex + 1; i < normalized.length; i++) {
          const char = normalized[i];
          if (char === 'Z' || char === '+' || char === '-') {
            tzStart = i;
            break;
          }
        }
        const msPart = normalized.substring(dotIndex + 1, tzStart);
        const msNormalized = msPart.substring(0, 3).padEnd(3, '0');
        const tzPart = tzStart < normalized.length ? normalized.substring(tzStart) : 'Z';
        normalized = normalized.substring(0, dotIndex + 1) + msNormalized + tzPart;
      } else {
        if (!normalized.includes('Z') && !normalized.includes('+') && !normalized.includes('-')) {
          normalized = normalized + 'Z';
        }
      }
      const d = new Date(normalized);
      return isNaN(d.getTime()) ? new Date(dateStr) : d;
    };

    const pancakeCreatedAt = parsePancakeDate(payload.inserted_at);
    const pancakeUpdatedAt = parsePancakeDate(payload.updated_at);

    // ══════════════════════════════════════
    // Auto map adminStatus
    // ══════════════════════════════════════
    const existingOrder = await prisma.order.findUnique({
      where: { pancakeOrderId: systemId },
      select: {
        id: true,
        adminStatus: true,
        assignedKtvId: true,
        warehouseId: true,
        warehouseInfo: true,
        workType: true,
        checkoutLink: true,
        billFullName: true,
        billPhoneNumber: true,
        customerId: true,
        shippingAddress: true,
        rawData: true,
        pancakeUpdatedAt: true,
        items: {
          select: {
            productName: true,
            quantity: true
          }
        },
        serviceReports: {
          select: {
            id: true,
            approvalStatus: true
          }
        }
      }
    });

    // Snapshot cũ hơn bản đã lưu (webhook tới trễ sau lượt quét / webhook mới hơn) → bỏ qua, không ghi đè trạng thái mới hơn
    if (existingOrder?.pancakeUpdatedAt && pancakeUpdatedAt && pancakeUpdatedAt.getTime() < existingOrder.pancakeUpdatedAt.getTime()) {
      logger.info('Skipped stale Pancake order snapshot', {
        rawEventId,
        pancakeOrderId: systemId,
        payloadUpdatedAt: pancakeUpdatedAt.toISOString(),
        storedUpdatedAt: existingOrder.pancakeUpdatedAt.toISOString(),
      });
      if (rawEventId) await markProcessed(rawEventId);
      return;
    }

    let newAdminStatus = existingOrder?.adminStatus || (existingOrder?.assignedKtvId ? 'đang thực hiện' : 'chờ xử lý');
    const pStatus = (payload.status_name || '').toLowerCase();
    const statusId = typeof payload.status === 'number' ? payload.status : statusCode;

    // ══════════════════════════════════════
    // Mapping Pancake POS Status → adminStatus
    // ══════════════════════════════════════
    // Ref: "Mapping status - Truliva webapp.xlsx"
    //
    // Pancake statusId reference:
    //   0 = Mới (Nháp)        → Không gửi ticket (lọc bởi statusCode=0)
    //   1 = Đã xác nhận       → chờ xử lý
    //   2 = Đã gửi hàng       → chờ xử lý (khi phân bổ KTV → đang thực hiện)
    //   3 = Đã nhận            → hoàn thành
    //   4 = Đang hoàn          → đang hoàn
    //   5 = Đã hoàn            → đã hoàn
    //   6 = Đã hủy             → hủy đơn
    //  16 = Đã thu tiền        → hoàn thành
    //
    // Các trạng thái khác khớp bằng status_name:
    //   Đang đổi, Đã đổi, Hoàn một phần, Xóa gần đây, Chờ hàng, Đang đóng hàng, Chờ chuyển hàng

    // 1. Trạng thái Hoàn/Đổi hàng (tách riêng, KHÔNG gộp vào hủy đơn)
    const isReturning =
      statusId === 4 ||
      pStatus.includes('đang hoàn') ||
      pStatus.includes('returning');

    const isReturned =
      statusId === 5 ||
      pStatus.includes('đã hoàn') ||
      pStatus.includes('returned');

    const isExchanging =
      pStatus.includes('đang đổi') ||
      pStatus.includes('exchanging');

    const isExchanged =
      pStatus.includes('đã đổi') ||
      pStatus.includes('exchanged');

    const isPartialReturn =
      statusId === 15 ||
      pStatus.includes('hoàn một phần') ||
      pStatus.includes('part_returned') ||
      pStatus.includes('partially_returned');

    // 2. Trạng thái Hủy đơn (chỉ Đã hủy + Xóa gần đây)
    const isCancelled =
      Number(statusId) === 6 ||
      pStatus === 'canceled' ||
      pStatus === 'cancelled' ||
      pStatus.includes('cancel') ||
      pStatus.includes('đã hủy') ||
      pStatus.includes('xóa gần đây');

    // 3. Trạng thái Hoàn thành (Đã nhận, Đã thu tiền)
    const isCompleted =
      statusId === 3 ||
      statusId === 16 ||
      pStatus === 'delivered' ||
      pStatus === 'done' ||
      pStatus === 'received' ||
      pStatus === 'received_money' ||
      pStatus.includes('hoàn thành') ||
      pStatus.includes('đã nhận') ||
      pStatus.includes('thu tiền');

    // Áp dụng mapping theo thứ tự ưu tiên
    if (isCancelled) {
      newAdminStatus = 'hủy đơn';
    } else if (isPartialReturn) {
      const isAssignedKtv = Boolean(existingOrder?.assignedKtvId);
      const hasReport = existingOrder?.serviceReports && existingOrder.serviceReports.some(r => r.approvalStatus !== 'REJECTED');

      // NGHIỆP VỤ ĐƠN HOÀN MỘT PHẦN:
      // 1. Nếu đơn ĐÃ phân công KTV và KTV ĐÃ nộp báo cáo nghiệm thu (hoặc đơn đã hoàn thành trước đó):
      //    Thực tế KTV đã hoàn thành lắp máy (khách chỉ trả lại lõi lọc/quà tặng).
      //    Bảo tồn trạng thái 'hoàn thành' trên Truliva App để KTV an tâm, ghi nhận 100% công lắp đặt.
      // 2. Nếu đơn chưa có KTV (khách tự lắp, đại lý ngoài, đơn Ecom chưa gán KTV) HOẶC KTV chưa nộp báo cáo:
      //    Ghi nhận đúng 'hoàn một phần' để Admin/Điều phối/Kế toán theo dõi kho và đối soát tiền hàng.
      if (isAssignedKtv && hasReport) {
        newAdminStatus = 'hoàn thành';
        logger.info('Preserved hoàn thành status for order with approved report despite POS partial return', {
          pancakeOrderId: systemId,
          assignedKtvId: existingOrder?.assignedKtvId
        });
      } else {
        newAdminStatus = 'hoàn một phần';
      }
    } else if (isReturning) {
      newAdminStatus = 'đang hoàn';
    } else if (isReturned) {
      newAdminStatus = 'đã hoàn';
    } else if (isExchanging) {
      newAdminStatus = 'đang đổi';
    } else if (isExchanged) {
      newAdminStatus = 'đã đổi';
    } else if (isCompleted) {
      const isAssignedKtv = Boolean(existingOrder?.assignedKtvId);
      const hasReport = existingOrder?.serviceReports && existingOrder.serviceReports.some(r => r.approvalStatus !== 'REJECTED');

      // 1. Nếu là đơn kỹ thuật ĐÃ phân công KTV: Bắt buộc phải có báo cáo nghiệm thu
      if (isAssignedKtv && !hasReport) {
        newAdminStatus = 'đang thực hiện';
      } else {
        // 2. Đơn Ecom, đơn không có KTV, hoặc đơn đã có báo cáo nghiệm thu: Chuyển sang 'hoàn thành'
        if (newAdminStatus !== 'hủy đơn') {
          newAdminStatus = 'hoàn thành';
        }
      }
    } else if (existingOrder?.assignedKtvId && (!newAdminStatus || newAdminStatus === 'chờ xử lý')) {
      // Đơn đã phân công KTV thì duy trì 'đang thực hiện'
      newAdminStatus = 'đang thực hiện';
    }

    const isWarrantyOrder = (existingOrder?.workType || '').toLowerCase() === 'bảo hành';

    const orderData: any = {
      customerId,
      statusCode,
      statusName: payload.status_name || null,
      totalPrice: isWarrantyOrder ? 0 : (payload.total_price ?? null),
      shippingFee: payload.shipping_fee ?? null,
      totalDiscount: payload.total_discount ?? null,
      totalQuantity: payload.total_quantity ?? null,
      moneyToCollect: isWarrantyOrder ? 0 : (payload.money_to_collect ?? null),
      orderSource: (() => {
        const srcName = payload.order_sources_name || null;
        if (srcName && srcName.toLowerCase().includes('tiktok')) {
          // TikTok Shop (eCom): page_id starts with "tts_" → giữ nguyên "Tiktok"
          // TikTok DTC: page_id starts with "ttm_" hoặc page name là "Truliva Việt Nam" → chuyển thành "DTC"
          const pageId = payload.page_id || '';
          const pageName = (payload.page?.name || '').toLowerCase();
          if (typeof pageId === 'string' && pageId.startsWith('tts_')) {
            return srcName; // TikTok Shop eCom → giữ "Tiktok"
          }
          if ((typeof pageId === 'string' && pageId.startsWith('ttm_')) || pageName.includes('truliva vi')) {
            return 'DTC'; // TikTok DTC → đổi thành DTC
          }
          return srcName; // Fallback: giữ nguyên
        }
        return srcName;
      })(),
      orderSourceId: payload.marketplace_id ? String(payload.marketplace_id) : null,
      orderLink: payload.order_link || null,
      checkoutLink: payload.payment_link || (payload.tracking_link
        ? (payload.tracking_link.includes('/tracking?')
            ? payload.tracking_link.replace('/tracking?', '/payment?')
            : payload.tracking_link)
        : null) || (existingOrder?.checkoutLink ?? null),
      shippingAddress: (() => {
        if (!payload.shipping_address) return null;
        const sa = { ...payload.shipping_address };
        if (sa.province_name) {
          sa.province_name = normalizeProvince(sa.province_name) || sa.province_name;
        }
        if (sa.province) {
          sa.province = normalizeProvince(sa.province) || sa.province;
        }
        return sa;
      })(),
      warehouseInfo: payload.warehouse_info || null,
      warehouseId: payload.warehouse_id ? String(payload.warehouse_id) : null,
      billFullName: billName,
      billPhoneNumber: billPhone,
      note: payload.note || null,
      partnerFee: payload.partner_fee ?? null,
      feeMarketplace: payload.fee_marketplace ?? null,
      pancakeCreatedAt,
      pancakeUpdatedAt,
      adminStatus: newAdminStatus, // mapped status
      rawData: payload,
    };

    // ── Bảo vệ thông tin khách hàng đã được ghi đè thủ công (Ecom Masked Customer Override Protection) ──
    // Tránh trường hợp Pancake POS đồng bộ lại đơn sàn TMĐT mang dữ liệu che dấu '*' ghi đè lên dữ liệu thật user đã nhập.
    if (existingOrder) {
      const existingSa = (existingOrder.shippingAddress || {}) as Record<string, any>;
      const incomingSa = (orderData.shippingAddress || {}) as Record<string, any>;
      const isManuallyOverridden = existingSa.manualCustomerOverride === true;

      const existingNameClean = Boolean(existingOrder.billFullName && !existingOrder.billFullName.includes('*'));
      const incomingNameMasked = !orderData.billFullName || String(orderData.billFullName).includes('*');
      if ((isManuallyOverridden || existingNameClean) && incomingNameMasked) {
        orderData.billFullName = existingOrder.billFullName;
      }

      const existingPhoneClean = Boolean(existingOrder.billPhoneNumber && !existingOrder.billPhoneNumber.includes('*'));
      const incomingPhoneMasked = !orderData.billPhoneNumber || String(orderData.billPhoneNumber).includes('*');
      if ((isManuallyOverridden || existingPhoneClean) && incomingPhoneMasked) {
        orderData.billPhoneNumber = existingOrder.billPhoneNumber;
        if (existingOrder.customerId) {
          orderData.customerId = existingOrder.customerId;
        }
      }

      const existingAddrClean = Boolean(
        existingSa.full_address && !String(existingSa.full_address).includes('*')
      );
      const incomingAddrMasked =
        !incomingSa.full_address ||
        String(incomingSa.full_address).includes('*') ||
        String(incomingSa.address || '').includes('*');
      if ((isManuallyOverridden || existingAddrClean) && incomingAddrMasked && existingOrder.shippingAddress) {
        orderData.shippingAddress = existingOrder.shippingAddress;
      }
    }

    // Đồng bộ kho hàng từ Pancake POS và bảo tồn khi payload không chứa warehouse_id
    if (!payload.warehouse_id && existingOrder && existingOrder.warehouseId) {
      // Webhook không chứa trường warehouse_id -> Giữ nguyên kho đã có trên Truliva để tránh bị mất
      orderData.warehouseId = existingOrder.warehouseId;
      orderData.warehouseInfo = existingOrder.warehouseInfo;
      logger.info('Preserved Truliva assigned warehouse because Pancake payload had no warehouse_id', {
        pancakeOrderId: systemId,
        trulivaWarehouseId: existingOrder.warehouseId
      });
    } else if (payload.warehouse_id && existingOrder && existingOrder.warehouseId && String(payload.warehouse_id) !== existingOrder.warehouseId) {
      // Kho trên snapshot POS khác kho đang lưu trên Truliva. Phân biệt 3 trường hợp:
      //  (a) Snapshot cũ (updated_at cũ hơn bản đã xử lý) -> bỏ qua, giữ kho Truliva.
      //  (b) POS CHƯA áp dụng lệnh đổi kho từ Truliva (PATCH lỗi / đang chạy / webhook đến trễ):
      //      kho POS ở snapshot trước == kho POS ở snapshot này, và khác kho Truliva -> giữ kho Truliva,
      //      đánh dấu FAILED để retry scheduler đẩy lại kho sang POS.
      //  (c) Người dùng thực sự đổi kho trên POS -> nhận kho mới và GHI LỊCH SỬ thay đổi.
      const incomingWhId = String(payload.warehouse_id);
      const prevPosWhIdRaw = (existingOrder.rawData as any)?.warehouse_id;
      const prevPosWhId = prevPosWhIdRaw !== undefined && prevPosWhIdRaw !== null && prevPosWhIdRaw !== '' ? String(prevPosWhIdRaw) : null;

      const isStaleSnapshot = Boolean(
        pancakeUpdatedAt && existingOrder.pancakeUpdatedAt &&
        pancakeUpdatedAt.getTime() < existingOrder.pancakeUpdatedAt.getTime()
      );
      const isPosNotYetSynced = Boolean(
        prevPosWhId && prevPosWhId !== existingOrder.warehouseId && incomingWhId === prevPosWhId
      );

      if (isStaleSnapshot || isPosNotYetSynced) {
        orderData.warehouseId = existingOrder.warehouseId;
        orderData.warehouseInfo = existingOrder.warehouseInfo;
        if (isPosNotYetSynced) {
          orderData.pancakeSyncStatus = 'FAILED';
        }
        logger.warn('Kept Truliva assigned warehouse: Pancake snapshot is stale or POS has not applied Truliva warehouse change yet', {
          pancakeOrderId: systemId,
          trulivaWarehouseId: existingOrder.warehouseId,
          posWarehouseId: incomingWhId,
          prevPosWarehouseId: prevPosWhId,
          isStaleSnapshot,
          isPosNotYetSynced
        });
      } else {
        // Người dùng đã đổi kho trên Pancake POS -> Cập nhật kho mới vào Truliva App và ghi lịch sử
        logger.info('Updated warehouse from Pancake POS change', {
          pancakeOrderId: systemId,
          oldWarehouseId: existingOrder.warehouseId,
          newWarehouseId: incomingWhId
        });
        try {
          await prisma.auditLog.create({
            data: {
              entityType: 'Order',
              entityId: existingOrder.id,
              action: 'updated',
              changes: [
                { field: 'warehouseId', from: existingOrder.warehouseId, to: incomingWhId },
                { field: 'warehouseInfo', from: existingOrder.warehouseInfo as any, to: orderData.warehouseInfo }
              ],
              userId: 'system',
              userName: 'Đồng bộ Pancake POS'
            }
          });
        } catch (auditErr: any) {
          logger.warn('Failed to write audit log for POS warehouse change', { pancakeOrderId: systemId, error: auditErr.message });
        }
      }
    }

    // ══════════════════════════════════════
    // Kiểm tra và xử lý trùng lặp đơn Ecom cùng mã gốc
    // ══════════════════════════════════════
    const originalPosId = payload.id || (payload.rawData as any)?.id;
    let duplicateOrder: any = null;
    if (originalPosId) {
      duplicateOrder = await prisma.order.findFirst({
        where: {
          rawData: {
            path: ['id'],
            equals: originalPosId
          },
          pancakeOrderId: {
            not: systemId
          }
        }
      });
    }

    if (duplicateOrder) {
      if (systemId > duplicateOrder.pancakeOrderId) {
        // Đơn mới hơn -> Thừa kế các thông tin nghiệp vụ đặc thù của Truliva từ đơn cũ sang đơn mới
        orderData.assignedKtvId = orderData.assignedKtvId || duplicateOrder.assignedKtvId;
        orderData.mainStationId = orderData.mainStationId || duplicateOrder.mainStationId;
        orderData.techStationId = orderData.techStationId || duplicateOrder.techStationId;
        orderData.workType = orderData.workType || duplicateOrder.workType;
        orderData.serviceType = orderData.serviceType || duplicateOrder.serviceType;
        orderData.appointmentTime = orderData.appointmentTime || duplicateOrder.appointmentTime;
        orderData.rescheduleReason = orderData.rescheduleReason || duplicateOrder.rescheduleReason;
        orderData.cancelReason = orderData.cancelReason || duplicateOrder.cancelReason;
        orderData.ktvCalledAt = orderData.ktvCalledAt || duplicateOrder.ktvCalledAt;
        orderData.warehouseId = orderData.warehouseId || duplicateOrder.warehouseId;
        orderData.warehouseInfo = orderData.warehouseInfo || duplicateOrder.warehouseInfo;

        const returnStatuses = ['đang hoàn', 'đã hoàn', 'hoàn một phần', 'đang đổi', 'đã đổi'];
        if (!returnStatuses.includes(newAdminStatus)) {
          orderData.adminStatus = duplicateOrder.adminStatus || newAdminStatus;
        }
      } else {
        // Đơn mới cũ hơn đơn đang có trong DB -> Bỏ qua không xử lý đè lên bản ghi mới hơn
        logger.info('Bypassed processing older duplicate Ecom webhook event', {
          systemId,
          existingNewerPancakeId: duplicateOrder.pancakeOrderId,
          originalPosId
        });
        if (rawEventId) {
          await markProcessed(rawEventId);
        }
        return;
      }
    }

    const orderSource = (payload.order_sources_name || '').toLowerCase();
    const isTiktokEcom = orderSource.includes('tiktok') && typeof payload.page_id === 'string' && payload.page_id.startsWith('tts_');
    const isEcom = orderSource.includes('shopee') || orderSource.includes('lazada') || isTiktokEcom || orderSource.includes('tiki');
    const defaultAppointmentTime = isEcom
      ? null
      : pancakeCreatedAt
        ? new Date(pancakeCreatedAt.getTime() + 2 * 60 * 60 * 1000)
        : new Date(Date.now() + 2 * 60 * 60 * 1000);

    const order = await prisma.order.upsert({
      where: { pancakeOrderId: systemId },
      create: {
        pancakeOrderId: systemId,
        appointmentTime: defaultAppointmentTime,
        ...orderData,
      },
      update: orderData,
    });

    // Nếu phát hiện trùng lặp và đơn mới hơn được lưu thành công, tiến hành dọn dẹp đơn cũ
    if (duplicateOrder && systemId > duplicateOrder.pancakeOrderId) {
      // 1. Chuyển toàn bộ ServiceReport từ đơn cũ sang đơn mới
      await prisma.serviceReport.updateMany({
        where: { orderId: duplicateOrder.id },
        data: { orderId: order.id }
      });

      // 2. Xóa đơn cũ (Cascade delete sẽ tự động xóa OrderItem của đơn cũ)
      await prisma.order.delete({
        where: { id: duplicateOrder.id }
      });

      logger.info('Merged duplicate Ecom order, transferred reports and deleted old order', {
        oldPancakeId: duplicateOrder.pancakeOrderId,
        newPancakeId: systemId,
        oldUuid: duplicateOrder.id,
        newUuid: order.id
      });
    }

    // ══════════════════════════════════════
    // 3. Xử lý Order Items (Có gộp trùng sản phẩm để tránh chia nhỏ dòng)
    // ══════════════════════════════════════
    const items = payload.items || payload.order_items || [];

    if (items.length > 0) {
      // Nhóm các items cùng sản phẩm (trùng SKU hoặc trùng tên sản phẩm)
      const groupedItemsMap = new Map<string, any>();
      for (const item of items) {
        const name = item.product_name || item.name || item.variation_info?.name || item.variations?.name || 'Sản phẩm không tên';
        const sku = item.sku || item.product_sku || item.variation_info?.display_id || '';
        const key = sku ? `sku:${sku}` : `name:${name}`;

        if (groupedItemsMap.has(key)) {
          const existing = groupedItemsMap.get(key);
          existing.quantity += (item.quantity ?? 1);
          existing.discount += (item.discount ?? 0);
        } else {
          groupedItemsMap.set(key, {
            orderId: order.id,
            productName: name,
            sku: sku || null,
            quantity: item.quantity ?? 1,
            price: isWarrantyOrder ? 0 : (item.variation_info?.retail_price ?? item.variation_info?.exact_price ?? item.price ?? item.product_price ?? null),
            discount: item.discount ?? 0,
            variationInfo: item.variation_info || item.variations || null,
            rawData: item,
          });
        }
      }

      const newItemsData = Array.from(groupedItemsMap.values());

      // Xóa items cũ rồi tạo mới (đảm bảo đồng bộ)
      await prisma.orderItem.deleteMany({
        where: { orderId: order.id },
      });

      await prisma.orderItem.createMany({
        data: newItemsData,
      });
    }

    // [RULE 7 - ZERO HARD-DELETE POLICY] Khi đơn hàng bị hủy, tuyệt đối không xóa báo cáo kỹ thuật (chứng từ nghiệm thu).
    if (newAdminStatus === 'hủy đơn') {
      await prisma.serviceReport.updateMany({
        where: { orderId: order.id, approvalStatus: { not: 'APPROVED' } },
        data: { approvalStatus: 'REJECTED' }
      });
      logger.info(`Preserved service reports for cancelled order under Zero Hard-Delete Policy`, {
        orderId: order.id,
        pancakeOrderId: systemId
      });
    }

    // ══════════════════════════════════════
    // 4. Đánh dấu raw event đã xử lý
    // ══════════════════════════════════════
    if (rawEventId) {
      await markProcessed(rawEventId);
    }

    logger.info('Order processed successfully', {
      rawEventId,
      pancakeOrderId: systemId,
      statusName: payload.status_name,
      totalPrice: payload.total_price,
      itemCount: items.length,
    });

    broadcastEvent('ORDER_UPDATED', { orderId: order.id, pancakeOrderId: order.pancakeOrderId });

  } catch (error: any) {
    logger.error('Failed to process order event', {
      rawEventId,
      error: error.message,
      stack: error.stack,
    });

    if (rawEventId) {
      await markFailed(rawEventId, error.message);
    }
  } finally {
    orderLocks.delete(lockKey);
    resolveLock();
  }
}

// ── Helpers ──
async function markProcessed(rawEventId: string) {
  await prisma.webhookRawEvent.update({
    where: { id: rawEventId },
    data: { status: 'PROCESSED' },
  });
}

async function markFailed(rawEventId: string, errorLog: string) {
  await prisma.webhookRawEvent.update({
    where: { id: rawEventId },
    data: { status: 'FAILED', errorLog: errorLog.substring(0, 1000) },
  });
}

/**
 * Đồng bộ trạng thái đơn hàng sang Pancake POS API.
 * Trả về chuỗi trạng thái đồng bộ: 'SUCCESS' hoặc ném ra lỗi nếu thất bại.
 */
export async function syncOrderStatusToPancake(pancakeOrderId: number, adminStatus: string): Promise<string> {
  // ═══ CHỐT CHẶN SANDBOX: TUYỆT ĐỐI KHÔNG GHI SANG PANCAKE POS KHI ĐANG Ở MÔI TRƯỜNG SANDBOX ═══
  if (isSandboxEnvironment()) {
    logSandboxBlockedAction('syncOrderStatusToPancake', { pancakeOrderId, adminStatus });
    return 'SUCCESS';
  }

  if (pancakeOrderId < 0) {
    logger.info('Bypassed syncing status change to Pancake POS: manual order', { pancakeOrderId });
    return 'SUCCESS';
  }

  // ═══ CHỐT CHẶN ĐƠN HOÀN MỘT PHẦN ═══
  // Nếu đơn hàng gốc trên hệ thống đang là 'hoàn một phần' hoặc trên POS là status 15 / 'hoàn một phần':
  // TUYỆT ĐỐI KHÔNG đồng bộ 'hoàn thành' (status 3 - Đã nhận) đè lên Pancake POS
  // để bảo tồn trạng thái 'hoàn một phần' phục vụ kế toán trừ tiền và nhập kho linh kiện trên POS.
  if (adminStatus === 'hoàn thành') {
    try {
      const existing = await prisma.order.findUnique({
        where: { pancakeOrderId },
        select: { statusCode: true, statusName: true, adminStatus: true }
      });
      const isPosPartialReturn =
        existing?.statusCode === 15 ||
        (existing?.statusName || '').toLowerCase().includes('hoàn một phần') ||
        existing?.adminStatus === 'hoàn một phần';

      if (isPosPartialReturn) {
        logger.info('Bypassed syncing hoàn thành to Pancake POS because order is a partial return on POS', {
          pancakeOrderId,
          statusCode: existing?.statusCode,
          statusName: existing?.statusName,
          adminStatus: existing?.adminStatus
        });
        return 'SUCCESS';
      }

      // POS đã ở trạng thái hoàn thành (3 Đã nhận / 16 Đã thu tiền): không đẩy lại 3, tránh kéo "Đã thu tiền" về "Đã nhận".
      if (existing?.statusCode === 3 || existing?.statusCode === 16) {
        logger.info('Bypassed syncing hoàn thành to Pancake POS: POS order already completed', {
          pancakeOrderId,
          statusCode: existing.statusCode
        });
        return 'SUCCESS';
      }
    } catch (checkErr: any) {
      logger.warn('Failed to check existing order status before syncing to Pancake', { pancakeOrderId, error: checkErr.message });
    }
  }

  const apiKey = process.env.PANCAKE_API_KEY;
  const shopId = '1635300067';
  if (!apiKey) {
    throw new Error('Thiếu cấu hình PANCAKE_API_KEY trên máy chủ.');
  }

  let statusIdToSync: number | null = null;
  if (adminStatus === 'hoàn thành') {
    statusIdToSync = 3; // Đã nhận
  } else if (adminStatus === 'hủy đơn') {
    statusIdToSync = 6; // Đã hủy
  } else if (adminStatus === 'chờ xử lý') {
    statusIdToSync = 1; // Đã xác nhận
  }

  if (statusIdToSync === null) {
    logger.info('Bypassed syncing status change to Pancake POS: status does not map', { pancakeOrderId, adminStatus });
    return 'SUCCESS';
  }

  logger.info('Syncing status change to Pancake POS API', { pancakeOrderId, adminStatus, statusIdToSync });
  const updateResponse = await axios.patch(
    `${PANCAKE_API_BASE}/api/v1/shops/${shopId}/orders/${pancakeOrderId}`,
    {
      status: statusIdToSync
    },
    {
      params: { api_key: apiKey },
      headers: { 'Content-Type': 'application/json' },
      timeout: 10000
    }
  );

  if (!updateResponse.data || !updateResponse.data.success) {
    throw new Error(updateResponse.data?.message || 'Yêu cầu cập nhật trạng thái thất bại trên Pancake POS');
  }

  return 'SUCCESS';
}

