import { Router } from 'express';
import { requireAuth, requirePermission } from '../middleware/authSession';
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

const canView = requirePermission('SALARY_VIEW');
const canUpdateCost = requirePermission('SALARY_UPDATE_COST');
const canCustomCase = requirePermission('SALARY_ADD_CUSTOM_CASE');

router.get('/calculate', canView, getCalculatedSalaries);
router.get('/commissions', canView, getCommissions);
router.post('/commissions/adjust', canUpdateCost, adjustOrderCommission);
router.post('/save', canUpdateCost, saveSalaryDraft);
router.post('/lock', requirePermission('SALARY_LOCK_MONTH'), lockSalaryMonth);
router.post('/adjust', canUpdateCost, adjustSalary);
router.get('/export', requirePermission('SALARY_EXPORT_EXCEL'), exportSalaries);
// Tab "Cấu hình lương" hiện theo SALARY_UPDATE_COST (SalaryManage.tsx `isAdmin`)
router.get('/config', canUpdateCost, getSalaryConfig);
router.get('/config/versions', canUpdateCost, getSalaryConfigVersions);
router.post('/config', canUpdateCost, saveSalaryConfig);
router.post('/update-base-cost', canUpdateCost, updateBaseCost);
router.post('/add-custom-case', canCustomCase, addCustomCase);
router.delete('/custom-case/:reportId', canCustomCase, deleteCustomCase);

export default router;
