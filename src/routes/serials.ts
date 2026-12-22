import { Router } from 'express';
import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryStorage } from 'multer-storage-cloudinary';
import logger from '../utils/logger';
import { requireAuth, requireSerialAccess, requireDev, authorize, requirePermission } from '../middleware/authSession';
import {
  uploadInvoiceResponse,
  previewDuration,
  checkPublicSerial,
  activatePublicSerial,
  zaloAuthorize,
  zaloCallback,
  getSerials,
  getBatches,
  rollbackBatch,
  importSerials,
  getImportTemplate,
  exportSerials,
  getWarrantyPolicies,
  getSerialDetail,
  activateSerialDirect,
  approveWarranty,
  createSerial,
  updateSerial,
  restoreSerial,
  getZaloStatus,
  activateZns,
  activateManual,
  testZnsSend,
  checkZnsStatus,
  getZnsLogs,
  updateZnsLog,
  getZnsTemplates,
  getMachineModels,
  createMachineModel,
  updateMachineModel,
  deleteMachineModel
} from '../controllers/serialController';

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const invoiceStorage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: async (_req, file) => {
    return {
      folder: 'truliva_invoices',
      format: 'jpg',
      public_id: `${Date.now()}-${Math.round(Math.random() * 1e9)}`,
    };
  },
});

const invoiceUpload = multer({
  storage: invoiceStorage,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB
});

const excelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (_req, file, cb) => {
    // Chỉ .xlsx: ExcelJS không đọc được .xls (định dạng cũ), file .xls phải mở bằng Excel rồi lưu lại thành .xlsx
    if (file.originalname.toLowerCase().endsWith('.xlsx')) {
      cb(null, true);
    } else {
      cb(new Error('Chỉ chấp nhận file Excel .xlsx (file .xls hãy mở bằng Excel rồi lưu lại dạng .xlsx)'));
    }
  },
});

const router = Router();

// PUBLIC ROUTES
router.post('/public/upload-invoice', (req, res, next) => {
  invoiceUpload.single('image')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Ảnh quá lớn (tối đa 20MB)' });
      }
      return res.status(400).json({ error: `Lỗi tải ảnh: ${err.message}` });
    } else if (err) {
      logger.error('Multer upload invoice error', { error: err.message || err });
      return res.status(500).json({ error: 'Lỗi hệ thống khi tải ảnh' });
    }
    next();
  });
}, uploadInvoiceResponse);

router.get('/public/preview-duration', previewDuration);
router.get('/public/check/:serialNumber', checkPublicSerial);
router.post('/public/activate', activatePublicSerial);

// ZALO OA OAUTH ROUTES
// Liên kết OA quyết định ZNS gửi từ OA nào: chỉ ADMIN/DEV, mở popup từ webapp nên cookie session_token đi kèm
router.get('/zalo/authorize', requireAuth, authorize('ADMIN', 'DEV'), zaloAuthorize);
router.get('/zalo/callback', requireAuth, authorize('ADMIN', 'DEV'), zaloCallback);

// PROTECTED ROUTES
router.use(requireAuth);

router.get('/', requireSerialAccess, getSerials);
router.post('/', requirePermission('SERIAL_IMPORT_EXCEL'), createSerial);
router.get('/batches', requireSerialAccess, getBatches);
router.post('/rollback', requirePermission('SERIAL_IMPORT_EXCEL'), rollbackBatch);
router.post('/import', requirePermission('SERIAL_IMPORT_EXCEL'), (req, res, next) => {
  excelUpload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File quá lớn (tối đa 10MB)' });
      }
      return res.status(400).json({ error: `Lỗi upload: ${err.message}` });
    } else if (err) {
      return res.status(400).json({ error: err.message });
    }
    next();
  });
}, importSerials);
router.get('/import-template', requirePermission('SERIAL_IMPORT_EXCEL'), getImportTemplate);
router.get('/models', requireSerialAccess, getMachineModels);
router.post('/models', requirePermission('SERIAL_EDIT'), createMachineModel);
router.put('/models/:id', requirePermission('SERIAL_EDIT'), updateMachineModel);
router.delete('/models/:id', requirePermission('SERIAL_EDIT'), deleteMachineModel);
router.get('/export', requirePermission('SERIAL_EXPORT_EXCEL'), exportSerials);
router.get('/policies', requireSerialAccess, getWarrantyPolicies);
router.get('/:id', requireSerialAccess, getSerialDetail);
router.post('/:id/activate', requirePermission('SERIAL_EDIT'), activateSerialDirect);
router.post('/:id/approve-warranty', requirePermission('SERIAL_EDIT'), approveWarranty);
router.patch('/:id', requirePermission('SERIAL_EDIT'), updateSerial);
router.post('/:id/restore', requirePermission('SERIAL_EDIT'), restoreSerial);

router.get('/zalo/status', requireSerialAccess, getZaloStatus);
router.post('/zns-activate', requirePermission('SERIAL_EDIT'), activateZns);
router.post('/activate-manual', requirePermission('SERIAL_EDIT'), activateManual);

router.post('/zns/test-send', requireDev, testZnsSend);
router.post('/zns/check-status', requireDev, checkZnsStatus);
router.get('/zns/logs', requireDev, getZnsLogs);
router.put('/zns/logs/:id', requireDev, updateZnsLog);
router.get('/zns/templates', requireDev, getZnsTemplates);

export default router;
