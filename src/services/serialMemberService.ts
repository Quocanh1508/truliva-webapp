import prisma from '../config/database';
import { normalizePhone } from './zaloMiniAppService';
import { cleanSerialNumber } from './serialService';
import { formatOrderCode } from './reportService';

// Người dùng chung máy (người nhà): chủ máy thêm SĐT, người đó đăng nhập Zalo bằng SĐT của chính mình là thấy máy.
export const MAX_SERIAL_MEMBERS = 5;
const STAFF_MEMBER_ORDER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const CLOSED_ORDER_STATUSES = new Set(['hoàn thành', 'completed', 'Hoàn thành', 'Đã hoàn thành', 'hủy đơn']);

export class SerialMemberError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const phoneVariantsOf = (phone: string): string[] => {
  const p = normalizePhone(phone);
  return p.startsWith('0') ? [p, '84' + p.slice(1), p.slice(1), '+84' + p.slice(1)] : [p];
};

/** SĐT di động VN 10 số, trả về dạng 0xxxxxxxxx hoặc null. */
export function parseVnMobile(input: unknown): string | null {
  const p = normalizePhone(String(input || ''));
  return /^0[35789]\d{8}$/.test(p) ? p : null;
}

const maskPhone = (p?: string | null) => (p && p.length >= 7 ? `${p.slice(0, 3)}••••${p.slice(-3)}` : '');

const isOrderWithinWindow = (order: { adminStatus?: string | null; updatedAt?: Date | null; createdAt?: Date | null }, refDate?: Date | null): boolean => {
  if (!order.adminStatus || !CLOSED_ORDER_STATUSES.has(order.adminStatus)) {
    return true;
  }
  const ts = refDate || order.updatedAt || order.createdAt;
  if (!ts) return false;
  return Date.now() - new Date(ts).getTime() <= STAFF_MEMBER_ORDER_WINDOW_MS;
};

/** Chủ máy = SĐT trên serial, hoặc SĐT người nhận / khách của đơn gắn với serial. */
export async function isSerialOwner(serialId: string, phoneVariants: string[]): Promise<boolean> {
  const n = await prisma.serial.count({
    where: {
      id: serialId,
      OR: [
        { customerPhone: { in: phoneVariants } },
        { order: { billPhoneNumber: { in: phoneVariants } } },
        { order: { customer: { phoneNumber: { in: phoneVariants } } } },
      ],
    },
  });
  return n > 0;
}

/** Danh sách người dùng chung của các máy, kèm tên (nếu SĐT đó đã có tài khoản). */
export async function listSerialMembers(serialIds: string[]) {
  const members = serialIds.length
    ? await prisma.serialMember.findMany({ where: { serialId: { in: serialIds } }, orderBy: { createdAt: 'asc' } })
    : [];
  const memberUsers = members.length
    ? await prisma.user.findMany({
        where: { phoneNumber: { in: members.flatMap(m => phoneVariantsOf(m.phone)) } },
        select: { phoneNumber: true, fullName: true },
      })
    : [];
  const nameByPhone = new Map(memberUsers.map(u => [normalizePhone(u.phoneNumber || ''), u.fullName]));
  return members.map(m => ({ id: m.id, serialId: m.serialId, phone: m.phone, name: nameByPhone.get(m.phone) || null, createdAt: m.createdAt }));
}

/** Mọi SĐT xem được máy trên Mini App: chủ máy (cùng điều kiện với isSerialOwner) rồi tới người thân; mỗi SĐT 1 dòng. */
export async function listSerialViewers(serialId: string) {
  const serial = await prisma.serial.findUnique({
    where: { id: serialId },
    select: {
      customerName: true,
      customerPhone: true,
      order: { select: { pancakeOrderId: true, billFullName: true, billPhoneNumber: true, customer: { select: { fullName: true, phoneNumber: true } } } },
    },
  });
  if (!serial) return [];
  const { order } = serial;
  const orderCode = order ? formatOrderCode(order.pancakeOrderId) : null;
  const owners = [
    { rawPhone: serial.customerPhone, name: serial.customerName, source: 'SERIAL', orderCode: null },
    { rawPhone: order?.billPhoneNumber, name: order?.billFullName, source: 'ORDER', orderCode },
    { rawPhone: order?.customer?.phoneNumber, name: order?.customer?.fullName, source: 'ORDER', orderCode },
  ]
    // SĐT lưu sai định dạng (vd bị sàn che số) thì isSerialOwner không khớp được → người đó không xem được máy
    .filter(o => o.rawPhone && parseVnMobile(o.rawPhone) && phoneVariantsOf(o.rawPhone).includes(o.rawPhone))
    .map(({ rawPhone, name, ...o }) => ({ ...o, phone: normalizePhone(rawPhone!), name: name || null, addedAt: null as Date | null }));
  const members = (await listSerialMembers([serialId]))
    .map(m => ({ phone: m.phone, name: m.name, source: 'MEMBER', orderCode: null, addedAt: m.createdAt }));
  const all = [...owners, ...members];
  return all.filter((v, i) => all.findIndex(x => x.phone === v.phone) === i);
}

/**
 * Bổ sung cho danh sách máy của /my-serials (sửa tại chỗ):
 * - máy mình sở hữu (có bản ghi serial thật): canShare + danh sách người dùng chung
 * - máy được chia sẻ cho mình: thêm vào cuối, chỉ giữ thông tin máy (không lộ tên/địa chỉ/hoá đơn của chủ máy)
 */
export async function attachSerialSharing(allSerials: any[], phoneVariants: string[]): Promise<void> {
  const realIds = allSerials.filter(s => typeof s.id === 'string' && !s.id.startsWith('order-')).map(s => s.id);
  const ownedIds = new Set<string>();
  for (const id of realIds) if (await isSerialOwner(id, phoneVariants)) ownedIds.add(id);

  const members = await listSerialMembers([...ownedIds]);

  for (const s of allSerials) {
    if (!ownedIds.has(s.id)) continue;
    s.canShare = true;
    s.members = members
      .filter(m => m.serialId === s.id)
      .map(({ serialId: _serialId, ...m }) => m);
  }

  const have = new Set(allSerials.map(s => s.serialNumber));
  const shared = await prisma.serialMember.findMany({
    where: { phone: { in: phoneVariants } },
    include: { serial: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const m of shared) {
    const s = m.serial;
    if (have.has(s.serialNumber)) continue;
    have.add(s.serialNumber);
    allSerials.push({
      id: s.id,
      serialNumber: s.serialNumber,
      model: s.model,
      productLine: s.productLine,
      status: s.status,
      activationDate: s.activationDate,
      warrantyExpiryDate: s.warrantyExpiryDate,
      isShared: true,
      membershipId: m.id,
      ownerPhoneMasked: maskPhone(normalizePhone(s.customerPhone || '')),
    });
  }
}

export interface RegisterSerialMemberByStaffInput {
  serialNumber: unknown;
  ownerPhone: unknown;
  memberPhone: unknown;
  orderId?: unknown;
  note?: unknown;
  ownerConfirmed?: unknown;
  actor: {
    id: string;
    fullName?: string | null;
    username: string;
    role: string;
  };
}

/**
 * KTV / nhân sự đăng ký thêm số người thân (giúp việc) hộ chủ máy qua Truliva App.
 * - Bắt buộc khớp đồng thời Serial + SĐT người mua (không lộ sự tồn tại riêng lẻ của Serial).
 * - Với KTV: chỉ cho phép khi có ca dịch vụ / báo cáo gắn với máy hoặc SĐT người mua (ca mở hoặc hoàn thành trong 7 ngày).
 * - Ghi AuditLog đầy đủ và không trả về PII (tên, địa chỉ, hóa đơn) của chủ máy.
 */
export async function registerSerialMemberByStaff(input: RegisterSerialMemberByStaffInput) {
  const rawSerial = String(input.serialNumber || '').trim();
  const cleanedSerial = cleanSerialNumber(rawSerial);
  const unhyphenatedSerial = cleanedSerial.replace(/[-_]/g, '');

  if (!cleanedSerial || cleanedSerial.length < 5) {
    throw new SerialMemberError(400, 'Số Serial chưa hợp lệ. Vui lòng nhập hoặc quét đầy đủ số Serial trên tem máy.');
  }

  const ownerPhone = parseVnMobile(input.ownerPhone);
  if (!ownerPhone) {
    throw new SerialMemberError(400, 'SĐT người mua chưa đúng. Nhập số di động 10 chữ số, ví dụ 0912345678.');
  }

  const memberPhone = parseVnMobile(input.memberPhone);
  if (!memberPhone) {
    throw new SerialMemberError(400, 'SĐT người thân chưa đúng. Nhập số di động 10 chữ số, ví dụ 0987654321.');
  }

  if (input.ownerConfirmed !== true) {
    throw new SerialMemberError(400, 'Vui lòng xác nhận đã liên hệ hoặc được chủ máy đồng ý trước khi thêm số người thân.');
  }

  if (memberPhone === ownerPhone) {
    throw new SerialMemberError(400, 'SĐT người thân phải khác SĐT người mua.');
  }

  const cleanNote = String(input.note || '').trim().slice(0, 250);
  const requestedOrderId = typeof input.orderId === 'string' && input.orderId.trim() ? input.orderId.trim() : null;

  const serialCandidates = Array.from(new Set([cleanedSerial, unhyphenatedSerial].filter(Boolean)));
  const serial = await prisma.serial.findFirst({
    where: { serialNumber: { in: serialCandidates } },
    select: {
      id: true,
      serialNumber: true,
      model: true,
      orderId: true,
      order: {
        select: {
          id: true,
          assignedKtvId: true,
          adminStatus: true,
          updatedAt: true,
          createdAt: true,
          serviceReports: {
            select: { ktvUserId: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 5,
          },
        },
      },
    },
  });

  const ownerVariants = phoneVariantsOf(ownerPhone);
  const ownerMatched = serial ? await isSerialOwner(serial.id, ownerVariants) : false;

  // Thông báo chung để tránh kẻ xấu dò riêng lẻ Serial hoặc SĐT chủ máy
  if (!serial || !ownerMatched) {
    throw new SerialMemberError(
      400,
      'Số Serial và SĐT người mua không khớp hoặc chưa có trên hệ thống. Vui lòng kiểm tra lại tem máy hoặc liên hệ Điều phối/Hotline.'
    );
  }

  let matchedOrderId: string | null = requestedOrderId || serial.orderId || null;

  // Giới hạn phạm vi tối thiểu (Least Privilege) cho KTV
  if (input.actor.role === 'KTV') {
    const actorId = input.actor.id;
    let allowedOrderId: string | null = null;

    // 1. Nếu client gửi kèm orderId, ưu tiên kiểm tra đúng ca đó thuộc KTV và khớp SĐT chủ máy
    if (requestedOrderId) {
      const reqOrder = await prisma.order.findUnique({
        where: { id: requestedOrderId },
        select: {
          id: true,
          assignedKtvId: true,
          adminStatus: true,
          updatedAt: true,
          createdAt: true,
          billPhoneNumber: true,
          customer: { select: { phoneNumber: true } },
          serviceReports: {
            where: { ktvUserId: actorId },
            select: { createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });
      if (reqOrder) {
        const isOwnerOfOrder = reqOrder.assignedKtvId === actorId || reqOrder.serviceReports.length > 0;
        const orderMatchesSerial = serial.orderId === reqOrder.id;
        const orderMatchesPhone =
          (reqOrder.billPhoneNumber && ownerVariants.includes(normalizePhone(reqOrder.billPhoneNumber))) ||
          (reqOrder.billPhoneNumber && ownerVariants.includes(reqOrder.billPhoneNumber)) ||
          (reqOrder.customer?.phoneNumber && ownerVariants.includes(normalizePhone(reqOrder.customer.phoneNumber))) ||
          (reqOrder.customer?.phoneNumber && ownerVariants.includes(reqOrder.customer.phoneNumber));
        if (isOwnerOfOrder && (orderMatchesSerial || orderMatchesPhone) && isOrderWithinWindow(reqOrder, reqOrder.serviceReports[0]?.createdAt)) {
          allowedOrderId = reqOrder.id;
        }
      }
    }

    // 2. Ca đang gắn trực tiếp với Serial
    if (!allowedOrderId && serial.order) {
      const matchingReport = serial.order.serviceReports.find(r => r.ktvUserId === actorId);
      const isOrderOwner = serial.order.assignedKtvId === actorId || Boolean(matchingReport);
      if (isOrderOwner && isOrderWithinWindow(serial.order, matchingReport?.createdAt)) {
        allowedOrderId = serial.order.id;
      }
    }

    // 3. Báo cáo kỹ thuật gần đây của chính KTV cho số Serial này (kể cả khi Serial chưa gắn orderId)
    if (!allowedOrderId) {
      const recentReport = await prisma.serviceReport.findFirst({
        where: {
          ktvUserId: actorId,
          createdAt: { gte: new Date(Date.now() - STAFF_MEMBER_ORDER_WINDOW_MS) },
          serialNumber: { in: Array.from(new Set([serial.serialNumber, ...serialCandidates])) },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, orderId: true },
      });
      if (recentReport) {
        allowedOrderId = recentReport.orderId || serial.orderId || null;
      } else {
        // Trường hợp Serial chưa gắn orderId và KTV chưa kịp nộp báo cáo (đang đứng tại nhà khách lắp chip):
        // Kiểm tra KTV có ca dịch vụ đang mở hoặc mới hoàn thành trong 7 ngày khớp SĐT người mua.
        const matchingOrders = await prisma.order.findMany({
          where: {
            assignedKtvId: actorId,
            OR: [
              { billPhoneNumber: { in: ownerVariants } },
              { customer: { phoneNumber: { in: ownerVariants } } },
            ],
          },
          select: { id: true, adminStatus: true, updatedAt: true, createdAt: true },
          orderBy: { updatedAt: 'desc' },
          take: 5,
        });
        const validOrder = matchingOrders.find(o => isOrderWithinWindow(o));
        if (validOrder) {
          allowedOrderId = validOrder.id;
        } else {
          throw new SerialMemberError(
            403,
            'Bạn chỉ được thêm người thân cho máy thuộc ca dịch vụ được phân công cho mình (hoặc mới hoàn thành trong 7 ngày). Nếu cần hỗ trợ ngoài phạm vi, vui lòng liên hệ Điều phối/Hotline.'
          );
        }
      }
    }

    matchedOrderId = allowedOrderId;
  }

  if (await isSerialOwner(serial.id, phoneVariantsOf(memberPhone))) {
    throw new SerialMemberError(400, 'Số người thân này trùng với SĐT chủ máy, đã có quyền xem máy rồi.');
  }

  let createdMember: { id: string; phone: string; createdAt: Date };
  let memberCount = 0;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.serialMember.findUnique({
        where: { serialId_phone: { serialId: serial.id, phone: memberPhone } },
      });
      if (existing) {
        throw new SerialMemberError(409, 'Số điện thoại này đã được thêm vào danh sách người dùng chung của máy.');
      }

      const currentCount = await tx.serialMember.count({ where: { serialId: serial.id } });
      if (currentCount >= MAX_SERIAL_MEMBERS) {
        throw new SerialMemberError(400, `Mỗi máy chỉ chia sẻ tối đa ${MAX_SERIAL_MEMBERS} người dùng chung.`);
      }

      const member = await tx.serialMember.create({
        data: {
          serialId: serial.id,
          phone: memberPhone,
          addedById: input.actor.id,
        },
        select: { id: true, phone: true, createdAt: true },
      });

      await tx.auditLog.create({
        data: {
          entityType: 'Serial',
          entityId: serial.id,
          action: 'add_serial_member_by_ktv',
          changes: {
            serialNumber: serial.serialNumber,
            memberPhone,
            ownerPhoneMasked: maskPhone(ownerPhone),
            ownerConfirmed: true,
            addedByRole: input.actor.role,
            matchedOrderId,
            note: cleanNote || null,
          },
          userId: input.actor.id,
          userName: input.actor.fullName || input.actor.username,
        },
      });

      return { member, memberCount: currentCount + 1 };
    });

    createdMember = result.member;
    memberCount = result.memberCount;
  } catch (err: any) {
    if (err instanceof SerialMemberError) throw err;
    if (err?.code === 'P2002') {
      throw new SerialMemberError(409, 'Số điện thoại này đã được thêm vào danh sách người dùng chung của máy.');
    }
    throw err;
  }

  const iotDevice = await prisma.iotDevice.findUnique({
    where: { serialNumber: serial.serialNumber },
    select: { isOnline: true, isArchived: true, lastSeenAt: true },
  });

  const hasIotDevice = Boolean(iotDevice && !iotDevice.isArchived);

  return {
    success: true,
    message: 'Đã thêm số người thân thành công. Người thân mở Zalo Mini App Truliva bằng số này là xem được máy ngay.',
    serial: {
      id: serial.id,
      serialNumber: serial.serialNumber,
      model: serial.model,
      memberCount,
      maxMembers: MAX_SERIAL_MEMBERS,
      hasIotDevice,
      isIotOnline: hasIotDevice ? Boolean(iotDevice?.isOnline) : false,
      iotLastSeenAt: hasIotDevice ? iotDevice?.lastSeenAt || null : null,
    },
    member: createdMember,
  };
}

export interface LookupSerialForMemberResult {
  exists: boolean;
  serial?: {
    id: string;
    serialNumber: string;
    model: string;
    status: string;
    activationDate: Date | null;
    ownerName: string | null;
    ownerPhone: string | null;
    memberCount: number;
    maxMembers: number;
    hasIotDevice: boolean;
    isIotOnline: boolean;
    isAssignedToMe: boolean;
  };
}

/**
 * Tra cứu gợi ý tên & SĐT chủ máy khi KTV nhập Serial ở màn "Thêm người thân".
 * Chỉ trả tên + SĐT chủ máy + thông tin máy/slot/chip IoT (KHÔNG trả địa chỉ, hóa đơn, email hay danh sách SĐT người dùng chung khác).
 */
export async function lookupSerialOwnerForMember(
  rawSerialInput: unknown,
  actor: { id: string; role: string },
  requestedOrderId?: unknown
): Promise<LookupSerialForMemberResult> {
  const rawSerial = String(rawSerialInput || '').trim();
  const cleanedSerial = cleanSerialNumber(rawSerial);
  const unhyphenatedSerial = cleanedSerial.replace(/[-_]/g, '');

  if (!cleanedSerial || cleanedSerial.length < 5) {
    return { exists: false };
  }

  const serialCandidates = Array.from(new Set([cleanedSerial, unhyphenatedSerial].filter(Boolean)));
  const serial = await prisma.serial.findFirst({
    where: { serialNumber: { in: serialCandidates } },
    select: {
      id: true,
      serialNumber: true,
      model: true,
      status: true,
      activationDate: true,
      customerName: true,
      customerPhone: true,
      orderId: true,
      order: {
        select: {
          id: true,
          billFullName: true,
          billPhoneNumber: true,
          assignedKtvId: true,
          adminStatus: true,
          updatedAt: true,
          createdAt: true,
          customer: { select: { fullName: true, phoneNumber: true } },
          serviceReports: {
            select: { ktvUserId: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 5,
          },
        },
      },
      _count: { select: { members: true } },
    },
  });

  if (!serial) {
    return { exists: false };
  }

  const ownerName =
    serial.customerName ||
    serial.order?.billFullName ||
    serial.order?.customer?.fullName ||
    null;
  const rawOwnerPhone =
    serial.customerPhone ||
    serial.order?.billPhoneNumber ||
    serial.order?.customer?.phoneNumber ||
    null;
  const ownerPhone = rawOwnerPhone ? (normalizePhone(rawOwnerPhone) || rawOwnerPhone.trim()) : null;

  let isAssignedToMe = actor.role !== 'KTV';
  if (actor.role === 'KTV') {
    const reqOrderId = typeof requestedOrderId === 'string' && requestedOrderId.trim() ? requestedOrderId.trim() : null;
    if (reqOrderId) {
      const reqOrder = await prisma.order.findUnique({
        where: { id: reqOrderId },
        select: {
          assignedKtvId: true,
          adminStatus: true,
          updatedAt: true,
          createdAt: true,
          billPhoneNumber: true,
          customer: { select: { phoneNumber: true } },
          serviceReports: {
            where: { ktvUserId: actor.id },
            select: { createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });
      if (reqOrder) {
        const ownsOrder = reqOrder.assignedKtvId === actor.id || reqOrder.serviceReports.length > 0;
        const ownerVars = ownerPhone ? phoneVariantsOf(ownerPhone) : [];
        const matchesOwner =
          (serial.orderId && serial.orderId === reqOrderId) ||
          (reqOrder.billPhoneNumber && ownerVars.includes(normalizePhone(reqOrder.billPhoneNumber))) ||
          (reqOrder.customer?.phoneNumber && ownerVars.includes(normalizePhone(reqOrder.customer.phoneNumber)));
        if (ownsOrder && matchesOwner && isOrderWithinWindow(reqOrder, reqOrder.serviceReports[0]?.createdAt)) {
          isAssignedToMe = true;
        }
      }
    }

    if (!isAssignedToMe && serial.order) {
      const matchingReport = serial.order.serviceReports.find(r => r.ktvUserId === actor.id);
      if ((serial.order.assignedKtvId === actor.id || Boolean(matchingReport)) && isOrderWithinWindow(serial.order, matchingReport?.createdAt)) {
        isAssignedToMe = true;
      }
    }

    if (!isAssignedToMe) {
      const recentReport = await prisma.serviceReport.findFirst({
        where: {
          ktvUserId: actor.id,
          createdAt: { gte: new Date(Date.now() - STAFF_MEMBER_ORDER_WINDOW_MS) },
          serialNumber: { in: Array.from(new Set([serial.serialNumber, ...serialCandidates])) },
        },
        select: { id: true },
      });
      if (recentReport) {
        isAssignedToMe = true;
      } else if (ownerPhone) {
        const ownerVars = phoneVariantsOf(ownerPhone);
        const matchingOrders = await prisma.order.findMany({
          where: {
            assignedKtvId: actor.id,
            OR: [
              { billPhoneNumber: { in: ownerVars } },
              { customer: { phoneNumber: { in: ownerVars } } },
            ],
          },
          select: { adminStatus: true, updatedAt: true, createdAt: true },
          orderBy: { updatedAt: 'desc' },
          take: 5,
        });
        isAssignedToMe = matchingOrders.some(o => isOrderWithinWindow(o));
      }
    }
  }

  const iotDevice = await prisma.iotDevice.findUnique({
    where: { serialNumber: serial.serialNumber },
    select: { isOnline: true, isArchived: true },
  });
  const hasIotDevice = Boolean(iotDevice && !iotDevice.isArchived);

  return {
    exists: true,
    serial: {
      id: serial.id,
      serialNumber: serial.serialNumber,
      model: serial.model,
      status: serial.status,
      activationDate: serial.activationDate,
      ownerName,
      ownerPhone,
      memberCount: serial._count.members,
      maxMembers: MAX_SERIAL_MEMBERS,
      hasIotDevice,
      isIotOnline: hasIotDevice ? Boolean(iotDevice?.isOnline) : false,
      isAssignedToMe,
    },
  };
}

/**
 * Lịch sử đăng ký người dùng chung hộ khách (từ AuditLog).
 * - KTV: chỉ xem các lượt chính mình thêm (20 gần nhất).
 * - ADMIN / DEV / COORDINATOR / staff khác: xem 50 lượt gần nhất toàn hệ thống.
 */
export async function getStaffSerialMemberHistory(actor: { id: string; role: string }) {
  const isKtv = actor.role === 'KTV';
  const logs = await prisma.auditLog.findMany({
    where: {
      entityType: 'Serial',
      action: 'add_serial_member_by_ktv',
      ...(isKtv ? { userId: actor.id } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: isKtv ? 20 : 50,
    select: {
      id: true,
      entityId: true,
      changes: true,
      userId: true,
      userName: true,
      createdAt: true,
    },
  });

  return logs.map((log) => {
    const c = (log.changes && typeof log.changes === 'object' ? log.changes : {}) as Record<string, any>;
    return {
      id: log.id,
      serialId: log.entityId,
      serialNumber: c.serialNumber || '',
      memberPhone: c.memberPhone || '',
      ownerPhoneMasked: c.ownerPhoneMasked || '',
      note: c.note || null,
      addedByRole: c.addedByRole || null,
      addedByName: log.userName,
      matchedOrderId: c.matchedOrderId || null,
      createdAt: log.createdAt,
    };
  });
}
