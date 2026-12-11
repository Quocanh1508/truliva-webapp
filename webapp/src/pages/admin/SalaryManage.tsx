import React, { useState, useEffect, useMemo, useRef } from 'react';
import { fetchApi } from '../../api/client';
import { isValidPhone, PHONE_ERROR_MSG } from '../../utils/phone';
import { useConfirm } from '../../context/ConfirmContext';
import { useAuth } from '../../context/AuthContext';
import { usePermission } from '../../context/PermissionContext';
import ProvinceSelect from '../../components/ProvinceSelect';
import { useStickyTableHeader } from '../../hooks/useStickyTableHeader';
import SalaryConfigTab from './salary/SalaryConfigTab';
import { 
  Calculator, 
  Save, 
  Lock, 
  RefreshCw, 
  FileSpreadsheet,
  Download,
  X,
  UserCheck,
  ChevronDown,
  Sliders,
  Loader2,
  Search,
  Building2,
  AlertCircle,
  TrendingUp,
  CheckCircle,
  Layers,
  ListFilter,
  Eye,
  MapPin,
  RotateCcw,
  Navigation,
  Filter,
  Package,
  Briefcase
} from 'lucide-react';

interface CaseDetail {
  reportId: string;
  orderId: string | null;
  pancakeOrderId: number | null;
  customerName: string;
  customerPhone?: string;
  province?: string;
  address?: string;
  orderNote?: string;
  reportNote?: string;
  notes?: string;
  workType: string;
  serviceType?: string | null;
  isSunday: boolean;
  baseCost: number;
  distance: number;
  distanceCost: number;
  otherCost?: number;
  totalCost: number;
  rateType?: string;
  baoHanhCost?: number;
  suaChuaCost?: number;
  giaoHangCost?: number;
  lapDatCost?: number;
  giaoLapCost?: number;
  thayLocCost?: number;
  createdAt: string;
  appointmentTime?: string | null;
  ktvCalledAt?: string | null;
  products?: string[] | null;
}

interface SalaryData {
  userId: string;
  fullName: string;
  username: string;
  phoneNumber: string;
  stationName: string;
  mainStationName: string;
  isStationPaid: boolean;
  stationRateInfo: {
    stationName: string;
    role: string;
  } | null;
  casesCount: number;
  calculatedCost: number;
  adjustedCost: number;
  adjustmentNote: string;
  status: 'DRAFT' | 'FINAL';
  cases: CaseDetail[];
  salesCommission?: number;
  salesCommissionOrdersCount?: number;
  salesCommissionCalculated?: number;
  totalIncome?: number;
}

function toSlug(str: string | null | undefined): string {
  if (!str) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export default function SalaryManage() {
  const { confirm } = useConfirm();
  const { user } = useAuth();
  const { hasPermission } = usePermission();
  const isAdmin = user?.role === 'ADMIN' || hasPermission('SALARY_UPDATE_COST');
  const canExportSalary = hasPermission('SALARY_EXPORT_EXCEL');
  const canLockSalary = hasPermission('SALARY_LOCK_MONTH');
  const canAddCustomCase = hasPermission('SALARY_ADD_CUSTOM_CASE');

  // Generate last 12 months for selector
  const generateMonths = () => {
    const list = [];
    const now = new Date();
    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const yyyy = d.getFullYear();
      list.push(`${mm}/${yyyy}`);
    }
    return list;
  };

  // Khôi phục bộ lọc từ sessionStorage khi điều hướng quay lại trang Quản lý lương (Item 8)
  const getInitialFilters = () => {
    try {
      const saved = sessionStorage.getItem('salary_manage_filters');
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return null;
  };
  const initial = getInitialFilters();

  const months = generateMonths();
  const [selectedMonth, setSelectedMonth] = useState(initial?.selectedMonth || months[0]);
  const [salaries, setSalaries] = useState<SalaryData[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // View Mode: 'summary' (Tổng hợp KTV), 'detail' (Chi tiết từng ca), 'rates' (Ma trận đơn giá) or 'commissions' (Hoa hồng bán hàng)
  const [viewMode, setViewMode] = useState<'summary' | 'detail' | 'rates' | 'commissions'>(initial?.viewMode || 'summary');

  // ── States Quản Lý Hoa Hồng Bán Hàng ──
  const [commissionsData, setCommissionsData] = useState<{
    commissions: any[];
    ktvSummaries: Record<string, any>;
    stats: any;
  }>({ commissions: [], ktvSummaries: {}, stats: {} });
  const [commissionsLoading, setCommissionsLoading] = useState(false);
  const [commissionSearchQuery, setCommissionSearchQuery] = useState('');
  const [selectedCommissionKtvFilter, setSelectedCommissionKtvFilter] = useState('');
  const [commissionEditModal, setCommissionEditModal] = useState<{
    isOpen: boolean;
    order: any;
    customDeviceRevenue: string;
    customDeviceDiscount: string;
    customDeviceRate: string;
    customFilterRevenue: string;
    customFilterDiscount: string;
    customFilterRate: string;
    customLapDatCost: string;
    customSalesCommission: string;
    note: string;
    saving: boolean;
  } | null>(null);

  const fetchCommissions = async (silent = false) => {
    if (!silent) setCommissionsLoading(true);
    try {
      const data = await fetchApi(`/salaries/commissions?month=${encodeURIComponent(selectedMonth)}`);
      setCommissionsData({
        commissions: data.commissions || [],
        ktvSummaries: data.ktvSummaries || {},
        stats: data.stats || {}
      });
    } catch (err: any) {
      console.error('Error fetching commissions:', err);
    } finally {
      if (!silent) setCommissionsLoading(false);
    }
  };

  const openCommissionEditModal = (comm: any) => {
    const adj = comm.commissionAdjustments || {};
    setCommissionEditModal({
      isOpen: true,
      order: comm,
      customDeviceRevenue: String(adj.customDeviceRevenue !== undefined ? adj.customDeviceRevenue : comm.deviceRevenue || 0),
      customDeviceDiscount: String(adj.customDeviceDiscount !== undefined ? adj.customDeviceDiscount : comm.deviceDiscount || 0),
      customDeviceRate: String(adj.customDeviceRate !== undefined ? adj.customDeviceRate : 0.15),
      customFilterRevenue: String(adj.customFilterRevenue !== undefined ? adj.customFilterRevenue : comm.filterRevenue || 0),
      customFilterDiscount: String(adj.customFilterDiscount !== undefined ? adj.customFilterDiscount : comm.filterDiscount || 0),
      customFilterRate: String(adj.customFilterRate !== undefined ? adj.customFilterRate : 0.10),
      customLapDatCost: String(adj.customDeliveryInstallCost !== undefined 
        ? adj.customDeliveryInstallCost 
        : (adj.customLapDatCost !== undefined 
          ? adj.customLapDatCost 
          : (comm.hasDevice ? (comm.deliveryInstallCostDeducted ?? comm.lapDatCostDeducted ?? 120000) : 0))),
      customSalesCommission: String(comm.customSalesCommission !== null && comm.customSalesCommission !== undefined ? comm.customSalesCommission : comm.calculatedCommission || 0),
      note: comm.salesCommissionNote || adj.note || '',
      saving: false
    });
  };

  const handleSaveCommissionAdjustment = async () => {
    if (!commissionEditModal) return;
    setCommissionEditModal(prev => prev ? { ...prev, saving: true } : null);
    try {
      await fetchApi('/salaries/commissions/adjust', {
        method: 'POST',
        body: JSON.stringify({
          orderId: commissionEditModal.order.orderId,
          customSalesCommission: parseFloat(commissionEditModal.customSalesCommission) || 0,
          commissionAdjustments: {
            customDeviceRevenue: parseFloat(commissionEditModal.customDeviceRevenue) || 0,
            customDeviceDiscount: parseFloat(commissionEditModal.customDeviceDiscount) || 0,
            customDeviceRate: parseFloat(commissionEditModal.customDeviceRate) || 0.15,
            customFilterRevenue: parseFloat(commissionEditModal.customFilterRevenue) || 0,
            customFilterDiscount: parseFloat(commissionEditModal.customFilterDiscount) || 0,
            customFilterRate: parseFloat(commissionEditModal.customFilterRate) || 0.10,
            customLapDatCost: parseFloat(commissionEditModal.customLapDatCost) || 0,
            customDeliveryInstallCost: parseFloat(commissionEditModal.customLapDatCost) || 0,
            note: commissionEditModal.note
          },
          salesCommissionNote: commissionEditModal.note
        })
      });
      setMessage({ type: 'success', text: 'Cập nhật điều chỉnh hoa hồng thành công!' });
      setCommissionEditModal(null);
      fetchCommissions(true);
      fetchSalaries(true);
    } catch (err: any) {
      alert(err.message || 'Lỗi lưu điều chỉnh hoa hồng');
      setCommissionEditModal(prev => prev ? { ...prev, saving: false } : null);
    }
  };

  useEffect(() => {
    if (viewMode === 'commissions') {
      fetchCommissions();
    } else if (viewMode !== 'rates') {
      fetchSalaries(true);
    }
  }, [viewMode]);

  // Detail Modal State (For Summary View)
  const [selectedKtv, setSelectedKtv] = useState<SalaryData | null>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);

  // States cho phép Admin chỉnh sửa trực tiếp từng cột chi phí (Item 5)
  const [editingCostCell, setEditingCostCell] = useState<{ reportId: string; fieldName: string } | null>(null);
  const [editingCostValue, setEditingCostValue] = useState<string>('');
  const [editingReportId, setEditingReportId] = useState<string | null>(null);
  const [editingBaseCost, setEditingBaseCost] = useState<string>('');
  const [expandedReportIds, setExpandedReportIds] = useState<Set<string>>(new Set());

  // Search & Filter states (Item 8: lưu duy trì trong sessionStorage)
  const [searchQuery, setSearchQuery] = useState(initial?.searchQuery || '');
  const [selectedKtvsFilter, setSelectedKtvsFilter] = useState<string[]>(initial?.selectedKtvsFilter || []);
  const [selectedStationsFilter, setSelectedStationsFilter] = useState<string[]>(initial?.selectedStationsFilter || []);
  const [selectedWorkTypeFilter, setSelectedWorkTypeFilter] = useState(initial?.selectedWorkTypeFilter || '');
  const [selectedServiceTypeFilter, setSelectedServiceTypeFilter] = useState(initial?.selectedServiceTypeFilter || '');
  const [selectedProductFilter, setSelectedProductFilter] = useState(initial?.selectedProductFilter || '');
  const [selectedCompletedDateFilter, setSelectedCompletedDateFilter] = useState(initial?.selectedCompletedDateFilter || '');

  // Khoảng cách di chuyển Filter states (Cho phép chọn nhiều ngưỡng khoảng cách cùng lúc)
  const initPresets = Array.isArray(initial?.selectedDistancePresets) 
    ? initial.selectedDistancePresets 
    : (initial?.selectedDistancePreset ? [initial.selectedDistancePreset] : []);
  const [selectedDistancePresets, setSelectedDistancePresets] = useState<string[]>(initPresets);
  const [customDistanceOp, setCustomDistanceOp] = useState<'>' | '>=' | '<' | '<=' | '=' | 'between'>(initial?.customDistanceOp || '>=');
  const [customDistanceMin, setCustomDistanceMin] = useState<string>(initial?.customDistanceMin || '');
  const [customDistanceMax, setCustomDistanceMax] = useState<string>(initial?.customDistanceMax || '');
  const [isDistanceDropdownOpen, setIsDistanceDropdownOpen] = useState(false);
  const distanceDropdownRef = useRef<HTMLDivElement>(null);

  // Modal State cho Admin tự thêm ca / mục phí bổ sung (Item 7)
  const [showAddCaseModal, setShowAddCaseModal] = useState(false);
  const [addCaseForm, setAddCaseForm] = useState({
    ktvUserId: '',
    customerName: '',
    customerPhone: '',
    province: '',
    workType: 'Bảo hành',
    amount: '',
    otherCost: '',
    notes: ''
  });
  const [addingCase, setAddingCase] = useState(false);

  // Dropdown States & Refs for Multi-Select Filters (KTV, Station, Distance, ServiceType, Product)
  const [isKtvDropdownOpen, setIsKtvDropdownOpen] = useState(false);
  const [ktvSearchQuery, setKtvSearchQuery] = useState('');
  const ktvDropdownRef = useRef<HTMLDivElement>(null);

  const [isStationDropdownOpen, setIsStationDropdownOpen] = useState(false);
  const stationDropdownRef = useRef<HTMLDivElement>(null);

  const [isServiceTypeDropdownOpen, setIsServiceTypeDropdownOpen] = useState(false);
  const [serviceTypeSearchQuery, setServiceTypeSearchQuery] = useState('');
  const serviceTypeDropdownRef = useRef<HTMLDivElement>(null);

  const [isProductDropdownOpen, setIsProductDropdownOpen] = useState(false);
  const [productSearchQuery, setProductSearchQuery] = useState('');
  const productDropdownRef = useRef<HTMLDivElement>(null);

  const [isWorkTypeDropdownOpen, setIsWorkTypeDropdownOpen] = useState(false);
  const [workTypeSearchQuery, setWorkTypeSearchQuery] = useState('');
  const workTypeDropdownRef = useRef<HTMLDivElement>(null);

  // Dropdown cho Modal Chọn KTV (Sắp xếp A-Z + Tìm kiếm gợi ý)
  const [isModalKtvDropdownOpen, setIsModalKtvDropdownOpen] = useState(false);
  const [modalKtvSearchQuery, setModalKtvSearchQuery] = useState('');
  const modalKtvDropdownRef = useRef<HTMLDivElement>(null);

  // Dropdown Tùy chọn Xuất Excel theo từng tab / Toàn bộ
  const [isExportDropdownOpen, setIsExportDropdownOpen] = useState(false);
  const exportDropdownRef = useRef<HTMLDivElement>(null);

  // State danh sách các sheet được chọn để xuất Excel (Mặc định: Tất cả NGOẠI TRỪ Ma trận đơn giá)
  const [selectedExportSheets, setSelectedExportSheets] = useState<string[]>(() => {
    try {
      const saved = sessionStorage.getItem('salary_export_sheets');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {}
    return ['summary', 'cases', 'commissions'];
  });

  useEffect(() => {
    sessionStorage.setItem('salary_export_sheets', JSON.stringify(selectedExportSheets));
  }, [selectedExportSheets]);

  // Tự động lưu bộ lọc vào sessionStorage mỗi khi có thay đổi (Item 8)
  useEffect(() => {
    sessionStorage.setItem('salary_manage_filters', JSON.stringify({
      selectedMonth,
      viewMode,
      selectedKtvsFilter,
      selectedStationsFilter,
      selectedWorkTypeFilter,
      selectedServiceTypeFilter,
      selectedProductFilter,
      selectedCompletedDateFilter,
      selectedDistancePresets,
      customDistanceOp,
      customDistanceMin,
      customDistanceMax,
      searchQuery
    }));
  }, [
    selectedMonth,
    viewMode,
    selectedKtvsFilter,
    selectedStationsFilter,
    selectedWorkTypeFilter,
    selectedServiceTypeFilter,
    selectedProductFilter,
    selectedCompletedDateFilter,
    selectedDistancePresets,
    customDistanceOp,
    customDistanceMin,
    customDistanceMax,
    searchQuery
  ]);

  // Handle outside click để đóng dropdowns
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (ktvDropdownRef.current && !ktvDropdownRef.current.contains(event.target as Node)) {
        setIsKtvDropdownOpen(false);
      }
      if (stationDropdownRef.current && !stationDropdownRef.current.contains(event.target as Node)) {
        setIsStationDropdownOpen(false);
      }
      if (workTypeDropdownRef.current && !workTypeDropdownRef.current.contains(event.target as Node)) {
        setIsWorkTypeDropdownOpen(false);
      }
      if (serviceTypeDropdownRef.current && !serviceTypeDropdownRef.current.contains(event.target as Node)) {
        setIsServiceTypeDropdownOpen(false);
      }
      if (productDropdownRef.current && !productDropdownRef.current.contains(event.target as Node)) {
        setIsProductDropdownOpen(false);
      }
      if (distanceDropdownRef.current && !distanceDropdownRef.current.contains(event.target as Node)) {
        setIsDistanceDropdownOpen(false);
      }
      if (modalKtvDropdownRef.current && !modalKtvDropdownRef.current.contains(event.target as Node)) {
        setIsModalKtvDropdownOpen(false);
      }
      if (exportDropdownRef.current && !exportDropdownRef.current.contains(event.target as Node)) {
        setIsExportDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Danh sách KTV trong Modal Thêm Ca Bổ Sung (sắp xếp Alphabet A-Z theo Họ tên)
  const modalSortedKtvs = useMemo(() => {
    return [...salaries].sort((a, b) => a.fullName.localeCompare(b.fullName, 'vi'));
  }, [salaries]);

  const filteredModalKtvs = useMemo(() => {
    if (!modalKtvSearchQuery.trim()) return modalSortedKtvs;
    const q = modalKtvSearchQuery.toLowerCase();
    return modalSortedKtvs.filter(s =>
      (s.fullName || '').toLowerCase().includes(q) ||
      (s.phoneNumber || '').includes(q) ||
      (s.username || '').toLowerCase().includes(q) ||
      (s.stationName && s.stationName.toLowerCase().includes(q))
    );
  }, [modalSortedKtvs, modalKtvSearchQuery]);

  const selectedModalKtvObj = useMemo(() => {
    return salaries.find(s => s.userId === addCaseForm.ktvUserId);
  }, [salaries, addCaseForm.ktvUserId]);

  // Function to toggle row expansion
  const toggleRowExpand = (reportId: string) => {
    setExpandedReportIds(prev => {
      const next = new Set(prev);
      if (next.has(reportId)) {
        next.delete(reportId);
      } else {
        next.add(reportId);
      }
      return next;
    });
  };

  // Function to save specific cost category cell changes (Item 5)
  const saveCostCellChange = async (reportId: string, fieldName: string, value: string) => {
    const cost = value === '' ? 0 : Number(value.replace(/\D/g, ''));
    if (isNaN(cost)) return;
    
    try {
      await fetchApi('/salaries/update-base-cost', {
        method: 'POST',
        body: JSON.stringify({ reportId, fieldName, fieldValue: cost })
      });
      // Fetch latest salaries to sync everything
      const data = await fetchApi(`/salaries/calculate?month=${selectedMonth}`);
      setSalaries(data.salaries || []);
      
      // Update selected KTV in modal if open
      if (selectedKtv) {
        const updatedKtv = (data.salaries || []).find((s: any) => s.userId === selectedKtv.userId);
        if (updatedKtv) {
          setSelectedKtv(updatedKtv);
        }
      }
      setEditingCostCell(null);
    } catch (err: any) {
      alert(err.message || 'Lỗi khi cập nhật chi phí ca');
    }
  };

  const saveBaseCostChange = async (reportId: string, value: string) => {
    await saveCostCellChange(reportId, 'baseCost', value);
    setEditingReportId(null);
  };

  // Function cho Admin tự thêm ca / mục phí bổ sung vào bảng lương (Item 7)
  const handleAddCustomCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addCaseForm.ktvUserId || !addCaseForm.customerName) {
      alert('Vui lòng chọn KTV và nhập Tên ca / mục phí bổ sung');
      return;
    }
    if (addCaseForm.customerPhone && !isValidPhone(addCaseForm.customerPhone, true)) {
      alert(PHONE_ERROR_MSG);
      return;
    }
    setAddingCase(true);
    try {
      const res = await fetchApi('/salaries/add-custom-case', {
        method: 'POST',
        body: JSON.stringify({
          month: selectedMonth,
          ...addCaseForm
        })
      });
      if (res.success) {
        setMessage({ type: 'success', text: 'Đã thêm ca / mục phí dịch vụ bổ sung thành công!' });
        setShowAddCaseModal(false);
        setAddCaseForm({
          ktvUserId: '',
          customerName: '',
          customerPhone: '',
          province: '',
          workType: 'Bảo hành',
          amount: '',
          otherCost: '',
          notes: ''
        });
        setModalKtvSearchQuery('');
        fetchSalaries();
      }
    } catch (err: any) {
      alert(err.message || 'Lỗi khi thêm ca bổ sung');
    } finally {
      setAddingCase(false);
    }
  };

  const fetchSalaries = async (silent = false) => {
    if (!silent) setLoading(true);
    setMessage(null);
    try {
      const data = await fetchApi(`/salaries/calculate?month=${selectedMonth}`);
      setSalaries(data.salaries || []);
    } catch (err: any) {
      console.error(err);
      const isNetworkErr = err.message === 'Failed to fetch' || err.name === 'TypeError';
      setMessage({
        type: 'error',
        text: isNetworkErr
          ? 'Không thể kết nối đến máy chủ (Gián đoạn đường truyền mạng). Vui lòng kiểm tra lại mạng và bấm nút "Tính lại".'
          : (err.message || 'Lỗi tải dữ liệu tính thù lao')
      });
    } finally {
      if (!silent) setLoading(false);
    }
  };

  // Track initial mount để tránh reset filter khi khôi phục từ sessionStorage
  const isInitialMount = useRef(true);

  useEffect(() => {
    if (isInitialMount.current) {
      // Lần mount đầu tiên: chỉ fetch data, KHÔNG reset filters (đã khôi phục từ sessionStorage)
      isInitialMount.current = false;
      fetchSalaries();
      fetchCommissions(true);
      return;
    }
    // User chủ động đổi tháng → reset tất cả filters
    setSelectedKtvsFilter([]);
    setKtvSearchQuery('');
    fetchSalaries();
    fetchCommissions();
    setSelectedStationsFilter([]);
    setSelectedWorkTypeFilter('');
    setSelectedServiceTypeFilter('');
    setSelectedProductFilter('');
    setSelectedCompletedDateFilter('');
    setSelectedDistancePresets([]);
    setCustomDistanceMin('');
    setCustomDistanceMax('');
    fetchSalaries();
  }, [selectedMonth]);

  // Handle manual adjustment input
  const handleAdjustCostChange = (userId: string, val: string) => {
    const numericVal = val === '' ? 0 : Number(val.replace(/\D/g, ''));
    if (isNaN(numericVal)) return;

    setSalaries(prev => prev.map(s => {
      if (s.userId === userId) {
        return { ...s, adjustedCost: numericVal };
      }
      return s;
    }));
  };

  const handleAdjustmentNoteChange = (userId: string, val: string) => {
    setSalaries(prev => prev.map(s => {
      if (s.userId === userId) {
        return { ...s, adjustmentNote: val };
      }
      return s;
    }));
  };

  // Save Draft
  const handleSaveDraft = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const payload = {
        month: selectedMonth,
        salaries: salaries.map(s => ({
          userId: s.userId,
          calculatedCost: s.calculatedCost,
          adjustedCost: s.adjustedCost,
          adjustmentNote: s.adjustmentNote
        }))
      };
      await fetchApi('/salaries/save', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setMessage({ type: 'success', text: 'Đã lưu nháp bảng thù lao thành công!' });
      fetchSalaries(true);
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: err.message || 'Lỗi khi lưu nháp' });
    } finally {
      setSaving(false);
    }
  };

  // Lock Month
  const handleLockSalary = async () => {
    const isConfirmed = await confirm({
      title: 'Chốt và khóa bảng thù lao',
      message: `Bạn có chắc chắn muốn chốt bảng thù lao tháng ${selectedMonth}? Sau khi chốt, dữ liệu sẽ được khóa và KHÔNG thể chỉnh sửa được nữa.`,
      confirmText: 'Đồng ý chốt',
      cancelText: 'Hủy'
    });

    if (!isConfirmed) return;

    setLoading(true);
    setMessage(null);
    try {
      const payload = {
        month: selectedMonth,
        salaries: salaries.map(s => ({
          userId: s.userId,
          calculatedCost: s.calculatedCost,
          adjustedCost: s.adjustedCost,
          adjustmentNote: s.adjustmentNote
        }))
      };
      await fetchApi('/salaries/save', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      await fetchApi('/salaries/lock', {
        method: 'POST',
        body: JSON.stringify({ month: selectedMonth })
      });
      setMessage({ type: 'success', text: `Đã chốt và khóa thù lao tháng ${selectedMonth} thành công!` });
      fetchSalaries();
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: err.message || 'Lỗi khi chốt thù lao' });
      setLoading(false);
    }
  };

  // Export to Excel (Hỗ trợ xuất 1, 2, 3 hoặc 4 sheet tùy chọn theo bộ lọc)
  const handleExportExcel = async (customTabs?: string | string[]) => {
    setExporting(true);
    setMessage(null);
    try {
      const token = localStorage.getItem('session_token');

      let tabsToExport: string[] = [];
      if (Array.isArray(customTabs)) {
        tabsToExport = customTabs;
      } else if (typeof customTabs === 'string' && customTabs) {
        tabsToExport = customTabs.split(',').map(s => s.trim()).filter(Boolean);
      } else {
        tabsToExport = selectedExportSheets.length > 0 ? selectedExportSheets : ['summary', 'cases', 'commissions'];
      }

      if (tabsToExport.length === 0) {
        tabsToExport = ['summary', 'cases', 'commissions'];
      }

      const tabsParam = tabsToExport.join(',');
      let url = `/api/salaries/export?month=${encodeURIComponent(selectedMonth)}&tab=${encodeURIComponent(tabsParam)}`;
      if (selectedKtvsFilter.length > 0) {
        const ktvParam = encodeURIComponent(selectedKtvsFilter.join(','));
        url += `&ktvId=${ktvParam}&ktvIds=${ktvParam}`;
      }
      if (selectedStationsFilter.length > 0) {
        const stParam = encodeURIComponent(selectedStationsFilter.join(','));
        url += `&stationId=${stParam}&stationIds=${stParam}`;
      }
      if (selectedWorkTypeFilter) url += `&workType=${encodeURIComponent(selectedWorkTypeFilter)}`;
      if (selectedServiceTypeFilter) url += `&serviceType=${encodeURIComponent(selectedServiceTypeFilter)}`;
      if (selectedProductFilter) url += `&product=${encodeURIComponent(selectedProductFilter)}`;
      if (selectedCompletedDateFilter) url += `&completedDate=${encodeURIComponent(selectedCompletedDateFilter)}`;
      if (selectedDistancePresets.length > 0) {
        url += `&distancePresets=${encodeURIComponent(selectedDistancePresets.join(','))}`;
        if (selectedDistancePresets.includes('custom')) {
          url += `&distanceOp=${encodeURIComponent(customDistanceOp)}`;
          if (customDistanceMin) url += `&distanceMin=${encodeURIComponent(customDistanceMin)}`;
          if (customDistanceMax) url += `&distanceMax=${encodeURIComponent(customDistanceMax)}`;
        }
      }
      if (searchQuery) url += `&search=${encodeURIComponent(searchQuery)}`;

      // Tab Hoa hồng filters
      if (commissionSearchQuery) url += `&commissionSearch=${encodeURIComponent(commissionSearchQuery)}`;
      if (selectedCommissionKtvFilter) url += `&commissionKtvId=${encodeURIComponent(selectedCommissionKtvFilter)}`;

      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });
      if (!response.ok) {
        throw new Error('Lỗi xuất file Excel');
      }
      const blob = await response.blob();
      const downloadUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      
      const disposition = response.headers.get('content-disposition');
      let downloadFilename = '';
      if (disposition && disposition.includes('filename=')) {
        const match = disposition.match(/filename="?([^"]+)"?/);
        if (match && match[1]) downloadFilename = decodeURIComponent(match[1]);
      }

      if (!downloadFilename) {
        const filterParts: string[] = [];
        if (selectedKtvsFilter.length === 1) {
          const ktv = salaries.find(s => s.userId === selectedKtvsFilter[0]);
          if (ktv?.fullName) filterParts.push(`KTV_${toSlug(ktv.fullName)}`);
          else filterParts.push(`KTV_${selectedKtvsFilter[0].slice(0, 8)}`);
        } else if (selectedKtvsFilter.length > 1) {
          filterParts.push(`KTV_${selectedKtvsFilter.length}_nguoi`);
        } else if (selectedCommissionKtvFilter) {
          const ktv = salaries.find(s => s.userId === selectedCommissionKtvFilter);
          if (ktv?.fullName) filterParts.push(`KTV_${toSlug(ktv.fullName)}`);
        }

        if (selectedStationsFilter.length === 1) {
          let stName = selectedStationsFilter[0];
          if (stName.includes('::')) stName = stName.split('::')[1] || stName.split('::')[0];
          filterParts.push(`Tram_${toSlug(stName)}`);
        } else if (selectedStationsFilter.length > 1) {
          filterParts.push(`Tram_${selectedStationsFilter.length}_tram`);
        }

        if (selectedCompletedDateFilter) {
          const dParts = selectedCompletedDateFilter.split('-');
          if (dParts.length === 3) filterParts.push(`Ngay_${dParts[2]}_${dParts[1]}_${dParts[0]}`);
          else filterParts.push(`Ngay_${toSlug(selectedCompletedDateFilter)}`);
        }

        if (selectedWorkTypeFilter) {
          filterParts.push(toSlug(selectedWorkTypeFilter));
        }

        if (selectedProductFilter) {
          filterParts.push(`SP_${toSlug(selectedProductFilter)}`);
        }

        const filterSuffix = filterParts.length > 0 ? `_${filterParts.join('_')}` : '';
        const monthClean = selectedMonth.replace('/', '_');

        let basePrefix = 'Bang_thu_lao_Truliva';
        if (tabsToExport.length === 1) {
          const map: Record<string, string> = {
            summary: 'Bang_tong_hop_thu_lao_KTV',
            cases: 'Chi_tiet_ca_dich_vu',
            rates: 'Ma_tran_don_gia_KTV',
            commissions: 'Bang_hoa_hong_ban_hang'
          };
          basePrefix = map[tabsToExport[0]] || 'Bang_thu_lao_Truliva';
        } else if (tabsToExport.length === 4) {
          basePrefix = 'Bang_thu_lao_Truliva_Full';
        } else if (tabsToExport.includes('rates')) {
          basePrefix = 'Bang_thu_lao_Truliva_Tuy_chon';
        }

        let cleanSuffix = filterSuffix;
        if (basePrefix.endsWith('_KTV') && cleanSuffix.startsWith('_KTV_')) {
          cleanSuffix = cleanSuffix.slice(4);
        }

        downloadFilename = `${basePrefix}${cleanSuffix}_T${monthClean}.xlsx`;
      }

      link.setAttribute('download', downloadFilename);
      document.body.appendChild(link);
      link.click();
      link.parentNode?.removeChild(link);
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: err.message || 'Lỗi khi xuất bảng thù lao Excel' });
    } finally {
      setExporting(false);
      setIsExportDropdownOpen(false);
    }
  };

  // Flattened Cases Array for Detailed View Mode & Faceted Dynamic Filtering
  const allCases = useMemo(() => {
    const list: Array<CaseDetail & { ktvName: string; ktvPhone: string; stationName: string; mainStationName: string; userId: string }> = [];
    for (const s of salaries) {
      for (const c of s.cases || []) {
        list.push({
          ...c,
          userId: s.userId,
          ktvName: s.fullName,
          ktvPhone: s.phoneNumber,
          stationName: s.stationName,
          mainStationName: s.mainStationName
        });
      }
    }
    return list;
  }, [salaries]);

  // Helper chuẩn hóa chuỗi
  const normStr = (str: string | null | undefined): string => {
    if (!str) return '';
    return String(str).toLowerCase().replace(/trạm\s+/g, '').trim();
  };

  // Helper nhận diện dịch vụ Thay Lọc & Sửa Chữa (TLSC)
  const isTLSC = (wt: string | null | undefined): boolean => {
    const s = String(wt || '').toLowerCase();
    return s.includes('thay lọc') || s.includes('thay loc') || s.includes('sửa chữa') || s.includes('sua chua');
  };

  // Helper kiểm tra khoảng cách di chuyển khớp với bộ lọc
  const checkCaseDistance = (c: CaseDetail | any) => {
    const dist = typeof c.distance === 'number' ? c.distance : (parseFloat(String(c.distance || 0)) || 0);
    const distCost = c.distanceCost || 0;
    const isTlscCase = isTLSC(c.workType);

    const hasCustom = selectedDistancePresets.includes('custom') && (customDistanceMin !== '' || customDistanceMax !== '');
    if (selectedDistancePresets.length === 0 && !hasCustom) {
      return true;
    }

    const matchesPreset = selectedDistancePresets.some(preset => {
      if (preset === '>20' || preset === 'threshold_standard') {
        return !isTlscCase ? dist > 20 : (selectedDistancePresets.includes('>50') ? false : dist > 20);
      }
      if (preset === '>50' || preset === 'threshold_tlsc') {
        return isTlscCase ? dist > 50 : (selectedDistancePresets.includes('>20') ? false : dist > 50);
      }
      if (preset === 'has_fee') {
        return distCost > 0;
      }
      if (preset === 'no_fee') {
        return distCost === 0;
      }
      if (preset === '0') {
        return dist === 0;
      }
      if (preset === '1-20') {
        return dist >= 1 && dist <= 20;
      }
      if (preset === '21-50') {
        return dist >= 21 && dist <= 50;
      }
      if (preset === '>50_all' || preset === '>50_range') {
        return dist > 50;
      }
      return false;
    });

    if (matchesPreset) return true;

    if (hasCustom) {
      const min = customDistanceMin !== '' ? parseFloat(customDistanceMin) : null;
      const max = customDistanceMax !== '' ? parseFloat(customDistanceMax) : null;

      if (customDistanceOp === '>') {
        if (min !== null && dist > min) return true;
      } else if (customDistanceOp === '>=') {
        if (min !== null && dist >= min) return true;
      } else if (customDistanceOp === '<') {
        if (min !== null && dist < min) return true;
      } else if (customDistanceOp === '<=') {
        if (min !== null && dist <= min) return true;
      } else if (customDistanceOp === '=') {
        if (min !== null && dist === min) return true;
      } else if (customDistanceOp === 'between') {
        const m1 = min !== null ? dist >= min : true;
        const m2 = max !== null ? dist <= max : true;
        if (m1 && m2) return true;
      }
    }

    return false;
  };

  const toggleDistancePreset = (preset: string) => {
    setSelectedDistancePresets(prev => {
      if (prev.includes(preset)) {
        return prev.filter(p => p !== preset);
      } else {
        return [...prev, preset];
      }
    });
  };

  const getDistanceFilterLabel = () => {
    if (selectedDistancePresets.length === 0) return 'Tất cả khoảng cách';
    if (selectedDistancePresets.length === 2 && selectedDistancePresets.includes('>20') && selectedDistancePresets.includes('>50')) {
      return '>20km (Tiêu chuẩn) & >50km (TLSC)';
    }
    if (selectedDistancePresets.length === 1) {
      const p = selectedDistancePresets[0];
      if (p === '>20') return '> 20 km (Tiêu chuẩn)';
      if (p === '>50') return '> 50 km (Thay lọc/SC)';
      if (p === 'has_fee') return 'Có tính phí KC (> 0đ)';
      if (p === 'no_fee') return 'Không tính phí KC (0đ)';
      if (p === '0') return '0 km (Nội thành)';
      if (p === '1-20') return '1 - 20 km';
      if (p === '21-50') return '21 - 50 km';
      if (p === '>50_all' || p === '>50_range') return '> 50 km';
      if (p === 'custom') {
        if (customDistanceOp === 'between') {
          return `${customDistanceMin || 0} - ${customDistanceMax || '∞'} km`;
        }
        return `${customDistanceOp} ${customDistanceMin || 0} km`;
      }
    }
    return `Đã chọn ${selectedDistancePresets.length} tiêu chí KC`;
  };

  // Hàm kiểm tra khớp Trạm theo Trạm chính (Quản lý trạm) và Trạm kỹ thuật
  const matchesStation = (mainName?: string | null, techName?: string | null): boolean => {
    if (selectedStationsFilter.length === 0) return true;
    const sMain = mainName && mainName !== 'Không có' ? mainName : 'Trực thuộc Truliva';
    const sTech = techName && techName !== 'Không có' ? techName : 'Khác';
    const sKey = `${sMain}::${sTech}`;
    const normKey = normStr(sKey);
    const normMain = normStr(sMain);
    const normTech = normStr(sTech);

    return selectedStationsFilter.some(item => {
      const filter = item.trim();
      if (!filter) return false;
      const normF = normStr(filter);
      if (filter === sKey || normF === normKey) return true;
      if (filter.includes('::')) {
        const [f1, f2] = filter.split('::').map(x => normStr(x));
        return (f1 === normMain && f2 === normTech) || (f1 === normTech && f2 === normMain);
      }
      return normMain === normF || normTech === normF;
    });
  };

  // Các hàm kiểm tra điều kiện lọc đơn lẻ cho từng ca (Atomic matchers)
  const caseMatchesStation = (c: any) => {
    return matchesStation(c.mainStationName, c.stationName);
  };

  const caseMatchesKtv = (c: any) => {
    if (selectedKtvsFilter.length === 0) return true;
    return selectedKtvsFilter.includes(c.userId);
  };

  const caseMatchesWorkType = (c: any) => {
    if (!selectedWorkTypeFilter) return true;
    return (c.workType || '').trim().toLowerCase() === selectedWorkTypeFilter.trim().toLowerCase();
  };

  const caseMatchesServiceType = (c: any) => {
    if (!selectedServiceTypeFilter) return true;
    return (c.serviceType || '').trim().toLowerCase() === selectedServiceTypeFilter.trim().toLowerCase();
  };

  const caseMatchesProduct = (c: any) => {
    if (!selectedProductFilter) return true;
    const prods = c.products;
    if (!prods || !Array.isArray(prods) || prods.length === 0) return false;
    const target = selectedProductFilter.trim().toLowerCase();
    return prods.some((p: any) => {
      const str = (typeof p === 'string' ? p : (p?.name || p?.productName || '')).trim().toLowerCase();
      return str === target;
    });
  };

  const caseMatchesDate = (c: any) => {
    if (!selectedCompletedDateFilter) return true;
    const cDate = c.createdAt ? new Date(c.createdAt).toLocaleDateString('sv-SE') : '';
    return cDate === selectedCompletedDateFilter;
  };

  const caseMatchesDistance = (c: any) => {
    return checkCaseDistance(c);
  };

  const caseMatchesSearch = (c: any) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (c.ktvName || '').toLowerCase().includes(q) ||
      (c.customerName || '').toLowerCase().includes(q) ||
      (c.customerPhone && String(c.customerPhone).includes(searchQuery)) ||
      (c.province && c.province.toLowerCase().includes(q)) ||
      (c.notes && c.notes.toLowerCase().includes(q)) ||
      (c.orderNote && c.orderNote.toLowerCase().includes(q)) ||
      (c.reportNote && c.reportNote.toLowerCase().includes(q)) ||
      (c.workType && c.workType.toLowerCase().includes(q)) ||
      (c.serviceType && c.serviceType.toLowerCase().includes(q)) ||
      (c.products && Array.isArray(c.products) && c.products.some((p: any) => {
        const str = typeof p === 'string' ? p : (p?.name || p?.productName || '');
        return str.toLowerCase().includes(q);
      }));
  };

  // 1. Faceted KTV List: Lọc ra KTV thỏa mãn tất cả các tiêu chí KHÁC (station, workType, serviceType, product, date, distance, search)
  const availableKtvs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of allCases) {
      if (
        caseMatchesStation(c) &&
        caseMatchesWorkType(c) &&
        caseMatchesServiceType(c) &&
        caseMatchesProduct(c) &&
        caseMatchesDate(c) &&
        caseMatchesDistance(c) &&
        caseMatchesSearch(c)
      ) {
        counts.set(c.userId, (counts.get(c.userId) || 0) + 1);
      }
    }

    const hasSpecificFilters = Boolean(
      selectedWorkTypeFilter ||
      selectedServiceTypeFilter ||
      selectedProductFilter ||
      selectedCompletedDateFilter ||
      selectedDistancePresets.length > 0 ||
      searchQuery
    );

    return salaries
      .filter(s => {
        // Trạm quản lý phải thỏa mãn nếu đang chọn
        if (selectedStationsFilter.length > 0) {
          if (!matchesStation(s.mainStationName, s.stationName)) return false;
        }

        const count = counts.get(s.userId) || 0;
        if (hasSpecificFilters) {
          return count > 0;
        }
        return s.casesCount > 0 || (s.salesCommissionOrdersCount && s.salesCommissionOrdersCount > 0);
      })
      .map(s => ({
        ...s,
        availableCasesCount: counts.get(s.userId) || 0
      }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'vi'));
  }, [salaries, allCases, selectedStationsFilter, selectedWorkTypeFilter, selectedServiceTypeFilter, selectedProductFilter, selectedCompletedDateFilter, selectedDistancePresets, customDistanceOp, customDistanceMin, customDistanceMax, searchQuery]);

  // Tìm kiếm KTV trong Dropdown KTV
  const filteredKtvsInDropdown = useMemo(() => {
    if (!ktvSearchQuery.trim()) return availableKtvs;
    const q = ktvSearchQuery.toLowerCase();
    return availableKtvs.filter(s => 
      (s.fullName || '').toLowerCase().includes(q) ||
      (s.phoneNumber || '').includes(q) ||
      (s.username || '').toLowerCase().includes(q)
    );
  }, [availableKtvs, ktvSearchQuery]);

  // Toggle KTV selection
  const toggleKtv = (userId: string) => {
    setSelectedKtvsFilter(prev => {
      if (prev.includes(userId)) {
        return prev.filter(id => id !== userId);
      } else {
        return [...prev, userId];
      }
    });
  };

  // Toggle All Available KTVs
  const toggleAllKtvs = () => {
    const currentAvailableIds = availableKtvs.map(s => s.userId);
    const allSelected = currentAvailableIds.length > 0 && currentAvailableIds.every(id => selectedKtvsFilter.includes(id));

    if (allSelected) {
      setSelectedKtvsFilter(prev => prev.filter(id => !currentAvailableIds.includes(id)));
    } else {
      setSelectedKtvsFilter(prev => Array.from(new Set([...prev, ...currentAvailableIds])));
    }
  };

  // 2. Faceted Station Tree: Trạm quản lý thỏa mãn các bộ lọc khác
  const availableStationTree = useMemo(() => {
    const map = new Map<string, Map<string, { key: string; name: string; count: number }>>();
    const stationCounts = new Map<string, number>();

    if (viewMode === 'commissions') {
      // Khi ở tab Hoa Hồng Bán Hàng: Facet đếm theo số đơn hoa hồng bán hàng
      for (const comm of (commissionsData.commissions || [])) {
        if (selectedKtvsFilter.length > 0) {
          const sId = comm.salesKtv?.id || comm.salesKtvId;
          if (!sId || !selectedKtvsFilter.includes(sId)) continue;
        }
        if (selectedCommissionKtvFilter) {
          const sId = comm.salesKtv?.id || comm.salesKtvId;
          if (sId !== selectedCommissionKtvFilter) continue;
        }
        if (selectedCompletedDateFilter) {
          const cDate = comm.completedDate ? new Date(comm.completedDate).toLocaleDateString('sv-SE') : '';
          if (cDate !== selectedCompletedDateFilter) continue;
        }
        if (selectedProductFilter && Array.isArray(comm.itemsDetail)) {
          const prodQ = selectedProductFilter.toLowerCase();
          const matchProd = comm.itemsDetail.some((it: any) =>
            (it.name && it.name.toLowerCase().includes(prodQ)) ||
            (it.sku && it.sku.toLowerCase().includes(prodQ))
          );
          if (!matchProd) continue;
        }
        if (commissionSearchQuery || searchQuery) {
          const q = (commissionSearchQuery || searchQuery).toLowerCase().trim();
          const orderCode = (comm.orderCode || '').toLowerCase();
          const customerName = (comm.customerName || '').toLowerCase();
          const customerPhone = (comm.customerPhone || '').toLowerCase();
          const ktvName = (comm.salesKtv?.fullName || '').toLowerCase();
          const ktvPhone = (comm.salesKtv?.phoneNumber || '').toLowerCase();
          const match = orderCode.includes(q) || customerName.includes(q) || customerPhone.includes(q) || ktvName.includes(q) || ktvPhone.includes(q);
          if (!match) continue;
        }

        const sMain = comm.mainStationName || comm.salesKtv?.mainStationName || comm.salesKtv?.techStation?.mainStation?.name || 'Trực thuộc Truliva';
        const sTech = comm.stationName || comm.salesKtv?.stationName || comm.salesKtv?.techStation?.name || 'Khác';
        const sKey = `${sMain}::${sTech}`;
        stationCounts.set(sKey, (stationCounts.get(sKey) || 0) + 1);

        if (!map.has(sMain)) {
          map.set(sMain, new Map());
        }
        if (!map.get(sMain)!.has(sKey)) {
          map.get(sMain)!.set(sKey, { key: sKey, name: sTech, count: 0 });
        }
        map.get(sMain)!.get(sKey)!.count = stationCounts.get(sKey)!;
      }
    } else {
      // Khi ở tab Tổng hợp KTV, Chi tiết ca hoặc Ma trận đơn giá: Facet đếm theo số ca dịch vụ
      for (const c of allCases) {
        if (
          caseMatchesKtv(c) &&
          caseMatchesWorkType(c) &&
          caseMatchesServiceType(c) &&
          caseMatchesProduct(c) &&
          caseMatchesDate(c) &&
          caseMatchesDistance(c) &&
          caseMatchesSearch(c)
        ) {
          const sMain = c.mainStationName && c.mainStationName !== 'Không có' ? c.mainStationName : 'Trực thuộc Truliva';
          const sTech = c.stationName && c.stationName !== 'Không có' ? c.stationName : 'Khác';
          const sKey = `${sMain}::${sTech}`;
          stationCounts.set(sKey, (stationCounts.get(sKey) || 0) + 1);

          if (!map.has(sMain)) {
            map.set(sMain, new Map());
          }
          if (!map.get(sMain)!.has(sKey)) {
            map.get(sMain)!.set(sKey, { key: sKey, name: sTech, count: 0 });
          }
          map.get(sMain)!.get(sKey)!.count = stationCounts.get(sKey)!;
        }
      }
    }

    // Nếu chưa có trạm nào khớp, fallback nạp tất cả trạm từ salaries và hoa hồng
    if (map.size === 0) {
      if (salaries.length > 0) {
        salaries.forEach(s => {
          const sMain = s.mainStationName && s.mainStationName !== 'Không có' ? s.mainStationName : 'Trực thuộc Truliva';
          const sTech = s.stationName && s.stationName !== 'Không có' ? s.stationName : 'Khác';
          const sKey = `${sMain}::${sTech}`;
          if (!map.has(sMain)) {
            map.set(sMain, new Map());
          }
          if (!map.get(sMain)!.has(sKey)) {
            map.get(sMain)!.set(sKey, { key: sKey, name: sTech, count: s.casesCount || 0 });
          }
        });
      }
      if (commissionsData.commissions && commissionsData.commissions.length > 0) {
        commissionsData.commissions.forEach((comm: any) => {
          const sMain = comm.mainStationName || comm.salesKtv?.mainStationName || comm.salesKtv?.techStation?.mainStation?.name || 'Trực thuộc Truliva';
          const sTech = comm.stationName || comm.salesKtv?.stationName || comm.salesKtv?.techStation?.name || 'Khác';
          const sKey = `${sMain}::${sTech}`;
          if (!map.has(sMain)) {
            map.set(sMain, new Map());
          }
          if (!map.get(sMain)!.has(sKey)) {
            map.get(sMain)!.set(sKey, { key: sKey, name: sTech, count: 0 });
          }
        });
      }
    }

    const list: Array<{ mainStationName: string; stations: Array<{ key: string; name: string; count: number }> }> = [];
    map.forEach((stationsMap, mainStationName) => {
      const sortedStations = Array.from(stationsMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
      list.push({
        mainStationName,
        stations: sortedStations
      });
    });

    return list.sort((a, b) => a.mainStationName.localeCompare(b.mainStationName, 'vi'));
  }, [allCases, salaries, commissionsData.commissions, viewMode, selectedKtvsFilter, selectedCommissionKtvFilter, selectedWorkTypeFilter, selectedServiceTypeFilter, selectedProductFilter, selectedCompletedDateFilter, selectedDistancePresets, customDistanceOp, customDistanceMin, customDistanceMax, commissionSearchQuery, searchQuery]);

  // Toggle single technical station selection
  const toggleStation = (stationKey: string) => {
    setSelectedStationsFilter(prev => {
      if (prev.includes(stationKey)) {
        return prev.filter(s => s !== stationKey);
      } else {
        return [...prev, stationKey];
      }
    });
  };

  // Toggle all technical stations under a main station group
  const toggleMainStationGroup = (groupKeys: string[]) => {
    const allSelected = groupKeys.every(k => selectedStationsFilter.includes(k));
    setSelectedStationsFilter(prev => {
      if (allSelected) {
        return prev.filter(k => !groupKeys.includes(k));
      } else {
        return Array.from(new Set([...prev, ...groupKeys]));
      }
    });
  };

  // 3. Faceted Work Types: Loại công việc thỏa mãn các bộ lọc khác
  const availableWorkTypes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of allCases) {
      if (
        caseMatchesKtv(c) &&
        caseMatchesStation(c) &&
        caseMatchesServiceType(c) &&
        caseMatchesProduct(c) &&
        caseMatchesDate(c) &&
        caseMatchesDistance(c) &&
        caseMatchesSearch(c)
      ) {
        const wt = (c.workType || '').trim();
        if (wt) {
          counts.set(wt, (counts.get(wt) || 0) + 1);
        }
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'vi'));
  }, [allCases, selectedKtvsFilter, selectedStationsFilter, selectedServiceTypeFilter, selectedProductFilter, selectedCompletedDateFilter, selectedDistancePresets, customDistanceOp, customDistanceMin, customDistanceMax, searchQuery]);

  const filteredWorkTypesInDropdown = useMemo(() => {
    if (!workTypeSearchQuery.trim()) return availableWorkTypes;
    const q = workTypeSearchQuery.toLowerCase();
    return availableWorkTypes.filter(w => w.name.toLowerCase().includes(q));
  }, [availableWorkTypes, workTypeSearchQuery]);

  // 4. Faceted Service Types: Loại dịch vụ thỏa mãn các bộ lọc khác
  const availableServiceTypes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of allCases) {
      if (
        caseMatchesKtv(c) &&
        caseMatchesStation(c) &&
        caseMatchesWorkType(c) &&
        caseMatchesProduct(c) &&
        caseMatchesDate(c) &&
        caseMatchesDistance(c) &&
        caseMatchesSearch(c)
      ) {
        const st = (c.serviceType || '').trim();
        if (st) {
          counts.set(st, (counts.get(st) || 0) + 1);
        }
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'vi'));
  }, [allCases, selectedKtvsFilter, selectedStationsFilter, selectedWorkTypeFilter, selectedProductFilter, selectedCompletedDateFilter, selectedDistancePresets, customDistanceOp, customDistanceMin, customDistanceMax, searchQuery]);

  const filteredServiceTypesInDropdown = useMemo(() => {
    if (!serviceTypeSearchQuery.trim()) return availableServiceTypes;
    const q = serviceTypeSearchQuery.toLowerCase();
    return availableServiceTypes.filter(s => s.name.toLowerCase().includes(q));
  }, [availableServiceTypes, serviceTypeSearchQuery]);

  // 5. Faceted Products: Sản phẩm thỏa mãn các bộ lọc khác
  const availableProducts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of allCases) {
      if (
        caseMatchesKtv(c) &&
        caseMatchesStation(c) &&
        caseMatchesWorkType(c) &&
        caseMatchesServiceType(c) &&
        caseMatchesDate(c) &&
        caseMatchesDistance(c) &&
        caseMatchesSearch(c)
      ) {
        if (c.products && Array.isArray(c.products)) {
          for (const rawP of c.products) {
            const p = (typeof rawP === 'string' ? rawP : ((rawP as any)?.name || (rawP as any)?.productName || '')).trim();
            if (p) {
              counts.set(p, (counts.get(p) || 0) + 1);
            }
          }
        }
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'vi'));
  }, [allCases, selectedKtvsFilter, selectedStationsFilter, selectedWorkTypeFilter, selectedServiceTypeFilter, selectedCompletedDateFilter, selectedDistancePresets, customDistanceOp, customDistanceMin, customDistanceMax, searchQuery]);

  const filteredProductsInDropdown = useMemo(() => {
    if (!productSearchQuery.trim()) return availableProducts;
    const q = productSearchQuery.toLowerCase();
    return availableProducts.filter(p => p.name.toLowerCase().includes(q));
  }, [availableProducts, productSearchQuery]);

  // Auto-prune filters khi danh sách options không còn chứa giá trị đã chọn
  useEffect(() => {
    if (selectedKtvsFilter.length > 0 && availableKtvs.length > 0) {
      const validKtvIds = new Set(availableKtvs.map(s => s.userId));
      setSelectedKtvsFilter(prev => {
        const next = prev.filter(id => validKtvIds.has(id));
        return next.length === prev.length ? prev : next;
      });
    }
  }, [availableKtvs]);

  useEffect(() => {
    if (selectedWorkTypeFilter && availableWorkTypes.length > 0) {
      const exists = availableWorkTypes.some(w => w.name.trim().toLowerCase() === selectedWorkTypeFilter.trim().toLowerCase());
      if (!exists) {
        setSelectedWorkTypeFilter('');
      }
    }
  }, [availableWorkTypes, selectedWorkTypeFilter]);

  useEffect(() => {
    if (selectedServiceTypeFilter && availableServiceTypes.length > 0) {
      const exists = availableServiceTypes.some(s => s.name.trim().toLowerCase() === selectedServiceTypeFilter.trim().toLowerCase());
      if (!exists) {
        setSelectedServiceTypeFilter('');
      }
    }
  }, [availableServiceTypes, selectedServiceTypeFilter]);

  useEffect(() => {
    if (selectedProductFilter && availableProducts.length > 0) {
      const exists = availableProducts.some(p => p.name.trim().toLowerCase() === selectedProductFilter.trim().toLowerCase());
      if (!exists) {
        setSelectedProductFilter('');
      }
    }
  }, [availableProducts, selectedProductFilter]);

  // Filtered Detailed Cases View
  const filteredCases = useMemo(() => {
    return allCases.filter(c =>
      caseMatchesKtv(c) &&
      caseMatchesStation(c) &&
      caseMatchesWorkType(c) &&
      caseMatchesServiceType(c) &&
      caseMatchesProduct(c) &&
      caseMatchesDate(c) &&
      caseMatchesDistance(c) &&
      caseMatchesSearch(c)
    );
  }, [allCases, selectedKtvsFilter, selectedStationsFilter, selectedWorkTypeFilter, selectedServiceTypeFilter, selectedProductFilter, selectedCompletedDateFilter, selectedDistancePresets, customDistanceOp, customDistanceMin, customDistanceMax, searchQuery]);

  // Filtered Summary View (Theo KTV)
  const filteredSalaries = useMemo(() => {
    const activeKtvIdsInCases = new Set(filteredCases.map(c => c.userId));
    const hasCaseSpecificFilters = Boolean(
      selectedWorkTypeFilter ||
      selectedServiceTypeFilter ||
      selectedProductFilter ||
      selectedCompletedDateFilter ||
      selectedDistancePresets.length > 0
    );

    return salaries.filter(s => {
      const hasActivity = s.casesCount > 0 || (s.salesCommission && s.salesCommission > 0) || (s.salesCommissionOrdersCount && s.salesCommissionOrdersCount > 0) || (s.adjustedCost !== s.calculatedCost) || !!s.adjustmentNote;
      const matchKtv = selectedKtvsFilter.length === 0 ? hasActivity : selectedKtvsFilter.includes(s.userId);
      if (!matchKtv) return false;

      if (!matchesStation(s.mainStationName, s.stationName)) return false;

      if (hasCaseSpecificFilters) {
        return activeKtvIdsInCases.has(s.userId);
      }

      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        const matchQ =
          (s.fullName || '').toLowerCase().includes(q) ||
          (s.username || '').toLowerCase().includes(q) ||
          (s.phoneNumber || '').includes(searchQuery) ||
          activeKtvIdsInCases.has(s.userId);
        if (!matchQ) return false;
      }

      return true;
    });
  }, [salaries, filteredCases, selectedKtvsFilter, selectedStationsFilter, selectedWorkTypeFilter, selectedServiceTypeFilter, selectedProductFilter, selectedCompletedDateFilter, selectedDistancePresets, searchQuery]);

  // Danh sách KTV bán hàng khả dụng theo Trạm đang chọn (cho dropdown nội bộ tab Hoa Hồng)
  const availableCommissionKtvs = useMemo(() => {
    const list = Object.values(commissionsData.ktvSummaries || {});
    if (selectedStationsFilter.length === 0) return list;
    return list.filter((s: any) => matchesStation(s.mainStationName, s.stationName));
  }, [commissionsData.ktvSummaries, selectedStationsFilter]);

  // Danh sách Đơn hàng Hoa hồng bán hàng sau khi lọc theo KTV, Trạm, Ngày HT, Sản phẩm, Tìm kiếm
  const filteredCommissions = useMemo(() => {
    return (commissionsData.commissions || []).filter((comm: any) => {
      // 1. Lọc theo KTV từ bộ lọc toàn cục (Top Filter Bar)
      if (selectedKtvsFilter.length > 0) {
        const salesKtvId = comm.salesKtv?.id || comm.salesKtvId;
        if (!salesKtvId || !selectedKtvsFilter.includes(salesKtvId)) {
          return false;
        }
      }

      // 2. Lọc theo KTV trong tab Hoa Hồng (Local Dropdown)
      if (selectedCommissionKtvFilter) {
        const salesKtvId = comm.salesKtv?.id || comm.salesKtvId;
        if (salesKtvId !== selectedCommissionKtvFilter) {
          return false;
        }
      }

      // 3. Lọc theo Trạm từ bộ lọc toàn cục (Cây quản lý trạm)
      if (selectedStationsFilter.length > 0) {
        const sMain = comm.mainStationName || comm.salesKtv?.mainStationName || comm.salesKtv?.techStation?.mainStation?.name || 'Trực thuộc Truliva';
        const sTech = comm.stationName || comm.salesKtv?.stationName || comm.salesKtv?.techStation?.name || 'Khác';
        if (!matchesStation(sMain, sTech)) return false;
      }

      // 4. Lọc theo Ngày hoàn thành
      if (selectedCompletedDateFilter) {
        const cDate = comm.completedDate ? new Date(comm.completedDate).toLocaleDateString('sv-SE') : '';
        if (cDate !== selectedCompletedDateFilter) return false;
      }

      // 5. Lọc theo Sản phẩm
      if (selectedProductFilter && Array.isArray(comm.itemsDetail)) {
        const prodQ = selectedProductFilter.toLowerCase();
        const matchProd = comm.itemsDetail.some((it: any) =>
          (it.name && it.name.toLowerCase().includes(prodQ)) ||
          (it.sku && it.sku.toLowerCase().includes(prodQ))
        );
        if (!matchProd) return false;
      }

      // 6. Lọc theo ô tìm kiếm trong tab Hoa Hồng
      if (commissionSearchQuery) {
        const q = commissionSearchQuery.toLowerCase().trim();
        const orderCode = (comm.orderCode || '').toLowerCase();
        const customerName = (comm.customerName || '').toLowerCase();
        const customerPhone = (comm.customerPhone || '').toLowerCase();
        const ktvName = (comm.salesKtv?.fullName || '').toLowerCase();
        const ktvPhone = (comm.salesKtv?.phoneNumber || '').toLowerCase();
        const match =
          orderCode.includes(q) ||
          customerName.includes(q) ||
          customerPhone.includes(q) ||
          ktvName.includes(q) ||
          ktvPhone.includes(q);
        if (!match) return false;
      }

      // 7. Lọc theo ô tìm kiếm toàn cục (searchQuery trên header)
      if (searchQuery) {
        const q = searchQuery.toLowerCase().trim();
        const orderCode = (comm.orderCode || '').toLowerCase();
        const customerName = (comm.customerName || '').toLowerCase();
        const customerPhone = (comm.customerPhone || '').toLowerCase();
        const ktvName = (comm.salesKtv?.fullName || '').toLowerCase();
        const ktvPhone = (comm.salesKtv?.phoneNumber || '').toLowerCase();
        const match =
          orderCode.includes(q) ||
          customerName.includes(q) ||
          customerPhone.includes(q) ||
          ktvName.includes(q) ||
          ktvPhone.includes(q);
        if (!match) return false;
      }

      return true;
    });
  }, [
    commissionsData.commissions,
    selectedKtvsFilter,
    selectedCommissionKtvFilter,
    selectedStationsFilter,
    selectedCompletedDateFilter,
    selectedProductFilter,
    commissionSearchQuery,
    searchQuery
  ]);

  // Thống kê hoa hồng tương ứng theo dữ liệu đã lọc (đồng bộ cards với bảng)
  const filteredCommissionStats = useMemo(() => {
    const totalOrders = filteredCommissions.length;
    let totalPreVatRevenue = 0;
    let totalCalculatedCommission = 0;
    let totalFinalCommission = 0;
    let totalDeviceCommission = 0;
    let totalFilterCommission = 0;
    const ktvSet = new Set<string>();

    filteredCommissions.forEach((comm: any) => {
      const preVat = (comm.preVatDeviceRevenue || 0) + (comm.preVatFilterRevenue || 0);
      totalPreVatRevenue += preVat;
      totalCalculatedCommission += comm.calculatedCommission || 0;
      totalFinalCommission += (comm.finalCommission !== undefined && comm.finalCommission !== null) ? comm.finalCommission : (comm.calculatedCommission || 0);
      totalDeviceCommission += Math.max(0, (comm.deviceCommissionGross || comm.deviceCommissionPreLapDat || 0) - (comm.lapDatCostDeducted || 0));
      totalFilterCommission += (comm.filterCommissionGross || comm.filterCommission || 0);
      const kId = comm.salesKtv?.id || comm.salesKtvId;
      if (kId) ktvSet.add(kId);
    });

    return {
      totalOrders,
      totalPreVatRevenue: Math.round(totalPreVatRevenue),
      totalCalculatedCommission: Math.round(totalCalculatedCommission),
      totalFinalCommission: Math.round(totalFinalCommission),
      totalCommission: Math.round(totalFinalCommission),
      totalDeviceCommission: Math.round(totalDeviceCommission),
      totalFilterCommission: Math.round(totalFilterCommission),
      totalSalesKtvs: ktvSet.size
    };
  }, [filteredCommissions]);

  // Cấu hình các sheet Excel xuất tương ứng các tab trong Quản lý lương
  const EXPORT_SHEETS_CONFIG = useMemo(() => [
    { key: 'summary', sheetNum: 1, label: 'Sheet 1: Tổng Hợp Theo KTV', icon: '📊', count: `${filteredSalaries.length} KTV`, desc: 'Bảng thù lao tổng hợp' },
    { key: 'cases', sheetNum: 2, label: 'Sheet 2: Chi Tiết Tất Cả Ca Dịch Vụ', icon: '📋', count: `${filteredCases.length} ca`, desc: 'Chi tiết từng ca theo bộ lọc' },
    { key: 'rates', sheetNum: 3, label: 'Sheet 3: Ma Trận Đơn Giá KTV', icon: '⚙️', count: 'Theo cấu hình', desc: 'Đơn giá đang áp dụng theo cấu hình lương của tháng (nội bộ)', isInternal: true },
    { key: 'commissions', sheetNum: 4, label: 'Sheet 4: Hoa Hồng Bán Hàng', icon: '🏷️', count: `${filteredCommissions.length} đơn`, desc: 'Hoa hồng bán máy & lõi lọc' },
  ], [filteredSalaries.length, filteredCases.length, filteredCommissions.length]);

  const toggleExportSheet = (key: string) => {
    setSelectedExportSheets(prev => {
      if (prev.includes(key)) {
        return prev.filter(k => k !== key);
      } else {
        const order = ['summary', 'cases', 'rates', 'commissions'];
        const next = [...prev, key];
        return order.filter(k => next.includes(k));
      }
    });
  };

  // Floating Sticky Table Header Hook
  const {
    tableWrapperRef,
    tableRef,
    realTheadRef,
    isStickyHeaderVisible,
    stickyTopOffset,
    tableBounds,
    colWidths,
    tableScrollLeft,
    floatingHeaderTouchProps,
  } = useStickyTableHeader({
    dependencies: [viewMode, filteredSalaries.length, filteredCases.length],
  });

  // Kiểm tra xem có bất kỳ filter nào đang active
  const isAnyFilterActive = Boolean(
    selectedKtvsFilter.length > 0 ||
    selectedStationsFilter.length > 0 ||
    selectedWorkTypeFilter ||
    selectedServiceTypeFilter ||
    selectedProductFilter ||
    selectedCompletedDateFilter ||
    selectedDistancePresets.length > 0 ||
    searchQuery
  );

  // Xóa toàn bộ bộ lọc
  const resetAllFilters = () => {
    setSelectedKtvsFilter([]);
    setSelectedStationsFilter([]);
    setSelectedWorkTypeFilter('');
    setSelectedServiceTypeFilter('');
    setSelectedProductFilter('');
    setSelectedCompletedDateFilter('');
    setSelectedDistancePresets([]);
    setCustomDistanceMin('');
    setCustomDistanceMax('');
    setSearchQuery('');
    setKtvSearchQuery('');
    setWorkTypeSearchQuery('');
    setServiceTypeSearchQuery('');
    setProductSearchQuery('');
  };

  const formatMoney = (val: number | null | undefined) => {
    const num = typeof val === 'number' && !isNaN(val) ? val : (Number(val) || 0);
    return num.toLocaleString('vi-VN') + ' đ';
  };

  // Quick stats
  const totalCalculated = salaries.reduce((acc, curr) => acc + curr.calculatedCost, 0);
  const totalAdjusted = salaries.reduce((acc, curr) => acc + curr.adjustedCost, 0);
  const totalCasesCount = salaries.reduce((acc, curr) => acc + curr.casesCount, 0);
  const isMonthLocked = salaries.some(s => s.status === 'FINAL');

  const renderCostCell = (c: CaseDetail, fieldName: string, currentVal: number, bgClass: string = 'bg-blue-50/20') => {
    const isEditing = editingCostCell?.reportId === c.reportId && editingCostCell?.fieldName === fieldName;
    const canEdit = !isMonthLocked && isAdmin;
    const hasExplicitOverride = (c as any).customCosts && (c as any).customCosts[fieldName] !== undefined;

    if (isEditing) {
      return (
        <td className={`px-2 py-2 text-right ${bgClass}`}>
          <input
            type="text"
            className="w-20 text-right px-1.5 py-0.5 border border-blue-500 rounded focus:ring-1 focus:ring-blue-500 text-xs font-bold bg-white"
            value={editingCostValue}
            onChange={(e) => setEditingCostValue(e.target.value)}
            onBlur={() => saveCostCellChange(c.reportId, fieldName, editingCostValue)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveCostCellChange(c.reportId, fieldName, editingCostValue);
              else if (e.key === 'Escape') setEditingCostCell(null);
            }}
            autoFocus
          />
        </td>
      );
    }

    const displayVal = currentVal > 0 
      ? currentVal.toLocaleString('vi-VN') 
      : (hasExplicitOverride || (currentVal === 0 && fieldName.toLowerCase().includes(c.workType?.toLowerCase()?.replace(/\s+/g, '') || '')) ? '0' : '-');

    return (
      <td className={`px-3 py-2.5 text-right font-semibold text-gray-700 ${bgClass}`}>
        <div
          onClick={() => {
            if (canEdit) {
              setEditingCostCell({ reportId: c.reportId, fieldName });
              setEditingCostValue(currentVal ? currentVal.toLocaleString('vi-VN') : '0');
            }
          }}
          className={`px-1 py-0.5 rounded transition ${
            canEdit ? 'cursor-pointer hover:bg-blue-100 hover:text-blue-800 border border-dashed border-transparent hover:border-blue-300' : ''
          }`}
          title={canEdit ? `Nhấp để chỉnh sửa ${fieldName}` : ''}
        >
          {displayVal}
        </div>
      </td>
    );
  };

  return (
    <div className="p-4 lg:p-6 max-w-[1700px] mx-auto space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-[#1B3A6B] via-[#1E3A8A] to-[#2563EB] rounded-2xl p-6 text-white shadow-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full -mr-20 -mt-20 blur-2xl"></div>
        <div className="relative flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Calculator className="h-7 w-7 text-blue-200" />
              Quản lý Chi Phí & Thù Lao Ca Dịch Vụ
            </h1>
            <p className="text-blue-100 text-sm mt-1 max-w-[750px]">
              Tự động tính thù lao ca dịch vụ theo chuẩn thương hiệu Pure Vita / Truliva. Hỗ trợ xem tổng hợp KTV và bảng chi tiết từng ca dịch vụ.
            </p>
          </div>

          <div className="flex items-center gap-3 bg-white/10 p-2 rounded-xl border border-white/20 backdrop-blur-md self-start md:self-auto">
            <span className="text-xs font-semibold text-blue-200 uppercase tracking-wider pl-2">Kỳ tính thù lao</span>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="bg-white text-gray-900 font-semibold rounded-lg px-3 py-1.5 text-sm focus:outline-none border-0 ring-2 ring-blue-400 focus:ring-blue-500 cursor-pointer"
            >
              {months.map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Alert message */}
      {message && (
        <div className={`p-4 rounded-xl flex items-start gap-3 border shadow-sm ${
          message.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'
        }`}>
          <AlertCircle className={`h-5 w-5 mt-0.5 ${message.type === 'success' ? 'text-emerald-600' : 'text-rose-600'}`} />
          <span className="text-sm font-medium">{message.text}</span>
        </div>
      )}

      {/* Stats Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-gray-400 text-xs font-medium uppercase tracking-wider">Tổng số ca duyệt</span>
            <h3 className="text-2xl font-bold text-gray-800 mt-1">{totalCasesCount} ca</h3>
          </div>
          <div className="bg-blue-50 p-3 rounded-lg text-blue-600">
            <UserCheck className="h-6 w-6" />
          </div>
        </div>
        <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-gray-400 text-xs font-medium uppercase tracking-wider">Thù lao tính tự động</span>
            <h3 className="text-2xl font-bold text-gray-800 mt-1">{formatMoney(totalCalculated)}</h3>
          </div>
          <div className="bg-orange-50 p-3 rounded-lg text-orange-600">
            <TrendingUp className="h-6 w-6" />
          </div>
        </div>
        <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-gray-400 text-xs font-medium uppercase tracking-wider">Thực nhận sau điều chỉnh</span>
            <h3 className="text-2xl font-bold text-blue-800 mt-1">{formatMoney(totalAdjusted)}</h3>
          </div>
          <div className="bg-emerald-50 p-3 rounded-lg text-emerald-600">
            <CheckCircle className="h-6 w-6" />
          </div>
        </div>
        <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-gray-400 text-xs font-medium uppercase tracking-wider">Trạng thái bảng thù lao</span>
            <h3 className={`text-lg font-bold mt-1.5 flex items-center gap-1 ${isMonthLocked ? 'text-emerald-600' : 'text-amber-500'}`}>
              <Lock className="h-4 w-4" />
              {isMonthLocked ? 'Đã chốt & Khóa' : 'Nháp (Đang mở)'}
            </h3>
          </div>
          <div className={`p-3 rounded-lg ${isMonthLocked ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'}`}>
            <Lock className="h-6 w-6" />
          </div>
        </div>
      </div>

      {/* Mode Switcher Tabs & Action Bar */}
      <div className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm space-y-4">
        
        {/* Top bar: Mode Tabs + Action buttons */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-gray-100 pb-3">
          
          {/* Mode Switcher Tabs */}
          <div className="flex items-center bg-gray-100 p-1 rounded-xl w-fit">
            <button
              onClick={() => setViewMode('summary')}
              className={`px-4 py-2 rounded-lg text-xs font-bold transition flex items-center gap-2 cursor-pointer ${
                viewMode === 'summary' 
                  ? 'bg-white text-[#1B3A6B] shadow-sm' 
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Layers className="h-4 w-4" />
              <span>📊 Tổng Hợp Theo KTV ({filteredSalaries.length})</span>
            </button>

            <button
              onClick={() => setViewMode('detail')}
              className={`px-4 py-2 rounded-lg text-xs font-bold transition flex items-center gap-2 cursor-pointer ${
                viewMode === 'detail' 
                  ? 'bg-white text-[#1B3A6B] shadow-sm' 
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <ListFilter className="h-4 w-4" />
              <span>📋 Chi Tiết Tất Cả Ca Dịch Vụ ({filteredCases.length})</span>
            </button>

            {isAdmin && (
              <button
                onClick={() => setViewMode('rates')}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition flex items-center gap-2 cursor-pointer ${
                  viewMode === 'rates' 
                    ? 'bg-white text-[#1B3A6B] shadow-sm' 
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Sliders className="h-4 w-4 text-[#00A3FF]" />
                <span>⚙️ Cấu Hình Lương</span>
              </button>
            )}

            <button
              onClick={() => {
                setViewMode('commissions');
                if (commissionsData.commissions.length === 0) fetchCommissions();
              }}
              className={`px-4 py-2 rounded-lg text-xs font-bold transition flex items-center gap-2 cursor-pointer ${
                viewMode === 'commissions' 
                  ? 'bg-white text-emerald-800 shadow-sm' 
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Package className="h-4 w-4 text-emerald-600" />
              <span>🏷️ Hoa Hồng Bán Hàng ({filteredCommissions.length !== commissionsData.commissions.length ? `${filteredCommissions.length}/${commissionsData.commissions.length}` : commissionsData.commissions.length})</span>
            </button>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => fetchSalaries()}
              disabled={loading}
              className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium rounded-lg text-xs flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Tính lại
            </button>
            
            {/* Split / Dropdown Excel Export Button (Mặc định: Tất cả trừ Ma trận đơn giá, cho phép chọn 1, 2, 3 hay 4 sheet) */}
            {canExportSalary && (
            <div className="relative inline-flex items-center shadow-sm rounded-lg" ref={exportDropdownRef}>
              <button
                type="button"
                onClick={() => handleExportExcel(selectedExportSheets)}
                disabled={exporting || (salaries.length === 0 && commissionsData.commissions.length === 0) || selectedExportSheets.length === 0}
                className="px-3.5 py-2 bg-[#107C41] hover:bg-[#0E6C38] text-white font-medium rounded-l-lg text-xs flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer border-r border-[#0c5c30]"
                title={`Tải ${selectedExportSheets.length} sheet Excel đã chọn theo bộ lọc hiện tại`}
              >
                <FileSpreadsheet className="h-4 w-4" />
                <span>
                  {exporting 
                    ? 'Đang xuất...' 
                    : selectedExportSheets.length === 3 && !selectedExportSheets.includes('rates')
                      ? 'Xuất Excel (3 Sheet chuẩn)'
                      : `Xuất Excel (${selectedExportSheets.length} Sheet)`}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setIsExportDropdownOpen(!isExportDropdownOpen)}
                disabled={exporting}
                className="px-2 py-2 bg-[#107C41] hover:bg-[#0E6C38] text-white rounded-r-lg text-xs flex items-center justify-center transition disabled:opacity-50 cursor-pointer"
                title="Tùy chọn tích chọn các sheet cần xuất"
              >
                <ChevronDown className={`h-4 w-4 transition-transform ${isExportDropdownOpen ? 'rotate-180' : ''}`} />
              </button>

              {/* Dropdown Menu Tùy Chọn Từng Sheet */}
              {isExportDropdownOpen && (
                <div className="absolute right-0 top-full mt-1.5 w-88 bg-white border border-gray-200 rounded-xl shadow-2xl z-50 p-3 text-xs space-y-2.5 animate-in fade-in zoom-in-95 duration-150">
                  <div className="pb-2 border-b border-gray-100 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-gray-800 flex items-center gap-1.5">
                        <FileSpreadsheet className="h-4 w-4 text-[#107C41]" />
                        <span>Tùy chọn các Sheet xuất Excel</span>
                      </div>
                      <div className="text-[10px] text-gray-400 mt-0.5">
                        Tích chọn sheet muốn xuất (1, 2, 3 hoặc cả 4)
                      </div>
                    </div>
                    <span className="text-[10px] text-blue-700 bg-blue-50 px-2 py-0.5 rounded font-semibold border border-blue-100">
                      Áp dụng bộ lọc
                    </span>
                  </div>

                  {/* Preset Buttons */}
                  <div className="flex items-center gap-1.5 bg-gray-50 p-1.5 rounded-lg border border-gray-100">
                    <button
                      type="button"
                      onClick={() => setSelectedExportSheets(['summary', 'cases', 'commissions'])}
                      className={`flex-1 py-1 px-1.5 rounded text-[11px] font-semibold transition cursor-pointer text-center ${
                        selectedExportSheets.length === 3 && !selectedExportSheets.includes('rates')
                          ? 'bg-white text-emerald-800 shadow-xs border border-emerald-200'
                          : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                      }`}
                      title="Mặc định: Tổng hợp KTV, Chi tiết ca, Hoa hồng (loại trừ Ma trận đơn giá)"
                    >
                      🎯 3 Sheet chuẩn
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedExportSheets(['summary', 'cases', 'rates', 'commissions'])}
                      className={`flex-1 py-1 px-1.5 rounded text-[11px] font-semibold transition cursor-pointer text-center ${
                        selectedExportSheets.length === 4
                          ? 'bg-white text-blue-800 shadow-xs border border-blue-200'
                          : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                      }`}
                      title="Chọn tất cả 4 sheet bao gồm cả Ma trận đơn giá"
                    >
                      📗 Tất cả 4 sheet
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedExportSheets([viewMode === 'detail' ? 'cases' : viewMode])}
                      className={`flex-1 py-1 px-1.5 rounded text-[11px] font-semibold transition cursor-pointer text-center ${
                        selectedExportSheets.length === 1 && selectedExportSheets.includes(viewMode === 'detail' ? 'cases' : viewMode)
                          ? 'bg-white text-indigo-800 shadow-xs border border-indigo-200'
                          : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                      }`}
                      title="Chỉ chọn tab đang xem trên màn hình"
                    >
                      📄 Tab đang xem
                    </button>
                  </div>

                  {/* Checklist of sheets */}
                  <div className="space-y-1 py-1">
                    {EXPORT_SHEETS_CONFIG.map(item => {
                      const isChecked = selectedExportSheets.includes(item.key);
                      return (
                        <div
                          key={item.key}
                          onClick={() => toggleExportSheet(item.key)}
                          className={`w-full text-left px-2.5 py-2 rounded-lg border transition flex items-center justify-between gap-2.5 cursor-pointer select-none ${
                            isChecked
                              ? 'bg-emerald-50/70 border-emerald-200 text-gray-900'
                              : 'bg-white border-gray-150 hover:bg-gray-50 text-gray-500'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => {}} // Controlled by row click
                              className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer h-4 w-4"
                            />
                            <span className="text-base flex-shrink-0">{item.icon}</span>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold flex items-center gap-1.5 flex-wrap">
                                <span className={isChecked ? 'text-gray-900 font-bold' : 'text-gray-600'}>
                                  {item.label}
                                </span>
                                {item.isInternal && (
                                  <span className="text-[9px] bg-amber-100 text-amber-800 px-1.5 py-0.2 rounded font-medium">
                                    Nội bộ
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-gray-400 truncate">
                                {item.desc} • <strong className="text-gray-500">{item.count}</strong>
                              </div>
                            </div>
                          </div>

                          {/* Quick single sheet export icon */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleExportExcel(item.key);
                            }}
                            className="p-1 hover:bg-gray-200/80 rounded-md text-gray-400 hover:text-emerald-700 transition cursor-pointer flex-shrink-0"
                            title={`Tải ngay riêng ${item.label}`}
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* Action button inside dropdown */}
                  <div className="pt-2 border-t border-gray-100">
                    <button
                      type="button"
                      onClick={() => handleExportExcel(selectedExportSheets)}
                      disabled={exporting || selectedExportSheets.length === 0}
                      className="w-full py-2 px-3 bg-[#107C41] hover:bg-[#0E6C38] text-white font-bold rounded-lg text-xs flex items-center justify-center gap-2 transition disabled:opacity-50 shadow-sm cursor-pointer"
                    >
                      <Download className="h-4 w-4" />
                      <span>
                        {exporting 
                          ? 'Đang tạo file Excel...' 
                          : selectedExportSheets.length === 0 
                            ? 'Vui lòng chọn ít nhất 1 sheet' 
                            : `Tải File Excel (${selectedExportSheets.length} Sheet đã chọn)`}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
            )}

            {isAdmin && !isMonthLocked && (
              <>
                <button
                  onClick={handleSaveDraft}
                  disabled={saving || salaries.length === 0}
                  className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white font-medium rounded-lg text-xs flex items-center gap-1.5 transition disabled:opacity-50 shadow-sm cursor-pointer"
                >
                  <Save className="h-4 w-4" />
                  {saving ? 'Đang lưu...' : 'Lưu nháp'}
                </button>
                
                {canLockSalary && (
                <button
                  onClick={handleLockSalary}
                  disabled={loading || salaries.length === 0}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-medium rounded-lg text-xs flex items-center gap-1.5 transition disabled:opacity-50 shadow-sm cursor-pointer"
                >
                  <Lock className="h-4 w-4" />
                  Chốt thù lao
                </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Multi-Filter Bar (8 Cột Lọc 2 Hàng x 4 Cột & Dynamic Facets) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
          
          {/* 1. Lọc theo KTV */}
          <div className="relative" ref={ktvDropdownRef}>
            <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
              Kỹ thuật viên {selectedKtvsFilter.length > 0 && selectedKtvsFilter.length !== availableKtvs.length && `(${selectedKtvsFilter.length}/${availableKtvs.length})`}
            </label>
            <button
              type="button"
              onClick={() => setIsKtvDropdownOpen(!isKtvDropdownOpen)}
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white flex items-center justify-between gap-2 shadow-sm text-gray-800 cursor-pointer hover:border-gray-300"
            >
              <div className="flex items-center gap-1.5 truncate">
                <UserCheck className="h-3.5 w-3.5 text-blue-600 flex-shrink-0" />
                <span className="truncate">
                  {selectedKtvsFilter.length === 0 || selectedKtvsFilter.length === availableKtvs.length
                    ? (selectedStationsFilter.length > 0 ? `Tất cả KTV thuộc trạm (${availableKtvs.length})` : `Tất cả KTV có ca (${availableKtvs.length})`)
                    : `Đã chọn ${selectedKtvsFilter.length} KTV`}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {selectedKtvsFilter.length > 0 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedKtvsFilter([]);
                    }}
                    className="p-0.5 hover:bg-gray-200 rounded-full text-gray-400 hover:text-gray-600 cursor-pointer"
                    title="Bỏ chọn tất cả"
                  >
                    <X className="h-3 w-3" />
                  </span>
                )}
                <ChevronDown className={`h-3.5 w-3.5 text-gray-400 transition-transform ${isKtvDropdownOpen ? 'rotate-180' : ''}`} />
              </div>
            </button>

            {/* KTV Multi-Select Dropdown Panel */}
            {isKtvDropdownOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-80 bg-white border border-gray-200 rounded-xl shadow-2xl z-50 p-3 text-xs space-y-2 max-h-80 overflow-y-auto">
                {/* Header Select All / Deselect All */}
                <div className="flex items-center justify-between pb-2 border-b border-gray-100 font-bold text-gray-700">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-blue-900">
                    <input
                      type="checkbox"
                      checked={availableKtvs.length > 0 && availableKtvs.every(s => selectedKtvsFilter.includes(s.userId))}
                      ref={(el) => {
                        if (el) {
                          const count = availableKtvs.filter(s => selectedKtvsFilter.includes(s.userId)).length;
                          el.indeterminate = count > 0 && count < availableKtvs.length;
                        }
                      }}
                      onChange={toggleAllKtvs}
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer h-3.5 w-3.5"
                    />
                    <span>{selectedStationsFilter.length > 0 ? 'Tất cả KTV thuộc trạm' : 'Tất cả KTV phù hợp'} ({availableKtvs.length})</span>
                  </label>
                  <div className="flex items-center gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSelectedKtvsFilter(availableKtvs.map(s => s.userId))}
                      className="text-blue-600 hover:underline font-semibold cursor-pointer"
                    >
                      Chọn hết
                    </button>
                    <span className="text-gray-300">|</span>
                    <button
                      type="button"
                      onClick={() => setSelectedKtvsFilter([])}
                      className="text-gray-500 hover:underline cursor-pointer"
                    >
                      Bỏ chọn
                    </button>
                  </div>
                </div>

                {/* Quick Search inside KTV Dropdown */}
                {availableKtvs.length > 5 && (
                  <div className="relative my-1">
                    <Search className="h-3 w-3 text-gray-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      placeholder="Tìm theo tên KTV, SĐT..."
                      value={ktvSearchQuery}
                      onChange={(e) => setKtvSearchQuery(e.target.value)}
                      className="w-full pl-7 pr-2 py-1 bg-gray-50 border border-gray-200 rounded-md text-[11px] focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                )}

                {/* KTV Items List */}
                <div className="space-y-1 pt-1">
                  {filteredKtvsInDropdown.length === 0 ? (
                    <div className="text-center py-3 text-gray-400 italic text-[11px]">
                      Không tìm thấy KTV phù hợp
                    </div>
                  ) : (
                    filteredKtvsInDropdown.map((s) => {
                      const isSelected = selectedKtvsFilter.includes(s.userId);
                      return (
                        <label
                          key={s.userId}
                          className={`flex items-center justify-between px-2 py-1.5 rounded-lg border transition cursor-pointer ${
                            isSelected 
                              ? 'bg-blue-50/70 border-blue-200 text-blue-950 font-medium' 
                              : 'border-transparent hover:bg-gray-50 text-gray-700'
                          }`}
                        >
                          <div className="flex items-center gap-2 truncate">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleKtv(s.userId)}
                              className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer h-3.5 w-3.5 flex-shrink-0"
                            />
                            <span className="truncate">{s.fullName} ({s.phoneNumber})</span>
                          </div>
                          <span className="text-[11px] font-semibold text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded-full flex-shrink-0">
                            {s.availableCasesCount !== undefined ? s.availableCasesCount : s.casesCount} ca
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 2. Lọc theo Trạm (Cây Phân Cấp) */}
          <div className="relative" ref={stationDropdownRef}>
            <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
              Trạm quản lý {selectedStationsFilter.length > 0 && `(${selectedStationsFilter.length} trạm)`}
            </label>
            <button
              type="button"
              onClick={() => setIsStationDropdownOpen(!isStationDropdownOpen)}
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white flex items-center justify-between gap-2 shadow-sm text-gray-800 cursor-pointer hover:border-gray-300"
            >
              <div className="flex items-center gap-1.5 truncate">
                <Building2 className="h-3.5 w-3.5 text-blue-600 flex-shrink-0" />
                <span className="truncate">
                  {selectedStationsFilter.length === 0
                    ? 'Tất cả Trạm'
                    : `Đã chọn ${selectedStationsFilter.length} trạm`}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {selectedStationsFilter.length > 0 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedStationsFilter([]);
                    }}
                    className="p-0.5 hover:bg-gray-200 rounded-full text-gray-400 hover:text-gray-600 cursor-pointer"
                    title="Xóa lọc trạm"
                  >
                    <X className="h-3 w-3" />
                  </span>
                )}
                <ChevronDown className={`h-3.5 w-3.5 text-gray-400 transition-transform ${isStationDropdownOpen ? 'rotate-180' : ''}`} />
              </div>
            </button>

            {/* Tree Multi-Select Panel */}
            {isStationDropdownOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-80 bg-white border border-gray-200 rounded-xl shadow-2xl z-50 p-3 text-xs space-y-2 max-h-80 overflow-y-auto">
                <div className="flex items-center justify-between pb-2 border-b border-gray-100 font-bold text-gray-700">
                  <span className="text-blue-900">🏢 Cây quản lý trạm</span>
                  <button
                    type="button"
                    onClick={() => setSelectedStationsFilter([])}
                    className="text-[11px] text-gray-500 hover:underline cursor-pointer"
                  >
                    Bỏ chọn tất cả
                  </button>
                </div>

                <div className="space-y-2">
                  {availableStationTree.map((group) => {
                    const groupKeys = group.stations.map(s => s.key);
                    const isGroupAllSelected = groupKeys.length > 0 && groupKeys.every(k => selectedStationsFilter.includes(k));
                    const isGroupSomeSelected = groupKeys.some(k => selectedStationsFilter.includes(k)) && !isGroupAllSelected;

                    return (
                      <div key={group.mainStationName} className="border border-gray-100 rounded-lg p-2 bg-gray-50/50 space-y-1.5">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isGroupAllSelected}
                            ref={(el) => {
                              if (el) el.indeterminate = isGroupSomeSelected;
                            }}
                            onChange={() => toggleMainStationGroup(groupKeys)}
                            className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer h-3.5 w-3.5"
                          />
                          <span className="truncate flex-1 text-[11px] font-extrabold text-[#1B3A6B]">
                            🏢 {group.mainStationName}
                          </span>
                        </div>
                        <div className="pl-4 space-y-0.5">
                          {group.stations.map((st) => {
                            const isChecked = selectedStationsFilter.includes(st.key);
                            return (
                              <label
                                key={st.key}
                                className={`flex items-center gap-2 px-2 py-1 rounded-md text-xs transition cursor-pointer hover:bg-white ${
                                  isChecked ? 'bg-cyan-50/80 font-bold text-cyan-900' : 'text-gray-700 font-medium'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggleStation(st.key)}
                                  className="rounded border-gray-300 text-cyan-600 focus:ring-cyan-500 cursor-pointer h-3.5 w-3.5"
                                />
                                <span className="truncate text-[11px] flex-1">
                                  📍 {st.name}
                                </span>
                                <span className="text-[10px] font-semibold text-gray-500 bg-gray-100 px-1.5 py-0.2 rounded-full flex-shrink-0">
                                  {st.count} {viewMode === 'commissions' ? 'đơn' : 'ca'}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 3. Lọc theo Loại công việc (Searchable Dropdown + Faceted Count) */}
          <div className="relative" ref={workTypeDropdownRef}>
            <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
              Loại công việc {selectedWorkTypeFilter && '(Đang lọc)'}
            </label>
            <button
              type="button"
              onClick={() => setIsWorkTypeDropdownOpen(!isWorkTypeDropdownOpen)}
              className={`w-full px-3 py-2 border rounded-lg text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 flex items-center justify-between gap-2 shadow-sm cursor-pointer transition ${
                selectedWorkTypeFilter
                  ? 'bg-indigo-50/80 border-indigo-300 text-indigo-950 font-bold'
                  : 'bg-white border-gray-200 text-gray-800 hover:border-gray-300'
              }`}
            >
              <div className="flex items-center gap-1.5 truncate">
                <Briefcase className={`h-3.5 w-3.5 flex-shrink-0 ${selectedWorkTypeFilter ? 'text-indigo-600' : 'text-blue-600'}`} />
                <span className="truncate">
                  {selectedWorkTypeFilter || `Tất cả loại công việc (${availableWorkTypes.length})`}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {selectedWorkTypeFilter && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedWorkTypeFilter('');
                    }}
                    className="p-0.5 hover:bg-indigo-200 rounded-full text-indigo-600 cursor-pointer"
                    title="Xóa lọc loại công việc"
                  >
                    <X className="h-3 w-3" />
                  </span>
                )}
                <ChevronDown className={`h-3.5 w-3.5 text-gray-400 transition-transform ${isWorkTypeDropdownOpen ? 'rotate-180' : ''}`} />
              </div>
            </button>

            {isWorkTypeDropdownOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-72 bg-white border border-gray-200 rounded-xl shadow-2xl z-50 p-2.5 text-xs space-y-2 max-h-72 overflow-y-auto">
                {availableWorkTypes.length > 4 && (
                  <div className="relative">
                    <Search className="h-3 w-3 text-gray-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      placeholder="Tìm loại công việc..."
                      value={workTypeSearchQuery}
                      onChange={(e) => setWorkTypeSearchQuery(e.target.value)}
                      className="w-full pl-7 pr-2 py-1 bg-gray-50 border border-gray-200 rounded-md text-[11px] focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                )}

                <div className="space-y-0.5">
                  <div
                    onClick={() => {
                      setSelectedWorkTypeFilter('');
                      setIsWorkTypeDropdownOpen(false);
                    }}
                    className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between cursor-pointer transition ${
                      !selectedWorkTypeFilter ? 'bg-blue-50 text-blue-900 font-bold' : 'hover:bg-gray-50 text-gray-700'
                    }`}
                  >
                    <span>Tất cả loại công việc</span>
                    <span className="text-[10px] text-gray-400">({availableWorkTypes.reduce((a, b) => a + b.count, 0)} ca)</span>
                  </div>

                  {filteredWorkTypesInDropdown.length === 0 ? (
                    <div className="text-center py-2 text-gray-400 italic text-[11px]">
                      Không có loại công việc phù hợp
                    </div>
                  ) : (
                    filteredWorkTypesInDropdown.map(w => {
                      const isSel = selectedWorkTypeFilter.toLowerCase() === w.name.toLowerCase();
                      return (
                        <div
                          key={w.name}
                          onClick={() => {
                            setSelectedWorkTypeFilter(isSel ? '' : w.name);
                            setIsWorkTypeDropdownOpen(false);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between cursor-pointer transition ${
                            isSel ? 'bg-indigo-50 text-indigo-900 font-bold' : 'hover:bg-gray-50 text-gray-700'
                          }`}
                        >
                          <span className="truncate">{w.name}</span>
                          <span className="text-[10px] font-semibold text-gray-500 bg-gray-100 px-1.5 py-0.2 rounded-full flex-shrink-0 ml-1">
                            {w.count} ca
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 4. Lọc theo Loại dịch vụ (Searchable Dropdown + Faceted Count) */}
          <div className="relative" ref={serviceTypeDropdownRef}>
            <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
              Loại dịch vụ {selectedServiceTypeFilter && '(Đang lọc)'}
            </label>
            <button
              type="button"
              onClick={() => setIsServiceTypeDropdownOpen(!isServiceTypeDropdownOpen)}
              className={`w-full px-3 py-2 border rounded-lg text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 flex items-center justify-between gap-2 shadow-sm cursor-pointer transition ${
                selectedServiceTypeFilter
                  ? 'bg-purple-50/80 border-purple-300 text-purple-950 font-bold'
                  : 'bg-white border-gray-200 text-gray-800 hover:border-gray-300'
              }`}
            >
              <div className="flex items-center gap-1.5 truncate">
                <Layers className={`h-3.5 w-3.5 flex-shrink-0 ${selectedServiceTypeFilter ? 'text-purple-600' : 'text-blue-600'}`} />
                <span className="truncate">
                  {selectedServiceTypeFilter || `Tất cả loại dịch vụ (${availableServiceTypes.length})`}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {selectedServiceTypeFilter && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedServiceTypeFilter('');
                    }}
                    className="p-0.5 hover:bg-purple-200 rounded-full text-purple-600 cursor-pointer"
                    title="Xóa lọc loại dịch vụ"
                  >
                    <X className="h-3 w-3" />
                  </span>
                )}
                <ChevronDown className={`h-3.5 w-3.5 text-gray-400 transition-transform ${isServiceTypeDropdownOpen ? 'rotate-180' : ''}`} />
              </div>
            </button>

            {isServiceTypeDropdownOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-72 bg-white border border-gray-200 rounded-xl shadow-2xl z-50 p-2.5 text-xs space-y-2 max-h-72 overflow-y-auto">
                {availableServiceTypes.length > 4 && (
                  <div className="relative">
                    <Search className="h-3 w-3 text-gray-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      placeholder="Tìm loại dịch vụ..."
                      value={serviceTypeSearchQuery}
                      onChange={(e) => setServiceTypeSearchQuery(e.target.value)}
                      className="w-full pl-7 pr-2 py-1 bg-gray-50 border border-gray-200 rounded-md text-[11px] focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                )}

                <div className="space-y-0.5">
                  <div
                    onClick={() => {
                      setSelectedServiceTypeFilter('');
                      setIsServiceTypeDropdownOpen(false);
                    }}
                    className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between cursor-pointer transition ${
                      !selectedServiceTypeFilter ? 'bg-blue-50 text-blue-900 font-bold' : 'hover:bg-gray-50 text-gray-700'
                    }`}
                  >
                    <span>Tất cả loại dịch vụ</span>
                    <span className="text-[10px] text-gray-400">({availableServiceTypes.reduce((a, b) => a + b.count, 0)} ca)</span>
                  </div>

                  {filteredServiceTypesInDropdown.length === 0 ? (
                    <div className="text-center py-2 text-gray-400 italic text-[11px]">
                      Không có loại dịch vụ phù hợp
                    </div>
                  ) : (
                    filteredServiceTypesInDropdown.map(st => {
                      const isSel = selectedServiceTypeFilter.toLowerCase() === st.name.toLowerCase();
                      return (
                        <div
                          key={st.name}
                          onClick={() => {
                            setSelectedServiceTypeFilter(isSel ? '' : st.name);
                            setIsServiceTypeDropdownOpen(false);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between cursor-pointer transition ${
                            isSel ? 'bg-purple-50 text-purple-900 font-bold' : 'hover:bg-gray-50 text-gray-700'
                          }`}
                        >
                          <span className="truncate">{st.name}</span>
                          <span className="text-[10px] font-semibold text-gray-500 bg-gray-100 px-1.5 py-0.2 rounded-full flex-shrink-0 ml-1">
                            {st.count} ca
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 5. Lọc theo Sản phẩm (Searchable Dropdown + Faceted Count) */}
          <div className="relative" ref={productDropdownRef}>
            <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
              Sản phẩm {selectedProductFilter && '(Đang lọc)'}
            </label>
            <button
              type="button"
              onClick={() => setIsProductDropdownOpen(!isProductDropdownOpen)}
              className={`w-full px-3 py-2 border rounded-lg text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 flex items-center justify-between gap-2 shadow-sm cursor-pointer transition ${
                selectedProductFilter
                  ? 'bg-emerald-50/80 border-emerald-300 text-emerald-950 font-bold'
                  : 'bg-white border-gray-200 text-gray-800 hover:border-gray-300'
              }`}
            >
              <div className="flex items-center gap-1.5 truncate">
                <Package className={`h-3.5 w-3.5 flex-shrink-0 ${selectedProductFilter ? 'text-emerald-600' : 'text-blue-600'}`} />
                <span className="truncate">
                  {selectedProductFilter || `Tất cả sản phẩm (${availableProducts.length})`}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {selectedProductFilter && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedProductFilter('');
                    }}
                    className="p-0.5 hover:bg-emerald-200 rounded-full text-emerald-600 cursor-pointer"
                    title="Xóa lọc sản phẩm"
                  >
                    <X className="h-3 w-3" />
                  </span>
                )}
                <ChevronDown className={`h-3.5 w-3.5 text-gray-400 transition-transform ${isProductDropdownOpen ? 'rotate-180' : ''}`} />
              </div>
            </button>

            {isProductDropdownOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-80 bg-white border border-gray-200 rounded-xl shadow-2xl z-50 p-2.5 text-xs space-y-2 max-h-72 overflow-y-auto">
                <div className="relative">
                  <Search className="h-3 w-3 text-gray-400 absolute left-2.5 top-2" />
                  <input
                    type="text"
                    placeholder="Tìm tên sản phẩm..."
                    value={productSearchQuery}
                    onChange={(e) => setProductSearchQuery(e.target.value)}
                    className="w-full pl-7 pr-2 py-1 bg-gray-50 border border-gray-200 rounded-md text-[11px] focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>

                <div className="space-y-0.5">
                  <div
                    onClick={() => {
                      setSelectedProductFilter('');
                      setIsProductDropdownOpen(false);
                    }}
                    className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between cursor-pointer transition ${
                      !selectedProductFilter ? 'bg-blue-50 text-blue-900 font-bold' : 'hover:bg-gray-50 text-gray-700'
                    }`}
                  >
                    <span>Tất cả sản phẩm</span>
                    <span className="text-[10px] text-gray-400">({availableProducts.reduce((a, b) => a + b.count, 0)} ca)</span>
                  </div>

                  {filteredProductsInDropdown.length === 0 ? (
                    <div className="text-center py-2 text-gray-400 italic text-[11px]">
                      Không có sản phẩm phù hợp
                    </div>
                  ) : (
                    filteredProductsInDropdown.map(prod => {
                      const isSel = selectedProductFilter.toLowerCase() === prod.name.toLowerCase();
                      return (
                        <div
                          key={prod.name}
                          onClick={() => {
                            setSelectedProductFilter(isSel ? '' : prod.name);
                            setIsProductDropdownOpen(false);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between cursor-pointer transition ${
                            isSel ? 'bg-emerald-50 text-emerald-900 font-bold' : 'hover:bg-gray-50 text-gray-700'
                          }`}
                        >
                          <span className="truncate flex-1 pr-2" title={prod.name}>{prod.name}</span>
                          <span className="text-[10px] font-semibold text-gray-500 bg-gray-100 px-1.5 py-0.2 rounded-full flex-shrink-0">
                            {prod.count} ca
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 6. Lọc theo Khoảng cách di chuyển */}
          <div className="relative" ref={distanceDropdownRef}>
            <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
              KC di chuyển {selectedDistancePresets.length > 0 && '(Đang lọc)'}
            </label>
            <button
              type="button"
              onClick={() => setIsDistanceDropdownOpen(!isDistanceDropdownOpen)}
              className={`w-full px-3 py-2 border rounded-lg text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 flex items-center justify-between gap-2 shadow-sm cursor-pointer transition ${
                selectedDistancePresets.length > 0
                  ? 'bg-amber-50/80 border-amber-300 text-amber-900 font-bold'
                  : 'bg-white border-gray-200 text-gray-800 hover:border-gray-300'
              }`}
            >
              <div className="flex items-center gap-1.5 truncate">
                <Navigation className={`h-3.5 w-3.5 flex-shrink-0 ${selectedDistancePresets.length > 0 ? 'text-amber-600' : 'text-blue-600'}`} />
                <span className="truncate">{getDistanceFilterLabel()}</span>
              </div>
              <div className="flex items-center gap-1">
                {selectedDistancePresets.length > 0 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedDistancePresets([]);
                      setCustomDistanceMin('');
                      setCustomDistanceMax('');
                    }}
                    className="p-0.5 hover:bg-amber-200 rounded-full text-amber-600 cursor-pointer"
                    title="Xóa lọc khoảng cách"
                  >
                    <X className="h-3 w-3" />
                  </span>
                )}
                <ChevronDown className={`h-3.5 w-3.5 text-gray-400 transition-transform ${isDistanceDropdownOpen ? 'rotate-180' : ''}`} />
              </div>
            </button>

            {/* Distance Dropdown Panel */}
            {isDistanceDropdownOpen && (
              <div className="absolute left-0 sm:right-0 sm:left-auto top-full mt-1.5 w-84 bg-white border border-gray-200 rounded-xl shadow-2xl z-50 p-3 text-xs space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-gray-100 font-bold text-gray-800">
                  <span className="flex items-center gap-1.5 text-blue-900">
                    <Navigation className="h-3.5 w-3.5 text-blue-600" />
                    Lọc theo khoảng cách di chuyển
                  </span>
                  {selectedDistancePresets.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDistancePresets([]);
                        setCustomDistanceMin('');
                        setCustomDistanceMax('');
                      }}
                      className="text-[11px] text-red-500 hover:underline font-medium cursor-pointer"
                    >
                      Bỏ chọn hết
                    </button>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label
                    className={`flex items-start gap-2.5 p-2 rounded-lg border transition cursor-pointer ${
                      selectedDistancePresets.includes('>20')
                        ? 'bg-blue-50/90 border-blue-300 text-blue-950 shadow-sm'
                        : 'bg-white border-gray-100 hover:bg-gray-50 text-gray-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedDistancePresets.includes('>20')}
                      onChange={() => toggleDistancePreset('>20')}
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer h-4 w-4 mt-0.5 flex-shrink-0"
                    />
                    <div className="flex-1">
                      <div className="font-bold flex items-center gap-1 text-xs">
                        <span>⚡ {'>'} 20 km</span>
                        <span className="text-[10px] bg-blue-100 text-blue-800 font-semibold px-1.5 py-0.2 rounded">Tiêu chuẩn</span>
                      </div>
                      <div className="text-[10px] text-gray-500 mt-0.5">
                        Bảo hành, Giao hàng, Lắp đặt, Giao lắp
                      </div>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-2.5 p-2 rounded-lg border transition cursor-pointer ${
                      selectedDistancePresets.includes('>50')
                        ? 'bg-amber-50/90 border-amber-300 text-amber-950 shadow-sm'
                        : 'bg-white border-gray-100 hover:bg-gray-50 text-gray-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedDistancePresets.includes('>50')}
                      onChange={() => toggleDistancePreset('>50')}
                      className="rounded border-gray-300 text-amber-600 focus:ring-amber-500 cursor-pointer h-4 w-4 mt-0.5 flex-shrink-0"
                    />
                    <div className="flex-1">
                      <div className="font-bold flex items-center gap-1 text-xs">
                        <span>⚡ {'>'} 50 km</span>
                        <span className="text-[10px] bg-amber-100 text-amber-800 font-semibold px-1.5 py-0.2 rounded">Thay lọc / Sửa chữa</span>
                      </div>
                      <div className="text-[10px] text-gray-500 mt-0.5">
                        Thay lõi, bảo dưỡng, sửa chữa máy
                      </div>
                    </div>
                  </label>
                </div>

                {/* Nhóm 2: Các mốc khoảng cách cụ thể */}
                <div className="space-y-1.5 pt-1 border-t border-gray-100">
                  <span className="text-[10px] font-extrabold text-gray-500 uppercase tracking-wider block">
                    Phân loại & Mốc khoảng cách
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {[
                      { id: 'has_fee', label: 'Có tính phí KC (> 0đ)' },
                      { id: 'no_fee', label: 'Không tính phí (0đ)' },
                      { id: '0', label: '0 km (Nội thành)' },
                      { id: '1-20', label: '1 - 20 km' },
                      { id: '21-50', label: '21 - 50 km' },
                      { id: '>50_all', label: '> 50 km' }
                    ].map(item => {
                      const isChecked = selectedDistancePresets.includes(item.id);
                      return (
                        <label
                          key={item.id}
                          className={`flex items-center gap-2 p-1.5 rounded-md border text-[11px] transition cursor-pointer ${
                            isChecked
                              ? 'bg-blue-50/80 border-blue-200 text-blue-900 font-semibold'
                              : 'border-gray-100 hover:bg-gray-50 text-gray-700'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleDistancePreset(item.id)}
                            className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer h-3.5 w-3.5"
                          />
                          <span>{item.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Nhóm 3: Tùy chỉnh khoảng cách linh hoạt */}
                <div className="space-y-2 pt-1 border-t border-gray-100 bg-gray-50/70 p-2.5 rounded-lg border">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-extrabold text-gray-700 uppercase tracking-wider flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedDistancePresets.includes('custom')}
                        onChange={() => toggleDistancePreset('custom')}
                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer h-3.5 w-3.5"
                      />
                      <span>Tùy chỉnh số km</span>
                    </label>
                    <span className="text-[10px] text-gray-400">VD: &gt; 21 km</span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    <select
                      value={customDistanceOp}
                      onChange={(e) => {
                        setCustomDistanceOp(e.target.value as any);
                        if (!selectedDistancePresets.includes('custom')) {
                          setSelectedDistancePresets(prev => [...prev, 'custom']);
                        }
                      }}
                      className="col-span-1 px-1.5 py-1 bg-white border border-gray-300 rounded text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-blue-500"
                    >
                      <option value=">">&gt; (Lớn hơn)</option>
                      <option value=">=">&gt;= (Từ)</option>
                      <option value="<">&lt; (Nhỏ hơn)</option>
                      <option value="<=">&lt;= (Đến)</option>
                      <option value="=">= (Bằng)</option>
                      <option value="between">Khoảng...</option>
                    </select>

                    {customDistanceOp === 'between' ? (
                      <>
                        <input
                          type="number"
                          placeholder="Từ km"
                          value={customDistanceMin}
                          onChange={(e) => {
                            setCustomDistanceMin(e.target.value);
                            if (!selectedDistancePresets.includes('custom')) {
                              setSelectedDistancePresets(prev => [...prev, 'custom']);
                            }
                          }}
                          className="col-span-1 px-1.5 py-1 bg-white border border-gray-300 rounded text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-blue-500 text-center"
                        />
                        <input
                          type="number"
                          placeholder="Đến km"
                          value={customDistanceMax}
                          onChange={(e) => {
                            setCustomDistanceMax(e.target.value);
                            if (!selectedDistancePresets.includes('custom')) {
                              setSelectedDistancePresets(prev => [...prev, 'custom']);
                            }
                          }}
                          className="col-span-1 px-1.5 py-1 bg-white border border-gray-300 rounded text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-blue-500 text-center"
                        />
                      </>
                    ) : (
                      <div className="col-span-2 relative">
                        <input
                          type="number"
                          placeholder="Nhập số km (VD: 21)"
                          value={customDistanceMin}
                          onChange={(e) => {
                            setCustomDistanceMin(e.target.value);
                            if (!selectedDistancePresets.includes('custom')) {
                              setSelectedDistancePresets(prev => [...prev, 'custom']);
                            }
                          }}
                          className="w-full px-2 py-1 pr-7 bg-white border border-gray-300 rounded text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-blue-500"
                        />
                        <span className="absolute right-2 top-1 text-[11px] font-bold text-gray-400">km</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Footer Buttons */}
                <div className="flex items-center justify-between pt-1 border-t border-gray-100">
                  <span className="text-[11px] text-gray-500 font-medium">
                    {selectedDistancePresets.length === 0 ? 'Chưa chọn mức nào' : `Đang lọc: ${selectedDistancePresets.length} mức`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsDistanceDropdownOpen(false)}
                    className="px-3.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-sm cursor-pointer transition"
                  >
                    Đóng / Áp dụng
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 7. Lọc theo Ngày hoàn thành */}
          <div>
            <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
              Ngày hoàn thành {selectedCompletedDateFilter && '(Đang lọc)'}
            </label>
            <div className="relative">
              <input
                type="date"
                value={selectedCompletedDateFilter}
                onChange={(e) => setSelectedCompletedDateFilter(e.target.value)}
                className={`w-full px-3 py-2 border rounded-lg text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500 transition ${
                  selectedCompletedDateFilter
                    ? 'bg-sky-50/80 border-sky-300 text-sky-950 font-bold'
                    : 'bg-white border-gray-200 text-gray-800'
                }`}
              />
              {selectedCompletedDateFilter && (
                <button
                  type="button"
                  onClick={() => setSelectedCompletedDateFilter('')}
                  className="absolute right-2 top-2 p-0.5 hover:bg-gray-100 rounded-full text-gray-400 hover:text-gray-600 cursor-pointer"
                  title="Xóa lọc ngày"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* 8. Tìm kiếm từ khóa */}
          <div>
            <label className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">Tìm kiếm từ khóa</label>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-gray-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Tên KH, SĐT, Tỉnh, Ghi chú..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8.5 pr-7 py-2 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-2 p-0.5 hover:bg-gray-100 rounded-full text-gray-400 hover:text-gray-600 cursor-pointer"
                  title="Xóa tìm kiếm"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

        </div>

        {/* Active Filter Chips & Reset All Bar */}
        {isAnyFilterActive && (
          <div className="flex flex-wrap items-center gap-1.5 pt-3 mt-1 border-t border-gray-100 text-xs">
            <span className="text-[11px] font-bold text-gray-500 flex items-center gap-1 mr-1">
              <Filter className="h-3.5 w-3.5 text-blue-600" />
              Đang lọc ({filteredCases.length} ca / {filteredSalaries.length} KTV):
            </span>

            {/* KTV Chip */}
            {selectedKtvsFilter.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 text-blue-800 border border-blue-200 shadow-xs">
                <span>KTV: {selectedKtvsFilter.length} người</span>
                <button
                  onClick={() => setSelectedKtvsFilter([])}
                  className="hover:text-blue-950 cursor-pointer p-0.5"
                  title="Bỏ lọc KTV"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Station Chip */}
            {selectedStationsFilter.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cyan-50 text-cyan-800 border border-cyan-200 shadow-xs">
                <span>Trạm: {selectedStationsFilter.length} trạm</span>
                <button
                  onClick={() => setSelectedStationsFilter([])}
                  className="hover:text-cyan-950 cursor-pointer p-0.5"
                  title="Bỏ lọc trạm"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Work Type Chip */}
            {selectedWorkTypeFilter && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200 shadow-xs">
                <span>CV: {selectedWorkTypeFilter}</span>
                <button
                  onClick={() => setSelectedWorkTypeFilter('')}
                  className="hover:text-indigo-950 cursor-pointer p-0.5"
                  title="Bỏ lọc loại công việc"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Service Type Chip */}
            {selectedServiceTypeFilter && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-purple-50 text-purple-800 border border-purple-200 shadow-xs">
                <span>Dịch vụ: {selectedServiceTypeFilter}</span>
                <button
                  onClick={() => setSelectedServiceTypeFilter('')}
                  className="hover:text-purple-950 cursor-pointer p-0.5"
                  title="Bỏ lọc loại dịch vụ"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Product Chip */}
            {selectedProductFilter && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 shadow-xs">
                <span className="max-w-[180px] truncate">SP: {selectedProductFilter}</span>
                <button
                  onClick={() => setSelectedProductFilter('')}
                  className="hover:text-emerald-950 cursor-pointer p-0.5"
                  title="Bỏ lọc sản phẩm"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Distance Chip */}
            {selectedDistancePresets.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 shadow-xs">
                <span>KC: {getDistanceFilterLabel()}</span>
                <button
                  onClick={() => {
                    setSelectedDistancePresets([]);
                    setCustomDistanceMin('');
                    setCustomDistanceMax('');
                  }}
                  className="hover:text-amber-950 cursor-pointer p-0.5"
                  title="Bỏ lọc khoảng cách"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Completed Date Chip */}
            {selectedCompletedDateFilter && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sky-50 text-sky-800 border border-sky-200 shadow-xs">
                <span>Ngày: {selectedCompletedDateFilter}</span>
                <button
                  onClick={() => setSelectedCompletedDateFilter('')}
                  className="hover:text-sky-950 cursor-pointer p-0.5"
                  title="Bỏ lọc ngày"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Search Query Chip */}
            {searchQuery && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-gray-100 text-gray-800 border border-gray-300 shadow-xs">
                <span>Từ khóa: "{searchQuery}"</span>
                <button
                  onClick={() => setSearchQuery('')}
                  className="hover:text-gray-950 cursor-pointer p-0.5"
                  title="Bỏ từ khóa tìm kiếm"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Reset All Button */}
            <button
              type="button"
              onClick={resetAllFilters}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold text-red-600 hover:text-red-700 bg-red-50/70 hover:bg-red-100 border border-red-200 transition cursor-pointer ml-auto shadow-xs"
            >
              <RotateCcw className="h-3 w-3" />
              Xóa tất cả bộ lọc
            </button>
          </div>
        )}

      </div>

      {/* ========================================================================= */}
      {/* VIEW MODE 1: TỔNG HỢP THEO KTV (SUMMARY VIEW)                             */}
      {/* ========================================================================= */}
      {viewMode === 'summary' && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3">
              <RefreshCw className="h-8 w-8 animate-spin text-blue-600" />
              <span className="text-gray-400 text-xs font-semibold">Đang tải và tính toán thù lao...</span>
            </div>
          ) : filteredSalaries.length === 0 ? (
            <div className="text-center py-20 text-gray-400 text-xs">
              Không tìm thấy thông tin KTV nào phù hợp với bộ lọc hiện tại.
            </div>
          ) : (
            <>
              {/* Floating Sticky Header for Summary Tab */}
              {isStickyHeaderVisible && viewMode === 'summary' && (
                <div
                  className="fixed z-40 bg-[#1B3A6B] shadow-lg border-b border-blue-950 overflow-hidden pointer-events-auto select-none rounded-t-xl"
                  style={{
                    top: `${stickyTopOffset}px`,
                    left: `${tableBounds.left}px`,
                    width: `${tableBounds.width}px`,
                  }}
                  {...floatingHeaderTouchProps}
                >
                  <table
                    className="text-left text-xs border-collapse"
                    style={{
                      width: `${tableBounds.tableWidth}px`,
                      minWidth: `${tableBounds.tableWidth}px`,
                      tableLayout: 'fixed',
                      transform: `translateX(-${tableScrollLeft}px)`,
                    }}
                  >
                    <thead>
                      <tr className="bg-[#1B3A6B] text-white font-bold">
                        {['STT', 'Họ tên KTV', 'Số điện thoại', 'Trạm quản lý', 'Số ca hoàn thành', 'Thù lao tự động (VND)', 'Thực nhận (VND)', 'Hoa hồng bán hàng (VND)', 'Tổng thu nhập (VND)', 'Ghi chú điều chỉnh', 'Thao tác'].map((title, i) => (
                          <th
                            key={title}
                            style={{
                              width: colWidths[i] ? `${colWidths[i]}px` : undefined,
                              minWidth: colWidths[i] ? `${colWidths[i]}px` : undefined,
                              maxWidth: colWidths[i] ? `${colWidths[i]}px` : undefined,
                              boxSizing: 'border-box',
                            }}
                            className={`px-5 py-3.5 bg-[#1B3A6B] text-white font-bold border-b border-blue-900 ${
                              title === 'STT' || title === 'Số ca hoàn thành' || title === 'Thao tác' ? 'text-center' :
                              title.includes('(VND)') ? 'text-right' : 'text-left'
                            }`}
                          >
                            {title}
                          </th>
                        ))}
                      </tr>
                    </thead>
                  </table>
                </div>
              )}

              <div
                ref={tableWrapperRef}
                className="overflow-x-auto relative rounded-xl border border-gray-100 shadow-sm"
                style={{ WebkitOverflowScrolling: 'touch' }}
              >
                <table ref={tableRef} className="min-w-[1100px] w-full text-left border-collapse text-xs">
                  <thead ref={realTheadRef} className="bg-[#1B3A6B] text-white font-bold">
                    <tr className="bg-[#1B3A6B] text-white font-bold">
                    <th className="px-5 py-3.5 w-12 text-center bg-[#1B3A6B] sticky top-0 z-20">STT</th>
                    <th className="px-5 py-3.5 bg-[#1B3A6B] sticky top-0 z-20">Họ tên KTV</th>
                    <th className="px-5 py-3.5 w-36 bg-[#1B3A6B] sticky top-0 z-20">Số điện thoại</th>
                    <th className="px-5 py-3.5 w-44 bg-[#1B3A6B] sticky top-0 z-20">Trạm quản lý</th>
                    <th className="px-5 py-3.5 w-28 text-center bg-[#1B3A6B] sticky top-0 z-20">Số ca hoàn thành</th>
                    <th className="px-5 py-3.5 w-44 text-right bg-[#1B3A6B] sticky top-0 z-20">Thù lao tự động (VND)</th>
                    <th className="px-5 py-3.5 w-48 text-right bg-[#1B3A6B] sticky top-0 z-20">Thực nhận (VND)</th>
                    <th className="px-5 py-3.5 w-44 text-right bg-[#1B3A6B] sticky top-0 z-20 text-emerald-300">Hoa hồng bán hàng (VND)</th>
                    <th className="px-5 py-3.5 w-48 text-right bg-[#1B3A6B] sticky top-0 z-20 text-amber-300">Tổng thu nhập (VND)</th>
                    <th className="px-5 py-3.5 min-w-[200px] bg-[#1B3A6B] sticky top-0 z-20">Ghi chú điều chỉnh</th>
                    <th className="px-5 py-3.5 w-28 text-center bg-[#1B3A6B] sticky top-0 z-20">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredSalaries.map((item, idx) => {
                    const isModified = item.adjustedCost !== item.calculatedCost;

                    return (
                      <tr key={item.userId} className="hover:bg-gray-50/60 transition">
                        <td className="px-5 py-3.5 text-center text-gray-400 font-bold">{idx + 1}</td>
                        <td className="px-5 py-3.5">
                          <div className="font-bold text-gray-800">{item.fullName}</div>
                        </td>
                        <td className="px-5 py-3.5 font-mono text-gray-600">
                          {item.phoneNumber}
                        </td>
                        <td className="px-5 py-3.5 text-gray-700 font-semibold">
                          {item.stationName}
                        </td>
                        <td className="px-5 py-3.5 text-center">
                          <span className="inline-flex items-center justify-center px-2.5 py-1 font-extrabold bg-blue-50 text-blue-700 rounded-md text-xs">
                            {item.casesCount} ca
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-right font-bold text-gray-700">
                          {formatMoney(item.calculatedCost)}
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="relative">
                            <input
                              type="text"
                              value={(item.adjustedCost !== undefined && item.adjustedCost !== null ? item.adjustedCost : (item.calculatedCost || 0)).toLocaleString('vi-VN')}
                              onChange={(e) => handleAdjustCostChange(item.userId, e.target.value)}
                              disabled={isMonthLocked || !isAdmin}
                              className={`w-full px-3 py-1.5 text-right font-extrabold text-xs border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                                isModified 
                                  ? 'border-amber-400 bg-amber-50/50 text-amber-800' 
                                  : 'border-gray-200 bg-white text-gray-800'
                              } disabled:bg-gray-50 disabled:text-gray-400 disabled:border-gray-200`}
                            />
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-right font-bold text-emerald-700">
                          {formatMoney(item.salesCommission || 0)}
                          {item.salesCommissionOrdersCount ? (
                            <span className="block text-[10px] text-gray-400 font-normal">({item.salesCommissionOrdersCount} đơn)</span>
                          ) : null}
                        </td>
                        <td className="px-5 py-3.5 text-right font-black text-amber-900 bg-amber-50/30">
                          {formatMoney(item.totalIncome || ((item.adjustedCost !== undefined && item.adjustedCost !== null ? item.adjustedCost : item.calculatedCost) + (item.salesCommission || 0)))}
                        </td>
                        <td className="px-5 py-3.5">
                          <input
                            type="text"
                            placeholder="Nhập lý do điều chỉnh..."
                            value={item.adjustmentNote}
                            onChange={(e) => handleAdjustmentNoteChange(item.userId, e.target.value)}
                            disabled={isMonthLocked || !isAdmin}
                            className="w-full px-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white disabled:bg-gray-50 disabled:text-gray-400"
                          />
                        </td>
                        <td className="px-5 py-3.5 text-center">
                          <button
                            onClick={() => {
                              setSelectedKtv(item);
                              setShowDetailModal(true);
                            }}
                            className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg flex items-center gap-1 mx-auto text-xs font-bold transition border border-blue-200 cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Xem ca
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      )}



      {/* ========================================================================= */}
      {/* VIEW MODE 2: BẢNG CHI TIẾT TẤT CẢ CA DỊCH VỤ (DETAILED CASES VIEW)       */}
      {/* ========================================================================= */}
      {viewMode === 'detail' && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden space-y-4">
          {/* Action Toolbar trên bảng chi tiết (Item 7) */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-gray-50/80 border-b border-gray-100">
            <div className="text-xs text-gray-600 font-medium">
              Hiển thị <strong className="text-blue-900 font-bold">{filteredCases.length}</strong> ca dịch vụ chi tiết trong tháng {selectedMonth}
            </div>
            {canAddCustomCase && !isMonthLocked && (
              <button
                onClick={() => setShowAddCaseModal(true)}
                className="px-3.5 py-2 bg-[#1B3A6B] hover:bg-[#152e55] text-white font-bold rounded-xl text-xs flex items-center gap-1.5 transition shadow-sm cursor-pointer self-start sm:self-auto min-h-[38px]"
              >
                <Save className="h-4 w-4 text-blue-200" />
                + Thêm ca / Chi phí bổ sung
              </button>
            )}
          </div>

          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3">
              <RefreshCw className="h-8 w-8 animate-spin text-blue-600" />
              <span className="text-gray-400 text-xs font-semibold">Đang tải và tính toán chi tiết từng ca...</span>
            </div>
          ) : filteredCases.length === 0 ? (
            <div className="text-center py-20 text-gray-400 text-xs">
              Không tìm thấy ca dịch vụ nào phù hợp với bộ lọc hiện tại.
            </div>
          ) : (
            <>
              {/* Floating Sticky Header for Detailed Cases Tab */}
              {isStickyHeaderVisible && viewMode === 'detail' && (
                <div
                  className="fixed z-40 bg-[#1B3A6B] shadow-lg border-b border-blue-950 overflow-hidden pointer-events-auto select-none rounded-t-xl"
                  style={{
                    top: `${stickyTopOffset}px`,
                    left: `${tableBounds.left}px`,
                    width: `${tableBounds.width}px`,
                  }}
                  {...floatingHeaderTouchProps}
                >
                  <table
                    className="text-left text-xs border-collapse"
                    style={{
                      width: `${tableBounds.tableWidth}px`,
                      minWidth: `${tableBounds.tableWidth}px`,
                      tableLayout: 'fixed',
                      transform: `translateX(-${tableScrollLeft}px)`,
                    }}
                  >
                    <thead>
                      <tr className="bg-[#1B3A6B] text-white font-bold">
                        {[
                          { title: 'STT', align: 'center' },
                          { title: 'Ngày hoàn thành', align: 'center' },
                          { title: 'KTV', align: 'left' },
                          { title: 'Trạm', align: 'left' },
                          { title: 'Tên KH', align: 'left' },
                          { title: 'SĐT KH', align: 'center' },
                          { title: 'Tỉnh/TP', align: 'left' },
                          { title: 'Sản phẩm', align: 'left' },
                          { title: 'Loại công việc', align: 'left' },
                          { title: 'Ghi chú (Sale)', align: 'left' },
                          { title: 'Ghi chú KTV', align: 'left' },
                          { title: 'KC di chuyển (km)', align: 'right' },
                          { title: 'Bảo hành', align: 'right' },
                          { title: 'Sửa chữa', align: 'right' },
                          { title: 'Giao hàng', align: 'right' },
                          { title: 'Lắp đặt', align: 'right' },
                          { title: 'Giao lắp', align: 'right' },
                          { title: 'Thay lọc', align: 'right' },
                          { title: 'Phí KC', align: 'right' },
                          { title: 'Phí khác', align: 'right' },
                          { title: 'Tổng (VND)', align: 'right' },
                        ].map((col, i) => (
                          <th
                            key={col.title}
                            style={{
                              width: colWidths[i] ? `${colWidths[i]}px` : undefined,
                              minWidth: colWidths[i] ? `${colWidths[i]}px` : undefined,
                              maxWidth: colWidths[i] ? `${colWidths[i]}px` : undefined,
                              boxSizing: 'border-box',
                            }}
                            className={`px-3 py-3 bg-[#1B3A6B] text-white font-bold border-b border-blue-900 ${
                              col.align === 'center' ? 'text-center' : col.align === 'right' ? 'text-right' : 'text-left'
                            }`}
                          >
                            {col.title}
                          </th>
                        ))}
                      </tr>
                    </thead>
                  </table>
                </div>
              )}

              <div
                ref={tableWrapperRef}
                className="overflow-x-auto relative rounded-xl border border-gray-100 shadow-sm"
                style={{ WebkitOverflowScrolling: 'touch' }}
              >
                <table ref={tableRef} className="min-w-[1950px] w-full text-left border-collapse text-xs">
                  <thead ref={realTheadRef} className="bg-[#1B3A6B] text-white font-bold">
                    <tr className="bg-[#1B3A6B] text-white font-bold">
                    <th className="px-3 py-3 w-10 text-center bg-[#1B3A6B] sticky top-0 z-20">STT</th>
                    <th className="px-3 py-3 w-32 text-center bg-[#1B3A6B] sticky top-0 z-20">Ngày hoàn thành</th>
                    <th className="px-3 py-3 w-36 bg-[#1B3A6B] sticky top-0 z-20">KTV</th>
                    <th className="px-3 py-3 w-32 bg-[#1B3A6B] sticky top-0 z-20">Trạm</th>
                    <th className="px-3 py-3 w-36 bg-[#1B3A6B] sticky top-0 z-20">Tên KH</th>
                    <th className="px-3 py-3 w-28 text-center bg-[#1B3A6B] sticky top-0 z-20">SĐT KH</th>
                    <th className="px-3 py-3 w-28 bg-[#1B3A6B] sticky top-0 z-20">Tỉnh/TP</th>
                    <th className="px-3 py-3 min-w-[160px] bg-[#1B3A6B] sticky top-0 z-20">Sản phẩm</th>
                    <th className="px-3 py-3 w-36 bg-[#1B3A6B] sticky top-0 z-20">Loại công việc</th>
                    {/* Item 1: Tách 2 loại ghi chú */}
                    <th className="px-3 py-3 min-w-[140px] bg-[#1B3A6B] sticky top-0 z-20" title="Ghi chú đơn hàng do Sale lên">Ghi chú (Sale)</th>
                    <th className="px-3 py-3 min-w-[160px] bg-[#1B3A6B] sticky top-0 z-20" title="Ghi chú do KTV nhập khi làm báo cáo">Ghi chú KTV</th>
                    {/* Item 2: Đổi Bán kính -> KC di chuyển (km) */}
                    <th className="px-3 py-3 w-28 text-right bg-[#1B3A6B] sticky top-0 z-20">KC di chuyển (km)</th>
                    {/* Tách riêng 2 cột Bảo hành & Sửa chữa */}
                    <th className="px-3 py-3 w-28 text-right bg-blue-950/90 sticky top-0 z-20 border-l border-blue-800" title="Nhấp vào ô bên dưới để chỉnh sửa">Bảo hành</th>
                    <th className="px-3 py-3 w-28 text-right bg-indigo-950/90 sticky top-0 z-20 border-l border-indigo-800" title="Nhấp vào ô bên dưới để chỉnh sửa">Sửa chữa</th>
                    <th className="px-3 py-3 w-28 text-right bg-blue-900/90 sticky top-0 z-20" title="Nhấp vào ô bên dưới để chỉnh sửa">Giao hàng</th>
                    <th className="px-3 py-3 w-28 text-right bg-blue-900/90 sticky top-0 z-20" title="Nhấp vào ô bên dưới để chỉnh sửa">Lắp đặt</th>
                    <th className="px-3 py-3 w-28 text-right bg-blue-900/90 sticky top-0 z-20" title="Nhấp vào ô bên dưới để chỉnh sửa">Giao lắp</th>
                    <th className="px-3 py-3 w-28 text-right bg-blue-900/90 sticky top-0 z-20" title="Nhấp vào ô bên dưới để chỉnh sửa">Thay lọc</th>
                    <th className="px-3 py-3 w-24 text-right bg-amber-900/90 sticky top-0 z-20" title="Nhấp vào ô bên dưới để chỉnh sửa">Phí KC</th>
                    {/* Item 4: Thêm cột Phí khác */}
                    <th className="px-3 py-3 w-28 text-right bg-purple-900/90 sticky top-0 z-20" title="Nhấp vào ô bên dưới để chỉnh sửa">Phí khác</th>
                    {/* Item 6: Bỏ đơn vị 'đ' ở cột tổng */}
                    <th className="px-3 py-3 w-28 text-right font-extrabold bg-blue-950 sticky top-0 z-20">Tổng (VND)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredCases.map((c, index) => {
                    const d = new Date(c.createdAt);
                    const formattedDate = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

                    return (
                      <tr key={c.reportId} className="hover:bg-gray-50/70 transition">
                        <td className="px-3 py-2.5 text-center text-gray-400 font-bold">{index + 1}</td>
                        <td className="px-3 py-2.5 text-center text-gray-600 font-mono text-[11px]">{formattedDate}</td>
                        <td className="px-3 py-2.5 font-bold text-gray-800">{c.ktvName}</td>
                        <td className="px-3 py-2.5 text-gray-600 font-medium">{c.stationName}</td>
                        <td className="px-3 py-2.5 font-medium text-gray-800">{c.customerName}</td>
                        <td className="px-3 py-2.5 text-center font-mono text-gray-600">{c.customerPhone || '-'}</td>
                        <td className="px-3 py-2.5 text-gray-600">{c.province || '-'}</td>
                        <td className="px-3 py-2.5 text-gray-700 text-[11px]">
                          {c.products && c.products.length > 0 ? c.products.join(', ') : '-'}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="inline-block px-2 py-0.5 text-[10px] font-bold rounded bg-blue-50 text-blue-800 border border-blue-100">
                            {c.workType}
                          </span>
                        </td>
                        
                        {/* Item 1: Ghi chú Sale (rê chuột thấy full) */}
                        <td className="px-3 py-2.5 text-gray-500 text-[11px]">
                          <span className="truncate max-w-[140px] block" title={c.orderNote || ''}>
                            {c.orderNote || '-'}
                          </span>
                        </td>

                        {/* Item 1: Ghi chú KTV (hiển thị full) */}
                        <td className="px-3 py-2.5 text-gray-700 text-[11px] font-medium min-w-[160px]">
                          {c.reportNote || '-'}
                        </td>

                        {/* Item 2: KC di chuyển (km) */}
                        <td className="px-3 py-2.5 text-right font-medium text-gray-600">
                          {c.distance > 0 ? `${c.distance} km` : '-'}
                        </td>

                        {/* Item 5: Admin điều chỉnh trực tiếp tất cả các cột chi phí */}
                        {renderCostCell(c, 'baoHanhCost', c.baoHanhCost || 0)}
                        {renderCostCell(c, 'suaChuaCost', c.suaChuaCost || 0, 'bg-indigo-50/30')}
                        {renderCostCell(c, 'giaoHangCost', c.giaoHangCost || 0)}
                        {renderCostCell(c, 'lapDatCost', c.lapDatCost || 0)}
                        {renderCostCell(c, 'giaoLapCost', c.giaoLapCost || 0)}
                        {renderCostCell(c, 'thayLocCost', c.thayLocCost || 0)}
                        {renderCostCell(c, 'distanceCost', c.distanceCost || 0, 'bg-amber-50/20')}
                        {/* Item 4: Cột Phí khác */}
                        {renderCostCell(c, 'otherCost', c.otherCost || 0, 'bg-purple-50/20')}

                        {/* Item 6: Cột Tổng (Bỏ chữ 'đ') */}
                        <td className="px-3 py-2.5 text-right font-extrabold text-blue-900 bg-blue-50/40">
                          {c.totalCost.toLocaleString('vi-VN')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-100 font-extrabold border-t-2 border-slate-300 text-xs">
                  <tr>
                    <td colSpan={12} className="px-3 py-3 text-center text-slate-800 uppercase tracking-wider font-extrabold">
                      TỔNG CỘNG ({filteredCases.length} CA DỊCH VỤ)
                    </td>
                    <td className="px-3 py-3 text-right text-blue-900 font-extrabold bg-blue-100/50">
                      {filteredCases.reduce((acc, c) => acc + (c.baoHanhCost || 0), 0).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-3 text-right text-indigo-900 font-extrabold bg-indigo-100/50">
                      {filteredCases.reduce((acc, c) => acc + (c.suaChuaCost || 0), 0).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-3 text-right text-blue-900 font-extrabold bg-blue-100/50">
                      {filteredCases.reduce((acc, c) => acc + (c.giaoHangCost || 0), 0).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-3 text-right text-blue-900 font-extrabold bg-blue-100/50">
                      {filteredCases.reduce((acc, c) => acc + (c.lapDatCost || 0), 0).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-3 text-right text-blue-900 font-extrabold bg-blue-100/50">
                      {filteredCases.reduce((acc, c) => acc + (c.giaoLapCost || 0), 0).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-3 text-right text-blue-900 font-extrabold bg-blue-100/50">
                      {filteredCases.reduce((acc, c) => acc + (c.thayLocCost || 0), 0).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-3 text-right text-amber-800 font-extrabold bg-amber-100/50">
                      {filteredCases.reduce((acc, c) => acc + (c.distanceCost || 0), 0).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-3 text-right text-purple-900 font-extrabold bg-purple-100/50">
                      {filteredCases.reduce((acc, c) => acc + (c.otherCost || 0), 0).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-3 text-right text-blue-950 font-black bg-blue-200 text-xs">
                      {filteredCases.reduce((acc, c) => acc + c.totalCost, 0).toLocaleString('vi-VN')}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            </>
          )}
        </div>
      )}

      {/* Modal Thêm Ca / Phí Bổ Sung (Item 7) */}
      {showAddCaseModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <h3 className="font-bold text-gray-900 text-base flex items-center gap-2">
                <Calculator className="h-5 w-5 text-blue-600" />
                Thêm ca / Chi phí dịch vụ bổ sung
              </h3>
              <button
                onClick={() => setShowAddCaseModal(false)}
                className="p-1 hover:bg-gray-100 rounded-full text-gray-400 hover:text-gray-600 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleAddCustomCase} className="space-y-3 text-xs">
              {/* Chọn KTV với Tìm kiếm gợi ý & Sắp xếp Alphabet A-Z */}
              <div>
                <label className="block font-bold text-gray-700 mb-1">
                  Chọn Kỹ thuật viên <span className="text-red-500">*</span>
                </label>
                <div className="relative" ref={modalKtvDropdownRef}>
                  <button
                    type="button"
                    onClick={() => setIsModalKtvDropdownOpen(!isModalKtvDropdownOpen)}
                    className="w-full px-3 py-2 border border-gray-200 rounded-xl text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white flex items-center justify-between gap-2 text-left cursor-pointer hover:border-gray-300 shadow-sm"
                  >
                    <span className={selectedModalKtvObj ? 'font-bold text-gray-900 truncate' : 'text-gray-400 truncate'}>
                      {selectedModalKtvObj
                        ? `${selectedModalKtvObj.fullName} (${selectedModalKtvObj.phoneNumber}) - ${selectedModalKtvObj.stationName}`
                        : '-- Chọn KTV nhận thù lao --'}
                    </span>
                    <ChevronDown className={`h-4 w-4 text-gray-400 flex-shrink-0 transition-transform ${isModalKtvDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {isModalKtvDropdownOpen && (
                    <div className="absolute left-0 top-full mt-1.5 w-full bg-white border border-gray-200 rounded-xl shadow-2xl z-50 p-2 text-xs space-y-2 max-h-64 overflow-y-auto">
                      <div className="relative sticky top-0 bg-white pb-1 border-b border-gray-100 z-10">
                        <Search className="h-3.5 w-3.5 absolute left-2.5 top-2.5 text-gray-400" />
                        <input
                          type="text"
                          placeholder="Gõ tên, SĐT để tìm nhanh KTV..."
                          value={modalKtvSearchQuery}
                          onChange={(e) => setModalKtvSearchQuery(e.target.value)}
                          autoFocus
                          className="w-full pl-8 pr-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div className="space-y-0.5 max-h-48 overflow-y-auto">
                        {filteredModalKtvs.length === 0 ? (
                          <div className="p-3 text-center text-gray-400 font-medium text-[11px]">
                            Không tìm thấy KTV nào phù hợp
                          </div>
                        ) : (
                          filteredModalKtvs.map((s) => {
                            const isSelected = s.userId === addCaseForm.ktvUserId;

                            return (
                              <div
                                key={s.userId}
                                onClick={() => {
                                  setAddCaseForm(prev => ({ ...prev, ktvUserId: s.userId }));
                                  setIsModalKtvDropdownOpen(false);
                                }}
                                className={`px-3 py-2 rounded-lg cursor-pointer transition flex items-center justify-between text-xs ${
                                  isSelected
                                    ? 'bg-blue-50 text-blue-900 font-bold border border-blue-200'
                                    : 'hover:bg-gray-50 text-gray-700 font-medium'
                                }`}
                              >
                                <div>
                                  <div className="font-bold text-gray-900">{s.fullName} <span className="text-gray-500 font-normal text-[11px]">({s.phoneNumber})</span></div>
                                  <div className="text-[10px] text-gray-500">📍 {s.stationName}</div>
                                </div>
                                {isSelected && <UserCheck className="h-4 w-4 text-blue-600 flex-shrink-0" />}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="block font-bold text-gray-700 mb-1">Tên ca / Khách hàng / Nội dung <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  placeholder="VD: Ca hỗ trợ ngoài / KH Nguyễn Văn A..."
                  value={addCaseForm.customerName}
                  onChange={(e) => setAddCaseForm(prev => ({ ...prev, customerName: e.target.value }))}
                  required
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl font-medium focus:ring-2 focus:ring-blue-500 text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-gray-700 mb-1">Loại công việc</label>
                  <select
                    value={addCaseForm.workType}
                    onChange={(e) => setAddCaseForm(prev => ({ ...prev, workType: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-200 rounded-xl font-medium focus:ring-2 focus:ring-blue-500 bg-white text-xs"
                  >
                    <option value="Bảo hành">Bảo hành</option>
                    <option value="Sửa chữa">Sửa chữa</option>
                    <option value="Giao hàng">Giao hàng</option>
                    <option value="Lắp đặt">Lắp đặt</option>
                    <option value="Giao hàng và lắp đặt">Giao hàng và lắp đặt</option>
                    <option value="Thay lọc">Thay lọc</option>
                    <option value="Phí khác">Phí khác</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-gray-700 mb-1">Đơn giá ca (VND)</label>
                  <input
                    type="text"
                    placeholder="VD: 190.000"
                    value={addCaseForm.amount}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, '');
                      setAddCaseForm(prev => ({ ...prev, amount: val ? Number(val).toLocaleString('vi-VN') : '' }));
                    }}
                    className="w-full px-3 py-2 border border-gray-200 rounded-xl font-bold focus:ring-2 focus:ring-blue-500 text-xs text-right"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-gray-700 mb-1">Phí khác bổ sung (VND)</label>
                  <input
                    type="text"
                    placeholder="VD: 50.000"
                    value={addCaseForm.otherCost}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, '');
                      setAddCaseForm(prev => ({ ...prev, otherCost: val ? Number(val).toLocaleString('vi-VN') : '' }));
                    }}
                    className="w-full px-3 py-2 border border-gray-200 rounded-xl font-bold focus:ring-2 focus:ring-purple-500 text-xs text-right"
                  />
                </div>

                <div>
                  <label className="block font-bold text-gray-700 mb-1">Tỉnh/TP</label>
                  <ProvinceSelect
                    value={addCaseForm.province}
                    onChange={(prov) => setAddCaseForm(prev => ({ ...prev, province: prov }))}
                    placeholder="Chọn hoặc gõ tỉnh thành..."
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-gray-700 mb-1">Ghi chú giải trình</label>
                <textarea
                  rows={2}
                  placeholder="Nhập ghi chú lý do thêm ca/phí bổ sung..."
                  value={addCaseForm.notes}
                  onChange={(e) => setAddCaseForm(prev => ({ ...prev, notes: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl font-medium focus:ring-2 focus:ring-blue-500 text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShowAddCaseModal(false)}
                  className="px-4 py-2 border border-gray-200 rounded-xl font-semibold text-gray-600 hover:bg-gray-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={addingCase}
                  className="px-5 py-2 bg-[#1B3A6B] hover:bg-[#152e55] text-white font-bold rounded-xl flex items-center gap-1.5 disabled:opacity-50 shadow-md cursor-pointer"
                >
                  {addingCase ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  Lưu Ca Bổ Sung
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {viewMode === 'rates' && isAdmin && (
        <SalaryConfigTab initialMonth={selectedMonth} onSaved={() => fetchSalaries(true)} />
      )}

      {/* Giao Diện Quản Lý Hoa Hồng Bán Hàng */}
      {viewMode === 'commissions' && (
        <div className="space-y-6">
          {/* Stats Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-gradient-to-br from-[#1B3A6B] to-[#2563EB] text-white rounded-2xl p-5 shadow-sm border border-blue-900/20">
              <div className="flex items-center justify-between text-blue-100 text-xs font-semibold mb-2">
                <span>Tổng Hoa Hồng Bán Hàng</span>
                <span className="p-1.5 bg-white/10 rounded-lg">🏷️</span>
              </div>
              <div className="text-2xl font-black tracking-tight text-white mb-1">
                {formatMoney(filteredCommissionStats.totalCommission)}
              </div>
              <div className="text-xs text-blue-200">
                {filteredCommissionStats.totalOrders} đơn hàng hoàn thành
              </div>
            </div>

            <div className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100">
              <div className="flex items-center justify-between text-gray-500 text-xs font-semibold mb-2">
                <span>Hoa Hồng Thiết Bị (Máy)</span>
                <span className="p-1.5 bg-emerald-50 text-emerald-600 rounded-lg font-bold">15%</span>
              </div>
              <div className="text-2xl font-black tracking-tight text-emerald-700 mb-1">
                {formatMoney(filteredCommissionStats.totalDeviceCommission)}
              </div>
              <div className="text-xs text-gray-400">
                Đã trừ chi phí ca giao hàng & lắp đặt của KTV bán
              </div>
            </div>

            <div className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100">
              <div className="flex items-center justify-between text-gray-500 text-xs font-semibold mb-2">
                <span>Hoa Hồng Lõi / Phụ Tùng</span>
                <span className="p-1.5 bg-blue-50 text-blue-600 rounded-lg font-bold">10%</span>
              </div>
              <div className="text-2xl font-black tracking-tight text-blue-700 mb-1">
                {formatMoney(filteredCommissionStats.totalFilterCommission)}
              </div>
              <div className="text-xs text-gray-400">
                10% doanh thu thuần sau VAT 8%
              </div>
            </div>

            <div className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100">
              <div className="flex items-center justify-between text-gray-500 text-xs font-semibold mb-2">
                <span>KTV Được Hưởng Hoa Hồng</span>
                <span className="p-1.5 bg-amber-50 text-amber-600 rounded-lg">👥</span>
              </div>
              <div className="text-2xl font-black tracking-tight text-amber-800 mb-1">
                {filteredCommissionStats.totalSalesKtvs} <span className="text-sm font-bold text-gray-500">KTV</span>
              </div>
              <div className="text-xs text-gray-400">
                Tháng {selectedMonth}
              </div>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-100 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
              {/* Search */}
              <div className="relative flex-1 min-w-[240px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input
                  type="text"
                  placeholder="Tìm mã đơn, tên/SĐT khách, tên/SĐT KTV..."
                  value={commissionSearchQuery}
                  onChange={e => setCommissionSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>

              {/* Filter by KTV */}
              <div className="w-56">
                <select
                  value={selectedCommissionKtvFilter}
                  onChange={e => setSelectedCommissionKtvFilter(e.target.value)}
                  className="w-full py-2 px-3 text-xs border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white font-medium text-gray-700"
                >
                  <option value="">Tất cả KTV bán hàng ({availableCommissionKtvs.length})</option>
                  {availableCommissionKtvs.map((summary: any) => (
                    <option key={summary.ktvId} value={summary.ktvId}>
                      {summary.ktvName} ({summary.orderCount || summary.totalOrders || 0} đơn - {formatMoney(summary.totalCommission ?? summary.totalFinalCommission ?? 0)})
                    </option>
                  ))}
                </select>
              </div>

              {/* Refresh Button */}
              <button
                onClick={() => fetchCommissions()}
                disabled={commissionsLoading}
                className="px-3 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                title="Tải lại danh sách"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${commissionsLoading ? 'animate-spin' : ''}`} />
                <span>Làm mới</span>
              </button>
            </div>

            <div className="text-xs text-gray-500 font-medium">
              Hiển thị <span className="font-bold text-gray-800">{filteredCommissions.length}</span> / {commissionsData.commissions.length} đơn hàng
            </div>
          </div>

          {/* Table Container */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            {commissionsLoading ? (
              <div className="p-12 text-center text-gray-400 flex flex-col items-center justify-center gap-3">
                <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
                <span className="text-xs font-medium">Đang tính toán hoa hồng bán hàng cho KTV...</span>
              </div>
            ) : filteredCommissions.length === 0 ? (
              <div className="p-12 text-center text-gray-400">
                <Package className="h-10 w-10 mx-auto text-gray-300 mb-2" />
                <p className="text-sm font-semibold text-gray-600">
                  {selectedKtvsFilter.length > 0 || selectedStationsFilter.length > 0 || selectedCommissionKtvFilter || commissionSearchQuery || searchQuery
                    ? `Không tìm thấy đơn hàng bán nào phù hợp với bộ lọc trong tháng ${selectedMonth}`
                    : `Không tìm thấy đơn hàng bán nào trong tháng ${selectedMonth}`}
                </p>
                <p className="text-xs text-gray-400 mt-1">
                  {selectedKtvsFilter.length > 0
                    ? 'KTV được lọc không có đơn hàng bán nào được phân công hoặc hoàn thành trong tháng này.'
                    : 'Đơn hàng cần có KTV bán hàng được chỉ định và trạng thái hoàn thành trong tháng.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="bg-[#1B3A6B] text-white font-bold">
                      <th className="px-4 py-3.5 w-12 text-center">STT</th>
                      <th className="px-4 py-3.5 min-w-[130px]">Mã đơn / Ngày HT</th>
                      <th className="px-4 py-3.5 min-w-[150px]">Khách hàng</th>
                      <th className="px-4 py-3.5 min-w-[160px]">KTV Bán hàng</th>
                      <th className="px-4 py-3.5 min-w-[140px]">KTV Lắp đặt</th>
                      <th className="px-4 py-3.5 min-w-[150px] text-right">Doanh số Máy</th>
                      <th className="px-4 py-3.5 min-w-[130px] text-right">Trừ ca GH & LĐ</th>
                      <th className="px-4 py-3.5 min-w-[150px] text-right">Doanh số Lõi/PK</th>
                      <th className="px-4 py-3.5 min-w-[130px] text-right">HH Tự động</th>
                      <th className="px-4 py-3.5 min-w-[140px] text-right bg-blue-900 text-emerald-300">HH Thực nhận</th>
                      <th className="px-4 py-3.5 min-w-[140px]">Ghi chú</th>
                      <th className="px-4 py-3.5 w-24 text-center">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredCommissions.map((comm: any, idx: number) => {
                      const completedDateStr = comm.completedDate 
                        ? new Date(comm.completedDate).toLocaleDateString('vi-VN') 
                        : '-';
                      const isSameKtv = comm.salesKtv?.id && comm.assignedKtv?.id && comm.salesKtv.id === comm.assignedKtv.id;

                      return (
                        <tr key={comm.orderId} className="hover:bg-blue-50/30 transition">
                          <td className="px-4 py-3 text-center text-gray-500 font-medium">{idx + 1}</td>
                          
                          {/* Mã đơn & Ngày hoàn thành */}
                          <td className="px-4 py-3">
                            <div className="font-bold text-[#1B3A6B]">{comm.orderCode}</div>
                            <div className="text-[11px] text-gray-500 mt-0.5">{completedDateStr}</div>
                          </td>

                          {/* Khách hàng */}
                          <td className="px-4 py-3">
                            <div className="font-semibold text-gray-800">{comm.customerName || 'Khách vãng lai'}</div>
                            <div className="text-[11px] text-gray-500">{comm.customerPhone || '-'}</div>
                          </td>

                          {/* KTV Bán Hàng */}
                          <td className="px-4 py-3">
                            {comm.salesKtv ? (
                              <div>
                                <span className="font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200/60 inline-block">
                                  {comm.salesKtv.fullName}
                                </span>
                                <div className="text-[10px] text-gray-500 mt-0.5">
                                  {comm.salesKtv.phoneNumber} {comm.salesKtv.techStation?.name ? `• Trạm ${comm.salesKtv.techStation.name}` : ''}
                                </div>
                              </div>
                            ) : (
                              <span className="text-gray-400 italic">Chưa chọn</span>
                            )}
                          </td>

                          {/* KTV Lắp Đặt */}
                          <td className="px-4 py-3">
                            {comm.assignedKtv ? (
                              <div>
                                <div className="font-medium text-gray-700">{comm.assignedKtv.fullName}</div>
                                {isSameKtv ? (
                                  <span className="text-[10px] text-blue-600 bg-blue-50 px-1 py-0.2 rounded font-semibold">Bán & Lắp</span>
                                ) : (
                                  <span className="text-[10px] text-gray-400">Lắp đặt khác người bán</span>
                                )}
                              </div>
                            ) : (
                              <span className="text-gray-400 italic">Chưa phân KTV</span>
                            )}
                          </td>

                          {/* Doanh số Máy */}
                          <td className="px-4 py-3 text-right">
                            {comm.hasDevice ? (
                              <div>
                                <div className="font-bold text-gray-800">{formatMoney(comm.deviceRevenue - comm.deviceDiscount)}</div>
                                <div className="text-[10px] text-gray-400">
                                  Thuần: {formatMoney(Math.round((comm.deviceRevenue - comm.deviceDiscount) / 1.08))}
                                </div>
                                <div className="text-[10px] text-emerald-600 font-medium">
                                  15%: {formatMoney(comm.deviceCommissionPreLapDat)}
                                </div>
                              </div>
                            ) : (
                              <span className="text-gray-300">-</span>
                            )}
                          </td>

                          {/* Trừ ca lắp đặt */}
                          <td className="px-4 py-3 text-right">
                            {comm.hasDevice && comm.lapDatCostDeducted > 0 ? (
                              <div>
                                <div className="font-bold text-rose-600">-{formatMoney(comm.lapDatCostDeducted)}</div>
                                <div className="text-[10px] text-gray-400 font-medium" title={comm.deliveryInstallRateSource || comm.lapDatRateSource || ''}>
                                  {(comm.deliveryInstallRateSource || comm.lapDatRateSource || '').includes('KTV') ? 'Đơn giá KTV' : (comm.deliveryInstallRateSource || comm.lapDatRateSource || '').includes('Trạm') ? 'Đơn giá Trạm' : 'Chuẩn (120k)'}
                                </div>
                              </div>
                            ) : comm.hasDevice ? (
                              <span className="text-gray-400">0đ</span>
                            ) : (
                              <span className="text-gray-300">-</span>
                            )}
                          </td>

                          {/* Doanh số Lõi/Phụ tùng */}
                          <td className="px-4 py-3 text-right">
                            {(comm.filterRevenue - comm.filterDiscount) > 0 ? (
                              <div>
                                <div className="font-bold text-gray-800">{formatMoney(comm.filterRevenue - comm.filterDiscount)}</div>
                                <div className="text-[10px] text-gray-400">
                                  Thuần: {formatMoney(Math.round((comm.filterRevenue - comm.filterDiscount) / 1.08))}
                                </div>
                                <div className="text-[10px] text-blue-600 font-medium">
                                  10%: {formatMoney(comm.filterCommission)}
                                </div>
                              </div>
                            ) : (
                              <span className="text-gray-300">-</span>
                            )}
                          </td>

                          {/* HH Tự động */}
                          <td className="px-4 py-3 text-right text-gray-600 font-semibold">
                            {formatMoney(comm.calculatedCommission)}
                          </td>

                          {/* HH Thực nhận */}
                          <td className="px-4 py-3 text-right bg-emerald-50/40">
                            <div className="font-black text-sm text-emerald-800">
                              {formatMoney(comm.finalCommission)}
                            </div>
                            {comm.isCustom && (
                              <span className="inline-block mt-0.5 text-[9px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.2 rounded">
                                Admin ghi đè
                              </span>
                            )}
                          </td>

                          {/* Ghi chú */}
                          <td className="px-4 py-3 text-gray-500 text-[11px] max-w-[150px] truncate" title={comm.salesCommissionNote || ''}>
                            {comm.salesCommissionNote || '-'}
                          </td>

                          {/* Thao tác */}
                          <td className="px-4 py-3 text-center">
                            <button
                              onClick={() => openCommissionEditModal(comm)}
                              className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 mx-auto cursor-pointer"
                              title="Điều chỉnh hoa hồng đơn này"
                            >
                              <Sliders className="h-3.5 w-3.5" />
                              <span>Sửa</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Case Details Modal (Summary View) */}
      {showDetailModal && selectedKtv && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-4xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200 max-h-[85vh] flex flex-col">
            
            {/* Modal Header */}
            <div className="bg-[#1B3A6B] text-white p-5 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold">Danh sách ca dịch vụ hoàn thành</h3>
                <p className="text-xs text-blue-200 mt-1">
                  Kỹ thuật viên: <strong className="text-white">{selectedKtv.fullName}</strong> | Số điện thoại: <strong className="text-white">{selectedKtv.phoneNumber}</strong>
                </p>
              </div>
              <button
                onClick={() => setShowDetailModal(false)}
                className="p-1.5 bg-white/10 hover:bg-white/20 rounded-lg transition cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto flex-1">
              <div className="mb-4 flex flex-wrap gap-4 items-center justify-between text-xs text-gray-600 bg-gray-50 p-4 rounded-xl border border-gray-100 font-semibold">
                <div>Trạm quản lý: <span className="text-gray-900">{selectedKtv.stationName}</span></div>
                <div>Kỳ tính thù lao: <span className="text-gray-900">{selectedMonth}</span></div>
                <div>Tổng ca: <span className="text-blue-700 font-bold">{selectedKtv.casesCount} ca</span></div>
              </div>

              {selectedKtv.cases.length === 0 ? (
                <div className="text-center py-10 text-gray-400 text-xs">
                  Không tìm thấy ca dịch vụ nào của KTV này trong tháng.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[55vh] overflow-y-auto relative border border-gray-100 rounded-xl">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="sticky top-0 z-20 shadow-sm">
                      <tr className="bg-gray-50 border-b border-gray-100 text-gray-700 font-bold">
                        <th className="px-4 py-3 text-center w-12 bg-gray-50 sticky top-0 z-20">STT</th>
                        <th className="px-4 py-3 w-28 bg-gray-50 sticky top-0 z-20">Mã ca</th>
                        <th className="px-4 py-3 bg-gray-50 sticky top-0 z-20">Khách hàng</th>
                        <th className="px-4 py-3 w-32 bg-gray-50 sticky top-0 z-20">Loại công việc</th>
                        <th className="px-4 py-3 min-w-[130px] bg-gray-50 sticky top-0 z-20">Ghi chú (Sale)</th>
                        <th className="px-4 py-3 min-w-[150px] bg-gray-50 sticky top-0 z-20">Ghi chú KTV</th>
                        <th className="px-4 py-3 text-center w-24 bg-gray-50 sticky top-0 z-20">Ngày cuối tuần</th>
                        <th className="px-4 py-3 text-right w-32 bg-gray-50 sticky top-0 z-20">Đơn giá ca (VND)</th>
                        <th className="px-4 py-3 w-28 text-center bg-gray-50 sticky top-0 z-20">Quãng đường</th>
                        <th className="px-4 py-3 text-right w-32 bg-gray-50 sticky top-0 z-20">Phụ cấp km (VND)</th>
                        <th className="px-4 py-3 text-right w-28 bg-gray-50 sticky top-0 z-20">Phí khác (VND)</th>
                        <th className="px-4 py-3 text-right w-32 font-bold text-gray-800 bg-gray-50 sticky top-0 z-20">Tổng cộng (VND)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {selectedKtv.cases.map((c, index) => {
                        const formattedId = c.pancakeOrderId 
                          ? (c.pancakeOrderId < 0 ? `M${Math.abs(c.pancakeOrderId)}` : `#${c.pancakeOrderId}`)
                          : 'Báo cáo';

                        return (
                          <React.Fragment key={c.reportId}>
                            <tr className="hover:bg-gray-50/50 transition">
                              <td className="px-4 py-3 text-center text-gray-400">
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    onClick={() => toggleRowExpand(c.reportId)}
                                    className="p-0.5 hover:bg-gray-100 rounded text-gray-400 hover:text-gray-600 transition cursor-pointer"
                                    title="Xem thêm thông tin"
                                  >
                                    <ChevronDown 
                                      size={14} 
                                      className={`transform transition-transform duration-250 ${
                                        expandedReportIds.has(c.reportId) ? 'rotate-180 text-blue-600' : ''
                                      }`} 
                                    />
                                  </button>
                                  <span>{index + 1}</span>
                                </div>
                              </td>
                              <td className="px-4 py-3 font-semibold text-blue-600">{formattedId}</td>
                              <td className="px-4 py-3 font-medium text-gray-800">{c.customerName}</td>
                              <td className="px-4 py-3 text-gray-600">{c.workType}</td>
                              
                              {/* Ghi chú Sale */}
                              <td className="px-4 py-3 text-gray-500 text-[11px]">
                                <span className="truncate max-w-[130px] block" title={c.orderNote || ''}>
                                  {c.orderNote || '-'}
                                </span>
                              </td>

                              {/* Ghi chú KTV báo cáo */}
                              <td className="px-4 py-3 text-gray-800 text-[11px] font-medium min-w-[150px]">
                                {c.reportNote || '-'}
                              </td>

                              <td className="px-4 py-3 text-center">
                                {c.isSunday ? (
                                  <span className="px-2 py-0.5 text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-100 rounded-md">
                                    Chủ Nhật
                                  </span>
                                ) : (
                                  <span className="text-gray-400">-</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right font-medium text-gray-700">
                                {editingReportId === c.reportId ? (
                                  <input
                                    type="text"
                                    className="w-24 text-right px-1 py-0.5 border border-blue-400 rounded focus:ring-1 focus:ring-blue-400 focus:outline-none text-xs"
                                    value={editingBaseCost}
                                    onChange={(e) => setEditingBaseCost(e.target.value)}
                                    onBlur={() => saveBaseCostChange(c.reportId, editingBaseCost)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') saveBaseCostChange(c.reportId, editingBaseCost);
                                      else if (e.key === 'Escape') setEditingReportId(null);
                                    }}
                                    autoFocus
                                  />
                                ) : (
                                  <div 
                                    onClick={() => {
                                      setEditingReportId(c.reportId);
                                      setEditingBaseCost(c.baseCost.toLocaleString('vi-VN'));
                                    }}
                                    className="cursor-pointer hover:bg-gray-100/80 px-1 py-0.5 rounded border border-dashed border-transparent hover:border-gray-300 inline-block w-full text-right font-semibold text-blue-700"
                                    title="Nhấp để chỉnh sửa đơn giá"
                                  >
                                    {c.baseCost.toLocaleString('vi-VN')}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3 text-center text-gray-600">
                                {c.distance > 0 ? (
                                  <span className="flex items-center justify-center gap-0.5">
                                    <MapPin className="h-3.5 w-3.5 text-gray-400" />
                                    {c.distance} km
                                  </span>
                                ) : (
                                  '-'
                                )}
                              </td>
                              <td className="px-4 py-3 text-right text-gray-600">
                                {c.distanceCost > 0 ? c.distanceCost.toLocaleString('vi-VN') : '-'}
                              </td>
                              <td className="px-4 py-3 text-right text-purple-800 font-semibold">
                                {c.otherCost && c.otherCost > 0 ? c.otherCost.toLocaleString('vi-VN') : '-'}
                              </td>
                              <td className="px-4 py-3 text-right font-bold text-gray-900">
                                {c.totalCost.toLocaleString('vi-VN')}
                              </td>
                            </tr>
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="bg-gray-50 p-4 border-t border-gray-100 flex justify-end">
              <button
                onClick={() => setShowDetailModal(false)}
                className="px-5 py-2 bg-white hover:bg-gray-100 border border-gray-200 text-gray-700 font-bold rounded-lg text-xs transition cursor-pointer"
              >
                Đóng lại
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Modal Điều Chỉnh Hoa Hồng Bán Hàng Của Admin */}
      {commissionEditModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="bg-[#1B3A6B] text-white p-4 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base flex items-center gap-2">
                  <span>🏷️ Điều Chỉnh Hoa Hồng - Đơn #{commissionEditModal.order.orderCode}</span>
                </h3>
                <p className="text-xs text-blue-200 mt-0.5">
                  KTV Bán hàng: <strong className="text-white">{commissionEditModal.order.salesKtv?.fullName}</strong> ({commissionEditModal.order.salesKtv?.phoneNumber})
                </p>
              </div>
              <button
                onClick={() => setCommissionEditModal(null)}
                className="p-1.5 hover:bg-white/10 rounded-lg transition text-blue-200 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 overflow-y-auto flex-1 text-xs">
              {/* Info bar */}
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200 flex items-center justify-between flex-wrap gap-2 text-gray-700">
                <div>
                  <span className="text-gray-500">Khách hàng:</span> <strong className="text-gray-900">{commissionEditModal.order.customerName || 'Khách vãng lai'}</strong> - {commissionEditModal.order.customerPhone || ''}
                </div>
                <div>
                  <span className="text-gray-500">KTV Lắp đặt:</span> <strong className="text-gray-900">{commissionEditModal.order.assignedKtv?.fullName || 'Chưa phân'}</strong>
                </div>
              </div>

              {/* Items preview */}
              {commissionEditModal.order.items && commissionEditModal.order.items.length > 0 && (
                <div>
                  <div className="font-bold text-gray-700 mb-1.5">Sản phẩm trong đơn:</div>
                  <div className="flex flex-wrap gap-1.5">
                    {commissionEditModal.order.items.map((it: any, idx: number) => (
                      <span key={idx} className={`px-2 py-1 rounded text-[11px] font-medium border ${it.isDevice ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-blue-50 text-blue-800 border-blue-200'}`}>
                        {it.productName} (x{it.quantity}) - {formatMoney(it.finalPrice)} [{it.isDevice ? 'Thiết bị' : 'Lõi/PK'}]
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Section 1: Device */}
              <div className="bg-emerald-50/50 p-4 rounded-xl border border-emerald-200/80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-emerald-900 flex items-center gap-1.5">
                    <span>1. Nhóm Thiết Bị (Device)</span>
                    <span className="bg-emerald-200 text-emerald-800 text-[10px] px-1.5 py-0.5 rounded font-bold">15%</span>
                  </span>
                  <span className="text-gray-500 text-[11px]">
                    Công thức: (DT - Giảm)/1.08 * Tỷ lệ - Trừ ca lắp
                  </span>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-gray-600 font-medium mb-1">Doanh thu Máy (VND)</label>
                    <input
                      type="number"
                      value={commissionEditModal.customDeviceRevenue}
                      onChange={e => setCommissionEditModal(prev => prev ? { ...prev, customDeviceRevenue: e.target.value } : null)}
                      className="w-full p-2 border rounded-lg text-right font-bold bg-white text-gray-800 focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-600 font-medium mb-1">Giảm giá Máy (VND)</label>
                    <input
                      type="number"
                      value={commissionEditModal.customDeviceDiscount}
                      onChange={e => setCommissionEditModal(prev => prev ? { ...prev, customDeviceDiscount: e.target.value } : null)}
                      className="w-full p-2 border rounded-lg text-right font-bold bg-white text-gray-800 focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-600 font-medium mb-1">Tỷ lệ hoa hồng</label>
                    <input
                      type="number"
                      step="0.01"
                      value={commissionEditModal.customDeviceRate}
                      onChange={e => setCommissionEditModal(prev => prev ? { ...prev, customDeviceRate: e.target.value } : null)}
                      className="w-full p-2 border rounded-lg text-right font-bold bg-white text-gray-800 focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-600 font-medium mb-1">Trừ ca Giao hàng & Lắp đặt (VND)</label>
                    <input
                      type="number"
                      value={commissionEditModal.customLapDatCost}
                      onChange={e => setCommissionEditModal(prev => prev ? { ...prev, customLapDatCost: e.target.value } : null)}
                      className="w-full p-2 border rounded-lg text-right font-bold bg-white text-rose-700 focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                {/* Sub-calculation Preview */}
                {(() => {
                  const rev = parseFloat(commissionEditModal.customDeviceRevenue) || 0;
                  const disc = parseFloat(commissionEditModal.customDeviceDiscount) || 0;
                  const rate = parseFloat(commissionEditModal.customDeviceRate) || 0;
                  const lapCost = parseFloat(commissionEditModal.customLapDatCost) || 0;
                  const net = Math.max(0, rev - disc);
                  const subComm = net > 0 ? Math.max(0, Math.round((net / 1.08) * rate) - lapCost) : 0;
                  return (
                    <div className="text-[11px] text-emerald-800 font-medium bg-emerald-100/50 px-3 py-1.5 rounded-lg flex items-center justify-between">
                      <span>Thuần: {formatMoney(Math.round(net / 1.08))} | Hoa hồng trước trừ: {formatMoney(Math.round((net / 1.08) * rate))}</span>
                      <span>= <strong>{formatMoney(subComm)}</strong></span>
                    </div>
                  );
                })()}
              </div>

              {/* Section 2: Filter & Spare part */}
              <div className="bg-blue-50/50 p-4 rounded-xl border border-blue-200/80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-blue-900 flex items-center gap-1.5">
                    <span>2. Nhóm Lõi Lọc & Phụ Tùng (Filter & Spare parts)</span>
                    <span className="bg-blue-200 text-blue-800 text-[10px] px-1.5 py-0.5 rounded font-bold">10%</span>
                  </span>
                  <span className="text-gray-500 text-[11px]">
                    Công thức: (DT - Giảm)/1.08 * Tỷ lệ
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-gray-600 font-medium mb-1">Doanh thu Lõi/PK (VND)</label>
                    <input
                      type="number"
                      value={commissionEditModal.customFilterRevenue}
                      onChange={e => setCommissionEditModal(prev => prev ? { ...prev, customFilterRevenue: e.target.value } : null)}
                      className="w-full p-2 border rounded-lg text-right font-bold bg-white text-gray-800 focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-600 font-medium mb-1">Giảm giá Lõi/PK (VND)</label>
                    <input
                      type="number"
                      value={commissionEditModal.customFilterDiscount}
                      onChange={e => setCommissionEditModal(prev => prev ? { ...prev, customFilterDiscount: e.target.value } : null)}
                      className="w-full p-2 border rounded-lg text-right font-bold bg-white text-gray-800 focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-600 font-medium mb-1">Tỷ lệ hoa hồng</label>
                    <input
                      type="number"
                      step="0.01"
                      value={commissionEditModal.customFilterRate}
                      onChange={e => setCommissionEditModal(prev => prev ? { ...prev, customFilterRate: e.target.value } : null)}
                      className="w-full p-2 border rounded-lg text-right font-bold bg-white text-gray-800 focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                </div>

                {/* Sub-calculation Preview */}
                {(() => {
                  const rev = parseFloat(commissionEditModal.customFilterRevenue) || 0;
                  const disc = parseFloat(commissionEditModal.customFilterDiscount) || 0;
                  const rate = parseFloat(commissionEditModal.customFilterRate) || 0;
                  const net = Math.max(0, rev - disc);
                  const subComm = net > 0 ? Math.max(0, Math.round((net / 1.08) * rate)) : 0;
                  return (
                    <div className="text-[11px] text-blue-800 font-medium bg-blue-100/50 px-3 py-1.5 rounded-lg flex items-center justify-between">
                      <span>Thuần: {formatMoney(Math.round(net / 1.08))}</span>
                      <span>= <strong>{formatMoney(subComm)}</strong></span>
                    </div>
                  );
                })()}
              </div>

              {/* Section 3: Final Override Amount */}
              <div className="bg-amber-50/70 p-4 rounded-xl border border-amber-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-amber-900">3. Số Tiền Hoa Hồng Chốt Thực Nhận (VND)</span>
                  {(() => {
                    const dRev = parseFloat(commissionEditModal.customDeviceRevenue) || 0;
                    const dDisc = parseFloat(commissionEditModal.customDeviceDiscount) || 0;
                    const dRate = parseFloat(commissionEditModal.customDeviceRate) || 0;
                    const lapCost = parseFloat(commissionEditModal.customLapDatCost) || 0;
                    const dNet = Math.max(0, dRev - dDisc);
                    const dComm = dNet > 0 ? Math.max(0, Math.round((dNet / 1.08) * dRate) - lapCost) : 0;

                    const fRev = parseFloat(commissionEditModal.customFilterRevenue) || 0;
                    const fDisc = parseFloat(commissionEditModal.customFilterDiscount) || 0;
                    const fRate = parseFloat(commissionEditModal.customFilterRate) || 0;
                    const fNet = Math.max(0, fRev - fDisc);
                    const fComm = fNet > 0 ? Math.max(0, Math.round((fNet / 1.08) * fRate)) : 0;

                    const autoTotal = dComm + fComm;

                    return (
                      <button
                        type="button"
                        onClick={() => setCommissionEditModal(prev => prev ? { ...prev, customSalesCommission: String(autoTotal) } : null)}
                        className="text-[11px] text-blue-600 hover:text-blue-800 font-bold underline cursor-pointer"
                      >
                        Áp dụng kết quả tính ({formatMoney(autoTotal)})
                      </button>
                    );
                  })()}
                </div>

                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    value={commissionEditModal.customSalesCommission}
                    onChange={e => setCommissionEditModal(prev => prev ? { ...prev, customSalesCommission: e.target.value } : null)}
                    className="flex-1 p-2.5 border border-amber-300 rounded-xl text-lg font-black text-right text-amber-900 bg-white focus:ring-2 focus:ring-amber-500"
                    placeholder="Nhập số tiền hoa hồng chốt..."
                  />
                </div>
              </div>

              {/* Section 4: Note */}
              <div>
                <label className="block text-gray-700 font-bold mb-1">Ghi chú điều chỉnh của Admin</label>
                <textarea
                  rows={2}
                  value={commissionEditModal.note}
                  onChange={e => setCommissionEditModal(prev => prev ? { ...prev, note: e.target.value } : null)}
                  className="w-full p-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-blue-500 text-xs"
                  placeholder="Lý do điều chỉnh hoặc chi tiết bù trừ..."
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="bg-gray-50 p-4 border-t border-gray-100 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  const orig = commissionEditModal.order;
                  setCommissionEditModal(prev => prev ? {
                    ...prev,
                    customDeviceRevenue: String(orig.deviceRevenue || 0),
                    customDeviceDiscount: String(orig.deviceDiscount || 0),
                    customDeviceRate: '0.15',
                    customFilterRevenue: String(orig.filterRevenue || 0),
                    customFilterDiscount: String(orig.filterDiscount || 0),
                    customFilterRate: '0.10',
                    customLapDatCost: String(orig.hasDevice ? (orig.deliveryInstallCostDeducted ?? orig.lapDatCostDeducted ?? 120000) : 0),
                    customSalesCommission: String(orig.calculatedCommission || 0),
                    note: ''
                  } : null);
                }}
                className="px-3 py-2 text-gray-600 hover:text-gray-900 text-xs font-semibold cursor-pointer"
              >
                Khôi phục mặc định
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCommissionEditModal(null)}
                  className="px-4 py-2 bg-white hover:bg-gray-100 border border-gray-200 text-gray-700 font-bold rounded-xl text-xs transition cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={handleSaveCommissionAdjustment}
                  disabled={commissionEditModal.saving}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs transition flex items-center gap-1.5 shadow-sm cursor-pointer"
                >
                  {commissionEditModal.saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  <span>Lưu điều chỉnh</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
