import { Router } from 'express';
import { requireAuth, requirePermission } from '../middleware/authSession';
import {
  createReport,
  getReports,
  getMyStats,
  getFilterOptions,
  getReportStats,
  exportReports,
  checkReportSerial,
  getReportById,
  updateReport,
  deleteReport,
  approveReport,
  rejectReport,
  sendReportZnsManual
} from '../controllers/reportController';

const router = Router();

router.use(requireAuth);

// KTV nộp báo cáo (REPORT_CREATE) hoặc văn phòng báo hoàn thành ca qua cùng form (ORDER_COMPLETE_MANUAL)
router.post('/', requirePermission('REPORT_CREATE', 'ORDER_COMPLETE_MANUAL'), createReport);
router.get('/', requirePermission('REPORT_VIEW', 'REPORT_CREATE'), getReports);
router.get('/my-stats', requirePermission('REPORT_CREATE', 'ORDER_VIEW'), getMyStats);
router.get('/filter-options', requirePermission('REPORT_VIEW'), getFilterOptions);
router.get('/stats', requirePermission('DASHBOARD_VIEW'), getReportStats);
router.get('/export', requirePermission('REPORT_EXPORT_EXCEL'), exportReports);
router.get('/check-serial', requirePermission('REPORT_CREATE', 'ORDER_VIEW'), checkReportSerial);
router.get('/:id', requirePermission('REPORT_VIEW', 'REPORT_CREATE'), getReportById);
router.put('/:id', updateReport);
router.delete('/:id', requirePermission('REPORT_EDIT_DELETE'), deleteReport);
router.post('/:id/approve', requirePermission('REPORT_APPROVE_REJECT'), approveReport);
router.post('/:id/reject', requirePermission('REPORT_APPROVE_REJECT'), rejectReport);
router.post('/:id/send-zns', sendReportZnsManual);

export default router;
