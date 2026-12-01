import { Router } from 'express';
import { requireAuth, requireAdmin } from '../middleware/authSession';
import {
  getCalculatedSalaries,
  saveSalaryDraft,
  lockSalaryMonth,
  adjustSalary,
  exportSalaries,
  getSalaryConfig,
  getSalaryConfigVersions,
  saveSalaryConfig,
  updateBaseCost,
  addCustomCase,
  deleteCustomCase,
  getCommissions,
  adjustOrderCommission
} from '../controllers/salaryController';

const router = Router();

router.use(requireAuth);

router.get('/calculate', requireAdmin, getCalculatedSalaries);
router.get('/commissions', requireAdmin, getCommissions);
router.post('/commissions/adjust', requireAdmin, adjustOrderCommission);
router.post('/save', requireAdmin, saveSalaryDraft);
router.post('/lock', requireAdmin, lockSalaryMonth);
router.post('/adjust', requireAdmin, adjustSalary);
router.get('/export', requireAdmin, exportSalaries);
router.get('/config', requireAdmin, getSalaryConfig);
router.get('/config/versions', requireAdmin, getSalaryConfigVersions);
router.post('/config', requireAdmin, saveSalaryConfig);
router.post('/update-base-cost', requireAdmin, updateBaseCost);
router.post('/add-custom-case', requireAdmin, addCustomCase);
router.delete('/custom-case/:reportId', requireAdmin, deleteCustomCase);

export default router;
