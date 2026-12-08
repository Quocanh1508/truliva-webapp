import { Request, Response } from 'express';
import ExcelJS from 'exceljs';
import prisma from '../config/database';
import { broadcastEvent } from '../services/websocketService';
import { checkDynamicPermission } from '../middleware/authSession';
import { normalizeProvince } from '../utils/provinces';
import logger from '../utils/logger';

// ═══════════════════════════════════════════════════
//  HOTLINE TICKET STATUSES
// ═══════════════════════════════════════════════════
const HOTLINE_STATUSES = [
  'Chưa thực hiện',
  'Chưa liên hệ được khách',
  'Khách hẹn gọi lại sau',
  'Đang chờ nhóm 2 phản hồi',
  'Đã chuyển yêu cầu',
  'Đã hoàn thành',
  'Đã hủy',
  'Chờ xác thực'
];

// ═══════════════════════════════════════════════════
//  HOTLINE ROLE HELPER
// ═══════════════════════════════════════════════════

/**
 * Kiểm tra vai trò có toàn quyền xem tất cả ticket Hotline không.
 * Chỉ có Hotline, Coordinator, Admin, Dev được xem tất cả ticket.
 * Các vai trò khác (Sales, Sales Supervisor, Staff...) chỉ xem được ticket do chính mình tạo.
 */
export function isHotlineSuperUser(role?: string): boolean {
  return ['HOTLINE', 'COORDINATOR', 'ADMIN', 'DEV'].includes(role || '');
}

// ═══════════════════════════════════════════════════
//  PHASE 1: Tìm kiếm lịch sử khách hàng
// ═══════════════════════════════════════════════════

/**
 * GET /api/hotlines/search-customer?q=... (hoặc phone=..., serial=...)
 * Tra cứu toàn bộ lịch sử KH theo Tên, Số điện thoại (chính/phụ), Mã đơn hàng (eCom/hệ thống) hoặc ID Sản phẩm / Serial
 */
export async function searchCustomerHistory(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) {
      return res.status(401).json({ error: 'Chưa đăng nhập' });
    }
    if (user.role === 'CUSTOMER' || user.group === 'CUSTOMER') {
      return res.status(403).json({ error: 'Tài khoản khách hàng không có quyền tra cứu lịch sử khách hàng nội bộ' });
    }

    const queryParam = (req.query.q || req.query.query || req.query.search || req.query.phone || req.query.serial || '').toString().trim();
    const phoneParam = req.query.phone ? req.query.phone.toString().replace(/\D/g, '') : '';
    
    // Nếu là gọi gợi ý theo SĐT (req.query.phone), bắt buộc phải đúng format 10 số bắt đầu bằng 0
    if (req.query.phone && !/^0\d{9}$/.test(phoneParam)) {
      return res.json({
        query: queryParam,
        customers: [],
        serials: [],
        orders: [],
        serviceOrders: [],
        hotlineTickets: []
      });
    }

    const isPhoneSearch = !!(req.query.phone || (queryParam && /^0\d{9}$/.test(queryParam)));
    const canSearch = isPhoneSearch || await checkDynamicPermission(user.role, 'HOTLINE_SEARCH_CUSTOMER', user.group, user.id);
    if (!canSearch) {
      return res.status(403).json({ error: 'Tài khoản của bạn không có quyền tra cứu lịch sử khách hàng' });
    }

    const isSuper = isHotlineSuperUser(user?.role);
    const hotlineScopeWhere = !isSuper && user?.id ? { createdById: user.id } : {};
    
    if (!queryParam || queryParam.length < 2) {
      return res.json({
        query: queryParam,
        customers: [],
        serials: [],
        orders: [],
        serviceOrders: [],
        hotlineTickets: []
      });
    }

    // 1. Tìm các SĐT, Serial & Mã đơn liên quan từ tất cả các bảng
    const numericQuery = queryParam.replace(/^[#M]/i, '').trim();
    const isNumeric = /^\d+$/.test(numericQuery);
    const MAX_INT32 = 2147483647;
    const parsedNum = isNumeric ? Number(numericQuery) : NaN;
    const parsedOrderId = (!isNaN(parsedNum) && parsedNum > 0 && parsedNum <= MAX_INT32) ? parsedNum : null;
    // Nhận diện từ khóa có dạng mã đơn hàng (eCom Shopee/TikTok/Lazada, ORD..., TRU-..., không có khoảng trắng, có chứa số)
    const isLikelyOrderCode = queryParam.length >= 6 && !/\s/.test(queryParam) && /\d/.test(queryParam);

    const canSeeLegacy = !req.query.phone
      && await checkDynamicPermission(user.role, 'HOTLINE_SEARCH_CUSTOMER', user.group, user.id);

    const orderSearchOr: any[] = [
      { billPhoneNumber: { contains: queryParam } },
      { billFullName: { contains: queryParam, mode: 'insensitive' } },
      { items: { some: { productName: { contains: queryParam, mode: 'insensitive' } } } },
      ...(parsedOrderId ? [{ pancakeOrderId: parsedOrderId }, { pancakeOrderId: -parsedOrderId }] : []),
      ...(queryParam.length >= 4 && !/\s/.test(queryParam)
        ? [{ rawData: { path: ['id'], string_contains: queryParam, mode: 'insensitive' } }]
        : []),
      ...(isLikelyOrderCode ? [{ note: { contains: queryParam, mode: 'insensitive' } }] : [])
    ];

    const [dbCustomers, dbOrders, dbSerials, dbHotlineTickets, dbLegacyMatches] = await Promise.all([
      prisma.customer.findMany({
        where: {
          OR: [
            { phoneNumber: { contains: queryParam } },
            { fullName: { contains: queryParam, mode: 'insensitive' } }
          ]
        },
        take: 15
      }),
      prisma.order.findMany({
        where: {
          OR: orderSearchOr
        },
        select: { id: true, billPhoneNumber: true, customerId: true },
        take: 25
      }),
      prisma.serial.findMany({
        where: {
          OR: [
            { serialNumber: { contains: queryParam, mode: 'insensitive' } },
            { model: { contains: queryParam, mode: 'insensitive' } },
            { customerName: { contains: queryParam, mode: 'insensitive' } },
            { customerPhone: { contains: queryParam } }
          ]
        },
        select: { customerPhone: true, serialNumber: true },
        take: 20
      }),
      prisma.hotlineTicket.findMany({
        where: {
          ...hotlineScopeWhere,
          OR: [
            { ticketCode: { contains: queryParam, mode: 'insensitive' } },
            { customerPhone: { contains: queryParam } },
            { secondaryPhones: { contains: queryParam } },
            { customerName: { contains: queryParam, mode: 'insensitive' } },
            { serialNumber: { contains: queryParam, mode: 'insensitive' } },
            { productName: { contains: queryParam, mode: 'insensitive' } }
          ]
        },
        select: { customerPhone: true, serialNumber: true },
        take: 20
      }),
      (canSeeLegacy && isLikelyOrderCode)
        ? prisma.legacyServiceHistory.findMany({
            where: {
              OR: [
                { legacyOrderCode: { contains: queryParam, mode: 'insensitive' } },
                { note: { contains: queryParam, mode: 'insensitive' } }
              ]
            },
            select: { customerPhone: true, serialNumber: true },
            take: 15
          })
        : Promise.resolve([])
    ]);

    // Gom tập hợp SĐT & Serial tìm thấy
    const phoneSet = new Set<string>();
    const serialSet = new Set<string>();

    if (queryParam.length >= 3) {
      if (/^\d+$/.test(queryParam)) phoneSet.add(queryParam);
      serialSet.add(queryParam);
    }

    dbCustomers.forEach(c => {
      if (c.phoneNumber) phoneSet.add(c.phoneNumber.trim());
    });
    dbOrders.forEach(o => o.billPhoneNumber && phoneSet.add(o.billPhoneNumber.trim()));
    dbSerials.forEach(s => {
      if (s.customerPhone) phoneSet.add(s.customerPhone.trim());
      if (s.serialNumber) serialSet.add(s.serialNumber.trim());
    });
    dbHotlineTickets.forEach(h => {
      if (h.customerPhone) phoneSet.add(h.customerPhone.trim());
      if (h.serialNumber) serialSet.add(h.serialNumber.trim());
    });
    dbLegacyMatches.forEach(l => {
      if (l.customerPhone) phoneSet.add(l.customerPhone.trim());
      if (l.serialNumber) serialSet.add(l.serialNumber.trim());
    });

    const matchedPhones = Array.from(phoneSet).filter(p => p.length >= 4);
    const matchedSerials = Array.from(serialSet).filter(s => s.length >= 3);
    const matchedOrderIds = dbOrders.map(o => o.id);
    const matchedCustomerIds = Array.from(new Set([
      ...dbCustomers.map(c => c.id),
      ...dbOrders.map(o => o.customerId).filter(Boolean) as string[]
    ]));

    // 2. Truy vấn chi tiết cả 4 nhóm thông tin
    const [finalCustomers, finalSerials, finalOrders, finalHotlineTickets] = await Promise.all([
      // A. Thông tin Khách hàng
      prisma.customer.findMany({
        where: {
          OR: [
            { phoneNumber: { in: matchedPhones.length > 0 ? matchedPhones : undefined } },
            { fullName: { contains: queryParam, mode: 'insensitive' } }
          ]
        },
        take: 10,
        orderBy: { updatedAt: 'desc' }
      }),

      // B. Danh sách Thiết bị / Serial
      prisma.serial.findMany({
        where: {
          OR: [
            { customerPhone: { in: matchedPhones.length > 0 ? matchedPhones : undefined } },
            { serialNumber: { in: matchedSerials.length > 0 ? matchedSerials : undefined } },
            { customerName: { contains: queryParam, mode: 'insensitive' } },
            { model: { contains: queryParam, mode: 'insensitive' } }
          ]
        },
        select: {
          id: true,
          serialNumber: true,
          model: true,
          productLine: true,
          customerName: true,
          customerPhone: true,
          address: true,
          province: true,
          status: true,
          activationDate: true,
          warrantyExpiryDate: true,
          customerConfirmationDate: true,
          activatedBy: true,
          createdAt: true
        },
        take: 20,
        orderBy: { createdAt: 'desc' }
      }),

      // C. Đơn yêu cầu dịch vụ (Service Orders / Báo cáo kĩ thuật)
      prisma.order.findMany({
        where: {
          OR: [
            ...(matchedOrderIds.length > 0 ? [{ id: { in: matchedOrderIds } }] : []),
            ...(matchedPhones.length > 0 ? [{ billPhoneNumber: { in: matchedPhones } }] : []),
            ...(matchedCustomerIds.length > 0 ? [{ customerId: { in: matchedCustomerIds } }] : []),
            ...(matchedSerials.length > 0 ? [
              { serials: { some: { serialNumber: { in: matchedSerials } } } },
              { serviceReports: { some: { serialNumber: { in: matchedSerials } } } }
            ] : []),
            { billFullName: { contains: queryParam, mode: 'insensitive' } },
            { items: { some: { productName: { contains: queryParam, mode: 'insensitive' } } } },
            ...(parsedOrderId ? [{ pancakeOrderId: parsedOrderId }, { pancakeOrderId: -parsedOrderId }] : [])
          ]
        },
        select: {
          id: true,
          pancakeOrderId: true,
          rawData: true,
          billFullName: true,
          billPhoneNumber: true,
          shippingAddress: true,
          workType: true,
          serviceType: true,
          adminStatus: true,
          appointmentTime: true,
          rescheduleReason: true,
          cancelReason: true,
          note: true,
          moneyToCollect: true,
          promoCode: true,
          orderSource: true,
          pancakeCreatedAt: true,
          ktvCalledAt: true,
          createdAt: true,
          customer: {
            select: {
              id: true,
              fullName: true,
              phoneNumber: true,
              fullAddress: true,
              provinceName: true
            }
          },
          assignedKtv: {
            select: {
              id: true,
              fullName: true,
              phoneNumber: true
            }
          },
          mainStation: {
            select: {
              id: true,
              name: true
            }
          },
          techStation: {
            select: {
              id: true,
              name: true
            }
          },
          items: {
            select: {
              id: true,
              productName: true,
              quantity: true
            }
          },
          serials: {
            select: {
              id: true,
              serialNumber: true,
              status: true,
              model: true,
              productLine: true,
              activationDate: true,
              warrantyExpiryDate: true
            }
          },
          serviceReports: {
            select: {
              id: true,
              serviceType: true,
              serialNumber: true,
              notes: true,
              workType: true,
              createdAt: true
            },
            take: 5
          }
        },
        take: 30,
        orderBy: { createdAt: 'desc' }
      }),

      // D. Yêu cầu Hotline (Hotline Tickets)
      prisma.hotlineTicket.findMany({
        where: {
          ...hotlineScopeWhere,
          OR: [
            { customerPhone: { in: matchedPhones.length > 0 ? matchedPhones : undefined } },
            { secondaryPhones: { contains: queryParam } },
            { serialNumber: { in: matchedSerials.length > 0 ? matchedSerials : undefined } },
            { customerName: { contains: queryParam, mode: 'insensitive' } },
            { ticketCode: { contains: queryParam, mode: 'insensitive' } },
            { productName: { contains: queryParam, mode: 'insensitive' } }
          ]
        },
        select: {
          id: true,
          ticketCode: true,
          customerName: true,
          customerPhone: true,
          secondaryPhones: true,
          provinceName: true,
          address: true,
          productName: true,
          serialNumber: true,
          serviceRequestType: true,
          customerSupportDetail: true,
          status: true,
          source: true,
          targetTeam: true,
          requestTime: true,
          createdAt: true,
          handlerUser: { select: { id: true, fullName: true, role: true } }
        },
        take: 20,
        orderBy: { createdAt: 'desc' }
      })
    ]);

    // Gắn mã đơn eCom (rawData.id nếu khác pancakeOrderId) và lược bỏ rawData để giữ payload gọn
    const formattedOrders = finalOrders.map((o: any) => {
      const { rawData, ...rest } = o;
      const rawId = rawData && typeof rawData === 'object' && rawData.id != null ? String(rawData.id).trim() : '';
      const ecomOrderCode = rawId && rawId !== String(o.pancakeOrderId) ? rawId : null;
      return {
        ...rest,
        ecomOrderCode
      };
    });

    // E. Lịch sử dịch vụ cũ (import ẩn, bảng legacy_service_histories).
    // Dữ liệu không public: luôn kiểm tra quyền HOTLINE_SEARCH_CUSTOMER (kể cả khi tra theo SĐT, vốn được miễn quyền ở trên),
    // và bỏ qua lời gọi gợi ý SĐT (?phone=) của các form.
    let legacyServiceHistory: any[] = [];
    if (canSeeLegacy) {
      const legacyOr: any[] = [
        { customerName: { contains: queryParam, mode: 'insensitive' } },
        queryParam.length >= 4
          ? { legacyOrderCode: { contains: queryParam, mode: 'insensitive' } }
          : { legacyOrderCode: { equals: queryParam, mode: 'insensitive' } }
      ];
      if (isLikelyOrderCode) legacyOr.push({ note: { contains: queryParam, mode: 'insensitive' } });
      if (matchedPhones.length > 0) legacyOr.push({ customerPhone: { in: matchedPhones } });
      if (/^\d{4,}$/.test(queryParam)) legacyOr.push({ customerPhone: { contains: queryParam } });
      if (matchedSerials.length > 0) legacyOr.push({ serialNumber: { in: matchedSerials } });
      if (queryParam.length >= 3) legacyOr.push({ serialNumber: { contains: queryParam, mode: 'insensitive' } });

      legacyServiceHistory = await prisma.legacyServiceHistory.findMany({
        where: { OR: legacyOr },
        select: {
          id: true,
          importBatch: true,
          legacyOrderCode: true,
          customerName: true,
          customerPhone: true,
          address: true,
          provinceName: true,
          status: true,
          completedAt: true,
          workType: true,
          serviceType: true,
          products: true,
          moneyToCollect: true,
          mainStation: true,
          techStation: true,
          ktvName: true,
          appointmentTime: true,
          requestedAt: true,
          note: true,
          serialNumber: true,
          parts: true
        },
        take: 50,
        orderBy: { completedAt: 'desc' }
      });
    }

    return res.json({
      query: queryParam,
      customers: finalCustomers,
      serials: finalSerials,
      orders: formattedOrders,
      serviceOrders: formattedOrders,
      legacyServiceHistory,
      hotlineTickets: finalHotlineTickets
    });
  } catch (error: any) {
    console.error('[searchCustomerHistory] Error:', error);
    return res.status(500).json({ error: 'Lỗi tra cứu lịch sử khách hàng', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  GET /api/hotlines/filter-options - Danh sách tùy chọn Bộ lọc
// ═══════════════════════════════════════════════════

export async function getHotlineFilterOptions(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    const isSuper = isHotlineSuperUser(user?.role);
    const scopeWhere = !isSuper && user?.id ? { createdById: user.id } : {};

    const creatorsPromise = (!isSuper && user?.id)
      ? Promise.resolve([{ id: user.id, fullName: user.fullName || user.username, email: user.email, role: user.role }])
      : prisma.user.findMany({
          where: { hotlineTicketsCreated: { some: {} } },
          select: { id: true, fullName: true, email: true, role: true },
          orderBy: { fullName: 'asc' }
        });

    const [
      dbStatuses,
      dbServiceRequestTypes,
      dbProductNames,
      dbPhase3RequestTypes,
      dbPhase3ServiceTypes,
      dbTargetTeams,
      creators,
      handlers,
      products
    ] = await Promise.all([
      prisma.hotlineTicket.findMany({ where: scopeWhere, select: { status: true }, distinct: ['status'] }),
      prisma.hotlineTicket.findMany({ where: scopeWhere, select: { serviceRequestType: true }, distinct: ['serviceRequestType'] }),
      prisma.hotlineTicket.findMany({ where: scopeWhere, select: { productName: true }, distinct: ['productName'] }),
      prisma.hotlineTicket.findMany({ where: { phase3RequestType: { not: null }, ...scopeWhere }, select: { phase3RequestType: true }, distinct: ['phase3RequestType'] }),
      prisma.hotlineTicket.findMany({ where: { phase3ServiceType: { not: null }, ...scopeWhere }, select: { phase3ServiceType: true }, distinct: ['phase3ServiceType'] }),
      prisma.hotlineTicket.findMany({ where: scopeWhere, select: { targetTeam: true }, distinct: ['targetTeam'] }),
      creatorsPromise,
      prisma.user.findMany({
        where: {
          OR: [
            { hotlineTicketsHandled: { some: {} } },
            { role: { in: ['HOTLINE', 'ADMIN', 'COORDINATOR', 'DEV', 'STAFF', 'KTV'] } }
          ]
        },
        select: { id: true, fullName: true, email: true, role: true },
        orderBy: { fullName: 'asc' }
      }),
      prisma.product.findMany({
        where: { isActive: true },
        select: { name: true }
      })
    ]);

    // Standard preset lists merged with DB distinct values
    const standardStatuses = [
      'Chưa thực hiện',
      'Chưa liên hệ được khách',
      'Khách hẹn gọi lại sau',
      'Đang chờ nhóm 2 phản hồi',
      'Đã chuyển yêu cầu',
      'Đã hoàn thành',
      'Đã hủy',
      'Chờ xác thực'
    ];

    const normalizeStatus = (s: string) => {
      if (!s) return '';
      const lower = s.toLowerCase().trim();
      if (lower === 'chưa thực hiện') return 'Chưa thực hiện';
      if (lower === 'chưa liên hệ được khách') return 'Chưa liên hệ được khách';
      if (lower === 'khách hẹn gọi lại sau') return 'Khách hẹn gọi lại sau';
      if (lower === 'đang chờ nhóm 2 phản hồi') return 'Đang chờ nhóm 2 phản hồi';
      if (lower === 'đã chuyển yêu cầu') return 'Đã chuyển yêu cầu';
      if (lower === 'đã hoàn thành') return 'Đã hoàn thành';
      if (lower === 'đã hủy') return 'Đã hủy';
      if (lower === 'chờ xác thực') return 'Chờ xác thực';
      return s;
    };

    const statuses = Array.from(new Set([
      ...standardStatuses,
      ...dbStatuses.map(s => normalizeStatus(s.status)).filter(Boolean)
    ]));

    const standardServiceRequests = [
      'Bảo Hành - Bảo Trì',
      'Hướng dẫn sử dụng',
      'Lắp đặt',
      'Thay lõi lọc',
      'Tra cứu thông tin',
      'Tư vấn kỹ thuật',
      'Tư vấn sản phẩm',
      'Khác'
    ];
    const serviceRequestTypes = Array.from(new Set([...standardServiceRequests, ...dbServiceRequestTypes.map(s => s.serviceRequestType).filter(Boolean)]));

    const productNames = Array.from(new Set([
      ...products.map(p => p.name),
      ...dbProductNames.map(p => (p.productName || '').replace(/^PROD:\s*/i, '')).filter(Boolean)
    ]));

    const standardPhase3Requests = ['Bảo hành', 'Sửa chữa', 'Lắp đặt', 'Giao hàng', 'Thay lõi lọc', 'Hướng dẫn và Tư vấn'];
    const phase3RequestTypes = Array.from(new Set([...standardPhase3Requests, ...dbPhase3RequestTypes.map(p => p.phase3RequestType!).filter(Boolean)]));

    const phase3ServiceTypes = Array.from(new Set(dbPhase3ServiceTypes.map(p => p.phase3ServiceType!).filter(Boolean)));

    const standardTeams = ['Hotline', 'Coordinator', 'Admin'];
    const targetTeams = Array.from(new Set([...standardTeams, ...dbTargetTeams.map(t => t.targetTeam).filter(Boolean)]));

    return res.json({
      statuses,
      serviceRequestTypes,
      productNames,
      phase3RequestTypes,
      phase3ServiceTypes,
      targetTeams,
      creators,
      handlers
    });
  } catch (error: any) {
    console.error('[getHotlineFilterOptions] Error:', error);
    return res.status(500).json({ error: 'Lỗi lấy tùy chọn bộ lọc hotline', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  GET /api/hotlines - Danh sách Yêu cầu Hotline
// ═══════════════════════════════════════════════════

/**
 * Lấy danh sách phiếu Hotline kèm đếm badge và bộ lọc đầy đủ 10 tiêu chí
 */
export async function getHotlineTickets(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) {
      return res.status(401).json({ error: 'Chưa đăng nhập' });
    }
    if (user.role === 'CUSTOMER' || user.group === 'CUSTOMER') {
      return res.status(403).json({ error: 'Tài khoản khách hàng không có quyền tra cứu lịch sử khách hàng nội bộ' });
    }
    const isSuper = isHotlineSuperUser(user.role);

    const { 
      status, 
      statuses,
      serviceRequestTypes,
      productNames,
      phase3RequestTypes,
      phase3ServiceTypes,
      targetTeams,
      creatorIds,
      handlerUserIds,
      requestStartDate,
      requestEndDate,
      handledStartDate,
      handledEndDate,
      search, 
      page = '1', 
      limit = '20',
      sortBy = 'createdAt',
      sortOrder = 'desc'
    } = req.query;

    const pageNum = Math.max(1, parseInt(String(page)));
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit))));
    const skip = (pageNum - 1) * limitNum;

    // Build where conditions
    const conditions: any[] = [];

    // 1. Trạng thái (status / statuses)
    const statusList = statuses 
      ? (typeof statuses === 'string' ? statuses.split(',') : (Array.isArray(statuses) ? statuses as string[] : []))
      : (status && String(status) !== 'ALL' ? [String(status)] : []);
    
    if (statusList.length > 0) {
      conditions.push({ status: { in: statusList } });
    }

    // 2. Yêu cầu dịch vụ (serviceRequestTypes)
    if (serviceRequestTypes) {
      const list = typeof serviceRequestTypes === 'string' ? serviceRequestTypes.split(',') : (Array.isArray(serviceRequestTypes) ? serviceRequestTypes as string[] : []);
      if (list.length > 0) {
        conditions.push({ serviceRequestType: { in: list } });
      }
    }

    // 3. Sản phẩm (productNames)
    if (productNames) {
      const list = typeof productNames === 'string' ? productNames.split(',') : (Array.isArray(productNames) ? productNames as string[] : []);
      if (list.length > 0) {
        const orProds: any[] = list.map(p => ({
          productName: { contains: p, mode: 'insensitive' }
        }));
        conditions.push({ OR: orProds });
      }
    }

    // 4. Loại yêu cầu (phase3RequestTypes)
    if (phase3RequestTypes) {
      const list = typeof phase3RequestTypes === 'string' ? phase3RequestTypes.split(',') : (Array.isArray(phase3RequestTypes) ? phase3RequestTypes as string[] : []);
      if (list.length > 0) {
        conditions.push({ phase3RequestType: { in: list } });
      }
    }

    // 5. Loại dịch vụ (phase3ServiceTypes)
    if (phase3ServiceTypes) {
      const list = typeof phase3ServiceTypes === 'string' ? phase3ServiceTypes.split(',') : (Array.isArray(phase3ServiceTypes) ? phase3ServiceTypes as string[] : []);
      if (list.length > 0) {
        conditions.push({ phase3ServiceType: { in: list } });
      }
    }

    // 6. Người gửi yêu cầu (creatorIds)
    // Phân quyền: Sales, Sales Supervisor, Staff chỉ xem ticket do chính mình tạo
    if (!isSuper) {
      conditions.push({ createdById: user.id });
    } else if (creatorIds) {
      const list = typeof creatorIds === 'string' ? creatorIds.split(',') : (Array.isArray(creatorIds) ? creatorIds as string[] : []);
      if (list.length > 0) {
        conditions.push({ createdById: { in: list } });
      }
    }

    // 7. Thời gian gửi yêu cầu (requestStartDate, requestEndDate)
    if (requestStartDate || requestEndDate) {
      const dateCond: any = {};
      if (requestStartDate) {
        const d = new Date(String(requestStartDate));
        d.setHours(0, 0, 0, 0);
        dateCond.gte = d;
      }
      if (requestEndDate) {
        const d = new Date(String(requestEndDate));
        d.setHours(23, 59, 59, 999);
        dateCond.lte = d;
      }
      conditions.push({
        OR: [
          { requestTime: dateCond },
          { createdAt: dateCond }
        ]
      });
    }

    // 8. Team xử lý yêu cầu (targetTeams)
    if (targetTeams) {
      const list = typeof targetTeams === 'string' ? targetTeams.split(',') : (Array.isArray(targetTeams) ? targetTeams as string[] : []);
      if (list.length > 0) {
        conditions.push({ targetTeam: { in: list } });
      }
    }

    // 9. Người xử lý yêu cầu (handlerUserIds)
    if (handlerUserIds) {
      const list = typeof handlerUserIds === 'string' ? handlerUserIds.split(',') : (Array.isArray(handlerUserIds) ? handlerUserIds as string[] : []);
      if (list.length > 0) {
        const hasUnassigned = list.includes('null') || list.includes('unassigned');
        const actualIds = list.filter(id => id && id !== 'null' && id !== 'unassigned');
        if (hasUnassigned && actualIds.length > 0) {
          conditions.push({
            OR: [
              { handlerUserId: { in: actualIds } },
              { handlerUserId: null }
            ]
          });
        } else if (hasUnassigned) {
          conditions.push({ handlerUserId: null });
        } else {
          conditions.push({ handlerUserId: { in: actualIds } });
        }
      }
    }

    // 10. Thời gian xử lý yêu cầu (handledStartDate, handledEndDate)
    // Tức thời điểm chuyển trạng thái "Đã chuyển yêu cầu" hoặc thời điểm Lưu lại của các trạng thái khác (updatedAt / contactTime)
    if (handledStartDate || handledEndDate) {
      const dateCond: any = {};
      if (handledStartDate) {
        const d = new Date(String(handledStartDate));
        d.setHours(0, 0, 0, 0);
        dateCond.gte = d;
      }
      if (handledEndDate) {
        const d = new Date(String(handledEndDate));
        d.setHours(23, 59, 59, 999);
        dateCond.lte = d;
      }
      conditions.push({
        OR: [
          { contactTime: dateCond },
          { updatedAt: dateCond }
        ]
      });
    }

    // Search keyword
    if (search && String(search).trim()) {
      const s = String(search).trim();
      conditions.push({
        OR: [
          { ticketCode: { contains: s, mode: 'insensitive' } },
          { customerName: { contains: s, mode: 'insensitive' } },
          { customerPhone: { contains: s } },
          { secondaryPhones: { contains: s } },
          { address: { contains: s, mode: 'insensitive' } },
          { serialNumber: { contains: s, mode: 'insensitive' } },
          { customerSupportDetail: { contains: s, mode: 'insensitive' } },
          { consultationNote: { contains: s, mode: 'insensitive' } },
          { productName: { contains: s, mode: 'insensitive' } }
        ]
      });
    }

    const where = conditions.length > 0 ? { AND: conditions } : {};
    const baseCountWhere = !isSuper ? { createdById: user.id } : {};

    // Parallel: fetch tickets + count + status badges
    const [tickets, totalCount, statusCounts] = await Promise.all([
      prisma.hotlineTicket.findMany({
        where,
        include: {
          createdBy: { select: { id: true, fullName: true, email: true, role: true } },
          handlerUser: { select: { id: true, fullName: true, email: true, role: true } },
          convertedOrder: { select: { id: true, pancakeOrderId: true, billFullName: true, adminStatus: true } }
        },
        orderBy: { [String(sortBy)]: String(sortOrder).toLowerCase() === 'asc' ? 'asc' : 'desc' },
        skip,
        take: limitNum
      }),
      prisma.hotlineTicket.count({ where }),
      prisma.hotlineTicket.groupBy({
        by: ['status'],
        where: baseCountWhere,
        _count: { status: true }
      })
    ]);

    // Build badge counts map
    const badgeCounts: Record<string, number> = {};
    let totalAll = 0;
    for (const sc of statusCounts) {
      badgeCounts[sc.status] = sc._count.status;
      totalAll += sc._count.status;
    }
    badgeCounts['TỔNG YÊU CẦU'] = totalAll;

    return res.json({
      tickets,
      totalCount,
      badgeCounts,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(totalCount / limitNum)
    });
  } catch (error: any) {
    console.error('[getHotlineTickets] Error:', error);
    return res.status(500).json({ error: 'Lỗi lấy danh sách yêu cầu hotline', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  POST /api/hotlines - Tạo phiếu Yêu cầu Hotline (Phase 2)
// ═══════════════════════════════════════════════════

/**
 * Sinh mã ticketCode tự động: HL + YYYYMMDDHHmm + 4 số thứ tự
 */
async function generateTicketCode(): Promise<string> {
  const now = new Date();
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const dateStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const prefix = `HL${dateStr}`;

  const lastTicket = await prisma.hotlineTicket.findFirst({
    where: { ticketCode: { startsWith: prefix } },
    orderBy: { ticketCode: 'desc' },
    select: { ticketCode: true }
  });

  let seq = 1;
  if (lastTicket && lastTicket.ticketCode) {
    const lastSeq = parseInt(lastTicket.ticketCode.slice(-4));
    if (!isNaN(lastSeq)) seq = lastSeq + 1;
  }

  return `${prefix}${pad(seq, 4)}`;
}

export async function createHotlineTicket(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) return res.status(401).json({ error: 'Chưa đăng nhập' });

    // Chặn KTV và DEV
    if (user.role === 'KTV' || user.role === 'DEV') {
      return res.status(403).json({ error: 'Vai trò của bạn không được phép tạo yêu cầu Hotline' });
    }

    const {
      customerName, customerPhone, secondaryPhones, email, dateOfBirth,
      provinceName, address, source, channel, productName, serialNumber,
      serviceRequestType, customerSupportDetail, attachmentUrls,
      targetTeam, handlerUserId
    } = req.body;

    // Validate required fields
    if (!customerName || !customerPhone || !provinceName || !source || !productName || !serviceRequestType || !customerSupportDetail || !targetTeam) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ các trường bắt buộc (*)' });
    }

    const ticketCode = await generateTicketCode();

    const ticket = await prisma.hotlineTicket.create({
      data: {
        ticketCode,
        customerName,
        customerPhone,
        secondaryPhones: secondaryPhones || null,
        email: email || null,
        dateOfBirth: dateOfBirth || null,
        provinceName,
        address: address || null,
        source,
        channel: channel || null,
        productName: (productName || '').replace(/^PROD:\s*/i, '').trim(),
        serialNumber: serialNumber || null,
        serviceRequestType,
        customerSupportDetail,
        attachmentUrls: attachmentUrls || [],
        createdById: user.id,
        targetTeam,
        // Mặc định: Người xử lý yêu cầu là người được nhóm 2 chọn, được phân bổ hoặc mặc định là người điền thông tin
        handlerUserId: handlerUserId || user.id,
        status: 'Chưa thực hiện'
      },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true, role: true } },
        handlerUser: { select: { id: true, fullName: true, email: true, role: true } }
      }
    });

    broadcastEvent('HOTLINE_TICKET_CREATED', { id: ticket.id });
    return res.status(201).json(ticket);
  } catch (error: any) {
    console.error('[createHotlineTicket] Error:', error);
    return res.status(500).json({ error: 'Lỗi tạo yêu cầu hotline', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  GET /api/hotlines/:id - Chi tiết phiếu
// ═══════════════════════════════════════════════════

export async function getHotlineTicketById(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) return res.status(401).json({ error: 'Chưa đăng nhập' });

    const id = req.params.id as string;
    const ticket = await prisma.hotlineTicket.findUnique({
      where: { id },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true, role: true } },
        handlerUser: { select: { id: true, fullName: true, email: true, role: true } },
        convertedOrder: { select: { id: true, pancakeOrderId: true, billFullName: true, adminStatus: true } },
        notesHistory: { orderBy: { createdAt: 'desc' } },
        feedbackHistory: { orderBy: { createdAt: 'desc' } }
      }
    });

    if (!ticket) return res.status(404).json({ error: 'Không tìm thấy phiếu yêu cầu hotline' });

    // Kiểm tra quyền hạn: Sales, Sales Supervisor, Staff chỉ được xem phiếu do chính mình tạo
    if (!isHotlineSuperUser(user.role) && ticket.createdById !== user.id) {
      return res.status(403).json({ error: 'Bạn chỉ có quyền xem phiếu yêu cầu hotline do chính mình tạo' });
    }

    return res.json(ticket);
  } catch (error: any) {
    console.error('[getHotlineTicketById] Error:', error);
    return res.status(500).json({ error: 'Lỗi lấy chi tiết phiếu', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  PUT /api/hotlines/:id - Cập nhật phiếu (Phase 2 sửa lại)
// ═══════════════════════════════════════════════════

export async function updateHotlineTicket(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) return res.status(401).json({ error: 'Chưa đăng nhập' });

    const id = req.params.id as string;
    const existing = await prisma.hotlineTicket.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phiếu' });

    // Kiểm tra quyền hạn: Sales, Sales Supervisor, Staff chỉ được chỉnh sửa phiếu do chính mình tạo
    if (!isHotlineSuperUser(user.role) && existing.createdById !== user.id) {
      return res.status(403).json({ error: 'Bạn chỉ có quyền chỉnh sửa phiếu yêu cầu hotline do chính mình tạo' });
    }

    const {
      customerName, customerPhone, secondaryPhones, email, dateOfBirth,
      provinceName, address, source, channel, productName, serialNumber,
      serviceRequestType, customerSupportDetail, attachmentUrls,
      targetTeam, handlerUserId
    } = req.body;

    const ticket = await prisma.hotlineTicket.update({
      where: { id },
      data: {
        ...(customerName && { customerName }),
        ...(customerPhone && { customerPhone }),
        ...(secondaryPhones !== undefined && { secondaryPhones }),
        ...(email !== undefined && { email }),
        ...(dateOfBirth !== undefined && { dateOfBirth }),
        ...(provinceName && { provinceName }),
        ...(address !== undefined && { address }),
        ...(source && { source }),
        ...(channel !== undefined && { channel }),
        ...(productName && { productName: productName.replace(/^PROD:\s*/i, '').trim() }),
        ...(serialNumber !== undefined && { serialNumber }),
        ...(serviceRequestType && { serviceRequestType }),
        ...(customerSupportDetail && { customerSupportDetail }),
        ...(attachmentUrls && { attachmentUrls }),
        ...(targetTeam && { targetTeam }),
        ...(handlerUserId !== undefined && { handlerUserId: handlerUserId || null }),
        // Nếu Phase 2 gửi lại sau khi bị trả về → chuyển lại trạng thái Chưa thực hiện
        ...(existing.status === 'ĐANG CHỜ NHÓM 2 PHẢN HỒI' && { status: 'Chưa thực hiện' })
      },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true, role: true } },
        handlerUser: { select: { id: true, fullName: true, email: true, role: true } }
      }
    });

    broadcastEvent('HOTLINE_TICKET_UPDATED', { id: ticket.id });
    return res.json(ticket);
  } catch (error: any) {
    console.error('[updateHotlineTicket] Error:', error);
    return res.status(500).json({ error: 'Lỗi cập nhật phiếu', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  POST /api/hotlines/:id/assign - Phân bổ phiếu
// ═══════════════════════════════════════════════════

export async function assignHotlineTicket(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) return res.status(401).json({ error: 'Chưa đăng nhập' });

    // Chỉ HOTLINE, ADMIN, COORDINATOR
    if (!['HOTLINE', 'ADMIN', 'COORDINATOR'].includes(user.role)) {
      return res.status(403).json({ error: 'Bạn không có quyền phân bổ yêu cầu hotline' });
    }

    const id = req.params.id as string;
    const { targetTeam, handlerUserId } = req.body;

    if (!targetTeam) return res.status(400).json({ error: 'Vui lòng chọn Team nhận yêu cầu' });

    const existing = await prisma.hotlineTicket.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phiếu' });

    // Lấy thông tin handler user nếu có
    let handlerName = '';
    if (handlerUserId) {
      const handler = await prisma.user.findUnique({ where: { id: handlerUserId }, select: { fullName: true, email: true } });
      handlerName = handler ? `${handler.fullName} (${handler.email || ''})` : '';
    }

    const [ticket] = await prisma.$transaction([
      prisma.hotlineTicket.update({
        where: { id },
        data: { targetTeam, handlerUserId: handlerUserId || null },
        include: {
          createdBy: { select: { id: true, fullName: true, email: true, role: true } },
          handlerUser: { select: { id: true, fullName: true, email: true, role: true } }
        }
      }),
      prisma.hotlineTicketFeedbackHistory.create({
        data: {
          ticketId: id,
          userId: user.id,
          userName: user.fullName,
          action: 'ASSIGN',
          feedback: `Phân bổ cho team "${targetTeam}"${handlerName ? ` - Người nhận: ${handlerName}` : ''}`
        }
      })
    ]);

    broadcastEvent('HOTLINE_TICKET_UPDATED', { id: ticket.id });
    return res.json(ticket);
  } catch (error: any) {
    console.error('[assignHotlineTicket] Error:', error);
    return res.status(500).json({ error: 'Lỗi phân bổ phiếu', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  POST /api/hotlines/:id/convert-to-order - Đẩy sang Ca dịch vụ
// ═══════════════════════════════════════════════════

export async function convertToServiceOrder(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) return res.status(401).json({ error: 'Chưa đăng nhập' });

    if (!['HOTLINE', 'ADMIN', 'COORDINATOR'].includes(user.role)) {
      return res.status(403).json({ error: 'Bạn không có quyền chuyển yêu cầu thành ca dịch vụ' });
    }

    const id = req.params.id as string;
    const existing = await prisma.hotlineTicket.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phiếu' });
    if (existing.status.toLowerCase() === 'đã chuyển yêu cầu') {
      return res.status(400).json({ error: 'Phiếu này đã được chuyển thành ca dịch vụ trước đó' });
    }

    // Sinh pancakeOrderId giả (negative) cho đơn thủ công từ hotline
    const lastOrder = await prisma.order.findFirst({ orderBy: { pancakeOrderId: 'asc' }, select: { pancakeOrderId: true } });
    const newPancakeId = lastOrder && lastOrder.pancakeOrderId < 0 ? lastOrder.pancakeOrderId - 1 : -1;

    // Parse address/province từ phiếu hotline
    const addressParts: any = {};
    if (existing.address) {
      addressParts.full_address = existing.address;
    }
    if (existing.provinceName) {
      addressParts.province = existing.provinceName;
    }

    // Tìm hoặc tự tạo hồ sơ Khách hàng tương ứng với SĐT
    let customerId: string | null = null;
    if (existing.customerPhone) {
      const cleanPhone = existing.customerPhone.trim();
      const foundCust = await prisma.customer.findFirst({
        where: { phoneNumber: cleanPhone }
      });
      if (foundCust) {
        customerId = foundCust.id;
      } else {
        const newCust = await prisma.customer.create({
          data: {
            fullName: existing.customerName || 'Khách hàng Hotline',
            phoneNumber: cleanPhone,
            address: existing.address || null,
            provinceName: existing.provinceName || null
          }
        });
        customerId = newCust.id;
      }
    }

    // Tạo Ca dịch vụ mới
    const [order, ticket] = await prisma.$transaction([
      prisma.order.create({
        data: {
          pancakeOrderId: newPancakeId,
          customerId,
          billFullName: existing.customerName,
          billPhoneNumber: existing.customerPhone,
          shippingAddress: addressParts,
          note: existing.consultationNote || existing.customerSupportDetail || null,
          adminStatus: 'chờ xử lý',
          workType: existing.serviceRequestType || null,
          pancakeCreatedAt: new Date(),
          rawData: { source: 'hotline', hotlineTicketId: existing.id, hotlineTicketCode: existing.ticketCode }
        }
      }),
      prisma.hotlineTicket.update({
        where: { id },
        data: {
          status: 'Đã chuyển yêu cầu',
          convertedOrderId: undefined // will be set below
        }
      }),
      prisma.hotlineTicketFeedbackHistory.create({
        data: {
          ticketId: id,
          userId: user.id,
          userName: user.fullName,
          action: 'CONVERT_ORDER',
          feedback: `Đã chuyển thành ca dịch vụ mới`
        }
      })
    ]);

    // Link convertedOrderId
    await prisma.hotlineTicket.update({
      where: { id },
      data: { convertedOrderId: order.id }
    });

    return res.json({ ticket: { ...ticket, convertedOrderId: order.id }, order });
  } catch (error: any) {
    console.error('[convertToServiceOrder] Error:', error);
    return res.status(500).json({ error: 'Lỗi chuyển yêu cầu thành ca dịch vụ', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  POST /api/hotlines/:id/verify - Phase 3 Verify & Xử lý
// ═══════════════════════════════════════════════════

export async function verifyHotlineTicketPhase3(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) return res.status(401).json({ error: 'Chưa đăng nhập' });

    // Chỉ HOTLINE, ADMIN, COORDINATOR
    if (!['HOTLINE', 'ADMIN', 'COORDINATOR'].includes(user.role)) {
      return res.status(403).json({ error: 'Bạn không có quyền xử lý Phase 3' });
    }

    const id = req.params.id as string;
    const {
      action,           // VERIFY_APPROVE, REJECT_TO_PHASE2, CANCEL
      status,           // Nếu muốn đổi trạng thái cụ thể
      phase3RequestType,
      phase3ServiceType,
      sparePartName,
      consultationNote,
      feedback          // Nội dung phản hồi bước 3
    } = req.body;

    const existing = await prisma.hotlineTicket.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phiếu' });

    const updateData: any = {
      contactTime: new Date(),
      ...(phase3RequestType && { phase3RequestType }),
      ...(phase3ServiceType && { phase3ServiceType }),
      ...(sparePartName !== undefined && { sparePartName }),
      ...(feedback && { phase3Feedback: feedback }),
      ...(action && { phase3Action: action }),
      // Lưu thông tin người xử lý ở nhóm 3 nếu phiếu chưa có người xử lý
      ...(!existing.handlerUserId && { handlerUserId: user.id })
    };

    // Lưu ghi chú tư vấn nếu có
    if (consultationNote) {
      updateData.consultationNote = consultationNote;
      await prisma.hotlineTicketNoteHistory.create({
        data: {
          ticketId: id,
          userId: user.id,
          userName: user.fullName,
          note: consultationNote
        }
      });
    }

    // Xử lý theo hành động
    switch (action) {
      case 'VERIFY_APPROVE':
        updateData.status = status || 'CHƯA THỰC HIỆN';
        break;
      case 'REJECT_TO_PHASE2':
        updateData.status = 'ĐANG CHỜ NHÓM 2 PHẢN HỒI';
        break;
      case 'CANCEL':
        updateData.status = 'ĐÃ HỦY';
        break;
      default:
        // Cho phép đổi trạng thái trực tiếp
        if (status && HOTLINE_STATUSES.includes(status)) {
          updateData.status = status;
        }
        break;
    }

    const [ticket] = await prisma.$transaction([
      prisma.hotlineTicket.update({
        where: { id },
        data: updateData,
        include: {
          createdBy: { select: { id: true, fullName: true, email: true, role: true } },
          handlerUser: { select: { id: true, fullName: true, email: true, role: true } },
          convertedOrder: { select: { id: true, pancakeOrderId: true, billFullName: true, adminStatus: true } }
        }
      }),
      prisma.hotlineTicketFeedbackHistory.create({
        data: {
          ticketId: id,
          userId: user.id,
          userName: user.fullName,
          action: action || 'STATUS_CHANGE',
          feedback: feedback || `Đổi trạng thái sang "${updateData.status || existing.status}"`
        }
      })
    ]);

    broadcastEvent('HOTLINE_TICKET_UPDATED', { id: ticket.id });
    return res.json(ticket);
  } catch (error: any) {
    console.error('[verifyHotlineTicketPhase3] Error:', error);
    return res.status(500).json({ error: 'Lỗi xử lý Phase 3', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  DELETE /api/hotlines/:id - Xóa phiếu
// ═══════════════════════════════════════════════════

export async function deleteHotlineTicket(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) return res.status(401).json({ error: 'Chưa đăng nhập' });
    if (!['ADMIN', 'DEV'].includes(user.role)) {
      return res.status(403).json({ error: 'Chỉ Admin/Dev được phép xóa phiếu' });
    }

    const id = req.params.id as string;
    await prisma.hotlineTicket.delete({ where: { id } });
    broadcastEvent('HOTLINE_TICKET_DELETED', { id });
    return res.json({ success: true, message: 'Đã xóa phiếu yêu cầu hotline' });
  } catch (error: any) {
    console.error('[deleteHotlineTicket] Error:', error);
    return res.status(500).json({ error: 'Lỗi xóa phiếu', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  GET /api/hotlines/handlers - Lấy DS User có role HOTLINE/ADMIN/COORDINATOR cho dropdown phân bổ
// ═══════════════════════════════════════════════════

export async function getHotlineHandlers(req: Request, res: Response) {
  try {
    const { team } = req.query;
    const where: any = { isActive: true };

    if (team && String(team) !== 'ALL') {
      const t = String(team).trim();
      const teamRoleMap: Record<string, any> = {
        'Hotline': {
          OR: [
            { role: 'HOTLINE' },
            { group: { contains: 'Hotline', mode: 'insensitive' } }
          ]
        },
        'Coordinator': {
          OR: [
            { role: 'COORDINATOR' },
            { group: { contains: 'Coordinator', mode: 'insensitive' } },
            { group: { contains: 'Điều phối', mode: 'insensitive' } }
          ]
        },
        'Admin': {
          OR: [
            { role: 'ADMIN' },
            { group: { contains: 'Admin', mode: 'insensitive' } }
          ]
        },
        'Kỹ thuật': {
          OR: [
            { role: 'KTV' },
            { group: { contains: 'Kỹ thuật', mode: 'insensitive' } }
          ]
        },
        'KTV': { role: 'KTV' },
        'Saler': { role: { in: ['SALER', 'SALE_SUPERVISOR'] } },
        'Sales': { role: { in: ['SALER', 'SALE_SUPERVISOR'] } }
      };

      const teamCondition = teamRoleMap[t];
      if (teamCondition) {
        Object.assign(where, teamCondition);
      } else {
        where.OR = [
          { role: { in: ['HOTLINE', 'ADMIN', 'COORDINATOR', 'STAFF', 'KTV', 'SALER', 'SALE_SUPERVISOR'] } },
          { group: { contains: t, mode: 'insensitive' } }
        ];
      }
    } else {
      where.role = { in: ['HOTLINE', 'ADMIN', 'COORDINATOR', 'STAFF', 'KTV', 'SALER', 'SALE_SUPERVISOR'] };
    }

    let users = await prisma.user.findMany({
      where,
      select: { id: true, fullName: true, email: true, role: true, phoneNumber: true, group: true },
      orderBy: { fullName: 'asc' }
    });

    // Fallback: Nếu team cụ thể chưa có thành viên nào trong DB, lấy Admin/Coordinator để không bị rỗng
    if (users.length === 0 && team && String(team) !== 'ALL') {
      users = await prisma.user.findMany({
        where: { isActive: true, role: { in: ['HOTLINE', 'ADMIN', 'COORDINATOR'] } },
        select: { id: true, fullName: true, email: true, role: true, phoneNumber: true, group: true },
        orderBy: { fullName: 'asc' }
      });
    }

    return res.json(users);
  } catch (error: any) {
    console.error('[getHotlineHandlers] Error:', error);
    return res.status(500).json({ error: 'Lỗi lấy danh sách người xử lý', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  POST /api/hotlines/public/create-support - Tạo ticket Hỗ trợ kỹ thuật Public từ Webapp
// ═══════════════════════════════════════════════════

export async function createPublicTechSupportTicket(req: Request, res: Response) {
  try {
    const {
      customerName, customerPhone, secondaryPhones, email,
      provinceName, address, productName, serialNumber,
      serviceRequestType, customerSupportDetail, attachmentUrls
    } = req.body;

    if (!customerName || !customerPhone || !provinceName || !address || !productName || !serviceRequestType || !customerSupportDetail) {
      return res.status(400).json({ error: 'Vui lòng điền đầy đủ các trường bắt buộc (*)' });
    }

    // Tìm admin user làm người tạo mặc định cho ticket public từ Webapp
    const systemUser = await prisma.user.findFirst({
      where: { role: 'ADMIN' },
      select: { id: true }
    });

    if (!systemUser) {
      return res.status(500).json({ error: 'Hệ thống chưa thiết lập tài khoản Admin' });
    }

    // Sinh mã ticket HL YYYYMMDD XXXX
    const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const prefix = `HL${todayStr}`;
    
    const lastTicket = await prisma.hotlineTicket.findFirst({
      where: { ticketCode: { startsWith: prefix } },
      orderBy: { ticketCode: 'desc' },
      select: { ticketCode: true }
    });

    let seq = 1;
    if (lastTicket && lastTicket.ticketCode) {
      const lastSeq = parseInt(lastTicket.ticketCode.slice(-4));
      if (!isNaN(lastSeq)) seq = lastSeq + 1;
    }
    const ticketCode = `${prefix}${seq.toString().padStart(4, '0')}`;

    const ticket = await prisma.hotlineTicket.create({
      data: {
        ticketCode,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        secondaryPhones: secondaryPhones ? secondaryPhones.trim() : null,
        email: email ? email.trim() : null,
        provinceName,
        address: address.trim(),
        source: 'Webapp (Hỗ trợ kỹ thuật)',
        channel: 'Webapp',
        productName: (productName || '').replace(/^PROD:\s*/i, '').trim(),
        serialNumber: serialNumber ? serialNumber.trim() : null,
        serviceRequestType,
        customerSupportDetail: customerSupportDetail.trim(),
        attachmentUrls: attachmentUrls || [],
        status: 'Chưa thực hiện',
        createdById: systemUser.id,
        targetTeam: 'Hotline'
      }
    });

    broadcastEvent('HOTLINE_TICKET_CREATED', { id: ticket.id });

    return res.status(201).json({
      success: true,
      message: 'Gửi yêu cầu hỗ trợ kỹ thuật thành công. Bộ phận Hotline/Kỹ thuật sẽ liên hệ lại với bạn trong thời gian sớm nhất!',
      ticketCode: ticket.ticketCode
    });
  } catch (error: any) {
    console.error('[createPublicTechSupportTicket] Error:', error);
    return res.status(500).json({ error: 'Lỗi tạo yêu cầu hỗ trợ kỹ thuật', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  GET /api/hotlines/public/devices - Cây danh mục Sản phẩm/Thiết bị Public (Không gồm lõi lọc/linh kiện)
// ═══════════════════════════════════════════════════

const DEVICE_FALLBACK_IMAGES: Record<string, string> = {
  'Máy lọc không khí Airplus KJ260': 'https://content.pancake.vn/2-2603/2026/3/9/f96594a1e3dd08a58b3390bd37876600d47f363d.jpg',
  'Máy lọc không khí Xiaomi Smart Air Purifier 4 Compact': 'https://i02.appmifile.com/mi-com-product/fly-birds/m/xiaomi-smart-air-purifier-4-compact/3d38a4f14d88ba3c0d860fccc54981f7.jpg',
  'Máy lọc nước Classic': 'https://cdn11.dienmaycholon.vn/filewebdmclnew/DMCL21/Picture/Apro/Apro_product_30948/may-loc-nuoc-un_main_322_450.png.webp',
  'Máy lọc nước Delica UR5440': 'https://cdn11.dienmaycholon.vn/filewebdmclnew/DMCL21/Picture/Apro/Apro_product_31119/may-loc-nuoc-pureit-delica-ur5440-main-31119.png',
  'Máy lọc nước Delica UR5640': 'https://cdn11.dienmaycholon.vn/filewebdmclnew/DMCL21/Picture/Apro/Apro_product_31112/may-loc-nuoc-pureit-delica-ur5640-main-322306.png',
  'Máy lọc nước Delica UR5840': 'https://unileverpureit.vn/wp-content/uploads/2022/06/May-loc-nuoc-Pureit-am-tu-bep-Delica-UR5840.png',
  'Máy lọc nước Lavita CR5240': 'https://unileverpureit.vn/wp-content/uploads/2022/05/May-Loc-Nuoc-Nong-Thong-Minh-Lavita.png',
  'Máy lọc nước Tanka UR3140': 'https://cdn.nguyenkimmall.com/images/detailed/755/10050105-may-loc-nuoc-pureit-tanka-ur3140-1.jpg',
  'Máy lọc nước Truliva Lavita CR-ZX5170': 'https://content.pancake.vn/2-2607/2026/7/23/f2755c464585f26f476a0e62259bb2038516a0c8.jpg',
  'Máy lọc nước Truliva Lavita CR3170': 'https://unileverpureit.vn/wp-content/uploads/2022/05/May-Loc-Nuoc-Nong-Thong-Minh-Lavita.png',
  'Máy lọc nước Truliva UR3626': 'https://content.pancake.vn/2-2604/2026/4/17/39b464f0b25d284c24511736754af7f0f9339b0b.png',
  'Máy lọc nước Truliva UR3626 + Vòi nóng': 'https://content.pancake.vn/2-2604/2026/4/17/39b464f0b25d284c24511736754af7f0f9339b0b.png',
  'Máy lọc nước Truliva UR3626 + Vòi đen nước thường': 'https://content.pancake.vn/2-2604/2026/4/17/39b464f0b25d284c24511736754af7f0f9339b0b.png',
  'Máy lọc nước Truliva UR5676': 'https://content.pancake.vn/2-2608/2026/8/14/f99da1a9790fb3c91658f5acd4338f31f3ad9736.png',
  'Máy lọc nước Truliva UR5840': 'https://content.pancake.vn/2-2604/2026/4/17/12da1b6fe07886ae1e01f897cf3f18375fde6c31.png',
  'Máy lọc nước Truliva UR61096H': 'https://content.pancake.vn/2-2604/2026/4/17/15147a0a3a011bb424fde9a88fdbdca7ef7df60e.png',
  'Máy lọc nước Ultima Black': 'https://pureitvietnam.com/wp-content/uploads/2023/06/May-loc-nuoc-Pureit-Ultima-10-copy.jpg',
  'Máy nóng lạnh Truliva Lavita YDZ-5301D': 'https://content.pancake.vn/2-2607/2026/7/23/11e26595dc23bc9b76a55a930c9b6de05c900202.jpg',
  'Máy nóng lạnh treo tường Truliva W6412': 'https://content.pancake.vn/2-2604/2026/4/17/12395203216b3f5f40e9e820494a84df72826289.png',
  'Máy rửa rau Truliva QY/F-I20': 'https://content.pancake.vn/2-2607/2026/7/1/f4a302dfebe14b2447b0bf91d7d9443e75a4138e.jpg',
};

export async function getPublicSupportDevices(req: Request, res: Response) {
  try {
    const allProducts = await prisma.product.findMany({
      select: { name: true, category: true, sku: true, imageUrl: true, rawData: true },
      orderBy: { name: 'asc' }
    });

    const EXCLUDE_PREFIXES = [
      '(N)', 'Biến áp', 'Bơm', 'Bộ GKK', 'Bộ dụng cụ', 'Bộ gia nhiệt', 'Bộ vòi',
      'Bộ lọc Casa', 'Bộ lọc Classic', 'Bộ lọc Excella', 'Bộ lọc nước',
      'Chảo', 'Cảm biến', 'Cụm van', 'Gói dịch vụ', 'Khay', 'Mạch', 'Nắp',
      'Nồi', 'Túi', 'Vali', 'Van', 'Vỏ', 'Đầu vòi', 'Ống', 'Bình', 'Combo', 'Giải pháp',
      'Vòi sen', 'Máy xay', 'Bếp điện', 'Truliva Trial'
    ];

    const filteredProducts = allProducts.filter(p => {
      const nameStr = (p.name || '').trim();
      const nameLower = nameStr.toLowerCase();
      const catLower = (p.category || '').toLowerCase();

      if (catLower.includes('lõi') || catLower.includes('loi') || catLower.includes('spare') || catLower.includes('phụ kiện') || catLower.includes('phu kien')) return false;
      if (nameLower.startsWith('lõi') || nameLower.includes('lõi lọc') || nameLower.includes('loi loc') || nameLower.includes('thay lõi') || nameLower.includes('cto') || nameLower.includes('pp 5m')) return false;

      for (const prefix of EXCLUDE_PREFIXES) {
        if (nameStr.startsWith(prefix)) return false;
      }
      return true;
    });

    const DEVICE_CATEGORIES = [
      'Device',
      'Water CT Device',
      'Water UTS Device',
      'Water WM Device',
      'Air CT Device',
      'Prefilter',
      'Thiết bị khác'
    ];

    const productsList = filteredProducts.map(p => {
      const raw = (p.rawData as any) || {};
      let img = p.imageUrl || raw.images?.[0] || raw.avatar_url || raw.image || raw.variations?.[0]?.images?.[0] || raw.product?.image || raw.product?.images?.[0];
      const trimmedName = p.name.trim();
      if (!img && DEVICE_FALLBACK_IMAGES[trimmedName]) {
        img = DEVICE_FALLBACK_IMAGES[trimmedName];
      }
      return {
        name: trimmedName,
        category: p.category || 'Device',
        sku: p.sku || '',
        imageUrl: img || null
      };
    });

    // Thêm tùy chọn "Thiết bị khác"
    productsList.push({
      name: 'Thiết bị khác',
      category: 'Thiết bị khác',
      sku: 'OTHER',
      imageUrl: null
    });

    return res.json({
      categories: DEVICE_CATEGORIES,
      products: productsList
    });
  } catch (error: any) {
    console.error('[getPublicSupportDevices] Error:', error);
    return res.status(500).json({ error: 'Lỗi lấy danh sách thiết bị', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  GET /api/hotlines/export - Xuất Excel Danh Sách Hotline
// ═══════════════════════════════════════════════════

/**
 * Xuất file Excel danh sách phiếu Hotline theo bộ lọc hiện tại
 */
export async function exportHotlineTickets(req: Request, res: Response): Promise<void> {
  try {
    const user = (req as any).user;
    if (!user) {
      res.status(401).json({ error: 'Chưa đăng nhập' });
      return;
    }
    const isSuper = isHotlineSuperUser(user.role);

    const { 
      status, 
      statuses,
      serviceRequestTypes,
      productNames,
      phase3RequestTypes,
      phase3ServiceTypes,
      targetTeams,
      creatorIds,
      handlerUserIds,
      requestStartDate,
      requestEndDate,
      handledStartDate,
      handledEndDate,
      search, 
      sortBy = 'createdAt',
      sortOrder = 'desc'
    } = req.query;

    const conditions: any[] = [];

    // 1. Trạng thái
    const statusList = statuses 
      ? (typeof statuses === 'string' ? statuses.split(',') : (Array.isArray(statuses) ? statuses as string[] : []))
      : (status && String(status) !== 'ALL' ? [String(status)] : []);
    
    if (statusList.length > 0) {
      conditions.push({ status: { in: statusList } });
    }

    // 2. Yêu cầu dịch vụ
    if (serviceRequestTypes) {
      const list = typeof serviceRequestTypes === 'string' ? serviceRequestTypes.split(',') : (Array.isArray(serviceRequestTypes) ? serviceRequestTypes as string[] : []);
      if (list.length > 0) {
        conditions.push({ serviceRequestType: { in: list } });
      }
    }

    // 3. Sản phẩm
    if (productNames) {
      const list = typeof productNames === 'string' ? productNames.split(',') : (Array.isArray(productNames) ? productNames as string[] : []);
      if (list.length > 0) {
        const orProds: any[] = list.map(p => ({
          productName: { contains: p, mode: 'insensitive' }
        }));
        conditions.push({ OR: orProds });
      }
    }

    // 4. Loại yêu cầu
    if (phase3RequestTypes) {
      const list = typeof phase3RequestTypes === 'string' ? phase3RequestTypes.split(',') : (Array.isArray(phase3RequestTypes) ? phase3RequestTypes as string[] : []);
      if (list.length > 0) {
        conditions.push({ phase3RequestType: { in: list } });
      }
    }

    // 5. Loại dịch vụ
    if (phase3ServiceTypes) {
      const list = typeof phase3ServiceTypes === 'string' ? phase3ServiceTypes.split(',') : (Array.isArray(phase3ServiceTypes) ? phase3ServiceTypes as string[] : []);
      if (list.length > 0) {
        conditions.push({ phase3ServiceType: { in: list } });
      }
    }

    // 6. Người gửi yêu cầu
    // Phân quyền: Sales, Sales Supervisor, Staff chỉ xuất ticket do chính mình tạo
    if (!isSuper) {
      conditions.push({ createdById: user.id });
    } else if (creatorIds) {
      const list = typeof creatorIds === 'string' ? creatorIds.split(',') : (Array.isArray(creatorIds) ? creatorIds as string[] : []);
      if (list.length > 0) {
        conditions.push({ createdById: { in: list } });
      }
    }

    // 7. Thời gian gửi yêu cầu
    if (requestStartDate || requestEndDate) {
      const dateCond: any = {};
      if (requestStartDate) {
        const d = new Date(String(requestStartDate));
        d.setHours(0, 0, 0, 0);
        dateCond.gte = d;
      }
      if (requestEndDate) {
        const d = new Date(String(requestEndDate));
        d.setHours(23, 59, 59, 999);
        dateCond.lte = d;
      }
      conditions.push({
        OR: [
          { requestTime: dateCond },
          { createdAt: dateCond }
        ]
      });
    }

    // 8. Team xử lý yêu cầu
    if (targetTeams) {
      const list = typeof targetTeams === 'string' ? targetTeams.split(',') : (Array.isArray(targetTeams) ? targetTeams as string[] : []);
      if (list.length > 0) {
        conditions.push({ targetTeam: { in: list } });
      }
    }

    // 9. Người xử lý yêu cầu
    if (handlerUserIds) {
      const list = typeof handlerUserIds === 'string' ? handlerUserIds.split(',') : (Array.isArray(handlerUserIds) ? handlerUserIds as string[] : []);
      if (list.length > 0) {
        const hasUnassigned = list.includes('null') || list.includes('unassigned');
        const actualIds = list.filter(id => id && id !== 'null' && id !== 'unassigned');
        if (hasUnassigned && actualIds.length > 0) {
          conditions.push({
            OR: [
              { handlerUserId: { in: actualIds } },
              { handlerUserId: null }
            ]
          });
        } else if (hasUnassigned) {
          conditions.push({ handlerUserId: null });
        } else {
          conditions.push({ handlerUserId: { in: actualIds } });
        }
      }
    }

    // 10. Thời gian xử lý yêu cầu
    if (handledStartDate || handledEndDate) {
      const dateCond: any = {};
      if (handledStartDate) {
        const d = new Date(String(handledStartDate));
        d.setHours(0, 0, 0, 0);
        dateCond.gte = d;
      }
      if (handledEndDate) {
        const d = new Date(String(handledEndDate));
        d.setHours(23, 59, 59, 999);
        dateCond.lte = d;
      }
      conditions.push({
        OR: [
          { contactTime: dateCond },
          { updatedAt: dateCond }
        ]
      });
    }

    // Tìm kiếm text
    if (search && String(search).trim()) {
      const s = String(search).trim();
      conditions.push({
        OR: [
          { ticketCode: { contains: s, mode: 'insensitive' } },
          { customerName: { contains: s, mode: 'insensitive' } },
          { customerPhone: { contains: s } },
          { secondaryPhones: { contains: s } },
          { address: { contains: s, mode: 'insensitive' } },
          { serialNumber: { contains: s, mode: 'insensitive' } },
          { customerSupportDetail: { contains: s, mode: 'insensitive' } },
          { consultationNote: { contains: s, mode: 'insensitive' } },
          { productName: { contains: s, mode: 'insensitive' } }
        ]
      });
    }

    const where = conditions.length > 0 ? { AND: conditions } : {};

    const tickets = await prisma.hotlineTicket.findMany({
      where,
      include: {
        createdBy: { select: { id: true, fullName: true, email: true, role: true } },
        handlerUser: { select: { id: true, fullName: true, email: true, role: true } },
        convertedOrder: { select: { id: true, pancakeOrderId: true, billFullName: true, adminStatus: true } }
      },
      orderBy: { [String(sortBy)]: String(sortOrder).toLowerCase() === 'asc' ? 'asc' : 'desc' }
    });

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Danh sách Hotline');

    worksheet.columns = [
      { header: 'STT', key: 'stt', width: 8 },
      { header: 'Mã Ticket', key: 'ticketCode', width: 18 },
      { header: 'Khách hàng', key: 'customerName', width: 25 },
      { header: 'Số điện thoại', key: 'customerPhone', width: 16 },
      { header: 'SĐT phụ', key: 'secondaryPhones', width: 16 },
      { header: 'Tỉnh / Thành phố', key: 'provinceName', width: 20 },
      { header: 'Địa chỉ cụ thể', key: 'address', width: 35 },
      { header: 'Sản phẩm', key: 'productName', width: 30 },
      { header: 'Số Serial', key: 'serialNumber', width: 20 },
      { header: 'Yêu cầu dịch vụ', key: 'serviceRequestType', width: 22 },
      { header: 'Loại yêu cầu (P3)', key: 'phase3RequestType', width: 20 },
      { header: 'Loại dịch vụ (P3)', key: 'phase3ServiceType', width: 20 },
      { header: 'Linh kiện (P3)', key: 'sparePartName', width: 25 },
      { header: 'Nội dung KH yêu cầu', key: 'customerSupportDetail', width: 40 },
      { header: 'Ghi chú tư vấn (P2)', key: 'consultationNote', width: 35 },
      { header: 'Phản hồi P3', key: 'phase3Feedback', width: 35 },
      { header: 'Trạng thái', key: 'status', width: 20 },
      { header: 'Nguồn tiếp nhận', key: 'source', width: 20 },
      { header: 'Team xử lý', key: 'targetTeam', width: 18 },
      { header: 'Người xử lý', key: 'handlerUser', width: 22 },
      { header: 'Người tạo', key: 'createdBy', width: 22 },
      { header: 'Mã đơn chuyển đổi', key: 'convertedOrder', width: 20 },
      { header: 'Thời gian tạo', key: 'createdAt', width: 22 },
      { header: 'Thời gian liên hệ/xử lý', key: 'contactTime', width: 22 },
    ];

    const headerRow = worksheet.getRow(1);
    headerRow.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1B3A6B' }
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
    headerRow.height = 28;

    const formatDateTime = (dateVal: any) => {
      if (!dateVal) return '';
      const d = new Date(dateVal);
      if (isNaN(d.getTime())) return '';
      return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };

    tickets.forEach((t, idx) => {
      const row = worksheet.addRow({
        stt: idx + 1,
        ticketCode: t.ticketCode || '',
        customerName: t.customerName || '',
        customerPhone: t.customerPhone || '',
        secondaryPhones: t.secondaryPhones || '',
        provinceName: t.provinceName || '',
        address: t.address || '',
        productName: (t.productName || '').replace(/^PROD:\s*/i, ''),
        serialNumber: t.serialNumber || '',
        serviceRequestType: t.serviceRequestType || '',
        phase3RequestType: t.phase3RequestType || '',
        phase3ServiceType: t.phase3ServiceType || '',
        sparePartName: t.sparePartName || '',
        customerSupportDetail: t.customerSupportDetail || '',
        consultationNote: t.consultationNote || '',
        phase3Feedback: t.phase3Feedback || '',
        status: t.status || '',
        source: t.source || '',
        targetTeam: t.targetTeam || '',
        handlerUser: t.handlerUser?.fullName || '',
        createdBy: t.createdBy?.fullName || '',
        convertedOrder: t.convertedOrder?.pancakeOrderId ? `#${t.convertedOrder.pancakeOrderId}` : '',
        createdAt: formatDateTime(t.createdAt),
        contactTime: formatDateTime(t.contactTime || t.updatedAt),
      });

      row.getCell('stt').alignment = { horizontal: 'center' };
      row.getCell('ticketCode').alignment = { horizontal: 'center' };
      row.getCell('customerPhone').alignment = { horizontal: 'center' };
      row.getCell('status').alignment = { horizontal: 'center' };
      row.getCell('createdAt').alignment = { horizontal: 'center' };
      row.getCell('contactTime').alignment = { horizontal: 'center' };
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename=' + encodeURIComponent(`Danh_sach_Yeu_cau_Hotline_${new Date().toISOString().slice(0,10)}.xlsx`)
    );

    await workbook.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('[exportHotlineTickets] Error:', error);
    res.status(500).json({ error: 'Lỗi xuất file Excel yêu cầu Hotline', details: error.message });
  }
}

// ═══════════════════════════════════════════════════
//  POST /api/hotlines/legacy-history
//  Nhân viên tự nhập thông tin lịch sử dịch vụ khách hàng
//  vào mục "Tra cứu lịch sử khách hàng" (bảng legacy_service_histories)
// ═══════════════════════════════════════════════════

const MANUAL_LEGACY_BATCH = 'manual_hotline_input';

const ALLOWED_LEGACY_WORK_TYPES = new Set([
  'Bảo hành',
  'Giao hàng',
  'Giao hàng và lắp đặt',
  'Giao hàng và Lắp đặt',
  'Lắp đặt',
  'Thay lọc',
  'Sửa chữa'
]);

const ALLOWED_LEGACY_STATUSES = new Set([
  'Hoàn thành',
  'Chờ xử lý',
  'Đang thực hiện',
  'Hủy đơn',
  'Đổi hoàn'
]);

const MIN_HISTORY_TIMESTAMP = new Date('2010-01-01T00:00:00.000Z').getTime();

function parseOptionalString(
  raw: unknown,
  fieldLabel: string,
  maxLen: number,
  allowNewlines = false
): { value: string | null; error?: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { value: null };
  }
  if (typeof raw !== 'string') {
    return { value: null, error: `${fieldLabel} phải là chuỗi ký tự hợp lệ` };
  }
  const cleaned = allowNewlines
    ? raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim()
    : raw.replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return { value: null };
  if (cleaned.length > maxLen) {
    return { value: null, error: `${fieldLabel} không được vượt quá ${maxLen} ký tự` };
  }
  return { value: cleaned };
}

function parseOptionalDate(
  raw: unknown,
  fieldLabel: string,
  maxTimestamp: number
): { value: Date | null; error?: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { value: null };
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return { value: null, error: `${fieldLabel} không đúng định dạng ngày giờ` };
  }
  const d = new Date(raw);
  const ts = d.getTime();
  if (Number.isNaN(ts)) {
    return { value: null, error: `${fieldLabel} không hợp lệ` };
  }
  if (ts < MIN_HISTORY_TIMESTAMP || ts > maxTimestamp) {
    return { value: null, error: `${fieldLabel} nằm ngoài phạm vi thời gian hợp lệ` };
  }
  return { value: d };
}

export async function createLegacyServiceHistory(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    if (!user) {
      return res.status(401).json({ error: 'Chưa đăng nhập' });
    }
    if (user.role === 'CUSTOMER' || user.group === 'CUSTOMER') {
      return res.status(403).json({ error: 'Tài khoản khách hàng không có quyền thực hiện thao tác này' });
    }

    // Chốt bảo mật 2 lớp: người dùng PHẢI vừa truy cập được mục "Tra cứu lịch sử khách hàng"
    // vừa có quyền "Nhập thủ công lịch sử dịch vụ khách hàng".
    const [canAccessTab, canCreate] = await Promise.all([
      checkDynamicPermission(user.role, 'HOTLINE_SEARCH_CUSTOMER', user.group, user.id),
      checkDynamicPermission(user.role, 'HOTLINE_LEGACY_HISTORY_CREATE', user.group, user.id)
    ]);
    if (!canAccessTab || !canCreate) {
      logger.warn('[createLegacyServiceHistory] Forbidden attempt', {
        userId: user.id,
        role: user.role,
        group: user.group,
        canAccessTab,
        canCreate
      });
      return res.status(403).json({
        error: 'Tài khoản của bạn không có quyền nhập thông tin lịch sử khách hàng'
      });
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Dữ liệu gửi lên không hợp lệ' });
    }

    // ── 1. Validate 7 trường bắt buộc (*) ──
    const customerNameRes = parseOptionalString(body.customerName, 'Tên khách hàng', 200);
    if (customerNameRes.error || !customerNameRes.value) {
      return res.status(400).json({ error: customerNameRes.error || 'Vui lòng nhập Tên khách hàng' });
    }

    if (typeof body.customerPhone !== 'string') {
      return res.status(400).json({ error: 'Số điện thoại bắt buộc gồm đúng 10 ký tự số, bắt đầu bằng số 0' });
    }
    const customerPhone = body.customerPhone.trim();
    if (!/^0\d{9}$/.test(customerPhone)) {
      return res.status(400).json({ error: 'Số điện thoại bắt buộc gồm đúng 10 ký tự số liền nhau, bắt đầu bằng số 0' });
    }

    const addressRes = parseOptionalString(body.address, 'Địa chỉ chi tiết', 500);
    if (addressRes.error || !addressRes.value) {
      return res.status(400).json({ error: addressRes.error || 'Vui lòng nhập Địa chỉ chi tiết' });
    }

    const rawProvinceRes = parseOptionalString(body.provinceName, 'Tỉnh/thành phố', 100);
    if (rawProvinceRes.error || !rawProvinceRes.value) {
      return res.status(400).json({ error: rawProvinceRes.error || 'Vui lòng chọn Tỉnh/thành phố' });
    }
    const provinceName = normalizeProvince(rawProvinceRes.value);
    if (!provinceName) {
      return res.status(400).json({ error: 'Tỉnh/thành phố không thuộc danh sách hợp lệ' });
    }

    // Sản phẩm: chấp nhận chuỗi hoặc mảng chuỗi từ droplist
    let productsStr: string | null = null;
    if (Array.isArray(body.products)) {
      const cleanItems: string[] = [];
      for (const item of body.products) {
        if (typeof item !== 'string') {
          return res.status(400).json({ error: 'Danh sách sản phẩm không hợp lệ' });
        }
        const cleaned = item.replace(/^PROD:\s*/i, '').replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim();
        if (cleaned) cleanItems.push(cleaned);
      }
      productsStr = Array.from(new Set(cleanItems)).join(', ');
      if (productsStr.length > 500) {
        return res.status(400).json({ error: 'Danh sách sản phẩm không được vượt quá 500 ký tự' });
      }
    } else {
      const productsRes = parseOptionalString(
        typeof body.products === 'string' ? body.products.replace(/^PROD:\s*/i, '') : body.products,
        'Sản phẩm',
        500
      );
      if (productsRes.error) {
        return res.status(400).json({ error: productsRes.error });
      }
      productsStr = productsRes.value;
    }
    if (!productsStr) {
      return res.status(400).json({ error: 'Vui lòng chọn Sản phẩm' });
    }

    const workTypeRes = parseOptionalString(body.workType, 'Loại công việc', 100);
    if (workTypeRes.error || !workTypeRes.value) {
      return res.status(400).json({ error: workTypeRes.error || 'Vui lòng chọn Loại công việc' });
    }
    if (!ALLOWED_LEGACY_WORK_TYPES.has(workTypeRes.value)) {
      return res.status(400).json({ error: 'Loại công việc không thuộc danh sách cho phép' });
    }

    const nowMs = Date.now();
    const maxCompletedMs = nowMs + 24 * 60 * 60 * 1000;
    const maxFutureMs = nowMs + 365 * 24 * 60 * 60 * 1000;

    const completedAtRes = parseOptionalDate(body.completedAt, 'Thời gian hoàn thành', maxCompletedMs);
    if (completedAtRes.error || !completedAtRes.value) {
      return res.status(400).json({ error: completedAtRes.error || 'Vui lòng nhập Thời gian hoàn thành hợp lệ' });
    }

    // ── 2. Validate các trường tùy chọn (theo file Excel quản lý dịch vụ) ──
    const legacyOrderCodeRes = parseOptionalString(body.legacyOrderCode, 'Mã đơn', 100);
    if (legacyOrderCodeRes.error) return res.status(400).json({ error: legacyOrderCodeRes.error });

    const statusRes = parseOptionalString(body.status, 'Trạng thái xử lý', 50);
    if (statusRes.error) return res.status(400).json({ error: statusRes.error });
    const status = statusRes.value || 'Hoàn thành';
    if (!ALLOWED_LEGACY_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Trạng thái xử lý không hợp lệ' });
    }

    const serviceTypeRes = parseOptionalString(body.serviceType, 'Loại dịch vụ chi tiết', 300);
    if (serviceTypeRes.error) return res.status(400).json({ error: serviceTypeRes.error });

    let moneyToCollect: number | null = null;
    if (body.moneyToCollect !== undefined && body.moneyToCollect !== null && body.moneyToCollect !== '') {
      const parsedMoney = typeof body.moneyToCollect === 'number'
        ? body.moneyToCollect
        : (typeof body.moneyToCollect === 'string' ? Number(body.moneyToCollect.replace(/[.,\s]/g, '')) : NaN);
      if (!Number.isFinite(parsedMoney) || parsedMoney < 0 || parsedMoney > 1_000_000_000) {
        return res.status(400).json({ error: 'Tiền cần thu (COD) phải là số từ 0 đến 1.000.000.000' });
      }
      moneyToCollect = parsedMoney;
    }

    const mainStationRes = parseOptionalString(body.mainStation, 'Trạm chính', 200);
    if (mainStationRes.error) return res.status(400).json({ error: mainStationRes.error });

    const techStationRes = parseOptionalString(body.techStation, 'Trạm kỹ thuật', 200);
    if (techStationRes.error) return res.status(400).json({ error: techStationRes.error });

    const ktvNameRes = parseOptionalString(body.ktvName, 'Kỹ thuật viên gán', 200);
    if (ktvNameRes.error) return res.status(400).json({ error: ktvNameRes.error });

    const appointmentTimeRes = parseOptionalDate(body.appointmentTime, 'Thời gian hẹn khách', maxFutureMs);
    if (appointmentTimeRes.error) return res.status(400).json({ error: appointmentTimeRes.error });

    const requestedAtRes = parseOptionalDate(body.requestedAt, 'Ngày tạo / yêu cầu', maxCompletedMs);
    if (requestedAtRes.error) return res.status(400).json({ error: requestedAtRes.error });

    const noteRes = parseOptionalString(body.note, 'Ghi chú', 2000, true);
    if (noteRes.error) return res.status(400).json({ error: noteRes.error });

    const serialNumberRes = parseOptionalString(body.serialNumber, 'Serial', 200);
    if (serialNumberRes.error) return res.status(400).json({ error: serialNumberRes.error });

    const partsRes = parseOptionalString(body.parts, 'Linh kiện', 500);
    if (partsRes.error) return res.status(400).json({ error: partsRes.error });

    // ── 3. Lưu vào bảng legacy_service_histories (KHÔNG ghi vào orders) + AuditLog ──
    const record = await prisma.$transaction(async (tx) => {
      const created = await tx.legacyServiceHistory.create({
        data: {
          importBatch: MANUAL_LEGACY_BATCH,
          legacyOrderCode: legacyOrderCodeRes.value,
          customerName: customerNameRes.value,
          customerPhone,
          address: addressRes.value,
          provinceName,
          status,
          completedAt: completedAtRes.value,
          workType: workTypeRes.value,
          serviceType: serviceTypeRes.value,
          products: productsStr,
          moneyToCollect,
          mainStation: mainStationRes.value,
          techStation: techStationRes.value,
          ktvName: ktvNameRes.value,
          appointmentTime: appointmentTimeRes.value,
          requestedAt: requestedAtRes.value,
          note: noteRes.value,
          serialNumber: serialNumberRes.value,
          parts: partsRes.value
        },
        select: {
          id: true,
          importBatch: true,
          legacyOrderCode: true,
          customerName: true,
          customerPhone: true,
          address: true,
          provinceName: true,
          status: true,
          completedAt: true,
          workType: true,
          serviceType: true,
          products: true,
          moneyToCollect: true,
          mainStation: true,
          techStation: true,
          ktvName: true,
          appointmentTime: true,
          requestedAt: true,
          note: true,
          serialNumber: true,
          parts: true,
          createdAt: true
        }
      });

      await tx.auditLog.create({
        data: {
          entityType: 'LegacyServiceHistory',
          entityId: created.id,
          action: 'created',
          userId: user.id,
          userName: user.fullName || user.username,
          changes: {
            importBatch: MANUAL_LEGACY_BATCH,
            customerName: created.customerName,
            customerPhone: created.customerPhone,
            provinceName: created.provinceName,
            workType: created.workType,
            products: created.products,
            completedAt: created.completedAt?.toISOString() || null
          }
        }
      });

      return created;
    });

    logger.info('[createLegacyServiceHistory] Manual history record created', {
      recordId: record.id,
      userId: user.id,
      role: user.role,
      customerPhone
    });

    return res.status(201).json({
      message: 'Đã thêm lịch sử dịch vụ khách hàng thành công',
      record
    });
  } catch (error: any) {
    logger.error('[createLegacyServiceHistory] Error', {
      error: error?.message,
      userId: (req as any).user?.id
    });
    return res.status(500).json({ error: 'Lỗi hệ thống khi lưu lịch sử dịch vụ khách hàng' });
  }
}



