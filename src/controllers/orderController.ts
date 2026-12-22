import { Router, Request, Response } from 'express';
import prisma from '../config/database';
import logger from '../utils/logger';
import { userHasPermission } from '../middleware/authSession';
import { Prisma } from '@prisma/client';
import { syncOrderStatusToPancake, processOrderEvent } from '../services/orderProcessor';
import { syncRecentOrders, reconcileDraftOrders } from '../services/orderSyncScheduler';
import { sendPushNotification } from '../services/notificationService';
import { sendWebPushNotification } from '../services/webPushService';
import { broadcastEvent } from '../services/websocketService';
import ExcelJS from 'exceljs';
import axios from 'axios';
import { isSandboxEnvironment, logSandboxBlockedAction } from '../utils/sandboxGuard';
import { PANCAKE_API_BASE } from '../config/pancake';
import pancakeCircuitBreaker from '../services/pancakeCircuitBreaker';
import { fetchPancakeWarehouses } from '../routes/inventory';
import { syncOrderWarehouseToPancake } from '../services/pancakeWarehouseSync';

import { buildOrderFilter, getNextManualOrderId } from '../services/orderService';
import { normalizeProvince, getProvinceSearchVariants, PANCAKE_PROVINCES } from '../utils/provinces';

// ── Combo types & functions: Import & Re-export từ ComboService (Dynamic DB-driven) ──
import {
  getComboComponents,
  getComboMappingsForInventory,
  sanitizeItemsForPancake,
  ComboComponent,
  ComboDefinition
} from '../services/comboService';
export { ComboComponent, ComboDefinition, getComboComponents, getComboMappingsForInventory, sanitizeItemsForPancake };



/**
 * Enrich imageUrl cho order items:
 * 1. Ưu tiên 1: Lấy trực tiếp từ item.variationInfo?.images?.[0] hoặc item.rawData?.variation_info?.images?.[0]
 * 2. Ưu tiên 2: Lookup bảng Product theo SKU (lấy p.imageUrl hoặc p.rawData?.images?.[0])
 * 3. Ưu tiên 3: Lookup bảng Product theo tên sản phẩm
 */
export async function enrichOrderItemsWithImages(orders: any[]): Promise<void> {
  if (!orders || orders.length === 0) return;

  const skusToLookup = new Set<string>();
  const namesToLookup = new Set<string>();

  // Pass 1: Lấy ảnh trực tiếp từ item nếu có
  orders.forEach((order: any) => {
    (order.items || []).forEach((item: any) => {
      const varInfo = item.variationInfo as any;
      const raw = item.rawData as any;
      const directImg =
        varInfo?.images?.[0] ||
        raw?.variation_info?.images?.[0] ||
        raw?.images?.[0] ||
        null;

      if (directImg) {
        item.imageUrl = directImg;
      } else {
        if (item.sku) skusToLookup.add(item.sku);
        if (item.productName) namesToLookup.add(item.productName.trim());
      }
    });
  });

  if (skusToLookup.size === 0 && namesToLookup.size === 0) {
    return;
  }

  const productConditions: Prisma.ProductWhereInput[] = [];
  if (skusToLookup.size > 0) {
    productConditions.push({ sku: { in: Array.from(skusToLookup) } });
  }
  if (namesToLookup.size > 0) {
    productConditions.push({ name: { in: Array.from(namesToLookup), mode: 'insensitive' } });
  }

  try {
    const productRecords = await prisma.product.findMany({
      where: { OR: productConditions },
      select: { sku: true, name: true, imageUrl: true, rawData: true }
    });

    const skuImageMap = new Map<string, string>();
    const nameImageMap = new Map<string, string>();

    productRecords.forEach(p => {
      const raw = p.rawData as any;
      const img =
        p.imageUrl ||
        raw?.images?.[0] ||
        raw?.variation_info?.images?.[0] ||
        raw?.product?.images?.[0] ||
        null;

      if (img) {
        if (p.sku) skuImageMap.set(p.sku, img);
        if (p.name) nameImageMap.set(p.name.trim().toLowerCase(), img);
      }
    });

    // Pass 2: Gắn ảnh cho các item chưa có ảnh
    orders.forEach((order: any) => {
      (order.items || []).forEach((item: any) => {
        if (!item.imageUrl) {
          let foundImg: string | null = null;
          if (item.sku && skuImageMap.has(item.sku)) {
            foundImg = skuImageMap.get(item.sku) || null;
          }
          if (!foundImg && item.productName) {
            const normalizedName = item.productName.trim().toLowerCase();
            foundImg = nameImageMap.get(normalizedName) || null;
          }
          item.imageUrl = foundImg;
        }
      });
    });
  } catch (err: any) {
    logger.warn('Lỗi enrichOrderItemsWithImages', { error: err.message });
  }
}

/**
 * GET /api/orders
 * Lấy danh sách đơn hàng với hỗ trợ phân trang và bộ lọc/sắp xếp
 */
export async function getOrders(req: Request, res: Response): Promise<void> {
  try {
    const {
      page = '1',
      limit = '50',
      sortBy = 'createdAt', // appointmentTime, createdAt, updatedAt
      sortOrder = 'desc',   // asc, desc
      status,               // custom adminStatus
      search,               // search theo tên, sdt, mã đơn
      startDate,
      endDate,
      adminStatuses,
      assignedKtvIds,
      workTypes,
      mainStationIds,
      customerName,
      customerPhone,
      pancakeOrderId,
      serviceTypes,
      productCategories,
      productNames,
      techStationIds,
      provinces,
      dateType,
      creator,
      creators
    } = req.query;

    const pageNumber = parseInt(page as string, 10);
    const limitNumber = parseInt(limit as string, 10);
    const skip = (pageNumber - 1) * limitNumber;

    // Xây dựng điều kiện tìm kiếm
    const where: Prisma.OrderWhereInput = {};
    const conditions: Prisma.OrderWhereInput[] = [];

    // ── NGHIỆP VỤ: Lọc đơn hàng hiển thị ──────────────────────────────────────
    // Pancake POS gán statusCode = 0 cho các đơn hàng ở trạng thái NHÁP (chưa xác nhận).
    // Các đơn nháp này không nên hiển thị trong hệ thống vì chưa được Admin duyệt.
    //
    // Đơn hàng thủ công (tạo từ trang Admin trong Truliva, không qua Pancake POS)
    // được gán pancakeOrderId âm (< 0) để phân biệt. Các đơn này luôn được hiển thị
    // dù statusCode = 0 vì chúng không phải đơn nháp của Pancake.
    // ─────────────────────────────────────────────────────────────────────────────
    conditions.push({
      OR: [
        { statusCode: { not: 0 } },  // Đơn đã xác nhận từ Pancake POS
        { statusCode: null },          // Đơn không có statusCode (edge case cũ)
        { pancakeOrderId: { lt: 0 } } // Đơn thủ công (luôn hiện, bất kể statusCode)
      ]
    });

    const iamFilter = await buildOrderFilter(req.user);
    if (iamFilter) {
      conditions.push(iamFilter);
    }

    if (pancakeOrderId) {
      const parsedId = parseInt(pancakeOrderId as string, 10);
      if (!isNaN(parsedId)) {
        conditions.push({ pancakeOrderId: parsedId });
      }
    }

    if (customerName) {
      conditions.push({ billFullName: { contains: customerName as string, mode: 'insensitive' } });
    }

    if (customerPhone) {
      conditions.push({ billPhoneNumber: { contains: customerPhone as string } });
    }

    if (adminStatuses) {
      const statusesList = typeof adminStatuses === 'string' ? adminStatuses.split(',') : (Array.isArray(adminStatuses) ? adminStatuses as string[] : []);
      if (statusesList.length > 0) {
        // ── NGHIỆP VỤ: Ánh xạ trạng thái "chờ xử lý" ───────────────────────────
        // Khi một đơn hàng mới đồng bộ vào từ Pancake POS, cột adminStatus trong
        // Database được để NULL (chưa Admin gán trạng thái gì).
        // Về mặt UI và nghiệp vụ, NULL được hiểu là "chờ xử lý".
        // Do đó, khi user lọc theo "chờ xử lý", phải truy vấn cả hai:
        //   - adminStatus = 'chờ xử lý' (đơn thủ công đã set rõ)
        //   - adminStatus = null         (đơn từ Pancake mới vào, chưa được xử lý)
        // ─────────────────────────────────────────────────────────────────────────
        const hasPending = statusesList.includes('chờ xử lý');
        if (hasPending) {
          conditions.push({
            OR: [
              { adminStatus: { in: statusesList } },
              { adminStatus: null }
            ]
          });
        } else {
          conditions.push({ adminStatus: { in: statusesList } });
        }
      }
    } else if (status) {
      if (status === 'chờ xử lý') {
        // Xem giải thích trên: null trong DB = "chờ xử lý" trong UI
        conditions.push({
          OR: [
            { adminStatus: 'chờ xử lý' },
            { adminStatus: null }
          ]
        });
      } else {
        conditions.push({ adminStatus: status as string });
      }
    } else {
      // Mặc định: Loại trừ hoàn toàn các đơn có trạng thái "đã ẩn"
      conditions.push({
        OR: [
          { adminStatus: { not: 'đã ẩn' } },
          { adminStatus: null }
        ]
      });
    }

    if (assignedKtvIds) {
      const ktvIdsList = typeof assignedKtvIds === 'string' ? assignedKtvIds.split(',') : (Array.isArray(assignedKtvIds) ? assignedKtvIds as string[] : []);
      if (ktvIdsList.length > 0) {
        const hasNullKtv = ktvIdsList.includes('null') || ktvIdsList.includes('');
        const actualKtvIds = ktvIdsList.filter(id => id && id !== 'null');

        if (hasNullKtv && actualKtvIds.length > 0) {
          conditions.push({
            OR: [
              { assignedKtvId: { in: actualKtvIds } },
              { serviceReports: { some: { ktvUserId: { in: actualKtvIds } } } },
              { assignedKtvId: null }
            ]
          });
        } else if (hasNullKtv) {
          conditions.push({
            AND: [
              { assignedKtvId: null },
              { serviceReports: { none: {} } }
            ]
          });
        } else {
          conditions.push({
            OR: [
              { assignedKtvId: { in: actualKtvIds } },
              { serviceReports: { some: { ktvUserId: { in: actualKtvIds } } } }
            ]
          });
        }
      }
    }

    if (workTypes) {
      const workTypesList = typeof workTypes === 'string' ? workTypes.split(',') : (Array.isArray(workTypes) ? workTypes as string[] : []);
      if (workTypesList.length > 0) {
        const hasNullWorkType = workTypesList.includes('null') || workTypesList.includes('');
        const actualWorkTypes = workTypesList.filter(w => w && w !== 'null');

        if (hasNullWorkType && actualWorkTypes.length > 0) {
          conditions.push({
            OR: [
              { workType: { in: actualWorkTypes } },
              { workType: null }
            ]
          });
        } else if (hasNullWorkType) {
          conditions.push({ workType: null });
        } else {
          conditions.push({ workType: { in: actualWorkTypes } });
        }
      }
    }

    if (mainStationIds) {
      const mainStationIdsList = typeof mainStationIds === 'string' ? mainStationIds.split(',') : (Array.isArray(mainStationIds) ? mainStationIds as string[] : []);
      if (mainStationIdsList.length > 0) {
        const hasNullStation = mainStationIdsList.includes('null') || mainStationIdsList.includes('');
        const actualStationIds = mainStationIdsList.filter(id => id && id !== 'null');

        if (hasNullStation && actualStationIds.length > 0) {
          conditions.push({
            OR: [
              { mainStationId: { in: actualStationIds } },
              { assignedKtv: { techStation: { mainStationId: { in: actualStationIds } } } },
              { serviceReports: { some: { ktvUser: { techStation: { mainStationId: { in: actualStationIds } } } } } },
              { mainStationId: null }
            ]
          });
        } else if (hasNullStation) {
          conditions.push({ mainStationId: null });
        } else {
          conditions.push({
            OR: [
              { mainStationId: { in: actualStationIds } },
              { assignedKtv: { techStation: { mainStationId: { in: actualStationIds } } } },
              { serviceReports: { some: { ktvUser: { techStation: { mainStationId: { in: actualStationIds } } } } } }
            ]
          });
        }
      }
    }

    if (startDate || endDate) {
      const dateCond: any = {};
      if (startDate) {
        dateCond.gte = new Date(startDate as string);
      }
      if (endDate) {
        dateCond.lte = new Date(endDate as string);
      }

      const type = (dateType as string) || 'createdAt';
      if (type === 'appointmentTime') {
        conditions.push({ appointmentTime: dateCond });
      } else if (type === 'completedAt') {
        conditions.push({ adminStatus: 'hoàn thành' });
        // Ngày hoàn thành = ngày tạo báo cáo nghiệm thu (serviceReport.createdAt)
        // Không dùng order.updatedAt/pancakeUpdatedAt vì chỉ là ngày cập nhật chung,
        // không chính xác là ngày hoàn thành dịch vụ thực tế.
        conditions.push({
          serviceReports: { some: { createdAt: dateCond } }
        });
      } else if (type === 'updatedAt') {
        conditions.push({ pancakeUpdatedAt: dateCond });
      } else {
        conditions.push({ pancakeCreatedAt: dateCond });
      }
    }

    if (serviceTypes) {
      const list = typeof serviceTypes === 'string' ? serviceTypes.split(',') : (Array.isArray(serviceTypes) ? serviceTypes as string[] : []);
      if (list.length > 0) {
        conditions.push({ serviceType: { in: list } });
      }
    }

    if (techStationIds) {
      const list = typeof techStationIds === 'string' ? techStationIds.split(',') : (Array.isArray(techStationIds) ? techStationIds as string[] : []);
      if (list.length > 0) {
        conditions.push({
          OR: [
            { techStationId: { in: list } },
            { assignedKtv: { techStationId: { in: list } } },
            { serviceReports: { some: { ktvUser: { techStationId: { in: list } } } } }
          ]
        });
      }
    }

    if (provinces) {
      const list = typeof provinces === 'string' ? provinces.split(',') : (Array.isArray(provinces) ? provinces as string[] : []);
      if (list.length > 0) {
        const orConds: Prisma.OrderWhereInput[] = [];
        for (const prov of list) {
          const norm = normalizeProvince(prov) || prov.trim();
          const variants = getProvinceSearchVariants(norm);
          for (const v of variants) {
            orConds.push({
              OR: [
                { customer: { provinceName: { contains: v, mode: 'insensitive' } } },
                { shippingAddress: { path: ['province'], equals: v } },
                { shippingAddress: { path: ['city'], equals: v } },
                { shippingAddress: { path: ['province_name'], equals: v } }
              ]
            });
          }
        }
        if (orConds.length > 0) {
          conditions.push({ OR: orConds });
        }
      }
    }

    if (productCategories) {
      const list = typeof productCategories === 'string' ? productCategories.split(',') : (Array.isArray(productCategories) ? productCategories as string[] : []);
      if (list.length > 0) {
        const matchedProducts = await prisma.product.findMany({
          where: { category: { in: list } },
          select: { sku: true, name: true }
        });
        const skus = matchedProducts.map(p => p.sku).filter(Boolean) as string[];
        const names = matchedProducts.map(p => p.name).filter(Boolean) as string[];

        conditions.push({
          items: {
            some: {
              OR: [
                { sku: { in: skus } },
                { productName: { in: names } }
              ]
            }
          }
        });
      }
    }

    if (productNames) {
      const list = typeof productNames === 'string' ? productNames.split(',') : (Array.isArray(productNames) ? productNames as string[] : []);
      if (list.length > 0) {
        conditions.push({
          items: {
            some: {
              productName: { in: list }
            }
          }
        });
      }
    }

    if (search) {
      const searchStr = String(search).trim();
      const searchOR: Prisma.OrderWhereInput[] = [
        { billFullName: { contains: searchStr, mode: 'insensitive' } },
        { billPhoneNumber: { contains: searchStr } },
        { note: { contains: searchStr, mode: 'insensitive' } },
        {
          shippingAddress: {
            path: ['full_address'],
            string_contains: searchStr
          }
        },
        {
          customer: {
            fullAddress: { contains: searchStr, mode: 'insensitive' }
          }
        },
        {
          rawData: {
            path: ['id'],
            equals: searchStr
          }
        },
        {
          serviceReports: {
            some: {
              serialNumber: { contains: searchStr, mode: 'insensitive' }
            }
          }
        }
      ];
      const pancakeId = parseInt(searchStr.replace(/^#/, ''), 10);
      const manualMatch = searchStr.match(/^m(\d+)$/i);
      const finalPancakeId = manualMatch ? -parseInt(manualMatch[1], 10) : pancakeId;

      const MAX_INT32 = 2147483647;
      const MIN_INT32 = -2147483648;
      if (!isNaN(finalPancakeId) && finalPancakeId <= MAX_INT32 && finalPancakeId >= MIN_INT32) {
        searchOR.push({ pancakeOrderId: finalPancakeId });
      }
      conditions.push({ OR: searchOR });
    }

    let creatorList: string[] = [];
    if (creators) {
      creatorList = typeof creators === 'string' ? creators.split(',') : (Array.isArray(creators) ? creators as string[] : []);
    } else if (creator) {
      creatorList = typeof creator === 'string' ? creator.split(',') : (Array.isArray(creator) ? creator as string[] : []);
    }

    if (creatorList.length > 0) {
      const mappedUsers = await prisma.user.findMany({
        where: { pancakeAccountName: { not: null } },
        select: { fullName: true, pancakeAccountName: true }
      });

      const creatorConditions = creatorList.map(creatorStr => {
        const str = creatorStr.trim();
        const rawNamesToMatch = new Set<string>([str]);

        // Mở rộng alias: nếu tên filter trùng fullName hoặc pancakeAccountName của user, thêm tên còn lại
        for (const u of mappedUsers) {
          if (!u.fullName || !u.pancakeAccountName) continue;
          const uFull = u.fullName.trim();
          const uPancake = u.pancakeAccountName.trim();
          if (uFull.toLowerCase() === str.toLowerCase() || uPancake.toLowerCase() === str.toLowerCase()) {
            rawNamesToMatch.add(uFull);
            rawNamesToMatch.add(uPancake);
          }
        }

        const variations: string[] = [];
        for (const name of rawNamesToMatch) {
          variations.push(
            name,
            name.toLowerCase(),
            name.toUpperCase(),
            name.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
          );
        }
        const uniqueVariations = Array.from(new Set(variations));

        return {
          OR: [
            ...uniqueVariations.map(val => ({
              rawData: {
                path: ['creator', 'name'],
                string_contains: val
              }
            })),
            ...(str.toLowerCase().includes('hệ thống') || str.toLowerCase().includes('he thong') ? [
              {
                OR: [
                  { orderSource: { contains: 'shopee', mode: 'insensitive' as const } },
                  { orderSource: { contains: 'lazada', mode: 'insensitive' as const } },
                  { orderSource: { contains: 'tiktok', mode: 'insensitive' as const } },
                  { orderSource: { contains: 'tiki', mode: 'insensitive' as const } }
                ]
              }
            ] : [])
          ]
        };
      });
      conditions.push({ OR: creatorConditions });
    }

    if (conditions.length > 0) {
      where.AND = conditions;
    }

    // Xây dựng điều kiện sắp xếp
    const orderDirection = sortOrder === 'asc' ? 'asc' : 'desc';
    const orderByList: Prisma.OrderOrderByWithRelationInput[] = [];

    if (sortBy === 'appointmentTime') {
      orderByList.push({ appointmentTime: orderDirection });
      orderByList.push({ createdAt: orderDirection });
    } else if (sortBy === 'updatedAt') {
      orderByList.push({ updatedAt: orderDirection });
      orderByList.push({ createdAt: orderDirection });
    } else if (sortBy === 'pancakeOrderId' || sortBy === 'id') {
      orderByList.push({ pancakeOrderId: orderDirection });
    } else {
      // Mặc định hoặc khi chọn 'createdAt': Sắp xếp theo ngày tạo (createdAt) mới nhất trước
      orderByList.push({ createdAt: orderDirection });
      orderByList.push({ pancakeOrderId: orderDirection });
    }

    // Build statsWhere ignoring adminStatus filter to show counts of all statuses matching other active filters
    // Tuyệt đối loại trừ các đơn "đã ẩn" khỏi mọi thống kê stats
    const statsConditions = conditions.filter(cond => !('adminStatus' in cond));
    statsConditions.push({
      OR: [
        { adminStatus: { not: 'đã ẩn' } },
        { adminStatus: null }
      ]
    });
    const statsWhere: Prisma.OrderWhereInput = statsConditions.length > 0 ? { AND: statsConditions } : {};

    const isKtv = req.user?.role === 'KTV';
    const findManyOptions: any = {
      where,
      orderBy: orderByList,
      skip,
      take: limitNumber,
    };

    if (isKtv) {
      findManyOptions.select = {
        id: true,
        pancakeOrderId: true,
        customerId: true,
        statusCode: true,
        statusName: true,
        totalPrice: true,
        shippingFee: true,
        totalDiscount: true,
        totalQuantity: true,
        moneyToCollect: true,
        orderSource: true,
        orderSourceId: true,
        orderLink: true,
        checkoutLink: true,
        shippingAddress: true,
        warehouseInfo: true,
        billFullName: true,
        billPhoneNumber: true,
        note: true,
        partnerFee: true,
        feeMarketplace: true,
        pancakeCreatedAt: true,
        pancakeUpdatedAt: true,
        appointmentTime: true,
        adminStatus: true,
        assignedKtvId: true,
        salesKtvId: true,
        salesCommission: true,
        customSalesCommission: true,
        salesCommissionNote: true,
        workType: true,
        serviceType: true,
        mainStationId: true,
        techStationId: true,
        rescheduleReason: true,
        cancelReason: true,
        ktvCalledAt: true,
        warehouseId: true,
        pancakeSyncStatus: true,
        promoCode: true,
        rawData: true,
        createdAt: true,
        updatedAt: true,
        items: {
          select: {
            id: true,
            orderId: true,
            productName: true,
            sku: true,
            quantity: true,
            price: true,
            discount: true,
            variationInfo: true,
            createdAt: true,
          }
        },
        serials: {
          select: {
            id: true,
            serialNumber: true,
            status: true,
            activationDate: true,
            warrantyExpiryDate: true,
            customerConfirmationDate: true,
          }
        },
        customer: {
          select: {
            fullName: true,
            phoneNumber: true,
            fullAddress: true,
            provinceName: true,
            districtName: true,
          }
        },
        mainStation: {
          select: {
            name: true,
          }
        },
        techStation: {
          select: {
            name: true,
          }
        },
        assignedKtv: {
          select: {
            id: true,
            fullName: true,
            techStation: {
              select: {
                name: true,
                mainStation: {
                  select: {
                    name: true,
                  }
                }
              }
            }
          }
        },
        serviceReports: {
          select: {
            id: true,
            serialNumber: true,
            products: true,
            spareParts: true,
            workType: true,
            approvalStatus: true,
            createdAt: true,
            updatedAt: true
          }
        }
      };
    } else {
      findManyOptions.include = {
        items: {
          select: {
            id: true,
            orderId: true,
            productName: true,
            sku: true,
            quantity: true,
            price: true,
            discount: true,
            variationInfo: true,
            createdAt: true,
          }
        },
        serials: {
          select: {
            id: true,
            serialNumber: true,
            status: true,
            activationDate: true,
            warrantyExpiryDate: true,
            customerConfirmationDate: true,
          }
        },
        customer: {
          select: {
            fullName: true,
            phoneNumber: true,
            fullAddress: true,
            provinceName: true,
            districtName: true,
          }
        },
        mainStation: {
          select: {
            name: true,
          }
        },
        techStation: {
          select: {
            name: true,
          }
        },
        assignedKtv: {
          select: {
            id: true,
            fullName: true,
            techStation: {
              select: {
                name: true,
                mainStation: {
                  select: {
                    name: true,
                  }
                }
              }
            }
          }
        },
        salesKtv: {
          select: {
            id: true,
            fullName: true,
            phoneNumber: true,
            techStation: {
              select: {
                name: true,
                mainStation: {
                  select: {
                    name: true,
                  }
                }
              }
            }
          }
        },
        serviceReports: {
          select: {
            id: true,
            serialNumber: true,
            products: true,
            spareParts: true,
            workType: true,
            approvalStatus: true,
            createdAt: true,
            updatedAt: true
          }
        }
      };
    }

    const [orders, total, statsResult] = await Promise.all([
      prisma.order.findMany(findManyOptions),
      prisma.order.count({ where }),
      prisma.order.groupBy({
        by: ['adminStatus'],
        where: statsWhere,
        _count: true
      })
    ]);

    let totalStatsCount = 0;
    let pendingCount = 0;
    let assignedCount = 0;
    let completedCount = 0;
    let cancelledCount = 0;
    let returnExchangeCount = 0;

    const returnExchangeStatuses = ['đang hoàn', 'đã hoàn', 'đang đổi', 'đã đổi', 'hoàn một phần'];

    statsResult.forEach(item => {
      if (item.adminStatus === 'đã ẩn') return;
      const count = item._count;
      totalStatsCount += count;
      if (item.adminStatus === 'chờ xử lý' || !item.adminStatus) {
        pendingCount += count;
      } else if (item.adminStatus === 'đang thực hiện') {
        assignedCount += count;
      } else if (item.adminStatus === 'hoàn thành') {
        completedCount += count;
      } else if (item.adminStatus === 'hủy đơn') {
        cancelledCount += count;
      } else if (returnExchangeStatuses.includes(item.adminStatus || '')) {
        returnExchangeCount += count;
      } else {
        pendingCount += count;
      }
    });

    // ── Enrich serial info cho serviceReports ──
    // Gom tất cả serialNumber từ service reports để lookup 1 lần
    const reportSerialNumbers = new Set<string>();
    orders.forEach((order: any) => {
      (order.serviceReports || []).forEach((r: any) => {
        if (r.serialNumber) reportSerialNumbers.add(r.serialNumber);
      });
    });

    // Bỏ qua nếu không có serial nào từ reports
    if (reportSerialNumbers.size > 0) {
      const serialRecords = await prisma.serial.findMany({
        where: { serialNumber: { in: Array.from(reportSerialNumbers) } },
        select: {
          serialNumber: true,
          status: true,
          activationDate: true,
          warrantyExpiryDate: true,
          customerConfirmationDate: true,
          model: true,
          productLine: true,
        }
      });
      const serialMap = new Map(serialRecords.map(s => [s.serialNumber, s]));

      // Gắn serialInfo vào mỗi service report
      orders.forEach((order: any) => {
        (order.serviceReports || []).forEach((r: any) => {
          if (r.serialNumber) {
            r.serialInfo = serialMap.get(r.serialNumber) || null;
          }
        });
      });
    }

    // ── Enrich ảnh sản phẩm cho order items ──
    await enrichOrderItemsWithImages(orders);

    res.json({
      orders,
      pagination: {
        total,
        page: pageNumber,
        limit: limitNumber,
        totalPages: Math.ceil(total / limitNumber)
      },
      stats: {
        total: totalStatsCount,
        pending: pendingCount,
        assigned: assignedCount,
        completed: completedCount,
        cancelled: cancelledCount,
        returnExchange: returnExchangeCount
      }
    });
  } catch (error: any) {
    logger.error('Get orders error', { error: error.message });
    res.status(500).json({ error: 'Lỗi lấy danh sách đơn hàng' });
  }
}

/**
 * POST /api/orders
 * Tạo đơn hàng/dịch vụ thủ công (Cho phép các vai trò văn phòng có quyền điều chỉnh)
 */
export async function createManualOrder(req: Request, res: Response): Promise<void> {
  try {
    const {
      customerName,
      customerPhone,
      address,
      province,
      workType,
      serviceType,
      appointmentTime,
      items,
      moneyToCollect,
      note,
      promoCode,
      hotlineTicketId
    } = req.body;

    if (!customerName || !customerPhone) {
      res.status(400).json({ error: 'Tên khách hàng và số điện thoại là bắt buộc' });
      return;
    }

    // 1. Tìm hoặc tạo Customer
    let customerId: string;
    const cleanPhone = customerPhone.trim();
    const normProvince = province ? (normalizeProvince(province) || province.trim()) : null;
    const existingCustomer = await prisma.customer.findFirst({
      where: { phoneNumber: cleanPhone }
    });

    if (existingCustomer) {
      customerId = existingCustomer.id;
      // Cập nhật thông tin địa chỉ, tỉnh thành nếu chưa có hoặc có thay đổi
      const updateData: any = {};
      if (address && !existingCustomer.address) {
        updateData.address = address;
        updateData.fullAddress = address;
      }
      if (normProvince && !existingCustomer.provinceName) {
        updateData.provinceName = normProvince;
      }
      if (Object.keys(updateData).length > 0) {
        await prisma.customer.update({
          where: { id: customerId },
          data: updateData
        });
      }
    } else {
      const newCustomer = await prisma.customer.create({
        data: {
          fullName: customerName.trim(),
          phoneNumber: cleanPhone,
          address: address || null,
          fullAddress: address || null,
          provinceName: normProvince || null
        }
      });
      customerId = newCustomer.id;
    }

    // ── NGHIỆP VỤ: Hệ thống ID cho đơn hàng thủ công ───────────────────────────
    // Đơn hàng từ Pancake POS luôn có pancakeOrderId là số DƯƠNG (1, 2, 3, ...).
    // Đơn hàng thủ công (tạo từ Admin trong Truliva) được gán ID ÂM (-1, -2, -3, ...)
    // để đảm bảo không bao giờ bị trùng với ID của Pancake POS.
    //
    // Quy tắc tự tăng: Tìm đơn thủ công có ID âm NHỎ NHẤT hiện tại trong dải tuần tự (>-1,000,000)
    // rồi lấy giá trị = ID_nhỏ_nhất - 1 cho đơn mới tiếp theo.
    //
    // Trên UI, các ID âm này được format hiển thị bằng helper formatOrderId():
    //   -1 → "M1", -2 → "M2", ... (tiền tố "M" = Manual)
    // ─────────────────────────────────────────────────────────────────────────────
    const nextManualId = await getNextManualOrderId();

    // 3. Tạo Order
    let apptDate: Date | null = null;
    if (appointmentTime) {
      const parsedDate = new Date(appointmentTime);
      if (isNaN(parsedDate.getTime())) {
        res.status(400).json({ error: 'Thời gian hẹn khách không hợp lệ' });
        return;
      }

      const apptDateVnStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(parsedDate);
      const todayVnStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

      if (apptDateVnStr < todayVnStr) {
        res.status(400).json({ error: 'Thời gian hẹn khách không được ở trong quá khứ. Vui lòng chọn từ ngày hôm nay trở đi.' });
        return;
      }
      apptDate = parsedDate;
    }
    const totalQty = Array.isArray(items) ? items.reduce((acc: number, curr: any) => acc + (Number(curr.quantity) || 1), 0) : 0;
    const finalTotalPrice = Array.isArray(items) ? items.reduce((acc: number, curr: any) => acc + ((Number(curr.price) || 0) * (Number(curr.quantity) || 1)), 0) : 0;

    const order = await prisma.order.create({
      data: {
        pancakeOrderId: nextManualId,
        customerId,
        statusCode: 0,
        statusName: 'submitted',
        adminStatus: 'chờ xử lý',
        totalPrice: finalTotalPrice,
        totalQuantity: totalQty,
        moneyToCollect: moneyToCollect ? Number(moneyToCollect) : 0,
        workType: workType || null,
        serviceType: serviceType || null,
        appointmentTime: apptDate,
        note: note || null,
        shippingAddress: (address || normProvince) ? {
          full_address: address || '',
          province_name: normProvince || '',
          province: normProvince || ''
        } : undefined,
        billFullName: customerName,
        billPhoneNumber: cleanPhone,
        pancakeCreatedAt: new Date(),
        promoCode: promoCode || null,
        rawData: {
          creator: {
            id: req.user!.id,
            name: req.user!.fullName,
            role: req.user!.role
          }
        }
      }
    });

    // 4. Tạo OrderItem
    if (Array.isArray(items) && items.length > 0) {
      const itemsData = items.map((it: any) => ({
        orderId: order.id,
        productName: it.productName,
        sku: it.sku || null,
        quantity: it.quantity ? Number(it.quantity) : 1,
        price: it.price ? Number(it.price) : 0
      }));

      await prisma.orderItem.createMany({
        data: itemsData
      });
    }

    // 5. Ghi Audit Log
    await prisma.auditLog.create({
      data: {
        entityType: 'Order',
        entityId: order.id,
        action: 'created_manual',
        changes: [{ field: 'pancakeOrderId', from: null, to: nextManualId }],
        userId: req.user!.id,
        userName: req.user!.fullName
      }
    });

    // 6. Liên kết phiếu Hotline nếu có
    if (hotlineTicketId) {
      await prisma.hotlineTicket.update({
        where: { id: hotlineTicketId },
        data: {
          status: 'Đã chuyển yêu cầu',
          convertedOrderId: order.id
        }
      }).catch(console.error);

      await prisma.hotlineTicketFeedbackHistory.create({
        data: {
          ticketId: hotlineTicketId,
          userId: req.user!.id,
          userName: req.user!.fullName,
          action: 'CONVERT_ORDER',
          feedback: `Đã chuyển thành ca dịch vụ M${Math.abs(nextManualId)}`
        }
      }).catch(console.error);
    }

    logger.info('Manual order created by admin', { orderId: order.id, pancakeOrderId: nextManualId, creator: req.user?.fullName });
    broadcastEvent('ORDER_UPDATED', { orderId: order.id, pancakeOrderId: nextManualId });
    res.json({ success: true, orderId: order.id, pancakeOrderId: nextManualId });

  } catch (error: any) {
    logger.error('Create manual order error', { error: error.message });
    res.status(500).json({ error: error.message || 'Lỗi tạo đơn hàng thủ công' });
  }
}

/**
 * GET /api/orders/export
 * Xuất Excel danh sách đơn hàng theo bộ lọc (Admin only)
 */
export async function exportOrdersExcel(req: Request, res: Response): Promise<void> {
  try {
    const {
      sortBy = 'createdAt',
      sortOrder = 'desc',
      status,
      search,
      startDate,
      endDate,
      adminStatuses,
      assignedKtvIds,
      workTypes,
      mainStationIds,
      customerName,
      customerPhone,
      pancakeOrderId,
      serviceTypes,
      productCategories,
      productNames,
      techStationIds,
      provinces,
      dateType,
      creator,
      creators
    } = req.query;

    const conditions: Prisma.OrderWhereInput[] = [];

    // Chỉ hiển thị các đơn hàng đã được xác nhận bên POS (ẩn các đơn nháp status = 0, luôn hiện đơn thủ công)
    conditions.push({
      OR: [
        { statusCode: { not: 0 } },
        { statusCode: null },
        { pancakeOrderId: { lt: 0 } }
      ]
    });

    if (pancakeOrderId) {
      const parsedId = parseInt(pancakeOrderId as string, 10);
      if (!isNaN(parsedId)) {
        conditions.push({ pancakeOrderId: parsedId });
      }
    }

    if (customerName) {
      conditions.push({ billFullName: { contains: customerName as string, mode: 'insensitive' } });
    }

    if (customerPhone) {
      conditions.push({ billPhoneNumber: { contains: customerPhone as string } });
    }

    if (adminStatuses) {
      const statusesList = typeof adminStatuses === 'string' ? adminStatuses.split(',') : (Array.isArray(adminStatuses) ? adminStatuses as string[] : []);
      if (statusesList.length > 0) {
        const hasPending = statusesList.includes('chờ xử lý');
        if (hasPending) {
          conditions.push({
            OR: [
              { adminStatus: { in: statusesList } },
              { adminStatus: null }
            ]
          });
        } else {
          conditions.push({ adminStatus: { in: statusesList } });
        }
      }
    } else if (status) {
      if (status === 'chờ xử lý') {
        conditions.push({
          OR: [
            { adminStatus: 'chờ xử lý' },
            { adminStatus: null }
          ]
        });
      } else {
        conditions.push({ adminStatus: status as string });
      }
    } else {
      // Mặc định: Loại trừ hoàn toàn các đơn có trạng thái "đã ẩn"
      conditions.push({
        OR: [
          { adminStatus: { not: 'đã ẩn' } },
          { adminStatus: null }
        ]
      });
    }

    if (assignedKtvIds) {
      const ktvIdsList = typeof assignedKtvIds === 'string' ? assignedKtvIds.split(',') : (Array.isArray(assignedKtvIds) ? assignedKtvIds as string[] : []);
      if (ktvIdsList.length > 0) {
        const hasNullKtv = ktvIdsList.includes('null') || ktvIdsList.includes('');
        const actualKtvIds = ktvIdsList.filter(id => id && id !== 'null');

        if (hasNullKtv && actualKtvIds.length > 0) {
          conditions.push({
            OR: [
              { assignedKtvId: { in: actualKtvIds } },
              { serviceReports: { some: { ktvUserId: { in: actualKtvIds } } } },
              { assignedKtvId: null }
            ]
          });
        } else if (hasNullKtv) {
          conditions.push({
            AND: [
              { assignedKtvId: null },
              { serviceReports: { none: {} } }
            ]
          });
        } else {
          conditions.push({
            OR: [
              { assignedKtvId: { in: actualKtvIds } },
              { serviceReports: { some: { ktvUserId: { in: actualKtvIds } } } }
            ]
          });
        }
      }
    }

    if (workTypes) {
      const workTypesList = typeof workTypes === 'string' ? workTypes.split(',') : (Array.isArray(workTypes) ? workTypes as string[] : []);
      if (workTypesList.length > 0) {
        const hasNullWorkType = workTypesList.includes('null') || workTypesList.includes('');
        const actualWorkTypes = workTypesList.filter(w => w && w !== 'null');

        if (hasNullWorkType && actualWorkTypes.length > 0) {
          conditions.push({
            OR: [
              { workType: { in: actualWorkTypes } },
              { workType: null }
            ]
          });
        } else if (hasNullWorkType) {
          conditions.push({ workType: null });
        } else {
          conditions.push({ workType: { in: actualWorkTypes } });
        }
      }
    }

    if (mainStationIds) {
      const mainStationIdsList = typeof mainStationIds === 'string' ? mainStationIds.split(',') : (Array.isArray(mainStationIds) ? mainStationIds as string[] : []);
      if (mainStationIdsList.length > 0) {
        const hasNullStation = mainStationIdsList.includes('null') || mainStationIdsList.includes('');
        const actualStationIds = mainStationIdsList.filter(id => id && id !== 'null');

        if (hasNullStation && actualStationIds.length > 0) {
          conditions.push({
            OR: [
              { mainStationId: { in: actualStationIds } },
              { mainStationId: null }
            ]
          });
        } else if (hasNullStation) {
          conditions.push({ mainStationId: null });
        } else {
          conditions.push({ mainStationId: { in: actualStationIds } });
        }
      }
    }

    if (startDate || endDate) {
      const dateCond: any = {};
      if (startDate) {
        dateCond.gte = new Date(startDate as string);
      }
      if (endDate) {
        dateCond.lte = new Date(endDate as string);
      }

      const type = (dateType as string) || 'createdAt';
      if (type === 'appointmentTime') {
        conditions.push({ appointmentTime: dateCond });
      } else if (type === 'completedAt') {
        conditions.push({ adminStatus: 'hoàn thành' });
        // Ngày hoàn thành = ngày tạo báo cáo nghiệm thu (serviceReport.createdAt)
        conditions.push({
          serviceReports: { some: { createdAt: dateCond } }
        });
      } else if (type === 'updatedAt') {
        conditions.push({ pancakeUpdatedAt: dateCond });
      } else {
        conditions.push({ pancakeCreatedAt: dateCond });
      }
    }

    if (serviceTypes) {
      const list = typeof serviceTypes === 'string' ? serviceTypes.split(',') : (Array.isArray(serviceTypes) ? serviceTypes as string[] : []);
      if (list.length > 0) {
        conditions.push({ serviceType: { in: list } });
      }
    }

    if (techStationIds) {
      const list = typeof techStationIds === 'string' ? techStationIds.split(',') : (Array.isArray(techStationIds) ? techStationIds as string[] : []);
      if (list.length > 0) {
        conditions.push({ techStationId: { in: list } });
      }
    }

    if (provinces) {
      const list = typeof provinces === 'string' ? provinces.split(',') : (Array.isArray(provinces) ? provinces as string[] : []);
      if (list.length > 0) {
        const orConds: Prisma.OrderWhereInput[] = [];
        for (const prov of list) {
          const norm = normalizeProvince(prov) || prov.trim();
          const variants = getProvinceSearchVariants(norm);
          for (const v of variants) {
            orConds.push({
              OR: [
                { customer: { provinceName: { contains: v, mode: 'insensitive' } } },
                { shippingAddress: { path: ['province'], equals: v } },
                { shippingAddress: { path: ['city'], equals: v } },
                { shippingAddress: { path: ['province_name'], equals: v } }
              ]
            });
          }
        }
        if (orConds.length > 0) {
          conditions.push({ OR: orConds });
        }
      }
    }

    if (productCategories) {
      const list = typeof productCategories === 'string' ? productCategories.split(',') : (Array.isArray(productCategories) ? productCategories as string[] : []);
      if (list.length > 0) {
        const matchedProducts = await prisma.product.findMany({
          where: { category: { in: list } },
          select: { sku: true, name: true }
        });
        const skus = matchedProducts.map(p => p.sku).filter(Boolean) as string[];
        const names = matchedProducts.map(p => p.name).filter(Boolean) as string[];

        conditions.push({
          items: {
            some: {
              OR: [
                { sku: { in: skus } },
                { productName: { in: names } }
              ]
            }
          }
        });
      }
    }

    if (productNames) {
      const list = typeof productNames === 'string' ? productNames.split(',') : (Array.isArray(productNames) ? productNames as string[] : []);
      if (list.length > 0) {
        conditions.push({
          items: {
            some: {
              productName: { in: list }
            }
          }
        });
      }
    }

    if (search) {
      const searchStr = String(search).trim();
      const searchOR: Prisma.OrderWhereInput[] = [
        { billFullName: { contains: searchStr, mode: 'insensitive' } },
        { billPhoneNumber: { contains: searchStr } },
        { note: { contains: searchStr, mode: 'insensitive' } },
        {
          shippingAddress: {
            path: ['full_address'],
            string_contains: searchStr
          }
        },
        {
          customer: {
            fullAddress: { contains: searchStr, mode: 'insensitive' }
          }
        },
        {
          rawData: {
            path: ['id'],
            equals: searchStr
          }
        }
      ];
      const pancakeId = parseInt(searchStr, 10);
      if (!isNaN(pancakeId)) {
        searchOR.push({ pancakeOrderId: pancakeId });
      }
      conditions.push({ OR: searchOR });
    }

    let creatorList: string[] = [];
    if (creators) {
      creatorList = typeof creators === 'string' ? creators.split(',') : (Array.isArray(creators) ? creators as string[] : []);
    } else if (creator) {
      creatorList = typeof creator === 'string' ? creator.split(',') : (Array.isArray(creator) ? creator as string[] : []);
    }

    if (creatorList.length > 0) {
      const creatorConditions = creatorList.map(creatorStr => {
        const str = creatorStr.trim();
        const variations = [
          str,
          str.toLowerCase(),
          str.toUpperCase(),
          str.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
        ];
        const uniqueVariations = Array.from(new Set(variations));

        return {
          OR: [
            ...uniqueVariations.map(val => ({
              rawData: {
                path: ['creator', 'name'],
                string_contains: val
              }
            })),
            ...(str.toLowerCase().includes('hệ thống') || str.toLowerCase().includes('he thong') ? [
              {
                OR: [
                  { orderSource: { contains: 'shopee', mode: 'insensitive' as const } },
                  { orderSource: { contains: 'lazada', mode: 'insensitive' as const } },
                  { orderSource: { contains: 'tiktok', mode: 'insensitive' as const } },
                  { orderSource: { contains: 'tiki', mode: 'insensitive' as const } }
                ]
              }
            ] : [])
          ]
        };
      });
      conditions.push({ OR: creatorConditions });
    }

    const where: Prisma.OrderWhereInput = {};
    if (conditions.length > 0) {
      where.AND = conditions;
    }

    const orderDirection = sortOrder === 'asc' ? 'asc' : 'desc';
    const orderByList: Prisma.OrderOrderByWithRelationInput[] = [];

    if (sortBy === 'appointmentTime') {
      orderByList.push({ appointmentTime: orderDirection });
    } else if (sortBy === 'updatedAt') {
      orderByList.push({ updatedAt: orderDirection });
    } else {
      orderByList.push({ pancakeCreatedAt: orderDirection });
    }
    orderByList.push({ createdAt: orderDirection });

    const orders = await prisma.order.findMany({
      where,
      orderBy: orderByList,
      select: {
        pancakeOrderId: true,
        billFullName: true,
        billPhoneNumber: true,
        adminStatus: true,
        workType: true,
        serviceType: true,
        moneyToCollect: true,
        appointmentTime: true,
        createdAt: true,
        updatedAt: true,
        note: true,
        rescheduleReason: true,
        cancelReason: true,
        shippingAddress: true,
        rawData: true,
        items: {
          select: {
            productName: true
          }
        },
        customer: {
          select: {
            fullName: true,
            phoneNumber: true,
            fullAddress: true,
            provinceName: true,
            districtName: true,
          }
        },
        mainStation: {
          select: {
            name: true,
          }
        },
        techStation: {
          select: {
            name: true,
            mainStation: {
              select: {
                name: true,
              }
            }
          }
        },
        assignedKtv: {
          select: {
            fullName: true,
            techStation: {
              select: {
                name: true,
                mainStation: {
                  select: {
                    name: true,
                  }
                }
              }
            }
          }
        },
        serviceReports: {
          select: {
            createdAt: true
          },
          orderBy: {
            createdAt: 'desc'
          }
        }
      }
    });

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Danh sách Đơn hàng');

    sheet.columns = [
      { header: 'Mã đơn Pancake', key: 'pancakeOrderId', width: 18 },
      { header: 'Họ tên khách hàng', key: 'customerName', width: 25 },
      { header: 'Số điện thoại', key: 'customerPhone', width: 18 },
      { header: 'Địa chỉ chi tiết', key: 'address', width: 35 },
      { header: 'Tỉnh / Thành phố', key: 'province', width: 22 },
      { header: 'Trạng thái xử lý', key: 'adminStatus', width: 18 },
      { header: 'Thời gian hoàn thành', key: 'completedAt', width: 22 },
      { header: 'Loại công việc', key: 'workType', width: 22 },
      { header: 'Loại dịch vụ chi tiết', key: 'serviceType', width: 25 },
      { header: 'Danh sách sản phẩm', key: 'products', width: 35 },
      { header: 'Tiền cần thu (COD)', key: 'moneyToCollect', width: 20 },
      { header: 'Trạm chính', key: 'mainStation', width: 20 },
      { header: 'Trạm kỹ thuật', key: 'techStation', width: 20 },
      { header: 'Kỹ thuật viên gán', key: 'ktv', width: 22 },
      { header: 'Thời gian hẹn khách', key: 'appointmentTime', width: 22 },
      { header: 'Ngày tạo hệ thống', key: 'createdAt', width: 22 },
      { header: 'Ngày cập nhật cuối', key: 'updatedAt', width: 22 },
      { header: 'Ghi chú', key: 'note', width: 30 },
      { header: 'Lý do hẹn lại', key: 'rescheduleReason', width: 25 },
      { header: 'Lý do hủy đơn', key: 'cancelReason', width: 25 },
    ];

    // Style header row
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B3A6B' } };

    orders.forEach((o: any) => {
      const customerName = o.billFullName || o.customer?.fullName || 'Khách lẻ';
      const phone = o.billPhoneNumber || o.customer?.phoneNumber || '';
      const address = o.shippingAddress?.full_address || o.customer?.fullAddress || '';
      const provinceName =
        o.shippingAddress?.province_name ||
        o.shippingAddress?.province ||
        o.customer?.provinceName ||
        o.customer?.province ||
        (typeof o.rawData === 'string' ? JSON.parse(o.rawData)?.shipping_address?.province_name : o.rawData?.shipping_address?.province_name) ||
        '';
      const productsList = o.items.map((i: any) => i.productName).join(', ');

      const mainStationName =
        o.mainStation?.name ||
        o.techStation?.mainStation?.name ||
        o.assignedKtv?.techStation?.mainStation?.name ||
        '';

      const techStationName =
        o.techStation?.name ||
        o.assignedKtv?.techStation?.name ||
        '';

      const latestReport = o.serviceReports && o.serviceReports.length > 0 ? o.serviceReports[0] : null;
      const completedAtStr = o.adminStatus === 'hoàn thành'
        ? (latestReport ? new Date(latestReport.createdAt).toLocaleString('vi-VN') : (o.appointmentTime ? new Date(o.appointmentTime).toLocaleString('vi-VN') : new Date(o.pancakeCreatedAt || o.createdAt).toLocaleString('vi-VN')))
        : '';

      sheet.addRow({
        pancakeOrderId: o.pancakeOrderId < 0 ? `M${Math.abs(o.pancakeOrderId)}` : o.pancakeOrderId,
        customerName,
        customerPhone: phone,
        address,
        province: provinceName,
        adminStatus: o.adminStatus || 'chờ xử lý',
        completedAt: completedAtStr,
        workType: o.workType || '',
        serviceType: o.serviceType || '',
        products: productsList,
        moneyToCollect: o.moneyToCollect ?? 0,
        mainStation: mainStationName,
        techStation: techStationName,
        ktv: o.assignedKtv?.fullName || '',
        appointmentTime: o.appointmentTime ? new Date(o.appointmentTime).toLocaleString('vi-VN') : '',
        createdAt: o.pancakeCreatedAt ? new Date(o.pancakeCreatedAt).toLocaleString('vi-VN') : new Date(o.createdAt).toLocaleString('vi-VN'),
        updatedAt: o.updatedAt ? new Date(o.updatedAt).toLocaleString('vi-VN') : '',
        note: o.note || '',
        rescheduleReason: o.rescheduleReason || '',
        cancelReason: o.cancelReason || '',
      });
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=danh_sach_don_hang_${Date.now()}.xlsx`
    );

    await workbook.xlsx.write(res);
    res.end();
  } catch (error: any) {
    logger.error('Export orders error', { error: error.message });
    res.status(500).json({ error: 'Lỗi xuất file Excel' });
  }
}

/**
 * GET /api/orders/filters-data
 * Lấy danh sách các dữ liệu phục vụ bộ lọc
 */
export async function getFilterOptions(req: Request, res: Response): Promise<void> {
  try {
    const [products, stations, customers, rawCreators, mappedUsers] = await Promise.all([
      prisma.product.findMany({
        where: { isActive: true },
        select: { name: true, category: true, sku: true, sellingPrice: true }
      }),
      prisma.techStation.findMany({
        where: { isActive: true },
        select: { id: true, name: true }
      }),
      prisma.customer.findMany({
        where: { provinceName: { not: null } },
        select: { provinceName: true },
        distinct: ['provinceName']
      }),
      prisma.$queryRaw<Array<{ name: string }>>`
        SELECT DISTINCT "raw_data"->'creator'->>'name' as name
        FROM "orders"
        WHERE "raw_data"->'creator'->>'name' IS NOT NULL
        ORDER BY name ASC;
      `,
      prisma.user.findMany({
        where: { pancakeAccountName: { not: null } },
        select: { fullName: true, pancakeAccountName: true }
      })
    ]);

    // Map các alias của tài khoản Pancake về fullName trên Truliva để đồng nhất bộ lọc
    const aliasMap = new Map<string, string>();
    for (const u of mappedUsers) {
      if (u.pancakeAccountName && u.fullName) {
        aliasMap.set(u.pancakeAccountName.trim().toLowerCase(), u.fullName.trim());
      }
    }

    const categories = Array.from(new Set(products.map(p => p.category).filter(Boolean))) as string[];
    const productNames = Array.from(new Set(products.map(p => p.name).filter(Boolean))) as string[];
    const rawProvinces = customers
      .map(c => normalizeProvince(c.provinceName) || c.provinceName?.trim())
      .filter(Boolean) as string[];
    const uniqueProvinces = new Set(rawProvinces);
    const provinces = PANCAKE_PROVINCES.filter(p => uniqueProvinces.has(p));
    for (const p of uniqueProvinces) {
      if (!provinces.includes(p)) provinces.push(p);
    }

    const uniqueNormalizedCreators = new Set<string>();
    for (const c of rawCreators) {
      if (!c.name) continue;
      const trimmed = c.name.trim();
      const mapped = aliasMap.get(trimmed.toLowerCase()) || trimmed;
      uniqueNormalizedCreators.add(mapped);
    }

    const sortedCreators = Array.from(uniqueNormalizedCreators).sort((a, b) => a.localeCompare(b, 'vi'));

    const creators = [
      'Hệ thống (Shopee, Lazada, Tiktok, Tiki)',
      ...sortedCreators
    ] as string[];

    res.json({
      categories,
      productNames,
      products: products.map(p => ({ name: p.name, category: p.category, sku: p.sku || '', sellingPrice: p.sellingPrice || 0 })),
      techStations: stations,
      provinces,
      creators
    });
  } catch (error: any) {
    logger.error('Get filters data error', { error: error.message });
    res.status(500).json({ error: 'Lỗi lấy dữ liệu bộ lọc' });
  }
}

/**
 * GET /api/orders/customers/search
 * Tìm kiếm khách hàng theo số điện thoại để gợi ý auto-fill
 */
export async function searchCustomers(req: Request, res: Response): Promise<void> {
  try {
    const { phone } = req.query;
    if (!phone || typeof phone !== 'string') {
      res.json([]);
      return;
    }
    const cleanPhone = phone.replace(/\D/g, '').trim();
    // Phải gõ đủ 10 ký tự số liền kề nhau bắt đầu bằng 0 thì kết quả gợi ý mới hiện ra, không gợi ý trước nếu chưa đúng format
    if (!/^0\d{9}$/.test(cleanPhone)) {
      res.json([]);
      return;
    }

    const [dbCustomers, dbOrders, dbSerials] = await Promise.all([
      prisma.customer.findMany({
        where: { phoneNumber: { contains: cleanPhone } },
        take: 10,
        select: {
          id: true,
          fullName: true,
          phoneNumber: true,
          address: true,
          fullAddress: true,
          provinceName: true,
          districtName: true,
          communeName: true,
          provinceId: true,
          districtId: true,
          communeId: true,
          orders: {
            take: 1,
            orderBy: { createdAt: 'desc' },
            select: {
              items: { select: { productName: true }, take: 1 }
            }
          }
        }
      }),
      prisma.order.findMany({
        where: { billPhoneNumber: { contains: cleanPhone } },
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          billFullName: true,
          billPhoneNumber: true,
          shippingAddress: true,
          items: { select: { productName: true }, take: 1 },
          createdAt: true
        }
      }),
      prisma.serial.findMany({
        where: { customerPhone: { contains: cleanPhone } },
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          customerName: true,
          customerPhone: true,
          address: true,
          province: true,
          productLine: true,
          model: true,
          serialNumber: true,
          createdAt: true
        }
      })
    ]);

    const suggestions: any[] = [];
    const seen = new Set<string>();

    dbCustomers.forEach(c => {
      const key = `customer_${(c.phoneNumber || '').trim()}_${(c.fullName || '').trim()}`.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        suggestions.push({
          id: c.id,
          fullName: c.fullName || 'Khách hàng',
          phoneNumber: c.phoneNumber,
          address: c.address,
          fullAddress: c.fullAddress || c.address || '',
          provinceName: c.provinceName || '',
          districtName: c.districtName || '',
          communeName: c.communeName || '',
          productName: c.orders?.[0]?.items?.[0]?.productName || '',
          type: 'customer'
        });
      }
    });

    dbOrders.forEach(o => {
      const prodName = o.items?.[0]?.productName || '';
      const key = `order_${(o.billPhoneNumber || '').trim()}_${(o.billFullName || '').trim()}_${prodName}`.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        const sAddr = o.shippingAddress as any;
        suggestions.push({
          id: o.id,
          fullName: o.billFullName || 'Khách hàng',
          phoneNumber: o.billPhoneNumber,
          address: sAddr?.address || '',
          fullAddress: sAddr?.full_address || sAddr?.address || '',
          provinceName: sAddr?.province_name || sAddr?.province || '',
          productName: prodName,
          type: 'order'
        });
      }
    });

    dbSerials.forEach(s => {
      const key = `serial_${(s.customerPhone || '').trim()}_${(s.serialNumber || s.id)}`.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        suggestions.push({
          id: s.id,
          fullName: s.customerName || 'Khách hàng',
          phoneNumber: s.customerPhone,
          address: s.address,
          fullAddress: s.address || '',
          provinceName: s.province || '',
          productLine: s.productLine || '',
          model: s.model || '',
          productName: [s.productLine, s.model].filter(Boolean).join(' ') || s.serialNumber,
          serialNumber: s.serialNumber,
          type: 'serial'
        });
      }
    });

    res.json(suggestions);
  } catch (error: any) {
    logger.error('Search customers error', { error: error.message });
    res.status(500).json({ error: 'Lỗi tìm kiếm thông tin khách hàng' });
  }
}

/**
 * GET /api/orders/:id
 * Lấy chi tiết một đơn hàng
 */
export async function getOrderById(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    let order = await prisma.order.findUnique({
      where: { id: id as string },
      include: {
        items: true,
        customer: true,
        assignedKtv: {
          select: {
            id: true,
            fullName: true
          }
        },
        salesKtv: {
          select: {
            id: true,
            fullName: true,
            phoneNumber: true
          }
        },
        mainStation: true,
        techStation: true,
        serials: true
      }
    });

    if (!order) {
      // Thử tìm theo pancakeOrderId nếu id là số hoặc có tiền tố M (VD: M123, 5370)
      const idStr = String(id);
      const cleanPancakeId = idStr.startsWith('M') || idStr.startsWith('m')
        ? -parseInt(idStr.slice(1), 10)
        : parseInt(idStr, 10);
      if (!isNaN(cleanPancakeId)) {
        order = await prisma.order.findFirst({
          where: { pancakeOrderId: cleanPancakeId },
          include: {
            items: true,
            customer: true,
            assignedKtv: {
              select: {
                id: true,
                fullName: true
              }
            },
            salesKtv: {
              select: {
                id: true,
                fullName: true,
                phoneNumber: true
              }
            },
            mainStation: true,
            techStation: true,
            serials: true
          }
        });
      }
    }

    if (!order) {
      res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
      return;
    }

    await enrichOrderItemsWithImages([order]);

    res.json(order);
  } catch (error: any) {
    logger.error('Get order detail error', { id: req.params.id, error: error.message });
    res.status(500).json({ error: 'Lỗi lấy chi tiết đơn hàng' });
  }
}

/**
 * GET /api/orders/:id/audit
 * Lấy lịch sử thay đổi của 1 đơn hàng
 */
export async function getOrderAuditLogs(req: Request, res: Response): Promise<void> {
  try {
    const logs = await prisma.auditLog.findMany({
      where: { entityType: 'Order', entityId: req.params.id as string },
      orderBy: { createdAt: 'desc' },
      take: 50
    });
    res.json(logs);
  } catch (error: any) {
    logger.error('Get audit log error', { error: error.message });
    res.status(500).json({ error: 'Lỗi lấy lịch sử' });
  }
}

/**
 * POST /api/orders/:id/call-customer
 * KTV nhấn nút "Gọi khách hàng" → ghi nhận mốc thời gian
 * Chỉ KTV được phân công đơn mới có quyền gọi
 */
export async function callCustomerForOrder(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string;

    // Tìm đơn hàng
    const order = await prisma.order.findUnique({ where: { id } });
    if (!order) {
      res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
      return;
    }

    // Chỉ KTV được phân công mới được gọi
    if (req.user?.role === 'KTV' && order.assignedKtvId !== req.user.id) {
      res.status(403).json({ error: 'Bạn không được phân công đơn hàng này' });
      return;
    }

    // Cập nhật thời gian gọi khách (luôn update theo lần nhấn cuối)
    const now = new Date();
    const updated = await prisma.order.update({
      where: { id },
      data: { ktvCalledAt: now },
    });

    logger.info('KTV called customer', { orderId: id, ktvId: req.user?.id, calledAt: now.toISOString() });
    res.json({ ktvCalledAt: updated.ktvCalledAt });
  } catch (error: any) {
    logger.error('Call customer error', { error: error.message });
    res.status(500).json({ error: 'Lỗi ghi nhận gọi khách' });
  }
}

/**
 * POST /api/orders/:id/reschedule
 * KTV yêu cầu hẹn lại lịch làm việc với khách hàng:
 * - Cập nhật appointmentTime mới
 * - Cập nhật lý do hẹn lại rescheduleReason
 * - Trạng thái chuyển về "chờ xử lý"
 * - Thu hồi phân bổ assignedKtvId = null (trả ca về cho Admin)
 * - Tạo Audit Log ghi nhận hành động hẹn lại
 */
export async function rescheduleOrder(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string;
    const { appointmentTime, rescheduleReason } = req.body;

    if (!appointmentTime || !rescheduleReason) {
      res.status(400).json({ error: 'Thiếu thời gian hẹn mới hoặc lý do hẹn lại' });
      return;
    }

    // Tìm đơn hàng
    const order = await prisma.order.findUnique({ where: { id } });
    if (!order) {
      res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
      return;
    }

    // Chỉ KTV được phân công đơn mới được hẹn lại
    if (req.user?.role === 'KTV' && order.assignedKtvId !== req.user.id) {
      res.status(403).json({ error: 'Bạn không được phân công đơn hàng này' });
      return;
    }

    const newApptTime = new Date(appointmentTime);

    // Cập nhật đơn hàng
    const updatedOrder = await prisma.order.update({
      where: { id },
      data: {
        appointmentTime: newApptTime,
        rescheduleReason: rescheduleReason,
        adminStatus: 'chờ xử lý',
        assignedKtvId: null,
      },
    });

    // Ghi nhận Audit Log
    const changes = [
      { field: 'appointmentTime', from: order.appointmentTime, to: newApptTime },
      { field: 'rescheduleReason', from: order.rescheduleReason, to: rescheduleReason },
      { field: 'adminStatus', from: order.adminStatus, to: 'chờ xử lý' },
      { field: 'assignedKtvId', from: order.assignedKtvId, to: null },
    ];

    await prisma.auditLog.create({
      data: {
        entityType: 'Order',
        entityId: id,
        action: 'rescheduled',
        changes,
        userId: req.user!.id,
        userName: req.user!.fullName,
      },
    });

    logger.info('Order rescheduled by KTV', { orderId: id, ktvId: req.user?.id, newTime: newApptTime, reason: rescheduleReason });
    res.json({ success: true, message: 'Đã hẹn lại lịch và trả đơn hàng về Admin xử lý.', order: updatedOrder });
  } catch (error: any) {
    logger.error('Reschedule order error', { error: error.message });
    res.status(500).json({ error: 'Lỗi ghi nhận hẹn lại lịch làm việc' });
  }
}


/** Quyền cần có để đổi trạng thái đơn từ `oldStatus` sang `newStatus` (null = không cần quyền riêng). */
export function statusChangePermission(oldStatus: string | null, newStatus?: string | null): 'ORDER_CANCEL' | 'ORDER_REOPEN' | 'ORDER_COMPLETE_MANUAL' | null {
  if (!newStatus || newStatus === oldStatus) return null;
  if (newStatus === 'hủy đơn') return 'ORDER_CANCEL';
  if (oldStatus === 'hoàn thành' || oldStatus === 'hủy đơn') return 'ORDER_REOPEN';
  if (newStatus === 'hoàn thành') return 'ORDER_COMPLETE_MANUAL';
  return null;
}

/**
 * PATCH /api/orders/:id
 * Cập nhật đơn hàng (trạng thái, phân công, loại CV, trạm, hủy/khôi phục...)
 */
export async function updateOrder(req: Request, res: Response): Promise<void> {
  try {
    const role = req.user?.role;
    const group = req.user?.group;

    // Check permission to modify orders
    if (role === 'KTV' || (role === 'STAFF' && group === 'Service')) {
      res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa đơn hàng' });
      return;
    }

    const id = req.params.id as string;
    const {
      adminStatus, appointmentTime, assignedKtvId, salesKtvId,
      workType, serviceType, mainStationId, techStationId,
      rescheduleReason, cancelReason, note, warehouseId,
      items, customerName, customerPhone, address, province, moneyToCollect,
      promoCode, isExplicitUnassign, isExplicitClearSalesKtv
    } = req.body;

    // Lấy order hiện tại để so sánh cho audit và đồng bộ kho
    const oldOrder = await prisma.order.findUnique({
      where: { id },
      include: { items: true }
    });
    if (!oldOrder) {
      res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
      return;
    }

    const statusPermission = statusChangePermission(oldOrder.adminStatus, adminStatus);
    if (statusPermission && !(await userHasPermission(req.user, statusPermission))) {
      const isOwnCompleteAllowed =
        statusPermission === 'ORDER_COMPLETE_MANUAL' &&
        Boolean(req.user?.id) &&
        (oldOrder.rawData as any)?.creator?.id === req.user?.id &&
        (await userHasPermission(req.user, 'ORDER_COMPLETE_OWN'));
      if (!isOwnCompleteAllowed) {
        res.status(403).json({ error: 'Tài khoản của bạn không có quyền thực hiện thao tác này' });
        return;
      }
    }

    // Kiểm tra phân quyền chỉnh sửa cho đơn hàng tự tạo (manual order): có quyền hoặc là người tạo
    const isManualOrder = oldOrder.pancakeOrderId < 0;
    if (isManualOrder) {
      if (!(await userHasPermission(req.user, 'ORDER_EDIT_MANUAL'))) {
        const creationLog = await prisma.auditLog.findFirst({
          where: {
            entityType: 'Order',
            entityId: id,
            action: 'created_manual'
          },
          select: {
            userId: true
          }
        });
        const isCreator = creationLog && creationLog.userId === req.user?.id;
        if (!isCreator) {
          res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa đơn hàng tự tạo này' });
          return;
        }
      }
    }

    // Check IAM permission: user can only modify orders they can see
    const iamFilter = await buildOrderFilter(req.user);
    if (iamFilter) {
      const accessibleOrder = await prisma.order.findFirst({
        where: { id, ...iamFilter }
      });
      if (!accessibleOrder) {
        res.status(403).json({ error: 'Bạn không có quyền chỉnh sửa đơn hàng này' });
        return;
      }
    }

    const hasAssignPermission = await userHasPermission(req.user, 'ORDER_ASSIGN_KTV');
    const canReopenCompleted =
      oldOrder.adminStatus === 'hoàn thành' &&
      adminStatus === 'chờ xử lý' &&
      isExplicitUnassign === true &&
      (await userHasPermission(req.user, 'ORDER_REOPEN'));

    // ── KTV Assignment Protection Guard ──
    let effectiveAssignedKtvId = assignedKtvId;
    let effectiveMainStationId = mainStationId;
    let effectiveTechStationId = techStationId;
    let effectiveAdminStatus = adminStatus;
    let effectiveWarehouseId = warehouseId;
    let effectiveSalesKtvId = salesKtvId;

    // ── Sales KTV Protection Guard ──
    // Nếu đơn hàng đã có KTV bán hàng mà payload gửi lên rỗng/null mà KHÔNG có cờ chủ động gỡ
    // (do coordinator chỉ phân bổ KTV thi công hoặc do frontend cache cũ): BẢO TỒN KTV BÁN HÀNG CŨ!
    if (oldOrder.salesKtvId) {
      if (!salesKtvId && !isExplicitClearSalesKtv) {
        effectiveSalesKtvId = oldOrder.salesKtvId;
        logger.info('Protected salesKtvId from being wiped out without explicit clear flag', {
          orderId: id,
          role,
          preservedSalesKtvId: oldOrder.salesKtvId
        });
      }
    }

    if (oldOrder.adminStatus === 'hoàn thành' && !canReopenCompleted) {
      // Bảo tồn KTV thi công cũ của đơn đã hoàn thành, tránh làm lệch Báo cáo KTV (ServiceReport)
      if (effectiveAssignedKtvId !== undefined && effectiveAssignedKtvId !== oldOrder.assignedKtvId) {
        logger.warn('Blocked attempt to change assignedKtvId on a completed order', {
          orderId: id,
          currentKtv: oldOrder.assignedKtvId,
          requestedKtv: effectiveAssignedKtvId
        });
        effectiveAssignedKtvId = oldOrder.assignedKtvId;
      }
    }

    if (oldOrder.assignedKtvId) {
      // Đơn hàng ĐÃ CÓ KTV:
      if (!hasAssignPermission && !canReopenCompleted) {
        // User không có quyền ĐPV/Admin (ví dụ Sale, Hotline, Staff):
        // Tuyệt đối không cho phép gỡ hoặc đổi KTV, Trạm, Kho đã phân bổ
        effectiveAssignedKtvId = oldOrder.assignedKtvId;
        effectiveMainStationId = oldOrder.mainStationId;
        effectiveTechStationId = oldOrder.techStationId;
        if (effectiveAdminStatus === 'chờ xử lý') {
          effectiveAdminStatus = oldOrder.adminStatus;
        }
        if (oldOrder.warehouseId && effectiveWarehouseId !== oldOrder.warehouseId) {
          logger.info('Protected assigned warehouse from being changed by non-coordinator role', {
            orderId: id,
            role,
            preservedWarehouseId: oldOrder.warehouseId,
            requestedWarehouseId: effectiveWarehouseId
          });
          effectiveWarehouseId = oldOrder.warehouseId;
        }
      } else {
        // User có quyền ADMIN / DEV / COORDINATOR:
        // Nếu payload gửi assignedKtvId rỗng/null nhưng KHÔNG có cờ isExplicitUnassign = true
        // (xảy ra khi modal submit thiếu KTV hoặc form stale state):
        if (!assignedKtvId && !isExplicitUnassign) {
          effectiveAssignedKtvId = oldOrder.assignedKtvId;
          effectiveMainStationId = mainStationId !== undefined ? mainStationId : oldOrder.mainStationId;
          effectiveTechStationId = techStationId !== undefined ? techStationId : oldOrder.techStationId;
          if (effectiveAdminStatus === 'chờ xử lý') {
            effectiveAdminStatus = oldOrder.adminStatus;
          }
        }
      }
    } else {
      // Đơn hàng CHƯA CÓ KTV:
      // User không có quyền phân bổ mà cố tình gửi assignedKtvId
      if (!hasAssignPermission && assignedKtvId) {
        effectiveAssignedKtvId = null;
        effectiveMainStationId = null;
        effectiveTechStationId = null;
      }
    }

    // Validation: Require workType and serviceType if KTV is being assigned or already assigned (only for non-completed orders)
    const finalKtvId = effectiveAssignedKtvId !== undefined ? effectiveAssignedKtvId : oldOrder.assignedKtvId;
    const finalWorkType = workType !== undefined ? workType : oldOrder.workType;
    const finalServiceType = serviceType !== undefined ? serviceType : oldOrder.serviceType;

    if (finalKtvId && oldOrder.adminStatus !== 'hoàn thành') {
      if (!finalWorkType || !finalWorkType.trim() || finalWorkType === 'Chưa xác định') {
        res.status(400).json({ error: 'Vui lòng chọn loại công việc trước khi phân công KTV.' });
        return;
      }
      if (!finalServiceType || !finalServiceType.trim() || finalServiceType === 'Chưa xác định') {
        res.status(400).json({ error: 'Vui lòng chọn loại dịch vụ chi tiết trước khi phân công KTV.' });
        return;
      }
    }

    const updateData: any = {};
    const changes: any[] = [];

    if (effectiveWarehouseId !== undefined && effectiveWarehouseId !== oldOrder.warehouseId) {
      const apiKey = process.env.PANCAKE_API_KEY;
      const shopId = '1635300067';
      if (!apiKey) {
        res.status(500).json({ error: 'Thiếu cấu hình PANCAKE_API_KEY trên máy chủ.' });
        return;
      }

      // Đơn hàng Pancake POS (pancakeOrderId > 0) đồng bộ kho sang Pancake POS khi đổi kho trên Truliva App
      const shouldSyncWarehouseToPancake = !isManualOrder;

      let warehouseName = 'Kho hàng';
      try {
        const whs = await fetchPancakeWarehouses();
        const matchedWh = whs.find((w: any) => String(w.id) === String(effectiveWarehouseId));
        if (matchedWh) {
          warehouseName = matchedWh.name;
        }
      } catch (whErr) {
        logger.warn('Failed to fetch warehouse name from cache/Pancake POS API, using default name', whErr);
      }

      // Kiểm tra xem kho trên Pancake POS thực chất đã là kho này chưa (trường hợp oldOrder.warehouseId null nhưng warehouseInfo đã có tên kho)
      const oldWhInfo = (oldOrder.warehouseInfo as any) || {};
      const oldRaw = (oldOrder.rawData as any) || {};
      const oldPosWhId = oldOrder.warehouseId || oldWhInfo.id || oldRaw.warehouse_id || oldRaw.warehouseId;
      const oldPosWhName = oldWhInfo.name || oldRaw.warehouse_name || oldRaw.warehouse_info?.name;
      const isAlreadySameWarehouseOnPos =
        Boolean(oldPosWhId && String(oldPosWhId) === String(effectiveWarehouseId)) ||
        Boolean(oldPosWhName && warehouseName && oldPosWhName.trim() === warehouseName.trim());

      updateData.warehouseId = effectiveWarehouseId;
      updateData.warehouseInfo = { id: effectiveWarehouseId, name: warehouseName };

      changes.push({ field: 'warehouseId', from: oldOrder.warehouseId, to: effectiveWarehouseId });
      changes.push({ field: 'warehouseInfo', from: oldOrder.warehouseInfo, to: updateData.warehouseInfo });

      if (shouldSyncWarehouseToPancake && effectiveWarehouseId && !isAlreadySameWarehouseOnPos) {
        if (isSandboxEnvironment()) {
          logSandboxBlockedAction('syncWarehouseChangeToPancake (updateOrder)', {
            pancakeOrderId: oldOrder.pancakeOrderId,
            warehouseId: effectiveWarehouseId
          });
        } else {
          // Đổi kho trên POS TRƯỚC khi lưu: POS từ chối (vd thiếu tồn) thì không lưu gì, tránh Truliva và POS lệch kho.
          // Đơn có combo phải gửi kèm items, nếu không POS nhân đôi dòng thành phần (xem pancakeWarehouseSync.ts)
          try {
            await syncOrderWarehouseToPancake(oldOrder.pancakeOrderId, String(effectiveWarehouseId));
          } catch (err: any) {
            const posMsg = err.response?.data?.message || err.message;
            logger.warn('Rejected warehouse change: Pancake POS refused', {
              orderId: id,
              pancakeOrderId: oldOrder.pancakeOrderId,
              warehouseId: effectiveWarehouseId,
              error: posMsg
            });
            res.status(400).json({
              error: `Không đổi được sang "${warehouseName}" trên Pancake POS: ${posMsg}. Đơn chưa được lưu, vui lòng chọn kho khác.`
            });
            return;
          }
        }
      } else {
        logger.info('Bypassed syncing warehouse change to Pancake POS (manual order or already matching POS warehouse)', {
          pancakeOrderId: oldOrder.pancakeOrderId,
          warehouseId: effectiveWarehouseId
        });
      }
    }

    // Auto update adminStatus if KTV is assigned and status is currently 'chờ xử lý'
    const finalKtv = effectiveAssignedKtvId !== undefined ? (effectiveAssignedKtvId || null) : oldOrder.assignedKtvId;
    let targetAdminStatus = effectiveAdminStatus;
    if (oldOrder.adminStatus === 'hoàn thành' && !canReopenCompleted) {
      // Đơn đã hoàn thành: Giữ nguyên 'hoàn thành', không tự động hạ về 'đang thực hiện' hay 'chờ xử lý'
      if (!effectiveAdminStatus || effectiveAdminStatus === 'đang thực hiện' || effectiveAdminStatus === 'chờ xử lý') {
        targetAdminStatus = 'hoàn thành';
        effectiveAdminStatus = 'hoàn thành';
      }
    } else if (finalKtv && (!targetAdminStatus || targetAdminStatus === 'chờ xử lý') && (!oldOrder.adminStatus || oldOrder.adminStatus === 'chờ xử lý')) {
      targetAdminStatus = 'đang thực hiện';
    } else if (!finalKtv && (targetAdminStatus === 'đang thực hiện' || (!targetAdminStatus && oldOrder.adminStatus === 'đang thực hiện'))) {
      targetAdminStatus = 'chờ xử lý';
    }

    // Chỉ gọi đồng bộ trạng thái sang Pancake POS khi thực sự có sự chuyển đổi trạng thái trên Pancake
    // (Lưu ý: 'chờ xử lý' <-> 'đang thực hiện' là trạng thái điều phối nội bộ, không làm thay đổi trạng thái trên Pancake POS)
    const isInternalDispatchTransition =
      (oldOrder.adminStatus === 'chờ xử lý' && targetAdminStatus === 'đang thực hiện') ||
      (oldOrder.adminStatus === 'đang thực hiện' && targetAdminStatus === 'chờ xử lý');

    if (targetAdminStatus !== undefined && targetAdminStatus !== oldOrder.adminStatus && !isInternalDispatchTransition) {
      try {
        await syncOrderStatusToPancake(oldOrder.pancakeOrderId, targetAdminStatus);
        updateData.pancakeSyncStatus = 'SUCCESS';
      } catch (err: any) {
        logger.warn('Failed to sync status update to Pancake POS API (non-blocking)', {
          pancakeOrderId: oldOrder.pancakeOrderId,
          error: err.message,
          response: err.response?.data
        });

        updateData.pancakeSyncStatus = 'FAILED';

        const errorMsg = err.response?.data?.message || err.response?.data?.errors?.order || err.message || 'Lỗi không xác định từ Pancake POS';
        const isTransitionError = err.response?.status === 422;

        if (isTransitionError) {
          (req as any).pancakeSyncWarning = `Đơn hàng trên Pancake POS đang ở trạng thái đã Hủy hoặc đã Hoàn thành, do đó API Pancake không cho phép tự động khôi phục ngược về 'Đã xác nhận'. Trạng thái trên Truliva vẫn được cập nhật thành công.`;
        } else {
          (req as any).pancakeSyncWarning = `Đã cập nhật trạng thái trên Truliva, nhưng không thể đồng bộ sang Pancake POS: ${errorMsg}.`;
        }
      }
    }

    // Helper ghi nhận thay đổi
    const track = (field: string, newVal: any) => {
      const oldVal = (oldOrder as any)[field];
      if (newVal !== undefined && newVal !== oldVal) {
        updateData[field] = newVal;
        changes.push({ field, from: oldVal, to: newVal });
      }
    };

    track('adminStatus', targetAdminStatus);
    track('workType', workType);
    track('serviceType', serviceType);
    track('mainStationId', effectiveMainStationId !== undefined ? (effectiveMainStationId || null) : oldOrder.mainStationId);
    track('techStationId', effectiveTechStationId !== undefined ? (effectiveTechStationId || null) : oldOrder.techStationId);
    track('rescheduleReason', rescheduleReason);
    track('cancelReason', cancelReason);
    track('note', note);
    track('promoCode', promoCode || null);

    if (effectiveAssignedKtvId !== undefined) {
      const val = effectiveAssignedKtvId || null;
      track('assignedKtvId', val);
    }

    if (effectiveSalesKtvId !== undefined) {
      const val = effectiveSalesKtvId || null;
      track('salesKtvId', val);
    }

    if (appointmentTime !== undefined) {
      const val = appointmentTime ? new Date(appointmentTime) : null;
      if (val) {
        if (isNaN(val.getTime())) {
          res.status(400).json({ error: 'Thời gian hẹn khách không hợp lệ' });
          return;
        }
        const oldValStr = oldOrder.appointmentTime ? new Date(oldOrder.appointmentTime).toISOString() : '';
        const newValStr = val.toISOString();
        if (oldValStr !== newValStr && oldOrder.adminStatus !== 'hoàn thành') {
          const apptDateVnStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(val);
          const todayVnStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
          if (apptDateVnStr < todayVnStr) {
            res.status(400).json({ error: 'Thời gian hẹn khách không được ở trong quá khứ. Vui lòng chọn từ ngày hôm nay trở đi.' });
            return;
          }
        }
      }
      updateData.appointmentTime = val;
      if (String(val) !== String(oldOrder.appointmentTime)) {
        changes.push({ field: 'appointmentTime', from: oldOrder.appointmentTime, to: val });
      }
    }

    // Support modifying customer info for manual orders (pancakeOrderId < 0)
    if (oldOrder.pancakeOrderId < 0) {
      if (customerPhone !== undefined || customerName !== undefined) {
        const phoneToUse = customerPhone !== undefined ? customerPhone.trim() : oldOrder.billPhoneNumber;
        const nameToUse = customerName !== undefined ? customerName.trim() : oldOrder.billFullName;

        let customerId = oldOrder.customerId;
        const normProvince = province !== undefined ? (province ? (normalizeProvince(province) || province.trim()) : '') : undefined;
        if (phoneToUse) {
          const existingCustomer = await prisma.customer.findFirst({
            where: { phoneNumber: phoneToUse }
          });
          if (existingCustomer) {
            customerId = existingCustomer.id;
            const customerUpdate: any = {};
            if (address && !existingCustomer.address) {
              customerUpdate.address = address;
              customerUpdate.fullAddress = address;
            }
            if (normProvince !== undefined) {
              customerUpdate.provinceName = normProvince || null;
            }
            if (Object.keys(customerUpdate).length > 0) {
              await prisma.customer.update({
                where: { id: customerId },
                data: customerUpdate
              });
            }
          } else {
            const newCustomer = await prisma.customer.create({
              data: {
                fullName: nameToUse || 'Khách hàng',
                phoneNumber: phoneToUse,
                address: address || null,
                fullAddress: address || null,
                provinceName: normProvince || null
              }
            });
            customerId = newCustomer.id;
          }
        }

        if (customerId !== oldOrder.customerId) {
          updateData.customerId = customerId;
          changes.push({ field: 'customerId', from: oldOrder.customerId, to: customerId });
        }
        if (customerName !== undefined && customerName.trim() !== oldOrder.billFullName) {
          updateData.billFullName = customerName.trim();
          changes.push({ field: 'billFullName', from: oldOrder.billFullName, to: updateData.billFullName });
        }
        if (customerPhone !== undefined && phoneToUse !== oldOrder.billPhoneNumber) {
          updateData.billPhoneNumber = phoneToUse;
          changes.push({ field: 'billPhoneNumber', from: oldOrder.billPhoneNumber, to: updateData.billPhoneNumber });
        }
      }

      if (address !== undefined || province !== undefined) {
        const normProvince = province !== undefined ? (province ? (normalizeProvince(province) || province.trim()) : '') : undefined;
        const currentAddr = oldOrder.shippingAddress as any;
        const rawFallbackProv = currentAddr?.province_name || currentAddr?.province || '';
        const targetProv = normProvince !== undefined ? normProvince : (normalizeProvince(rawFallbackProv) || rawFallbackProv);
        const newAddr = {
          full_address: address !== undefined ? address : (currentAddr?.full_address || ''),
          province_name: targetProv,
          province: targetProv,
          district_name: currentAddr?.district_name || ''
        };
        updateData.shippingAddress = newAddr;
        changes.push({ field: 'shippingAddress', from: oldOrder.shippingAddress, to: newAddr });
      }

      if (moneyToCollect !== undefined) {
        const val = Number(moneyToCollect) || 0;
        if (val !== oldOrder.moneyToCollect) {
          updateData.moneyToCollect = val;
          changes.push({ field: 'moneyToCollect', from: oldOrder.moneyToCollect, to: val });
        }
      }
    }

    if (items !== undefined && Array.isArray(items)) {
      // Tự động khử trùng lặp (Deduplicate) & strip components khỏi combo cha bằng sanitizeItemsForPancake
      const sanitizedItems = sanitizeItemsForPancake(items);

      // Xóa các items cũ
      await prisma.orderItem.deleteMany({
        where: { orderId: id }
      });

      // Tạo các items mới
      if (sanitizedItems.length > 0) {
        const newItemsData = sanitizedItems.map((item: any) => {
          return {
            orderId: id,
            productName: item.productName || 'Sản phẩm',
            sku: item.sku || null,
            quantity: Number(item.quantity) || 1,
            price: Number(item.price) || 0,
            discount: Number(item.discount) || 0
          };
        });

        await prisma.orderItem.createMany({
          data: newItemsData
        });
      }

      // Cập nhật totalQuantity
      const totalQuantity = sanitizedItems.reduce((acc: number, curr: any) => acc + (Number(curr.quantity) || 1), 0);
      updateData.totalQuantity = totalQuantity;
      changes.push({ field: 'items', from: oldOrder.totalQuantity, to: totalQuantity });

      // Cập nhật totalPrice cho đơn thủ công
      if (oldOrder.pancakeOrderId < 0) {
        const totalPrice = sanitizedItems.reduce((acc: number, curr: any) => acc + ((Number(curr.price) || 0) * (Number(curr.quantity) || 1)), 0);
        updateData.totalPrice = totalPrice;
        changes.push({ field: 'totalPrice', from: oldOrder.totalPrice, to: totalPrice });
      }
    }

    // Thực hiện cập nhật và trả về đầy đủ quan hệ để Frontend cập nhật state tại chỗ (không cần reload cả bảng)
    const order = await prisma.order.update({
      where: { id },
      data: updateData,
      include: {
        customer: true,
        items: true,
        assignedKtv: {
          select: { id: true, fullName: true, username: true, phoneNumber: true }
        },
        salesKtv: {
          select: { id: true, fullName: true, username: true, phoneNumber: true }
        },
        mainStation: {
          select: { id: true, name: true }
        },
        techStation: {
          select: { id: true, name: true }
        },
        serials: {
          select: {
            id: true,
            serialNumber: true,
            model: true,
            productLine: true,
            status: true,
            activationDate: true,
            warrantyExpiryDate: true,
            customerConfirmationDate: true,
          }
        },
        serviceReports: {
          where: { approvalStatus: { not: 'REJECTED' } },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            serialNumber: true,
            createdAt: true,
            updatedAt: true,
            approvalStatus: true
          }
        }
      }
    });

    await enrichOrderItemsWithImages([order]);

    // [RULE 7 - ZERO HARD-DELETE POLICY] Khi chuyển sang hủy đơn, tuyệt đối không xóa báo cáo kỹ thuật
    if (adminStatus === 'hủy đơn') {
      await prisma.serviceReport.updateMany({
        where: { orderId: id, approvalStatus: { not: 'APPROVED' } },
        data: { approvalStatus: 'REJECTED' }
      });
      logger.info(`Preserved service reports for cancelled order under Zero Hard-Delete Policy`, { orderId: id });
    }

    // Ghi audit log

    if (changes.length > 0) {
      let action = 'updated';
      if (adminStatus === 'hủy đơn') action = 'cancelled';
      if (assignedKtvId && !oldOrder.assignedKtvId) action = 'assigned';
      if ((oldOrder.adminStatus === 'hủy đơn' || oldOrder.adminStatus === 'hoàn thành') && adminStatus && adminStatus !== oldOrder.adminStatus && adminStatus !== 'hủy đơn') action = 'restored';

      await prisma.auditLog.create({
        data: {
          entityType: 'Order',
          entityId: id,
          action,
          changes,
          userId: req.user!.id,
          userName: req.user!.fullName
        }
      });
    }

    // Gửi thông báo đẩy cho KTV nếu có gán KTV mới
    if (assignedKtvId && assignedKtvId !== oldOrder.assignedKtvId) {
      const customerName = order.billFullName || 'Khách hàng';
      const workTypeText = order.workType || 'công việc';
      const title = 'Dịch vụ mới được phân công';
      const displayOrderId = order.pancakeOrderId < 0 ? `M${Math.abs(order.pancakeOrderId)}` : `#${order.pancakeOrderId}`;
      const body = `Bạn vừa được phân công dịch vụ mới ${displayOrderId} (${workTypeText}) cho khách hàng ${customerName}`;

      // 1. Gửi qua FCM Native
      sendPushNotification(assignedKtvId, title, body, {
        type: 'ORDER_ASSIGNED',
        orderId: order.id,
        pancakeOrderId: order.pancakeOrderId < 0 ? `M${Math.abs(order.pancakeOrderId)}` : String(order.pancakeOrderId)
      }).catch(err => {
        logger.error('Failed to trigger push notification for KTV assignment', { error: err.message });
      });

      // 2. Gửi qua Web Push PWA
      sendWebPushNotification(assignedKtvId, title, body, {
        type: 'ORDER_ASSIGNED',
        orderId: order.id,
        pancakeOrderId: order.pancakeOrderId < 0 ? `M${Math.abs(order.pancakeOrderId)}` : String(order.pancakeOrderId)
      }).catch(err => {
        logger.error('Failed to trigger Web Push notification for KTV assignment', { error: err.message });
      });
    }

    logger.info('Order updated by admin', { orderId: id, by: req.user?.id, changes });
    broadcastEvent('ORDER_UPDATED', { orderId: order.id, pancakeOrderId: order.pancakeOrderId });
    res.json({
      order,
      warning: (req as any).pancakeSyncWarning || null
    });
  } catch (error: any) {
    logger.error('Update order error', { error: error.message });
    res.status(500).json({ error: 'Lỗi cập nhật đơn hàng' });
  }
}

/**
 * POST /api/orders/:id/sync
 * Manually sync a single Pancake order by pulling its latest data from Pancake POS API
 */
export async function syncSingleOrder(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string;

    const order = await prisma.order.findUnique({
      where: { id },
      select: { pancakeOrderId: true }
    });

    if (!order || !order.pancakeOrderId || order.pancakeOrderId <= 0) {
      res.status(400).json({ error: 'Đơn hàng không thuộc Pancake hoặc không tìm thấy' });
      return;
    }

    const apiKey = process.env.PANCAKE_API_KEY;
    const shopId = '1635300067'; // Default Shop ID

    if (!apiKey) {
      res.status(500).json({ error: 'Chưa cấu hình API Key cho Pancake POS' });
      return;
    }

    const response = await axios.get(`${PANCAKE_API_BASE}/api/v1/shops/${shopId}/orders/${order.pancakeOrderId}`, {
      params: { api_key: apiKey },
      timeout: 10000
    });

    if (response.data && response.data.success && response.data.data) {
      const orderPayload = response.data.data;
      // Re-use processOrderEvent to parse and update the order
      await processOrderEvent(null, orderPayload);

      const updatedOrder = await prisma.order.findUnique({
        where: { id },
        include: {
          assignedKtv: true,
          mainStation: true,
          techStation: true
        }
      });
      res.json({ success: true, message: 'Đồng bộ đơn hàng thành công', order: updatedOrder });
    } else {
      res.status(400).json({ error: 'Không thể lấy thông tin chi tiết đơn hàng từ Pancake POS API' });
    }
  } catch (error: any) {
    logger.error('Manual single order sync failed', { orderId: req.params.id, error: error.message });
    const isPancakeKeyError = error.response?.status === 403 || error.response?.data?.error_code === 105;
    const errorMsg = isPancakeKeyError
      ? 'API Key của Pancake POS đã hết hạn hoặc không hợp lệ (mã lỗi 105). Vui lòng cấu hình lại PANCAKE_API_KEY trong file .env trên máy chủ.'
      : error.message;
    res.status(500).json({ error: 'Lỗi khi đồng bộ đơn hàng: ' + errorMsg });
  }
}

/**
 * POST /api/orders/sync
 * Đồng bộ thủ công 50 đơn hàng gần nhất từ Pancake POS
 */
export async function syncOrders(req: Request, res: Response): Promise<void> {
  try {
    // 🛡️ Kiểm tra trạng thái Cầu chì tự ngắt Circuit Breaker
    const cbStatus = pancakeCircuitBreaker.getStatus();
    if (cbStatus.isLocked) {
      res.status(423).json({
        error: 'Cầu chì bảo vệ Pancake POS đang KHÓA HẲN (do xác thực thất bại liên tiếp). Vui lòng cập nhật PANCAKE_API_KEY mới trong .env hoặc Reset cầu chì trước khi đồng bộ.'
      });
      return;
    }
    const cbCheck = pancakeCircuitBreaker.canExecute();
    if (!cbCheck.allowed) {
      res.status(429).json({
        error: `Hệ thống đang trong thời gian giãn cách thử lại (${cbCheck.waitSeconds}s còn lại). Vui lòng chờ trước khi đồng bộ tiếp.`
      });
      return;
    }

    logger.info('Manual orders sync initiated by user', { userId: req.user?.id, role: req.user?.role });
    const [count, reconciledCount] = await Promise.all([
      syncRecentOrders(30),
      reconcileDraftOrders(30)
    ]);
    broadcastEvent('ORDER_UPDATED', { action: 'manual_sync', count, reconciledCount });
    res.json({
      success: true,
      message: `Đồng bộ thành công ${count} đơn hàng gần đây và cập nhật trạng thái ${reconciledCount} đơn vừa xác nhận từ Pancake.`
    });
  } catch (error: any) {
    logger.error('Manual orders sync failed', { error: error.message });
    const isPancakeKeyError = error.response?.status === 403 || error.response?.data?.error_code === 105;
    const errorMsg = isPancakeKeyError
      ? 'API Key của Pancake POS đã hết hạn hoặc không hợp lệ (mã lỗi 105). Vui lòng cấu hình lại PANCAKE_API_KEY trong file .env trên máy chủ.'
      : (error.message || 'Lỗi đồng bộ đơn hàng từ Pancake');
    res.status(500).json({ error: errorMsg });
  }
}

/**
 * PATCH /api/orders/bulk/assign
 * Bulk assign stations, KTV, warehouse, and reschedule multiple orders
 */
export async function bulkAssignOrders(req: Request, res: Response): Promise<void> {
  try {
    const {
      orderIds,
      mainStationId,
      techStationId,
      assignedKtvId,
      appointmentTime,
      rescheduleReason,
      warehouseId,
      workType,
      serviceType
    } = req.body;

    if (!Array.isArray(orderIds) || orderIds.length === 0) {
      res.status(400).json({ error: 'Danh sách ID đơn hàng không hợp lệ hoặc rỗng.' });
      return;
    }

    if (mainStationId) {
      // Kiểm tra trạm chính tồn tại
      const mainStation = await prisma.mainStation.findUnique({
        where: { id: mainStationId }
      });
      if (!mainStation) {
        res.status(404).json({ error: 'Trạm chính không tồn tại trên hệ thống.' });
        return;
      }
    }

    // Lọc quyền xem đơn hàng
    const iamFilter = await buildOrderFilter(req.user);
    const oldOrders = await prisma.order.findMany({
      where: {
        id: { in: orderIds },
        ...(iamFilter || {})
      },
      include: { items: true }
    });

    if (oldOrders.length === 0) {
      res.status(400).json({ error: 'Không tìm thấy đơn hàng nào hợp lệ hoặc bạn không có quyền chỉnh sửa.' });
      return;
    }

    // Validation: Require workType and serviceType if KTV is being assigned or already assigned
    for (const oldOrder of oldOrders) {
      const finalKtvId = assignedKtvId !== undefined ? assignedKtvId : oldOrder.assignedKtvId;
      const finalWorkType = workType !== undefined ? workType : oldOrder.workType;
      const finalServiceType = serviceType !== undefined ? serviceType : oldOrder.serviceType;

      if (finalKtvId) {
        const displayId = oldOrder.pancakeOrderId < 0 ? `M${Math.abs(oldOrder.pancakeOrderId)}` : `#${oldOrder.pancakeOrderId}`;
        if (!finalWorkType || !finalWorkType.trim() || finalWorkType === 'Chưa xác định') {
          res.status(400).json({ error: `Đơn hàng ${displayId} chưa chọn Loại công việc. Vui lòng chọn Loại công việc trước khi phân công KTV.` });
          return;
        }
        if (!finalServiceType || !finalServiceType.trim() || finalServiceType === 'Chưa xác định') {
          res.status(400).json({ error: `Đơn hàng ${displayId} chưa chọn Loại dịch vụ chi tiết. Vui lòng chọn Loại dịch vụ chi tiết trước khi phân công KTV.` });
          return;
        }
      }
    }

    // Fetch warehouse list from cache for Pancake sync if warehouseId is provided
    let warehouses: any[] = [];
    const apiKey = process.env.PANCAKE_API_KEY;
    const shopId = '1635300067';
    if (warehouseId && apiKey) {
      try {
        warehouses = await fetchPancakeWarehouses();
      } catch (err) {
        logger.warn('Failed to fetch warehouse list from cache/Pancake POS API in bulk assign', err);
      }
    }

    const results: any[] = [];
    const warnings: string[] = [];

    // Loop through each order and update
    for (const oldOrder of oldOrders) {
      const updateData: any = {};
      const changes: any[] = [];

      // Main Station (optional)
      if (mainStationId && mainStationId !== oldOrder.mainStationId) {
        updateData.mainStationId = mainStationId;
        changes.push({ field: 'mainStationId', from: oldOrder.mainStationId, to: mainStationId });
      }

      // Tech Station
      if (techStationId !== undefined && techStationId !== oldOrder.techStationId) {
        updateData.techStationId = techStationId || null;
        changes.push({ field: 'techStationId', from: oldOrder.techStationId, to: techStationId || null });
      }

      // Work Type
      if (workType !== undefined && workType !== oldOrder.workType) {
        updateData.workType = workType || null;
        changes.push({ field: 'workType', from: oldOrder.workType, to: workType || null });
      }

      // Service Type
      if (serviceType !== undefined && serviceType !== oldOrder.serviceType) {
        updateData.serviceType = serviceType || null;
        changes.push({ field: 'serviceType', from: oldOrder.serviceType, to: serviceType || null });
      }

      // KTV Assignment
      if (assignedKtvId !== undefined && assignedKtvId !== oldOrder.assignedKtvId) {
        updateData.assignedKtvId = assignedKtvId || null;
        changes.push({ field: 'assignedKtvId', from: oldOrder.assignedKtvId, to: assignedKtvId || null });
      }

      // Auto update adminStatus if KTV is assigned (newly or previously) and status is currently 'chờ xử lý'
      const effectiveKtv = assignedKtvId !== undefined ? (assignedKtvId || null) : oldOrder.assignedKtvId;
      if (effectiveKtv && (!oldOrder.adminStatus || oldOrder.adminStatus === 'chờ xử lý') && !updateData.adminStatus) {
        updateData.adminStatus = 'đang thực hiện';
        changes.push({ field: 'adminStatus', from: oldOrder.adminStatus, to: 'đang thực hiện' });
      }

      // Appointment Time
      if (appointmentTime !== undefined) {
        const newAppTime = appointmentTime ? new Date(appointmentTime) : null;
        const oldAppTime = oldOrder.appointmentTime ? new Date(oldOrder.appointmentTime) : null;
        if (String(newAppTime) !== String(oldAppTime)) {
          updateData.appointmentTime = newAppTime;
          changes.push({ field: 'appointmentTime', from: oldOrder.appointmentTime, to: newAppTime });

          if (rescheduleReason) {
            updateData.rescheduleReason = rescheduleReason;
            changes.push({ field: 'rescheduleReason', from: oldOrder.rescheduleReason, to: rescheduleReason });
          }
        }
      }

      // Warehouse
      if (warehouseId !== undefined && warehouseId !== oldOrder.warehouseId) {
        const isManualOrder = oldOrder.pancakeOrderId < 0;
        const shouldSyncWarehouseToPancake = !isManualOrder;

        let warehouseName = 'Kho hàng';
        const matchedWh = warehouses.find((w: any) => String(w.id) === String(warehouseId));
        if (matchedWh) {
          warehouseName = matchedWh.name;
        }

        const oldWhInfo = (oldOrder.warehouseInfo as any) || {};
        const oldRaw = (oldOrder.rawData as any) || {};
        const oldPosWhId = oldOrder.warehouseId || oldWhInfo.id || oldRaw.warehouse_id || oldRaw.warehouseId;
        const oldPosWhName = oldWhInfo.name || oldRaw.warehouse_name || oldRaw.warehouse_info?.name;
        const isAlreadySameWarehouseOnPos =
          Boolean(oldPosWhId && String(oldPosWhId) === String(warehouseId)) ||
          Boolean(oldPosWhName && warehouseName && oldPosWhName.trim() === warehouseName.trim());

        // Đổi kho trên POS trước; POS từ chối thì đơn này giữ kho cũ (các thay đổi khác vẫn lưu) và báo cảnh báo.
        let posAccepted = true;
        if (shouldSyncWarehouseToPancake && warehouseId && apiKey && !isAlreadySameWarehouseOnPos) {
          if (isSandboxEnvironment()) {
            logSandboxBlockedAction('syncWarehouseChangeToPancake (bulkAssignOrders)', {
              pancakeOrderId: oldOrder.pancakeOrderId,
              warehouseId
            });
          } else {
            try {
              await syncOrderWarehouseToPancake(oldOrder.pancakeOrderId, String(warehouseId));
            } catch (err: any) {
              posAccepted = false;
              const posMsg = err.response?.data?.message || err.message;
              logger.warn('Bulk assign: Pancake POS refused warehouse change, kept old warehouse', {
                orderId: oldOrder.id,
                pancakeOrderId: oldOrder.pancakeOrderId,
                warehouseId,
                error: posMsg
              });
              warnings.push(`Đơn #${oldOrder.pancakeOrderId}: không đổi được sang "${warehouseName}" trên Pancake POS (${posMsg}), đơn giữ kho cũ.`);
            }
          }
        }

        if (posAccepted) {
          updateData.warehouseId = warehouseId;
          updateData.warehouseInfo = { id: warehouseId, name: warehouseName };
          changes.push({ field: 'warehouseId', from: oldOrder.warehouseId, to: warehouseId });
          changes.push({ field: 'warehouseInfo', from: oldOrder.warehouseInfo, to: updateData.warehouseInfo });
        }
      }

      // Sync status to Pancake POS only if it is not an internal dispatch transition ('chờ xử lý' -> 'đang thực hiện')
      if (updateData.adminStatus && updateData.adminStatus !== 'đang thực hiện') {
        try {
          await syncOrderStatusToPancake(oldOrder.pancakeOrderId, updateData.adminStatus);
          updateData.pancakeSyncStatus = 'SUCCESS';
        } catch (err: any) {
          updateData.pancakeSyncStatus = 'FAILED';
          const errorMsg = err.response?.data?.message || err.response?.data?.errors?.order || err.message || 'Lỗi không xác định từ Pancake POS';
          warnings.push(`Đơn #${oldOrder.pancakeOrderId}: Không thể đồng bộ trạng thái sang Pancake: ${errorMsg}`);
        }
      }

      if (changes.length > 0) {
        // Save to Database
        const updatedOrder = await prisma.order.update({
          where: { id: oldOrder.id },
          data: updateData,
        });

        // Audit Log
        let action = 'updated';
        if (updateData.adminStatus === 'hủy đơn') action = 'cancelled';
        if (assignedKtvId && !oldOrder.assignedKtvId) action = 'assigned';

        await prisma.auditLog.create({
          data: {
            entityType: 'Order',
            entityId: oldOrder.id,
            action,
            changes,
            userId: req.user!.id,
            userName: req.user!.fullName
          }
        });

        // KTV Push Notification
        if (assignedKtvId && assignedKtvId !== oldOrder.assignedKtvId) {
          const customerName = updatedOrder.billFullName || 'Khách hàng';
          const workTypeText = updatedOrder.workType || 'công việc';
          const title = 'Dịch vụ mới được phân công (hàng loạt)';
          const displayOrderId = updatedOrder.pancakeOrderId < 0 ? `M${Math.abs(updatedOrder.pancakeOrderId)}` : `#${updatedOrder.pancakeOrderId}`;
          const body = `Bạn vừa được phân công dịch vụ mới ${displayOrderId} (${workTypeText}) cho khách hàng ${customerName}`;

          sendPushNotification(assignedKtvId, title, body, {
            type: 'ORDER_ASSIGNED',
            orderId: updatedOrder.id,
            pancakeOrderId: updatedOrder.pancakeOrderId < 0 ? `M${Math.abs(updatedOrder.pancakeOrderId)}` : String(updatedOrder.pancakeOrderId)
          }).catch(err => {
            logger.error('Failed to trigger push notification for KTV bulk assignment', { error: err.message });
          });

          sendWebPushNotification(assignedKtvId, title, body, {
            type: 'ORDER_ASSIGNED',
            orderId: updatedOrder.id,
            pancakeOrderId: updatedOrder.pancakeOrderId < 0 ? `M${Math.abs(updatedOrder.pancakeOrderId)}` : String(updatedOrder.pancakeOrderId)
          }).catch(err => {
            logger.error('Failed to trigger Web Push notification for KTV bulk assignment', { error: err.message });
          });
        }

        logger.info('Order updated via bulk assign', { orderId: oldOrder.id, changes });
        broadcastEvent('ORDER_UPDATED', { orderId: updatedOrder.id, pancakeOrderId: updatedOrder.pancakeOrderId });
        results.push(updatedOrder);
      }
    }

    res.json({
      success: true,
      message: `Đã xử lý phân bổ cho ${oldOrders.length} đơn hàng. Cập nhật thành công ${results.length} đơn.`,
      warnings: warnings.length > 0 ? warnings : null
    });
  } catch (error: any) {
    logger.error('Bulk assign order error', { error: error.message });
    res.status(500).json({ error: 'Lỗi cập nhật đơn hàng hàng loạt' });
  }
}

/**
 * PATCH /api/orders/bulk/cancel
 * Bulk cancel multiple orders
 */
export async function bulkCancelOrders(req: Request, res: Response): Promise<void> {
  try {
    const { orderIds } = req.body;

    if (!Array.isArray(orderIds) || orderIds.length === 0) {
      res.status(400).json({ error: 'Danh sách ID đơn hàng không hợp lệ hoặc rỗng.' });
      return;
    }

    // Lọc quyền xem đơn hàng
    const iamFilter = await buildOrderFilter(req.user);
    const oldOrders = await prisma.order.findMany({
      where: {
        id: { in: orderIds },
        ...(iamFilter || {})
      },
      include: { items: true }
    });

    if (oldOrders.length === 0) {
      res.status(400).json({ error: 'Không tìm thấy đơn hàng nào hợp lệ hoặc bạn không có quyền chỉnh sửa.' });
      return;
    }

    let cancelledCount = 0;
    let skippedCount = 0;

    for (const oldOrder of oldOrders) {
      // Bỏ qua đơn đã hủy rồi
      if (oldOrder.adminStatus === 'hủy đơn') {
        skippedCount++;
        continue;
      }

      // Cập nhật trạng thái sang hủy đơn
      const updatedOrder = await prisma.order.update({
        where: { id: oldOrder.id },
        data: { adminStatus: 'hủy đơn' }
      });

      // [RULE 7 - ZERO HARD-DELETE POLICY] Không xóa báo cáo kỹ thuật
      await prisma.serviceReport.updateMany({
        where: { orderId: oldOrder.id, approvalStatus: { not: 'APPROVED' } },
        data: { approvalStatus: 'REJECTED' }
      });
      logger.info(`Bulk cancel: preserved service reports under Zero Hard-Delete Policy`, { orderId: oldOrder.id });

      // Ghi audit log
      await prisma.auditLog.create({
        data: {
          entityType: 'Order',
          entityId: oldOrder.id,
          action: 'cancelled',
          changes: [{ field: 'adminStatus', from: oldOrder.adminStatus, to: 'hủy đơn' }],
          userId: req.user!.id,
          userName: req.user!.fullName
        }
      });

      broadcastEvent('ORDER_UPDATED', { orderId: updatedOrder.id, pancakeOrderId: updatedOrder.pancakeOrderId });
      cancelledCount++;
    }

    res.json({
      success: true,
      message: `Đã hủy thành công ${cancelledCount} đơn hàng.${skippedCount > 0 ? ` (${skippedCount} đơn đã hủy trước đó, bỏ qua)` : ''}`
    });
  } catch (error: any) {
    logger.error('Bulk cancel order error', { error: error.message });
    res.status(500).json({ error: 'Lỗi hủy đơn hàng hàng loạt' });
  }
}

function isEcomOrderSource(orderSource?: string | null): boolean {
  if (!orderSource) return false;
  const s = orderSource.toLowerCase();
  return s.includes('shopee') || s.includes('tiktok') || s.includes('lazada') || s.includes('tiki');
}

function isMaskedValue(val?: string | null): boolean {
  if (!val) return false;
  return val.includes('*');
}

function isOrderCustomerMaskedOrOverridden(order: {
  billFullName?: string | null;
  billPhoneNumber?: string | null;
  shippingAddress?: any;
}): boolean {
  const sa = (order.shippingAddress || {}) as Record<string, any>;
  if (sa.manualCustomerOverride === true) return true;
  if (!order.billFullName || !order.billPhoneNumber) return true;
  if (isMaskedValue(order.billFullName) || isMaskedValue(order.billPhoneNumber)) return true;
  if (
    isMaskedValue(sa.full_address) ||
    isMaskedValue(sa.address) ||
    isMaskedValue(sa.marketplace_address) ||
    isMaskedValue(sa.full_name) ||
    isMaskedValue(sa.phone_number)
  ) {
    return true;
  }
  return false;
}

/**
 * PATCH /api/orders/:id/customer-override
 * Ghi đè thông tin khách hàng thật cho đơn eCom bị sàn TMĐT che mất dữ liệu.
 * - Từ màn hình Quản lý dịch vụ (context = 'order_list'): chỉ áp dụng cho đơn eCom đã hoàn thành.
 * - Từ màn hình Tra cứu lịch sử khách hàng (context = 'customer_history'): áp dụng cho đơn eCom bị che dữ liệu.
 * - Tự động liên kết Customer thật (không ghi đè bản ghi Customer bị che cũ), cập nhật Serial bị che nếu có,
 *   gắn cờ manualCustomerOverride để Pancake sync không ghi đè lại dấu '*', và ghi AuditLog đầy đủ.
 */
export async function overrideMaskedCustomer(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string;
    const {
      customerName,
      customerPhone,
      address,
      province,
      reason,
      context
    } = req.body || {};

    const oldOrder = await prisma.order.findUnique({
      where: { id },
      include: {
        customer: true,
        serials: true,
      }
    });

    if (!oldOrder) {
      res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
      return;
    }

    if (oldOrder.pancakeOrderId < 0 || !isEcomOrderSource(oldOrder.orderSource)) {
      res.status(400).json({ error: 'Chức năng này chỉ áp dụng cho đơn hàng từ sàn TMĐT (Shopee, TikTok, Lazada, Tiki)' });
      return;
    }

    if (!isOrderCustomerMaskedOrOverridden(oldOrder)) {
      res.status(400).json({ error: 'Đơn hàng này không bị che thông tin khách hàng' });
      return;
    }

    if (context === 'order_list' && oldOrder.adminStatus !== 'hoàn thành') {
      res.status(400).json({ error: 'Tại Quản lý dịch vụ, chỉ hỗ trợ ghi đè dữ liệu khách hàng cho đơn eCom đã hoàn thành' });
      return;
    }

    const cleanName = typeof customerName === 'string' ? customerName.trim() : '';
    const rawPhone = typeof customerPhone === 'string' ? customerPhone.replace(/[\s.\-()]/g, '').trim() : '';
    const cleanPhone = rawPhone.startsWith('+84')
      ? `0${rawPhone.slice(3)}`
      : rawPhone.startsWith('84') && rawPhone.length === 11
        ? `0${rawPhone.slice(2)}`
        : rawPhone;
    const cleanAddress = typeof address === 'string' ? address.trim() : '';
    const normProvince = typeof province === 'string' && province.trim()
      ? (normalizeProvince(province.trim()) || province.trim())
      : '';
    const cleanReason = typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : 'Ghi đè thông tin khách hàng bị sàn TMĐT che';

    if (!cleanName || cleanName.length < 2) {
      res.status(400).json({ error: 'Vui lòng nhập họ tên khách hàng hợp lệ (tối thiểu 2 ký tự)' });
      return;
    }
    if (cleanName.includes('*')) {
      res.status(400).json({ error: 'Họ tên khách hàng ghi đè không được chứa ký tự che (*)' });
      return;
    }
    if (!cleanPhone || cleanPhone.includes('*') || !/^0\d{9,10}$/.test(cleanPhone)) {
      res.status(400).json({ error: 'Vui lòng nhập số điện thoại Việt Nam hợp lệ (10-11 số, bắt đầu bằng 0, không chứa ký tự *)' });
      return;
    }
    if (cleanAddress && cleanAddress.includes('*')) {
      res.status(400).json({ error: 'Địa chỉ ghi đè không được chứa ký tự che (*)' });
      return;
    }

    const oldAddr = (oldOrder.shippingAddress || {}) as Record<string, any>;
    const finalProvince = normProvince || oldAddr.province_name || oldAddr.province || '';
    const finalAddress = cleanAddress || (!isMaskedValue(oldAddr.full_address) ? (oldAddr.full_address || '') : '');

    // 1. Tìm hoặc tạo Customer thật theo SĐT mới (TUYỆT ĐỐI không sửa đè SĐT của bản ghi Customer cũ bị che dấu '*')
    let resolvedCustomerId = oldOrder.customerId;
    const existingCustomer = await prisma.customer.findFirst({
      where: { phoneNumber: cleanPhone }
    });

    if (existingCustomer) {
      resolvedCustomerId = existingCustomer.id;
      const custPatch: any = {};
      if (!existingCustomer.fullName || existingCustomer.fullName === 'Không rõ' || isMaskedValue(existingCustomer.fullName)) {
        custPatch.fullName = cleanName;
      }
      if (finalAddress && (!existingCustomer.fullAddress || isMaskedValue(existingCustomer.fullAddress))) {
        custPatch.address = finalAddress;
        custPatch.fullAddress = finalAddress;
      }
      if (finalProvince && !existingCustomer.provinceName) {
        custPatch.provinceName = finalProvince;
      }
      if (Object.keys(custPatch).length > 0) {
        await prisma.customer.update({
          where: { id: existingCustomer.id },
          data: custPatch
        });
      }
    } else {
      const createdCustomer = await prisma.customer.create({
        data: {
          fullName: cleanName,
          phoneNumber: cleanPhone,
          address: finalAddress || null,
          fullAddress: finalAddress || null,
          provinceName: finalProvince || null,
          source: oldOrder.orderSource || 'eCom'
        }
      });
      resolvedCustomerId = createdCustomer.id;
    }

    // 2. Ghép shippingAddress giữ nguyên metadata hành chính cũ + gắn cờ bảo vệ manualCustomerOverride
    const newShippingAddress = {
      ...oldAddr,
      full_name: cleanName,
      phone_number: cleanPhone,
      address: finalAddress || oldAddr.address || '',
      full_address: finalAddress || oldAddr.full_address || '',
      province_name: finalProvince || oldAddr.province_name || '',
      province: finalProvince || oldAddr.province || '',
      manualCustomerOverride: true,
      overriddenAt: new Date().toISOString(),
      overriddenBy: req.user?.fullName || req.user?.username || 'Admin',
      overriddenReason: cleanReason,
    };

    const changes: any[] = [];
    if (cleanName !== oldOrder.billFullName) {
      changes.push({ field: 'billFullName', from: oldOrder.billFullName, to: cleanName });
    }
    if (cleanPhone !== oldOrder.billPhoneNumber) {
      changes.push({ field: 'billPhoneNumber', from: oldOrder.billPhoneNumber, to: cleanPhone });
    }
    if (resolvedCustomerId !== oldOrder.customerId) {
      changes.push({ field: 'customerId', from: oldOrder.customerId, to: resolvedCustomerId });
    }
    if (
      newShippingAddress.full_address !== (oldAddr.full_address || '') ||
      newShippingAddress.province_name !== (oldAddr.province_name || '')
    ) {
      changes.push({
        field: 'shippingAddress',
        from: oldAddr.full_address || '',
        to: newShippingAddress.full_address || ''
      });
    }

    const updatedOrder = await prisma.order.update({
      where: { id },
      data: {
        billFullName: cleanName,
        billPhoneNumber: cleanPhone,
        customerId: resolvedCustomerId,
        shippingAddress: newShippingAddress,
      },
      include: {
        customer: true,
        items: true,
        assignedKtv: {
          select: { id: true, fullName: true, username: true, phoneNumber: true }
        },
        salesKtv: {
          select: { id: true, fullName: true, username: true, phoneNumber: true }
        },
        mainStation: {
          select: { id: true, name: true }
        },
        techStation: {
          select: { id: true, name: true }
        },
        serials: {
          select: {
            id: true,
            serialNumber: true,
            model: true,
            productLine: true,
            status: true,
            activationDate: true,
            warrantyExpiryDate: true,
            customerConfirmationDate: true,
          }
        },
        serviceReports: {
          orderBy: { createdAt: 'desc' },
          take: 5
        }
      }
    });

    // 3. Đồng bộ lại tên/SĐT/địa chỉ thật cho các Serial gắn với đơn này nếu Serial đang bị che hoặc trống
    if (oldOrder.serials && oldOrder.serials.length > 0) {
      for (const s of oldOrder.serials) {
        const serialPatch: any = {};
        if (!s.customerName || isMaskedValue(s.customerName)) {
          serialPatch.customerName = cleanName;
        }
        if (!s.customerPhone || isMaskedValue(s.customerPhone)) {
          serialPatch.customerPhone = cleanPhone;
        }
        if (finalAddress && (!s.address || isMaskedValue(s.address))) {
          serialPatch.address = finalAddress;
        }
        if (finalProvince && !s.province) {
          serialPatch.province = finalProvince;
        }
        if (Object.keys(serialPatch).length > 0) {
          await prisma.serial.update({
            where: { id: s.id },
            data: serialPatch
          });
        }
      }
    }

    // 4. Ghi nhận AuditLog bắt buộc (Rule 7)
    await prisma.auditLog.create({
      data: {
        entityType: 'Order',
        entityId: id,
        action: 'customer_override',
        changes: [
          ...changes,
          { field: 'reason', from: null, to: cleanReason },
          { field: 'sourceScreen', from: null, to: context || 'unknown' },
        ],
        userId: req.user?.id || 'system',
        userName: req.user?.fullName || req.user?.username || 'Hệ thống'
      }
    });

    broadcastEvent('ORDER_UPDATED', { orderId: updatedOrder.id, pancakeOrderId: updatedOrder.pancakeOrderId });

    res.json({
      success: true,
      message: 'Đã ghi đè thông tin khách hàng thành công',
      order: updatedOrder,
    });
  } catch (error: any) {
    logger.error('Override masked customer error', { error: error.message });
    res.status(500).json({ error: 'Lỗi khi ghi đè thông tin khách hàng' });
  }
}

const IOT_CHECK_WINDOW_MS = 48 * 60 * 60 * 1000; // 48 giờ nghiệm thu sau khi đóng ca

function normalizePhoneDigits(phone?: string | null): string {
  if (!phone) return '';
  let digits = String(phone).replace(/[^0-9]/g, '');
  if (digits.startsWith('840') && digits.length === 12) digits = '0' + digits.substring(3);
  else if (digits.startsWith('84') && digits.length >= 11) digits = '0' + digits.substring(2);
  return digits;
}

/**
 * GET /api/orders/:id/iot-activation-status?serialNumber=...
 * Kiểm tra trạng thái kích hoạt chip IoT theo phạm vi tối thiểu (Least Privilege) cho KTV.
 * - KTV chỉ được kiểm tra đúng ca mình được phân công / đã báo cáo (và tối đa 48h sau khi hoàn thành/hủy).
 * - Chặn kiểm tra số serial thuộc khách hàng khác (không rò rỉ trạng thái nhà người khác).
 * - Không trả về IP, SSID, MAC hay dữ liệu cá nhân khách hàng.
 */
export async function getOrderIotActivationStatus(req: Request, res: Response): Promise<void> {
  try {
    const orderId = String(req.params.id || '').trim();
    const rawSerial = String(req.query.serialNumber || '').trim();
    const cleanSerial = rawSerial.replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase();

    if (!orderId) {
      res.status(400).json({ error: 'Thiếu mã đơn hàng' });
      return;
    }
    if (!cleanSerial || cleanSerial === 'XXXXX' || cleanSerial.length < 3) {
      res.json({
        success: true,
        state: 'not_applicable',
        isOnline: false,
        uartOk: null,
        hasTelemetry: false,
        rssiLevel: null,
        lastSeenAt: null,
        firmwareVersion: null,
      });
      return;
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        assignedKtvId: true,
        adminStatus: true,
        billPhoneNumber: true,
        updatedAt: true,
        createdAt: true,
        customer: { select: { phoneNumber: true } },
        serviceReports: {
          select: { id: true, ktvUserId: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
      },
    });

    if (!order) {
      res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
      return;
    }

    const role = req.user?.role;
    const userId = req.user?.id;
    if (role === 'KTV') {
      const isOwner =
        (Boolean(userId) && order.assignedKtvId === userId) ||
        order.serviceReports.some((r) => r.ktvUserId === userId);
      if (!isOwner) {
        res.status(403).json({ error: 'Bạn chỉ được kiểm tra trạng thái chip IoT của các ca được phân công cho mình.' });
        return;
      }

      const isClosed = order.adminStatus === 'hoàn thành' || order.adminStatus === 'hủy đơn';
      if (isClosed) {
        const refDate = order.serviceReports[0]?.createdAt || order.updatedAt || order.createdAt;
        if (Date.now() - new Date(refDate).getTime() > IOT_CHECK_WINDOW_MS) {
          res.status(403).json({ error: 'Đã quá thời hạn 48 giờ kiểm tra trạng thái chip cho ca này.' });
          return;
        }
      }
    }

    // Chặn dò trạng thái chip thuộc về một khách hàng khác đã kích hoạt trước đó
    const serialRecord = await prisma.serial.findUnique({
      where: { serialNumber: cleanSerial },
      select: { orderId: true, customerPhone: true },
    });
    if (serialRecord) {
      const orderPhones = new Set(
        [normalizePhoneDigits(order.billPhoneNumber), normalizePhoneDigits(order.customer?.phoneNumber)].filter(Boolean)
      );
      const serialPhone = normalizePhoneDigits(serialRecord.customerPhone);
      const sameOrder = Boolean(serialRecord.orderId && serialRecord.orderId === order.id);
      const sameCustomer = Boolean(serialPhone && orderPhones.has(serialPhone));
      if (!sameOrder && serialPhone && orderPhones.size > 0 && !sameCustomer) {
        res.json({
          success: true,
          state: 'foreign_serial',
          isOnline: false,
          uartOk: null,
          hasTelemetry: false,
          rssiLevel: null,
          lastSeenAt: null,
          firmwareVersion: null,
        });
        return;
      }
    }

    const device = await prisma.iotDevice.findUnique({
      where: { serialNumber: cleanSerial },
      select: {
        isOnline: true,
        isArchived: true,
        firmwareVersion: true,
        lastSeenAt: true,
        latestPayload: true,
        latestPayloadAt: true,
        telemetryData: {
          orderBy: { recordedAt: 'desc' },
          take: 1,
          select: { tdsOut: true, rawPayload: true, recordedAt: true },
        },
      },
    });

    if (!device || device.isArchived) {
      res.json({
        success: true,
        state: 'not_connected',
        isOnline: false,
        uartOk: null,
        hasTelemetry: false,
        rssiLevel: null,
        lastSeenAt: null,
        firmwareVersion: null,
      });
      return;
    }

    const tel = device.telemetryData[0];
    const live = typeof device.latestPayload === 'object' && device.latestPayload !== null ? (device.latestPayload as any) : null;
    const stored = typeof tel?.rawPayload === 'object' && tel?.rawPayload !== null ? (tel.rawPayload as any) : null;
    const raw = live || stored || {};

    const hasTelemetry = Boolean(
      raw.tdsOut != null ||
      raw.tds_out != null ||
      raw.ppc != null ||
      raw.pcb != null ||
      raw.ro != null ||
      raw.cto != null ||
      tel?.tdsOut != null
    );
    const uartOk: boolean | null =
      raw.uart_ok === false ? false : raw.uart_ok === true ? true : hasTelemetry ? true : null;

    const rssiNum = raw.rssi != null && !isNaN(Number(raw.rssi)) ? Number(raw.rssi) : null;
    const rssiLevel =
      rssiNum == null ? null : rssiNum >= -60 ? 'Mạnh' : rssiNum >= -70 ? 'Khá' : rssiNum >= -80 ? 'Yếu' : 'Rất yếu';

    const isOnline = Boolean(device.isOnline);
    let state: 'active' | 'uart_error' | 'wifi_only' | 'offline' | 'not_connected' = 'not_connected';
    if (isOnline && uartOk === true && hasTelemetry) {
      state = 'active';
    } else if (isOnline && uartOk === false) {
      state = 'uart_error';
    } else if (isOnline) {
      state = 'wifi_only';
    } else if (hasTelemetry || device.lastSeenAt) {
      state = 'offline';
    }

    res.json({
      success: true,
      state,
      isOnline,
      uartOk,
      hasTelemetry,
      rssiLevel,
      lastSeenAt: device.latestPayloadAt || device.lastSeenAt || tel?.recordedAt || null,
      firmwareVersion: device.firmwareVersion || raw.fw || null,
    });
  } catch (error: any) {
    logger.error('Get order IoT activation status error', { error: error.message });
    res.status(500).json({ error: 'Lỗi khi kiểm tra trạng thái kích hoạt chip IoT' });
  }
}


