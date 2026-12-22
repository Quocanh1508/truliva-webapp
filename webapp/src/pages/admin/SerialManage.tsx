import React, { useState, useEffect, useRef } from 'react';
import { fetchApi, API_URL } from '../../api/client';
import { usePermission } from '../../context/PermissionContext';
import { isValidPhone, PHONE_ERROR_MSG } from '../../utils/phone';
import ProvinceSelect from '../../components/ProvinceSelect';
import { isValidProvince } from '../../utils/provinces';
import { Hash, Upload, Download, Search, X, Clock, ChevronLeft, ChevronRight, AlertTriangle, CheckCircle, User, Phone, MapPin, Wrench, FileText, Filter, RotateCcw, Sparkles, FolderPlus, Database, ArrowUpDown, ArrowUp, ArrowDown, Layers, Plus, Edit2, Eye, EyeOff, Loader2, Check } from 'lucide-react';
import { useStickyTableHeader } from '../../hooks/useStickyTableHeader';

interface Serial {
  id: string;
  serialNumber: string;
  model: string;
  productLine: string | null;
  status: string;
  activationDate: string | null;
  warrantyExpiryDate: string | null;
  customerConfirmationDate: string | null;
  customerName: string | null;
  customerPhone: string | null;
  address: string | null;
  province: string | null;
  importBatchId: string | null;
  createdAt: string;
  updatedAt?: string;
  invoiceImageUrl?: string | null;
  activatedBy?: string | null;
  promoCode?: string | null;
  rawData?: any;
  importedBy?: {
    fullName?: string;
    username?: string;
    email?: string;
  } | null;
}

interface SerialStats {
  total: number;
  activated: number;
  unactivated: number;
  confirmed: number;
  expired: number;
  valid: number;
}

interface HistoryItem {
  id: string;
  workType: string | null;
  serviceType: string | null;
  customerName: string;
  customerPhone: string;
  province: string;
  address: string | null;
  products: string[];
  spareParts: string[];
  serialNumber: string | null;
  notes: string | null;
  issueType: string | null;
  handlingMethod: string | null;
  approvalStatus: string;
  createdAt: string;
  ktvName: string;
  ktvPhone: string | null;
  orderId: string | null;
}

interface ImportSummary {
  totalRowsProcessed: number;
  importedCount: number;
  skippedCount: number;
  errorCount: number;
}

interface ImportError {
  row: number;
  error: string;
}

interface MachineModelItem {
  id: string;
  model: string;
  productLine: string;
  description: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export default function SerialManage() {
  const { hasPermission } = usePermission();
  const canChangeWarrantyPeriod = hasPermission('SERIAL_EDIT');
  const canExportExcel = hasPermission('SERIAL_EXPORT_EXCEL');

  // Helper to load saved filters from sessionStorage
  const getSavedSerialFilter = (key: string, defaultValue: any) => {
    try {
      const saved = sessionStorage.getItem('truliva_serial_filters');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed[key] !== undefined) return parsed[key];
      }
    } catch (e) {}
    return defaultValue;
  };

  const [serials, setSerials] = useState<Serial[]>([]);
  const [stats, setStats] = useState<SerialStats>({ total: 0, activated: 0, unactivated: 0, confirmed: 0, expired: 0, valid: 0 });
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(() => getSavedSerialFilter('page', 1));
  const [pageSize, setPageSize] = useState<number>(() => getSavedSerialFilter('pageSize', 50));
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState(() => getSavedSerialFilter('search', ''));
  const [statusFilter, setStatusFilter] = useState(() => getSavedSerialFilter('statusFilter', ''));
  const [searchInput, setSearchInput] = useState(() => getSavedSerialFilter('search', ''));

  // Batch states
  const [batches, setBatches] = useState<{ batchId: string; count: number }[]>([]);
  const [batchFilter, setBatchFilter] = useState(() => getSavedSerialFilter('batchFilter', ''));

  // Sort states
  const [sortBy, setSortBy] = useState<string>(() => getSavedSerialFilter('sortBy', 'updatedAt'));
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(() => getSavedSerialFilter('sortOrder', 'desc'));

  // Save filters to sessionStorage on change
  useEffect(() => {
    sessionStorage.setItem('truliva_serial_filters', JSON.stringify({
      search,
      statusFilter,
      batchFilter,
      sortBy,
      sortOrder,
      page,
      pageSize,
    }));
  }, [search, statusFilter, batchFilter, sortBy, sortOrder, page, pageSize]);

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
    dependencies: [serials.length, page, pageSize, loading],
  });
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [rollingBack, setRollingBack] = useState<string | null>(null);

  // Import state
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ summary: ImportSummary; errors: ImportError[] } | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Detail modal
  const [selectedSerial, setSelectedSerial] = useState<Serial | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [focusWarrantyDateOnOpen, setFocusWarrantyDateOnOpen] = useState(false);

  // Form states for approval & manual activation
  const [promosList, setPromosList] = useState<any[]>([]);
  const [policiesList, setPoliciesList] = useState<any[]>([]);
  const [manualStartDate, setManualStartDate] = useState(new Date().toISOString().substring(0, 10));
  const [selectedPromoCode, setSelectedPromoCode] = useState('');
  const [submittingApprove, setSubmittingApprove] = useState(false);

  // Machine Model states
  const [showModelModal, setShowModelModal] = useState(false);
  const [machineModels, setMachineModels] = useState<MachineModelItem[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [formModelCode, setFormModelCode] = useState('');
  const [formProductLine, setFormProductLine] = useState('');
  const [submittingModel, setSubmittingModel] = useState(false);
  const [modelFormError, setModelFormError] = useState('');
  const [modelSuccessMsg, setModelSuccessMsg] = useState('');

  // Zalo OA state
  const [zaloStatus, setZaloStatus] = useState<any>(null);

  // Thêm nhanh 1 serial (Serial + Model) để KTV đóng ca
  const [createForm, setCreateForm] = useState<{ serialNumber: string; model: string; productLine: string } | null>(null);
  const [creatingSerial, setCreatingSerial] = useState(false);

  const handleCreateSerial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm) return;
    if (!createForm.serialNumber.trim() || !createForm.model.trim()) {
      alert('Vui lòng nhập Số Serial và Model (*).');
      return;
    }
    setCreatingSerial(true);
    try {
      const data = await fetchApi('/serials', { method: 'POST', body: JSON.stringify(createForm) });
      alert(`Đã thêm Serial ${data.serial?.serialNumber || ''}!`);
      setCreateForm(null);
      loadSerials();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Lỗi khi thêm Serial');
    } finally {
      setCreatingSerial(false);
    }
  };

  const loadBatches = async () => {
    try {
      const data = await fetchApi('/serials/batches');
      if (data && data.success) {
        setBatches(data.batches || []);
      }
    } catch (err) {
      console.error('Lỗi tải danh sách lô:', err);
    }
  };

  const loadZaloStatus = async () => {
    try {
      const data = await fetchApi('/serials/zalo/status');
      setZaloStatus(data);
    } catch (err) {
      console.error('Lỗi tải trạng thái Zalo:', err);
    }
  };

  const loadMachineModels = async () => {
    setLoadingModels(true);
    try {
      const data = await fetchApi('/serials/models');
      if (data && data.success) {
        setMachineModels(data.models || []);
      }
    } catch (err: any) {
      console.error('Lỗi tải danh sách model:', err);
    } finally {
      setLoadingModels(false);
    }
  };

  const resetModelForm = () => {
    setEditingModelId(null);
    setFormModelCode('');
    setFormProductLine('');
    setModelFormError('');
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setModelFormError('');
    setModelSuccessMsg('');

    if (!formModelCode.trim()) {
      setModelFormError('Vui lòng nhập Mã Model');
      return;
    }
    if (!formProductLine.trim()) {
      setModelFormError('Vui lòng nhập Tên Dòng máy');
      return;
    }

    setSubmittingModel(true);
    try {
      if (editingModelId) {
        const res = await fetchApi(`/serials/models/${editingModelId}`, {
          method: 'PUT',
          body: JSON.stringify({
            model: formModelCode.trim().toUpperCase(),
            productLine: formProductLine.trim(),
          }),
        });
        if (res && res.success) {
          setModelSuccessMsg(`Đã cập nhật model ${formModelCode.trim().toUpperCase()} thành công!`);
          resetModelForm();
          await loadMachineModels();
        } else {
          setModelFormError(res?.error || 'Không thể cập nhật model');
        }
      } else {
        const res = await fetchApi('/serials/models', {
          method: 'POST',
          body: JSON.stringify({
            model: formModelCode.trim().toUpperCase(),
            productLine: formProductLine.trim(),
          }),
        });
        if (res && res.success) {
          setModelSuccessMsg(`Đã thêm model ${formModelCode.trim().toUpperCase()} thành công! Dropdown Excel mẫu đã tự động cập nhật.`);
          resetModelForm();
          await loadMachineModels();
        } else {
          setModelFormError(res?.error || 'Không thể tạo model');
        }
      }
    } catch (err: any) {
      setModelFormError(err.message || 'Lỗi khi lưu model');
    } finally {
      setSubmittingModel(false);
    }
  };

  const handleToggleActiveModel = async (item: MachineModelItem) => {
    try {
      if (item.isActive) {
        if (!confirm(`Bạn có chắc muốn ẩn model "${item.model}"? Model này sẽ không còn hiển thị trong dropdown file Excel mẫu.`)) {
          return;
        }
        const res = await fetchApi(`/serials/models/${item.id}`, { method: 'DELETE' });
        if (res && res.success) {
          await loadMachineModels();
        }
      } else {
        const res = await fetchApi(`/serials/models/${item.id}`, {
          method: 'PUT',
          body: JSON.stringify({ isActive: true }),
        });
        if (res && res.success) {
          await loadMachineModels();
        }
      }
    } catch (err: any) {
      alert('Lỗi cập nhật trạng thái model: ' + err.message);
    }
  };

  const handleStartEditModel = (item: MachineModelItem) => {
    setEditingModelId(item.id);
    setFormModelCode(item.model);
    setFormProductLine(item.productLine);
    setModelFormError('');
    setModelSuccessMsg('');
  };

  const handleConnectZalo = () => {
    const width = 600;
    const height = 700;
    const left = window.screen.width / 2 - width / 2;
    const top = window.screen.height / 2 - height / 2;
    
    const popup = window.open(
      `${API_URL}/serials/zalo/authorize`,
      'Liên kết Zalo OA',
      `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes,status=yes`
    );

    const timer = setInterval(() => {
      if (!popup || popup.closed) {
        clearInterval(timer);
        loadZaloStatus();
      }
    }, 1000);
  };

  useEffect(() => {
    const fetchPromos = async () => {
      try {
        const data = await fetchApi('/promos');
        setPromosList(data || []);
      } catch (err) {
        console.error('Lỗi tải danh sách khuyến mãi', err);
      }
    };
    const fetchPolicies = async () => {
      try {
        const data = await fetchApi('/serials/policies');
        setPoliciesList(data || []);
      } catch (err) {
        console.error('Lỗi tải chính sách bảo hành', err);
      }
    };
    fetchPromos();
    fetchPolicies();
    loadZaloStatus();
    loadBatches();
  }, []);

  // ESC Key listener: Thoát cửa sổ Chi tiết serial hoặc Import/Batch modal không lưu
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedSerial) {
          setSelectedSerial(null);
          return;
        }
        if (showImportModal && !importing) {
          setShowImportModal(false);
          setImportResult(null);
          return;
        }
        if (showBatchModal) {
          setShowBatchModal(false);
          return;
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedSerial, showImportModal, importing, showBatchModal]);

  const calculateExpiryDate = (activationDateStr: string | null, modelName: string, selectedPromoCodeStr: string | null) => {
    if (!activationDateStr) return null;

    const startDate = new Date(activationDateStr);
    if (isNaN(startDate.getTime())) return null;

    // 1. Tính toán thời gian bảo hành tiêu chuẩn (mặc định 12 tháng)
    let standardMonths = 12;
    const matchedPolicy = policiesList.find(p => 
      modelName.toLowerCase().includes(p.modelKeyword.toLowerCase())
    );
    if (matchedPolicy) {
      standardMonths = matchedPolicy.warrantyMonths;
    }

    // 2. Tính toán thời gian khuyến mãi cộng thêm
    let promoMonths = 0;
    if (selectedPromoCodeStr) {
      const promo = promosList.find(p => p.code === selectedPromoCodeStr);
      if (promo) {
        promoMonths = promo.promoMonths;
      }
    }

    const totalMonths = standardMonths + promoMonths;
    const expiryDate = new Date(startDate);
    expiryDate.setMonth(expiryDate.getMonth() + totalMonths);
    return expiryDate.toISOString();
  };

  const handleApproveWarranty = async (serialId: string) => {
    setSubmittingApprove(true);
    try {
      await fetchApi(`/serials/${serialId}/approve-warranty`, {
        method: 'POST',
        body: JSON.stringify({
          manualStartDate: manualStartDate,
          promoCode: selectedPromoCode || null
        })
      });
      alert('Đã phê duyệt bảo hành thành công!');
      setSelectedSerial(null);
      loadSerials();
    } catch (err: any) {
      console.error(err);
      alert(err.message || 'Lỗi khi phê duyệt bảo hành');
    } finally {
      setSubmittingApprove(false);
    }
  };



  const handleConfirmRestore = async (serial: Serial) => {
    const isConfirmed = window.confirm(`Bạn có chắc chắn muốn khôi phục Serial ${serial.serialNumber} về trạng thái chưa kích hoạt? Toàn bộ thông tin bảo hành và khách hàng sẽ bị xóa sạch.`);
    if (!isConfirmed) return;

    try {
      await fetchApi(`/serials/${serial.id}/restore`, {
        method: 'POST'
      });
      alert('Đã khôi phục Serial về trạng thái chưa kích hoạt thành công!');
      if (selectedSerial && selectedSerial.id === serial.id) {
        setSelectedSerial(null);
      }
      loadSerials();
    } catch (err: any) {
      console.error(err);
      alert(err.message || 'Lỗi khi khôi phục Serial');
    }
  };

  const handleSaveSerialDetails = async () => {
    if (!selectedSerial) return;
    
    if (!selectedSerial.status) {
      alert('Vui lòng chọn Trạng thái (*).');
      return;
    }
    if (!selectedSerial.activatedBy) {
      alert('Vui lòng chọn Kích hoạt bởi / Chức danh (*).');
      return;
    }
    if (!selectedSerial.customerName || !selectedSerial.customerName.trim()) {
      alert('Vui lòng nhập Tên khách hàng (*).');
      return;
    }
    if (!selectedSerial.customerPhone || !selectedSerial.customerPhone.trim()) {
      alert('Vui lòng nhập Số điện thoại (*).');
      return;
    }
    if (!isValidPhone(selectedSerial.customerPhone)) {
      alert(PHONE_ERROR_MSG);
      return;
    }
    if (!selectedSerial.address || !selectedSerial.address.trim()) {
      alert('Vui lòng nhập Địa chỉ cụ thể (*).');
      return;
    }
    if (!selectedSerial.province || !selectedSerial.province.trim() || !isValidProvince(selectedSerial.province)) {
      alert('Vui lòng chọn Tỉnh / Thành phố (*) hợp lệ từ danh sách Pancake POS.');
      return;
    }
    if (!selectedSerial.activationDate) {
      alert('Vui lòng chọn Ngày kích hoạt bảo hành (*).');
      return;
    }
    if (!selectedSerial.warrantyExpiryDate) {
      alert('Vui lòng chọn Ngày hết hạn bảo hành (*).');
      return;
    }
    
    setSubmittingApprove(true);
    try {
      await fetchApi(`/serials/${selectedSerial.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          serialNumber: selectedSerial.serialNumber,
          model: selectedSerial.model,
          productLine: selectedSerial.productLine,
          status: selectedSerial.status,
          customerName: selectedSerial.customerName,
          customerPhone: selectedSerial.customerPhone,
          address: selectedSerial.address,
          province: selectedSerial.province,
          activationDate: selectedSerial.activationDate,
          warrantyExpiryDate: selectedSerial.warrantyExpiryDate,
          customerConfirmationDate: selectedSerial.customerConfirmationDate,
          activatedBy: selectedSerial.activatedBy,
          importBatchId: selectedSerial.importBatchId,
          promoCode: selectedSerial.promoCode
        })
      });
      
      alert('Cập nhật thông tin Serial thành công!');
      setSelectedSerial(null);
      loadSerials();
    } catch (err: any) {
      console.error(err);
      alert(err.message || 'Lỗi khi cập nhật Serial');
    } finally {
      setSubmittingApprove(false);
    }
  };

  const tableColumns = [
    { label: 'Serial/ Model', sortKey: 'serialNumber' },
    { label: 'Dòng máy', sortKey: null },
    { label: 'Thông tin khách hàng', sortKey: 'customerName' },
    { label: 'Trạng thái', sortKey: null },
    { label: 'Ngày kích hoạt', sortKey: 'activationDate' },
    { label: 'Ngày hết hạn bảo hành', sortKey: 'warrantyExpiryDate' },
  ];

  const handleSortToggle = (field: string) => {
    if (sortBy === field) {
      setSortOrder(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      if (field === 'warrantyExpiryDate') {
        setSortOrder('asc');
      } else if (field === 'serialNumber' || field === 'customerName') {
        setSortOrder('asc');
      } else {
        setSortOrder('desc');
      }
    }
    setPage(1);
  };

  const loadSerials = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', String(pageSize));
      if (search) params.set('search', search);
      if (statusFilter) params.set('status', statusFilter);
      if (batchFilter) params.set('batch', batchFilter);
      if (sortBy) params.set('sortBy', sortBy);
      if (sortOrder) params.set('sortOrder', sortOrder);

      const data = await fetchApi(`/serials?${params.toString()}`);
      setSerials(data.serials || []);
      setStats(data.stats || { total: 0, activated: 0, unactivated: 0, confirmed: 0, expired: 0 });
      setTotalPages(data.pagination?.totalPages || 1);
    } catch (err: any) {
      console.error('Lỗi tải danh sách serial:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadSerials(); }, [page, pageSize, search, statusFilter, batchFilter, sortBy, sortOrder]);

  const handleSearch = () => {
    setPage(1);
    setSearch(searchInput);
  };

  const handleImport = async (file: File) => {
    setImporting(true);
    setImportResult(null);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const token = localStorage.getItem('session_token');
      const response = await fetch(`${API_URL}/serials/import`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Lỗi import');
      }

      setImportResult({ summary: data.summary, errors: data.errors || [] });
      loadSerials();
      loadBatches();
    } catch (err: any) {
      setImportResult({
        summary: { totalRowsProcessed: 0, importedCount: 0, skippedCount: 0, errorCount: 1 },
        errors: [{ row: 0, error: err.message }],
      });
    } finally {
      setImporting(false);
    }
  };

  const handleRollbackBatch = async (batchId: string) => {
    if (!window.confirm(`Bạn có chắc chắn muốn rollback (hoàn tác) toàn bộ Lô import "${batchId}"? Tất cả các serial mới tạo thuộc lô này sẽ bị xóa bỏ và các serial bị cập nhật sẽ được khôi phục về trạng thái cũ.`)) {
      return;
    }

    setRollingBack(batchId);
    try {
      const token = localStorage.getItem('session_token');
      const response = await fetch(`${API_URL}/serials/rollback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ batchId })
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Lỗi rollback');
      }

      alert(data.message || 'Rollback lô thành công!');
      
      // Reset filter if we rolled back the currently filtered batch
      if (batchFilter === batchId) {
        setBatchFilter('');
      }

      // Reload data
      loadBatches();
      loadSerials();
    } catch (err: any) {
      alert('Lỗi rollback: ' + err.message);
    } finally {
      setRollingBack(null);
    }
  };

  const handleExport = async () => {
    try {
      const token = localStorage.getItem('session_token');
      const response = await fetch(`${API_URL}/serials/export`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error('Export failed');
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `serial_export_${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert('Lỗi xuất file: ' + err.message);
    }
  };

  const handleDownloadTemplate = async () => {
    try {
      const token = localStorage.getItem('session_token');
      const response = await fetch(`${API_URL}/serials/import-template`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error('Không thể tải file mẫu');
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'template_import_serial.xlsx';
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert('Lỗi tải file mẫu: ' + err.message);
    }
  };

  const openDetail = async (serial: Serial, focusWarranty = false) => {
    const initialStatus = serial.status === 'Chưa kích hoạt' ? '' : (serial.status || '');
    const initialActBy = serial.activatedBy || '';

    setSelectedSerial({
      ...serial,
      status: initialStatus,
      activatedBy: initialActBy
    });
    setFocusWarrantyDateOnOpen(focusWarranty);
    setLoadingDetail(true);
    setHistory([]);
    setManualStartDate(new Date().toISOString().substring(0, 10));
    setSelectedPromoCode('');
    try {
      const data = await fetchApi(`/serials/${serial.id}`);
      const s = data.serial;
      if (s) {
        setSelectedSerial({
          ...s,
          status: s.status === 'Chưa kích hoạt' ? '' : (s.status || ''),
          activatedBy: s.activatedBy || ''
        });
      }
      setHistory(data.history || []);
    } catch (err: any) {
      console.error('Lỗi tải chi tiết serial:', err);
    } finally {
      setLoadingDetail(false);
    }
  };

  const formatDate = (d: string | null) => {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
  };

  const formatDateTime = (d: string | null) => {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('vi-VN', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  };

  const getStatusBadge = (status: string) => {
    const styles: Record<string, { bg: string; color: string; icon: any }> = {
      'Đã kích hoạt': { bg: '#dcfce7', color: '#15803d', icon: <CheckCircle size={14} /> },
      'KH xác nhận': { bg: '#dcfce7', color: '#15803d', icon: <User size={14} /> },
      'Chưa kích hoạt': { bg: '#fef3c7', color: '#b45309', icon: <AlertTriangle size={14} /> },
      'Chờ duyệt': { bg: '#fee2e2', color: '#b91c1c', icon: <Clock size={14} /> },
      'Đã hết hạn': { bg: '#f1f5f9', color: '#64748b', icon: <AlertTriangle size={14} /> },
    };
    const s = styles[status] || { bg: '#f3f4f6', color: '#374151', icon: null };
    return (
      <span style={{
        display: 'inline-flex', alignItems: 'center', gap: 4,
        padding: '3px 10px', borderRadius: 12,
        backgroundColor: s.bg, color: s.color,
        fontSize: 12, fontWeight: 600,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}>
        {s.icon} {status}
      </span>
    );
  };

  const getApprovalBadge = (status: string) => {
    if (status === 'APPROVED') return <span style={{ color: '#16a34a', fontWeight: 600, fontSize: 12 }}>✓ Đã duyệt</span>;
    if (status === 'PENDING') return <span style={{ color: '#d97706', fontWeight: 600, fontSize: 12 }}>⏳ Chờ duyệt</span>;
    if (status === 'REJECTED') return <span style={{ color: '#dc2626', fontWeight: 600, fontSize: 12 }}>✗ Từ chối</span>;
    return <span style={{ fontSize: 12 }}>{status}</span>;
  };

  return (
    <div className="p-3 sm:p-5 max-w-[1400px] mx-auto w-full overflow-x-clip">
      {/* Header */}
      <div className="flex items-center gap-2.5 sm:gap-3 mb-3 sm:mb-6">
        <Hash className="w-6 h-6 sm:w-7 sm:h-7 text-[#4472C4]" />
        <h1 className="m-0 text-xl sm:text-2xl font-bold text-slate-800">Quản lý Serial</h1>
      </div>

      {/* Stats Cards - Tầng 1: Tổng thể (Lưới 2x2 trên mobile, 4 cột trên desktop) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-4 mb-2 sm:mb-3">
        {[
          { label: 'Tổng Serial', value: stats.total, color: '#4472C4', bg: '#dbeafe' },
          { label: 'Đã kích hoạt', value: stats.activated, color: '#16a34a', bg: '#dcfce7' },
          { label: 'KH xác nhận', value: stats.confirmed, color: '#1e40af', bg: '#e0e7ff' },
          { label: 'Chưa kích hoạt', value: stats.unactivated, color: '#d97706', bg: '#fef3c7' },
        ].map((stat, i) => (
          <div key={i} className="bg-white rounded-xl px-3 py-2 sm:p-4 border border-slate-200 shadow-xs flex items-center justify-between gap-2 sm:block">
            <div className="text-[11px] sm:text-sm text-slate-500 sm:mb-1 font-medium leading-tight">{stat.label}</div>
            <div className="text-base sm:text-2xl font-bold shrink-0" style={{ color: stat.color }}>{stat.value.toLocaleString()}</div>
          </div>
        ))}
      </div>

      {/* Stats Cards - Tầng 2: Chi tiết bảo hành */}
      <div className="mb-3 sm:mb-6">
        <div className="text-[11px] sm:text-xs text-slate-400 font-semibold mb-1.5 sm:mb-2 px-1">
          Trong đó (Đã kích hoạt + KH xác nhận = {(stats.activated + stats.confirmed).toLocaleString()}):
        </div>
        <div className="grid grid-cols-2 gap-2 sm:gap-3 max-w-md">
          <div className="bg-white rounded-xl px-3 py-2 sm:p-3 border-2 border-emerald-300 shadow-2xs flex items-center gap-2 sm:gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
            <div className="flex-1 flex items-center justify-between gap-2 sm:block">
              <div className="text-[11px] sm:text-xs text-slate-500 leading-tight">Còn hạn BH</div>
              <div className="text-base sm:text-xl font-bold text-emerald-600">{stats.valid.toLocaleString()}</div>
            </div>
          </div>
          <div className="bg-white rounded-xl px-3 py-2 sm:p-3 border-2 border-slate-300 shadow-2xs flex items-center gap-2 sm:gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-slate-400 shrink-0" />
            <div className="flex-1 flex items-center justify-between gap-2 sm:block">
              <div className="text-[11px] sm:text-xs text-slate-500 leading-tight">Đã hết hạn BH</div>
              <div className="text-base sm:text-xl font-bold text-slate-500">{stats.expired.toLocaleString()}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Toolbar: Tối ưu 2 tầng chuẩn responsive không vỡ layout */}
      <div className="flex flex-col gap-2 sm:gap-3 mb-3 sm:mb-4 w-full">
        {/* Hàng 1: Tìm kiếm & Bộ lọc */}
        <div className="flex flex-wrap items-center gap-2 w-full">
          {/* Search */}
          <div className="flex items-center gap-2 bg-white border border-slate-300 rounded-lg px-3 py-2 w-full sm:w-72 sm:max-w-xs shrink-0 shadow-2xs">
            <Search size={18} className="text-slate-400 shrink-0" />
            <input
              type="text"
              placeholder="Tìm serial, tên KH, SĐT..."
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleSearch()}
              className="border-none outline-none flex-1 text-sm text-slate-700 bg-transparent min-w-0"
            />
            {searchInput && (
              <button
                onClick={() => { setSearchInput(''); setSearch(''); setPage(1); }}
                className="bg-transparent border-none cursor-pointer p-0 text-slate-400 hover:text-slate-600"
              >
                <X size={16} />
              </button>
            )}
          </div>

          {/* Nhóm Filter Dropdown (Cuộn ngang trơn tru trên mobile nếu hẹp) */}
          <div className="grid grid-cols-3 sm:flex items-center gap-1.5 sm:gap-2 w-full sm:w-auto">
            {/* Status filter */}
            <div className="relative min-w-0 sm:shrink-0">
              <select
                value={statusFilter}
                onChange={e => { setStatusFilter(e.target.value); setPage(1); }}
                className="w-full sm:w-auto py-2 pl-2 sm:pl-3 pr-6 sm:pr-8 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm text-slate-700 cursor-pointer appearance-none truncate shadow-2xs focus:ring-2 focus:ring-blue-500/20"
              >
                <option value="">Mọi trạng thái</option>
                <option value="Chưa kích hoạt">Chưa kích hoạt</option>
                <option value="Đã kích hoạt">Đã kích hoạt</option>
                <option value="KH xác nhận">KH xác nhận</option>
                <option value="Chờ duyệt">Chờ duyệt</option>
                <option value="Đã hết hạn">Đã hết hạn</option>
              </select>
              <Filter size={14} className="absolute right-1.5 sm:right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400" />
            </div>

            {/* Batch filter */}
            <div className="relative min-w-0 sm:shrink-0">
              <select
                value={batchFilter}
                onChange={e => { setBatchFilter(e.target.value); setPage(1); }}
                className="w-full sm:w-auto py-2 pl-2 sm:pl-3 pr-6 sm:pr-8 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm text-slate-700 cursor-pointer appearance-none sm:max-w-[160px] truncate shadow-2xs focus:ring-2 focus:ring-blue-500/20"
              >
                <option value="">Mọi lô import</option>
                {batches.map(b => (
                  <option key={b.batchId} value={b.batchId}>
                    {b.batchId} ({b.count} máy)
                  </option>
                ))}
              </select>
              <Filter size={14} className="absolute right-1.5 sm:right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400" />
            </div>

            {/* Quick Sort selector */}
            <div className="relative min-w-0 sm:shrink-0">
              <select
                value={`${sortBy}:${sortOrder}`}
                onChange={e => {
                  const [field, order] = e.target.value.split(':');
                  setSortBy(field);
                  setSortOrder(order as 'asc' | 'desc');
                  setPage(1);
                }}
                className="w-full sm:w-auto py-2 pl-2 sm:pl-3 pr-6 sm:pr-8 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm text-slate-700 cursor-pointer appearance-none sm:max-w-[160px] truncate shadow-2xs focus:ring-2 focus:ring-blue-500/20"
                title="Tiêu chí sắp xếp danh sách"
              >
                <option value="updatedAt:desc">Mới cập nhật</option>
                <option value="activationDate:desc">Mới kích hoạt</option>
                <option value="warrantyExpiryDate:asc">Sắp hết hạn BH</option>
                <option value="warrantyExpiryDate:desc">Hết hạn BH xa nhất</option>
                <option value="serialNumber:asc">Serial (A → Z)</option>
                <option value="serialNumber:desc">Serial (Z → A)</option>
                <option value="createdAt:desc">Ngày nhập mới nhất</option>
                <option value="createdAt:asc">Ngày nhập cũ nhất</option>
                <option value="customerName:asc">Tên KH (A → Z)</option>
              </select>
              <ArrowUpDown size={14} className="absolute right-1.5 sm:right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400" />
            </div>
          </div>
        </div>

        {/* Hàng 2: Nút thao tác (Cuộn ngang êm ái trên mobile, không tràn màn hình) */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 max-w-full">
          {/* Rollback batch button */}
          <button
            onClick={() => setShowBatchModal(true)}
            className="flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg bg-red-500 hover:bg-red-600 text-white border-none text-xs sm:text-sm font-semibold cursor-pointer shrink-0 whitespace-nowrap shadow-2xs"
            title="Quản lý các lô đã import và hoàn tác (Rollback)"
          >
            <RotateCcw size={14} className="shrink-0" /> Lịch sử Lô
          </button>

          {/* Quản lý Model button */}
          {hasPermission('SERIAL_IMPORT_EXCEL') && (
            <button
              onClick={() => {
                setShowModelModal(true);
                loadMachineModels();
              }}
              className="flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg bg-[#1B3A6B] hover:bg-[#2A518E] text-white border-none text-xs sm:text-sm font-semibold cursor-pointer shrink-0 whitespace-nowrap shadow-2xs transition-colors"
              title="Khai báo và quản lý danh sách Model máy để đồng bộ dropdown Excel"
            >
              <Layers size={14} className="shrink-0" /> <span className="hidden sm:inline">Quản lý </span>Model
            </button>
          )}

          {/* Thêm nhanh 1 serial chưa có trong hệ thống */}
          {hasPermission('SERIAL_VIEW') && (
            <button
              onClick={() => {
                setCreateForm({ serialNumber: '', model: '', productLine: '' });
                if (machineModels.length === 0) loadMachineModels();
              }}
              className="flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white border-none text-xs sm:text-sm font-semibold cursor-pointer shrink-0 whitespace-nowrap shadow-2xs"
              title="Thêm nhanh serial chưa có trong hệ thống để KTV đóng ca, không cần file Excel"
            >
              <Plus size={14} className="shrink-0" /> Thêm Serial
            </button>
          )}

          {/* Import button */}
          {hasPermission('SERIAL_IMPORT_EXCEL') && (
            <button
              onClick={() => setShowImportModal(true)}
              className="flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white border-none text-xs sm:text-sm font-semibold cursor-pointer shrink-0 whitespace-nowrap shadow-2xs"
            >
              <Upload size={14} className="shrink-0" /> Import<span className="hidden sm:inline"> Excel</span>
            </button>
          )}

          {/* Export button (Chỉ dành cho Admin/Dev) */}
          {canExportExcel && (
            <button
              onClick={handleExport}
              className="flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs sm:text-sm font-semibold cursor-pointer shrink-0 whitespace-nowrap shadow-2xs"
            >
              <Download size={14} className="shrink-0" /> Xuất<span className="hidden sm:inline"> Excel</span>
            </button>
          )}

          {/* Zalo OA OAuth Button */}
          <button
            onClick={handleConnectZalo}
            className={`flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg text-white border-none text-xs sm:text-sm font-semibold cursor-pointer shrink-0 whitespace-nowrap shadow-2xs ${zaloStatus?.isConnected ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-500 hover:bg-rose-600'}`}
          >
            <Sparkles size={14} className="shrink-0" /> <span className="hidden sm:inline">{zaloStatus?.isConnected ? 'Đã kết nối Zalo OA' : 'Kết nối Zalo OA'}</span><span className="sm:hidden">{zaloStatus?.isConnected ? 'Zalo OA ✓' : 'Zalo OA'}</span>
          </button>
        </div>
      </div>

      {/* Table */}
      {isStickyHeaderVisible && (
        <div
          className="hidden md:block fixed z-40 bg-[#f8fafc] shadow-lg border-b border-slate-300 overflow-hidden pointer-events-auto select-none rounded-t-xl"
          style={{
            top: `${stickyTopOffset}px`,
            left: `${tableBounds.left}px`,
            width: `${tableBounds.width}px`,
          }}
          {...floatingHeaderTouchProps}
        >
          <table
            style={{
              width: `${tableRef.current?.getBoundingClientRect().width || tableBounds.width}px`,
              minWidth: `${tableRef.current?.getBoundingClientRect().width || tableBounds.width}px`,
              transform: `translateX(-${tableScrollLeft}px)`,
              borderCollapse: 'collapse',
              fontSize: 14,
              pointerEvents: 'auto',
            }}
          >
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                {tableColumns.map((col, i) => (
                  <th
                    key={col.label}
                    onClick={() => col.sortKey && handleSortToggle(col.sortKey)}
                    style={{
                      padding: '12px 16px',
                      textAlign: 'left',
                      fontWeight: 600,
                      color: col.sortKey && sortBy === col.sortKey ? '#1d4ed8' : '#475569',
                      whiteSpace: 'nowrap',
                      background: '#f8fafc',
                      width: colWidths[i] ? `${colWidths[i]}px` : undefined,
                      minWidth: colWidths[i] ? `${colWidths[i]}px` : undefined,
                      maxWidth: colWidths[i] ? `${colWidths[i]}px` : undefined,
                      cursor: col.sortKey ? 'pointer' : 'default',
                      userSelect: 'none',
                    }}
                    title={col.sortKey ? `Bấm để sắp xếp theo ${col.label}` : undefined}
                  >
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>{col.label}</span>
                      {col.sortKey && (
                        sortBy === col.sortKey ? (
                          sortOrder === 'asc' ? (
                            <ArrowUp size={14} style={{ color: '#2563eb' }} />
                          ) : (
                            <ArrowDown size={14} style={{ color: '#2563eb' }} />
                          )
                        ) : (
                          <ArrowUpDown size={13} style={{ color: '#94a3b8', opacity: 0.4 }} />
                        )
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
          </table>
        </div>
      )}

      {/* Table: Bao bọc trong card full width và cuộn ngang an toàn */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs w-full max-w-full">
        {/* Mobile: danh sách dạng thẻ thay cho bảng */}
        <div className="md:hidden divide-y divide-slate-200">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-400">Đang tải...</div>
          ) : serials.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">Không có dữ liệu serial</div>
          ) : serials.map(s => {
            const isExpired = !!s.warrantyExpiryDate && new Date(s.warrantyExpiryDate).getTime() < new Date().getTime();
            const activatedByLabel = s.activatedBy === 'CUSTOMER' ? 'Khách hàng' : s.activatedBy === 'KTV' ? 'Kỹ thuật viên' : s.activatedBy === 'ADMIN' ? 'Quản trị viên' : s.activatedBy;
            return (
              <div key={s.id} className="p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-[14px] text-blue-800 break-all">{s.serialNumber}</div>
                    <div className="text-xs text-slate-600 mt-0.5">
                      <span className="font-medium">{s.productLine || s.model}</span>
                      {s.productLine && s.model && s.productLine !== s.model && (
                        <span className="text-red-600"> · {s.model}</span>
                      )}
                    </div>
                  </div>
                  {getStatusBadge(isExpired ? 'Đã hết hạn' : s.status)}
                </div>

                {(s.customerName || s.customerPhone || s.address || s.province) && (
                  <div className="mt-2 flex flex-col gap-1 text-xs text-slate-700">
                    {(s.customerName || s.customerPhone) && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <User size={13} className="text-slate-400 shrink-0" />
                        {s.customerName && <span className="font-semibold text-blue-700">{s.customerName}</span>}
                        {s.customerPhone && (
                          <a href={`tel:${s.customerPhone}`} className="font-semibold text-teal-700 no-underline">
                            {s.customerName ? '· ' : ''}{s.customerPhone}
                          </a>
                        )}
                      </div>
                    )}
                    {(s.address || s.province) && (
                      <div className="flex items-start gap-1.5">
                        <MapPin size={13} className="text-slate-400 shrink-0 mt-px" />
                        <span className="line-clamp-2">{[s.address, s.province].filter(Boolean).join(', ')}</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5 text-xs">
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold uppercase text-slate-400">Kích hoạt</div>
                    <div className="font-medium text-slate-700">{formatDate(s.activationDate)}</div>
                    {activatedByLabel && <div className="text-[11px] text-blue-600 truncate">{activatedByLabel}</div>}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold uppercase text-slate-400">Hết hạn BH</div>
                    <div className="font-semibold text-red-600">{formatDate(s.warrantyExpiryDate)}</div>
                    {s.customerConfirmationDate && (
                      <div className="text-[11px] text-teal-700 truncate">KH xác nhận {formatDate(s.customerConfirmationDate)}</div>
                    )}
                  </div>
                </div>

                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="min-w-0 text-[11px] text-slate-400 truncate">
                    {s.importBatchId ? <>Lô <span className="font-mono text-slate-500">{s.importBatchId}</span></> : `Tạo ${formatDate(s.createdAt)}`}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => openDetail(s, false)}
                      className="flex items-center gap-1 px-2 h-7 rounded-md border border-slate-300 bg-white text-[11px] font-medium text-slate-600"
                      title="Chỉnh sửa thông tin"
                    >
                      <FolderPlus size={13} /> Sửa
                    </button>
                    <button
                      onClick={() => handleConfirmRestore(s)}
                      className="flex items-center justify-center w-7 h-7 rounded-md border border-slate-300 bg-white text-slate-500"
                      title="Khôi phục trạng thái"
                    >
                      <RotateCcw size={13} />
                    </button>
                    <button
                      onClick={() => openDetail(s, true)}
                      className={`flex items-center justify-center w-7 h-7 rounded-md border border-slate-300 bg-white ${canChangeWarrantyPeriod ? 'text-slate-500' : 'text-slate-300 cursor-not-allowed'}`}
                      title="Thay đổi thời gian bảo hành"
                    >
                      <Database size={13} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div
          ref={tableWrapperRef}
          className="hidden md:block overflow-x-auto relative w-full"
          style={{
            WebkitOverflowScrolling: 'touch',
          }}
        >
          <table ref={tableRef} style={{ width: '100%', minWidth: '980px', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead ref={realTheadRef} style={{ position: 'sticky', top: 0, zIndex: 20 }}>
              <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                {tableColumns.map(col => (
                  <th
                    key={col.label}
                    onClick={() => col.sortKey && handleSortToggle(col.sortKey)}
                    style={{
                      padding: '12px 16px', textAlign: 'left',
                      fontWeight: 600,
                      color: col.sortKey && sortBy === col.sortKey ? '#1d4ed8' : '#475569',
                      whiteSpace: 'nowrap',
                      position: 'sticky', top: 0, zIndex: 20,
                      background: '#f8fafc', borderBottom: '2px solid #e2e8f0',
                      cursor: col.sortKey ? 'pointer' : 'default',
                      userSelect: 'none',
                    }}
                    title={col.sortKey ? `Bấm để sắp xếp theo ${col.label}` : undefined}
                  >
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>{col.label}</span>
                      {col.sortKey && (
                        sortBy === col.sortKey ? (
                          sortOrder === 'asc' ? (
                            <ArrowUp size={14} style={{ color: '#2563eb' }} />
                          ) : (
                            <ArrowDown size={14} style={{ color: '#2563eb' }} />
                          )
                        ) : (
                          <ArrowUpDown size={13} style={{ color: '#94a3b8', opacity: 0.4 }} />
                        )
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={6} style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}>Đang tải...</td></tr>
              ) : serials.length === 0 ? (
                <tr><td colSpan={6} style={{ padding: 40, textAlign: 'center', color: '#94a3b8' }}>Không có dữ liệu serial</td></tr>
              ) : serials.map(s => (
                <React.Fragment key={s.id}>
                  <tr
                    style={{
                      borderBottom: 'none',
                      transition: 'background 0.15s',
                    }}
                    onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                    onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                  >
                    {/* Column 1: Serial / Model */}
                    <td style={{ padding: '12px 16px', verticalAlign: 'top' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontWeight: 600, fontFamily: 'monospace', color: '#1e40af', fontSize: 14 }}>
                          {s.serialNumber}
                        </span>
                        <span style={{ color: '#dc2626', fontSize: 12, fontWeight: 500 }}>
                          {s.model}
                        </span>
                      </div>
                    </td>

                    {/* Column 2: Dòng máy + Action Icons */}
                    <td style={{ padding: '12px 16px', verticalAlign: 'top' }}>
                      <div style={{ display: 'flex', alignItems: 'start', justifyContent: 'space-between', gap: 12 }}>
                        <span style={{ fontWeight: 550, color: '#334155', fontSize: 14 }}>
                          {s.productLine || s.model}
                        </span>
                        
                        {/* Action Icons Column stacked vertically */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openDetail(s, false);
                            }}
                            style={{
                              background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                              color: '#64748b', display: 'flex', alignItems: 'center'
                            }}
                            title="Chỉnh sửa thông tin"
                          >
                            <FolderPlus size={16} />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleConfirmRestore(s);
                            }}
                            style={{
                              background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                              color: '#64748b', display: 'flex', alignItems: 'center'
                            }}
                            title="Khôi phục trạng thái"
                          >
                            <RotateCcw size={16} />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openDetail(s, true);
                            }}
                            style={{
                              background: 'none', border: 'none', padding: 0,
                              cursor: canChangeWarrantyPeriod ? 'pointer' : 'not-allowed',
                              color: canChangeWarrantyPeriod ? '#64748b' : '#cbd5e1',
                              display: 'flex', alignItems: 'center'
                            }}
                            title="Thay đổi thời gian bảo hành"
                          >
                            <Database size={16} />
                          </button>
                        </div>
                      </div>
                    </td>

                    {/* Column 3: Thông tin khách hàng */}
                    <td style={{ padding: '12px 16px', verticalAlign: 'top', color: '#334155' }}>
                      {s.customerName || s.customerPhone || s.address ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                          {s.customerName && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <User size={13} color="#64748b" style={{ flexShrink: 0 }} /> 
                              <span style={{ color: '#1d4ed8', fontWeight: 600 }}>{s.customerName}</span>
                            </div>
                          )}
                          {s.customerPhone && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Phone size={13} color="#64748b" style={{ flexShrink: 0 }} /> 
                              <span style={{ color: '#0f766e', fontWeight: 600 }}>{s.customerPhone}</span>
                            </div>
                          )}
                          {s.address && (
                            <div style={{ display: 'flex', alignItems: 'start', gap: 6 }}>
                              <MapPin size={13} color="#64748b" style={{ marginTop: 2, flexShrink: 0 }} /> 
                              <span>{s.address}</span>
                            </div>
                          )}
                          {s.province && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <MapPin size={13} color="#3b82f6" style={{ flexShrink: 0 }} /> 
                              <span style={{ color: '#475569' }}>{s.province}</span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <span style={{ color: '#94a3b8', fontStyle: 'italic' }}>—</span>
                      )}
                    </td>

                    <td style={{ padding: '12px 16px', verticalAlign: 'top' }}>
                      {(() => {
                        const isExpired = s.warrantyExpiryDate && new Date(s.warrantyExpiryDate).getTime() < new Date().getTime();
                        return getStatusBadge(isExpired ? 'Đã hết hạn' : s.status);
                      })()}
                    </td>

                    {/* Column 5: Ngày kích hoạt */}
                    <td style={{ padding: '12px 16px', verticalAlign: 'top', color: '#475569', fontWeight: 500 }}>
                      {formatDateTime(s.activationDate)}
                    </td>

                    {/* Column 6: Ngày hết hạn bảo hành */}
                    <td style={{ padding: '12px 16px', verticalAlign: 'top', color: '#dc2626', fontWeight: 600 }}>
                      {formatDate(s.warrantyExpiryDate)}
                    </td>
                  </tr>

                  {/* Metadata Sub-Row (Khung mở rộng thông tin nguồn kích hoạt & lô nhập) */}
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                    <td colSpan={6} style={{ padding: '0 16px 12px 16px' }}>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 bg-white p-3 rounded-lg border border-slate-200 text-xs">
                        {/* 1. Kích hoạt bởi/ Quyền */}
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 2 }}>
                            Kích hoạt bởi/ Quyền
                          </div>
                          <div style={{ fontWeight: 600, color: '#1e293b' }}>
                            {s.customerName || (s.activatedBy === 'CUSTOMER' ? 'Khách hàng' : s.activatedBy === 'KTV' ? 'Kỹ thuật viên' : s.activatedBy === 'ADMIN' ? 'Quản trị viên' : (s.activatedBy || '—'))}
                          </div>
                          <div style={{ fontSize: 11, color: '#2563eb', fontWeight: 500 }}>
                            {s.activatedBy === 'CUSTOMER' ? 'Khách hàng' : s.activatedBy === 'KTV' ? 'Kỹ thuật viên' : s.activatedBy === 'ADMIN' ? 'Quản trị viên' : (s.activatedBy || 'Chưa kích hoạt')}
                          </div>
                        </div>

                        {/* 2. Khách hàng xác nhận lúc */}
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 2 }}>
                            Khách hàng xác nhận lúc
                          </div>
                          <div style={{ color: s.customerConfirmationDate ? '#0f766e' : '#94a3b8', fontWeight: s.customerConfirmationDate ? 600 : 400 }}>
                            {s.customerConfirmationDate ? formatDateTime(s.customerConfirmationDate) : 'Chưa có dữ liệu'}
                          </div>
                        </div>

                        {/* 3. Lô nhập */}
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 2 }}>
                            Lô nhập
                          </div>
                          <div style={{ color: '#334155', fontWeight: 500, fontFamily: 'monospace' }}>
                            {s.importBatchId || '—'}
                          </div>
                        </div>

                        {/* 4. Tạo bởi/ lúc */}
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 2 }}>
                            Tạo bởi/ lúc
                          </div>
                          <div style={{ color: '#334155', fontWeight: 500 }}>
                            {s.importedBy?.fullName || s.importedBy?.username || s.importedBy?.email || (typeof s.rawData === 'object' && s.rawData?.creator) || 'Hệ thống'}
                          </div>
                          <div style={{ fontSize: 11, color: '#64748b' }}>
                            {formatDateTime(s.createdAt)}
                          </div>
                        </div>

                        {/* 5. Cập nhật bởi/ lúc */}
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 2 }}>
                            Cập nhật bởi/ lúc
                          </div>
                          <div style={{ color: '#334155', fontWeight: 500 }}>
                            system
                          </div>
                          <div style={{ fontSize: 11, color: '#64748b' }}>
                            {formatDateTime(s.updatedAt || s.createdAt)}
                          </div>
                        </div>
                      </div>
                    </td>
                  </tr>
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div style={{
          display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12,
          padding: '10px 12px', borderTop: '1px solid #e2e8f0', background: '#f8fafc',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#64748b' }}>
            <span>Hiển thị:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              style={{
                padding: '4px 8px', borderRadius: 6, border: '1px solid #d1d5db',
                background: 'white', fontSize: 13, color: '#334155', fontWeight: 600, outline: 'none', cursor: 'pointer'
              }}
            >
              <option value={20}>20 / trang</option>
              <option value={50}>50 / trang</option>
              <option value={100}>100 / trang</option>
            </select>
            {stats.total > 0 && (
              <span className="hidden sm:inline" style={{ marginLeft: 4 }}>
                (Tổng <strong>{stats.total.toLocaleString('vi-VN')}</strong> serial)
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              disabled={page <= 1}
              onClick={() => setPage((p: number) => Math.max(1, p - 1))}
              style={{
                padding: '6px 12px', borderRadius: 6, border: '1px solid #d1d5db',
                background: page <= 1 ? '#f3f4f6' : 'white', cursor: page <= 1 ? 'default' : 'pointer',
                color: page <= 1 ? '#9ca3af' : '#374151', display: 'flex', alignItems: 'center', gap: 4,
                fontSize: 13, fontWeight: 500,
              }}
            >
              <ChevronLeft size={16} /> <span className="hidden sm:inline">Trước</span>
            </button>
            <span style={{ fontSize: 13, color: '#64748b', display: 'flex', alignItems: 'center', gap: 4 }}>
              Trang
              <input
                type="number"
                min={1}
                max={totalPages}
                value={page}
                onChange={(e) => {
                  const val = parseInt(e.target.value, 10);
                  if (!isNaN(val) && val >= 1 && val <= totalPages) {
                    setPage(val);
                  }
                }}
                style={{
                  width: 48, textAlign: 'center', padding: '3px 6px',
                  borderRadius: 6, border: '1px solid #d1d5db', fontSize: 13,
                  outline: 'none',
                }}
              />
              / {totalPages}
            </span>
            <button
              disabled={page >= totalPages}
              onClick={() => setPage((p: number) => Math.min(totalPages, p + 1))}
              style={{
                padding: '6px 12px', borderRadius: 6, border: '1px solid #d1d5db',
                background: page >= totalPages ? '#f3f4f6' : 'white', cursor: page >= totalPages ? 'default' : 'pointer',
                color: page >= totalPages ? '#9ca3af' : '#374151', display: 'flex', alignItems: 'center', gap: 4,
                fontSize: 13, fontWeight: 500,
              }}
            >
              <span className="hidden sm:inline">Sau</span> <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════
          Import Modal
         ═══════════════════════════════════════════════ */}
      {showImportModal && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 50,
          backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 20,
        }} onClick={() => !importing && setShowImportModal(false)}>
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'white', borderRadius: 16, width: '100%', maxWidth: 520,
              padding: '28px', boxShadow: '0 20px 60px rgba(0,0,0,0.15)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#1e293b' }}>Import Serial từ Excel</h2>
              <button onClick={() => !importing && setShowImportModal(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
                <X size={20} color="#64748b" />
              </button>
            </div>

            {/* Template download link & Model declaration helper */}
            <div style={{
              background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10,
              padding: '10px 14px', marginBottom: 10, display: 'flex',
              alignItems: 'center', justifyContent: 'space-between', fontSize: 13
            }}>
              <span style={{ color: '#166534', fontWeight: 500 }}>Chưa có file Excel mẫu nhập liệu?</span>
              <button
                onClick={handleDownloadTemplate}
                style={{
                  background: '#16a34a', color: 'white', border: 'none',
                  borderRadius: 6, padding: '6px 12px', fontWeight: 600,
                  cursor: 'pointer', display: 'inline-flex', alignItems: 'center',
                  gap: 6, fontSize: 12, transition: 'background-color 0.2s'
                }}
                onMouseOver={e => e.currentTarget.style.background = '#15803d'}
                onMouseOut={e => e.currentTarget.style.background = '#16a34a'}
              >
                <Download size={14} /> Tải file mẫu
              </button>
            </div>

            <div style={{
              background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10,
              padding: '10px 14px', marginBottom: 18, display: 'flex',
              alignItems: 'center', justifyContent: 'space-between', fontSize: 13
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#1e40af' }}>
                <Layers size={15} />
                <span>Model mới chưa có trong dropdown?</span>
              </div>
              <button
                onClick={() => {
                  setShowImportModal(false);
                  setShowModelModal(true);
                  loadMachineModels();
                }}
                style={{
                  background: '#1B3A6B', color: 'white', border: 'none',
                  borderRadius: 6, padding: '6px 12px', fontWeight: 600,
                  cursor: 'pointer', display: 'inline-flex', alignItems: 'center',
                  gap: 6, fontSize: 12, transition: 'background-color 0.2s'
                }}
                onMouseOver={e => e.currentTarget.style.background = '#2A518E'}
                onMouseOut={e => e.currentTarget.style.background = '#1B3A6B'}
              >
                <Plus size={14} /> Khai báo Model
              </button>
            </div>

            {/* File upload area */}
            <div
              onClick={() => !importing && fileInputRef.current?.click()}
              style={{
                border: '2px dashed #d1d5db', borderRadius: 12, padding: '40px 20px',
                textAlign: 'center', cursor: importing ? 'default' : 'pointer',
                background: '#f8fafc', transition: 'border-color 0.2s',
                marginBottom: 20,
              }}
              onDragOver={e => { e.preventDefault(); e.currentTarget.style.borderColor = '#4472C4'; }}
              onDragLeave={e => { e.currentTarget.style.borderColor = '#d1d5db'; }}
              onDrop={e => {
                e.preventDefault();
                e.currentTarget.style.borderColor = '#d1d5db';
                const file = e.dataTransfer.files[0];
                if (file && !importing) handleImport(file);
              }}
            >
              <Upload size={36} color="#94a3b8" style={{ marginBottom: 12 }} />
              <p style={{ margin: 0, fontSize: 14, color: '#64748b' }}>
                {importing ? 'Đang xử lý...' : 'Kéo thả file Excel hoặc nhấn để chọn file'}
              </p>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: '#94a3b8' }}>
                Hỗ trợ file .xlsx (tối đa 10MB)
              </p>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx"
              style={{ display: 'none' }}
              onChange={e => {
                const file = e.target.files?.[0];
                if (file) handleImport(file);
                e.target.value = '';
              }}
            />

            {/* Import result */}
            {importResult && (
              <div style={{
                background: importResult.summary.errorCount > 0 && importResult.summary.importedCount === 0
                  ? '#fef2f2' : '#f0fdf4',
                borderRadius: 12, padding: 16, marginBottom: 16,
              }}>
                <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 600, color: '#1e293b' }}>Kết quả Import</h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 24px', fontSize: 14 }}>
                  <div>Tổng dòng xử lý: <strong>{importResult.summary.totalRowsProcessed}</strong></div>
                  <div style={{ color: '#16a34a' }}>Import thành công: <strong>{importResult.summary.importedCount}</strong></div>
                  <div style={{ color: '#d97706' }}>Bỏ qua (trùng): <strong>{importResult.summary.skippedCount}</strong></div>
                  <div style={{ color: '#dc2626' }}>Lỗi: <strong>{importResult.summary.errorCount}</strong></div>
                </div>

                {importResult.errors.length > 0 && (
                  <div style={{ marginTop: 12, maxHeight: 150, overflow: 'auto' }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#dc2626', marginBottom: 6 }}>Chi tiết lỗi:</div>
                    {importResult.errors.map((err, i) => (
                      <div key={i} style={{
                        fontSize: 12, color: '#991b1b', padding: '4px 0',
                        borderBottom: '1px solid #fecaca',
                      }}>
                        {err.row > 0 && <strong>Dòng {err.row}:</strong>} {err.error}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <button
              onClick={() => { setShowImportModal(false); setImportResult(null); }}
              style={{
                width: '100%', padding: '10px', borderRadius: 8,
                background: '#f1f5f9', color: '#475569', border: 'none',
                fontSize: 14, fontWeight: 600, cursor: 'pointer',
              }}
            >
              Đóng
            </button>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════
          Detail Modal with History Timeline
         ═══════════════════════════════════════════════ */}
      {selectedSerial && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 50,
          backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 20,
        }} onClick={() => setSelectedSerial(null)}>
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'white', borderRadius: 16, width: '100%', maxWidth: 680,
              maxHeight: '90vh', overflow: 'auto',
              padding: '28px', boxShadow: '0 20px 60px rgba(0,0,0,0.15)',
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#1e293b' }}>
                  Chi tiết Serial
                </h2>
                <p style={{ margin: '4px 0 0', fontSize: 15, fontFamily: 'monospace', color: '#4472C4', fontWeight: 600 }}>
                  {selectedSerial.serialNumber}
                </p>
              </div>
              <button onClick={() => setSelectedSerial(null)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
                <X size={20} color="#64748b" />
              </button>
            </div>

            {/* Ảnh hóa đơn khách tải lên khi tự kích hoạt qua link: đặt đầu popup để CSKH đối chiếu ngay */}
            {selectedSerial.invoiceImageUrl && (
              <div style={{ marginBottom: 20, padding: 12, borderRadius: 12, border: '1px solid #cbd5e1', background: '#f8fafc' }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#475569', marginBottom: 8 }}>
                  Ảnh hóa đơn khách tải lên <span style={{ fontWeight: 400, color: '#94a3b8' }}>(bấm vào ảnh để xem ảnh gốc)</span>
                </div>
                <a href={selectedSerial.invoiceImageUrl} target="_blank" rel="noreferrer">
                  <img
                    src={selectedSerial.invoiceImageUrl}
                    alt="Hóa đơn mua hàng"
                    style={{ display: 'block', maxWidth: '100%', maxHeight: 320, margin: '0 auto', borderRadius: 8, objectFit: 'contain', border: '1px solid #e2e8f0', background: 'white' }}
                  />
                </a>
              </div>
            )}

            {/* Serial Info Card & Edit Form */}
            <div style={{
              background: '#f8fafc', borderRadius: 12, padding: 20, marginBottom: 24,
              border: '1px solid #e2e8f0',
            }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px 20px', fontSize: 13 }}>
                {/* 1. Số Serial */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Số Serial (*)</label>
                  <input
                    type="text"
                    value={selectedSerial.serialNumber || ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, serialNumber: e.target.value } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 2. Model */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Model (*)</label>
                  <input
                    type="text"
                    value={selectedSerial.model || ''}
                    onChange={e => {
                      const newModel = e.target.value;
                      setSelectedSerial(prev => {
                        if (!prev) return null;
                        const expiry = calculateExpiryDate(prev.activationDate, newModel, prev.promoCode || null);
                        return { ...prev, model: newModel, warrantyExpiryDate: expiry };
                      });
                    }}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 2.5. Dòng máy */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Dòng máy</label>
                  <input
                    type="text"
                    value={selectedSerial.productLine || ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, productLine: e.target.value || null } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 3. Trạng thái */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Trạng thái (*)</label>
                  <select
                    value={selectedSerial.status || ''}
                    onChange={e => {
                      const newStatus = e.target.value;
                      setSelectedSerial(prev => {
                        if (!prev) return null;

                        let actDate = prev.activationDate;
                        let expDate = prev.warrantyExpiryDate;
                        let actBy = prev.activatedBy;

                        const isNewActive = newStatus === 'Đã kích hoạt' || newStatus === 'KH xác nhận';
                        const isOldActive = prev.status === 'Đã kích hoạt' || prev.status === 'KH xác nhận';

                        if (isNewActive && !isOldActive) {
                          if (!actDate) {
                            actDate = new Date().toISOString();
                          }
                          if (!expDate) {
                            expDate = calculateExpiryDate(actDate, prev.model, prev.promoCode || null);
                          }
                          if (!actBy) {
                            actBy = 'ADMIN';
                          }
                        }

                        return {
                          ...prev,
                          status: newStatus,
                          activationDate: actDate,
                          warrantyExpiryDate: expDate,
                          activatedBy: actBy
                        };
                      });
                    }}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  >
                    <option value="">-- Chọn trạng thái --</option>
                    <option value="Chờ duyệt">Chờ duyệt</option>
                    <option value="Đã kích hoạt">Đã kích hoạt</option>
                    <option value="KH xác nhận">KH xác nhận</option>
                  </select>
                </div>

                {/* 4. Người kích hoạt */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Kích hoạt bởi / Chức danh (*)</label>
                  <select
                    value={selectedSerial.activatedBy || ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, activatedBy: e.target.value || null } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  >
                    <option value="">-- Chọn người kích hoạt --</option>
                    <option value="CUSTOMER">CUSTOMER</option>
                    <option value="KTV">KTV</option>
                    <option value="ADMIN">ADMIN</option>
                  </select>
                </div>

                {/* 5. Tên khách hàng */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Tên khách hàng (*)</label>
                  <input
                    type="text"
                    value={selectedSerial.customerName || ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, customerName: e.target.value || null } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 6. Số điện thoại */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Số điện thoại (*)</label>
                  <input
                    type="text"
                    value={selectedSerial.customerPhone || ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, customerPhone: e.target.value || null } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 7. Địa chỉ cụ thể */}
                <div style={{ gridColumn: 'span 2' }}>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Địa chỉ cụ thể (*)</label>
                  <input
                    type="text"
                    value={selectedSerial.address || ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, address: e.target.value || null } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 8. Tỉnh / Thành phố */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Tỉnh / Thành phố (*)</label>
                  <div className="mt-1">
                    <ProvinceSelect
                      value={selectedSerial.province || ''}
                      onChange={prov => setSelectedSerial(prev => prev ? { ...prev, province: prov || null } : null)}
                      placeholder="Chọn hoặc gõ tỉnh thành..."
                      required
                    />
                  </div>
                </div>

                {/* 9. Mã lô nhập */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Mã lô nhập</label>
                  <input
                    type="text"
                    value={selectedSerial.importBatchId || ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, importBatchId: e.target.value || null } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 10. Ngày kích hoạt bảo hành */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Ngày kích hoạt bảo hành (*)</label>
                  <input
                    type="date"
                    autoFocus={focusWarrantyDateOnOpen}
                    disabled={!canChangeWarrantyPeriod}
                    value={selectedSerial.activationDate ? new Date(selectedSerial.activationDate).toISOString().split('T')[0] : ''}
                    onChange={e => {
                      const newDate = e.target.value ? new Date(e.target.value).toISOString() : null;
                      setSelectedSerial(prev => {
                        if (!prev) return null;
                        const expiry = calculateExpiryDate(newDate, prev.model, prev.promoCode || null);
                        return { ...prev, activationDate: newDate, warrantyExpiryDate: expiry };
                      });
                    }}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 11. Ngày hết hạn bảo hành */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Ngày hết hạn bảo hành (*)</label>
                  <input
                    type="date"
                    disabled={!canChangeWarrantyPeriod}
                    value={selectedSerial.warrantyExpiryDate ? new Date(selectedSerial.warrantyExpiryDate).toISOString().split('T')[0] : ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, warrantyExpiryDate: e.target.value ? new Date(e.target.value).toISOString() : null } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 11.5. Ngày KH xác nhận */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Ngày KH xác nhận</label>
                  <input
                    type="date"
                    disabled={!canChangeWarrantyPeriod}
                    value={selectedSerial.customerConfirmationDate ? new Date(selectedSerial.customerConfirmationDate).toISOString().split('T')[0] : ''}
                    onChange={e => setSelectedSerial(prev => prev ? { ...prev, customerConfirmationDate: e.target.value ? new Date(e.target.value).toISOString() : null } : null)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  />
                </div>

                {/* 12. Mã khuyến mãi (Promo Code) */}
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Mã khuyến mãi áp dụng</label>
                  <select
                    value={selectedSerial.promoCode || ''}
                    onChange={e => {
                      const newPromo = e.target.value || null;
                      setSelectedSerial(prev => {
                        if (!prev) return null;
                        const expiry = calculateExpiryDate(prev.activationDate, prev.model, newPromo);
                        return { ...prev, promoCode: newPromo, warrantyExpiryDate: expiry };
                      });
                    }}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                  >
                    <option value="">Không áp dụng</option>
                    {promosList.map(p => (
                      <option key={p.id} value={p.code}>
                        {p.code} (+{p.promoMonths} tháng)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Creator & Import metadata (Read-only) */}
              <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid #e2e8f0', fontSize: 12, color: '#64748b', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div>
                  <strong>Người import lô hàng:</strong> {selectedSerial.importedBy?.fullName || 'Hệ thống / Đồng bộ'}
                </div>
                <div>
                  <strong>Thời gian tạo bản ghi:</strong> {formatDateTime(selectedSerial.createdAt)}
                </div>
              </div>

              {/* Approval Form for pending verification */}
              {selectedSerial.status === 'Chờ duyệt' && (
                <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid #e2e8f0', background: '#fffbeb', border: '1px solid #fef3c7', borderRadius: 8, padding: 12, marginBottom: 16 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#b45309', marginBottom: 8 }}>Duyệt nhanh yêu cầu bảo hành từ khách hàng</div>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'end' }}>
                     <div style={{ flex: 1 }}>
                       <label style={{ fontSize: 11, fontWeight: 600, color: '#64748b' }}>Ngày bắt đầu bảo hành</label>
                       <input 
                         type="date" 
                         value={manualStartDate}
                         onChange={e => setManualStartDate(e.target.value)}
                         style={{ width: '100%', padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                       />
                     </div>
                     <div style={{ flex: 1 }}>
                       <label style={{ fontSize: 11, fontWeight: 600, color: '#64748b' }}>Mã khuyến mãi (nếu có)</label>
                       <select
                         value={selectedPromoCode}
                         onChange={e => setSelectedPromoCode(e.target.value)}
                         style={{ width: '100%', padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4, background: 'white' }}
                       >
                         <option value="">Không áp dụng</option>
                         {promosList.filter(p => !p.isLocked).map(p => (
                           <option key={p.id} value={p.code}>
                             {p.code} (+{p.promoMonths} tháng)
                           </option>
                         ))}
                       </select>
                     </div>
                     <button
                       onClick={() => handleApproveWarranty(selectedSerial.id)}
                       disabled={submittingApprove}
                       style={{
                         padding: '8px 16px', background: '#16a34a', color: 'white', border: 'none',
                         borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                         opacity: submittingApprove ? 0.6 : 1, height: 35
                       }}
                     >
                       {submittingApprove ? 'Đang duyệt...' : 'Phê duyệt ngay'}
                     </button>
                  </div>
                </div>
              )}

              {/* Form Buttons */}
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 20, paddingTop: 16, borderTop: '1px solid #e2e8f0' }}>
                <div>
                  {selectedSerial.status !== 'Chưa kích hoạt' && (
                    <button
                      onClick={() => handleConfirmRestore(selectedSerial)}
                      style={{
                        padding: '8px 16px', background: '#fee2e2', color: '#b91c1c', border: '1px solid #fca5a5',
                        borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                        display: 'flex', alignItems: 'center', gap: 6
                      }}
                    >
                      <RotateCcw size={14} /> Khôi phục Serial
                    </button>
                  )}
                </div>
                
                <div style={{ display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    onClick={() => setSelectedSerial(null)}
                    style={{
                      padding: '8px 16px', background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1',
                      borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer'
                    }}
                  >
                    Hủy (ESC)
                  </button>
                  <button
                    onClick={handleSaveSerialDetails}
                    disabled={submittingApprove}
                    style={{
                      padding: '8px 20px', background: '#16a34a', color: 'white', border: 'none',
                      borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                      opacity: submittingApprove ? 0.6 : 1
                    }}
                  >
                    {submittingApprove ? 'Đang lưu...' : 'Lưu thay đổi'}
                  </button>
                </div>
              </div>
            </div>

            {/* History Timeline */}
            <div>
              <h3 style={{ margin: '0 0 16px', fontSize: 16, fontWeight: 700, color: '#1e293b', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Clock size={18} color="#4472C4" /> Lịch sử hoạt động
              </h3>

              {loadingDetail ? (
                <div style={{ textAlign: 'center', color: '#94a3b8', padding: 20 }}>Đang tải lịch sử...</div>
              ) : history.length === 0 ? (
                <div style={{
                  textAlign: 'center', color: '#94a3b8', padding: '30px 20px',
                  background: '#f8fafc', borderRadius: 12, border: '1px dashed #d1d5db',
                }}>
                  <FileText size={32} color="#d1d5db" style={{ marginBottom: 8 }} />
                  <p style={{ margin: 0 }}>Chưa có báo cáo dịch vụ nào liên kết với serial này</p>
                </div>
              ) : (
                <div style={{ position: 'relative', paddingLeft: 24 }}>
                  {/* Timeline line */}
                  <div style={{
                    position: 'absolute', left: 8, top: 0, bottom: 0,
                    width: 2, background: '#e2e8f0',
                  }} />

                  {history.map((item, i) => (
                    <div key={item.id} style={{ position: 'relative', marginBottom: i < history.length - 1 ? 20 : 0 }}>
                      {/* Timeline dot */}
                      <div style={{
                        position: 'absolute', left: -20, top: 6,
                        width: 14, height: 14, borderRadius: '50%',
                        border: '3px solid',
                        borderColor: item.workType?.includes('Lắp đặt') ? '#16a34a'
                          : item.workType?.includes('Bảo hành') ? '#d97706'
                          : item.workType?.includes('Sửa chữa') ? '#dc2626'
                          : '#4472C4',
                        background: 'white',
                      }} />

                      <div style={{
                        background: '#f8fafc', borderRadius: 10, padding: '14px 18px',
                        border: '1px solid #e2e8f0',
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                          <div>
                            <span style={{
                              fontWeight: 700, fontSize: 14, color: '#1e293b',
                              display: 'flex', alignItems: 'center', gap: 6,
                            }}>
                              <Wrench size={14} /> {item.workType || item.serviceType || 'Dịch vụ'}
                            </span>
                            <span style={{ fontSize: 12, color: '#64748b', marginLeft: 20 }}>
                              {formatDateTime(item.createdAt)}
                            </span>
                          </div>
                          {getApprovalBadge(item.approvalStatus)}
                        </div>

                        <div style={{ fontSize: 13, color: '#475569', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
                          <div><strong>KTV:</strong> {item.ktvName}</div>
                          <div><strong>KH:</strong> {item.customerName}</div>
                          {item.products.length > 0 && (
                            <div style={{ gridColumn: '1 / -1' }}>
                              <strong>Sản phẩm:</strong> {item.products.join(', ')}
                            </div>
                          )}
                          {item.spareParts.length > 0 && (
                            <div style={{ gridColumn: '1 / -1' }}>
                              <strong>Linh kiện:</strong> {item.spareParts.join(', ')}
                            </div>
                          )}
                          {item.issueType && <div style={{ gridColumn: '1 / -1' }}><strong>Sự cố:</strong> {item.issueType}</div>}
                          {item.handlingMethod && <div style={{ gridColumn: '1 / -1' }}><strong>Xử lý:</strong> {item.handlingMethod}</div>}
                          {item.notes && <div style={{ gridColumn: '1 / -1', fontStyle: 'italic', color: '#64748b' }}>📝 {item.notes}</div>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Thêm Serial modal */}
      {createForm && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 50,
          backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 20,
        }} onMouseDown={e => {
          // Chỉ đóng khi bấm thẳng vào nền: kéo bôi đen chữ trong ô rồi thả chuột ra ngoài không được đóng form
          if (e.target === e.currentTarget && !creatingSerial) setCreateForm(null);
        }}>
          <form
            onSubmit={handleCreateSerial}
            style={{ background: 'white', borderRadius: 16, width: '100%', maxWidth: 440, padding: 24, boxShadow: '0 20px 60px rgba(0,0,0,0.15)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1e293b' }}>Thêm Serial</h2>
              <button type="button" onClick={() => !creatingSerial && setCreateForm(null)} aria-label="Đóng"
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
                <X size={20} color="#64748b" />
              </button>
            </div>
            <p style={{ margin: '0 0 16px', fontSize: 12, color: '#64748b' }}>
              Serial được tạo ở trạng thái "Chưa kích hoạt"; thông tin khách hàng và bảo hành sẽ cập nhật khi KTV đóng ca.
            </p>

            <label htmlFor="new-serial" style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Số Serial (*)</label>
            <input
              id="new-serial"
              type="text"
              autoFocus
              required
              value={createForm.serialNumber}
              onChange={e => setCreateForm(prev => prev && { ...prev, serialNumber: e.target.value })}
              style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, margin: '4px 0 14px' }}
            />

            <label htmlFor="new-model" style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Model (*)</label>
            <div style={{ position: 'relative', margin: '4px 0 14px' }}>
              <input
                id="new-model"
                type="text"
                list="new-serial-models"
                required
                placeholder="Gõ hoặc chọn model, VD: UR61096H"
                value={createForm.model}
                onChange={e => {
                  const model = e.target.value;
                  const match = machineModels.find(m => m.isActive && m.model === model);
                  setCreateForm(prev => prev && { ...prev, model, productLine: match ? match.productLine : prev.productLine });
                }}
                style={{ width: '100%', padding: '8px 36px 8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
              />
              {createForm.model && (
                <button
                  type="button"
                  aria-label="Xoá model đã chọn"
                  title="Xoá để chọn lại model"
                  onClick={() => {
                    setCreateForm(prev => prev && { ...prev, model: '', productLine: '' });
                    document.getElementById('new-model')?.focus();
                  }}
                  style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: 4, display: 'flex' }}
                >
                  <X size={16} color="#64748b" />
                </button>
              )}
            </div>
            <datalist id="new-serial-models">
              {machineModels.filter(m => m.isActive).map(m => <option key={m.id} value={m.model}>{m.productLine}</option>)}
            </datalist>

            <label htmlFor="new-line" style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Dòng máy</label>
            <select
              id="new-line"
              value={createForm.productLine}
              onChange={e => setCreateForm(prev => prev && { ...prev, productLine: e.target.value })}
              style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, margin: '4px 0 20px', background: 'white' }}
            >
              <option value="">{loadingModels ? 'Đang tải dòng máy...' : '-- Chọn dòng máy --'}</option>
              {[...new Set(machineModels.filter(m => m.isActive).map(m => m.productLine))].sort().map(line => (
                <option key={line} value={line}>{line}</option>
              ))}
            </select>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setCreateForm(null)} disabled={creatingSerial}
                style={{ padding: '8px 16px', background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                Hủy
              </button>
              <button type="submit" disabled={creatingSerial}
                style={{ padding: '8px 20px', background: '#16a34a', color: 'white', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', opacity: creatingSerial ? 0.6 : 1 }}>
                {creatingSerial ? 'Đang lưu...' : 'Thêm Serial'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Batch management & Rollback modal */}
      {showBatchModal && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(15, 23, 42, 0.6)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 1000,
          backdropFilter: 'blur(4px)', transition: 'all 0.3s ease'
        }}>
          <div style={{
            background: 'white', borderRadius: 16, width: '100%',
            maxWidth: 600, padding: 24, boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
            position: 'relative', display: 'flex', flexDirection: 'column',
            maxHeight: '85vh', border: '1px solid #e2e8f0'
          }}>
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, borderBottom: '1px solid #f1f5f9', paddingBottom: 16 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <RotateCcw size={20} color="#dc2626" /> Lịch sử Lô Import & Hoàn tác
                </h2>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>Quản lý các đợt nhập Serial hàng loạt từ file Excel và hoàn tác nếu lỗi.</p>
              </div>
              <button
                onClick={() => setShowBatchModal(false)}
                style={{
                  background: '#f1f5f9', border: 'none', borderRadius: '50%',
                  width: 32, height: 32, display: 'flex', alignItems: 'center',
                  justifyContent: 'center', cursor: 'pointer', color: '#64748b',
                  transition: 'background 0.2s'
                }}
                onMouseOver={e => e.currentTarget.style.background = '#e2e8f0'}
                onMouseOut={e => e.currentTarget.style.background = '#f1f5f9'}
              >
                <X size={16} />
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ overflowY: 'auto', flex: 1, paddingRight: 4, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {batches.length === 0 ? (
                <div style={{
                  textAlign: 'center', padding: '40px 20px', color: '#94a3b8',
                  background: '#f8fafc', borderRadius: 12, border: '1px dashed #cbd5e1'
                }}>
                  <Database size={36} color="#cbd5e1" style={{ marginBottom: 12 }} />
                  <p style={{ margin: 0, fontSize: 14, fontWeight: 500 }}>Chưa ghi nhận lô import nào trong hệ thống</p>
                </div>
              ) : (
                batches.map(batch => (
                  <div key={batch.batchId} style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    padding: '14px 18px', background: '#f8fafc', borderRadius: 12,
                    border: '1px solid #e2e8f0', transition: 'all 0.2s'
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14, color: '#1e293b' }}>
                        {batch.batchId}
                      </div>
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                        Số lượng: <strong>{batch.count}</strong> thiết bị
                      </div>
                    </div>

                    <button
                      onClick={() => handleRollbackBatch(batch.batchId)}
                      disabled={rollingBack !== null}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 6,
                        padding: '8px 14px', borderRadius: 8,
                        background: rollingBack === batch.batchId ? '#fca5a5' : '#fee2e2',
                        color: rollingBack === batch.batchId ? '#ef4444' : '#b91c1c',
                        border: '1px solid #fca5a5', fontSize: 13, fontWeight: 600,
                        cursor: rollingBack !== null ? 'not-allowed' : 'pointer',
                        transition: 'all 0.2s'
                      }}
                      onMouseOver={e => {
                        if (rollingBack === null) {
                          e.currentTarget.style.background = '#fca5a5';
                        }
                      }}
                      onMouseOut={e => {
                        if (rollingBack === null) {
                          e.currentTarget.style.background = '#fee2e2';
                        }
                      }}
                    >
                      {rollingBack === batch.batchId ? (
                        <>Đang hoàn tác...</>
                      ) : (
                        <>
                          <RotateCcw size={14} /> Hoàn tác
                        </>
                      )}
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Modal Footer */}
            <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid #f1f5f9', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                onClick={() => setShowBatchModal(false)}
                style={{
                  padding: '8px 20px', background: '#f1f5f9', color: '#334155',
                  border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 600,
                  cursor: 'pointer', transition: 'background 0.2s'
                }}
                onMouseOver={e => e.currentTarget.style.background = '#e2e8f0'}
                onMouseOut={e => e.currentTarget.style.background = '#f1f5f9'}
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════
          Machine Model Management Modal
         ═══════════════════════════════════════════════ */}
      {showModelModal && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 50,
            backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex',
            alignItems: 'center', justifyContent: 'center', padding: 20,
            backdropFilter: 'blur(2px)',
          }}
          onClick={() => {
            if (!submittingModel) {
              setShowModelModal(false);
              resetModelForm();
            }
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'white', borderRadius: 16, width: '100%', maxWidth: 760,
              maxHeight: '90vh', display: 'flex', flexDirection: 'column',
              boxShadow: '0 20px 60px rgba(0,0,0,0.2)', borderTop: '4px solid #1B3A6B',
              overflow: 'hidden',
            }}
          >
            {/* Modal Header */}
            <div style={{
              padding: '20px 24px', borderBottom: '1px solid #e2e8f0',
              display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
              background: '#f8fafc',
            }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{
                    width: 36, height: 36, borderRadius: 10, background: '#e0e7ff',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#1B3A6B'
                  }}>
                    <Layers size={20} />
                  </div>
                  <div>
                    <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1e293b' }}>
                      Khai Báo & Quản Lý Model Máy
                    </h2>
                    <p style={{ margin: '2px 0 0', fontSize: 13, color: '#64748b' }}>
                      Các model kích hoạt sẽ tự động cập nhật vào danh sách chọn (Dropdown) của file Excel mẫu khi tải về.
                    </p>
                  </div>
                </div>
              </div>
              <button
                onClick={() => {
                  if (!submittingModel) {
                    setShowModelModal(false);
                    resetModelForm();
                  }
                }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, borderRadius: 6, color: '#64748b' }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Content Scrollable */}
            <div style={{ padding: '20px 24px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Alert Messages */}
              {modelSuccessMsg && (
                <div style={{
                  background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534',
                  padding: '10px 14px', borderRadius: 8, fontSize: 13, display: 'flex', alignItems: 'center', gap: 8
                }}>
                  <CheckCircle size={16} />
                  <span>{modelSuccessMsg}</span>
                </div>
              )}
              {modelFormError && (
                <div style={{
                  background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b',
                  padding: '10px 14px', borderRadius: 8, fontSize: 13, display: 'flex', alignItems: 'center', gap: 8
                }}>
                  <AlertTriangle size={16} />
                  <span>{modelFormError}</span>
                </div>
              )}

              {/* Form Input Card - Only 2 fields: Mã Model & Tên Dòng Máy */}
              <form onSubmit={handleSaveModel} style={{
                background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12, padding: '16px 18px',
                flexShrink: 0,
              }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#334155', marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>{editingModelId ? 'Chỉnh sửa Model' : 'Khai báo Model mới'}</span>
                  {editingModelId && (
                    <button
                      type="button"
                      onClick={resetModelForm}
                      style={{ background: 'none', border: 'none', color: '#64748b', fontSize: 12, cursor: 'pointer', textDecoration: 'underline' }}
                    >
                      Hủy chế độ sửa (Tạo mới)
                    </button>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 2fr auto', gap: 12, alignItems: 'flex-end' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 }}>
                      Mã Model <span style={{ color: '#ef4444' }}>*</span>
                    </label>
                    <input
                      type="text"
                      placeholder="VD: UR9000, CR5240..."
                      value={formModelCode}
                      onChange={e => setFormModelCode(e.target.value.toUpperCase())}
                      disabled={submittingModel}
                      style={{
                        width: '100%', padding: '9px 12px', borderRadius: 8,
                        border: '1px solid #cbd5e1', fontSize: 13, outline: 'none',
                        fontFamily: 'monospace', fontWeight: 600, color: '#1B3A6B',
                        background: 'white', boxSizing: 'border-box'
                      }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 }}>
                      Tên Dòng Máy <span style={{ color: '#ef4444' }}>*</span>
                    </label>
                    <input
                      type="text"
                      placeholder="VD: Máy lọc nước Delica UR9000"
                      value={formProductLine}
                      onChange={e => setFormProductLine(e.target.value)}
                      disabled={submittingModel}
                      style={{
                        width: '100%', padding: '9px 12px', borderRadius: 8,
                        border: '1px solid #cbd5e1', fontSize: 13, outline: 'none',
                        background: 'white', boxSizing: 'border-box'
                      }}
                    />
                  </div>
                  <div>
                    <button
                      type="submit"
                      disabled={submittingModel}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 6,
                        padding: '10px 18px', borderRadius: 8,
                        background: '#1B3A6B', color: 'white', border: 'none',
                        fontSize: 13, fontWeight: 600, cursor: submittingModel ? 'not-allowed' : 'pointer',
                        transition: 'background-color 0.2s', whiteSpace: 'nowrap',
                      }}
                      onMouseOver={e => !submittingModel && (e.currentTarget.style.background = '#2A518E')}
                      onMouseOut={e => !submittingModel && (e.currentTarget.style.background = '#1B3A6B')}
                    >
                      {submittingModel ? (
                        <>
                          <Loader2 size={15} className="animate-spin" /> Đang lưu...
                        </>
                      ) : editingModelId ? (
                        <>
                          <Check size={15} /> Lưu Cập Nhật
                        </>
                      ) : (
                        <>
                          <Plus size={15} /> Thêm Model
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </form>

              {/* Models List Header & Filter */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#1e293b' }}>
                  Danh Sách Model Hiện Có ({machineModels.filter(m => !modelSearch || m.model.toLowerCase().includes(modelSearch.toLowerCase()) || m.productLine.toLowerCase().includes(modelSearch.toLowerCase())).length})
                </div>
                <div style={{ position: 'relative', width: 240 }}>
                  <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                  <input
                    type="text"
                    placeholder="Tìm theo mã hoặc dòng..."
                    value={modelSearch}
                    onChange={e => setModelSearch(e.target.value)}
                    style={{
                      width: '100%', padding: '6px 10px 6px 30px', borderRadius: 6,
                      border: '1px solid #cbd5e1', fontSize: 12, outline: 'none',
                      background: 'white', boxSizing: 'border-box'
                    }}
                  />
                </div>
              </div>

              {/* Models Table with Dedicated Scrollable Viewport & Sticky Header */}
              <div style={{
                border: '1px solid #e2e8f0', borderRadius: 10,
                maxHeight: '360px', overflowY: 'auto',
                boxShadow: 'inset 0 1px 2px rgba(0,0,0,0.03)',
                background: 'white', flex: 1, minHeight: '180px'
              }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead style={{ position: 'sticky', top: 0, zIndex: 10, background: '#f8fafc', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
                    <tr style={{ borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569', fontSize: 12, fontWeight: 600 }}>
                      <th style={{ padding: '10px 14px' }}>Mã Model</th>
                      <th style={{ padding: '10px 14px' }}>Tên Dòng Máy</th>
                      <th style={{ padding: '10px 14px', width: 110, textAlign: 'center' }}>Trạng thái</th>
                      <th style={{ padding: '10px 14px', width: 130, textAlign: 'right' }}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loadingModels ? (
                      <tr>
                        <td colSpan={4} style={{ padding: '30px', textAlign: 'center', color: '#64748b' }}>
                          <Loader2 size={20} className="animate-spin" style={{ display: 'inline-block', marginBottom: 6 }} />
                          <div>Đang tải danh sách model...</div>
                        </td>
                      </tr>
                    ) : machineModels.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>
                          Chưa có model nào. Hãy nhập thông tin phía trên để thêm model đầu tiên!
                        </td>
                      </tr>
                    ) : (
                      machineModels
                        .filter(m => !modelSearch || m.model.toLowerCase().includes(modelSearch.toLowerCase()) || m.productLine.toLowerCase().includes(modelSearch.toLowerCase()))
                        .map(m => (
                          <tr key={m.id} style={{ borderBottom: '1px solid #f1f5f9', background: editingModelId === m.id ? '#eff6ff' : 'white' }}>
                            <td style={{ padding: '10px 14px' }}>
                              <span style={{
                                fontWeight: 700, color: '#1B3A6B', fontFamily: 'monospace',
                                fontSize: 13, background: '#f1f5f9', padding: '2px 8px', borderRadius: 6
                              }}>
                                {m.model}
                              </span>
                            </td>
                            <td style={{ padding: '10px 14px', color: '#334155', fontWeight: 500 }}>
                              {m.productLine}
                              {m.description && (
                                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{m.description}</div>
                              )}
                            </td>
                            <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                              {m.isActive ? (
                                <span style={{
                                  display: 'inline-block', padding: '2px 8px', borderRadius: 6,
                                  background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0',
                                  fontSize: 11, fontWeight: 600
                                }}>
                                  Đang dùng
                                </span>
                              ) : (
                                <span style={{
                                  display: 'inline-block', padding: '2px 8px', borderRadius: 6,
                                  background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1',
                                  fontSize: 11, fontWeight: 600
                                }}>
                                  Đã ẩn
                                </span>
                              )}
                            </td>
                            <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                                <button
                                  onClick={() => handleStartEditModel(m)}
                                  title="Chỉnh sửa model"
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: 4,
                                    padding: '4px 8px', borderRadius: 6,
                                    background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe',
                                    fontSize: 12, fontWeight: 500, cursor: 'pointer',
                                  }}
                                >
                                  <Edit2 size={12} /> Sửa
                                </button>
                                <button
                                  onClick={() => handleToggleActiveModel(m)}
                                  title={m.isActive ? 'Ẩn model khỏi template Excel' : 'Kích hoạt lại model'}
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: 4,
                                    padding: '4px 8px', borderRadius: 6,
                                    background: m.isActive ? '#fff1f2' : '#f0fdf4',
                                    color: m.isActive ? '#be123c' : '#15803d',
                                    border: m.isActive ? '1px solid #fecdd3' : '1px solid #bbf7d0',
                                    fontSize: 12, fontWeight: 500, cursor: 'pointer',
                                  }}
                                >
                                  {m.isActive ? (
                                    <>
                                      <EyeOff size={12} /> Ẩn
                                    </>
                                  ) : (
                                    <>
                                      <Eye size={12} /> Hiện
                                    </>
                                  )}
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Modal Footer */}
            <div style={{
              padding: '14px 24px', background: '#f8fafc', borderTop: '1px solid #e2e8f0',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center'
            }}>
              <span style={{ fontSize: 12, color: '#64748b' }}>
                💡 File Excel mẫu khi tải về sẽ tự động đồng bộ danh sách các model đang kích hoạt ở trên.
              </span>
              <button
                onClick={() => {
                  setShowModelModal(false);
                  resetModelForm();
                }}
                style={{
                  padding: '8px 20px', background: 'white', color: '#334155',
                  border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 13, fontWeight: 600,
                  cursor: 'pointer', transition: 'background-color 0.2s'
                }}
                onMouseOver={e => e.currentTarget.style.background = '#f1f5f9'}
                onMouseOut={e => e.currentTarget.style.background = 'white'}
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
