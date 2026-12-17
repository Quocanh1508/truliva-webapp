import { Router } from 'express';
import { requireAuth, requirePermission } from '../middleware/authSession';
import {
  getOrders,
  createManualOrder,
  exportOrdersExcel,
  getFilterOptions,
  searchCustomers,
  syncOrders,
  bulkAssignOrders,
  bulkCancelOrders,
  getOrderById,
  getOrderAuditLogs,
  callCustomerForOrder,
  rescheduleOrder,
  updateOrder,
  syncSingleOrder,
  overrideMaskedCustomer,
  getOrderIotActivationStatus
} from '../controllers/orderController';
import { suggestSmartKtv } from '../services/smartDispatchService';
import logger from '../utils/logger';

const router = Router();

router.use(requireAuth);

// Static / Specific sub-path routes (MUST come before /:id)
router.get('/', requirePermission('ORDER_VIEW', 'REPORT_CREATE'), getOrders);
router.post('/', requirePermission('ORDER_CREATE'), createManualOrder);
router.get('/export', requirePermission('ORDER_EXPORT_EXCEL'), exportOrdersExcel);
router.get('/filter-options', requirePermission('ORDER_VIEW', 'REPORT_CREATE'), getFilterOptions);
router.get('/filters-data', requirePermission('ORDER_VIEW', 'REPORT_CREATE'), getFilterOptions);
router.get('/customers/search', requirePermission('ORDER_VIEW', 'ORDER_CREATE'), searchCustomers);
router.post('/smart-suggest', requirePermission('ORDER_SMART_SUGGEST_KTV', 'ORDER_ASSIGN_KTV'), async (req, res) => {
  try {
    const result = await suggestSmartKtv(req.body || {});
    res.json(result);
  } catch (error: any) {
    logger.error('Smart KTV suggest error', { error: error.message });
    res.status(500).json({ error: 'Lỗi gợi ý KTV thông minh' });
  }
});
router.post('/sync', requirePermission('ORDER_SYNC_PANCAKE'), syncOrders);
router.patch('/bulk/assign', requirePermission('ORDER_ASSIGN_KTV'), bulkAssignOrders);
router.patch('/bulk/cancel', requirePermission('ORDER_CANCEL'), bulkCancelOrders);

// Parametric routes
router.get('/:id', requirePermission('ORDER_VIEW', 'REPORT_CREATE'), getOrderById);
router.get('/:id/iot-activation-status', requirePermission('KTV_IOT_ACTIVATION_CHECK'), getOrderIotActivationStatus);
router.get('/:id/audit', requirePermission('ORDER_AUDIT_LOG'), getOrderAuditLogs);
router.post('/:id/call-customer', callCustomerForOrder);
router.post('/:id/reschedule', rescheduleOrder);
router.put('/:id', updateOrder);
router.patch('/:id', updateOrder);
router.patch('/:id/customer-override', requirePermission('ORDER_OVERRIDE_MASKED_CUSTOMER'), overrideMaskedCustomer);
router.post('/:id/sync', requirePermission('ORDER_SYNC_SINGLE'), syncSingleOrder);

export default router;
