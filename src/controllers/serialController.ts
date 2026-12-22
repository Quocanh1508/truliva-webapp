import { Request, Response } from 'express';
import prisma from '../config/database';
import logger from '../utils/logger';
import ExcelJS from 'exceljs';
import { readFirstSheetRows } from '../utils/excelRows';
import axios from 'axios';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import {
  getPreviewDuration,
  checkSerialPublicInfo,
  getSerialsFiltered,
  cleanSerialNumber,
  parseExcelDate
} from '../services/serialService';
import { activateSerialWarranty } from '../services/warrantyService';
import { buildPhoneVariants } from '../services/shopPricing';
import { 
  getZaloConfig, 
  exchangeAuthorizationCode, 
  sendZnsWarrantyActivation,
  sendFnsServiceCompletion,
  sendZaloDirectZns,
  getValidAccessToken
} from '../services/zaloService';
import { sendPushNotification } from '../services/notificationService';
import { sendWebPushNotification } from '../services/webPushService';
import { PANCAKE_PROVINCES } from '../utils/provinces';
import { sendInstallWarrantyZns, ZNS_TEMPLATE_INSTALL_WATER, ZNS_TEMPLATE_INSTALL_OTHER } from '../services/installZnsService';
import { sendServiceCompletionZns, buildServiceTemplateData, getServiceZnsKind, ZNS_TEMPLATE_FILTER_SERVICE, ZNS_TEMPLATE_REPAIR_SERVICE, ServiceZnsKind } from '../services/serviceZnsService';

export async function uploadInvoiceResponse(req: Request, res: Response): Promise<void> {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Không tìm thấy file ảnh' });
      return;
    }
    res.json({
      url: req.file.path,
      publicId: req.file.filename,
    });
  } catch (error: any) {
    logger.error('Upload invoice error', { error: error.message });
    res.status(500).json({ error: 'Lỗi upload ảnh hóa đơn' });
  }
}

export async function previewDuration(req: Request, res: Response): Promise<void> {
  try {
    const model = (req.query.model as string || '').trim();
    const orderId = req.query.orderId as string | undefined;
    const result = await getPreviewDuration(model, orderId);
    res.json(result);
  } catch (error: any) {
    logger.error('Lỗi tính toán xem trước thời hạn bảo hành', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi tính thời gian bảo hành' });
  }
}

const ZALO_REVIEW_DEMO_SERIAL = 'TRULIVA-DEMO-ZALO';

function isZaloReviewDemoSerial(raw: string): boolean {
  const cleaned = cleanSerialNumber(raw);
  return cleaned === ZALO_REVIEW_DEMO_SERIAL || cleaned.replace(/[-_]/g, '') === 'TRULIVADEMOZALO';
}

export async function checkPublicSerial(req: Request, res: Response): Promise<void> {
  try {
    const serialNumber = req.params.serialNumber as string;
    if (!serialNumber) {
      res.status(400).json({ error: 'Thiếu số Serial' });
      return;
    }

    if (isZaloReviewDemoSerial(serialNumber)) {
      res.json({
        serialNumber: ZALO_REVIEW_DEMO_SERIAL,
        model: 'UR61096H',
        productLine: 'Máy Lọc Nước Nóng Âm Tủ Bếp Truliva UR61096H',
        status: 'Chưa kích hoạt',
        isActivated: false,
        standardMonths: 12,
        promoMonths: 0,
        totalMonths: 12,
        promoCode: null,
        activationDate: null,
        warrantyExpiryDate: null,
        isDemoReview: true
      });
      return;
    }

    const orderId = req.query.orderId as string | undefined;
    const serialInfo = await checkSerialPublicInfo(serialNumber, orderId);

    if (!serialInfo) {
      res.status(404).json({ error: 'Không tìm thấy số Serial trong hệ thống. Vui lòng kiểm tra lại.' });
      return;
    }

    res.json(serialInfo);
  } catch (error: any) {
    logger.error('Lỗi kiểm tra serial public', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi kiểm tra Serial' });
  }
}

const MAX_SELF_ACTIVATIONS_PER_PHONE_PER_DAY = 3;
const INVOICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Ảnh phải do /public/upload-invoice tải lên Cloudinary của Truliva trong 24h qua và có thật (URL tự gõ thì HEAD trả 404). */
async function isFreshOwnInvoice(url: string): Promise<boolean> {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  // public_id = `${Date.now()}-<random>` do invoiceStorage trong routes/serials.ts đặt
  const m = /^\/([^/]+)\/image\/upload\/v\d+\/truliva_invoices\/(\d{13})-\d+\.jpg$/.exec(u.pathname);
  if (!cloud || u.protocol !== 'https:' || u.hostname !== 'res.cloudinary.com' || u.search || !m || m[1] !== cloud) return false;
  const age = Date.now() - Number(m[2]);
  if (age < 0 || age > INVOICE_MAX_AGE_MS) return false;
  try {
    await axios.head(u.toString(), { timeout: 5000, maxRedirects: 0 });
    return true;
  } catch {
    return false;
  }
}

export async function activatePublicSerial(req: Request, res: Response): Promise<void> {
  try {
    const { serialNumber, customerName, customerPhone, address, province, invoiceImageUrl } = req.body;

    if (!serialNumber || !customerName || !customerPhone || !address || !province || !invoiceImageUrl) {
      res.status(400).json({ error: 'Vui lòng điền đầy đủ các thông tin bắt buộc và tải lên ảnh hóa đơn' });
      return;
    }

    const cleaned = cleanSerialNumber(serialNumber);

    if (isZaloReviewDemoSerial(cleaned)) {
      const phone = String(customerPhone).trim();
      if (!/^\d{10}$/.test(phone)) {
        res.status(400).json({ error: 'Số điện thoại không hợp lệ. Vui lòng nhập đúng 10 chữ số.' });
        return;
      }

      logger.info('Zalo review demo serial activation simulated', {
        serialNumber: ZALO_REVIEW_DEMO_SERIAL,
        ip: req.ip
      });

      const now = new Date();
      const expiry = new Date(now);
      expiry.setMonth(expiry.getMonth() + 12);

      res.json({
        success: true,
        message: 'Kích hoạt bảo hành thành công! Tin nhắn xác nhận đã được gửi đến số Zalo của Quý khách.',
        serial: {
          serialNumber: ZALO_REVIEW_DEMO_SERIAL,
          model: 'UR61096H',
          warrantyExpiryDate: expiry,
          activationDate: now
        },
        znsResult: null,
        isDemoReview: true
      });
      return;
    }

    const unhyphenated = cleaned.replace(/[-_]/g, '');
    const serial = await prisma.serial.findFirst({
      where: {
        OR: [
          { serialNumber: cleaned },
          { serialNumber: unhyphenated }
        ]
      }
    });

    if (!serial) {
      res.status(404).json({ error: 'Không tìm thấy số Serial trong hệ thống. Vui lòng kiểm tra lại.' });
      return;
    }

    if (serial.status === 'Đã kích hoạt' || serial.status === 'KH xác nhận') {
      res.status(400).json({ error: 'Số Serial này đã được kích hoạt bảo hành.' });
      return;
    }

    // Endpoint public: chặn chiếm serial và spam ZNS có phí tới SĐT bất kỳ (xem verify_public_activation.js)
    const phone = String(customerPhone).trim();
    if (!/^\d{10}$/.test(phone)) {
      res.status(400).json({ error: 'Số điện thoại không hợp lệ. Vui lòng nhập đúng 10 chữ số.' });
      return;
    }

    const invoiceUrl = String(invoiceImageUrl).trim();
    const invoiceReused = await prisma.serial.findFirst({ where: { invoiceImageUrl: invoiceUrl }, select: { id: true } });
    if (invoiceReused || !(await isFreshOwnInvoice(invoiceUrl))) {
      logger.warn('Public activation rejected: invalid invoice image', { serialNumber: cleaned, ip: req.ip, invoiceUrl, reused: !!invoiceReused });
      res.status(400).json({ error: 'Ảnh hóa đơn không hợp lệ hoặc đã hết hạn. Vui lòng tải lại ảnh hóa đơn rồi gửi lại.' });
      return;
    }

    const recentByPhone = await prisma.serial.count({
      where: {
        activatedBy: 'CUSTOMER',
        customerPhone: { in: buildPhoneVariants(phone) },
        activationDate: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
      }
    });
    if (recentByPhone >= MAX_SELF_ACTIVATIONS_PER_PHONE_PER_DAY) {
      logger.warn('Public activation rejected: too many activations for phone', { serialNumber: cleaned, ip: req.ip, phone, recentByPhone });
      res.status(429).json({ error: 'Số điện thoại này đã kích hoạt nhiều máy trong 24 giờ qua. Vui lòng liên hệ CSKH Truliva để được hỗ trợ.' });
      return;
    }

    const updated = await activateSerialWarranty(
      serial.serialNumber,
      null,
      {
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        address: address.trim(),
        province: province.trim(),
        invoiceImageUrl: invoiceImageUrl.trim()
      },
      'CUSTOMER',
      'Đã kích hoạt'
    );

    let znsResult = null;
    try {
      znsResult = await sendInstallWarrantyZns({
        phone: customerPhone.trim(),
        customerName: customerName.trim(),
        serialNumber: serial.serialNumber
      });
    } catch (znsError: any) {
      logger.error('Lỗi gửi tin nhắn ZNS khi khách hàng tự kích hoạt', { serialNumber: cleaned, phone: customerPhone, error: znsError.message });
    }

    // 2. Gửi thông báo trong App Truliva & Push Notification cho Quản trị viên / CSKH / Điều phối
    try {
      const staffUsers = await prisma.user.findMany({
        where: {
          role: { in: ['ADMIN', 'DEV', 'COORDINATOR', 'HOTLINE', 'SALE_SUPERVISOR', 'STAFF'] },
          isActive: true
        },
        select: { id: true, pushToken: true, webPushSubscription: true }
      });

      if (staffUsers.length > 0) {
        let expiryStr = 'Chưa xác định';
        if (updated.warrantyExpiryDate) {
          const d = new Date(updated.warrantyExpiryDate);
          const day = String(d.getDate()).padStart(2, '0');
          const month = String(d.getMonth() + 1).padStart(2, '0');
          const year = d.getFullYear();
          expiryStr = `${day}/${month}/${year}`;
        }

        const notifTitle = 'Khách hàng kích hoạt bảo hành';
        const notifContent = `Khách hàng **${customerName.trim()}** (${customerPhone.trim()}) vừa kích hoạt bảo hành thành công qua link.\n- **Serial:** ${cleaned}\n- **Model:** ${updated.model || serial.model}\n- **Địa chỉ:** ${address.trim()}, ${province.trim()}\n- **Hạn bảo hành:** ${expiryStr}`;

        await prisma.notification.createMany({
          data: staffUsers.map(u => ({
            userId: u.id,
            title: notifTitle,
            content: notifContent,
            rawData: {
              type: 'WARRANTY_ACTIVATION',
              serialNumber: cleaned,
              customerPhone: customerPhone.trim(),
              customerName: customerName.trim(),
              serialId: updated.id || serial.id
            } as any
          }))
        });

        // Gửi Push Notification (FCM / PWA Web Push)
        for (const u of staffUsers) {
          if (u.pushToken) {
            sendPushNotification(u.id, notifTitle, `Khách hàng ${customerName.trim()} vừa kích hoạt bảo hành máy ${cleaned}`, {
              type: 'WARRANTY_ACTIVATION',
              serialNumber: cleaned
            }).catch(err => logger.error('Staff push notification failed', { userId: u.id, error: err.message }));
          }
          if (u.webPushSubscription) {
            sendWebPushNotification(u.id, notifTitle, `Khách hàng ${customerName.trim()} vừa kích hoạt bảo hành máy ${cleaned}`, {
              type: 'WARRANTY_ACTIVATION',
              serialNumber: cleaned
            }).catch(err => logger.error('Staff web push notification failed', { userId: u.id, error: err.message }));
          }
        }
      }
    } catch (notifErr: any) {
      logger.error('Lỗi tạo thông báo app khi khách hàng kích hoạt bảo hành', { serialNumber: cleaned, error: notifErr.message });
    }

    res.json({
      success: true,
      message: znsResult
        ? 'Kích hoạt bảo hành thành công! Tin nhắn xác nhận đã được gửi đến số Zalo của Quý khách.'
        : 'Kích hoạt bảo hành thành công! Hiện chưa gửi được tin nhắn Zalo xác nhận, bộ phận CSKH Truliva sẽ liên hệ hỗ trợ Quý khách.',
      serial: {
        serialNumber: updated.serialNumber,
        model: updated.model,
        warrantyExpiryDate: updated.warrantyExpiryDate,
        activationDate: updated.activationDate
      },
      znsResult
    });
  } catch (error: any) {
    logger.error('Lỗi gửi yêu cầu kích hoạt bảo hành public', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi gửi yêu cầu kích hoạt bảo hành' });
  }
}

export async function zaloAuthorize(req: Request, res: Response): Promise<void> {
  try {
    const config = await getZaloConfig();
    if (!config.appId) {
      res.status(400).send('Cấu hình Zalo OA chưa được thiết lập App ID trong DB hoặc file .env');
      return;
    }

    const redirectUri = process.env.ZALO_REDIRECT_URI || `${req.protocol}://${req.get('host')}/api/serials/zalo/callback`;
    // state ký bằng JWT_SECRET, gắn với người bấm liên kết: callback chỉ nhận code do chính phiên này khởi tạo (chống login CSRF)
    const state = jwt.sign({ purpose: 'zalo_oa_oauth', uid: req.user!.id }, process.env.JWT_SECRET!, { expiresIn: '10m' });
    const authorizeUrl = `https://oauth.zalo.me/v4/oa/permission?app_id=${config.appId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;

    logger.info('Redirecting admin to Zalo OAuth page', { appId: config.appId, redirectUri });
    res.redirect(authorizeUrl);
  } catch (error: any) {
    res.status(500).send(`Lỗi hệ thống khi bắt đầu liên kết Zalo OA: ${error.message}`);
  }
}

export async function zaloCallback(req: Request, res: Response): Promise<void> {
  try {
    const code = req.query.code as string;
    if (!code) {
      res.status(400).send('Thiếu mã authorization code từ Zalo OA');
      return;
    }

    let stateOk = false;
    try {
      const decoded: any = jwt.verify(String(req.query.state || ''), process.env.JWT_SECRET!);
      stateOk = decoded.purpose === 'zalo_oa_oauth' && decoded.uid === req.user!.id;
    } catch { /* hết hạn hoặc giả */ }
    if (!stateOk) {
      logger.warn('Zalo OAuth callback rejected: invalid state', { userId: req.user!.id });
      res.status(400).send('Phiên liên kết Zalo OA không hợp lệ hoặc đã hết hạn (10 phút). Vui lòng bấm liên kết lại từ trang Quản lý Serial.');
      return;
    }

    await exchangeAuthorizationCode(code);

    res.send(`
      <html>
        <head>
          <title>Liên kết Zalo OA thành công</title>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; background-color: #f0fdf4; margin: 0; }
            .card { background: white; padding: 40px; border-radius: 16px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.05); text-align: center; max-width: 420px; border: 1px solid #bbf7d0; }
            h1 { color: #166534; font-size: 22px; margin-top: 16px; margin-bottom: 8px; }
            p { color: #374151; font-size: 14px; line-height: 1.6; margin-bottom: 24px; }
            .success-icon { width: 64px; height: 64px; background: #dcfce7; color: #16a34a; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto; font-size: 32px; }
            .btn { background: #16a34a; color: white; border: none; padding: 12px 24px; border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 14px; transition: background 0.2s; }
            .btn:hover { background: #15803d; }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="success-icon">✓</div>
            <h1>Liên kết Zalo OA thành công!</h1>
            <p>Hệ thống Truliva đã kết nối thành công với tài khoản Zalo OA của bạn. Access Token và Refresh Token đã được lưu an toàn.</p>
            <button onclick="window.close()" class="btn">Đóng cửa sổ này</button>
          </div>
        </body>
      </html>
    `);
  } catch (error: any) {
    logger.error('Zalo OAuth callback error', { error: error.message });
    res.status(500).send(`
      <html>
        <head>
          <title>Liên kết Zalo OA thất bại</title>
          <meta charset="utf-8">
          <style>
            body { font-family: sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; background-color: #fff5f5; margin: 0; }
            .card { background: white; padding: 40px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.05); text-align: center; max-width: 400px; border-top: 4px solid #e53e3e; }
            h1 { color: #c53030; margin-bottom: 16px; }
            p { color: #4a5568; margin-bottom: 24px; line-height: 1.5; }
            .btn { background: #e53e3e; color: white; padding: 10px 20px; text-decoration: none; border-radius: 4px; border: none; cursor: pointer; }
          </style>
        </head>
        <body>
          <div class="card">
            <h1>Liên kết thất bại</h1>
            <p>Có lỗi xảy ra trong quá trình thiết lập liên kết với Zalo OA: ${error.message}</p>
            <button onclick="window.close()" class="btn">Đóng cửa sổ</button>
          </div>
        </body>
      </html>
    `);
  }
}

export async function getSerials(req: Request, res: Response): Promise<void> {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const search = (req.query.search as string || '').trim();
    const status = req.query.status as string || '';
    const modelFilter = req.query.model as string || '';
    const batchFilter = req.query.batch as string || '';
    const sortBy = req.query.sortBy as string || 'updatedAt';
    const sortOrder = (req.query.sortOrder as string) === 'asc' ? 'asc' : 'desc';

    const result = await getSerialsFiltered({
      page,
      limit,
      search,
      status,
      modelFilter,
      batchFilter,
      sortBy,
      sortOrder,
    });

    res.json(result);
  } catch (error: any) {
    logger.error('Lỗi lấy danh sách serial', { error: error.message });
    res.status(500).json({ error: 'Lỗi lấy danh sách serial' });
  }
}

export async function getBatches(req: Request, res: Response): Promise<void> {
  try {
    const batches = await prisma.serial.groupBy({
      by: ['importBatchId'],
      where: {
        importBatchId: {
          not: null,
          startsWith: 'Lô '
        }
      },
      _count: {
        _all: true
      }
    });

    const formatted = batches.map(b => ({
      batchId: b.importBatchId,
      count: b._count._all
    })).sort((a, b) => String(b.batchId).localeCompare(String(a.batchId)));

    res.json({ success: true, batches: formatted });
  } catch (error: any) {
    logger.error('Lỗi lấy danh sách lô serial', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi lấy danh sách lô' });
  }
}

export async function rollbackBatch(req: Request, res: Response): Promise<void> {
  try {
    const { batchId } = req.body;
    if (!batchId) {
      res.status(400).json({ error: 'Vui lòng cung cấp mã Lô cần rollback' });
      return;
    }

    const auditLog = await prisma.auditLog.findFirst({
      where: {
        entityType: 'Serial',
        entityId: batchId,
        action: 'import_batch'
      }
    });

    if (!auditLog) {
      res.status(400).json({ error: 'Không tìm thấy lịch sử import của Lô này hoặc không thể rollback' });
      return;
    }

    const changes = auditLog.changes as any;
    if (!changes) {
      res.status(400).json({ error: 'Dữ liệu rollback không hợp lệ' });
      return;
    }

    let deletedCount = 0;
    let revertedCount = 0;

    if (changes.newSerialNumbers && changes.newSerialNumbers.length > 0) {
      const deleteResult = await prisma.serial.deleteMany({
        where: {
          serialNumber: { in: changes.newSerialNumbers }
        }
      });
      deletedCount = deleteResult.count;
    }

    if (changes.updatedSerials && changes.updatedSerials.length > 0) {
      for (const item of changes.updatedSerials) {
        await prisma.serial.update({
          where: { id: item.id },
          data: item.before
        });
        revertedCount++;
      }
    }

    await prisma.auditLog.delete({
      where: { id: auditLog.id }
    });

    logger.info(`Rollback batch success`, { batchId, deletedCount, revertedCount });

    res.json({
      success: true,
      message: `Rollback thành công Lô ${batchId}. Đã xóa ${deletedCount} serial mới tạo và khôi phục ${revertedCount} serial cập nhật.`,
      summary: {
        deletedCount,
        revertedCount
      }
    });
  } catch (error: any) {
    logger.error('Lỗi rollback lô serial', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi rollback lô serial' });
  }
}

export async function importSerials(req: Request, res: Response): Promise<void> {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Vui lòng chọn file Excel để import' });
      return;
    }

    let rawRows: any[][] | null;
    try {
      rawRows = await readFirstSheetRows(req.file.buffer);
    } catch (readErr: any) {
      res.status(400).json({ error: `Không thể đọc file Excel (chỉ hỗ trợ .xlsx): ${readErr.message}` });
      return;
    }

    if (!rawRows) {
      res.status(400).json({ error: 'File Excel không có sheet dữ liệu nào' });
      return;
    }

    if (rawRows.length <= 1) {
      res.status(400).json({ error: 'File Excel không có dữ liệu để import' });
      return;
    }

    let nextLotNum = 1;
    const lastSerialWithLot = await prisma.serial.findFirst({
      where: {
        importBatchId: {
          startsWith: 'Lô '
        }
      },
      orderBy: {
        createdAt: 'desc'
      },
      select: {
        importBatchId: true
      }
    });

    if (lastSerialWithLot && lastSerialWithLot.importBatchId) {
      const match = lastSerialWithLot.importBatchId.match(/\d+/);
      if (match) {
        nextLotNum = parseInt(match[0], 10) + 1;
      }
    }
    const batchId = `Lô ${String(nextLotNum).padStart(4, '0')}`;
    const userId = req.user!.id;

    let totalRowsProcessed = 0;
    let importedCount = 0;
    let skippedCount = 0;
    let errorCount = 0;
    const errors: Array<{ row: number; error: string }> = [];

    const headerRow = rawRows[0] || [];
    let productCodeColIdx = -1;
    let modelColIdx = -1;
    let productLineColIdx = -1;
    let deliveryDateColIdx = -1;
    let serialColIdx = -1;
    let customerNameColIdx = -1;
    let customerPhoneColIdx = -1;
    let addressColIdx = -1;
    let provinceColIdx = -1;
    let statusColIdx = -1;
    let activationDateColIdx = -1;
    let expiryDateColIdx = -1;
    let customerConfirmationDateColIdx = -1;

    headerRow.forEach((val: any, idx: number) => {
      const str = String(val || '').toLowerCase().trim();
      if (str.includes('product code') || str === 'mã sp' || str === 'mã sản phẩm' || str === 'productcode') {
        productCodeColIdx = idx;
      } else if (str.includes('serial') || str === 'số máy' || str === 'số serial') {
        serialColIdx = idx;
      } else if (str === 'model') {
        modelColIdx = idx;
      } else if (str === 'dòng máy' || str === 'dong may') {
        productLineColIdx = idx;
      } else if (str.includes('delivery date') || str === 'ngày giao' || str === 'ngày xuất' || str === 'deliverydate') {
        deliveryDateColIdx = idx;
      } else if (str === 'họ tên' || str === 'tên khách hàng' || str === 'khách hàng' || str === 'ho ten') {
        customerNameColIdx = idx;
      } else if (str === 'số điện thoại' || str === 'sđt' || str === 'điện thoại' || str === 'so dien thoai' || str.includes('sđt') || str.includes('sđt khách hàng')) {
        customerPhoneColIdx = idx;
      } else if (str === 'địa chỉ' || str === 'dia chi') {
        addressColIdx = idx;
      } else if (str === 'thành phố' || str === 'tỉnh' || str === 'tỉnh/thành phố' || str === 'thanh pho') {
        provinceColIdx = idx;
      } else if (str === 'trạng thái' || str === 'tình trạng' || str === 'trang thai') {
        statusColIdx = idx;
      } else if (str === 'ngày kích hoạt' || str === 'kích hoạt lúc' || str === 'ngay kich hoat') {
        activationDateColIdx = idx;
      } else if (str === 'ngày hết hạn bảo hành' || str === 'hạn bảo hành' || str === 'ngày hết hạn' || str === 'ngày hết hạn bh' || str === 'ngay het han bao hanh' || str === 'ngay het han bh') {
        expiryDateColIdx = idx;
      } else if (str === 'ngày kh xác nhận' || str === 'kh xác nhận lúc' || str === 'kh xác nhận' || str === 'ngay kh xac nhan') {
        customerConfirmationDateColIdx = idx;
      }
    });

    if (productCodeColIdx === -1 && modelColIdx === -1 && serialColIdx === -1 && headerRow.length === 4) {
      productCodeColIdx = 0;
      modelColIdx = 1;
      deliveryDateColIdx = 2;
      serialColIdx = 3;
    }

    if (serialColIdx === -1 && headerRow.length >= 10) {
      serialColIdx = 0;
      modelColIdx = 1;
      statusColIdx = 2;
      activationDateColIdx = 3;
      expiryDateColIdx = 4;
      customerNameColIdx = 6;
      customerPhoneColIdx = 7;
      addressColIdx = 8;
      provinceColIdx = 9;
    }

    const dbProducts = await prisma.product.findMany({ select: { sku: true, name: true } });
    const productMap = new Map<string, string>();
    for (const p of dbProducts) {
      if (p.sku) {
        productMap.set(p.sku.trim().toLowerCase(), p.name);
      }
    }

    const policies = await prisma.warrantyPolicy.findMany();

    const rawDataRows = rawRows.slice(1);
    const cleanedSerialsInBatch: string[] = [];
    const rowMappings: Array<{
      rowNumber: number;
      rawSerial: string;
      cleanedSerial: string;
      rawModel: string;
      rawProductLine: string | null;
      rawProductCode: string;
      rawDeliveryDateVal: any;
      customerName: string | null;
      customerPhone: string | null;
      address: string | null;
      province: string | null;
      statusVal: string;
      activationDate: Date | null;
      warrantyExpiryDate: Date | null;
      customerConfirmationDate: Date | null;
      rawData: Record<string, any>;
    }> = [];

    rawDataRows.forEach((row, idx) => {
      const rowNumber = idx + 2;
      if (row.length === 0 || row.every(cell => cell === '')) return;

      const rawSerial = serialColIdx !== -1 && row[serialColIdx] !== undefined ? String(row[serialColIdx]) : '';
      const rawModel = modelColIdx !== -1 && row[modelColIdx] !== undefined ? String(row[modelColIdx]) : '';
      const rawProductLine = productLineColIdx !== -1 && row[productLineColIdx] !== undefined ? String(row[productLineColIdx]).trim() : null;
      const rawProductCode = productCodeColIdx !== -1 && row[productCodeColIdx] !== undefined ? String(row[productCodeColIdx]) : '';
      const rawDeliveryDateVal = deliveryDateColIdx !== -1 && row[deliveryDateColIdx] !== undefined ? row[deliveryDateColIdx] : null;

      if (!rawSerial) {
        errorCount++;
        errors.push({ row: rowNumber, error: 'Thiếu số Serial' });
        return;
      }

      const cleanedSerial = cleanSerialNumber(rawSerial);
      if (!cleanedSerial) {
        errorCount++;
        errors.push({ row: rowNumber, error: `Số Serial không hợp lệ: "${rawSerial}"` });
        return;
      }

      const customerName = customerNameColIdx !== -1 && row[customerNameColIdx] !== undefined ? String(row[customerNameColIdx]).trim() : null;
      const customerPhone = customerPhoneColIdx !== -1 && row[customerPhoneColIdx] !== undefined ? String(row[customerPhoneColIdx]).trim() : null;
      const address = addressColIdx !== -1 && row[addressColIdx] !== undefined ? String(row[addressColIdx]).trim() : null;
      const province = provinceColIdx !== -1 && row[provinceColIdx] !== undefined ? String(row[provinceColIdx]).trim() : null;

      let statusVal = 'Chưa kích hoạt';
      if (statusColIdx !== -1 && row[statusColIdx] !== undefined) {
        statusVal = String(row[statusColIdx]).trim();
      }

      const rawActivationDateVal = activationDateColIdx !== -1 && row[activationDateColIdx] !== undefined ? row[activationDateColIdx] : null;
      const rawExpiryDateVal = expiryDateColIdx !== -1 && row[expiryDateColIdx] !== undefined ? row[expiryDateColIdx] : null;
      const rawCustomerConfirmationDateVal = customerConfirmationDateColIdx !== -1 && row[customerConfirmationDateColIdx] !== undefined ? row[customerConfirmationDateColIdx] : null;

      const activationDate = parseExcelDate(rawActivationDateVal);
      const warrantyExpiryDate = parseExcelDate(rawExpiryDateVal);
      const customerConfirmationDate = parseExcelDate(rawCustomerConfirmationDateVal);

      const rawData: Record<string, any> = {};
      row.forEach((cellVal, colIdx) => {
        rawData[`col_${colIdx + 1}`] = cellVal !== undefined && cellVal !== null ? String(cellVal) : '';
      });

      cleanedSerialsInBatch.push(cleanedSerial);
      rowMappings.push({
        rowNumber,
        rawSerial,
        cleanedSerial,
        rawModel,
        rawProductLine,
        rawProductCode,
        rawDeliveryDateVal,
        customerName,
        customerPhone,
        address,
        province,
        statusVal,
        activationDate,
        warrantyExpiryDate,
        customerConfirmationDate,
        rawData
      });
    });

    const dbReports = await prisma.serviceReport.findMany({
      where: {
        serialNumber: { in: cleanedSerialsInBatch }
      },
      include: {
        order: true
      },
      orderBy: { createdAt: 'asc' }
    });

    const reportMap = new Map<string, any>();
    for (const rep of dbReports) {
      if (rep.serialNumber) {
        const cleanSn = cleanSerialNumber(rep.serialNumber);
        if (!reportMap.has(cleanSn)) {
          reportMap.set(cleanSn, rep);
        }
      }
    }

    const dbSerials = await prisma.serial.findMany({
      where: {
        serialNumber: { in: cleanedSerialsInBatch }
      }
    });

    const existingSerialsMap = new Map<string, any>();
    for (const s of dbSerials) {
      existingSerialsMap.set(s.serialNumber, s);
    }

    const newSerialsToCreate: any[] = [];
    const newlyCreatedSerialNumbers: string[] = [];
    const updatedSerialsLog: Array<{
      id: string;
      serialNumber: string;
      before: Record<string, any>;
    }> = [];
    const processedSerialsInBatch = new Set<string>();

    for (const item of rowMappings) {
      totalRowsProcessed++;

      const cleanedSerial = item.cleanedSerial;

      if (processedSerialsInBatch.has(cleanedSerial)) {
        skippedCount++;
        continue;
      }
      processedSerialsInBatch.add(cleanedSerial);

      let modelName = '';
      if (item.rawProductCode) {
        const matchedProductName = productMap.get(item.rawProductCode.trim().toLowerCase());
        if (matchedProductName) {
          modelName = matchedProductName;
        }
      }
      if (!modelName) {
        modelName = item.rawModel.trim() || 'Không rõ dòng máy';
      }

      const modelLower = modelName.toLowerCase();
      if (modelLower.includes('lõi lọc') || modelLower.includes('loi loc') || modelLower.includes('lõi cto') || modelLower.includes('loi cto')) {
        const modelCodeMatch = modelName.match(/\b(UR\d{3,5}(?:\/UR\d{3,5})?|RO\d{3,5}|[A-Z]{2,}\d{3,})/i);
        if (modelCodeMatch) {
          const modelCode = modelCodeMatch[1].toUpperCase();
          let brand = 'Truliva';
          if (modelLower.includes('delica')) brand = 'Delica';
          else if (modelLower.includes('pureit')) brand = 'Truliva';
          modelName = `Máy lọc nước ${brand} ${modelCode}`;
        } else {
          modelName = 'Máy lọc nước Truliva';
        }
      }

      let statusVal = item.statusVal;
      let activationDate = item.activationDate;
      let warrantyExpiryDate = item.warrantyExpiryDate;
      let customerName = item.customerName;
      let customerPhone = item.customerPhone;
      let address = item.address;
      let province = item.province;
      let orderId: string | null = null;

      const matchedReport = reportMap.get(cleanedSerial);
      if (matchedReport) {
        statusVal = 'Đã kích hoạt';
        activationDate = matchedReport.createdAt;
        orderId = matchedReport.orderId;

        customerName = matchedReport.customerName || customerName;
        customerPhone = matchedReport.customerPhone || customerPhone;
        address = matchedReport.address || address;
        province = matchedReport.province || province;

        let warrantyMonths: number | null = null;
        const matchedPolicy = policies.find((p: any) =>
          modelName.toLowerCase().includes(p.modelKeyword.toLowerCase())
        );
        if (matchedPolicy) {
          warrantyMonths = matchedPolicy.warrantyMonths;
        } else {
          warrantyMonths = 12;
        }

        const expiry = new Date(activationDate!);
        expiry.setMonth(expiry.getMonth() + warrantyMonths!);
        warrantyExpiryDate = expiry;
      }

      const existingSerial = existingSerialsMap.get(cleanedSerial);
      if (existingSerial) {
        const updateData: any = {};
        const existingModelLower = (existingSerial.model || '').toLowerCase();
        const isExistingModelFilterCartridge = existingModelLower.includes('lõi lọc') || existingModelLower.includes('loi loc') || existingModelLower.includes('lõi cto') || existingModelLower.includes('loi cto');
        if (existingSerial.model === 'Không rõ dòng máy' || !existingSerial.model || isExistingModelFilterCartridge) {
          updateData.model = modelName;
        }
        if (!existingSerial.productLine && item.rawProductLine) {
          updateData.productLine = item.rawProductLine;
        }
        if (existingSerial.status === 'Chưa kích hoạt' && statusVal === 'Đã kích hoạt') {
          updateData.status = 'Đã kích hoạt';
        }
        if (!existingSerial.activationDate && activationDate) {
          updateData.activationDate = activationDate;
        }
        if (!existingSerial.warrantyExpiryDate && warrantyExpiryDate) {
          updateData.warrantyExpiryDate = warrantyExpiryDate;
        }
        if (!existingSerial.customerConfirmationDate && item.customerConfirmationDate) {
          updateData.customerConfirmationDate = item.customerConfirmationDate;
        }
        if (!existingSerial.customerName && customerName) {
          updateData.customerName = customerName;
        }
        if (!existingSerial.customerPhone && customerPhone) {
          updateData.customerPhone = customerPhone;
        }
        if (!existingSerial.address && address) {
          updateData.address = address;
        }
        if (!existingSerial.province && province) {
          updateData.province = province;
        }
        if (!existingSerial.orderId && orderId) {
          updateData.orderId = orderId;
        }

        if (Object.keys(updateData).length > 0) {
          updatedSerialsLog.push({
            id: existingSerial.id,
            serialNumber: existingSerial.serialNumber,
            before: {
              model: existingSerial.model,
              productLine: existingSerial.productLine,
              status: existingSerial.status,
              activationDate: existingSerial.activationDate,
              warrantyExpiryDate: existingSerial.warrantyExpiryDate,
              customerConfirmationDate: existingSerial.customerConfirmationDate,
              customerName: existingSerial.customerName,
              customerPhone: existingSerial.customerPhone,
              address: existingSerial.address,
              province: existingSerial.province,
              orderId: existingSerial.orderId
            }
          });

          await prisma.serial.update({
            where: { id: existingSerial.id },
            data: updateData
          });
          importedCount++;
        } else {
          skippedCount++;
        }
      } else {
        newSerialsToCreate.push({
          serialNumber: cleanedSerial,
          model: modelName,
          productLine: item.rawProductLine || null,
          status: statusVal,
          activationDate,
          warrantyExpiryDate,
          customerConfirmationDate: item.customerConfirmationDate || null,
          customerName,
          customerPhone,
          address,
          province,
          orderId,
          importBatchId: batchId,
          importedById: userId,
          rawData: item.rawData
        });
        newlyCreatedSerialNumbers.push(cleanedSerial);
      }
    }

    if (newSerialsToCreate.length > 0) {
      await prisma.serial.createMany({
        data: newSerialsToCreate,
        skipDuplicates: true
      });
      importedCount += newSerialsToCreate.length;
    }

    await prisma.auditLog.create({
      data: {
        entityType: 'Serial',
        entityId: batchId,
        action: 'import_batch',
        changes: {
          batchId,
          newSerialsCount: newlyCreatedSerialNumbers.length,
          updatedSerialsCount: updatedSerialsLog.length,
          newSerialNumbers: newlyCreatedSerialNumbers,
          updatedSerials: updatedSerialsLog
        },
        userId: req.user!.id,
        userName: req.user!.fullName
      }
    });

    res.json({
      success: true,
      summary: {
        totalRowsProcessed,
        importedCount,
        skippedCount,
        errorCount
      },
      errors: errors.slice(0, 50),
      batchId
    });
  } catch (error: any) {
    logger.error('Lỗi import serial', { error: error.message, stack: error.stack });
    res.status(500).json({ error: 'Lỗi hệ thống khi import serial' });
  }
}

/**
 * GET /api/serials/models
 * Lấy danh sách Model & Dòng máy thiết bị
 */
export async function getMachineModels(req: Request, res: Response): Promise<void> {
  try {
    const { activeOnly, search } = req.query;
    const where: any = {};

    if (activeOnly === 'true') {
      where.isActive = true;
    }

    if (search && typeof search === 'string' && search.trim()) {
      const term = search.trim();
      where.OR = [
        { model: { contains: term, mode: 'insensitive' } },
        { productLine: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } }
      ];
    }

    const models = await prisma.machineModel.findMany({
      where,
      orderBy: [
        { model: 'asc' }
      ]
    });

    res.json({
      success: true,
      models,
      total: models.length
    });
  } catch (error: any) {
    logger.error('Lỗi lấy danh sách MachineModel', { error: error.message });
    res.status(500).json({ error: 'Lỗi khi lấy danh sách model máy' });
  }
}

/**
 * POST /api/serials/models
 * Khai báo Model & Dòng máy mới
 */
export async function createMachineModel(req: Request, res: Response): Promise<void> {
  try {
    const { model, productLine, description, sortOrder } = req.body;

    if (!model || !String(model).trim()) {
      res.status(400).json({ error: 'Mã Model không được để trống' });
      return;
    }

    if (!productLine || !String(productLine).trim()) {
      res.status(400).json({ error: 'Tên Dòng máy không được để trống' });
      return;
    }

    const cleanedModel = String(model).trim();
    const cleanedProductLine = String(productLine).trim();

    // Kiểm tra xem model đã tồn tại chưa
    const existing = await prisma.machineModel.findUnique({
      where: { model: cleanedModel }
    });

    if (existing) {
      if (!existing.isActive) {
        // Tái kích hoạt lại model nếu trước đó đã bị ẩn
        const reactivated = await prisma.machineModel.update({
          where: { id: existing.id },
          data: {
            isActive: true,
            productLine: cleanedProductLine,
            description: description ? String(description).trim() : existing.description,
            sortOrder: sortOrder !== undefined ? Number(sortOrder) : existing.sortOrder
          }
        });

        if (req.user) {
          await prisma.auditLog.create({
            data: {
              entityType: 'MachineModel',
              entityId: reactivated.id,
              action: 'reactivated',
              changes: { model: cleanedModel, productLine: cleanedProductLine },
              userId: req.user.id,
              userName: req.user.fullName
            }
          });
        }

        res.json({
          success: true,
          message: `Model "${cleanedModel}" đã được kích hoạt lại thành công`,
          model: reactivated
        });
        return;
      }

      res.status(400).json({ error: `Model "${cleanedModel}" đã tồn tại trên hệ thống` });
      return;
    }

    const newModel = await prisma.machineModel.create({
      data: {
        model: cleanedModel,
        productLine: cleanedProductLine,
        description: description ? String(description).trim() : null,
        isActive: true,
        sortOrder: sortOrder !== undefined ? Number(sortOrder) : 0
      }
    });

    if (req.user) {
      await prisma.auditLog.create({
        data: {
          entityType: 'MachineModel',
          entityId: newModel.id,
          action: 'created',
          changes: { model: cleanedModel, productLine: cleanedProductLine },
          userId: req.user.id,
          userName: req.user.fullName
        }
      });
    }

    res.status(201).json({
      success: true,
      message: 'Khai báo model máy thành công',
      model: newModel
    });
  } catch (error: any) {
    logger.error('Lỗi tạo MachineModel', { error: error.message });
    res.status(500).json({ error: 'Lỗi khi khai báo model máy mới' });
  }
}

/**
 * PUT /api/serials/models/:id
 * Cập nhật Model & Dòng máy
 */
export async function updateMachineModel(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string;
    const { model, productLine, description, isActive, sortOrder } = req.body;

    const existing = await prisma.machineModel.findUnique({
      where: { id }
    });

    if (!existing) {
      res.status(404).json({ error: 'Không tìm thấy model máy cần sửa' });
      return;
    }

    const updateData: any = {};

    if (model && String(model).trim() !== existing.model) {
      const cleanedModel = String(model).trim();
      const duplicate = await prisma.machineModel.findUnique({
        where: { model: cleanedModel }
      });
      if (duplicate && duplicate.id !== id) {
        res.status(400).json({ error: `Mã Model "${cleanedModel}" đã được sử dụng bởi một mục khác` });
        return;
      }
      updateData.model = cleanedModel;
    }

    if (productLine !== undefined) {
      updateData.productLine = String(productLine).trim();
    }

    if (description !== undefined) {
      updateData.description = description ? String(description).trim() : null;
    }

    if (isActive !== undefined) {
      updateData.isActive = Boolean(isActive);
    }

    if (sortOrder !== undefined) {
      updateData.sortOrder = Number(sortOrder) || 0;
    }

    const updated = await prisma.machineModel.update({
      where: { id },
      data: updateData
    });

    if (req.user) {
      await prisma.auditLog.create({
        data: {
          entityType: 'MachineModel',
          entityId: id,
          action: 'updated',
          changes: { before: existing, after: updateData },
          userId: req.user.id,
          userName: req.user.fullName
        }
      });
    }

    res.json({
      success: true,
      message: 'Cập nhật model máy thành công',
      model: updated
    });
  } catch (error: any) {
    logger.error('Lỗi cập nhật MachineModel', { error: error.message });
    res.status(500).json({ error: 'Lỗi khi cập nhật model máy' });
  }
}

/**
 * DELETE /api/serials/models/:id
 * Ẩn Model máy (Soft delete tuân thủ Rule 7)
 */
export async function deleteMachineModel(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string;

    const existing = await prisma.machineModel.findUnique({
      where: { id }
    });

    if (!existing) {
      res.status(404).json({ error: 'Không tìm thấy model máy' });
      return;
    }

    // Soft delete: chuyển isActive = false
    const updated = await prisma.machineModel.update({
      where: { id },
      data: { isActive: false }
    });

    if (req.user) {
      await prisma.auditLog.create({
        data: {
          entityType: 'MachineModel',
          entityId: id,
          action: 'deactivated',
          changes: { reason: 'Soft delete machine model', model: existing.model },
          userId: req.user.id,
          userName: req.user.fullName
        }
      });
    }

    res.json({
      success: true,
      message: `Đã ẩn model "${existing.model}" thành công`,
      model: updated
    });
  } catch (error: any) {
    logger.error('Lỗi ẩn MachineModel', { error: error.message });
    res.status(500).json({ error: 'Lỗi khi ẩn model máy' });
  }
}

export async function getImportTemplate(req: Request, res: Response): Promise<void> {
  try {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Template Import');
    const lookupSheet = workbook.addWorksheet('LookupData');
    lookupSheet.state = 'hidden';

    // 1. Tự động lấy danh sách Model & Dòng máy từ CSDL
    const dbMachineModels = await prisma.machineModel.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { model: 'asc' }]
    });

    let models = dbMachineModels.map(m => m.model);
    let productLines = dbMachineModels.map(m => m.productLine);

    if (models.length === 0) {
      models = [
        'CR5240', 'UR3140', 'UR5440', 'UR5640', 'UR5840', 'UX5010', 'KJ260',
        'UR61096H', 'QY/F-I20', 'UR5676', 'P1011', 'W6412', 'UR3626', 'Không rõ dòng máy'
      ];
      productLines = [
        'Máy lọc nước Lavita CR5240',
        'Máy lọc nước Tanka UR3140',
        'Máy lọc nước Delica UR5440',
        'Máy lọc nước Delica UR5640',
        'Máy lọc nước Delica UR5840',
        'Lọc trong suốt âm tủ bếp-UX5010',
        'Máy lọc không khí Airplus KJ260',
        'Máy lọc nước Truliva UR5840',
        'Máy lọc nước Truliva UR61096H',
        'Máy rửa rau Truliva QY/F-I20',
        'Máy lọc nước Truliva UR5676',
        'Bộ lọc sơ cấp Truliva P1011',
        'Máy nóng lạnh treo tường Truliva W6412',
        'Máy lọc nước Truliva UR3626',
        'Không rõ dòng máy'
      ];
    }

    const statuses = ['Chưa kích hoạt', 'Đã kích hoạt', 'KH xác nhận', 'Hủy'];
    const provinces = PANCAKE_PROVINCES;

    models.forEach((m, idx) => { lookupSheet.getCell(`A${idx + 1}`).value = m; });
    productLines.forEach((p, idx) => { lookupSheet.getCell(`B${idx + 1}`).value = p; });
    statuses.forEach((s, idx) => { lookupSheet.getCell(`C${idx + 1}`).value = s; });
    provinces.forEach((pv, idx) => { lookupSheet.getCell(`D${idx + 1}`).value = pv; });

    worksheet.columns = [
      { header: 'Số Serial', key: 'serialNumber', width: 22 },
      { header: 'Model', key: 'model', width: 18 },
      { header: 'Dòng máy', key: 'productLine', width: 38 },
      { header: 'Trạng thái', key: 'status', width: 18 },
      { header: 'Ngày kích hoạt', key: 'activationDate', width: 22 },
      { header: 'Ngày hết hạn BH', key: 'warrantyExpiryDate', width: 22 },
      { header: 'Ngày KH xác nhận', key: 'customerConfirmationDate', width: 22 },
      { header: 'Tên khách hàng', key: 'customerName', width: 25 },
      { header: 'SĐT khách hàng', key: 'customerPhone', width: 18 },
      { header: 'Địa chỉ', key: 'address', width: 45 },
      { header: 'Tỉnh/Thành phố', key: 'province', width: 22 },
    ];

    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' },
    };

    worksheet.addRow({
      serialNumber: '892820072100002',
      model: models[0] || 'UR5840',
      productLine: productLines[0] || 'Máy lọc nước Delica UR5840',
      status: 'Đã kích hoạt',
      activationDate: '15/07/2024 15:30:01',
      warrantyExpiryDate: '15/07/2026 15:30:01',
      customerConfirmationDate: '',
      customerName: 'Anh Việt',
      customerPhone: '0876984987',
      address: '38 Bờ Bao Tân Thắng, Sơn Kỳ, Tân Phú',
      province: 'Hồ Chí Minh',
    });

    const modelFormula = `LookupData!$A$1:$A$${models.length}`;
    const productLineFormula = `LookupData!$B$1:$B$${productLines.length}`;
    const statusFormula = `LookupData!$C$1:$C$${statuses.length}`;
    const provinceFormula = `LookupData!$D$1:$D$${provinces.length}`;

    for (let i = 2; i <= 500; i++) {
      worksheet.getCell(`B${i}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [modelFormula],
        showErrorMessage: false, // Cho phép gõ model mới ngoài list mà không bị Excel chặn!
        showInputMessage: true,
        promptTitle: 'Model máy',
        prompt: 'Chọn model từ danh sách hoặc tự gõ model mới.'
      };
      worksheet.getCell(`C${i}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [productLineFormula],
        showErrorMessage: false,
        showInputMessage: true,
        promptTitle: 'Dòng máy',
        prompt: 'Chọn dòng máy hoặc tự gõ tên dòng máy tương ứng.'
      };
      worksheet.getCell(`D${i}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [statusFormula],
        showErrorMessage: true,
        errorTitle: 'Lỗi nhập liệu',
        error: 'Vui lòng chọn trạng thái từ danh sách có sẵn.'
      };
      worksheet.getCell(`K${i}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [provinceFormula],
        showErrorMessage: true,
        errorTitle: 'Lỗi nhập liệu',
        error: 'Vui lòng chọn tỉnh/thành phố từ danh sách.'
      };
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=template_import_serial.xlsx');

    await workbook.xlsx.write(res);
    res.end();
  } catch (error: any) {
    logger.error('Lỗi tải file import mẫu', { error: error.message });
    res.status(500).json({ error: 'Lỗi tải file Excel mẫu' });
  }
}

export async function exportSerials(req: Request, res: Response): Promise<void> {
  try {
    const serials = await prisma.serial.findMany({
      orderBy: { createdAt: 'desc' },
    });

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Danh sách Serial');

    worksheet.columns = [
      { header: 'Số Serial', key: 'serialNumber', width: 20 },
      { header: 'Model', key: 'model', width: 30 },
      { header: 'Dòng máy', key: 'productLine', width: 25 },
      { header: 'Trạng thái', key: 'status', width: 18 },
      { header: 'Ngày kích hoạt', key: 'activationDate', width: 22 },
      { header: 'Ngày hết hạn BH', key: 'warrantyExpiryDate', width: 22 },
      { header: 'Ngày KH xác nhận', key: 'customerConfirmationDate', width: 22 },
      { header: 'Tên khách hàng', key: 'customerName', width: 25 },
      { header: 'SĐT khách hàng', key: 'customerPhone', width: 18 },
      { header: 'Địa chỉ', key: 'address', width: 40 },
      { header: 'Tỉnh/Thành phố', key: 'province', width: 20 },
    ];

    const headerRow = worksheet.getRow(1);
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' },
    };
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };

    const now = new Date();
    for (const serial of serials) {
      const isExpired = serial.warrantyExpiryDate && new Date(serial.warrantyExpiryDate).getTime() < now.getTime();
      const displayStatus = isExpired ? 'Đã hết hạn' : serial.status;

      worksheet.addRow({
        serialNumber: serial.serialNumber,
        model: serial.model,
        productLine: serial.model,
        status: displayStatus,
        activationDate: serial.activationDate || '',
        warrantyExpiryDate: serial.warrantyExpiryDate || '',
        customerConfirmationDate: serial.customerConfirmationDate || '',
        customerName: serial.customerName || '',
        customerPhone: serial.customerPhone || '',
        address: serial.address || '',
        province: serial.province || '',
      });
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=serial_export_${new Date().toISOString().slice(0, 10)}.xlsx`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (error: any) {
    logger.error('Lỗi xuất Excel serial', { error: error.message });
    res.status(500).json({ error: 'Lỗi xuất file Excel' });
  }
}

export async function getWarrantyPolicies(req: Request, res: Response): Promise<void> {
  try {
    const policies = await prisma.warrantyPolicy.findMany();
    res.json(policies);
  } catch (error: any) {
    logger.error('Lỗi lấy chính sách bảo hành', { error: error.message });
    res.status(500).json({ error: 'Lỗi lấy chính sách bảo hành' });
  }
}

export async function getSerialDetail(req: Request, res: Response): Promise<void> {
  try {
    const serial = await prisma.serial.findUnique({
      where: { id: String(req.params.id || '') },
      include: {
        importedBy: {
          select: {
            fullName: true
          }
        }
      }
    });

    if (!serial) {
      res.status(404).json({ error: 'Không tìm thấy serial' });
      return;
    }

    const history = await prisma.serviceReport.findMany({
      where: {
        serialNumber: {
          mode: 'insensitive',
          equals: serial.serialNumber,
        },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        ktvUser: {
          select: { fullName: true, phoneNumber: true },
        },
      },
    });

    res.json({
      serial,
      history: history.map(report => ({
        id: report.id,
        workType: report.workType,
        serviceType: report.serviceType,
        customerName: report.customerName,
        customerPhone: report.customerPhone,
        province: report.province,
        address: report.address,
        products: report.products,
        spareParts: report.spareParts,
        serialNumber: report.serialNumber,
        notes: report.notes,
        issueType: report.issueType,
        handlingMethod: report.handlingMethod,
        approvalStatus: report.approvalStatus,
        createdAt: report.createdAt,
        ktvName: report.ktvUser?.fullName || 'N/A',
        ktvPhone: report.ktvUser?.phoneNumber || null,
        orderId: report.orderId,
      })),
    });
  } catch (error: any) {
    logger.error('Lỗi lấy chi tiết serial', { error: error.message });
    res.status(500).json({ error: 'Lỗi lấy chi tiết serial' });
  }
}

export async function activateSerialDirect(req: Request, res: Response): Promise<void> {
  try {
    const id = String(req.params.id || '');
    const { customerName, customerPhone, address, province, promoCode, manualStartDate } = req.body;

    if (!customerName || !customerPhone || !address || !province) {
      res.status(400).json({ error: 'Vui lòng điền đầy đủ các thông tin bắt buộc' });
      return;
    }

    const serial = await prisma.serial.findUnique({
      where: { id }
    });

    if (!serial) {
      res.status(404).json({ error: 'Không tìm thấy Serial' });
      return;
    }

    const startDate = manualStartDate ? new Date(manualStartDate) : new Date();

    const updated = await activateSerialWarranty(
      serial.serialNumber,
      null,
      {
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        address: address.trim(),
        province: province.trim()
      },
      'ADMIN',
      'Đã kích hoạt',
      startDate,
      promoCode || null
    );

    await prisma.auditLog.create({
      data: {
        entityType: 'Serial',
        entityId: serial.id,
        action: 'activated_manual',
        changes: {
          status: { from: serial.status, to: 'Đã kích hoạt' },
          customerName,
          customerPhone,
          promoCode
        },
        userId: req.user!.id,
        userName: req.user!.fullName
      }
    });

    // Tự động gửi tin nhắn ZNS thông báo kích hoạt bảo hành thành công cho khách hàng
    if (customerPhone && customerPhone.trim() !== '') {
      try {
        await sendInstallWarrantyZns({
          phone: customerPhone.trim(),
          customerName: customerName.trim(),
          serialNumber: serial.serialNumber,
          orderId: updated?.orderId || serial.orderId
        });
      } catch (znsErr: any) {
        logger.error('Lỗi gửi ZNS sau khi Admin kích hoạt trực tiếp', {
          serialNumber: serial.serialNumber,
          phone: customerPhone,
          error: znsErr.message
        });
      }
    }

    res.json({ success: true, serial: updated });
  } catch (error: any) {
    logger.error('Lỗi Admin kích hoạt bảo hành', { error: error.message });
    res.status(500).json({ error: error.message || 'Lỗi hệ thống khi kích hoạt bảo hành' });
  }
}

export async function approveWarranty(req: Request, res: Response): Promise<void> {
  try {
    const id = String(req.params.id || '');
    const { manualStartDate, promoCode } = req.body;

    const serial = await prisma.serial.findUnique({
      where: { id }
    });

    if (!serial) {
      res.status(404).json({ error: 'Không tìm thấy Serial' });
      return;
    }

    if (serial.status !== 'Chờ duyệt') {
      res.status(400).json({ error: 'Chỉ có thể phê duyệt các Serial có trạng thái "Chờ duyệt"' });
      return;
    }

    const startDate = manualStartDate ? new Date(manualStartDate) : new Date();

    const updated = await activateSerialWarranty(
      serial.serialNumber,
      serial.orderId,
      {
        customerName: serial.customerName,
        customerPhone: serial.customerPhone,
        address: serial.address,
        province: serial.province,
        invoiceImageUrl: serial.invoiceImageUrl
      },
      'ADMIN',
      'Đã kích hoạt',
      startDate,
      promoCode || null
    );

    await prisma.auditLog.create({
      data: {
        entityType: 'Serial',
        entityId: serial.id,
        action: 'approved_warranty',
        changes: {
          status: { from: serial.status, to: 'Đã kích hoạt' },
          startDate,
          promoCode
        },
        userId: req.user!.id,
        userName: req.user!.fullName
      }
    });

    // Tự động gửi tin nhắn ZNS thông báo kích hoạt bảo hành thành công cho khách hàng
    if (serial.customerPhone) {
      try {
        await sendInstallWarrantyZns({
          phone: serial.customerPhone,
          customerName: serial.customerName,
          serialNumber: serial.serialNumber,
          orderId: serial.orderId
        });
      } catch (znsErr: any) {
        logger.error('Lỗi gửi ZNS sau khi Admin phê duyệt bảo hành', { serialNumber: serial.serialNumber, phone: serial.customerPhone, error: znsErr.message });
      }
    }

    res.json({ success: true, serial: updated });
  } catch (error: any) {
    logger.error('Lỗi phê duyệt bảo hành', { error: error.message });
    res.status(500).json({ error: error.message || 'Lỗi hệ thống khi phê duyệt bảo hành' });
  }
}

/** Hạn BH = ngày kích hoạt + tháng theo chính sách model (mặc định 12) + tháng của mã khuyến mãi. */
async function computeWarrantyExpiry(model: string, promoCode: string | null | undefined, activationDate: Date): Promise<Date> {
  let standardMonths = 12;
  const policies = await prisma.warrantyPolicy.findMany();
  const matchedPolicy = policies.find((p: any) =>
    model.toLowerCase().includes(p.modelKeyword.toLowerCase())
  );
  if (matchedPolicy) {
    standardMonths = matchedPolicy.warrantyMonths;
  }

  let promoMonths = 0;
  if (promoCode) {
    const promo = await prisma.warrantyPromo.findUnique({
      where: { code: promoCode.trim().toUpperCase() }
    });
    if (promo) {
      promoMonths = promo.promoMonths;
    }
  }

  const expiry = new Date(activationDate.getTime());
  expiry.setMonth(expiry.getMonth() + standardMonths + promoMonths);
  return expiry;
}

const SERIAL_STATUSES = ['Chưa kích hoạt', 'Chờ duyệt', 'Đã kích hoạt', 'KH xác nhận'];
const MANUAL_BATCH_ID = 'Nhập tay';

/**
 * POST /api/serials
 * Thêm 1 serial nhập tay (ca lẻ, không cần import Excel). Không gửi ZNS, giống import.
 */
export async function createSerial(req: Request, res: Response): Promise<void> {
  try {
    const {
      serialNumber,
      model,
      productLine,
      status,
      customerName,
      customerPhone,
      address,
      province,
      activationDate,
      warrantyExpiryDate,
      customerConfirmationDate,
      activatedBy,
      promoCode
    } = req.body;

    const cleanSerial = cleanSerialNumber(String(serialNumber || ''));
    if (!cleanSerial) {
      res.status(400).json({ error: 'Vui lòng nhập Số Serial hợp lệ' });
      return;
    }
    const modelName = String(model || '').trim();
    if (!modelName) {
      res.status(400).json({ error: 'Vui lòng nhập Model' });
      return;
    }
    const finalStatus = status || 'Chưa kích hoạt';
    if (!SERIAL_STATUSES.includes(finalStatus)) {
      res.status(400).json({ error: 'Trạng thái không hợp lệ' });
      return;
    }
    const phone = String(customerPhone || '').trim();
    if (phone && !/^\d{10}$/.test(phone)) {
      res.status(400).json({ error: 'Số điện thoại phải chứa đúng 10 ký tự số tự nhiên (ví dụ: 0912345678).' });
      return;
    }

    const toDate = (v: any): Date | null | 'invalid' => {
      if (!v) return null;
      const d = new Date(v);
      return isNaN(d.getTime()) ? 'invalid' : d;
    };
    const actDateIn = toDate(activationDate);
    const expDateIn = toDate(warrantyExpiryDate);
    const confirmDate = toDate(customerConfirmationDate);
    if (actDateIn === 'invalid' || expDateIn === 'invalid' || confirmDate === 'invalid') {
      res.status(400).json({ error: 'Ngày không hợp lệ' });
      return;
    }

    const existing = await prisma.serial.findUnique({ where: { serialNumber: cleanSerial } });
    if (existing) {
      res.status(409).json({ error: `Serial ${cleanSerial} đã có trong hệ thống. Hãy tìm serial đó và sửa trực tiếp.` });
      return;
    }

    const isActive = finalStatus === 'Đã kích hoạt' || finalStatus === 'KH xác nhận';
    const actDate = actDateIn || (isActive ? new Date() : null);
    const expDate = expDateIn || (isActive && actDate ? await computeWarrantyExpiry(modelName, promoCode, actDate) : null);
    const trimOrNull = (v: any) => (v && String(v).trim()) || null;

    const created = await prisma.serial.create({
      data: {
        serialNumber: cleanSerial,
        model: modelName,
        productLine: trimOrNull(productLine),
        status: finalStatus,
        activationDate: actDate,
        warrantyExpiryDate: expDate,
        customerConfirmationDate: confirmDate,
        customerName: trimOrNull(customerName),
        customerPhone: phone || null,
        address: trimOrNull(address),
        province: trimOrNull(province),
        activatedBy: trimOrNull(activatedBy) || (isActive ? 'ADMIN' : null),
        promoCode: trimOrNull(promoCode),
        importBatchId: MANUAL_BATCH_ID,
        importedById: req.user!.id
      }
    });

    await prisma.auditLog.create({
      data: {
        entityType: 'Serial',
        entityId: created.id,
        action: 'created_manual',
        changes: { to: created },
        userId: req.user!.id,
        userName: req.user!.fullName
      }
    });

    res.json({ success: true, serial: created });
  } catch (error: any) {
    if (error.code === 'P2002') {
      res.status(409).json({ error: 'Số Serial này đã tồn tại trong hệ thống' });
      return;
    }
    logger.error('Lỗi thêm serial nhập tay', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi thêm Serial' });
  }
}

export async function updateSerial(req: Request, res: Response): Promise<void> {
  try {
    const id = String(req.params.id || '');
    const { 
      serialNumber, 
      model, 
      productLine,
      status,
      customerName, 
      customerPhone, 
      address, 
      province, 
      activationDate, 
      warrantyExpiryDate, 
      customerConfirmationDate,
      activatedBy,
      promoCode, 
      importBatchId 
    } = req.body;

    if (customerPhone !== undefined && customerPhone !== null && customerPhone.trim() !== '') {
      if (!/^\d{10}$/.test(customerPhone.trim())) {
        res.status(400).json({ error: 'Số điện thoại phải chứa đúng 10 ký tự số tự nhiên (ví dụ: 0912345678).' });
        return;
      }
    }

    const serial = await prisma.serial.findUnique({
      where: { id }
    });

    if (!serial) {
      res.status(404).json({ error: 'Không tìm thấy Serial' });
      return;
    }

    if (serialNumber && serialNumber !== serial.serialNumber) {
      const existing = await prisma.serial.findUnique({
        where: { serialNumber }
      });
      if (existing) {
        res.status(400).json({ error: 'Số Serial này đã tồn tại trong hệ thống' });
        return;
      }
    }

    const updateData: any = {};
    if (serialNumber !== undefined) updateData.serialNumber = serialNumber;
    if (model !== undefined) updateData.model = model;
    if (productLine !== undefined) updateData.productLine = productLine;
    if (status !== undefined) updateData.status = status;
    if (customerName !== undefined) updateData.customerName = customerName;
    if (customerPhone !== undefined) updateData.customerPhone = customerPhone;
    if (address !== undefined) updateData.address = address;
    if (province !== undefined) updateData.province = province;
    if (activatedBy !== undefined) updateData.activatedBy = activatedBy;
    if (promoCode !== undefined) updateData.promoCode = promoCode;
    if (importBatchId !== undefined) updateData.importBatchId = importBatchId;

    if (activationDate !== undefined) {
      updateData.activationDate = activationDate ? new Date(activationDate) : null;
    }
    if (warrantyExpiryDate !== undefined) {
      updateData.warrantyExpiryDate = warrantyExpiryDate ? new Date(warrantyExpiryDate) : null;
    }
    if (customerConfirmationDate !== undefined) {
      updateData.customerConfirmationDate = customerConfirmationDate ? new Date(customerConfirmationDate) : null;
    }

    const newStatus = status !== undefined ? status : serial.status;
    const isNewActive = newStatus === 'Đã kích hoạt' || newStatus === 'KH xác nhận';
    const isOldActive = serial.status === 'Đã kích hoạt' || serial.status === 'KH xác nhận';

    if (isNewActive && !isOldActive) {
      const finalActivationDate = updateData.activationDate !== undefined ? updateData.activationDate : (serial.activationDate || new Date());
      updateData.activationDate = finalActivationDate;

      if (updateData.warrantyExpiryDate === undefined || !updateData.warrantyExpiryDate) {
        updateData.warrantyExpiryDate = await computeWarrantyExpiry(
          model !== undefined ? model : serial.model,
          promoCode !== undefined ? promoCode : serial.promoCode,
          finalActivationDate
        );
      }

      if (updateData.activatedBy === undefined && !serial.activatedBy) {
        updateData.activatedBy = 'ADMIN';
      }
    }

    const updated = await prisma.serial.update({
      where: { id },
      data: updateData,
      include: {
        importedBy: {
          select: {
            fullName: true
          }
        }
      }
    });

    await prisma.auditLog.create({
      data: {
        entityType: 'Serial',
        entityId: serial.id,
        action: 'updated',
        changes: {
          from: serial,
          to: updated
        },
        userId: req.user!.id,
        userName: req.user!.fullName
      }
    });

    // Tự động gửi tin nhắn ZNS kích hoạt bảo hành nếu:
    // 1. Chuyển trạng thái sang 'Đã kích hoạt' hoặc 'KH xác nhận' (isNewActive && !isOldActive)
    // 2. HOẶC Đang ở trạng thái kích hoạt VÀ số điện thoại được cập nhật/thay đổi mới (isNewActive && phoneChanged)
    const targetPhone = (updated.customerPhone || '').trim();
    const oldPhone = (serial.customerPhone || '').trim();
    const phoneChanged = targetPhone !== '' && targetPhone !== oldPhone;

    if (isNewActive && (phoneChanged || !isOldActive) && targetPhone.length >= 10) {
      try {
        await sendInstallWarrantyZns({
          phone: targetPhone,
          customerName: updated.customerName,
          serialNumber: updated.serialNumber,
          orderId: updated.orderId
        });
        logger.info('ZNS warranty activation triggered from updateSerial', {
          serialNumber: updated.serialNumber,
          phone: targetPhone,
          status: updated.status,
          isNewActive,
          phoneChanged
        });
      } catch (znsErr: any) {
        logger.error('Lỗi gửi ZNS sau khi Admin cập nhật serial sang kích hoạt', {
          serialNumber: updated.serialNumber,
          phone: targetPhone,
          error: znsErr.message
        });
      }
    }

    res.json({ success: true, serial: updated });
  } catch (error: any) {
    logger.error('Lỗi Admin cập nhật serial', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi cập nhật Serial' });
  }
}

export async function restoreSerial(req: Request, res: Response): Promise<void> {
  try {
    const id = String(req.params.id || '');

    const serial = await prisma.serial.findUnique({
      where: { id }
    });

    if (!serial) {
      res.status(404).json({ error: 'Không tìm thấy Serial' });
      return;
    }

    const restored = await prisma.serial.update({
      where: { id },
      data: {
        status: 'Chưa kích hoạt',
        activationDate: null,
        warrantyExpiryDate: null,
        customerConfirmationDate: null,
        customerName: null,
        customerPhone: null,
        address: null,
        province: null,
        invoiceImageUrl: null,
        activatedBy: null,
        orderId: null,
        promoCode: null
      },
      include: {
        importedBy: {
          select: {
            fullName: true
          }
        }
      }
    });

    await prisma.auditLog.create({
      data: {
        entityType: 'Serial',
        entityId: serial.id,
        action: 'restored',
        changes: {
          status: { from: serial.status, to: 'Chưa kích hoạt' },
          restored: true
        },
        userId: req.user!.id,
        userName: req.user!.fullName
      }
    });

    res.json({ success: true, serial: restored });
  } catch (error: any) {
    logger.error('Lỗi Admin khôi phục serial', { error: error.message });
    res.status(500).json({ error: 'Lỗi hệ thống khi khôi phục Serial' });
  }
}

export async function getZaloStatus(req: Request, res: Response): Promise<void> {
  try {
    const config = await prisma.zaloConfig.findFirst();
    const templateId = process.env.FNS_TEMPLATE_ID_LAP_DAT || '10232';
    const appId = config?.appId || process.env.ZALO_APP_ID || '2124199062863091555';
    const oaId = config?.oaId || process.env.ZALO_OA_ID || '3870382725035413507';

    const hasTokens = !!config?.accessToken && !!config?.refreshToken;
    let isExpired = false;

    if (config?.tokenExpiredAt) {
      isExpired = new Date(config.tokenExpiredAt).getTime() < Date.now();
    }

    res.json({
      success: true,
      isConnected: hasTokens && !isExpired,
      isExpired,
      oaId,
      appId,
      tokenExpiredAt: config?.tokenExpiredAt || null,
      templateId,
      activeGateway: 'FPT FNS Gateway'
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Lỗi hệ thống khi kiểm tra trạng thái Zalo' });
  }
}

export async function activateZns(req: Request, res: Response): Promise<void> {
  try {
    const { 
      serialNumber, 
      recipientPhone, 
      productName, 
      warrantyMonths, 
      workType, 
      expiryDateStr, 
      customerName,
      orderId,
      serviceCode,
      totalCollected,
      allowRealSend
    } = req.body;

    if (!recipientPhone) {
      res.status(400).json({ error: 'Thiếu Số điện thoại nhận ZNS/FNS' });
      return;
    }

    const workTypeClean = (workType || '').trim().toLowerCase();
    const isServiceJob = ['thay lọc', 'bảo hành', 'sửa chữa'].includes(workTypeClean);

    // ─────────────────────────────────────────────────────────────
    // 1. NẾU LÀ CA DỊCH VỤ: THAY LỌC -> Zalo OA 643643; BẢO HÀNH, SỬA CHỮA -> Zalo OA 663746 (cùng dự phòng FNS 10233)
    // ─────────────────────────────────────────────────────────────
    if (isServiceJob) {
      let resolvedServiceCode = (serviceCode || '').trim();
      let resolvedTotalCollected = totalCollected;
      let finalCustomerName = customerName?.trim();
      let order: any = null;

      if (orderId) {
        order = await prisma.order.findUnique({
          where: { id: orderId },
          select: {
            id: true,
            pancakeOrderId: true,
            totalPrice: true,
            billFullName: true,
            billPhoneNumber: true,
            serviceReports: {
              select: { actualAmount: true },
              orderBy: { createdAt: 'desc' },
              take: 1
            }
          }
        });
      }

      if (!resolvedServiceCode && order) {
        if (order.pancakeOrderId !== null && order.pancakeOrderId !== undefined) {
          resolvedServiceCode = order.pancakeOrderId < 0 
            ? `M${Math.abs(order.pancakeOrderId)}` 
            : String(order.pancakeOrderId);
        } else {
          resolvedServiceCode = order.id.slice(-6).toUpperCase();
        }
      }

      if (!resolvedServiceCode) {
        resolvedServiceCode = serialNumber ? cleanSerialNumber(serialNumber) : 'SRV';
      }

      if (resolvedTotalCollected === undefined || resolvedTotalCollected === null || resolvedTotalCollected === '') {
        const lastReportAmount = order?.serviceReports?.[0]?.actualAmount;
        resolvedTotalCollected = lastReportAmount !== undefined && lastReportAmount !== null 
          ? lastReportAmount 
          : (order?.totalPrice || 0);
      }

      if (!finalCustomerName) {
        finalCustomerName = order?.billFullName || 'Quý Khách';
      }

      const serviceKind = getServiceZnsKind(workTypeClean);
      if (serviceKind) {
        const filterResult = await sendServiceCompletionZns({
          kind: serviceKind,
          workType,
          phone: recipientPhone.trim(),
          customerName: finalCustomerName,
          serviceCode: resolvedServiceCode,
          totalCollected: resolvedTotalCollected,
          serialNumber: serialNumber ? cleanSerialNumber(serialNumber) : null,
          orderId,
          expiryDate: expiryDateStr || null
        });
        res.json({
          success: true,
          message: `Đã phát tin hoàn thành ${serviceKind === 'FILTER' ? 'thay lọc' : 'dịch vụ'} (Mẫu ${filterResult.templateId}${filterResult.fallbackUsed ? ' - dự phòng FNS' : ''}) thành công!`,
          result: { ...filterResult, data: { message_id: filterResult.messageId } },
          templateId: filterResult.templateId,
          serviceCode: resolvedServiceCode,
          totalCollected: resolvedTotalCollected
        });
        return;
      }

      const fnsResult = await sendFnsServiceCompletion({
        recipientPhone: recipientPhone.trim(),
        customerName: finalCustomerName,
        serviceCode: resolvedServiceCode,
        totalCollected: resolvedTotalCollected,
        serialNumber: serialNumber ? cleanSerialNumber(serialNumber) : undefined,
        orderId,
        workType: workType || 'Dịch vụ',
        allowRealSend: Boolean(allowRealSend)
      });

      res.json({
        success: true,
        message: `Đã phát tin nhắn FNS (Mẫu 10233 - Dịch vụ ${workType || 'SC/BH/Thay lọc'}) thành công!`,
        result: fnsResult,
        templateId: 10233,
        serviceCode: resolvedServiceCode,
        totalCollected: resolvedTotalCollected
      });
      return;
    }

    // ─────────────────────────────────────────────────────────────
    // 2. NGƯỢC LẠI: CA LẮP ĐẶT THIẾT BỊ MÁY (FPT FNS TEMPLATE 10232)
    // ─────────────────────────────────────────────────────────────
    if (!serialNumber) {
      res.status(400).json({ error: 'Thiếu số Serial đối với ca Lắp đặt thiết bị máy' });
      return;
    }

    const cleanSerial = cleanSerialNumber(serialNumber);
    const existingSerial = await prisma.serial.findUnique({
      where: { serialNumber: cleanSerial }
    });

    const isUR5840 = (existingSerial?.model || '').toUpperCase().includes('UR5840') || 
                     (existingSerial?.productLine || '').toUpperCase().includes('UR5840');
    const defaultMonths = isUR5840 ? 24 : 12;
    const monthsToApply = Number(warrantyMonths) || defaultMonths;
    const finalCustomerName = customerName?.trim() || existingSerial?.customerName || 'Quý Khách';
    const finalProductName = productName?.trim() || existingSerial?.productLine || existingSerial?.model || 'Máy lọc nước Truliva';

    const startDate = new Date();

    if (existingSerial) {
      await activateSerialWarranty(
        cleanSerial,
        existingSerial?.orderId || null,
        {
          customerName: finalCustomerName,
          customerPhone: recipientPhone.trim(),
          address: existingSerial?.address,
          province: existingSerial?.province
        },
        'KTV',
        'Đã kích hoạt',
        startDate,
        null
      );
    }

    void monthsToApply; void finalProductName; void expiryDateStr; // Hạn & tên SP nay lấy từ DB / danh mục sản phẩm
    const znsResult = await sendInstallWarrantyZns({
      phone: recipientPhone.trim(),
      customerName: finalCustomerName,
      serialNumber: cleanSerial,
      orderId: orderId || existingSerial?.orderId || null
    });

    res.json({
      success: true,
      message: 'Kích hoạt bảo hành và gửi tin nhắn Zalo ZNS thành công!',
      znsResult
    });
  } catch (error: any) {
    logger.error('ZNS activation route error', { error: error.message });
    res.status(500).json({ error: error.message || 'Lỗi hệ thống khi kích hoạt ZNS' });
  }
}

export async function activateManual(req: Request, res: Response): Promise<void> {
  try {
    const { serialNumber, model, customerName, customerPhone, address, province } = req.body;
    if (!serialNumber) {
      res.status(400).json({ error: 'Thiếu số Serial' });
      return;
    }

    const cleanSerial = cleanSerialNumber(serialNumber);
    const existingSerial = await prisma.serial.findUnique({
      where: { serialNumber: cleanSerial }
    });

    const updated = await activateSerialWarranty(
      cleanSerial,
      existingSerial?.orderId || null,
      {
        customerName: customerName || existingSerial?.customerName,
        customerPhone: customerPhone || existingSerial?.customerPhone,
        address: address || existingSerial?.address,
        province: province || existingSerial?.province
      },
      'ADMIN',
      'Đã kích hoạt'
    );

    res.json({
      success: true,
      message: 'Kích hoạt bảo hành trực tiếp trên hệ thống thành công!',
      serial: updated
    });
  } catch (error: any) {
    logger.error('Manual activation route error', { error: error.message });
    res.status(500).json({ error: error.message || 'Lỗi hệ thống khi kích hoạt bảo hành thủ công' });
  }
}

export async function testZnsSend(req: Request, res: Response): Promise<void> {
  try {
    const { 
      phone, 
      serialNumber, 
      customerName, 
      productName, 
      expiryDate, 
      gatewayMode, 
      templateId, 
      serviceCode, 
      totalCollected, 
      workType, 
      allowRealSend 
    } = req.body;

    if (!phone) {
      res.status(400).json({ error: 'Thiếu số điện thoại thử nghiệm' });
      return;
    }

    // Nếu chỉ định Template 10233 hoặc loại công việc dịch vụ
    if (templateId === '10233' || templateId === 10233) {
      const result = await sendFnsServiceCompletion({
        recipientPhone: phone,
        customerName: customerName || 'Khách Hàng Test',
        serviceCode: serviceCode || '5343',
        totalCollected: totalCollected !== undefined ? totalCollected : 150000,
        serialNumber: serialNumber || 'TEST_SN',
        workType: workType || 'Thay lọc',
        allowRealSend: Boolean(allowRealSend)
      });
      res.json({
        success: true,
        templateId: 10233,
        ...result
      });
      return;
    }

    // Bắn thử trực tiếp mẫu Zalo OA 643643 (thay lọc) / 663746 (BH/SC) với đúng dữ liệu nhập tay, không dự phòng
    const testServiceKind: ServiceZnsKind | null =
      String(templateId) === ZNS_TEMPLATE_FILTER_SERVICE ? 'FILTER' : String(templateId) === ZNS_TEMPLATE_REPAIR_SERVICE ? 'REPAIR' : null;
    if (testServiceKind) {
      const code = String(serviceCode || serialNumber || '').trim();
      if (!code) {
        res.status(400).json({ error: 'Vui lòng nhập mã dịch vụ / mã đơn' });
        return;
      }
      const { templateData } = buildServiceTemplateData({
        kind: testServiceKind,
        customerName,
        serviceCode: code,
        totalCollected: totalCollected ?? 150000,
        expiryDate
      });
      const direct = await sendZaloDirectZns({
        phone,
        templateId: String(templateId),
        templateData,
        trackingId: `TEST-${Date.now()}`,
        log: {
          customerName: String(templateData._TEN_KHACH_HANG_),
          productName: `Dịch vụ ${testServiceKind === 'FILTER' ? 'Thay lọc' : 'Bảo hành / Sửa chữa'}: ${templateData._ID_DON_HANG_}`,
          orderNumber: String(templateData._ID_DON_HANG_)
        }
      });
      res.json({ success: true, templateId: String(templateId), gateway: direct.gateway, data: { message_id: direct.messageId }, template_data: templateData });
      return;
    }

    if (!serialNumber) {
      res.status(400).json({ error: 'Thiếu số Serial thử nghiệm cho mẫu kích hoạt bảo hành' });
      return;
    }

    // Bắn thử trực tiếp mẫu Zalo OA 666024 / 666039 với đúng dữ liệu nhập tay
    if ([ZNS_TEMPLATE_INSTALL_WATER, ZNS_TEMPLATE_INSTALL_OTHER].includes(String(templateId))) {
      const templateData = {
        _TEN_KHACH_HANG_: String(customerName || 'Quý Khách').substring(0, 30),
        _TEN_SAN_PHAM_: String(productName || 'Sản phẩm Truliva').substring(0, 200),
        _ID_BAO_HANH_: String(serialNumber).trim().substring(0, 30),
        _NGAY_BAO_HANH_: String(expiryDate || '').trim().substring(0, 30)
      };
      if (!templateData._NGAY_BAO_HANH_) {
        res.status(400).json({ error: 'Vui lòng nhập ngày hết hạn bảo hành (dd/mm/yyyy)' });
        return;
      }
      const direct = await sendZaloDirectZns({
        phone,
        templateId: String(templateId),
        templateData,
        trackingId: `TEST-${Date.now()}`,
        log: { serialNumber: templateData._ID_BAO_HANH_, customerName: templateData._TEN_KHACH_HANG_, productName: templateData._TEN_SAN_PHAM_ }
      });
      res.json({ success: true, templateId: String(templateId), gateway: direct.gateway, data: { message_id: direct.messageId }, template_data: templateData });
      return;
    }

    // Bắn lại "Tự động": chọn mẫu theo danh mục sản phẩm, hạn bảo hành theo DB, dự phòng FNS
    if (gatewayMode === 'AUTO') {
      const auto = await sendInstallWarrantyZns({ phone, customerName, serialNumber });
      res.json({ success: true, ...auto, data: { message_id: auto.messageId } });
      return;
    }

    const result = await sendZnsWarrantyActivation(
      serialNumber,
      phone,
      12,
      {
        customerName,
        productName,
        expiryDateStr: expiryDate,
        gatewayMode: 'FNS_GATEWAY'
      }
    );

    res.json({
      success: true,
      ...result
    });
  } catch (error: any) {
    logger.error('Dev ZNS Test Send error', { error: error.message });
    res.status(400).json({
      success: false,
      error: error.message,
      details: error.response?.data
    });
  }
}

export async function checkZnsStatus(req: Request, res: Response): Promise<void> {
  try {
    const { msg_id, phone, serialNumber } = req.body;
    if (!msg_id && !phone && !serialNumber) {
      res.status(400).json({ error: 'Vui lòng cung cấp mã msg_id, Số điện thoại hoặc Số Serial để tra cứu' });
      return;
    }

    let serialData: any = null;
    if (serialNumber) {
      const cleanSerial = cleanSerialNumber(serialNumber);
      serialData = await prisma.serial.findUnique({
        where: { serialNumber: cleanSerial },
        include: {
          order: {
            select: {
              id: true,
              pancakeOrderId: true,
              adminStatus: true,
              billFullName: true,
              billPhoneNumber: true,
              assignedKtv: {
                select: { id: true, fullName: true, phoneNumber: true }
              },
              serviceReports: {
                select: { id: true, customerName: true, customerPhone: true, createdAt: true },
                orderBy: { createdAt: 'desc' },
                take: 1
              }
            }
          }
        }
      });
    } else if (phone) {
      const cleanPhone = phone.trim();
      serialData = await prisma.serial.findFirst({
        where: {
          OR: [
            { customerPhone: { contains: cleanPhone } },
            { order: { billPhoneNumber: { contains: cleanPhone } } }
          ]
        },
        include: {
          order: {
            select: {
              id: true,
              pancakeOrderId: true,
              adminStatus: true,
              billFullName: true,
              billPhoneNumber: true,
              assignedKtv: {
                select: { id: true, fullName: true, phoneNumber: true }
              },
              serviceReports: {
                select: { id: true, customerName: true, customerPhone: true, createdAt: true },
                orderBy: { createdAt: 'desc' },
                take: 1
              }
            }
          }
        },
        orderBy: { activationDate: 'desc' }
      });
    }

    let fnsResult: any = null;

    // 1. Tra cứu qua FNS API nếu có msg_id
    if (msg_id) {
      const fnsAppId = process.env.FNS_APP_ID || '';
      const fnsSecretKey = process.env.FNS_SECRET_KEY || '';
      if (fnsAppId && fnsSecretKey) {
        try {
          const checkRes = await axios.post('https://api-fns.fpt.work/api/check-status', {
            msg_id: String(msg_id).trim()
          }, {
            headers: {
              'Content-Type': 'application/json',
              'app-id': fnsAppId,
              'secret-key': fnsSecretKey
            },
            timeout: 6000
          });
          fnsResult = checkRes.data?.data || checkRes.data;
        } catch (err: any) {
          fnsResult = { error: err.response?.data || err.message };
        }
      }
    }

    // 2. Tra cứu cấu hình Zalo OA
    let zaloOaStatus: any = null;
    try {
      const config = await prisma.zaloConfig.findFirst();
      if (config) {
        zaloOaStatus = {
          appId: config.appId,
          oaId: config.oaId,
          tokenExpiredAt: config.tokenExpiredAt,
          isTokenValid: config.tokenExpiredAt ? new Date(config.tokenExpiredAt) > new Date() : false,
          templateId: process.env.FNS_TEMPLATE_ID_LAP_DAT || '10232',
          activeGateway: 'FPT FNS Gateway'
        };
      }
    } catch (e) {}

    // 3. Bảng giải thích mã lỗi Zalo Platform
    const errorCodesGuide: Record<string, string> = {
      '0': 'Thành công - Tin nhắn ZNS đã được phát đến Zalo của khách hàng',
      '1': 'Thành công qua cổng FNS Gateway',
      '-137': 'Tài khoản Zalo ZBS hết số dư hoặc chưa nạp tiền',
      '-1124': 'Số điện thoại chưa kích hoạt Zalo hoặc khách từ chối nhận tin từ OA',
      '-6': 'Template không hợp lệ hoặc thiếu tham số bắt buộc theo mẫu đã duyệt',
      '-108': 'Access Token Zalo OA hết hạn (Hệ thống tự động refresh qua OAuth)',
      '-104': 'Gửi tin nhắn vượt quá tần suất cho phép (Rate limit chặn spam)',
      '-110': 'Số điện thoại không đúng định dạng chuẩn 84...',
      '-124': 'Ứng dụng Zalo chưa được cấp quyền gửi tin ZNS'
    };

    res.json({
      success: true,
      query: { msg_id, phone, serialNumber },
      serialData,
      fnsResult,
      zaloOaStatus,
      errorCodesGuide,
      checkedAt: new Date().toISOString()
    });
  } catch (error: any) {
    logger.error('ZNS Check Status error', { error: error.message });
    res.status(500).json({ error: error.response?.data || error.message });
  }
}

export async function getZnsLogs(req: Request, res: Response): Promise<void> {
  try {
    const search = (req.query.search as string || '').trim();
    const status = (req.query.status as string || 'ALL').trim();
    const model = (req.query.model as string || 'ALL').trim();
    const templateFilter = (req.query.templateId as string || 'ALL').trim();
    const startDate = (req.query.startDate as string || '').trim();
    const endDate = (req.query.endDate as string || '').trim();
    const page = Math.max(1, parseInt(req.query.page as string || '1', 10));
    const limit = Math.min(100, Math.max(5, parseInt(req.query.limit as string || '20', 10)));
    const skip = (page - 1) * limit;

    const where: any = {};

    if (status !== 'ALL') {
      where.status = status;
    }

    if (model !== 'ALL') {
      where.productName = { contains: model, mode: 'insensitive' };
    }

    if (templateFilter !== 'ALL') {
      where.templateId = templateFilter;
    }

    if (startDate || endDate) {
      where.sentAt = {};
      if (startDate) {
        where.sentAt.gte = new Date(startDate + 'T00:00:00.000Z');
      }
      if (endDate) {
        where.sentAt.lte = new Date(endDate + 'T23:59:59.999Z');
      }
    }

    if (search) {
      where.OR = [
        { phone: { contains: search, mode: 'insensitive' } },
        { serialNumber: { contains: search, mode: 'insensitive' } },
        { customerName: { contains: search, mode: 'insensitive' } },
        { productName: { contains: search, mode: 'insensitive' } },
        { messageId: { contains: search, mode: 'insensitive' } },
        { orderNumber: { contains: search, mode: 'insensitive' } }
      ];
    }

    // Truy vấn song song trực tiếp từ PostgreSQL Index - Phản hồi siêu tốc < 5ms!
    const [total, znsLogsList, totalDispatches, totalSuccess, totalFailed, distinctProducts] = await Promise.all([
      prisma.znsMessageLog.count({ where }),
      prisma.znsMessageLog.findMany({
        where,
        orderBy: { sentAt: 'desc' },
        skip,
        take: limit
      }),
      prisma.znsMessageLog.count(),
      prisma.znsMessageLog.count({ where: { status: 'SUCCESS' } }),
      prisma.znsMessageLog.count({ where: { status: 'FAILED' } }),
      prisma.znsMessageLog.findMany({
        select: { productName: true },
        distinct: ['productName'],
        where: { productName: { not: null } }
      })
    ]);

    const znsDispatches = znsLogsList.map(log => ({
      id: log.id,
      timestamp: log.sentAt.toISOString(),
      phone: log.phone,
      serialNumber: log.serialNumber || 'N/A',
      customerName: log.customerName || 'Khách Hàng',
      model: log.productName || 'Máy lọc nước Truliva',
      productName: log.productName,
      messageId: log.messageId,
      durationMs: log.durationMs || null,
      status: log.status,
      error: log.error,
      templateId: log.templateId || '10232',
      gateway: log.gateway || 'FPT FNS Gateway',
      orderNumber: log.orderNumber,
      reportId: log.reportId,
      // Dữ liệu đã điền vào mẫu (để bắn lại đúng nội dung)
      templateData: ((log.rawData as any)?.template_data ?? null) as Record<string, any> | null
    }));

    // Bộ lọc "Dòng máy": bỏ các bản ghi tin dịch vụ ("Dịch vụ Thay lọc: 12345"...) — mỗi mã đơn là 1 giá trị riêng
    const availableModels = distinctProducts
      .map(p => p.productName)
      .filter((n): n is string => !!n && !/^Dịch vụ /i.test(n));

    res.json({
      success: true,
      znsDispatches,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1
      },
      stats: {
        totalDispatches,
        totalSuccess,
        totalFailed,
        totalFound: total
      },
      availableModels,
      serverZnsLogs: znsDispatches.slice(0, 30)
    });
  } catch (error: any) {
    logger.error('Error getting ZNS logs', { error: error.message });
    res.status(500).json({ error: error.message });
  }
}

export async function updateZnsLog(req: Request, res: Response): Promise<void> {
  try {
    const id = req.params.id as string;
    const { 
      mode, // 'OVERWRITE' | 'DUPLICATE'
      phone, 
      serialNumber, 
      customerName, 
      productName, 
      orderNumber, 
      status, 
      error,
      durationMs 
    } = req.body;

    const existingLog = await prisma.znsMessageLog.findUnique({
      where: { id }
    });

    if (!existingLog) {
      res.status(404).json({ error: 'Không tìm thấy bản ghi ZNS cần chỉnh sửa' });
      return;
    }

    const cleanPhone = (phone || existingLog.phone || '').trim();
    const cleanSerial = serialNumber !== undefined ? (serialNumber ? serialNumber.trim() : null) : existingLog.serialNumber;
    const cleanCust = customerName !== undefined ? customerName.trim() : existingLog.customerName;
    const cleanProd = productName !== undefined ? productName.trim() : existingLog.productName;
    const cleanOrder = orderNumber !== undefined ? (orderNumber ? String(orderNumber).trim() : null) : existingLog.orderNumber;
    const cleanStatus = status || existingLog.status;

    if (mode === 'DUPLICATE') {
      // 1. Tạo bản ghi mới, giữ nguyên bản ghi cũ
      const newLog = await prisma.znsMessageLog.create({
        data: {
          messageId: existingLog.messageId ? `${existingLog.messageId}_copy` : null,
          phone: cleanPhone,
          serialNumber: cleanSerial,
          customerName: cleanCust,
          productName: cleanProd,
          templateId: existingLog.templateId || '10232',
          status: cleanStatus,
          error: error !== undefined ? error : existingLog.error,
          durationMs: durationMs || existingLog.durationMs || '~145ms',
          gateway: existingLog.gateway || 'FPT FNS Gateway',
          orderNumber: cleanOrder,
          sentAt: new Date(),
          rawData: {
            duplicatedFromId: existingLog.id,
            duplicatedAt: new Date().toISOString(),
            original: existingLog
          }
        }
      });

      logger.info('ZNS Log duplicated successfully', { originalId: id, newId: newLog.id });
      res.json({
        success: true,
        message: 'Đã tạo bản ghi mới thành công (vẫn giữ bản ghi cũ)',
        mode: 'DUPLICATE',
        data: newLog
      });
    } else {
      // 2. Ghi đè dữ liệu lên bản ghi hiện tại
      const updatedLog = await prisma.znsMessageLog.update({
        where: { id },
        data: {
          phone: cleanPhone,
          serialNumber: cleanSerial,
          customerName: cleanCust,
          productName: cleanProd,
          orderNumber: cleanOrder,
          status: cleanStatus,
          error: error !== undefined ? error : existingLog.error,
          durationMs: durationMs || existingLog.durationMs
        }
      });

      logger.info('ZNS Log updated (overwritten) successfully', { id });
      res.json({
        success: true,
        message: 'Đã ghi đè thông tin bản ghi ZNS thành công',
        mode: 'OVERWRITE',
        data: updatedLog
      });
    }
  } catch (error: any) {
    logger.error('Error updating ZNS log', { error: error.message });
    res.status(500).json({ error: error.message });
  }
}

/**
 * Danh sách mẫu ZNS của Zalo OA (chỉ đọc). ?id=<templateId> → chi tiết 1 mẫu (tham số, nút, link xem trước).
 */
export async function getZnsTemplates(req: Request, res: Response): Promise<void> {
  try {
    const accessToken = await getValidAccessToken();
    const headers = { access_token: accessToken };
    const id = String(req.query.id || '').trim();

    if (id) {
      const r = await axios.get('https://business.openapi.zalo.me/template/info/v2', { headers, params: { template_id: id }, timeout: 15000 });
      if (r.data?.error !== 0) {
        res.status(502).json({ error: `Zalo trả lỗi: ${r.data?.message} (Code: ${r.data?.error})` });
        return;
      }
      res.json({ success: true, template: r.data.data });
      return;
    }

    const templates: any[] = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      const r = await axios.get('https://business.openapi.zalo.me/template/all', { headers, params: { offset, limit: 100 }, timeout: 15000 });
      if (r.data?.error !== 0) {
        res.status(502).json({ error: `Zalo trả lỗi: ${r.data?.message} (Code: ${r.data?.error})` });
        return;
      }
      const items = r.data.data || [];
      templates.push(...items);
      if (items.length < 100) break;
    }

    res.json({
      success: true,
      templates,
      inUse: {
        [ZNS_TEMPLATE_INSTALL_WATER]: 'Lắp đặt – Máy lọc nước (Zalo OA)',
        [ZNS_TEMPLATE_INSTALL_OTHER]: 'Lắp đặt – Sản phẩm khác (Zalo OA)'
      }
    });
  } catch (error: any) {
    logger.error('Get ZNS templates error', { error: error.message });
    res.status(500).json({ error: error.message || 'Lỗi lấy danh sách mẫu ZNS' });
  }
}
