import React, { useEffect, useState, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { getOrders, updateOrder, getKtvUsers, getStations, getOrderAuditLog, syncOrders, syncSingleOrder, getFiltersData, fetchApi, createOrder, searchCustomers, bulkAssignOrders, bulkCancelOrders, suggestSmartKtv } from '../../api/client';
import { Search, ChevronLeft, ChevronRight, History, XCircle, Filter, RefreshCw, FileText, CheckCircle2, ClipboardCheck, Copy, UserPlus, UserPen, ShieldCheck, Download, Wrench, Settings, FolderOpen, Building2, MapPin, Users, Calendar, Plus, AlertTriangle, ExternalLink, RotateCcw, Edit3, Tag, Trash2, User, Maximize2, Minimize2, Loader2, ShoppingBag, Phone } from 'lucide-react';
import { WARRANTY_SERVICE_GROUPS, REPAIR_SERVICE_GROUPS, WORK_TYPE_SERVICES } from '../../utils/workTypes';
import { useConfirm } from '../../context/ConfirmContext';
import DateRangePicker from '../../components/DateRangePicker';
import CategoryTreeSelect from '../../components/CategoryTreeSelect';
import ProductTreeSelect from '../../components/ProductTreeSelect';
import { formatOrderId } from '../../utils/text';
import { useAuth } from '../../context/AuthContext';
import { usePermission } from '../../context/PermissionContext';
import { isValidPhone, normalizePhone, formatPhoneInput, PHONE_ERROR_MSG } from '../../utils/phone';
import ProvinceSelect from '../../components/ProvinceSelect';
import { isValidProvince, normalizeProvince } from '../../utils/provinces';
import { useStickyTableHeader } from '../../hooks/useStickyTableHeader';
import { SalesKtvSelect } from '../../components/SalesKtvSelect';
import { DispatchStationSelect } from '../../components/DispatchStationSelect';
import { OrderClassificationSection } from '../../components/OrderClassificationSection';
import OrderAuditTimeline from '../../components/OrderAuditTimeline';
import { EcomPlatformAvatar, detectEcomPlatform } from '../../components/EcomPlatformAvatar';
import MaskedCustomerOverrideModal, {
  canOverrideMaskedEcomOrder,
  isOrderCustomerOverridden,
} from '../../components/MaskedCustomerOverrideModal';


const ALL_SERVICE_TYPES = Array.from(new Set(Object.values(WORK_TYPE_SERVICES).flat()));

function removeAccents(str: string): string {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function formatDate(dateStr: string): string {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

function copyToClipboard(text: string): boolean {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text);
    return true;
  }
  try {
    const textArea = document.createElement("textarea");
    textArea.value = text;
    textArea.style.position = "fixed";
    textArea.style.left = "-999999px";
    textArea.style.top = "-999999px";
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch (err) {
    console.error('Fallback copy failed', err);
    return false;
  }
}

export interface ComboComponent {
  name: string;
  sku?: string;
  quantity: number;
}

export const KNOWN_COMBO_DEFINITIONS: Record<string, ComboComponent[]> = {
  // 1. Gói Giải pháp máy nóng lạnh treo tường W6412 (Gồm máy lọc nước UR3626/UR5676/UR5840 + Máy nóng lạnh W6412)
  'W6412-ECO': [
    { name: 'Máy lọc nước Truliva UR3626', sku: '104338-0002', quantity: 1 },
    { name: 'Máy nóng lạnh treo tường Truliva W6412', sku: '103057-001', quantity: 1 }
  ],
  'W6412-GOLD': [
    { name: 'Máy lọc nước Truliva UR5676', sku: '104222-0002', quantity: 1 },
    { name: 'Máy nóng lạnh treo tường Truliva W6412', sku: '103057-001', quantity: 1 }
  ],
  'W6412-PLATINUM': [
    { name: 'Máy lọc nước Truliva UR5840', sku: '104201-0003', quantity: 1 },
    { name: 'Máy nóng lạnh treo tường Truliva W6412', sku: '103057-001', quantity: 1 }
  ],

  // 2. Combo lõi lọc (Bộ nhiều lõi đóng gói chung)
  'COMBO-5676-GOLD': [
    { name: 'Lõi lọc PGP Truliva UR5676/UR5640/UR5440', quantity: 1 },
    { name: 'Lõi lọc CTO Truliva UR5676/UR5640/UR5440', quantity: 1 }
  ],
  'COMBO-5840-2LOI': [
    { name: 'Lõi lọc PGP Truliva UR5840', quantity: 1 },
    { name: 'Lõi lọc CTO Truliva UR5840', quantity: 1 }
  ],
  'COMBO-5840-3LOI': [
    { name: 'Lõi lọc PGP Truliva UR5840', quantity: 1 },
    { name: 'Lõi lọc CTO Truliva UR5840', quantity: 1 },
    { name: 'Lõi lọc RO Truliva UR5840', quantity: 1 }
  ]
};

export function getComboComponents(productName: string, sku?: string | null, rawItem?: any): ComboComponent[] | null {
  // 0. Ưu tiên hàng đầu: Trích xuất trực tiếp mảng components từ Pancake POS nếu có (Dynamic from POS)
  if (rawItem) {
    const posComponents = rawItem.components || rawItem.rawData?.components || rawItem.rawData?.composite_products;
    if (Array.isArray(posComponents) && posComponents.length > 0) {
      const extracted: ComboComponent[] = [];
      for (const c of posComponents) {
        const vInfo = c.variation_info || c.variation || c.component || {};
        const cName = vInfo.name || vInfo.product?.name || c.name || c.product_name;
        const cSku = vInfo.display_id || vInfo.id || c.sku;
        const cQty = Number(c.quantity) || 1;
        if (cName) {
          extracted.push({ name: cName, sku: cSku, quantity: cQty });
        }
      }
      if (extracted.length > 0) {
        return extracted;
      }
    }
  }

  const cleanSku = (sku || '').trim().toUpperCase();
  if (cleanSku && KNOWN_COMBO_DEFINITIONS[cleanSku]) {
    return KNOWN_COMBO_DEFINITIONS[cleanSku];
  }
  
  const cleanName = (productName || '').toLowerCase().trim();

  // 1. Chỉ phát hiện Gói Giải pháp W6412 khi tên có "w6412" kèm tier (eco/gold/platinum)
  if (cleanName.includes('w6412')) {
    if (cleanName.includes('eco')) {
      return KNOWN_COMBO_DEFINITIONS['W6412-ECO'];
    }
    if (cleanName.includes('gold')) {
      return KNOWN_COMBO_DEFINITIONS['W6412-GOLD'];
    }
    if (cleanName.includes('platinum')) {
      return KNOWN_COMBO_DEFINITIONS['W6412-PLATINUM'];
    }
  }

  // 2. Chỉ phát hiện Combo lõi lọc khi tên BẮT BUỘC có chữ "combo" hoặc "bộ "
  if (cleanName.includes('combo') || cleanName.startsWith('bộ ')) {
    if (cleanName.includes('5676')) {
      return KNOWN_COMBO_DEFINITIONS['COMBO-5676-GOLD'];
    }
    if (cleanName.includes('5840')) {
      if (cleanName.includes('3 lõi') || cleanName.includes('ro')) {
        return KNOWN_COMBO_DEFINITIONS['COMBO-5840-3LOI'];
      }
      return KNOWN_COMBO_DEFINITIONS['COMBO-5840-2LOI'];
    }
  }

  // BẤT KỲ sản phẩm đơn nào khác (Lõi lọc PGP, Lõi lọc CTO, Lõi lọc PCB, Máy UR5676, v.v.) -> return null
  return null;
}

const ROW_STATUS_OPTIONS = [
  { value: 'chờ xử lý', label: 'Chờ xử lý' },
  { value: 'đang thực hiện', label: 'Đã phân công' },
  { value: 'chờ duyệt', label: 'Chờ duyệt' },
  { value: 'hoàn thành', label: 'Hoàn thành' },
  { value: 'hủy đơn', label: 'Hủy đơn' },
  { value: 'đang hoàn', label: 'Đang hoàn' },
  { value: 'đang đổi', label: 'Đang đổi' },
  { value: 'hoàn một phần', label: 'Hoàn một phần' },
  { value: 'đã hoàn', label: 'Đã hoàn' },
  { value: 'đã đổi', label: 'Đã đổi' },
];

// Helper to load saved filters from sessionStorage
function getSavedFilter<T = any>(key: string, defaultValue: T): T {
  try {
    const saved = sessionStorage.getItem('truliva_order_filters');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed[key] !== undefined) {
        return parsed[key];
      }
    }
  } catch (e) {
    console.error('Error parsing saved filters:', e);
  }
  return defaultValue;
}

export default function OrderList() {
  const location = useLocation();
  const { confirm } = useConfirm();
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'warning' } | null>(null);

  const showToast = (message: string, type: 'success' | 'error' | 'warning' = 'success') => {
    setToast({ message, type });
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  };

  const alert = (message: string) => {
    const msgLower = message.toLowerCase();
    const isSuccess = msgLower.includes('thành công') || msgLower.includes('copy') || msgLower.includes('sao chép');
    showToast(message, isSuccess ? 'success' : 'error');
  };

  const { user: currentUser } = useAuth();
  const { hasPermission } = usePermission();
  const canOverrideMaskedCustomer = hasPermission('ORDER_OVERRIDE_MASKED_CUSTOMER');
  const [overrideCustomerOrder, setOverrideCustomerOrder] = useState<any | null>(null);
  const isViewOnlyStaff = currentUser?.role === 'STAFF' && currentUser?.group === 'Service';
  const canExportExcel = hasPermission('ORDER_EXPORT_EXCEL');
  const canUseAutoRefresh = hasPermission('ORDER_AUTO_REFRESH');
  const canCancelOrder = hasPermission('ORDER_CANCEL');
  const canReopenOrder = hasPermission('ORDER_REOPEN');
  const canSyncSingle = hasPermission('ORDER_SYNC_SINGLE');
  const canCompleteManual = hasPermission('ORDER_COMPLETE_MANUAL');
  const canCompleteOwn = hasPermission('ORDER_COMPLETE_OWN');
  const canCompleteOrder = (order: any) =>
    canCompleteManual ||
    (canCompleteOwn && Boolean(currentUser?.id) && order?.rawData?.creator?.id === currentUser?.id);
  const navigate = useNavigate();
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [_error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState<boolean>(() => getSavedFilter('autoRefresh', true));
  const [wsConnected, setWsConnected] = useState(false);

  // Track whether user is actively interacting (filtering/searching) to pause real-time updates
  const isUserInteractingRef = useRef(false);
  const wsDebounceTimerRef = useRef<any>(null);
  const ordersFingerprint = useRef<string>('');

  // Filters

  const [search, setSearch] = useState<string>(() => {
    try {
      const sp = new URLSearchParams(window.location.search).get('search');
      if (sp) return sp;
    } catch {}
    return getSavedFilter('search', '');
  });
  const [debouncedSearch, setDebouncedSearch] = useState<string>(() => {
    try {
      const sp = new URLSearchParams(window.location.search).get('search');
      if (sp) return sp;
    } catch {}
    return getSavedFilter('search', '');
  });

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const searchParam = params.get('search') || location.state?.search;
    if (searchParam) {
      setSearch(String(searchParam));
      setDebouncedSearch(String(searchParam));
    }
  }, [location.search, location.state]);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search);
    }, 500);
    return () => clearTimeout(handler);
  }, [search]);

  // Only reset page to 1 when search text changes IF it is not the initial mount load
  const isInitialSearchMountRef = useRef(true);
  useEffect(() => {
    if (isInitialSearchMountRef.current) {
      isInitialSearchMountRef.current = false;
      return;
    }
    setPage(1);
  }, [debouncedSearch]);

  const [sortBy, setSortBy] = useState<string>(() => getSavedFilter('sortBy', 'createdAt'));
  const [sortOrder, setSortOrder] = useState<string>(() => getSavedFilter('sortOrder', 'desc'));

  // Date Filters
  const [customStartDate, setCustomStartDate] = useState<string>(() => getSavedFilter('customStartDate', ''));
  const [customEndDate, setCustomEndDate] = useState<string>(() => getSavedFilter('customEndDate', ''));

  // Pagination
  const [page, setPage] = useState<number>(() => getSavedFilter('page', 1));
  const [pageSize, setPageSize] = useState<number>(() => getSavedFilter('pageSize', 100));
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [pageInput, setPageInput] = useState('1');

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
    dependencies: [orders.length, currentUser?.role],
  });

  useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  // Advanced Filtering States
  const [filterPancakeOrderId, setFilterPancakeOrderId] = useState<string>(() => getSavedFilter('filterPancakeOrderId', ''));
  const [filterAdminStatuses, setFilterAdminStatuses] = useState<string[]>(() => getSavedFilter('filterAdminStatuses', []));
  const [filterKtvIds, setFilterKtvIds] = useState<string[]>(() => getSavedFilter('filterKtvIds', []));
  const [filterWorkTypes, setFilterWorkTypes] = useState<string[]>(() => getSavedFilter('filterWorkTypes', []));
  const [filterMainStationIds, setFilterMainStationIds] = useState<string[]>(() => getSavedFilter('filterMainStationIds', []));
  const [filterCustomerName, setFilterCustomerName] = useState<string>(() => getSavedFilter('filterCustomerName', ''));
  const [filterCustomerPhone, setFilterCustomerPhone] = useState<string>(() => getSavedFilter('filterCustomerPhone', ''));

  // Added filters
  const [dateType, setDateType] = useState<string>(() => getSavedFilter('dateType', 'createdAt'));
  const [ktvSearch, setKtvSearch] = useState('');
  const [techStationSearch, setTechStationSearch] = useState('');
  const [creatorSearch, setCreatorSearch] = useState('');
  const [filterServiceTypes, setFilterServiceTypes] = useState<string[]>(() => getSavedFilter('filterServiceTypes', []));
  const [filterProductCategories, setFilterProductCategories] = useState<string[]>(() => getSavedFilter('filterProductCategories', []));
  const [filterProductNames, setFilterProductNames] = useState<string[]>(() => getSavedFilter('filterProductNames', []));
  const [filterTechStationIds, setFilterTechStationIds] = useState<string[]>(() => getSavedFilter('filterTechStationIds', []));
  const [filterProvinces, setFilterProvinces] = useState<string[]>(() => getSavedFilter('filterProvinces', []));
  const [filterCreators, setFilterCreators] = useState<string[]>(() => {
    const legacy = getSavedFilter('filterCreator', '');
    const saved = getSavedFilter('filterCreators', null);
    if (saved !== null) return saved;
    return legacy ? [legacy] : [];
  });

  // Save filters to sessionStorage on change
  useEffect(() => {
    const filterState = {
      search,
      customStartDate,
      customEndDate,
      dateType,
      sortBy,
      sortOrder,
      filterPancakeOrderId,
      filterAdminStatuses,
      filterKtvIds,
      filterWorkTypes,
      filterMainStationIds,
      filterCustomerName,
      filterCustomerPhone,
      filterServiceTypes,
      filterProductCategories,
      filterProductNames,
      filterTechStationIds,
      filterProvinces,
      filterCreators,
      autoRefresh,
      page,
      pageSize
    };
    sessionStorage.setItem('truliva_order_filters', JSON.stringify(filterState));
  }, [
    search,
    customStartDate,
    customEndDate,
    dateType,
    sortBy,
    sortOrder,
    filterPancakeOrderId,
    filterAdminStatuses,
    filterKtvIds,
    filterWorkTypes,
    filterMainStationIds,
    filterCustomerName,
    filterCustomerPhone,
    filterServiceTypes,
    filterProductCategories,
    filterProductNames,
    filterTechStationIds,
    filterProvinces,
    filterCreators,
    autoRefresh,
    page,
    pageSize
  ]);

  // Dropdown / Popover states
  const [activeDropdown, setActiveDropdown] = useState<'main' | 'pancakeOrderId' | 'adminStatuses' | 'ktvIds' | 'workTypes' | 'mainStationIds' | 'customerName' | 'customerPhone' | 'serviceTypes' | 'productCategories' | 'productNames' | 'techStationIds' | 'provinces' | 'appointmentTimeFilter' | 'completedTimeFilter' | 'createdTimeFilter' | 'updatedTimeFilter' | 'creator' | null>(null);

  // Temporary filter states for the popover/modal
  const [tempPancakeOrderId, setTempPancakeOrderId] = useState('');
  const [tempAdminStatuses, setTempAdminStatuses] = useState<string[]>([]);
  const [tempKtvIds, setTempKtvIds] = useState<string[]>([]);
  const [tempWorkTypes, setTempWorkTypes] = useState<string[]>([]);
  const [tempMainStationIds, setTempMainStationIds] = useState<string[]>([]);
  const [tempCustomerName, setTempCustomerName] = useState('');
  const [tempCustomerPhone, setTempCustomerPhone] = useState('');
  const [tempCreators, setTempCreators] = useState<string[]>([]);

  const [tempServiceTypes, setTempServiceTypes] = useState<string[]>([]);
  const [tempProductCategories, setTempProductCategories] = useState<string[]>([]);
  const [tempProductNames, setTempProductNames] = useState<string[]>([]);
  const [tempTechStationIds, setTempTechStationIds] = useState<string[]>([]);
  const [tempProvinces, setTempProvinces] = useState<string[]>([]);

  const [dbFilterOptions, setDbFilterOptions] = useState<{
    categories: string[];
    productNames: string[];
    products: any[];
    techStations: any[];
    provinces: string[];
    creators: string[];
  }>({
    categories: [],
    productNames: [],
    products: [],
    techStations: [],
    provinces: [],
    creators: []
  });

  const [stats, setStats] = useState<{
    total: number;
    pending: number;
    assigned: number;
    completed: number;
    cancelled: number;
    returnExchange: number;
  }>({
    total: 0,
    pending: 0,
    assigned: 0,
    completed: 0,
    cancelled: 0,
    returnExchange: 0
  });

  // Assignment Modal
  const [assignModal, setAssignModal] = useState<{ isOpen: boolean; orderId: string; order: any } | null>(null);
  const [stations, setStations] = useState<any[]>([]);
  const [ktvs, setKtvs] = useState<any[]>([]);
  const [allKtvs, setAllKtvs] = useState<any[]>([]);

  const [selectedMain, setSelectedMain] = useState('');
  const [selectedTech, setSelectedTech] = useState('');
  const [selectedKtv, setSelectedKtv] = useState('');
  const [selectedSalesKtv, setSelectedSalesKtv] = useState('');
  const [isSalesKtvManuallyCleared, setIsSalesKtvManuallyCleared] = useState(false);
  const [appointmentDate, setAppointmentDate] = useState('');
  const [appointmentTime, setAppointmentTime] = useState('08:30');
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [workType, setWorkType] = useState('');
  const [serviceType, setServiceType] = useState('');
  const [assignPromoCode, setAssignPromoCode] = useState('');
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [productsStock, setProductsStock] = useState<any[]>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>('');
  const [posOriginalWarehouse, setPosOriginalWarehouse] = useState<{ id: string; name: string } | null>(null);
  const [loadingInventory, setLoadingInventory] = useState<boolean>(false);
  const [warehouseSearch, setWarehouseSearch] = useState('');
  const [showWarehouseDropdown, setShowWarehouseDropdown] = useState(false);
  const [tempItems, setTempItems] = useState<any[]>([]);

  // Ảnh chụp giá trị form lúc mở modal sửa đơn:
  // - assignInitialForm: giá trị form ban đầu -> phát hiện người dùng có thay đổi để nhắc bấm Lưu.
  // - assignDispatchOrigRef: kho/trạm/KTV thật trong DB lúc mở -> chỉ gửi trường điều phối thực sự đổi,
  //   tránh form cũ ghi đè phân công vừa được người khác lưu (sự cố đơn #6788).
  const [assignInitialForm, setAssignInitialForm] = useState<Record<string, string> | null>(null);
  const assignDispatchOrigRef = useRef<{ orderId: string; main: string; tech: string; ktv: string; warehouseId: string } | null>(null);
  const assignInitialFormRef = useRef<Record<string, string> | null>(null);
  assignInitialFormRef.current = assignInitialForm;
  const assignFormLiveRef = useRef<Record<string, string>>({});
  const requestCloseAssignModalRef = useRef<() => void>(() => {});

  // Bulk Assign States
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [isBulkAssignOpen, setIsBulkAssignOpen] = useState(false);
  const [bulkMainStationId, setBulkMainStationId] = useState('');
  const [bulkTechStationId, setBulkTechStationId] = useState('');
  const [bulkAssignedKtvId, setBulkAssignedKtvId] = useState('');
  const [bulkAppointmentDate, setBulkAppointmentDate] = useState('');
  const [bulkAppointmentTime, setBulkAppointmentTime] = useState('08:30');
  const [bulkRescheduleReason, setBulkRescheduleReason] = useState('');
  const [bulkWarehouseId, setBulkWarehouseId] = useState('');
  const [bulkKtvs, setBulkKtvs] = useState<any[]>([]);
  const [bulkWarehouseSearch, setBulkWarehouseSearch] = useState('');
  const [showBulkWarehouseDropdown, setShowBulkWarehouseDropdown] = useState(false);
  const [bulkWorkType, setBulkWorkType] = useState('');
  const [bulkServiceType, setBulkServiceType] = useState('');
  const [showBulkServiceDropdown, setShowBulkServiceDropdown] = useState(false);


  const warehouseBlurTimeoutRef = useRef<any>(null);
  const selectedWarehouseIdRef = useRef(selectedWarehouseId);
  selectedWarehouseIdRef.current = selectedWarehouseId;
  const warehouseSearchRef = useRef(warehouseSearch);
  warehouseSearchRef.current = warehouseSearch;
  const warehousesRef = useRef(warehouses);
  warehousesRef.current = warehouses;

  const bulkWarehouseBlurTimeoutRef = useRef<any>(null);
  const bulkWarehouseIdRef = useRef(bulkWarehouseId);
  bulkWarehouseIdRef.current = bulkWarehouseId;
  const bulkWarehouseSearchRef = useRef(bulkWarehouseSearch);
  bulkWarehouseSearchRef.current = bulkWarehouseSearch;

  useEffect(() => {
    const selectedWh = warehouses.find(w => String(w.id) === String(selectedWarehouseId));
    if (selectedWh) {
      setWarehouseSearch(selectedWh.name);
    } else if (posOriginalWarehouse?.id && String(posOriginalWarehouse.id) === String(selectedWarehouseId)) {
      setWarehouseSearch(posOriginalWarehouse.name || '');
    }
  }, [selectedWarehouseId, warehouses, posOriginalWarehouse]);

  // Smart Dispatching Suggestions
  const [suggestedMain, setSuggestedMain] = useState<any>(null);
  const [suggestedTech, setSuggestedTech] = useState<any>(null);
  const [suggestedKtv, setSuggestedKtv] = useState<any>(null);
  const [suggestedReasons, setSuggestedReasons] = useState<string[]>([]);
  const [suggestedConfidence, setSuggestedConfidence] = useState<number | undefined>(undefined);
  const [alternativeSuggestions, setAlternativeSuggestions] = useState<any[]>([]);
  const [loadingSmartSuggest, setLoadingSmartSuggest] = useState(false);

  // Audit Log Modal
  const [auditModal, setAuditModal] = useState<{ isOpen: boolean; orderId: string } | null>(null);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Cancel Modal
  const [cancelModal, setCancelModal] = useState<{ isOpen: boolean; orderId: string } | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Pancake Sync Warning Modal
  const [syncWarningModal, setSyncWarningModal] = useState<{
    isOpen: boolean;
    message: string;
    orderLink?: string;
    pancakeOrderId?: number;
  } | null>(null);

  // Create Manual Order Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [originalAppointmentDate, setOriginalAppointmentDate] = useState<string>('');
  const todayVnStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
  const [showCreateServiceDropdown, setShowCreateServiceDropdown] = useState(false);
  const [newOrderForm, setNewOrderForm] = useState({
    customerName: '',
    customerPhone: '',
    address: '',
    province: '',
    workType: '',
    serviceType: '',
    appointmentDate: '',
    appointmentTime: '08:30',
    items: [] as any[],
    moneyToCollect: 0,
    note: '',
    promoCode: '',
    hotlineTicketId: ''
  });

  // Tự động mở rộng Modal khi danh sách chọn sản phẩm ProductTreeSelect mở ra, hoặc người dùng chủ động mở rộng
  const [isCreateProductSelectOpen, setIsCreateProductSelectOpen] = useState(false);
  const [isManualCreateModalExpanded, setIsManualCreateModalExpanded] = useState(false);
  const isCreateModalWide = isCreateProductSelectOpen || isManualCreateModalExpanded;

  const [isAssignProductSelectOpen, setIsAssignProductSelectOpen] = useState(false);
  const [isAssignModalExpanded, setIsAssignModalExpanded] = useState(false);
  const [isSubmittingAssign, setIsSubmittingAssign] = useState(false);
  const isAssignModalWide = isAssignProductSelectOpen || isAssignModalExpanded;
  const skipFetchRef = useRef(false);

  // Khóa cuộn trang nền khi mở bất kỳ modal nào (Phân công, Tạo/Sửa ca thủ công, Phân công hàng loạt, Lịch sử, Hủy đơn...)
  const isAnyModalOpen = Boolean(
    assignModal?.isOpen ||
    showCreateModal ||
    isBulkAssignOpen ||
    auditModal?.isOpen ||
    cancelModal?.isOpen ||
    syncWarningModal?.isOpen
  );

  useEffect(() => {
    if (isAnyModalOpen) {
      const originalOverflow = document.body.style.overflow;
      const originalPaddingRight = document.body.style.paddingRight;
      const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

      document.body.style.overflow = 'hidden';
      if (scrollbarWidth > 0) {
        document.body.style.paddingRight = `${scrollbarWidth}px`;
      }

      return () => {
        document.body.style.overflow = originalOverflow;
        document.body.style.paddingRight = originalPaddingRight;
      };
    }
  }, [isAnyModalOpen]);

  // Tự động mở modal và điền sẵn thông tin khi chuyển từ Hotline Ticket
  useEffect(() => {
    const ticket = location.state?.createFromTicket || location.state?.hotlineTicket;
    if (ticket) {
      const reqType = ticket.phase3RequestType || ticket.serviceRequestType || ticket.workType || '';
      const srvType = ticket.phase3ServiceType || ticket.serviceType || '';

      const ticketAddress = ticket.address || ticket.customerAddress || '';
      const ticketProvince = ticket.provinceName || ticket.province || '';
      const ticketProduct = (ticket.productName || '').trim();

      setEditingOrderId(null);
      setOriginalAppointmentDate('');
      setCustomerSuggestions([]);
      skipFetchRef.current = true;

      setNewOrderForm({
        customerName: ticket.customerName || '',
        customerPhone: ticket.customerPhone || '',
        address: ticketAddress,
        province: ticketProvince,
        workType: reqType || 'Sửa chữa',
        serviceType: srvType || (['Giao hàng và Lắp đặt', 'Lắp đặt', 'Giao hàng', 'Thay lọc', 'Thay lõi lọc'].includes(reqType) ? 'Công việc đã bao gồm dịch vụ' : ''),
        appointmentDate: '',
        appointmentTime: '08:30',
        items: ticketProduct ? [{ productName: ticketProduct, sku: null, quantity: 1, price: 0 }] : [],
        moneyToCollect: 0,
        note: (ticket.consultationNote || ticket.customerSupportDetail || ticket.note || (ticket.ticketCode ? `[Tạo từ Ticket Hotline ${ticket.ticketCode}]` : '')).trim(),
        promoCode: '',
        hotlineTicketId: ticket.id
      });

      fetchApi('/inventory/stock')
        .then(invData => {
          const whs = invData.warehouses || [];
          const prods = invData.products || [];
          setWarehouses(whs);
          setProductsStock(prods);

          if (ticketProduct && prods.length > 0) {
            const cleanProd = ticketProduct.toLowerCase();
            const matched = prods.find((p: any) => {
              if (!p.name) return false;
              const pName = p.name.toLowerCase();
              return pName === cleanProd || pName.includes(cleanProd) || cleanProd.includes(pName);
            });
            if (matched) {
              setNewOrderForm(prev => ({
                ...prev,
                items: [{ productName: matched.name, sku: matched.sku || null, quantity: 1, price: matched.sellingPrice || matched.price || 0 }]
              }));
            }
          }
        })
        .catch(console.error);

      setShowCreateModal(true);
      window.history.replaceState({}, document.title);
    }
  }, [location.state]);

  const [promosList, setPromosList] = useState<any[]>([]);

  useEffect(() => {
    fetchApi('/promos')
      .then(data => setPromosList(data || []))
      .catch(console.error);
  }, []);

  const [customerSuggestions, setCustomerSuggestions] = useState<any[]>([]);
  const [customerSearching, setCustomerSearching] = useState(false);
  const [showCustomerSuggestions, setShowCustomerSuggestions] = useState(false);
  const phoneSuggestionRef = useRef<HTMLDivElement>(null);

  // Click ngoài container số điện thoại -> đóng dropdown gợi ý
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (phoneSuggestionRef.current && !phoneSuggestionRef.current.contains(e.target as Node)) {
        setShowCustomerSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    const digits = newOrderForm.customerPhone.replace(/\D/g, '').trim();
    // Phải gõ đủ 10 ký tự số liền kề nhau và bắt đầu bằng số 0 mới hiện kết quả gợi ý
    if (!/^0\d{9}$/.test(digits)) {
      setCustomerSuggestions([]);
      setShowCustomerSuggestions(false);
      setCustomerSearching(false);
      return;
    }
    if (skipFetchRef.current) {
      skipFetchRef.current = false;
      return;
    }

    setCustomerSearching(true);
    const delayDebounceFn = setTimeout(async () => {
      try {
        const results = await searchCustomers(digits);
        const list = Array.isArray(results) ? results : [];
        setCustomerSuggestions(list);
        setShowCustomerSuggestions(list.length > 0);
      } catch (err) {
        console.error('Lỗi tìm kiếm khách hàng:', err);
        setCustomerSuggestions([]);
        setShowCustomerSuggestions(false);
      } finally {
        setCustomerSearching(false);
      }
    }, 250);

    return () => clearTimeout(delayDebounceFn);
  }, [newOrderForm.customerPhone]);

  const handleSelectCustomer = (cust: any) => {
    skipFetchRef.current = true;
    setShowCustomerSuggestions(false);
    setCustomerSuggestions([]);

    setNewOrderForm(prev => {
      const next = { ...prev };
      if (cust.fullName) next.customerName = cust.fullName;
      if (cust.phoneNumber) next.customerPhone = cust.phoneNumber;
      const addr = cust.fullAddress || cust.address;
      if (addr) next.address = addr;
      
      // Chuẩn hóa Tỉnh/Thành
      if (cust.provinceName) {
        next.province = normalizeProvince(cust.provinceName) || cust.provinceName;
      }

      // Tự động điền Serial vào note nếu có
      if (cust.serialNumber) {
        const serialTag = `[Serial máy: ${cust.serialNumber}]`;
        if (!next.note.includes(cust.serialNumber)) {
          next.note = next.note ? `${next.note} - ${serialTag}` : serialTag;
        }
      }

      // Tự động điền sản phẩm nếu khách hàng có máy/sản phẩm và form chưa chọn sản phẩm nào
      if (cust.productName && next.items.length === 0) {
        const cleanProdName = cust.productName.trim();
        const matched = productsStock.find(p => 
          p.name.toLowerCase() === cleanProdName.toLowerCase() ||
          (p.sku && cleanProdName.toLowerCase().includes(p.sku.toLowerCase()))
        );
        if (matched) {
          next.items = [{
            productName: matched.name,
            sku: matched.sku || '',
            quantity: 1,
            price: matched.sellingPrice || 0
          }];
        } else {
          next.items = [{
            productName: cleanProdName,
            sku: '',
            quantity: 1,
            price: 0
          }];
        }
      }

      return next;
    });
  };

  const [syncingPosProducts, setSyncingPosProducts] = useState(false);

  const handleSyncPosProducts = async () => {
    try {
      setSyncingPosProducts(true);
      await fetchApi('/inventory/sync', { method: 'POST' });
      const invData = await fetchApi('/inventory/stock');
      const whs = invData.warehouses || [];
      const prods = invData.products || [];
      setWarehouses(whs);
      setProductsStock(prods);
      alert('🎉 Đã đồng bộ danh mục sản phẩm active từ Pancake POS thành công!');
    } catch (err: any) {
      alert(err.message || 'Lỗi đồng bộ sản phẩm từ POS');
    } finally {
      setSyncingPosProducts(false);
    }
  };

  const openCreateModal = () => {
    setEditingOrderId(null);
    setOriginalAppointmentDate('');
    setCustomerSuggestions([]);
    setShowCustomerSuggestions(false);
    setCustomerSearching(false);
    skipFetchRef.current = false;
    setNewOrderForm({
      customerName: '',
      customerPhone: '',
      address: '',
      province: '',
      workType: '',
      serviceType: '',
      appointmentDate: '',
      appointmentTime: '08:30',
      items: [],
      moneyToCollect: 0,
      note: '',
      promoCode: '',
      hotlineTicketId: ''
    });

    fetchApi('/inventory/stock')
      .then(invData => {
        const whs = invData.warehouses || [];
        const prods = invData.products || [];
        setWarehouses(whs);
        setProductsStock(prods);
      })
      .catch(console.error);

    setShowCreateModal(true);
  };

  const openEditManualOrderModal = (order: any) => {
    setCustomerSuggestions([]);
    setShowCustomerSuggestions(false);
    setCustomerSearching(false);
    skipFetchRef.current = true;

    // Parse appointmentDate and appointmentTime from order.appointmentTime
    let appDateStr = '';
    let appTimeStr = '08:30';
    if (order.appointmentTime) {
      const d = new Date(order.appointmentTime);
      const localDate = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
      const iso = localDate.toISOString();
      appDateStr = iso.slice(0, 10);
      appTimeStr = iso.slice(11, 16);
    }

    setNewOrderForm({
      customerName: order.billFullName || '',
      customerPhone: normalizePhone(order.billPhoneNumber || '') || order.billPhoneNumber || '',
      address: order.shippingAddress?.full_address || order.customer?.fullAddress || '',
      province: (() => {
        const rawP = order.shippingAddress?.province_name || order.customer?.provinceName || '';
        return normalizeProvince(rawP) || rawP;
      })(),
      workType: order.workType || '',
      serviceType: order.serviceType || '',
      appointmentDate: appDateStr,
      appointmentTime: appTimeStr,
      items: order.items ? order.items.map((it: any) => ({
        productName: it.productName || '',
        sku: it.sku || '',
        quantity: it.quantity || 1,
        price: it.price || 0
      })) : [],
      moneyToCollect: order.moneyToCollect || 0,
      note: order.note || '',
      promoCode: order.promoCode || '',
      hotlineTicketId: ''
    });

    fetchApi('/inventory/stock')
      .then(invData => {
        const whs = invData.warehouses || [];
        const prods = invData.products || [];
        setWarehouses(whs);
        setProductsStock(prods);
      })
      .catch(console.error);

    setEditingOrderId(order.id);
    setOriginalAppointmentDate(appDateStr);
    setShowCreateModal(true);
  };

  const submitCreateManualOrder = async () => {
    if (!newOrderForm.customerName.trim()) {
      alert('Vui lòng nhập tên khách hàng.');
      return;
    }
    if (!isValidPhone(newOrderForm.customerPhone)) {
      alert(PHONE_ERROR_MSG);
      return;
    }
    if (!newOrderForm.address.trim()) {
      alert('Vui lòng nhập địa chỉ chi tiết.');
      return;
    }
    if (!newOrderForm.province.trim() || !isValidProvince(newOrderForm.province)) {
      alert('Vui lòng chọn Tỉnh / Thành phố hợp lệ từ danh sách Pancake POS.');
      return;
    }
    if (!newOrderForm.note.trim()) {
      alert('Vui lòng nhập ghi chú.');
      return;
    }
    if (!newOrderForm.workType) {
      alert('Vui lòng chọn loại công việc.');
      return;
    }
    if (!newOrderForm.serviceType || !newOrderForm.serviceType.trim()) {
      alert('Vui lòng chọn hoặc nhập loại dịch vụ chi tiết.');
      return;
    }
    if (newOrderForm.items.length === 0) {
      alert('Vui lòng chọn ít nhất một sản phẩm đi kèm.');
      return;
    }

    if (newOrderForm.workType === 'Bảo hành') {
      const validWarrantyServices = Object.values(WARRANTY_SERVICE_GROUPS).flat();
      if (!validWarrantyServices.includes(newOrderForm.serviceType)) {
        alert('Loại dịch vụ chi tiết không hợp lệ. Vui lòng chọn một gợi ý trong danh mục.');
        return;
      }
    } else if (newOrderForm.workType === 'Sửa chữa') {
      const validRepairServices = Object.values(REPAIR_SERVICE_GROUPS).flat();
      if (!validRepairServices.includes(newOrderForm.serviceType)) {
        alert('Loại dịch vụ chi tiết không hợp lệ. Vui lòng chọn một gợi ý trong danh mục.');
        return;
      }
    }

    if (!newOrderForm.appointmentDate) {
      alert('Vui lòng chọn Thời gian hẹn khách (Ngày hẹn).');
      return;
    }

    if (newOrderForm.appointmentDate < todayVnStr) {
      if (!editingOrderId || newOrderForm.appointmentDate !== originalAppointmentDate) {
        alert('Thời gian hẹn khách không được ở trong quá khứ. Vui lòng chọn từ ngày hôm nay trở đi.');
        return;
      }
    }

    let appointmentTimeStr = null;
    if (newOrderForm.appointmentDate) {
      appointmentTimeStr = `${newOrderForm.appointmentDate}T${newOrderForm.appointmentTime || '08:30'}:00`;
    }

    try {
      setLoading(true);
      const payload = {
        customerName: newOrderForm.customerName.trim(),
        customerPhone: newOrderForm.customerPhone.trim(),
        address: newOrderForm.address.trim(),
        province: newOrderForm.province.trim(),
        workType: newOrderForm.workType,
        serviceType: newOrderForm.serviceType,
        appointmentTime: appointmentTimeStr,
        items: newOrderForm.items,
        moneyToCollect: Number(newOrderForm.moneyToCollect) || 0,
        note: newOrderForm.note.trim(),
        promoCode: newOrderForm.promoCode.trim().toUpperCase() || null,
        hotlineTicketId: newOrderForm.hotlineTicketId || null
      };

      if (editingOrderId) {
        await updateOrder(editingOrderId, payload);
        alert('Cập nhật ca dịch vụ thành công!');
      } else {
        await createOrder(payload);
        alert('Tạo ca dịch vụ thành công!');
      }
      setShowCreateModal(false);
      setEditingOrderId(null);
      setIsCreateProductSelectOpen(false);
      setIsManualCreateModalExpanded(false);
      setPage(1);
      fetchOrdersData();
    } catch (err: any) {
      alert(err.message || (editingOrderId ? 'Lỗi khi cập nhật ca dịch vụ' : 'Lỗi khi tạo ca dịch vụ'));
    } finally {
      setLoading(false);
    }
  };


  const getDateRange = () => {
    const start = customStartDate ? new Date(customStartDate + 'T00:00:00').toISOString() : '';
    const end = customEndDate ? new Date(customEndDate + 'T23:59:59').toISOString() : '';
    return { startDate: start, endDate: end };
  };

  const fetchOrdersData = async (options?: { silent?: boolean }) => {
    const isSilent = options?.silent ?? false;
    try {
      if (!isSilent) setLoading(true);
      const { startDate, endDate } = getDateRange();
      const res = await getOrders({
        page,
        limit: pageSize,
        search: debouncedSearch,
        sortBy,
        sortOrder,
        startDate,
        endDate,
        pancakeOrderId: filterPancakeOrderId,
        adminStatuses: filterAdminStatuses,
        assignedKtvIds: filterKtvIds,
        workTypes: filterWorkTypes,
        mainStationIds: filterMainStationIds,
        customerName: filterCustomerName,
        customerPhone: filterCustomerPhone,
        serviceTypes: filterServiceTypes,
        productCategories: filterProductCategories,
        productNames: filterProductNames,
        techStationIds: filterTechStationIds,
        provinces: filterProvinces,
        dateType: dateType,
        creators: filterCreators
      });

      // Only update orders state if data actually changed (avoid unnecessary re-renders / glitch)
      const newFingerprint = JSON.stringify(res.orders.map((o: any) => o.id + ':' + o.updatedAt));
      if (isSilent && ordersFingerprint.current === newFingerprint) {
        // Data hasn't changed, skip re-render
        return;
      }
      ordersFingerprint.current = newFingerprint;

      setOrders(res.orders);
      setTotalPages(res.pagination.totalPages);
      setTotalItems(res.pagination.total);
      if (res.stats) {
        setStats(res.stats);
      }
    } catch (err: any) {
      setError(err.message || 'Lỗi tải danh sách');
    } finally {
      if (!isSilent) setLoading(false);
    }
  };

  // Keep references updated to avoid closure stale state in WebSocket event listener
  const fetchOrdersDataRef = useRef(fetchOrdersData);
  const autoRefreshRef = useRef(autoRefresh);

  useEffect(() => {
    fetchOrdersDataRef.current = fetchOrdersData;
  });

  useEffect(() => {
    autoRefreshRef.current = autoRefresh;
  }, [autoRefresh]);

  // Track user interaction state for WebSocket smart-pause
  useEffect(() => {
    const isTypingSearch = search !== debouncedSearch;
    const hasModalOpen = !!showCreateModal || !!assignModal || !!cancelModal;
    const hasDropdownOpen = activeDropdown !== null;

    isUserInteractingRef.current = isTypingSearch || hasModalOpen || hasDropdownOpen;
  }, [
    search, debouncedSearch,
    showCreateModal, assignModal, cancelModal, activeDropdown
  ]);

  // ESC Key listener to exit Assign Modal, Popovers, etc.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isAssignProductSelectOpen) {
          setIsAssignProductSelectOpen(false);
          return;
        }
        if (syncWarningModal?.isOpen) {
          setSyncWarningModal(null);
          return;
        }
        if (auditModal?.isOpen) {
          setAuditModal(null);
          return;
        }
        if (cancelModal?.isOpen) {
          setCancelModal(null);
          return;
        }
        if (showCreateModal) {
          setShowCreateModal(false);
          return;
        }
        if (assignModal?.isOpen) {
          // Hỏi lại nếu form có thay đổi chưa lưu (hàm đọc state mới nhất qua ref)
          requestCloseAssignModalRef.current();
          return;
        }
        if (activeDropdown !== null) {
          setActiveDropdown(null);
          return;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isAssignProductSelectOpen,
    syncWarningModal,
    auditModal,
    cancelModal,
    showCreateModal,
    assignModal,
    activeDropdown
  ]);

  // WebSocket connection & real-time sync
  useEffect(() => {
    if (!canUseAutoRefresh) return;

    let socket: WebSocket | null = null;
    let reconnectTimeout: any = null;
    let isMounted = true;

    function connect() {
      if (!isMounted) return;
      try {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const host = window.location.host;
        const wsUrl = `${protocol}//${host}/ws`;
        
        socket = new WebSocket(wsUrl);

        socket.onopen = () => {
          if (isMounted) {
            setWsConnected(true);
            console.log('WebSocket connected successfully');
          }
        };

        socket.onmessage = (event) => {
          if (!isMounted) return;
          try {
            const message = JSON.parse(event.data);
            if (message.type === 'ORDER_UPDATED') {
              if (autoRefreshRef.current) {
                // Smart Pause: Skip fetch if user is actively interacting (typing search, modal open, dropdown open)
                if (isUserInteractingRef.current) {
                  console.log('Real-time update received but user is interacting, skipping refresh');
                  return;
                }
                // Debounce: If multiple WS events arrive rapidly, only fetch once after 800ms of quiet
                if (wsDebounceTimerRef.current) {
                  clearTimeout(wsDebounceTimerRef.current);
                }
                wsDebounceTimerRef.current = setTimeout(() => {
                  console.log('Real-time order update received, refreshing...', message.data);
                  fetchOrdersDataRef.current({ silent: true });
                  wsDebounceTimerRef.current = null;
                }, 800);
              }
            }
          } catch (err) {
            console.error('Error parsing WebSocket message:', err);
          }
        };

        socket.onclose = () => {
          if (isMounted) {
            setWsConnected(false);
            console.log('WebSocket disconnected, scheduling reconnect in 5s...');
            reconnectTimeout = setTimeout(connect, 5000);
          }
        };

        socket.onerror = (err) => {
          console.error('WebSocket error:', err);
        };
      } catch (err) {
        console.error('Failed to create WebSocket:', err);
        if (isMounted) {
          reconnectTimeout = setTimeout(connect, 5000);
        }
      }
    }

    connect();

    return () => {
      isMounted = false;
      if (socket) socket.close();
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
    };
  }, [currentUser, canUseAutoRefresh]);

  useEffect(() => {
    fetchOrdersData();
  }, [
    page,
    pageSize,
    sortBy,
    sortOrder,
    customStartDate,
    customEndDate,
    filterPancakeOrderId,
    filterAdminStatuses,
    filterKtvIds,
    filterWorkTypes,
    filterMainStationIds,
    filterCustomerName,
    filterCustomerPhone,
    filterServiceTypes,
    filterProductCategories,
    filterProductNames,
    filterTechStationIds,
    filterProvinces,
    filterCreators,
    dateType,
    debouncedSearch
  ]);

  useEffect(() => {
    // Only poll if autoRefresh is enabled AND WebSocket is not connected
    if (!canUseAutoRefresh || !autoRefresh || wsConnected) return;

    // Smart Pause: Pause polling if user is actively interacting to avoid interrupts
    if (
      search !== debouncedSearch ||
      showCreateModal ||
      assignModal ||
      cancelModal ||
      activeDropdown !== null
    ) {
      return;
    }

    const interval = setInterval(() => {
      fetchOrdersData({ silent: true });
    }, 5000);

    return () => clearInterval(interval);
  }, [
    autoRefresh,
    wsConnected,
    search,
    debouncedSearch,
    showCreateModal,
    assignModal,
    cancelModal,
    activeDropdown,
    page,
    sortBy,
    sortOrder,
    customStartDate,
    customEndDate,
    filterPancakeOrderId,
    filterAdminStatuses,
    filterKtvIds,
    filterWorkTypes,
    filterMainStationIds,
    filterCustomerName,
    filterCustomerPhone,
    filterServiceTypes,
    filterProductCategories,
    filterProductNames,
    filterTechStationIds,
    filterProvinces,
    filterCreators,
    dateType
  ]);

  useEffect(() => {
    getStations().then(data => {
      const sorted = Array.isArray(data) ? [...data].sort((a, b) => {
        const isATruliva = a.name?.trim().toLowerCase().includes('truliva');
        const isBTruliva = b.name?.trim().toLowerCase().includes('truliva');
        if (isATruliva && !isBTruliva) return -1;
        if (!isATruliva && isBTruliva) return 1;
        return 0;
      }) : [];
      setStations(sorted);
    }).catch(console.error);
    getKtvUsers().then(data => setAllKtvs(data)).catch(console.error);
    getFiltersData().then(data => setDbFilterOptions(data)).catch(console.error);
  }, []);

  // Filter KTVs based on tech station
  useEffect(() => {
    if (selectedTech) {
      getKtvUsers({
        techStationId: selectedTech,
        excludeOrderId: assignModal?.orderId
      }).then(data => setKtvs(data)).catch(console.error);
    } else {
      setKtvs([]);
    }
  }, [selectedTech, assignModal?.orderId]);

  // Gợi ý KTV thông minh v2 (tự động cập nhật khi mở modal hoặc khi điều phối viên đổi Loại công việc)
  const canSmartSuggest = hasPermission('ORDER_SMART_SUGGEST_KTV');
  useEffect(() => {
    if (!assignModal?.isOpen || !assignModal.order || !canSmartSuggest) return;
    if (assignModal.order.adminStatus === 'hoàn thành') return;

    const o = assignModal.order;
    const sa = (o.shippingAddress && typeof o.shippingAddress === 'object') ? o.shippingAddress : {};
    let cancelled = false;
    setLoadingSmartSuggest(true);

    suggestSmartKtv({
      orderId: o.id,
      workType: workType || o.workType || '',
      province: sa.province_name || sa.province || o.customer?.provinceName || '',
      district: sa.district_name || sa.district || o.customer?.districtName || '',
      commune: sa.commune_name || sa.commnue_name || o.customer?.communeName || '',
      fullAddress: sa.full_address || o.customer?.fullAddress || sa.address || '',
      note: o.note || '',
      phoneNumber: o.billPhoneNumber || sa.phone_number || o.customer?.phoneNumber || ''
    })
      .then((res: any) => {
        if (cancelled || !res) return;
        if (res.best) {
          setSuggestedMain(res.best.mainStation || null);
          setSuggestedTech(res.best.techStation || null);
          setSuggestedKtv(res.best.ktv || null);
          setSuggestedReasons(res.best.reasons || []);
          setSuggestedConfidence(res.best.confidence);
          setAlternativeSuggestions(res.alternatives || []);
        } else {
          setAlternativeSuggestions([]);
          setSuggestedReasons([]);
          setSuggestedConfidence(undefined);
        }
      })
      .catch(() => {
        // Giữ nguyên fallback gợi ý cục bộ nếu mạng chập chờn
      })
      .finally(() => {
        if (!cancelled) setLoadingSmartSuggest(false);
      });

    return () => {
      cancelled = true;
    };
  }, [assignModal?.isOpen, assignModal?.orderId, workType, canSmartSuggest]);

  useEffect(() => {
    setKtvSearch('');
    setTechStationSearch('');
  }, [activeDropdown]);

  // Load KTVs for bulk assign based on bulkTechStationId
  useEffect(() => {
    if (bulkTechStationId) {
      getKtvUsers({
        techStationId: bulkTechStationId
      }).then(data => setBulkKtvs(data)).catch(console.error);
    } else {
      setBulkKtvs([]);
    }
  }, [bulkTechStationId]);

  // Reset selected orders when orders data changes
  useEffect(() => {
    setSelectedOrderIds([]);
  }, [orders]);

  // Sync warehouse search string when bulkWarehouseId changes
  useEffect(() => {
    const selectedWh = warehouses.find(w => String(w.id) === String(bulkWarehouseId));
    setBulkWarehouseSearch(selectedWh ? selectedWh.name : '');
  }, [bulkWarehouseId, warehouses]);

  const submitBulkAssign = async () => {
    if (bulkAssignedKtvId) {
      const selectedOrders = orders.filter(o => selectedOrderIds.includes(o.id));
      const hasMissingWorkType = selectedOrders.some(o => !o.workType || o.workType === 'Chưa xác định');
      
      if (!bulkWorkType && hasMissingWorkType) {
        alert('Có đơn hàng được chọn chưa có Loại công việc. Vui lòng chọn Loại công việc chung cho các đơn này trước khi phân công KTV.');
        return;
      }
    }

    if (bulkWorkType) {
      if (!bulkServiceType || !bulkServiceType.trim()) {
        alert('Vui lòng chọn/nhập loại dịch vụ chi tiết cho loại công việc đã chọn.');
        return;
      }
    }

    let appointmentTimeISO: string | undefined = undefined;
    if (bulkAppointmentDate) {
      const finalTime = bulkAppointmentTime ? bulkAppointmentTime.trim() : '08:30';
      const appointmentDateTimeStr = `${bulkAppointmentDate}T${finalTime}`;
      const appointmentDateObj = new Date(appointmentDateTimeStr);
      if (isNaN(appointmentDateObj.getTime())) {
        alert('Thời gian hẹn khách không hợp lệ.');
        return;
      }
      if (appointmentDateObj < new Date()) {
        alert('Thời gian hẹn khách không được ở trong quá khứ.');
        return;
      }
      appointmentTimeISO = appointmentDateObj.toISOString();
    }

    try {
      let finalBulkWarehouseId: string | null = bulkWarehouseId || null;
      if (bulkWarehouseSearch && bulkWarehouseSearch.trim()) {
        const cleanInput = removeAccents(bulkWarehouseSearch).trim().toLowerCase();
        const matched = warehouses.find(w => String(w.id) === String(bulkWarehouseId))
          || warehouses.find(w => removeAccents(w.name).trim().toLowerCase() === cleanInput)
          || warehouses.find(w => removeAccents(w.name).toLowerCase().includes(cleanInput));
        if (matched) {
          finalBulkWarehouseId = matched.id;
        } else {
          alert(`Kho hàng "${bulkWarehouseSearch}" không tồn tại trong hệ thống. Vui lòng chọn một kho hàng hợp lệ trong danh sách.`);
          return;
        }
      }

      setLoading(true);
      const res = await bulkAssignOrders(selectedOrderIds, {
        mainStationId: bulkMainStationId || null,
        techStationId: bulkTechStationId || null,
        assignedKtvId: bulkAssignedKtvId || null,
        appointmentTime: appointmentTimeISO,
        rescheduleReason: bulkRescheduleReason || null,
        warehouseId: finalBulkWarehouseId,
        workType: bulkWorkType || null,
        serviceType: bulkServiceType || null
      });

      alert(res.message);
      if (res.warnings && res.warnings.length > 0) {
        alert("Một số cảnh báo đồng bộ Pancake:\n" + res.warnings.join("\n"));
      }

      setIsBulkAssignOpen(false);
      setSelectedOrderIds([]);
      
      // Reset form states
      setBulkMainStationId('');
      setBulkTechStationId('');
      setBulkAssignedKtvId('');
      setBulkAppointmentDate('');
      setBulkAppointmentTime('08:30');
      setBulkRescheduleReason('');
      setBulkWarehouseId('');
      setBulkWorkType('');
      setBulkServiceType('');

      fetchOrdersData();
    } catch (err: any) {
      alert(err.message || 'Lỗi phân công hàng loạt');
    } finally {
      setLoading(false);
    }
  };


  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchOrdersData();
  };

  const handleStatusChange = async (orderId: string, newStatus: string) => {
    if (newStatus === 'hủy đơn') {
      setCancelModal({ isOpen: true, orderId });
      return;
    }
    try {
      const res = await updateOrder(orderId, { adminStatus: newStatus });
      if (res && res.warning) {
        const matchingOrder = orders.find(o => o.id === orderId);
        setSyncWarningModal({
          isOpen: true,
          message: res.warning,
          orderLink: res.order?.orderLink || matchingOrder?.orderLink,
          pancakeOrderId: res.order?.pancakeOrderId || matchingOrder?.pancakeOrderId
        });
      }
      fetchOrdersData();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const submitCancel = async () => {
    if (!cancelModal) return;
    try {
      const res = await updateOrder(cancelModal.orderId, { adminStatus: 'hủy đơn', cancelReason });
      if (res && res.warning) {
        const matchingOrder = orders.find(o => o.id === cancelModal.orderId);
        setSyncWarningModal({
          isOpen: true,
          message: res.warning,
          orderLink: res.order?.orderLink || matchingOrder?.orderLink,
          pancakeOrderId: res.order?.pancakeOrderId || matchingOrder?.pancakeOrderId
        });
      }
      setCancelModal(null);
      setCancelReason('');
      fetchOrdersData();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleReopenOrder = async (order: any) => {
    const isConfirmed = await confirm({
      title: 'Mở lại đơn hàng',
      message: `Bạn có chắc chắn muốn mở lại đơn ${formatOrderId(order.pancakeOrderId)}? Hành động này sẽ chuyển trạng thái về "Chờ xử lý" và xóa thông tin phân bổ trạm/KTV hiện tại.`,
      confirmText: 'Mở lại',
      cancelText: 'Hủy bỏ',
      type: 'warning'
    });
    if (!isConfirmed) return;
    try {
      const res = await updateOrder(order.id, {
        adminStatus: 'chờ xử lý',
        mainStationId: null,
        techStationId: null,
        assignedKtvId: null,
        appointmentTime: null,
        rescheduleReason: null,
        isExplicitUnassign: true
      });
      if (res && res.warning) {
        setSyncWarningModal({
          isOpen: true,
          message: res.warning,
          orderLink: res.order?.orderLink || order.orderLink,
          pancakeOrderId: res.order?.pancakeOrderId || order.pancakeOrderId
        });
      } else {
        alert('Mở lại đơn hàng thành công!');
      }
      fetchOrdersData();
    } catch (err: any) {
      alert(err.message || 'Lỗi khi mở lại đơn');
    }
  };

  const handleCopyOrderInfo = (order: any) => {
    const customerName = order.billFullName || order.customer?.fullName || 'Khách lẻ';
    const phone = order.billPhoneNumber || order.customer?.phoneNumber || '';
    const address = order.shippingAddress?.full_address || order.customer?.fullAddress || 'Không có địa chỉ';
    const notes = order.note || 'Không có';

    let appTimeStr = 'Hẹn: Chưa hẹn lịch';
    if (order.appointmentTime) {
      const date = new Date(order.appointmentTime);
      const timePart = date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      const datePart = date.toLocaleDateString('vi-VN');
      appTimeStr = `Hẹn: ${timePart} - ${datePart}`;
    }

    const text = `Khách hàng: ${customerName}\nSĐT: ${phone}\nĐịa chỉ: ${address}\n${appTimeStr}\nGhi chú: ${notes}`;

    if (copyToClipboard(text)) {
      alert(`Đã copy thông tin đơn ${formatOrderId(order.pancakeOrderId)} thành công!`);
    } else {
      alert('Có lỗi khi copy thông tin.');
    }
  };

  // Chữ ký danh sách sản phẩm để so sánh form có bị đổi hay không
  const assignItemsSignature = (items: any[]) => JSON.stringify((items || []).map((it: any) => [
    (it.productName || '').trim(), (it.sku || '').trim(),
    Number(it.quantity || 1), Number(it.price || 0), Number(it.discount || 0)
  ]));

  // Giá trị hiện tại của form sửa đơn (cùng key với assignInitialForm)
  const currentAssignForm: Record<string, string> = {
    main: selectedMain || '',
    tech: selectedTech || '',
    ktv: selectedKtv || '',
    warehouseId: selectedWarehouseId || '',
    salesKtv: selectedSalesKtv || '',
    workType: workType || '',
    serviceType: serviceType || '',
    appointmentDate: appointmentDate || '',
    appointmentTime: appointmentTime || '',
    rescheduleReason: rescheduleReason || '',
    promoCode: assignPromoCode || '',
    items: assignItemsSignature(tempItems)
  };
  assignFormLiveRef.current = currentAssignForm;
  const isAssignFormDirty = !!assignModal?.isOpen && !!assignInitialForm &&
    Object.keys(assignInitialForm).some(k => assignInitialForm[k] !== currentAssignForm[k]);

  const closeAssignModal = () => {
    setAssignModal(null);
    setIsAssignProductSelectOpen(false);
    setIsAssignModalExpanded(false);
    setAssignInitialForm(null);
    assignDispatchOrigRef.current = null;
  };

  // Đóng modal: nếu có thay đổi chưa lưu thì nhắc người dùng trước
  const requestCloseAssignModal = async () => {
    if (isSubmittingAssign) return;
    if (isAssignFormDirty) {
      const ok = await confirm({
        title: 'Thay đổi chưa được lưu',
        message: 'Bạn đã chỉnh sửa thông tin đơn nhưng chưa bấm "Lưu thông tin & Phân bổ". Đóng cửa sổ sẽ bỏ các thay đổi này.',
        confirmText: 'Đóng, không lưu',
        cancelText: 'Quay lại để lưu',
        type: 'warning'
      });
      if (!ok) return;
    }
    closeAssignModal();
  };
  requestCloseAssignModalRef.current = requestCloseAssignModal;

  // Trạm/KTV hiển thị ban đầu trên form: lấy từ đơn, thiếu trạm thì suy ra từ KTV đã gán
  const computeInitialDispatch = (order: any) => {
    let main = order.mainStationId || '';
    let tech = order.techStationId || '';
    const ktv = order.assignedKtvId || '';

    if (ktv && (!main || !tech)) {
      const ktvObj = allKtvs.find(k => k.id === ktv);
      if (ktvObj) {
        if (!tech && ktvObj.techStationId) {
          tech = ktvObj.techStationId;
        }
        if (tech && !main) {
          const mainObj = stations.find(s =>
            s.techStations && s.techStations.some((ts: any) => ts.id === tech)
          );
          if (mainObj) {
            main = mainObj.id;
          }
        }
      }
    }
    return { main, tech, ktv };
  };

  // Giá trị kho/trạm/KTV thật trong DB của đơn (dùng để chỉ gửi trường điều phối thực sự đổi)
  const getOrderDispatchValues = (order: any) => ({
    orderId: String(order.id),
    main: order.mainStationId || '',
    tech: order.techStationId || '',
    ktv: order.assignedKtvId || '',
    warehouseId: order.warehouseId ? String(order.warehouseId) : ''
  });

  const openAssignModal = async (initialOrder: any) => {
    const order = initialOrder;
    // Bản đơn dùng để chọn kho mặc định; được thay bằng bản mới nhất khi làm mới từ server
    let latestOrderForWarehouse: any = order;

    const { main: initialMain, tech: initialTech, ktv: initialKtv } = computeInitialDispatch(order);

    setSelectedMain(initialMain);
    setSelectedTech(initialTech);
    setSelectedKtv(initialKtv);
    setSelectedSalesKtv(order.salesKtvId || '');
    setIsSalesKtvManuallyCleared(false);

    // Convert UTC to local input format
    let appDateStr = '';
    let appTimeStr = '08:30';
    if (order.appointmentTime) {
      const d = new Date(order.appointmentTime);
      const localDate = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
      const iso = localDate.toISOString();
      appDateStr = iso.slice(0, 10);
      appTimeStr = iso.slice(11, 16);
    }
    setAppointmentDate(appDateStr);
    setAppointmentTime(appTimeStr);
    setRescheduleReason(order.rescheduleReason || '');
    setWorkType(order.workType || '');
    setServiceType(order.serviceType || '');
    setAssignPromoCode(order.promoCode || '');

    // --- Smart Dispatching Logic (Cải tiến) ---
    let matchedMain: any = null;
    let matchedTech: any = null;
    let bestKtv: any = null;

    const province = order.shippingAddress?.province_name || order.customer?.provinceName || '';
    const district = order.shippingAddress?.district_name || order.customer?.districtName || '';
    const fullAddress = order.shippingAddress?.full_address || order.customer?.fullAddress || '';

    // Hàm chuẩn hóa chuỗi địa phương loại bỏ tiền tố tp., tinh, quan, huyen ở đầu chuỗi
    const cleanLoc = (str: string) => {
      if (!str) return '';
      let clean = removeAccents(str);
      return clean
        .replace(/^(tp\.?|thanh pho|tinh|quan|huyen|phuong|xa)\b/g, '')
        .replace(/[().-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    };

    const cleanProvince = cleanLoc(province);
    const cleanDistrict = cleanLoc(district);
    const cleanFullAddress = cleanLoc(fullAddress);

    // Duyệt qua tất cả các trạm kỹ thuật để tìm trạm khớp nhất với địa chỉ đơn hàng
    let bestScore = 0;

    for (const main of stations) {
      if (main.techStations) {
        for (const tech of main.techStations) {
          // Lấy tên gốc của trạm (bỏ phần chú thích trong ngoặc đơn như "(Thủ Dầu Một)")
          const baseTechName = tech.name.split('(')[0].trim();
          const cleanTech = cleanLoc(baseTechName);

          if (!cleanTech) continue;

          let score = 0;
          // Nếu địa chỉ đầy đủ chứa tên trạm kỹ thuật (độ ưu tiên cao nhất)
          if (cleanFullAddress && cleanFullAddress.includes(cleanTech)) {
            score = 10;
          }
          // Hoặc nếu tỉnh/thành phố trùng khớp với tên trạm kỹ thuật
          else if (cleanProvince && (cleanProvince.includes(cleanTech) || cleanTech.includes(cleanProvince))) {
            score = 8;
          }
          // Hoặc quận/huyện trùng khớp
          else if (cleanDistrict && (cleanDistrict.includes(cleanTech) || cleanTech.includes(cleanDistrict))) {
            score = 6;
          }

          if (score > bestScore) {
            bestScore = score;
            matchedTech = tech;
            matchedMain = main;
          }
        }
      }
    }

    // 3. Find suggested KTV (freest KTV in matching tech station)
    if (matchedTech) {
      const techKtvs = allKtvs.filter(k => k.techStationId === matchedTech.id);
      if (techKtvs.length > 0) {
        // Exclude current order from counts for suggestion logic
        const isCurrentOrderPending = order.adminStatus !== 'hủy đơn' && order.adminStatus !== 'hoàn thành' && (!order.serviceReports || order.serviceReports.length === 0);
        const adjustedKtvs = techKtvs.map(k => {
          let count = k.pendingOrderCount || 0;
          if (isCurrentOrderPending && k.id === order.assignedKtvId && count > 0) {
            count -= 1;
          }
          return { ...k, pendingOrderCount: count };
        });
        const sorted = adjustedKtvs.sort((a, b) => (a.pendingOrderCount || 0) - (b.pendingOrderCount || 0));
        bestKtv = sorted[0];
      }
    }

    setSuggestedMain(matchedMain);
    setSuggestedTech(matchedTech);
    setSuggestedKtv(bestKtv);
    setSuggestedReasons([]);
    setSuggestedConfidence(undefined);
    setAlternativeSuggestions([]);

    const initialTempItems = order.items ? order.items.map((it: any) => ({
      productName: it.productName || it.rawData?.variation_info?.name || it.rawData?.name || 'Sản phẩm',
      sku: it.sku || it.rawData?.sku || '',
      quantity: it.quantity || 1,
      price: it.price || 0,
      discount: it.discount || 0
    })) : [];
    setTempItems(initialTempItems);

    // Chụp giá trị ban đầu: kho được bổ sung trong applyWarehouseSelection bên dưới
    assignDispatchOrigRef.current = getOrderDispatchValues(order);
    setAssignInitialForm({
      main: initialMain,
      tech: initialTech,
      ktv: initialKtv,
      warehouseId: '',
      salesKtv: order.salesKtvId || '',
      workType: order.workType || '',
      serviceType: order.serviceType || '',
      appointmentDate: appDateStr,
      appointmentTime: appTimeStr,
      rescheduleReason: order.rescheduleReason || '',
      promoCode: order.promoCode || '',
      items: assignItemsSignature(initialTempItems)
    });

    // Mở modal ngay lập tức để phản hồi tức thì (< 16ms) khi bấm nút Phân công
    setAssignModal({ isOpen: true, orderId: order.id, order });

    // Helper thiết lập kho mặc định theo đơn hàng và danh sách kho
    const applyWarehouseSelection = (targetOrder: any, whs: any[]) => {
      let defaultWhId = '';
      let defaultWhName = '';

      if (targetOrder.warehouseId) {
        defaultWhId = String(targetOrder.warehouseId);
        const matchedWh = whs.find((w: any) => String(w.id) === defaultWhId);
        if (matchedWh) {
          defaultWhName = matchedWh.name;
        } else if (targetOrder.warehouseInfo?.name) {
          defaultWhName = targetOrder.warehouseInfo.name;
        }
      } else if (targetOrder.warehouseInfo?.id) {
        defaultWhId = String(targetOrder.warehouseInfo.id);
        const matchedWh = whs.find((w: any) => String(w.id) === defaultWhId);
        defaultWhName = matchedWh ? matchedWh.name : (targetOrder.warehouseInfo.name || '');
      } else if (targetOrder.warehouseInfo?.name) {
        const matchedWh = whs.find((w: any) => w.name === targetOrder.warehouseInfo.name);
        if (matchedWh) {
          defaultWhId = String(matchedWh.id);
          defaultWhName = matchedWh.name;
        } else {
          defaultWhName = targetOrder.warehouseInfo.name;
        }
      }

      if (!defaultWhId || !defaultWhName) {
        try {
          const raw = typeof targetOrder.rawData === 'string' ? JSON.parse(targetOrder.rawData) : targetOrder.rawData;
          if (raw) {
            if (!defaultWhId && (raw.warehouse_id || raw.warehouseId)) {
              defaultWhId = String(raw.warehouse_id || raw.warehouseId);
            }
            if (!defaultWhName && (raw.warehouse_name || raw.warehouse_info?.name || raw.warehouseInfo?.name)) {
              defaultWhName = raw.warehouse_name || raw.warehouse_info?.name || raw.warehouseInfo?.name;
            }
          }
        } catch (e) {}
      }

      if (defaultWhId && !defaultWhName) {
        const matchedWh = whs.find((w: any) => String(w.id) === String(defaultWhId));
        if (matchedWh) defaultWhName = matchedWh.name;
      }

      if (defaultWhId || defaultWhName) {
        setPosOriginalWarehouse({ id: defaultWhId, name: defaultWhName });
      } else {
        setPosOriginalWarehouse(null);
      }

      if (!defaultWhId) {
        const targetSearchName = matchedTech ? matchedTech.name : (matchedMain ? matchedMain.name : '');
        if (targetSearchName) {
          const cleanStationName = removeAccents(targetSearchName);
          const foundWh = whs.find((w: any) => {
            const cleanWhName = removeAccents(w.name);
            return cleanWhName.includes(cleanStationName) || cleanStationName.includes(cleanWhName);
          });
          if (foundWh) {
            defaultWhId = String(foundWh.id);
            defaultWhName = foundWh.name;
          }
        }
      }

      setSelectedWarehouseId(defaultWhId);
      if (defaultWhId) {
        const matchedWh = whs.find((w: any) => String(w.id) === String(defaultWhId));
        setWarehouseSearch(matchedWh ? matchedWh.name : defaultWhName);
      } else {
        setWarehouseSearch('');
      }
      // Kho mặc định do hệ thống điền không tính là "người dùng thay đổi"
      setAssignInitialForm(prev => (prev ? { ...prev, warehouseId: defaultWhId } : prev));
    };

    // Nếu đã có sẵn danh sách kho trong state, áp dụng ngay để UI không bị trễ
    const hadWarehouses = warehouses.length > 0;
    if (hadWarehouses) {
      applyWarehouseSelection(order, warehouses);
    }

    // Mỗi lần mở popup đều lấy tồn kho trực tiếp từ POS (live=1): số cũ dù chỉ vài chục giây
    // vẫn làm điều phối chọn kho KTV đã hết hàng khi giao nhiều đơn liên tiếp.
    setLoadingInventory(true);
    fetchApi('/inventory/stock?live=1')
      .then(invData => {
        const whs = invData.warehouses || [];
        const prods = invData.products || [];
        setWarehouses(whs);
        setProductsStock(prods);
        // Đã áp kho ở trên (hoặc modal đã đóng / chuyển đơn khác): không áp lại, tránh đè lựa chọn người dùng vừa đổi
        if (hadWarehouses || assignDispatchOrigRef.current?.orderId !== String(order.id)) return;
        // Dùng bản đơn mới nhất (nếu đã được làm mới từ server) để không áp lại kho cũ
        applyWarehouseSelection(latestOrderForWarehouse, whs);
      })
      .catch(err => {
        console.error('Failed to load inventory stock info', err);
      })
      .finally(() => {
        setLoadingInventory(false);
      });

    // Làm mới thông tin chi tiết đơn ngầm ở background (không chặn việc mở modal)
    fetchApi(`/orders/${initialOrder.id}`)
      .then(freshRes => {
        const freshOrder = freshRes?.id ? freshRes : freshRes?.order;
        if (freshOrder) {
          setAssignModal(prev => (prev && prev.orderId === initialOrder.id ? { ...prev, order: freshOrder } : prev));

          // Dữ liệu danh sách có thể đã cũ (vd: ĐPV vừa phân công). Nếu kho/trạm/KTV trên server khác
          // giá trị form đang hiển thị VÀ người dùng chưa đụng vào các ô điều phối -> nạp giá trị mới vào form.
          const orig = assignDispatchOrigRef.current;
          const init = assignInitialFormRef.current;
          const live = assignFormLiveRef.current;
          const fresh = getOrderDispatchValues(freshOrder);
          const serverChanged = !!orig && orig.orderId === fresh.orderId &&
            (['main', 'tech', 'ktv', 'warehouseId'] as const).some(k => fresh[k] !== orig[k]);
          const userTouchedDispatch = !init || (['main', 'tech', 'ktv', 'warehouseId'] as const).some(k => live[k] !== init[k]);
          if (serverChanged && !userTouchedDispatch) {
            const d = computeInitialDispatch(freshOrder);
            setSelectedMain(d.main);
            setSelectedTech(d.tech);
            setSelectedKtv(d.ktv);
            assignDispatchOrigRef.current = fresh;
            setAssignInitialForm(prev => (prev ? { ...prev, main: d.main, tech: d.tech, ktv: d.ktv } : prev));
            latestOrderForWarehouse = freshOrder;
            if (fresh.warehouseId !== orig!.warehouseId) {
              applyWarehouseSelection(freshOrder, warehousesRef.current);
            }
          }
        }
      })
      .catch(() => {});
  };

  const submitAssign = async () => {
    if (!assignModal || isSubmittingAssign) return;

    const isCompletedOrder = assignModal.order.adminStatus === 'hoàn thành';

    if (isCompletedOrder) {
      setIsSubmittingAssign(true);
      try {
        // Đơn hoàn thành chỉ cho đổi KTV bán hàng: không gửi lại kho/trạm/KTV/lịch hẹn
        // (gửi lại giá trị cũ có thể ghi đè dữ liệu vừa được người khác cập nhật)
        const payload: any = {
          adminStatus: 'hoàn thành',
        };

        if (selectedSalesKtv) {
          payload.salesKtvId = selectedSalesKtv;
        } else if (isSalesKtvManuallyCleared) {
          payload.salesKtvId = null;
          payload.isExplicitClearSalesKtv = true;
        } else if (assignModal.order.salesKtvId) {
          payload.salesKtvId = assignModal.order.salesKtvId;
        }

        const res = await updateOrder(assignModal.orderId, payload);
        if (res?.order) {
          setOrders(prev => prev.map(o => o.id === res.order.id ? { ...o, ...res.order } : o));
        }
        alert('Cập nhật KTV bán hàng cho đơn hoàn thành thành công!');
        closeAssignModal();
        fetchOrdersData({ silent: true });
        return;
      } catch (err: any) {
        alert(err.message || 'Lỗi cập nhật KTV bán hàng');
        return;
      } finally {
        setIsSubmittingAssign(false);
      }
    }

    if (!tempItems || tempItems.length === 0) {
      alert('Vui lòng chọn ít nhất một sản phẩm yêu cầu dịch vụ.');
      return;
    }

    if (!workType) {
      alert('Vui lòng chọn loại công việc.');
      return;
    }
    if (!serviceType || !serviceType.trim()) {
      alert('Vui lòng chọn/nhập loại dịch vụ chi tiết.');
      return;
    }

    if (workType === 'Bảo hành') {
      const validWarrantyServices = Object.values(WARRANTY_SERVICE_GROUPS).flat();
      if (!validWarrantyServices.includes(serviceType)) {
        alert('Loại dịch vụ chi tiết không hợp lệ. Vui lòng chọn một gợi ý trong danh mục.');
        return;
      }
    } else if (workType === 'Sửa chữa') {
      const validRepairServices = Object.values(REPAIR_SERVICE_GROUPS).flat();
      if (!validRepairServices.includes(serviceType)) {
        alert('Loại dịch vụ chi tiết không hợp lệ. Vui lòng chọn một gợi ý trong danh mục.');
        return;
      }
    }

    if (!appointmentDate) {
      alert('Vui lòng chọn ngày hẹn khách.');
      return;
    }

    // Default time to 08:30 if not selected/specified
    const finalTime = appointmentTime ? appointmentTime.trim() : '08:30';

    const appointmentDateTimeStr = `${appointmentDate}T${finalTime}`;
    const appointmentDateObj = new Date(appointmentDateTimeStr);
    if (isNaN(appointmentDateObj.getTime())) {
      alert('Thời gian hẹn khách không hợp lệ.');
      return;
    }

    if (appointmentDateObj < new Date()) {
      alert('Thời gian hẹn khách không được ở trong quá khứ.');
      return;
    }

    setIsSubmittingAssign(true);
    try {
      // Tự động khử trùng lặp linh kiện con nếu đã có gói Combo trong đơn & strip components
      const activeComboComponents = new Set<string>();
      for (const it of tempItems) {
        const comps = getComboComponents(it.productName, it.sku, it);
        if (comps) {
          comps.forEach(c => {
            activeComboComponents.add(c.name.trim().toLowerCase());
            if (c.sku) activeComboComponents.add(c.sku.trim().toLowerCase());
          });
        }
      }
      const cleanTempItems = tempItems
        .filter(it => {
          const comps = getComboComponents(it.productName, it.sku, it);
          if (comps) return true;
          const iName = (it.productName || '').trim().toLowerCase();
          const iSku = (it.sku || '').trim().toLowerCase();
          return !activeComboComponents.has(iName) && (!iSku || !activeComboComponents.has(iSku));
        })
        .map(it => {
          const clone = { ...it };
          delete clone.components;
          delete clone.composite_products;
          return clone;
        });

      // Kiểm tra xem danh sách sản phẩm có thực sự bị thay đổi so với đơn gốc hay không
      const originalItems = assignModal.order.items || [];
      const isItemsChanged = (() => {
        if (cleanTempItems.length !== originalItems.length) return true;
        for (let i = 0; i < cleanTempItems.length; i++) {
          const t = cleanTempItems[i];
          const o = originalItems[i];
          if (!o) return true;
          if ((t.productName || '').trim().toLowerCase() !== (o.productName || '').trim().toLowerCase()) return true;
          if ((t.sku || '').trim().toLowerCase() !== (o.sku || '').trim().toLowerCase()) return true;
          if (Number(t.quantity || 1) !== Number(o.quantity || 1)) return true;
          if (Number(t.price || 0) !== Number(o.price || 0)) return true;
          if (Number(t.discount || 0) !== Number(o.discount || 0)) return true;
        }
        return false;
      })();

      // Auto match kho hàng từ input tìm kiếm nếu chưa chọn hoặc gõ text
      let finalWarehouseId: string | null = selectedWarehouseId || null;
      if (warehouseSearch && warehouseSearch.trim()) {
        const cleanInput = removeAccents(warehouseSearch).trim().toLowerCase();
        const matched = warehouses.find(w => String(w.id) === String(selectedWarehouseId))
          || warehouses.find(w => removeAccents(w.name).trim().toLowerCase() === cleanInput)
          || warehouses.find(w => removeAccents(w.name).toLowerCase().includes(cleanInput));
        if (matched) {
          finalWarehouseId = matched.id;
        } else if (!selectedWarehouseId) {
          alert(`Kho hàng "${warehouseSearch}" không tồn tại trong hệ thống. Vui lòng chọn một kho hàng hợp lệ trong danh sách.`);
          setIsSubmittingAssign(false);
          return;
        }
      }

      const hasAssignPermission = hasPermission('ORDER_ASSIGN_KTV');

      const payload: any = {
        workType: workType || null,
        serviceType: serviceType || null,
        appointmentTime: appointmentDateObj.toISOString(),
        rescheduleReason: rescheduleReason || null,
        promoCode: assignPromoCode || null
      };

      // [CRITICAL FIX - COMBO DUPLICATION PREVENTION]
      // Chỉ gửi trường `items` khi người dùng THỰC SỰ có chỉnh sửa danh sách sản phẩm.
      // Nếu chỉ đổi kho (warehouseId), phân công KTV hoặc đổi lịch hẹn, KHÔNG gửi trường `items`
      // để tránh việc hệ thống xóa đi tạo lại các item và làm Pancake POS auto-expand nhân đôi linh kiện con của Combo.
      if (isItemsChanged) {
        payload.items = cleanTempItems;
      }

      // Chỉ gửi kho/trạm/KTV khi người dùng THỰC SỰ đổi so với lúc form được nạp.
      // Trường không đổi -> không gửi -> backend giữ nguyên giá trị đang có trong DB,
      // kể cả khi người khác vừa phân công trong lúc form này đang mở (sự cố đơn #6788).
      const dispatchOrig = assignDispatchOrigRef.current?.orderId === String(assignModal.orderId)
        ? assignDispatchOrigRef.current
        : getOrderDispatchValues(assignModal.order);
      const isWarehouseChanged = (finalWarehouseId || '') !== dispatchOrig.warehouseId;

      if (hasAssignPermission) {
        if ((selectedMain || '') !== dispatchOrig.main) {
          payload.mainStationId = selectedMain || null;
        }
        if ((selectedTech || '') !== dispatchOrig.tech) {
          payload.techStationId = selectedTech || null;
        }
        if ((selectedKtv || '') !== dispatchOrig.ktv) {
          payload.assignedKtvId = selectedKtv || null;
          payload.adminStatus = selectedKtv ? 'đang thực hiện' : 'chờ xử lý';
          // Trước đó đơn đã có KTV và ĐPV cố tình gỡ KTV:
          if (dispatchOrig.ktv && !selectedKtv) {
            payload.isExplicitUnassign = true;
          }
        }
        if (isWarehouseChanged) {
          payload.warehouseId = finalWarehouseId;
        }

        // Bảo tồn và xử lý KTV bán hàng:
        if (selectedSalesKtv) {
          payload.salesKtvId = selectedSalesKtv;
        } else if (isSalesKtvManuallyCleared) {
          payload.salesKtvId = null;
          payload.isExplicitClearSalesKtv = true;
        } else if (assignModal.order.salesKtvId) {
          // Bảo tồn KTV bán hàng cũ nếu không chủ động gỡ
          payload.salesKtvId = assignModal.order.salesKtvId;
        }
      } else {
        // Tài khoản không có quyền phân bổ KTV (Sale / Hotline / Staff) chỉ sửa dịch vụ/sản phẩm:
        // không gửi KTV/Trạm/trạng thái -> backend giữ nguyên phân bổ của ĐPV.
        // Kho chỉ được đổi khi đơn chưa có KTV và người dùng thực sự chọn kho khác.
        if (!dispatchOrig.ktv && isWarehouseChanged) {
          payload.warehouseId = finalWarehouseId;
        }
        if (selectedSalesKtv) {
          payload.salesKtvId = selectedSalesKtv;
        } else if (assignModal.order.salesKtvId) {
          payload.salesKtvId = assignModal.order.salesKtvId;
        }
      }

      const res = await updateOrder(assignModal.orderId, payload);
      if (res?.order) {
        setOrders(prev => prev.map(o => o.id === res.order.id ? { ...o, ...res.order } : o));
      }
      closeAssignModal();
      fetchOrdersData({ silent: true });
      getKtvUsers().then(data => setAllKtvs(data)).catch(() => {});
    } catch (err: any) {
      alert(err.message);
    } finally {
      setIsSubmittingAssign(false);
    }
  };
  const toggleDropdown = (type: 'main' | 'pancakeOrderId' | 'adminStatuses' | 'ktvIds' | 'workTypes' | 'mainStationIds' | 'customerName' | 'customerPhone' | 'serviceTypes' | 'productCategories' | 'productNames' | 'techStationIds' | 'provinces' | 'appointmentTimeFilter' | 'completedTimeFilter' | 'createdTimeFilter' | 'updatedTimeFilter' | 'creator') => {
    if (activeDropdown === type) {
      setActiveDropdown(null);
    } else {
      setActiveDropdown(type);
      // Initialize temp values from current active filters
      if (type === 'pancakeOrderId') setTempPancakeOrderId(filterPancakeOrderId);
      if (type === 'adminStatuses') setTempAdminStatuses(filterAdminStatuses);
      if (type === 'ktvIds') setTempKtvIds(filterKtvIds);
      if (type === 'workTypes') setTempWorkTypes(filterWorkTypes);
      if (type === 'mainStationIds') setTempMainStationIds(filterMainStationIds);
      if (type === 'customerName') setTempCustomerName(filterCustomerName);
      if (type === 'customerPhone') setTempCustomerPhone(filterCustomerPhone);
      if (type === 'serviceTypes') setTempServiceTypes(filterServiceTypes);
      if (type === 'productCategories') {
        const merged = [
          ...filterProductCategories,
          ...filterProductNames.map(name => `PROD:${name}`)
        ];
        setTempProductCategories(merged);
      }
      if (type === 'productNames') setTempProductNames(filterProductNames);
      if (type === 'techStationIds') setTempTechStationIds(filterTechStationIds);
      if (type === 'provinces') setTempProvinces(filterProvinces);
      if (type === 'creator') {
        const allCreators = dbFilterOptions.creators || [];
        if (filterCreators.length === 0) {
          setTempCreators([...allCreators]);
        } else if (filterCreators.includes('__NONE__')) {
          setTempCreators([]);
        } else {
          setTempCreators(filterCreators);
        }
      }
    }
  };

  const applyFilter = (type: 'pancakeOrderId' | 'adminStatuses' | 'ktvIds' | 'workTypes' | 'mainStationIds' | 'customerName' | 'customerPhone' | 'serviceTypes' | 'productCategories' | 'productNames' | 'techStationIds' | 'provinces' | 'creator') => {
    setPage(1);
    if (type === 'pancakeOrderId') setFilterPancakeOrderId(tempPancakeOrderId);
    if (type === 'adminStatuses') setFilterAdminStatuses(tempAdminStatuses);
    if (type === 'ktvIds') setFilterKtvIds(tempKtvIds);
    if (type === 'workTypes') setFilterWorkTypes(tempWorkTypes);
    if (type === 'mainStationIds') setFilterMainStationIds(tempMainStationIds);
    if (type === 'customerName') setFilterCustomerName(tempCustomerName);
    if (type === 'customerPhone') setFilterCustomerPhone(tempCustomerPhone);
    if (type === 'serviceTypes') setFilterServiceTypes(tempServiceTypes);
    if (type === 'productCategories') {
      const selectedCategories = tempProductCategories.filter(id => !id.startsWith('PROD:'));
      const selectedProductNames = tempProductCategories.filter(id => id.startsWith('PROD:')).map(id => id.substring(5));
      setFilterProductCategories(selectedCategories);
      setFilterProductNames(selectedProductNames);
    }
    if (type === 'productNames') setFilterProductNames(tempProductNames);
    if (type === 'techStationIds') setFilterTechStationIds(tempTechStationIds);
    if (type === 'provinces') setFilterProvinces(tempProvinces);
    if (type === 'creator') {
      const allCreators = dbFilterOptions.creators || [];
      if (tempCreators.length === 0) {
        setFilterCreators(['__NONE__']);
      } else if (allCreators.length > 0 && allCreators.every(c => tempCreators.includes(c))) {
        setFilterCreators([]);
      } else {
        setFilterCreators(tempCreators);
      }
    }
    setActiveDropdown(null);
  };

  const clearAllFilters = () => {
    setPage(1);
    setSearch('');
    setDebouncedSearch('');
    setFilterPancakeOrderId('');
    setFilterAdminStatuses([]);
    setFilterKtvIds([]);
    setFilterWorkTypes([]);
    setFilterMainStationIds([]);
    setFilterCustomerName('');
    setFilterCustomerPhone('');
    setFilterServiceTypes([]);
    setFilterProductCategories([]);
    setFilterProductNames([]);
    setFilterTechStationIds([]);
    setFilterProvinces([]);
    setFilterCreators([]);
    setCustomStartDate('');
    setCustomEndDate('');
    setDateType('createdAt');
    setSortBy('createdAt');
    setSortOrder('desc');
    try {
      sessionStorage.removeItem('truliva_order_filters');
    } catch (e) {
      console.error(e);
    }
  };

  const openAuditModal = async (orderId: string) => {
    setAuditModal({ isOpen: true, orderId });
    setLoadingAudit(true);
    try {
      const logs = await getOrderAuditLog(orderId);
      setAuditLogs(logs);
    } catch (err: any) {
      console.error(err);
    } finally {
      setLoadingAudit(false);
    }
  };

  const getStatusStyle = (status: string) => {
    switch (status) {
      case 'chờ xử lý': return 'bg-amber-500 hover:bg-amber-600 focus:ring-amber-500';
      case 'đang thực hiện': return 'bg-blue-500 hover:bg-blue-600 focus:ring-blue-500';
      case 'chờ duyệt': return 'bg-orange-500 hover:bg-orange-600 focus:ring-orange-500';
      case 'hoàn thành': return 'bg-emerald-500 hover:bg-emerald-600 focus:ring-emerald-500';
      case 'hủy đơn': return 'bg-red-500 hover:bg-red-600 focus:ring-red-500';
      case 'đang hoàn': return 'bg-purple-400 hover:bg-purple-500 focus:ring-purple-400';
      case 'đã hoàn': return 'bg-purple-700 hover:bg-purple-800 focus:ring-purple-700';
      case 'đang đổi': return 'bg-indigo-400 hover:bg-indigo-500 focus:ring-indigo-400';
      case 'đã đổi': return 'bg-indigo-700 hover:bg-indigo-800 focus:ring-indigo-700';
      case 'hoàn một phần': return 'bg-fuchsia-600 hover:bg-fuchsia-700 focus:ring-fuchsia-600';
      default: return 'bg-gray-500 hover:bg-gray-600 focus:ring-gray-500';
    }
  };

  const handleExportExcel = () => {
    const { startDate, endDate } = getDateRange();
    const query = new URLSearchParams();
    
    const params: Record<string, any> = {
      search,
      sortBy,
      sortOrder,
      startDate,
      endDate,
      pancakeOrderId: filterPancakeOrderId,
      adminStatuses: filterAdminStatuses,
      assignedKtvIds: filterKtvIds,
      workTypes: filterWorkTypes,
      mainStationIds: filterMainStationIds,
      customerName: filterCustomerName,
      customerPhone: filterCustomerPhone,
      serviceTypes: filterServiceTypes,
      productCategories: filterProductCategories,
      productNames: filterProductNames,
      techStationIds: filterTechStationIds,
      provinces: filterProvinces,
      dateType: dateType,
      creators: filterCreators
    };

    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') {
        if (Array.isArray(value)) {
          if (value.length > 0) {
            query.append(key, value.join(','));
          }
        } else {
          query.append(key, String(value));
        }
      }
    }

    const url = `/api/orders/export?${query.toString()}`;
    window.open(url, '_blank');
  };

  const handleSync = async () => {
    try {
      setSyncing(true);
      const res = await syncOrders();
      alert(res.message || 'Đồng bộ thành công.');
      fetchOrdersData();
    } catch (err: any) {
      alert(err.message || 'Lỗi đồng bộ.');
    } finally {
      setSyncing(false);
    }
  };

  const handleSyncSingle = async (orderId: string) => {
    try {
      setSyncing(true);
      const res = await syncSingleOrder(orderId);
      alert(res.message || 'Đồng bộ đơn hàng thành công.');
      fetchOrdersData();
    } catch (err: any) {
      alert(err.message || 'Lỗi đồng bộ.');
    } finally {
      setSyncing(false);
    }
  };

  const todayStr = (() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  })();

  const hasActiveFilters = Boolean(
    search ||
    filterPancakeOrderId ||
    filterAdminStatuses.length > 0 ||
    filterKtvIds.length > 0 ||
    filterWorkTypes.length > 0 ||
    filterMainStationIds.length > 0 ||
    filterCustomerName ||
    filterCustomerPhone ||
    filterServiceTypes.length > 0 ||
    filterProductCategories.length > 0 ||
    filterProductNames.length > 0 ||
    filterTechStationIds.length > 0 ||
    filterProvinces.length > 0 ||
    filterCreators.length > 0 ||
    customStartDate ||
    customEndDate
  );

  return (
    <div className="flex flex-col bg-white rounded-lg shadow-sm border border-gray-200 font-sans">

      {/* Top Tabs */}
      <div className="flex justify-between items-end border-b border-gray-200 bg-gray-50 px-4 pt-1">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-bold text-[#1B3A6B] px-4 py-2">Quản lý dịch vụ</h2>
        </div>
        
        {/* Right side: Auto Refresh */}
        <div className="pb-1.5 pr-2">
          <div 
            onClick={() => {
              if (canUseAutoRefresh) {
                setAutoRefresh(!autoRefresh);
              } else {
                alert("Bạn không có quyền sử dụng tính năng này. Vui lòng liên hệ Admin/Coordinator.");
              }
            }}
            className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-full border text-[12px] font-medium select-none transition-all duration-300 ${
              !canUseAutoRefresh
                ? 'bg-gray-50 text-gray-400 border-gray-200 cursor-not-allowed opacity-60'
                : autoRefresh 
                  ? wsConnected
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 shadow-sm shadow-emerald-100/50 hover:bg-emerald-100/50 cursor-pointer'
                    : 'bg-amber-50 text-amber-700 border-amber-200 shadow-sm shadow-amber-100/50 hover:bg-amber-100/50 cursor-pointer'
                  : 'bg-white text-gray-500 border-gray-300 hover:bg-gray-50 cursor-pointer'
            }`}
            title={
              !canUseAutoRefresh
                ? "Tính năng đồng bộ thời gian thực chỉ dành cho Admin và Điều phối viên"
                : autoRefresh
                  ? wsConnected
                    ? "Đồng bộ thời gian thực qua WebSocket đang hoạt động"
                    : "Mất kết nối WebSocket, đang tự động làm mới mỗi 5s"
                  : "Bật để tự động đồng bộ thời gian thực"
            }
          >
            <div className="relative flex items-center justify-center w-4 h-4">
              {autoRefresh && canUseAutoRefresh ? (
                wsConnected ? (
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                  </span>
                ) : (
                  <svg
                    className="w-4 h-4 text-amber-600 animate-spin"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <circle cx="12" cy="12" r="2.5" />
                    <path d="M12 12c0-3.5 2.5-5 5-5c0 0-1.5 3-5 5z" />
                    <path d="M12 12c3.5 0 5 2.5 5 5c0 0-3-1.5-5-5z" />
                    <path d="M12 12c0 3.5-2.5 5-5 5c0 0 1.5-3 5-5z" />
                    <path d="M12 12c-3.5 0-5-2.5-5-5c0 0 3 1.5 5 5z" />
                  </svg>
                )
              ) : (
                <div className="w-3 h-3 rounded-full border-2 border-gray-300 bg-white" />
              )}
            </div>
            <span>
              {autoRefresh && canUseAutoRefresh
                ? wsConnected 
                  ? 'Đồng bộ Real-time' 
                  : 'Tự động làm mới (5s)' 
                : 'Tự động làm mới'}
            </span>
          </div>
        </div>
      </div>

      {/* Advanced Filter Popover Backdrop overlay */}
      {activeDropdown && (
        <div className="fixed inset-0 z-40 bg-black/40 md:bg-transparent" onClick={() => setActiveDropdown(null)} />
      )}

      {/* Toolbar */}
      <div className="flex flex-col bg-white border-b border-gray-200">
        <div className="flex flex-col md:flex-row justify-between items-stretch md:items-center px-4 py-3 gap-3">
          <form onSubmit={handleSearch} className="relative w-full md:max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
            <input
              type="text"
              placeholder="Tìm theo ID, Khách hàng, SĐT..."
              className="w-full pl-9 pr-8 py-2 text-[13px] border border-gray-300 rounded-md focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition-shadow outline-none"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                onClick={() => { setSearch(''); setDebouncedSearch(''); setPage(1); }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5 rounded-full hover:bg-gray-100"
                title="Xóa tìm kiếm"
              >
                <XCircle size={14} />
              </button>
            )}
          </form>

          <div className="flex flex-wrap items-center gap-1.5 md:gap-3">
            {/* Tạo mới ca dịch vụ */}
            {hasPermission('ORDER_CREATE') && (
              <button
                onClick={openCreateModal}
                className="flex items-center justify-center gap-1 md:gap-1.5 px-2 md:px-3 py-1.5 md:py-2 text-xs md:text-[13px] border border-transparent rounded-md bg-blue-600 text-white hover:bg-blue-700 focus:outline-none font-semibold shadow-sm transition-colors whitespace-nowrap"
                title="Tạo mới ca dịch vụ thủ công"
              >
                <Plus size={14} className="shrink-0" />
                <span className="md:hidden">Tạo ca</span>
                <span className="hidden md:inline">Tạo ca dịch vụ</span>
              </button>
            )}
 
            {/* Đồng bộ từ Pancake button */}
            {hasPermission('ORDER_SYNC_PANCAKE') && (
              <button
                onClick={handleSync}
                disabled={syncing}
                className={`flex items-center justify-center gap-1 md:gap-1.5 px-2 md:px-3 py-1.5 md:py-2 text-xs md:text-[13px] border border-gray-300 rounded-md bg-white text-gray-700 hover:bg-gray-50 focus:outline-none font-medium transition-colors whitespace-nowrap ${syncing ? 'opacity-60 cursor-not-allowed' : ''}`}
                title="Đồng bộ thủ công các đơn hàng mới nhất từ Pancake POS"
              >
                <RefreshCw size={14} className={`shrink-0 ${syncing ? 'animate-spin text-blue-600' : 'text-gray-500'}`} />
                <span className="md:hidden">{syncing ? 'Đang sync' : 'Đồng bộ'}</span>
                <span className="hidden md:inline">{syncing ? 'Đang đồng bộ...' : 'Đồng bộ Pancake'}</span>
              </button>
            )}
 
            {/* Xuất Excel button */}
            {canExportExcel && (
              <button
                onClick={handleExportExcel}
                className="flex items-center justify-center gap-1 md:gap-1.5 px-2 md:px-3 py-1.5 md:py-2 text-xs md:text-[13px] border border-gray-300 rounded-md bg-white text-gray-700 hover:bg-gray-50 focus:outline-none font-medium transition-colors whitespace-nowrap"
                title="Xuất file Excel danh sách đơn hàng theo bộ lọc đang chọn"
              >
                <Download size={14} className="shrink-0 text-gray-500" />
                <span className="md:hidden">Excel</span>
                <span className="hidden md:inline">Xuất Excel</span>
              </button>
            )}

            {/* Bộ lọc button & popover container */}
            <div className="relative z-50">
              <button
                onClick={() => toggleDropdown('main')}
                className={`flex items-center justify-center gap-1 md:gap-1.5 px-2 md:px-3 py-1.5 md:py-2 text-xs md:text-[13px] border rounded-md font-medium transition-colors whitespace-nowrap ${
                  hasActiveFilters
                    ? 'border-blue-500 bg-blue-50 text-blue-700 font-semibold shadow-xs'
                    : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                <Filter size={14} className="shrink-0" />
                <span>Lọc</span>
                {hasActiveFilters && (
                  <span className="w-2 h-2 rounded-full bg-blue-600 ml-0.5"></span>
                )}
              </button>

              {/* Popover Card */}
              {activeDropdown && (
                <div className="fixed md:absolute top-1/2 left-1/2 md:top-auto md:left-auto md:right-0 -translate-x-1/2 -translate-y-1/2 md:translate-x-0 md:translate-y-0 md:mt-2 bg-white border rounded-lg shadow-xl z-50 text-left min-w-[240px] m-0 md:m-0">
                  {activeDropdown === 'main' && (
                    <div className="w-60 py-1 text-sm text-gray-700 max-h-96 overflow-y-auto">
                      <div className="px-3 py-2 text-xs font-semibold text-gray-400 border-b uppercase">Thêm điều kiện lọc</div>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-indigo-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('adminStatuses')}>
                        <CheckCircle2 size={15} className="text-indigo-500" />
                        <span>Trạng thái đơn</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-amber-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('workTypes')}>
                        <Wrench size={15} className="text-amber-500" />
                        <span>Loại công việc</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-teal-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('serviceTypes')}>
                        <Settings size={15} className="text-teal-500" />
                        <span>Loại dịch vụ</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-purple-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('productCategories')}>
                        <FolderOpen size={15} className="text-purple-500" />
                        <span>Danh mục & Sản phẩm</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-sky-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('mainStationIds')}>
                        <Building2 size={15} className="text-sky-500" />
                        <span>Trạm chính</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-cyan-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('techStationIds')}>
                        <Building2 size={15} className="text-cyan-500" />
                        <span>Trạm kỹ thuật</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-emerald-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('ktvIds')}>
                        <Users size={15} className="text-emerald-500" />
                        <span>Kỹ thuật viên</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-rose-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('provinces')}>
                        <MapPin size={15} className="text-rose-500" />
                        <span>Tỉnh/Thành phố</span>
                      </button>
                      <button className="w-full flex items-center justify-between px-4 py-2 hover:bg-gray-50 text-indigo-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('creator')}>
                        <div className="flex items-center space-x-2.5">
                          <User size={15} className="text-indigo-500" />
                          <span>Người tạo</span>
                        </div>
                        {filterCreators.length > 0 && (
                          <span className="text-[11px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded font-semibold">
                            {filterCreators.includes('__NONE__') ? '0' : filterCreators.length}
                          </span>
                        )}
                      </button>
                      <div className="h-px bg-gray-200 my-1"></div>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-blue-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('appointmentTimeFilter')}>
                        <Calendar size={15} className="text-blue-500" />
                        <span>Hẹn khách</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-blue-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('completedTimeFilter')}>
                        <Calendar size={15} className="text-blue-500" />
                        <span>Hoàn thành</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-blue-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('createdTimeFilter')}>
                        <Calendar size={15} className="text-blue-500" />
                        <span>Ngày tạo</span>
                      </button>
                      <button className="w-full flex items-center space-x-2.5 px-4 py-2 hover:bg-gray-50 text-blue-700 font-medium transition-colors text-[13px]" onClick={() => toggleDropdown('updatedTimeFilter')}>
                        <Calendar size={15} className="text-blue-500" />
                        <span>Cập nhật</span>
                      </button>
                    </div>
                  )}

                  {activeDropdown === 'adminStatuses' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Trạng thái đơn</h4>
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        {ROW_STATUS_OPTIONS.map(opt => (
                          <label key={opt.value} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                            <input
                              type="checkbox"
                              className="rounded text-blue-600 focus:ring-blue-500"
                              checked={tempAdminStatuses.includes(opt.value)}
                              onChange={e => {
                                if (e.target.checked) {
                                  setTempAdminStatuses([...tempAdminStatuses, opt.value]);
                                } else {
                                  setTempAdminStatuses(tempAdminStatuses.filter(v => v !== opt.value));
                                }
                              }}
                            />
                            <span>{opt.label}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('adminStatuses')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'ktvIds' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Kỹ thuật viên</h4>
                      <input
                        type="text"
                        placeholder="Tìm KTV..."
                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-md outline-none focus:border-blue-500 bg-white text-gray-800"
                        value={ktvSearch}
                        onChange={(e) => setKtvSearch(e.target.value)}
                      />
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        <label className="flex items-center space-x-2 text-sm font-medium cursor-pointer text-amber-600 border-b pb-1.5 mb-1.5">
                          <input
                            type="checkbox"
                            className="rounded text-blue-600 focus:ring-blue-500"
                            checked={tempKtvIds.includes('null')}
                            onChange={e => {
                              if (e.target.checked) {
                                setTempKtvIds([...tempKtvIds, 'null']);
                              } else {
                                setTempKtvIds(tempKtvIds.filter(v => v !== 'null'));
                              }
                            }}
                          />
                          <span>Chưa gán KTV (Trống)</span>
                        </label>
                        {allKtvs
                          .filter(k => removeAccents(k.fullName).includes(removeAccents(ktvSearch)))
                          .map(k => (
                            <label key={k.id} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                              <input
                                type="checkbox"
                                className="rounded text-blue-600 focus:ring-blue-500"
                                checked={tempKtvIds.includes(k.id)}
                                onChange={e => {
                                  if (e.target.checked) {
                                    setTempKtvIds([...tempKtvIds, k.id]);
                                  } else {
                                    setTempKtvIds(tempKtvIds.filter(v => v !== k.id));
                                  }
                                }}
                              />
                              <span>{k.fullName}</span>
                            </label>
                          ))}
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('ktvIds')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'appointmentTimeFilter' && (
                    <div className="p-4 w-[280px] space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Hẹn khách</h4>
                      <DateRangePicker
                        startDate={dateType === 'appointmentTime' ? customStartDate : ''}
                        endDate={dateType === 'appointmentTime' ? customEndDate : ''}
                        align="right"
                        onChange={(start, end) => {
                          setDateType('appointmentTime');
                          setCustomStartDate(start);
                          setCustomEndDate(end);
                        }}
                      />
                      <div className="space-y-1.5 pt-1 border-t">
                        <span className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Thứ tự sắp xếp</span>
                        <div className="flex space-x-2">
                          <button
                            className={`flex-1 py-1.5 px-2 text-xs border rounded-md font-medium transition-colors ${
                              sortBy === 'appointmentTime' && sortOrder === 'asc'
                                ? 'bg-blue-50 border-blue-200 text-blue-600'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                            }`}
                            onClick={() => {
                              setDateType('appointmentTime');
                              setSortBy('appointmentTime');
                              setSortOrder('asc');
                            }}
                          >
                            Hẹn gần nhất
                          </button>
                          <button
                            className={`flex-1 py-1.5 px-2 text-xs border rounded-md font-medium transition-colors ${
                              sortBy === 'appointmentTime' && sortOrder === 'desc'
                                ? 'bg-blue-50 border-blue-200 text-blue-600'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                            }`}
                            onClick={() => {
                              setDateType('appointmentTime');
                              setSortBy('appointmentTime');
                              setSortOrder('desc');
                            }}
                          >
                            Hẹn xa nhất
                          </button>
                        </div>
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => setActiveDropdown(null)}>Đóng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'completedTimeFilter' && (
                    <div className="p-4 w-[280px] space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Hoàn thành</h4>
                      <DateRangePicker
                        startDate={dateType === 'completedAt' ? customStartDate : ''}
                        endDate={dateType === 'completedAt' ? customEndDate : ''}
                        align="right"
                        onChange={(start, end) => {
                          setDateType('completedAt');
                          setCustomStartDate(start);
                          setCustomEndDate(end);
                        }}
                      />
                      <div className="space-y-1.5 pt-1 border-t">
                        <span className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Thứ tự sắp xếp</span>
                        <div className="flex space-x-2">
                          <button
                            className={`flex-1 py-1.5 px-2 text-xs border rounded-md font-medium transition-colors ${
                              sortBy === 'updatedAt' && sortOrder === 'desc'
                                ? 'bg-blue-50 border-blue-200 text-blue-600'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                            }`}
                            onClick={() => {
                              setDateType('completedAt');
                              setSortBy('updatedAt');
                              setSortOrder('desc');
                            }}
                          >
                            Hoàn thành mới nhất
                          </button>
                          <button
                            className={`flex-1 py-1.5 px-2 text-xs border rounded-md font-medium transition-colors ${
                              sortBy === 'updatedAt' && sortOrder === 'asc'
                                ? 'bg-blue-50 border-blue-200 text-blue-600'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                            }`}
                            onClick={() => {
                              setDateType('completedAt');
                              setSortBy('updatedAt');
                              setSortOrder('asc');
                            }}
                          >
                            Hoàn thành cũ nhất
                          </button>
                        </div>
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => setActiveDropdown(null)}>Đóng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'createdTimeFilter' && (
                    <div className="p-4 w-[280px] space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Ngày tạo</h4>
                      <DateRangePicker
                        startDate={dateType === 'createdAt' ? customStartDate : ''}
                        endDate={dateType === 'createdAt' ? customEndDate : ''}
                        align="right"
                        onChange={(start, end) => {
                          setDateType('createdAt');
                          setCustomStartDate(start);
                          setCustomEndDate(end);
                        }}
                      />
                      <div className="space-y-1.5 pt-1 border-t">
                        <span className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Thứ tự sắp xếp</span>
                        <div className="flex space-x-2">
                          <button
                            className={`flex-1 py-1.5 px-2 text-xs border rounded-md font-medium transition-colors ${
                              sortBy === 'createdAt' && sortOrder === 'desc'
                                ? 'bg-blue-50 border-blue-200 text-blue-600'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                            }`}
                            onClick={() => {
                              setDateType('createdAt');
                              setSortBy('createdAt');
                              setSortOrder('desc');
                            }}
                          >
                            Tạo mới nhất
                          </button>
                          <button
                            className={`flex-1 py-1.5 px-2 text-xs border rounded-md font-medium transition-colors ${
                              sortBy === 'createdAt' && sortOrder === 'asc'
                                ? 'bg-blue-50 border-blue-200 text-blue-600'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                            }`}
                            onClick={() => {
                              setDateType('createdAt');
                              setSortBy('createdAt');
                              setSortOrder('asc');
                            }}
                          >
                            Tạo cũ nhất
                          </button>
                        </div>
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => setActiveDropdown(null)}>Đóng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'updatedTimeFilter' && (
                    <div className="p-4 w-[280px] space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Cập nhật</h4>
                      <DateRangePicker
                        startDate={dateType === 'updatedAt' ? customStartDate : ''}
                        endDate={dateType === 'updatedAt' ? customEndDate : ''}
                        align="right"
                        onChange={(start, end) => {
                          setDateType('updatedAt');
                          setCustomStartDate(start);
                          setCustomEndDate(end);
                        }}
                      />
                      <div className="space-y-1.5 pt-1 border-t">
                        <span className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Thứ tự sắp xếp</span>
                        <div className="flex space-x-2">
                          <button
                            className={`flex-1 py-1.5 px-2 text-xs border rounded-md font-medium transition-colors ${
                              sortBy === 'updatedAt' && sortOrder === 'desc'
                                ? 'bg-blue-50 border-blue-200 text-blue-600'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                            }`}
                            onClick={() => {
                              setDateType('updatedAt');
                              setSortBy('updatedAt');
                              setSortOrder('desc');
                            }}
                          >
                            Cập nhật mới nhất
                          </button>
                          <button
                            className={`flex-1 py-1.5 px-2 text-xs border rounded-md font-medium transition-colors ${
                              sortBy === 'updatedAt' && sortOrder === 'asc'
                                ? 'bg-blue-50 border-blue-200 text-blue-600'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'
                            }`}
                            onClick={() => {
                              setDateType('updatedAt');
                              setSortBy('updatedAt');
                              setSortOrder('asc');
                            }}
                          >
                            Cập nhật cũ nhất
                          </button>
                        </div>
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => setActiveDropdown(null)}>Đóng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'workTypes' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Loại công việc</h4>
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        <label className="flex items-center space-x-2 text-sm font-medium cursor-pointer text-amber-600 border-b pb-1.5 mb-1.5">
                          <input
                            type="checkbox"
                            className="rounded text-blue-600 focus:ring-blue-500"
                            checked={tempWorkTypes.includes('null')}
                            onChange={e => {
                              if (e.target.checked) {
                                setTempWorkTypes([...tempWorkTypes, 'null']);
                              } else {
                                setTempWorkTypes(tempWorkTypes.filter(v => v !== 'null'));
                              }
                            }}
                          />
                          <span>Chưa xác định (Trống)</span>
                        </label>
                        {['Giao hàng và Lắp đặt', 'Lắp đặt', 'Giao hàng', 'Thay lọc', 'Bảo hành', 'Sửa chữa'].map(wt => (
                          <label key={wt} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                            <input
                              type="checkbox"
                              className="rounded text-blue-600 focus:ring-blue-500"
                              checked={tempWorkTypes.includes(wt)}
                              onChange={e => {
                                if (e.target.checked) {
                                  setTempWorkTypes([...tempWorkTypes, wt]);
                                } else {
                                  setTempWorkTypes(tempWorkTypes.filter(v => v !== wt));
                                }
                              }}
                            />
                            <span>{wt}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('workTypes')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'mainStationIds' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Trạm chính</h4>
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        <label className="flex items-center space-x-2 text-sm font-medium cursor-pointer text-amber-600 border-b pb-1.5 mb-1.5">
                          <input
                            type="checkbox"
                            className="rounded text-blue-600 focus:ring-blue-500"
                            checked={tempMainStationIds.includes('null')}
                            onChange={e => {
                              if (e.target.checked) {
                                setTempMainStationIds([...tempMainStationIds, 'null']);
                              } else {
                                setTempMainStationIds(tempMainStationIds.filter(v => v !== 'null'));
                              }
                            }}
                          />
                          <span>Chưa phân trạm (Trống)</span>
                        </label>
                        {stations.map(st => (
                          <label key={st.id} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                            <input
                              type="checkbox"
                              className="rounded text-blue-600 focus:ring-blue-500"
                              checked={tempMainStationIds.includes(st.id)}
                              onChange={e => {
                                if (e.target.checked) {
                                  setTempMainStationIds([...tempMainStationIds, st.id]);
                                } else {
                                  setTempMainStationIds(tempMainStationIds.filter(v => v !== st.id));
                                }
                              }}
                            />
                            <span>{st.name}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('mainStationIds')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {/* Customer filters removed from popover (now handled via the main search bar) */}

                  {activeDropdown === 'serviceTypes' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Loại dịch vụ</h4>
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        {ALL_SERVICE_TYPES.map(st => (
                          <label key={st} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                            <input
                              type="checkbox"
                              className="rounded text-blue-600 focus:ring-blue-500"
                              checked={tempServiceTypes.includes(st)}
                              onChange={e => {
                                if (e.target.checked) {
                                  setTempServiceTypes([...tempServiceTypes, st]);
                                } else {
                                  setTempServiceTypes(tempServiceTypes.filter(v => v !== st));
                                }
                              }}
                            />
                            <span>{st}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('serviceTypes')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'productCategories' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Danh mục & Sản phẩm</h4>
                      <CategoryTreeSelect
                        categories={dbFilterOptions.categories}
                        products={dbFilterOptions.products}
                        selected={tempProductCategories}
                        onChange={setTempProductCategories}
                        renderInline
                      />
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('productCategories')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'productNames' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Sản phẩm</h4>
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        {dbFilterOptions.productNames.map(prod => (
                          <label key={prod} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                            <input
                              type="checkbox"
                              className="rounded text-blue-600 focus:ring-blue-500"
                              checked={tempProductNames.includes(prod)}
                              onChange={e => {
                                if (e.target.checked) {
                                  setTempProductNames([...tempProductNames, prod]);
                                } else {
                                  setTempProductNames(tempProductNames.filter(v => v !== prod));
                                }
                              }}
                            />
                            <span>{prod}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('productNames')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'techStationIds' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Trạm kỹ thuật</h4>
                      <input
                        type="text"
                        placeholder="Tìm trạm kỹ thuật..."
                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-md outline-none focus:border-blue-500 bg-white text-gray-800"
                        value={techStationSearch}
                        onChange={(e) => setTechStationSearch(e.target.value)}
                      />
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        {dbFilterOptions.techStations
                          .filter(station => removeAccents(station.name).includes(removeAccents(techStationSearch)))
                          .map(station => (
                            <label key={station.id} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                              <input
                                type="checkbox"
                                className="rounded text-blue-600 focus:ring-blue-500"
                                checked={tempTechStationIds.includes(station.id)}
                                onChange={e => {
                                  if (e.target.checked) {
                                    setTempTechStationIds([...tempTechStationIds, station.id]);
                                  } else {
                                    setTempTechStationIds(tempTechStationIds.filter(v => v !== station.id));
                                  }
                                }}
                              />
                              <span>{station.name}</span>
                            </label>
                          ))}
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('techStationIds')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'provinces' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Tỉnh/Thành phố</h4>
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        {dbFilterOptions.provinces.map(prov => (
                          <label key={prov} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                            <input
                              type="checkbox"
                              className="rounded text-blue-600 focus:ring-blue-500"
                              checked={tempProvinces.includes(prov)}
                              onChange={e => {
                                if (e.target.checked) {
                                  setTempProvinces([...tempProvinces, prov]);
                                } else {
                                  setTempProvinces(tempProvinces.filter(v => v !== prov));
                                }
                              }}
                            />
                            <span>{prov}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex justify-between mt-2 pt-2 border-t">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('provinces')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                  {activeDropdown === 'creator' && (
                    <div className="p-4 w-72 space-y-3">
                      <h4 className="font-semibold text-[14px] text-gray-800">Lọc theo Người tạo</h4>
                      <input
                        type="text"
                        placeholder="Tìm người tạo đơn..."
                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-md outline-none focus:border-blue-500 bg-white text-gray-800"
                        value={creatorSearch}
                        onChange={(e) => setCreatorSearch(e.target.value)}
                      />
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        {/* Nút Tất cả: tick = chọn tất cả người tạo */}
                        {(() => {
                          const allCreators = dbFilterOptions.creators || [];
                          const allSelected = allCreators.length > 0 && allCreators.every(c => tempCreators.includes(c));
                          const someSelected = allCreators.some(c => tempCreators.includes(c)) && !allSelected;
                          return (
                            <label className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer border-b pb-2 mb-1">
                              <input
                                type="checkbox"
                                className="rounded text-blue-600 focus:ring-blue-500"
                                checked={allSelected}
                                ref={el => { if (el) el.indeterminate = someSelected; }}
                                onChange={() => {
                                  if (allSelected) {
                                    // Đang tick tất cả → bỏ hết (clear)
                                    setTempCreators([]);
                                  } else {
                                    // Chưa tick tất cả → tick hết
                                    setTempCreators([...allCreators]);
                                  }
                                }}
                              />
                              <span className="font-semibold text-gray-500">Tất cả (Không lọc)</span>
                            </label>
                          );
                        })()}
                        {creatorSearch.trim() && (
                          <label className="flex items-center space-x-2 text-sm text-blue-600 cursor-pointer font-medium border-b pb-1.5 mb-1.5">
                            <input
                              type="checkbox"
                              className="rounded text-blue-600 focus:ring-blue-500"
                              checked={tempCreators.includes(creatorSearch.trim())}
                              onChange={(e) => {
                                const val = creatorSearch.trim();
                                if (e.target.checked) {
                                  setTempCreators(prev => [...prev, val]);
                                } else {
                                  setTempCreators(prev => prev.filter(c => c !== val));
                                }
                              }}
                            />
                            <span>Khớp từ khóa: "{creatorSearch.trim()}"</span>
                          </label>
                        )}
                        {dbFilterOptions.creators
                          ?.filter(c => removeAccents(c).includes(removeAccents(creatorSearch)))
                          .map(creatorName => (
                            <label key={creatorName} className="flex items-center space-x-2 text-sm text-gray-700 cursor-pointer">
                              <input
                                type="checkbox"
                                className="rounded text-blue-600 focus:ring-blue-500"
                                checked={tempCreators.includes(creatorName)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setTempCreators(prev => [...prev, creatorName]);
                                  } else {
                                    setTempCreators(prev => prev.filter(c => c !== creatorName));
                                  }
                                }}
                              />
                              <span>{creatorName}</span>
                            </label>
                          ))}
                      </div>
                      <div className="flex justify-between items-center mt-2 pt-2 border-t gap-2">
                        <button className="text-gray-500 text-xs px-2 py-1 hover:bg-gray-100 rounded" onClick={() => setActiveDropdown('main')}>Quay lại</button>
                        <button
                          className="text-red-500 text-xs px-2 py-1 hover:bg-red-50 rounded border border-red-200 font-medium"
                          onClick={() => setTempCreators([])}
                        >Bỏ chọn tất cả</button>
                        <button className="bg-blue-600 text-white text-xs px-3 py-1 rounded hover:bg-blue-700 font-semibold" onClick={() => applyFilter('creator')}>Áp dụng</button>
                      </div>
                    </div>
                  )}

                </div>
              )}
            </div>
          </div>
        </div>

        {/* Thanh hiển thị bộ lọc đang áp dụng (Filter Status Bar) */}
        {hasActiveFilters ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-blue-50/95 border-t border-blue-200 shadow-xs transition-all">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-blue-900 font-bold text-[12px] uppercase tracking-wide mr-1">
                <Filter size={14} className="text-blue-600 shrink-0" />
                <span>Đang áp dụng bộ lọc:</span>
              </div>

              {/* 1. Từ khóa tìm kiếm */}
              {search && (
                <span className="inline-flex items-center bg-white text-blue-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-blue-200 shadow-2xs">
                  🔍 "{search}"
                  <button
                    type="button"
                    className="ml-1.5 text-blue-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setSearch(''); setDebouncedSearch(''); setPage(1); }}
                    title="Bỏ tìm kiếm"
                  >
                    <XCircle size={14} className="fill-blue-100 hover:fill-red-100" />
                  </button>
                </span>
              )}

              {/* 2. Khoảng thời gian */}
              {(customStartDate || customEndDate) && (
                <span className="inline-flex items-center bg-white text-blue-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-blue-200 shadow-2xs">
                  📅 {dateType === 'createdAt' && 'Ngày tạo'}
                  {dateType === 'appointmentTime' && 'Hẹn khách'}
                  {dateType === 'completedAt' && 'Hoàn thành'}
                  {dateType === 'updatedAt' && 'Cập nhật'}: {formatDate(customStartDate)} - {formatDate(customEndDate)}
                  <button
                    type="button"
                    className="ml-1.5 text-blue-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setCustomStartDate(''); setCustomEndDate(''); setPage(1); }}
                    title="Bỏ lọc thời gian"
                  >
                    <XCircle size={14} className="fill-blue-100 hover:fill-red-100" />
                  </button>
                </span>
              )}

              {/* 3. Người tạo */}
              {filterCreators.length > 0 && (
                <span className="inline-flex items-center bg-indigo-50 text-indigo-900 text-xs font-semibold px-2.5 py-1 rounded-md border border-indigo-200 shadow-2xs">
                  👤 Người tạo: {filterCreators.includes('__NONE__') ? 'Không chọn ai' : filterCreators.join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-indigo-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterCreators([]); setPage(1); }}
                    title="Bỏ lọc người tạo"
                  >
                    <XCircle size={14} className="fill-indigo-100 hover:fill-red-100" />
                  </button>
                </span>
              )}

              {/* 4. Mã đơn */}
              {filterPancakeOrderId && (
                <span className="inline-flex items-center bg-white text-gray-800 text-xs font-medium px-2.5 py-1 rounded-md border border-gray-200 shadow-2xs">
                  # Mã đơn: {filterPancakeOrderId}
                  <button
                    type="button"
                    className="ml-1.5 text-gray-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterPancakeOrderId(''); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 5. Trạng thái đơn */}
              {filterAdminStatuses.length > 0 && (
                <span className="inline-flex items-center bg-white text-emerald-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-emerald-200 shadow-2xs">
                  📋 Trạng thái: {filterAdminStatuses.map(s => ROW_STATUS_OPTIONS.find(o => o.value === s)?.label || s).join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-emerald-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterAdminStatuses([]); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 6. Kỹ thuật viên */}
              {filterKtvIds.length > 0 && (
                <span className="inline-flex items-center bg-white text-purple-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-purple-200 shadow-2xs">
                  🔧 KTV: {filterKtvIds.map(id => id === 'null' ? 'Chưa gán KTV' : (allKtvs.find(k => k.id === id)?.fullName || id)).join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-purple-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterKtvIds([]); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 7. Loại công việc */}
              {filterWorkTypes.length > 0 && (
                <span className="inline-flex items-center bg-white text-amber-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-amber-200 shadow-2xs">
                  ⚙️ Loại CV: {filterWorkTypes.map(w => w === 'null' ? 'Chưa xác định' : w).join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-amber-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterWorkTypes([]); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 8. Loại dịch vụ */}
              {filterServiceTypes.length > 0 && (
                <span className="inline-flex items-center bg-white text-teal-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-teal-200 shadow-2xs">
                  🛠️ Dịch vụ: {filterServiceTypes.join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-teal-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterServiceTypes([]); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 9. Trạm chính */}
              {filterMainStationIds.length > 0 && (
                <span className="inline-flex items-center bg-white text-sky-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-sky-200 shadow-2xs">
                  🏢 Trạm chính: {filterMainStationIds.map(id => id === 'null' ? 'Chưa phân trạm' : (stations.find(s => s.id === id)?.name || id)).join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-sky-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterMainStationIds([]); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 10. Trạm kỹ thuật */}
              {filterTechStationIds.length > 0 && (
                <span className="inline-flex items-center bg-white text-cyan-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-cyan-200 shadow-2xs">
                  🏢 Trạm KT: {filterTechStationIds.map(id => dbFilterOptions.techStations.find(ts => ts.id === id)?.name || id).join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-cyan-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterTechStationIds([]); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 11. Tỉnh/Thành phố */}
              {filterProvinces.length > 0 && (
                <span className="inline-flex items-center bg-white text-rose-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-rose-200 shadow-2xs">
                  📍 Tỉnh/TP: {filterProvinces.join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-rose-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterProvinces([]); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 12. Danh mục & Sản phẩm */}
              {(filterProductCategories.length > 0 || filterProductNames.length > 0) && (
                <span className="inline-flex items-center bg-white text-purple-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-purple-200 shadow-2xs">
                  📦 SP: {[...filterProductCategories, ...filterProductNames].join(', ')}
                  <button
                    type="button"
                    className="ml-1.5 text-purple-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterProductCategories([]); setFilterProductNames([]); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}

              {/* 13. Tên khách / SĐT khách */}
              {filterCustomerName && (
                <span className="inline-flex items-center bg-white text-gray-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-gray-200 shadow-2xs">
                  👤 Khách: {filterCustomerName}
                  <button
                    type="button"
                    className="ml-1.5 text-gray-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterCustomerName(''); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}
              {filterCustomerPhone && (
                <span className="inline-flex items-center bg-white text-gray-800 text-xs font-semibold px-2.5 py-1 rounded-md border border-gray-200 shadow-2xs">
                  📞 SĐT: {filterCustomerPhone}
                  <button
                    type="button"
                    className="ml-1.5 text-gray-400 hover:text-red-500 outline-none transition-colors"
                    onClick={() => { setFilterCustomerPhone(''); setPage(1); }}
                  >
                    <XCircle size={14} />
                  </button>
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs text-blue-800 font-medium bg-white px-2.5 py-1 rounded-md border border-blue-200">
                Tìm thấy: <b className="text-blue-900 font-bold">{stats.total}</b> đơn
              </span>
              <button
                onClick={clearAllFilters}
                className="inline-flex items-center gap-1.5 text-xs text-red-600 hover:text-white font-semibold px-2.5 py-1 rounded-md bg-white hover:bg-red-600 border border-red-200 hover:border-transparent transition-all shadow-2xs cursor-pointer"
                title="Xóa tất cả các điều kiện lọc và quay về mặc định"
              >
                <RotateCcw size={13} />
                <span>Xóa bộ lọc</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 px-4 py-1.5 bg-gray-50/80 border-t border-gray-200 text-xs text-gray-500">
            <div className="flex items-center gap-1.5 min-w-0">
              <Filter size={13} className="shrink-0 text-gray-400" />
              <span className="font-medium text-gray-600 whitespace-nowrap">Bộ lọc:</span>
              <span className="truncate text-gray-700 font-semibold">Tất cả đơn hàng</span>
            </div>
            <div className="shrink-0 whitespace-nowrap text-[11px] text-gray-400">
              <b className="text-gray-700 font-semibold">{stats.total}</b> đơn
            </div>
          </div>
        )}
      </div>

      {/* Quick Stats Summary */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5 px-4 py-1.5 bg-gray-50 border-b border-gray-200">
        <div className="bg-white px-3 py-1.5 rounded-lg border border-gray-200 shadow-sm flex flex-row items-center justify-between">
          <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Tổng số đơn</span>
          <span className="text-[17px] font-bold text-gray-900">{stats.total}</span>
        </div>
        <div className="bg-white px-3 py-1.5 rounded-lg border border-gray-200 shadow-sm flex flex-row items-center justify-between border-l-4 border-l-amber-500">
          <span className="text-[11px] font-semibold text-amber-600 uppercase tracking-wider">Chờ xử lý</span>
          <span className="text-[17px] font-bold text-gray-900">{stats.pending}</span>
        </div>
        <div className="bg-white px-3 py-1.5 rounded-lg border border-gray-200 shadow-sm flex flex-row items-center justify-between border-l-4 border-l-blue-500">
          <span className="text-[11px] font-semibold text-blue-600 uppercase tracking-wider">Đã phân công</span>
          <span className="text-[17px] font-bold text-gray-900">{stats.assigned}</span>
        </div>
        <div className="bg-white px-3 py-1.5 rounded-lg border border-gray-200 shadow-sm flex flex-row items-center justify-between border-l-4 border-l-emerald-500">
          <span className="text-[11px] font-semibold text-emerald-600 uppercase tracking-wider">Hoàn thành</span>
          <span className="text-[17px] font-bold text-gray-900">{stats.completed}</span>
        </div>
        <div className="bg-white px-3 py-1.5 rounded-lg border border-gray-200 shadow-sm flex flex-row items-center justify-between border-l-4 border-l-purple-500">
          <span className="text-[11px] font-semibold text-purple-600 uppercase tracking-wider">Hoàn/Đổi</span>
          <span className="text-[17px] font-bold text-gray-900">{stats.returnExchange || 0}</span>
        </div>
        <div className="bg-white px-3 py-1.5 rounded-lg border border-gray-200 shadow-sm flex flex-row items-center justify-between border-l-4 border-l-red-500">
          <span className="text-[11px] font-semibold text-red-600 uppercase tracking-wider">Hủy đơn</span>
          <span className="text-[17px] font-bold text-gray-900">{stats.cancelled}</span>
        </div>
      </div>

      {/* Floating Sticky Table Header */}
      {isStickyHeaderVisible && (
        <div
          className="hidden md:block fixed z-40 bg-[#f8f9fa] shadow-md border-b border-gray-300 overflow-hidden pointer-events-auto select-none"
          style={{
            top: `${stickyTopOffset}px`,
            left: `${tableBounds.left}px`,
            width: `${tableBounds.width}px`,
          }}
          {...floatingHeaderTouchProps}
        >
          <table
            className="text-left text-[13px] border-collapse"
            style={{
              width: `${tableBounds.tableWidth}px`,
              minWidth: `${tableBounds.tableWidth}px`,
              tableLayout: 'fixed',
              transform: `translateX(-${tableScrollLeft}px)`,
            }}
          >
            <thead>
              <tr className="bg-[#f8f9fa] text-gray-700 font-bold border-b border-gray-200">
                {(currentUser?.role === 'ADMIN' || currentUser?.role === 'DEV' || currentUser?.role === 'COORDINATOR') && (
                  <th
                    style={{
                      width: colWidths[0] ? `${colWidths[0]}px` : '40px',
                      minWidth: colWidths[0] ? `${colWidths[0]}px` : '40px',
                      maxWidth: colWidths[0] ? `${colWidths[0]}px` : '40px',
                      boxSizing: 'border-box',
                    }}
                    className="px-4 py-2.5 text-center bg-[#f8f9fa] border-b border-gray-200"
                  >
                    <input
                      type="checkbox"
                      className="rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                      checked={orders.length > 0 && orders.every(o => selectedOrderIds.includes(o.id))}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedOrderIds(orders.map(o => o.id));
                        } else {
                          setSelectedOrderIds([]);
                        }
                      }}
                    />
                  </th>
                )}
                {(() => {
                  const hasCheckbox = currentUser?.role === 'ADMIN' || currentUser?.role === 'DEV' || currentUser?.role === 'COORDINATOR';
                  const baseIdx = hasCheckbox ? 1 : 0;
                  const cols = [
                    { title: 'Mã đơn', align: 'left' },
                    { title: 'Khách hàng', align: 'left' },
                    { title: 'Công việc', align: 'left' },
                    { title: 'Ghi chú', align: 'left' },
                    { title: 'Thao tác', align: 'center' },
                    { title: 'Trạm - KTV', align: 'left' },
                    { title: 'Thông tin máy', align: 'left' },
                    { title: 'Tạo bởi - lúc', align: 'left' }
                  ];

                  return cols.map((c, i) => {
                    const idx = baseIdx + i;
                    const w = colWidths[idx];
                    return (
                      <th
                        key={c.title}
                        style={{
                          width: w ? `${w}px` : undefined,
                          minWidth: w ? `${w}px` : undefined,
                          maxWidth: w ? `${w}px` : undefined,
                          boxSizing: 'border-box',
                        }}
                        className={`px-4 py-2.5 bg-[#f8f9fa] border-b border-gray-200 ${c.align === 'center' ? 'text-center' : ''}`}
                      >
                        {c.title}
                      </th>
                    );
                  });
                })()}
              </tr>
            </thead>
          </table>
        </div>
      )}

      <div
        ref={tableWrapperRef}
        className="flex-1 bg-white overflow-x-auto relative min-h-[300px] border-b border-gray-200"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {loading && orders.length === 0 ? (
          <div className="flex justify-center py-12">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
          </div>
        ) : (
          <div className={`${loading ? 'opacity-60 pointer-events-none' : ''} transition-opacity`}>
            {loading && (
              <div className="absolute inset-0 bg-white/40 flex items-center justify-center z-50">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
              </div>
            )}
            {orders.length === 0 ? (
              <div className="text-center py-12 text-gray-400">Không tìm thấy yêu cầu nào</div>
            ) : (
              <>
              {/* ── MOBILE (< 768px): danh sách dạng thẻ. Desktop vẫn dùng bảng bên dưới. ── */}
              <div className="md:hidden flex flex-col gap-2.5 p-2.5 bg-gray-50">
                {(currentUser?.role === 'ADMIN' || currentUser?.role === 'DEV' || currentUser?.role === 'COORDINATOR') && (
                  <label className="flex items-center gap-2 px-1 text-[13px] text-gray-600 font-medium">
                    <input
                      type="checkbox"
                      className="w-5 h-5 rounded text-blue-600"
                      checked={orders.length > 0 && orders.every(o => selectedOrderIds.includes(o.id))}
                      onChange={(e) => setSelectedOrderIds(e.target.checked ? orders.map(o => o.id) : [])}
                    />
                    Chọn tất cả ({orders.length})
                  </label>
                )}
                {orders.map((order) => {
                  const customerName = order.billFullName || order.customer?.fullName || 'Khách lẻ';
                  const phone = order.billPhoneNumber || order.customer?.phoneNumber || '';
                  const address = order.shippingAddress?.full_address || order.customer?.fullAddress || '';
                  const rawProvince =
                    order.shippingAddress?.province_name ||
                    order.shippingAddress?.province ||
                    order.customer?.provinceName ||
                    order.customer?.province ||
                    '';
                  const provinceName = normalizeProvince(rawProvince) || rawProvince;
                  const ktvName = order.assignedKtv?.fullName || 'Chưa gán';
                  const stationName = order.mainStation?.name || order.assignedKtv?.techStation?.mainStation?.name || '';
                  const techStationName = order.techStation?.name || order.assignedKtv?.techStation?.name || '';
                  const hasKtv = !!(order.assignedKtvId || order.assignedKtv);
                  const isPendingStatus = !order.adminStatus || order.adminStatus === 'chờ xử lý';
                  const displayStatus = (hasKtv && isPendingStatus) ? 'đang thực hiện' : (order.adminStatus || 'chờ xử lý');
                  const isClosed = order.adminStatus === 'hoàn thành' || order.adminStatus === 'hủy đơn';
                  const isOverdue = !!order.appointmentTime && new Date(order.appointmentTime) < new Date() && !isClosed;
                  const canSelect = currentUser?.role === 'ADMIN' || currentUser?.role === 'DEV' || currentUser?.role === 'COORDINATOR';
                  const actionBtn = 'flex items-center justify-center gap-1.5 min-h-[40px] px-3 rounded-lg border text-[13px] font-semibold active:scale-95 transition';

                  return (
                    <div key={order.id} className={`bg-white rounded-xl border shadow-sm overflow-hidden ${selectedOrderIds.includes(order.id) ? 'border-blue-400 ring-1 ring-blue-200' : 'border-gray-200'}`}>
                      {/* Đầu thẻ: chọn + mã đơn + trạng thái */}
                      <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-100 bg-gray-50/70">
                        {canSelect && (
                          <input
                            type="checkbox"
                            className="w-5 h-5 rounded text-blue-600 shrink-0"
                            checked={selectedOrderIds.includes(order.id)}
                            onChange={(e) => setSelectedOrderIds(e.target.checked
                              ? [...selectedOrderIds, order.id]
                              : selectedOrderIds.filter(id => id !== order.id))}
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const idStr = formatOrderId(order.pancakeOrderId);
                            copyToClipboard(idStr);
                            alert(`Đã sao chép mã đơn: ${idStr}`);
                          }}
                          className="font-bold text-[14px] text-gray-900 bg-transparent"
                        >
                          {formatOrderId(order.pancakeOrderId)}
                        </button>
                        {order.promoCode && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                            <Tag size={11} /> {order.promoCode}
                          </span>
                        )}
                        <span className={`ml-auto shrink-0 text-[12px] font-bold px-2 py-0.5 rounded text-white capitalize ${getStatusStyle(displayStatus)}`}>
                          {displayStatus === 'đang thực hiện' ? 'đã phân công' : displayStatus}
                        </span>
                      </div>

                      <div className="px-3 py-2.5 space-y-2 text-[13px] text-gray-700">
                        {/* Khách hàng */}
                        <div>
                          <div className="font-bold text-[15px] text-gray-900 break-words">{customerName}</div>
                          {phone && (
                            <div className="flex items-center gap-2 mt-1">
                              <a href={`tel:${phone}`} className="inline-flex items-center gap-1.5 font-bold text-blue-700 text-[14px]">
                                <Phone size={14} /> {phone}
                              </a>
                              <button
                                type="button"
                                onClick={() => { copyToClipboard(phone); alert(`Đã sao chép SĐT: ${phone}`); }}
                                className="p-1.5 text-gray-400 bg-transparent"
                                aria-label="Sao chép số điện thoại"
                              >
                                <Copy size={14} />
                              </button>
                            </div>
                          )}
                          {address && <div className="text-gray-500 text-[12px] leading-snug mt-0.5 break-words">{address}</div>}
                          {provinceName && (
                            <span className="inline-flex items-center gap-1 mt-1 text-[11px] font-bold text-blue-700 bg-blue-50 border border-blue-200/60 rounded px-1.5 py-0.5">
                              📍 {provinceName}
                            </span>
                          )}
                        </div>

                        {/* Lịch hẹn */}
                        <div className={`text-[13px] font-semibold ${order.appointmentTime ? (isOverdue ? 'text-red-600' : 'text-blue-700') : 'text-gray-400 italic font-normal'}`}>
                          {order.appointmentTime
                            ? <>📅 {new Date(order.appointmentTime).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} {new Date(order.appointmentTime).toLocaleDateString('vi-VN')}{isOverdue && ' (quá hẹn)'}</>
                            : 'Chưa hẹn lịch'}
                        </div>
                        {order.rescheduleReason && (
                          <div className="text-[12px] text-amber-800 bg-amber-50 border border-amber-200/60 rounded px-2 py-1 break-words">
                            ⚠️ <b>Lý do hẹn lại:</b> {order.rescheduleReason}
                          </div>
                        )}
                        {order.adminStatus === 'hủy đơn' && order.cancelReason && (
                          <div className="text-[12px] text-red-800 bg-red-50 border border-red-200/60 rounded px-2 py-1 break-words">
                            🚫 <b>Lý do hủy:</b> {order.cancelReason}
                          </div>
                        )}

                        {/* Công việc & sản phẩm */}
                        <div className="text-[12px] leading-snug">
                          <span className="text-gray-500">CV: </span>
                          <span className="font-semibold text-blue-800">{order.workType || 'Chưa xác định'}</span>
                          {order.serviceType && order.serviceType !== 'Công việc đã bao gồm dịch vụ' && (
                            <span className="text-gray-500"> ({order.serviceType})</span>
                          )}
                          {order.items && order.items.length > 0 && (
                            <div className="mt-1 space-y-0.5 text-gray-800">
                              {order.items.map((item: any, i: number) => (
                                <div key={item.id || i} className="break-words">
                                  📦 {item.productName || item.rawData?.variation_info?.name || item.rawData?.name || 'Sản phẩm'} (x{item.quantity})
                                </div>
                              ))}
                            </div>
                          )}
                          {order.moneyToCollect > 0 && (
                            <div className="text-emerald-700 font-bold text-[13px] mt-1">
                              Thu: {order.moneyToCollect.toLocaleString('vi-VN')} đ
                            </div>
                          )}
                        </div>

                        {/* Trạm - KTV */}
                        <div className="text-[12px] bg-gray-50 rounded-lg px-2.5 py-1.5">
                          <div><span className="text-gray-500">Trạm:</span> <b className="text-gray-800">{stationName || 'Chưa phân trạm'}</b>{techStationName && <span className="text-gray-600"> · {techStationName}</span>}</div>
                          <div><span className="text-gray-500">KTV:</span> <b className="text-gray-800">{ktvName}</b></div>
                          {order.salesKtv && <div><span className="text-gray-500">Bán:</span> <b className="text-emerald-800">{order.salesKtv.fullName}</b></div>}
                          {order.ktvCalledAt && (
                            <div className="text-emerald-700">📞 Đã gọi khách {new Date(order.ktvCalledAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} {new Date(order.ktvCalledAt).toLocaleDateString('vi-VN')}</div>
                          )}
                        </div>

                        {/* Ghi chú */}
                        {order.note && (
                          <div className="text-[12px] text-gray-700 italic whitespace-pre-wrap break-words leading-relaxed border-l-2 border-gray-200 pl-2 line-clamp-4">
                            {order.note}
                          </div>
                        )}

                        {order.pancakeCreatedAt && (
                          <div className="text-[11px] text-gray-400">
                            Tạo lúc {new Date(order.pancakeCreatedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} - {new Date(order.pancakeCreatedAt).toLocaleDateString('vi-VN')}
                            {order.rawData?.creator?.name && <> · {order.rawData.creator.name}</>}
                          </div>
                        )}
                      </div>

                      {/* Thao tác: nút lớn, dễ bấm */}
                      <div className="flex flex-col gap-2 px-3 py-2.5 border-t border-gray-100">
                        {!isViewOnlyStaff && (
                          <div className="flex gap-2">
                            <button onClick={() => openAssignModal(order)} className={`${actionBtn} flex-1 whitespace-nowrap bg-blue-600 border-blue-600 text-white`}>
                              <UserPlus size={16} /> Phân công
                            </button>
                            {!isClosed && canCompleteOrder(order) && (
                              <button onClick={() => navigate('/ktv/report', { state: { order } })} className={`${actionBtn} flex-1 whitespace-nowrap bg-emerald-50 border-emerald-200 text-emerald-700`}>
                                <ClipboardCheck size={16} /> Báo cáo
                              </button>
                            )}
                          </div>
                        )}
                        <div className="flex gap-2 [&>button]:flex-1">
                        <button onClick={() => handleCopyOrderInfo(order)} className={`${actionBtn} bg-white border-gray-200 text-indigo-600`} aria-label="Copy thông tin">
                          <Copy size={16} />
                        </button>
                        {!isViewOnlyStaff && order.pancakeOrderId < 0 && (
                          <button onClick={() => openEditManualOrderModal(order)} className={`${actionBtn} bg-white border-gray-200 text-amber-600`} aria-label="Chỉnh sửa ca tự tạo">
                            <Edit3 size={16} />
                          </button>
                        )}
                        {canOverrideMaskedCustomer && canOverrideMaskedEcomOrder(order, 'order_list') && (() => {
                          const overridden = isOrderCustomerOverridden(order);
                          return (
                            <button
                              onClick={() => setOverrideCustomerOrder(order)}
                              className={`${actionBtn} relative ${
                                overridden
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                  : 'bg-amber-50 border-amber-200 text-amber-700'
                              }`}
                              aria-label={overridden ? 'Cập nhật lại TT khách đã ghi đè' : 'Ghi đè TT khách bị che'}
                              title={overridden ? 'Đã ghi đè TT khách (bấm để sửa)' : 'Ghi đè thông tin khách hàng bị sàn TMĐT che'}
                            >
                              {overridden ? <ShieldCheck size={16} /> : <UserPen size={16} />}
                              {!overridden && (
                                <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-white" />
                              )}
                            </button>
                          );
                        })()}
                        {order.pancakeOrderId > 0 && canSyncSingle && (
                          <button onClick={() => handleSyncSingle(order.id)} disabled={syncing} className={`${actionBtn} bg-white border-gray-200 text-blue-600`} aria-label="Đồng bộ lại từ Pancake">
                            <RefreshCw size={16} className={syncing ? 'animate-spin' : ''} />
                          </button>
                        )}
                        {order.serviceReports && order.serviceReports.length > 0 && (
                          <button onClick={() => navigate(`/admin/reports?search=${encodeURIComponent(formatOrderId(order.pancakeOrderId))}`)} className={`${actionBtn} bg-white border-gray-200 text-teal-600`} aria-label="Xem báo cáo của KTV">
                            <FileText size={16} />
                          </button>
                        )}
                        <button onClick={() => openAuditModal(order.id)} className={`${actionBtn} bg-white border-gray-200 text-gray-500`} aria-label="Lịch sử thay đổi đơn">
                          <History size={16} />
                        </button>
                        {canCancelOrder && !isClosed && (
                          <button onClick={() => handleStatusChange(order.id, 'hủy đơn')} className={`${actionBtn} bg-white border-red-200 text-red-600`} aria-label="Hủy đơn hàng">
                            <XCircle size={16} />
                          </button>
                        )}
                        {canReopenOrder && isClosed && (
                          <button onClick={() => handleReopenOrder(order)} className={`${actionBtn} bg-white border-amber-200 text-amber-600`} aria-label="Mở lại đơn">
                            <RotateCcw size={16} />
                          </button>
                        )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <table ref={tableRef} className="hidden md:table min-w-[1300px] lg:w-full text-left text-[13px] border-collapse">
            <thead ref={realTheadRef} className="bg-[#f8f9fa] border-b border-gray-200">
              <tr className="bg-[#f8f9fa] text-gray-700 font-bold border-b border-gray-200">
                {(currentUser?.role === 'ADMIN' || currentUser?.role === 'DEV' || currentUser?.role === 'COORDINATOR') && (
                  <th className="px-4 py-2.5 w-[40px] text-center bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">
                    <input
                      type="checkbox"
                      className="rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                      checked={orders.length > 0 && orders.every(o => selectedOrderIds.includes(o.id))}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedOrderIds(orders.map(o => o.id));
                        } else {
                          setSelectedOrderIds([]);
                        }
                      }}
                    />
                  </th>
                )}
                <th className="px-4 py-2.5 w-[70px] bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">Mã đơn</th>
                <th className="px-4 py-2.5 w-[190px] min-w-[190px] max-w-[200px] bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">Khách hàng</th>
                <th className="px-4 py-2.5 w-[220px] bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">Công việc</th>
                <th className="px-4 py-2.5 min-w-[320px] bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">Ghi chú</th>
                <th className="px-4 py-2.5 text-center w-[140px] bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">Thao tác</th>
                <th className="px-4 py-2.5 w-[160px] bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">Trạm - KTV</th>
                <th className="px-4 py-2.5 w-[200px] bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">Thông tin máy</th>
                <th className="px-4 py-2.5 w-[130px] bg-[#f8f9fa] sticky top-0 z-30 border-b border-gray-200">Tạo bởi - lúc</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {orders.map((order, idx) => {
                const customerName = order.billFullName || order.customer?.fullName || 'Khách lẻ';
                const phone = order.billPhoneNumber || order.customer?.phoneNumber || '';
                const rawProvince = 
                  order.shippingAddress?.province_name || 
                  order.shippingAddress?.province || 
                  order.customer?.provinceName || 
                  order.customer?.province || 
                  (typeof order.rawData === 'string' ? JSON.parse(order.rawData)?.shipping_address?.province_name : order.rawData?.shipping_address?.province_name) ||
                  '';
                const provinceName = normalizeProvince(rawProvince) || rawProvince;
                const ktvName = order.assignedKtv?.fullName || 'Chưa gán';
                const mainStationName = order.mainStation?.name
                  || order.assignedKtv?.techStation?.mainStation?.name
                  || '';
                const techStationName = order.techStation?.name
                  || order.assignedKtv?.techStation?.name
                  || '';

                return (
                  <tr key={order.id} className={`${idx % 2 === 0 ? 'bg-white' : 'bg-[#fafafa]'} hover:bg-blue-50/50 transition-colors`}>
                    {(currentUser?.role === 'ADMIN' || currentUser?.role === 'DEV' || currentUser?.role === 'COORDINATOR') && (
                      <td className="px-4 py-2 text-center align-top">
                        <input
                          type="checkbox"
                          className="rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                          checked={selectedOrderIds.includes(order.id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedOrderIds([...selectedOrderIds, order.id]);
                            } else {
                              setSelectedOrderIds(selectedOrderIds.filter(id => id !== order.id));
                            }
                          }}
                        />
                      </td>
                    )}
                    {/* 1. Mã đơn */}
                    <td className="px-4 py-2 font-medium align-top">
                      {(() => {
                        const rawObj = (() => {
                          if (!order.rawData) return null;
                          try {
                            return typeof order.rawData === 'string' ? JSON.parse(order.rawData) : order.rawData;
                          } catch {
                            return null;
                          }
                        })();
                        const isTiktokDTC = order.orderSource?.toLowerCase().includes('tiktok') && (rawObj as any)?.page_id?.startsWith?.('ttm_');
                        const ecomPlatform = !isTiktokDTC ? detectEcomPlatform(order.orderSource) : null;
                        const originalId = ecomPlatform && rawObj?.id && String(rawObj.id) !== String(order.pancakeOrderId)
                          ? String(rawObj.id)
                          : (ecomPlatform && rawObj?.id ? String(rawObj.id) : null);

                        return (
                          <div className="flex items-start gap-2">
                            {ecomPlatform && (
                              <EcomPlatformAvatar
                                platform={ecomPlatform.key}
                                size={26}
                                title={`Đơn sàn ${order.orderSource}`}
                                className="mt-0.5"
                              />
                            )}
                            <div className="flex flex-col items-start gap-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <div
                                  onClick={() => {
                                    const idStr = formatOrderId(order.pancakeOrderId);
                                    copyToClipboard(idStr);
                                    alert(`Đã sao chép mã đơn: ${idStr}`);
                                  }}
                                  className="cursor-pointer hover:text-blue-600 hover:underline font-mono font-bold"
                                  title="Click để sao chép mã đơn"
                                >
                                  {formatOrderId(order.pancakeOrderId)}
                                </div>
                                {ecomPlatform && (
                                  <span
                                    className={`text-[9px] font-bold border rounded px-1.5 py-0.2 cursor-help ${ecomPlatform.badgeClass}`}
                                    title={`Nguồn: ${order.orderSource}`}
                                  >
                                    {order.orderSource}
                                  </span>
                                )}
                              </div>

                              {originalId && ecomPlatform && (
                                <span
                                  onClick={() => {
                                    copyToClipboard(originalId);
                                    alert(`Đã sao chép mã đơn gốc: ${originalId}`);
                                  }}
                                  className={`text-[10px] font-semibold font-mono border rounded px-1.5 py-0.5 cursor-pointer transition-colors inline-block break-all max-w-[130px] leading-tight select-all ${ecomPlatform.codeClass}`}
                                  title="Click để sao chép mã đơn gốc từ POS"
                                >
                                  {originalId}
                                </span>
                              )}

                              {order.promoCode && (
                                <span
                                  className="inline-flex items-center gap-1 text-[9px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 mt-0.5"
                                  title={`Mã khuyến mãi áp dụng: ${order.promoCode}`}
                                >
                                  <Tag size={10} className="text-amber-500 shrink-0" />
                                  <span>{order.promoCode}</span>
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })()}
                    </td>

                    {/* 2. Khách hàng */}
                    <td className="px-4 py-2 whitespace-normal align-top w-[190px] min-w-[190px] max-w-[200px]">
                      <div className="font-bold text-gray-900 text-[13px] break-all">{customerName}</div>
                      <div 
                        onClick={() => {
                          if (phone) {
                            copyToClipboard(phone);
                            alert(`Đã sao chép SĐT: ${phone}`);
                          }
                        }}
                        className="text-gray-750 font-bold text-[12px] my-0.5 cursor-pointer hover:text-blue-600 hover:underline inline-block"
                        title="Click để sao chép số điện thoại"
                      >
                        {phone}
                      </div>
                      <div className="text-gray-500 text-[11px] leading-tight mt-0.5 break-all" title={order.shippingAddress?.full_address || order.customer?.fullAddress || ''}>
                        {order.shippingAddress?.full_address || order.customer?.fullAddress || 'Không có địa chỉ'}
                      </div>
                      {provinceName && (
                        <div className="mt-1">
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200/60 rounded px-1.5 py-0.5">
                            📍 {provinceName}
                          </span>
                        </div>
                      )}
                    </td>

                    {/* 3. Công việc */}
                    <td className="px-4 py-2 whitespace-normal align-top">
                      {/* Trạng thái & Hẹn khách inline */}
                      <div className="flex items-center flex-wrap gap-1.5 mb-1">
                        {(() => {
                          const hasKtv = !!(order.assignedKtvId || order.assignedKtv);
                          const isPendingStatus = !order.adminStatus || order.adminStatus === 'chờ xử lý';
                          const displayStatus = (hasKtv && isPendingStatus) ? 'đang thực hiện' : (order.adminStatus || 'chờ xử lý');
                          return (
                            <span className={`inline-block text-[10px] font-bold px-1.5 py-0.5 rounded text-white capitalize ${getStatusStyle(displayStatus)}`}>
                              {displayStatus === 'đang thực hiện' ? 'đã phân công' : displayStatus}
                            </span>
                          );
                        })()}
                        {order.appointmentTime ? (() => {
                          const isOverdue = new Date(order.appointmentTime) < new Date() && order.adminStatus !== 'hoàn thành' && order.adminStatus !== 'hủy đơn';
                          return (
                            <span className={`text-[11px] font-bold ${isOverdue ? 'text-red-600' : 'text-blue-700'}`} title={order.rescheduleReason ? `Lý do hẹn lại: ${order.rescheduleReason}` : ''}>
                              📅 {new Date(order.appointmentTime).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} {new Date(order.appointmentTime).toLocaleDateString('vi-VN')}
                              {order.rescheduleReason && <span className="text-red-500 font-normal"> (Hẹn lại)</span>}
                            </span>
                          );
                        })() : (
                          <span className="text-[11px] text-gray-400 italic">Chưa hẹn lịch</span>
                        )}
                      </div>

                      {/* Hiển thị lý do hẹn lại hoặc lý do hủy đơn ngay sau lịch hẹn */}
                      {order.rescheduleReason && (
                        <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200/60 rounded px-2 py-1 mt-1 mb-1.5 break-words font-medium inline-block max-w-[280px]">
                          ⚠️ <span className="font-bold">Lý do hẹn lại:</span> {order.rescheduleReason}
                        </div>
                      )}
                      {order.adminStatus === 'hủy đơn' && order.cancelReason && (
                        <div className="text-[11px] text-red-800 bg-red-50 border border-red-200/60 rounded px-2 py-1 mt-1 mb-1.5 break-words font-medium inline-block max-w-[280px]">
                          🚫 <span className="font-bold">Lý do hủy:</span> {order.cancelReason}
                        </div>
                      )}
                      {order.adminStatus === 'hoàn thành' && (() => {
                        const sortedReports = (order.serviceReports || []).slice().sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
                        const report = sortedReports.length > 0 ? sortedReports[0] : null;
                        const dateObj = report ? new Date(report.createdAt) : (order.appointmentTime ? new Date(order.appointmentTime) : new Date(order.pancakeCreatedAt || order.createdAt));
                        const timeStr = dateObj.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
                        const dateStr = dateObj.toLocaleDateString('vi-VN');
                        return (
                          <div className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200/60 rounded px-2 py-0.5 mt-0.5 mb-1.5 inline-flex items-center gap-1">
                            <CheckCircle2 size={12} className="text-emerald-600 shrink-0" />
                            <span>Hoàn thành lúc: {timeStr} - {dateStr}</span>
                          </div>
                        );
                      })()}

                      {/* Loại công việc & dịch vụ */}
                      <div className="text-[11px] font-medium text-gray-800 leading-tight">
                        <span>CV: </span>
                        <span className="font-semibold text-blue-800">{order.workType || 'Chưa xác định'}</span>
                        {order.serviceType && order.serviceType !== 'Công việc đã bao gồm dịch vụ' && (
                          <span className="text-gray-500 font-normal"> ({order.serviceType})</span>
                        )}
                      </div>

                      {/* Sản phẩm inline */}
                      <div className="text-gray-600 text-[11px] my-1 leading-normal">
                        {order.items && order.items.length > 0 ? (
                          <div className="flex flex-col gap-1.5 mt-0.5">
                            {order.items.map((item: any, i: number) => {
                              const pName = item.productName || item.rawData?.variation_info?.name || item.rawData?.name || 'Sản phẩm';
                              const comboComps = getComboComponents(pName, item.sku, item);
                              return (
                                <div key={item.id || i} className="flex flex-col gap-0.5">
                                  <div className="flex items-center flex-wrap gap-1 font-medium text-gray-800">
                                    <span>📦 {pName} (x{item.quantity})</span>
                                    {comboComps && (
                                      <span className="px-1.5 py-0.2 bg-blue-50 text-blue-700 text-[10px] rounded border border-blue-200 font-semibold">Gói Giải pháp</span>
                                    )}
                                  </div>
                                  {comboComps && (
                                    <div className="text-[10px] text-blue-700 bg-blue-50/60 rounded px-1.5 py-0.5 border border-blue-100 leading-tight">
                                      ✨ Gồm: {comboComps.map(c => `${c.quantity * (item.quantity || 1)}x ${c.name}`).join(' + ')} <span className="text-gray-500 font-normal">(Đã tự động trừ kho theo gói)</span>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-gray-400 italic">Chưa có sản phẩm</span>
                        )}
                      </div>

                      {/* Tiền thu */}
                      {order.moneyToCollect > 0 && (
                        <div className="text-emerald-700 font-bold text-[11px] mt-0.5">
                          Thu: {(order.moneyToCollect).toLocaleString('vi-VN')} đ
                        </div>
                      )}
                    </td>

                    {/* 4. Ghi chú (Hiển thị đầy đủ như yêu cầu) */}
                    <td className="px-4 py-2 whitespace-normal align-top">
                      <div className="text-gray-700 text-[12px] italic whitespace-pre-wrap leading-relaxed">
                        {order.note || '-'}
                      </div>
                    </td>

                    {/* 5. Thao tác */}
                    <td className="px-4 py-2 align-top">
                      <div className="flex items-center justify-center flex-wrap gap-1.5">
                        {/* Phân công */}
                        {!isViewOnlyStaff && (
                          <button
                            onClick={() => openAssignModal(order)}
                            className="p-1.5 text-blue-600 hover:bg-blue-50 rounded border border-transparent hover:border-blue-100 transition-colors"
                            title="Phân loại & Phân công"
                          >
                            <UserPlus size={15} />
                          </button>
                        )}

                        {/* Sửa đơn tự tạo */}
                        {!isViewOnlyStaff && order.pancakeOrderId < 0 && (
                          <button
                            onClick={() => openEditManualOrderModal(order)}
                            className="p-1.5 text-amber-600 hover:bg-amber-50 rounded border border-transparent hover:border-amber-100 transition-colors"
                            title="Chỉnh sửa ca tự tạo"
                          >
                            <Edit3 size={15} />
                          </button>
                        )}

                        {/* Ghi đè thông tin khách hàng bị sàn TMĐT che (cho đơn eCom đã hoàn thành) */}
                        {canOverrideMaskedCustomer && canOverrideMaskedEcomOrder(order, 'order_list') && (() => {
                          const overridden = isOrderCustomerOverridden(order);
                          return (
                            <button
                              onClick={() => setOverrideCustomerOrder(order)}
                              className={`relative p-1.5 rounded-lg border transition-all cursor-pointer ${
                                overridden
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80 hover:bg-emerald-100'
                                  : 'bg-amber-50 text-amber-700 border-amber-200/80 hover:bg-amber-100 shadow-2xs'
                              }`}
                              title={
                                overridden
                                  ? 'Đã ghi đè thông tin khách eCom (bấm để chỉnh sửa lại)'
                                  : 'Ghi đè thông tin khách hàng bị sàn TMĐT che'
                              }
                            >
                              {overridden ? <ShieldCheck size={15} /> : <UserPen size={15} />}
                              {!overridden && (
                                <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-1 ring-white" />
                              )}
                            </button>
                          );
                        })()}

                        {/* Đồng bộ đơn từ Pancake */}
                        {order.pancakeOrderId > 0 && canSyncSingle && (
                          <button
                            onClick={() => handleSyncSingle(order.id)}
                            className="p-1.5 text-blue-600 hover:bg-blue-50 rounded border border-transparent hover:border-blue-100 transition-colors cursor-pointer"
                            title="Đồng bộ lại từ Pancake"
                            disabled={syncing}
                          >
                            <RefreshCw size={15} className={syncing ? "animate-spin" : ""} />
                          </button>
                        )}

                        {/* Báo cáo hoàn thành ca (dành cho tài khoản có ORDER_COMPLETE_MANUAL hoặc ORDER_COMPLETE_OWN trên ca do mình tạo) */}
                        {canCompleteOrder(order) && order.adminStatus !== 'hoàn thành' && order.adminStatus !== 'hủy đơn' && (
                          <button
                            onClick={() => navigate('/ktv/report', { state: { order } })}
                            className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded border border-transparent hover:border-emerald-100 transition-colors"
                            title="Báo cáo hoàn thành ca"
                          >
                            <ClipboardCheck size={15} />
                          </button>
                        )}
 
                        {/* Copy nhanh thông tin đi Zalo */}
                        <button
                          onClick={() => handleCopyOrderInfo(order)}
                          className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded border border-transparent hover:border-indigo-100 transition-colors"
                          title="Copy thông tin"
                        >
                          <Copy size={15} />
                        </button>


                        {/* Hủy đơn (chỉ hiện khi chưa hoàn thành/hủy) */}
                        {canCancelOrder && order.adminStatus !== 'hoàn thành' && order.adminStatus !== 'hủy đơn' && (
                          <button
                            onClick={() => handleStatusChange(order.id, 'hủy đơn')}
                            className="p-1.5 text-red-600 hover:bg-red-50 rounded border border-transparent hover:border-red-100 transition-colors"
                            title="Hủy đơn hàng"
                          >
                            <XCircle size={15} />
                          </button>
                        )}
 
                        {/* Mở lại đơn (Khôi phục lại tính năng mở lại đơn hàng) */}
                        {canReopenOrder && (order.adminStatus === 'hoàn thành' || order.adminStatus === 'hủy đơn') && (
                          <button
                            onClick={() => handleReopenOrder(order)}
                            className="p-1.5 text-amber-600 hover:bg-amber-50 rounded border border-transparent hover:border-amber-100 transition-colors"
                            title="Mở lại đơn (Về Chờ xử lý & xóa phân công)"
                          >
                            <RotateCcw size={15} />
                          </button>
                        )}



                        {/* Xem báo cáo dịch vụ (nếu có) */}
                        {order.serviceReports && order.serviceReports.length > 0 && (
                          <button
                            onClick={() => navigate(`/admin/reports?search=${encodeURIComponent(formatOrderId(order.pancakeOrderId))}`)}
                            className="p-1.5 text-teal-600 hover:bg-teal-50 rounded border border-transparent hover:border-teal-100 transition-colors"
                            title="Xem báo cáo của KTV"
                          >
                            <FileText size={15} />
                          </button>
                        )}

                        {/* Nhật ký lịch sử đơn */}
                        <button
                          onClick={() => openAuditModal(order.id)}
                          className="p-1.5 text-gray-500 hover:bg-gray-100 rounded border border-transparent hover:border-gray-200 transition-colors"
                          title="Lịch sử thay đổi đơn"
                        >
                          <History size={15} />
                        </button>
                      </div>
                    </td>

                    {/* 6. Trạm - KTV */}
                    <td className="px-4 py-2 whitespace-normal align-top">
                      <div className="font-bold text-gray-800 text-[12px]">{mainStationName || 'Chưa phân trạm chính'}</div>
                      {techStationName && <div className="text-[11px] text-gray-600 font-medium">{techStationName}</div>}
                      <div className="text-gray-500 text-[11px] mt-0.5">KTV: <span className="font-semibold text-gray-700">{ktvName}</span></div>
                      {order.salesKtv && (
                        <div className="mt-1">
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200/80 rounded px-1.5 py-0.5" title={`KTV bán hàng: ${order.salesKtv.fullName}`}>
                            🏷️ Bán: {order.salesKtv.fullName}
                          </span>
                        </div>
                      )}

                      {order.ktvCalledAt && (
                        <div className="text-[10px] text-emerald-600 bg-emerald-50 border border-emerald-200 px-1 py-0.2 rounded mt-1 inline-block font-medium">
                          📞 Đã gọi khách lúc {new Date(order.ktvCalledAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} - {new Date(order.ktvCalledAt).toLocaleDateString('vi-VN')}
                        </div>
                      )}
                    </td>

                    {/* 3.5. Thông tin máy */}
                    <td className="px-4 py-2 whitespace-normal align-top w-[200px]">
                      {(() => {
                        const orderSerials = order.serials || [];
                        const reportSerials = (order.serviceReports || [])
                          .filter((r: any) => r.serialNumber && r.serialNumber !== 'XXXXX')
                          .map((r: any) => ({
                            id: r.id,
                            serialNumber: r.serialNumber,
                            status: r.serialInfo?.status || null,
                            activationDate: r.serialInfo?.activationDate || null,
                            warrantyExpiryDate: r.serialInfo?.warrantyExpiryDate || null,
                            customerConfirmationDate: r.serialInfo?.customerConfirmationDate || null,
                          }));
                        
                        // Lấy serial từ báo cáo mới nhất làm căn cứ ưu tiên
                        const latestReport = (order.serviceReports || [])
                          .filter((r: any) => r.serialNumber && r.serialNumber !== 'XXXXX')
                          .sort((a: any, b: any) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime())[0];
                        const latestReportSerial = latestReport?.serialNumber;

                        let baseSerials = orderSerials.length > 0 ? orderSerials : reportSerials;

                        // Nếu báo cáo mới nhất có số serial cụ thể và có nhiều serials, lọc ưu tiên serial mới nhất
                        if (latestReportSerial && baseSerials.length > 1) {
                          const matched = baseSerials.filter((s: any) => s.serialNumber === latestReportSerial);
                          if (matched.length > 0) {
                            baseSerials = matched;
                          }
                        }

                        // Deduplicate theo serialNumber
                        const serialsToShow = Array.from(new Map(baseSerials.map((s: any) => [s.serialNumber, s])).values());

                        if (serialsToShow.length === 0) {
                          return <span className="text-gray-400 italic text-[11px]">Chưa kích hoạt</span>;
                        }

                        return (
                          <div className="space-y-3">
                            {serialsToShow.map((serial: any) => {
                              const isExpired = serial.warrantyExpiryDate && new Date(serial.warrantyExpiryDate).getTime() < new Date().getTime();
                              const displayStatus = isExpired ? 'Đã hết hạn' : (serial.status || 'Chưa kích hoạt');
                              
                              const getStatusColor = (status: string) => {
                                if (status === 'Đã kích hoạt' || status === 'KH xác nhận') return 'text-green-600 font-bold';
                                if (status === 'Chờ duyệt') return 'text-amber-600 font-bold';
                                if (status === 'Đã hết hạn') return 'text-gray-500 font-medium';
                                return 'text-gray-500 font-medium';
                              };
                              return (
                                <div key={serial.id} className="border border-gray-200 rounded overflow-hidden bg-white shadow-sm max-w-[190px]">
                                  <div className="bg-gray-100 px-2 py-1 text-[11px] font-bold text-gray-700 border-b border-gray-200">
                                    Thông tin máy
                                  </div>
                                  <div className="p-2 space-y-1.5 text-[11px] text-gray-700 leading-tight">
                                    <div>
                                      <span className="text-gray-500">Serial:</span> <strong className="font-mono text-gray-900">{serial.serialNumber}</strong>
                                    </div>
                                    <div className={getStatusColor(displayStatus)}>
                                      {displayStatus}
                                    </div>
                                    {serial.activationDate && (
                                      <div>
                                        <span className="text-gray-500 block">Ngày kích hoạt bảo hành:</span>
                                        <span className="font-semibold text-gray-800">{new Date(serial.activationDate).toLocaleDateString('vi-VN')}</span>
                                      </div>
                                    )}
                                    {serial.warrantyExpiryDate && (
                                      <div>
                                        <span className="text-red-500 block">Ngày hết hạn bảo hành:</span>
                                        <span className="font-semibold text-red-500">{new Date(serial.warrantyExpiryDate).toLocaleDateString('vi-VN')}</span>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </td>

                    {/* 7. Tạo bởi - lúc */}
                    <td className="px-4 py-2 whitespace-normal align-top text-[11px]">
                      {order.pancakeCreatedAt ? (() => {
                        const date = new Date(order.pancakeCreatedAt);
                        return (
                          <div className="font-medium text-gray-700">
                            {date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} - {date.toLocaleDateString('vi-VN')}
                          </div>
                        );
                      })() : <div className="text-gray-400">-</div>}

                      <div className="text-[10px] text-gray-400 mt-0.5">
                        {(() => {
                          const creatorName = order.rawData?.creator?.name;
                          if (creatorName) {
                            return <span className="font-medium text-gray-600">{creatorName}</span>;
                          }
                          const source = (order.orderSource || order.rawData?.order_sources_name || '').toLowerCase();
                          const isTiktokDTC = source.includes('tiktok') && (order.rawData as any)?.page_id?.startsWith?.('ttm_');
                          const isEcom = (source.includes('shopee') || source.includes('lazada') || source.includes('tiktok') || source.includes('tiki')) && !isTiktokDTC;
                          if (isEcom) {
                            return <span className="text-blue-600 bg-blue-50 px-1 py-0.2 rounded text-[10px] font-semibold">Hệ thống</span>;
                          }
                          return <span>-</span>;
                        })()}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
              </>
        )}
          </div>
        )}
      </div>

      {/* Enhanced Pagination Bar */}
      <div className={`flex flex-col sm:flex-row justify-between items-center gap-3 px-4 py-3 border-t border-gray-200 text-[13px] text-gray-600 bg-white ${loading ? 'pointer-events-none opacity-50' : ''}`}>
        {/* Left: Total items & Page size selector */}
        <div className="flex items-center flex-wrap gap-3">
          <div className="text-gray-700 font-medium">
            Hiển thị <span className="font-bold text-gray-900">{totalItems > 0 ? (page - 1) * pageSize + 1 : 0}</span> - <span className="font-bold text-gray-900">{Math.min(page * pageSize, totalItems)}</span> trong <span className="font-bold text-blue-700">{totalItems.toLocaleString('vi-VN')}</span> đơn
          </div>
          <div className="flex items-center gap-1.5 text-xs text-gray-500 border-l border-gray-200 pl-3">
            <span>Cỡ trang:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                const newSize = parseInt(e.target.value, 10);
                setPageSize(newSize);
                setPage(1);
                setPageInput('1');
              }}
              className="border border-gray-300 rounded-md px-2 py-1 text-xs font-semibold text-gray-800 bg-white hover:border-gray-400 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none cursor-pointer transition-colors shadow-2xs"
            >
              <option value={50}>50 đơn / trang</option>
              <option value={100}>100 đơn / trang</option>
              <option value={200}>200 đơn / trang</option>
              <option value={500}>500 đơn / trang</option>
            </select>
          </div>
        </div>

        {/* Right: Page Navigation */}
        <div className="flex items-center gap-2">
          <button
            disabled={page === 1}
            onClick={() => setPage(1)}
            className="px-2.5 py-1 border border-gray-300 rounded-md text-xs font-medium hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs"
            title="Trang đầu tiên"
          >
            Đầu
          </button>
          <button
            disabled={page === 1}
            onClick={() => setPage(p => Math.max(1, p - 1))}
            className="p-1.5 border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs"
            title="Trang trước"
          >
            <ChevronLeft size={16} />
          </button>

          <div className="flex items-center gap-1 text-xs">
            <span>Trang</span>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={pageInput}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '' || /^\d+$/.test(val)) {
                  setPageInput(val);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const val = parseInt(pageInput, 10);
                  if (!isNaN(val) && val >= 1 && val <= totalPages) {
                    setPage(val);
                  } else {
                    setPageInput(String(page));
                  }
                }
              }}
              onBlur={() => {
                const val = parseInt(pageInput, 10);
                if (!isNaN(val) && val >= 1 && val <= totalPages) {
                  setPage(val);
                } else {
                  setPageInput(String(page));
                }
              }}
              className="w-12 text-center border border-gray-300 rounded-md px-1 py-1 text-gray-900 font-bold focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none bg-white shadow-2xs"
            />
            <span>/ <span className="font-bold text-gray-800">{totalPages || 1}</span></span>
          </div>

          <button
            disabled={page >= totalPages}
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            className="p-1.5 border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs"
            title="Trang tiếp theo"
          >
            <ChevronRight size={16} />
          </button>
          <button
            disabled={page >= totalPages}
            onClick={() => setPage(totalPages)}
            className="px-2.5 py-1 border border-gray-300 rounded-md text-xs font-medium hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs"
            title="Trang cuối cùng"
          >
            Cuối
          </button>
        </div>
      </div>

      {/* ASSIGN MODAL (Truliva Flow) */}
      {assignModal?.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 backdrop-blur-2xs transition-all duration-300 overscroll-contain">
          <div className={`bg-white rounded-xl shadow-2xl w-full overflow-hidden flex flex-col max-h-[92vh] transition-all duration-300 ease-in-out overscroll-contain ${
            isAssignModalWide ? 'max-w-5xl' : 'max-w-2xl'
          }`}>
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50 flex justify-between items-center">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h3 className="text-lg font-bold text-gray-900 flex items-center flex-wrap gap-2">
                  <span>Chi tiết & Phân bổ Yêu cầu {formatOrderId(assignModal.order.pancakeOrderId)}</span>
                  {(() => {
                    const o = assignModal.order;
                    if (o.orderSource && /shopee|lazada|tiktok|tiki/i.test(o.orderSource)) {
                      try {
                        const raw = typeof o.rawData === 'string' ? JSON.parse(o.rawData) : o.rawData;
                        const originalId = raw?.id;
                        if (originalId) {
                          return (
                            <span 
                              onClick={() => {
                                copyToClipboard(String(originalId));
                                alert(`Đã sao chép mã đơn gốc: ${originalId}`);
                              }}
                              className="text-xs font-normal text-gray-500 font-mono bg-gray-100 border border-gray-200 rounded px-2 py-0.5 cursor-pointer hover:text-blue-600 hover:bg-blue-50 transition-colors"
                              title="Click để sao chép mã đơn gốc từ POS"
                            >
                              Mã gốc: {originalId}
                            </span>
                          );
                        }
                      } catch (e) {}
                    }
                    return null;
                  })()}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsAssignModalExpanded(!isAssignModalExpanded)}
                  className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                  title={isAssignModalWide ? "Thu nhỏ cửa sổ" : "Mở rộng cửa sổ"}
                >
                  {isAssignModalWide ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
                </button>
                <button
                  onClick={() => { requestCloseAssignModal(); }}
                  className="text-gray-400 hover:text-gray-600 transition-colors p-1 hover:bg-gray-100 rounded-lg"
                >
                  <XCircle size={22} />
                </button>
              </div>
            </div>

            {assignModal.order.adminStatus === 'hoàn thành' && (
              <div className="mx-6 mt-4 p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-3 shadow-xs">
                <span className="text-xl leading-none">🏷️</span>
                <div className="text-xs text-emerald-950">
                  <p className="font-bold text-sm text-emerald-900 mb-0.5">Đơn hàng đã hoàn thành - Bổ sung KTV bán hàng</p>
                  <p className="text-emerald-800 leading-relaxed">
                    Đơn hàng đã được nghiệm thu hoàn thành. Bạn có thể chọn hoặc cập nhật <strong>KTV bán hàng</strong> để ghi nhận hoa hồng trong Quản lý lương. Trạng thái đơn, báo cáo nghiệm thu và tiền công thi công của KTV lắp đặt được giữ nguyên 100%.
                  </p>
                </div>
              </div>
            )}

            <div className="p-6 overflow-y-auto overflow-x-hidden flex-1 grid grid-cols-1 md:grid-cols-2 gap-6 overscroll-contain">
              {/* Cột trái: Phân loại */}
              <div className={`space-y-4 ${assignModal.order.adminStatus === 'hoàn thành' ? 'opacity-60 pointer-events-none select-none' : ''}`}>
                <h4 className="font-semibold text-gray-800 border-b pb-2 flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#1B3A6B]" />
                  <span>1. Phân loại Yêu cầu</span>
                </h4>

                <OrderClassificationSection
                  workType={workType}
                  onWorkTypeChange={setWorkType}
                  serviceType={serviceType}
                  onServiceTypeChange={setServiceType}
                  appointmentDate={appointmentDate}
                  onAppointmentDateChange={setAppointmentDate}
                  appointmentTime={appointmentTime}
                  onAppointmentTimeChange={setAppointmentTime}
                  todayStr={todayStr}
                  rescheduleReason={rescheduleReason}
                  onRescheduleReasonChange={setRescheduleReason}
                  assignPromoCode={assignPromoCode}
                  onAssignPromoCodeChange={setAssignPromoCode}
                  promosList={promosList}
                />

                {/* Giao diện thêm/chọn lại sản phẩm */}
                <div className="border-t pt-4 mt-4 space-y-2">
                  <label className="block text-sm font-semibold text-gray-800">Sản phẩm yêu cầu dịch vụ *</label>
                  
                  {/* List of tempItems */}
                  {tempItems.length > 0 ? (
                    <div className="border border-gray-200 rounded divide-y max-h-52 overflow-y-auto bg-gray-50 overscroll-contain">
                      {tempItems.map((item, idx) => {
                        const comboComps = getComboComponents(item.productName, item.sku);
                        return (
                          <div key={idx} className="p-2 text-xs flex flex-col gap-1 bg-white">
                            <div className="flex justify-between items-center">
                              <div className="font-semibold text-gray-800 truncate pr-2" title={item.productName}>
                                {item.productName} {item.sku ? `(${item.sku})` : ''}
                                {comboComps && (
                                  <span className="ml-1.5 px-1.5 py-0.5 bg-blue-100 text-blue-700 text-[10px] rounded font-bold">
                                    {(item.productName || '').toLowerCase().includes('w6412') ? 'Gói Giải pháp' : 'Combo'}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center space-x-2 shrink-0">
                                <input
                                  type="number"
                                  min={1}
                                  className="w-12 border rounded text-center py-0.5 text-xs outline-none focus:border-blue-500 bg-white text-gray-800 font-medium"
                                  value={item.quantity}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 10) || 1;
                                    const newItems = [...tempItems];
                                    newItems[idx].quantity = val;
                                    setTempItems(newItems);
                                  }}
                                />
                                <button
                                  type="button"
                                  className="text-red-500 hover:text-red-700 font-bold px-1"
                                  onClick={() => {
                                    setTempItems(tempItems.filter((_, i) => i !== idx));
                                  }}
                                >
                                  Xóa
                                </button>
                              </div>
                            </div>
                            {comboComps && (
                              <div className="text-[11px] text-blue-900 bg-blue-50/80 rounded p-1.5 border border-blue-200/70 leading-normal">
                                <div className="font-bold flex items-center gap-1 text-blue-800">
                                  <span>✨ Cấu thành từ {comboComps.length} thiết bị (Hệ thống đã tự động liên kết & trừ kho):</span>
                                </div>
                                <div className="mt-0.5 pl-2 space-y-0.5 text-blue-950 font-medium">
                                  {comboComps.map((c, ci) => (
                                    <div key={ci}>• <strong>{c.quantity * (item.quantity || 1)}x</strong> {c.name} {c.sku ? `(${c.sku})` : ''}</div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-xs text-gray-400 italic bg-gray-50 border border-dashed rounded p-3 text-center">
                      Đơn hàng chưa có sản phẩm. Chọn bên dưới để thêm.
                    </div>
                  )}

                  {/* Search and add product dropdown */}
                  <div className="w-full">
                    <ProductTreeSelect
                      categories={Array.from(new Set(productsStock.map(p => p.category).filter(Boolean))) as string[]}
                      products={productsStock}
                      selected={tempItems.map(item => {
                        const matched = productsStock.find(p => 
                          (item.sku && p.sku === item.sku) ||
                          p.name.toLowerCase() === item.productName.toLowerCase()
                        );
                        return `PROD:${matched ? matched.name : item.productName}`;
                      })}
                      selectedWarehouseId={selectedWarehouseId}
                      warehouses={warehouses}
                      placeholder="-- Chọn/thêm sản phẩm vào đơn --"
                      onOpenChange={setIsAssignProductSelectOpen}
                      onChange={(nextSelected) => {
                        const nextProductNames = nextSelected
                          .filter(id => id.startsWith('PROD:'))
                          .map(id => id.substring(5)); // Remove 'PROD:' prefix

                        // Kiểm tra xem sản phẩm thêm mới có bị trùng lặp với linh kiện của gói Combo đang có trong đơn hay không
                        const activeComboComps: string[] = [];
                        tempItems.forEach(it => {
                          const comps = getComboComponents(it.productName, it.sku);
                          if (comps) {
                            comps.forEach(c => {
                              activeComboComps.push(c.name.toLowerCase());
                              if (c.sku) activeComboComps.push(c.sku.toLowerCase());
                            });
                          }
                        });

                        // Filter out items that are no longer in selected products
                        let updatedItems = tempItems.filter(item => {
                          const matched = productsStock.find(p => 
                            (item.sku && p.sku === item.sku) ||
                            p.name.toLowerCase() === item.productName.toLowerCase()
                          );
                          const finalName = matched ? matched.name : item.productName;
                          return nextProductNames.includes(finalName);
                        });

                        // Add newly selected products
                        let duplicateBlockedName = '';
                        nextProductNames.forEach(name => {
                          const alreadyAdded = updatedItems.some(item => {
                            const matched = productsStock.find(p => 
                              (item.sku && p.sku === item.sku) ||
                              p.name.toLowerCase() === item.productName.toLowerCase()
                            );
                            const finalName = matched ? matched.name : item.productName;
                            return finalName === name;
                          });

                          if (!alreadyAdded) {
                            const prodData = productsStock.find(p => p.name === name);
                            const cleanName = name.toLowerCase();
                            const cleanSku = (prodData?.sku || '').toLowerCase();

                            // Nếu sản phẩm này là linh kiện nằm trong gói combo đã có
                            if (activeComboComps.includes(cleanName) || (cleanSku && activeComboComps.includes(cleanSku))) {
                              duplicateBlockedName = name;
                              return; // Bỏ qua không thêm để tránh nhân đôi
                            }

                            if (prodData) {
                              updatedItems.push({
                                productName: prodData.name,
                                sku: prodData.sku || '',
                                quantity: 1,
                                price: prodData.sellingPrice || 0,
                                discount: 0
                              });
                            }
                          }
                        });

                        if (duplicateBlockedName) {
                          alert(`Sản phẩm "${duplicateBlockedName}" đã nằm trong gói Giải pháp/Combo của đơn hàng này. Bạn không cần thêm lẻ để tránh bị nhân đôi số lượng máy và trừ sai kho.`);
                        }

                        setTempItems(updatedItems);
                      }}
                    />
                  </div>
                </div>

                {/* Phần 3: Kho xuất hàng & Đối chiếu tồn kho */}
                <div className="border-t pt-4 mt-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="font-semibold text-gray-800 flex items-center gap-1.5">
                      3. Kho hàng xuất vật tư
                    </h4>
                    <span className="text-[11px] text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200 font-medium">
                      Gợi ý theo KTV / POS (Tùy chọn đổi kho)
                    </span>
                  </div>
                  
                  <div className="relative">
                    <label className="block text-xs text-gray-500 mb-1">Chọn kho xuất hàng</label>
                    <div className="relative">
                      <input 
                        type="text"
                        placeholder="Gõ để tìm & chọn kho..."
                        className="w-full border rounded p-2 pr-8 text-sm outline-none focus:border-blue-500 bg-white text-gray-800 font-medium"
                        value={warehouseSearch}
                        onChange={(e) => {
                          const val = e.target.value;
                          setWarehouseSearch(val);
                          setShowWarehouseDropdown(true);
                          if (!val.trim()) {
                            setSelectedWarehouseId('');
                          } else {
                            const cleanInput = removeAccents(val).trim().toLowerCase();
                            const matched = warehouses.find(w => removeAccents(w.name).trim().toLowerCase() === cleanInput);
                            if (matched) {
                              setSelectedWarehouseId(String(matched.id));
                            }
                          }
                        }}
                        onFocus={() => {
                          setWarehouseSearch('');
                          setShowWarehouseDropdown(true);
                        }}
                        onBlur={() => {
                          if (warehouseBlurTimeoutRef.current) {
                            clearTimeout(warehouseBlurTimeoutRef.current);
                          }
                          warehouseBlurTimeoutRef.current = setTimeout(() => {
                            setShowWarehouseDropdown(false);
                            // Luôn ưu tiên khôi phục tên hiển thị theo kho đang được chọn
                            const currentId = selectedWarehouseIdRef.current;
                            if (currentId) {
                              const currentWh = warehousesRef.current.find(w => String(w.id) === String(currentId));
                              if (currentWh) {
                                setWarehouseSearch(currentWh.name);
                                return;
                              }
                            }
                            const searchVal = warehouseSearchRef.current.trim();
                            if (searchVal) {
                              const cleanInput = removeAccents(searchVal).toLowerCase();
                              const matched = warehousesRef.current.find(w => removeAccents(w.name).trim().toLowerCase() === cleanInput)
                                || warehousesRef.current.find(w => removeAccents(w.name).toLowerCase().includes(cleanInput));
                              if (matched) {
                                setSelectedWarehouseId(String(matched.id));
                                setWarehouseSearch(matched.name);
                              } else {
                                setWarehouseSearch('');
                                setSelectedWarehouseId('');
                              }
                            } else {
                              setWarehouseSearch('');
                              setSelectedWarehouseId('');
                            }
                          }, 200);
                        }}
                      />
                      <button
                        type="button"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-xs focus:outline-none"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          if (warehouseBlurTimeoutRef.current) {
                            clearTimeout(warehouseBlurTimeoutRef.current);
                            warehouseBlurTimeoutRef.current = null;
                          }
                          if (!showWarehouseDropdown) {
                            setWarehouseSearch('');
                          } else if (selectedWarehouseId) {
                            const currentWh = warehouses.find(w => String(w.id) === String(selectedWarehouseId));
                            setWarehouseSearch(currentWh ? currentWh.name : '');
                          }
                          setShowWarehouseDropdown(!showWarehouseDropdown);
                        }}
                      >
                        {showWarehouseDropdown ? '▲' : '▼'}
                      </button>
                    </div>

                    {/* Gợi ý khôi phục kho gốc nếu đã đổi sang kho khác */}
                    {(() => {
                      if (!posOriginalWarehouse || (!posOriginalWarehouse.name && !posOriginalWarehouse.id)) return null;
                      
                      const isCurrentDifferent = (posOriginalWarehouse.id && String(selectedWarehouseId) !== String(posOriginalWarehouse.id)) ||
                        (!posOriginalWarehouse.id && warehouseSearch !== posOriginalWarehouse.name);

                      if (isCurrentDifferent) {
                        const posWhName = posOriginalWarehouse.name || warehouses.find(w => String(w.id) === String(posOriginalWarehouse.id))?.name || 'Kho gốc POS';
                        return (
                          <div className="mt-2 flex items-center justify-between text-xs text-amber-900 bg-amber-50/90 px-3 py-2 rounded-xl border border-amber-200/80 shadow-xs animate-fade-in">
                            <span className="truncate flex items-center gap-1.5">
                              <span>📦</span>
                              <span>Kho gốc theo đơn POS: <strong>{posWhName}</strong></span>
                            </span>
                            <button
                              type="button"
                              className="text-blue-600 hover:text-blue-800 font-bold underline shrink-0 ml-3 cursor-pointer hover:bg-blue-50/80 px-2 py-0.5 rounded transition-colors"
                              onMouseDown={(e) => {
                                e.preventDefault(); // Ngăn trigger onBlur của input
                              }}
                              onClick={() => {
                                if (warehouseBlurTimeoutRef.current) {
                                  clearTimeout(warehouseBlurTimeoutRef.current);
                                  warehouseBlurTimeoutRef.current = null;
                                }
                                const targetId = posOriginalWarehouse.id ? String(posOriginalWarehouse.id) : '';
                                const matchedWh = targetId
                                  ? warehouses.find(w => String(w.id) === targetId)
                                  : warehouses.find(w => w.name === posOriginalWarehouse.name);
                                const targetName = matchedWh?.name || posOriginalWarehouse.name || '';

                                if (targetId || matchedWh?.id) {
                                  const finalId = targetId || String(matchedWh?.id);
                                  setSelectedWarehouseId(finalId);
                                  setWarehouseSearch(targetName);
                                } else {
                                  setWarehouseSearch(targetName);
                                }
                                setShowWarehouseDropdown(false);
                              }}
                            >
                              Chọn lại kho này
                            </button>
                          </div>
                        );
                      }
                      return null;
                    })()}

                    {/* Gợi ý đổi sang kho trực thuộc KTV (Không tự ý đổi, người dùng chủ động chọn) */}
                    {(() => {
                      const activeKtv = allKtvs.find(k => k.id === selectedKtv) || ktvs.find(k => k.id === selectedKtv);
                      if (!activeKtv || !activeKtv.warehouseId) return null;
                      
                      const ktvWhId = String(activeKtv.warehouseId);
                      if (String(selectedWarehouseId) === ktvWhId) return null;

                      const matchedWh = warehouses.find(w => String(w.id) === ktvWhId);
                      const ktvWhName = matchedWh?.name || 'Kho trực thuộc KTV';

                      return (
                        <div className="mt-2 flex items-center justify-between text-xs text-purple-900 bg-purple-50/90 px-3 py-2 rounded-xl border border-purple-200/80 shadow-xs animate-fade-in">
                          <span className="truncate flex items-center gap-1.5">
                            <span>🏬</span>
                            <span>KTV <strong>{activeKtv.fullName}</strong> có kho: <strong>{ktvWhName}</strong></span>
                          </span>
                          <button
                            type="button"
                            className="text-purple-700 hover:text-purple-900 font-bold underline shrink-0 ml-3 cursor-pointer hover:bg-purple-100/80 px-2 py-0.5 rounded transition-colors"
                            onMouseDown={(e) => {
                              e.preventDefault();
                            }}
                            onClick={() => {
                              if (warehouseBlurTimeoutRef.current) {
                                clearTimeout(warehouseBlurTimeoutRef.current);
                                warehouseBlurTimeoutRef.current = null;
                              }
                              setSelectedWarehouseId(ktvWhId);
                              setWarehouseSearch(ktvWhName);
                              setShowWarehouseDropdown(false);
                            }}
                          >
                            Đổi sang kho này
                          </button>
                        </div>
                      );
                    })()}

                    {showWarehouseDropdown && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => {
                          if (warehouseBlurTimeoutRef.current) {
                            clearTimeout(warehouseBlurTimeoutRef.current);
                            warehouseBlurTimeoutRef.current = null;
                          }
                          setShowWarehouseDropdown(false);
                          if (selectedWarehouseId) {
                            const currentWh = warehouses.find(w => String(w.id) === String(selectedWarehouseId));
                            setWarehouseSearch(currentWh ? currentWh.name : '');
                          }
                        }} />
                        
                        <div 
                          className="absolute left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-white border rounded shadow-lg z-20 divide-y divide-gray-100"
                          onMouseDown={(e) => e.preventDefault()}
                          onTouchStart={(e) => e.stopPropagation()}
                        >
                          {warehouses
                            .filter(w => !warehouseSearch.trim() || removeAccents(w.name).toLowerCase().includes(removeAccents(warehouseSearch).toLowerCase()))
                            .map(w => {
                              const isSelected = String(selectedWarehouseId) === String(w.id);
                              const isPosOrigin = (assignModal?.order?.warehouseId && String(assignModal.order.warehouseId) === String(w.id)) ||
                                                  (assignModal?.order?.warehouseInfo?.name && assignModal.order.warehouseInfo.name === w.name);
                              const matchedKtv = allKtvs.find(k => k.id === selectedKtv) || ktvs.find(k => k.id === selectedKtv);
                              const isKtvWarehouse = matchedKtv && String(matchedKtv.warehouseId) === String(w.id);

                              return (
                                <button
                                  key={w.id}
                                  type="button"
                                  className={`w-full text-left px-3 py-2.5 text-xs hover:bg-blue-50 transition-colors active:bg-blue-100 flex items-center justify-between ${
                                    isSelected ? 'bg-blue-50/70 font-semibold text-blue-700' : 'text-gray-700'
                                  }`}
                                  onPointerDown={(e) => {
                                    e.preventDefault();
                                    if (warehouseBlurTimeoutRef.current) {
                                      clearTimeout(warehouseBlurTimeoutRef.current);
                                      warehouseBlurTimeoutRef.current = null;
                                    }
                                    setSelectedWarehouseId(String(w.id));
                                    setWarehouseSearch(w.name);
                                    setShowWarehouseDropdown(false);
                                  }}
                                  onClick={() => {
                                    if (warehouseBlurTimeoutRef.current) {
                                      clearTimeout(warehouseBlurTimeoutRef.current);
                                      warehouseBlurTimeoutRef.current = null;
                                    }
                                    setSelectedWarehouseId(String(w.id));
                                    setWarehouseSearch(w.name);
                                    setShowWarehouseDropdown(false);
                                  }}
                                >
                                  <span className="truncate">{w.name}</span>
                                  <div className="flex items-center gap-1.5 shrink-0 ml-2">
                                    {isKtvWarehouse && (
                                      <span className="text-[10px] bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded font-normal">
                                        Kho KTV
                                      </span>
                                    )}
                                    {isPosOrigin && (
                                      <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-normal">
                                        Kho POS
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })}
                          {warehouses.filter(w => !warehouseSearch.trim() || removeAccents(w.name).toLowerCase().includes(removeAccents(warehouseSearch).toLowerCase())).length === 0 && (
                            <div className="p-3 text-xs text-gray-400 italic text-center">Không tìm thấy kho hàng nào</div>
                          )}
                        </div>
                      </>
                    )}
                  </div>

                {/* Danh sách đối chiếu tồn kho */}
                {selectedWarehouseId && (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-gray-600">Đối chiếu tồn kho tại trạm/kho:</label>
                    {loadingInventory ? (
                      <div className="text-xs text-gray-400 italic">Đang đối chiếu tồn kho...</div>
                    ) : tempItems && tempItems.length > 0 ? (
                      <div className="space-y-2 max-h-52 overflow-y-auto pr-1 overscroll-contain">
                        {tempItems.map((item: any, i: number) => {
                            const pName = item.productName || item.rawData?.variation_info?.name || item.rawData?.name || 'Sản phẩm';
                            const itemSku = item.sku || item.rawData?.sku || '';
                            const comboComps = getComboComponents(pName, itemSku, item);
                            const isInstallation = workType === 'Lắp đặt';

                            // Xác định xem đơn hàng gốc có chứa sản phẩm ban đầu hay không
                            let originallyHasProducts = false;
                            if (assignModal?.order?.rawData) {
                              try {
                                const raw = typeof assignModal.order.rawData === 'string'
                                  ? JSON.parse(assignModal.order.rawData)
                                  : assignModal.order.rawData;
                                const itemsList = raw.items || raw.order_items || [];
                                originallyHasProducts = Array.isArray(itemsList) && itemsList.length > 0;
                              } catch (e) {
                                originallyHasProducts = false;
                              }
                            }

                            // Nếu là gói Combo / Giải pháp: Đối chiếu chi tiết tồn kho từng thiết bị cấu thành
                            if (comboComps && comboComps.length > 0) {
                              return (
                                <div key={i} className="bg-blue-50/50 border border-blue-200 rounded p-2 text-xs space-y-1.5 shadow-2xs">
                                  <div className="font-bold text-blue-900 flex items-center justify-between">
                                    <span className="truncate max-w-[200px]" title={pName}>📦 {pName} (x{item.quantity || 1})</span>
                                    <span className="text-[10px] bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded font-semibold shrink-0">
                                      Tồn kho {comboComps.length} thiết bị:
                                    </span>
                                  </div>
                                  <div className="space-y-1 pl-1.5 border-l-2 border-blue-300">
                                    {comboComps.map((comp, cIdx) => {
                                      const requiredCompQty = comp.quantity * (item.quantity || 1);
                                      const stockProd = productsStock.find(p =>
                                        (comp.sku && p.sku === comp.sku) ||
                                        p.name.toLowerCase() === comp.name.toLowerCase() ||
                                        p.name.toLowerCase().includes(comp.name.toLowerCase())
                                      );
                                      const available = stockProd ? ((stockProd.stocks && stockProd.stocks[selectedWarehouseId]) ?? 0) : 0;
                                      const actual = stockProd ? ((stockProd.actualStocks && stockProd.actualStocks[selectedWarehouseId]) ?? 0) : 0;
                                      const isOutOfStock = available < requiredCompQty;
                                      const isLowStock = available >= requiredCompQty && available <= requiredCompQty + 1;

                                      let bgBadge = 'bg-emerald-100 text-emerald-800 border-emerald-200';
                                      let badgeText = 'Còn hàng';
                                      if (isInstallation || !originallyHasProducts) {
                                        bgBadge = 'bg-blue-100 text-blue-800 border-blue-200 font-medium';
                                        badgeText = 'Không trừ kho';
                                      } else if (available === 0) {
                                        bgBadge = 'bg-red-100 text-red-700 border-red-200';
                                        badgeText = 'HẾT HÀNG';
                                      } else if (isOutOfStock) {
                                        bgBadge = 'bg-red-100 text-red-700 border-red-200';
                                        badgeText = `Thiếu ${requiredCompQty - available}`;
                                      } else if (isLowStock) {
                                        bgBadge = 'bg-amber-100 text-amber-800 border-amber-200';
                                        badgeText = 'Sắp hết';
                                      }

                                      return (
                                        <div key={cIdx} className="flex justify-between items-center bg-white border border-gray-100 rounded px-2 py-1">
                                          <div className="flex-1 min-w-0 mr-2">
                                            <div className="font-medium text-gray-800 truncate" title={comp.name}>• {comp.name}</div>
                                            <div className="text-[10px] text-gray-500">Mã: {comp.sku || 'N/A'} | Cần: x{requiredCompQty}</div>
                                          </div>
                                          <div className="text-right shrink-0">
                                            <div className={`font-bold px-1.5 py-0.5 rounded border text-[11px] inline-block ${bgBadge}`}>
                                              Có thể bán: {available} ({badgeText})
                                            </div>
                                            <div className="text-[10px] text-gray-500">Tồn thực tế: {actual}</div>
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            }

                            // Tìm sản phẩm thông thường trong danh sách tồn kho
                            const stockProd = productsStock.find(p => 
                              (itemSku && p.sku === itemSku) || 
                              p.name.toLowerCase() === pName.toLowerCase() ||
                              (item.rawData?.variation_id && String(p.pancakeProductId) === String(item.rawData.variation_id))
                            );

                            const available = stockProd ? ((stockProd.stocks && stockProd.stocks[selectedWarehouseId]) ?? 0) : 0;
                            const actual = stockProd ? ((stockProd.actualStocks && stockProd.actualStocks[selectedWarehouseId]) ?? 0) : 0;
                            const requiredQty = item.quantity || 1;

                            const isOutOfStock = available === 0;
                            const isLowStock = available > 0 && available <= 2;

                            let bgClass = 'bg-green-50 border-green-100 text-green-800';
                            let statusText = 'Còn hàng';
                            if (isInstallation || !originallyHasProducts) {
                              bgClass = 'bg-blue-50 border-blue-100 text-blue-800 font-medium';
                              statusText = 'Không trừ kho';
                            } else if (isOutOfStock) {
                              bgClass = 'bg-red-50 border-red-200 text-red-700 font-medium';
                              statusText = 'HẾT HÀNG';
                            } else if (isLowStock) {
                              bgClass = 'bg-amber-50 border-amber-200 text-amber-700 font-medium';
                              statusText = 'Sắp hết';
                            }

                            return (
                              <div key={i} className={`p-2 rounded border text-xs flex justify-between items-center transition-colors ${bgClass}`}>
                                <div className="flex-1 min-w-0 mr-2">
                                  <div className="font-semibold truncate" title={pName}>{pName}</div>
                                  <div className="text-[10px] text-gray-500">Mã: {itemSku || 'N/A'} | Cần: x{requiredQty}</div>
                                </div>
                                <div className="text-right shrink-0">
                                  <div className="font-bold">Có thể bán: {available}</div>
                                  <div className="text-[10px] text-gray-500">Tồn thực tế: {actual}</div>
                                  <div className="text-[9px] uppercase font-bold tracking-wider mt-0.5">{statusText}</div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="text-xs text-gray-400 italic">Đơn hàng không có sản phẩm nào để đối chiếu</div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Cột phải: Phân bổ */}
              <div className="space-y-4 pb-28">
                <h4 className="font-semibold text-gray-800 border-b pb-2">2. Phân bổ Kỹ thuật viên</h4>

                <DispatchStationSelect
                  disabled={assignModal.order.adminStatus === 'hoàn thành'}
                  stations={stations}
                  selectedMainId={selectedMain}
                  onMainChange={(id) => {
                    setSelectedMain(id);
                    setSelectedTech('');
                    setSelectedKtv('');
                  }}
                  selectedTechId={selectedTech}
                  onTechChange={(id) => {
                    setSelectedTech(id);
                    setSelectedKtv('');
                  }}
                  ktvs={ktvs}
                  allKtvs={allKtvs}
                  selectedKtvId={selectedKtv}
                  onKtvChange={(ktvId) => {
                    setSelectedKtv(ktvId);
                  }}
                  suggestedMain={canSmartSuggest ? suggestedMain : null}
                  suggestedTech={canSmartSuggest ? suggestedTech : null}
                  suggestedKtv={canSmartSuggest ? suggestedKtv : null}
                  suggestedReasons={canSmartSuggest ? suggestedReasons : []}
                  suggestedConfidence={canSmartSuggest ? suggestedConfidence : undefined}
                  alternativeSuggestions={canSmartSuggest ? alternativeSuggestions : []}
                  loadingSuggestion={canSmartSuggest && loadingSmartSuggest}
                  onApplySuggestions={() => {
                    if (suggestedMain) setSelectedMain(suggestedMain.id);
                    if (suggestedTech) {
                      setSelectedTech(suggestedTech.id);
                      if (suggestedKtv) {
                        setKtvs(prev => prev.some(x => x.id === suggestedKtv.id) ? prev : [suggestedKtv, ...prev]);
                        setSelectedKtv(suggestedKtv.id);
                      }
                    }
                  }}
                  onApplyCandidate={(cand) => {
                    if (cand.mainStation) setSelectedMain(cand.mainStation.id);
                    if (cand.techStation) setSelectedTech(cand.techStation.id);
                    if (cand.ktv) {
                      setKtvs(prev => prev.some(x => x.id === cand.ktv.id) ? prev : [cand.ktv, ...prev]);
                      setSelectedKtv(cand.ktv.id);
                    }
                  }}
                >
                  {/* KTV Bán Hàng (Hưởng hoa hồng) */}
                  <div className="bg-emerald-50/50 p-3 rounded-xl border border-emerald-200/80 shadow-xs">
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-bold text-emerald-950 flex items-center gap-1.5">
                        <span>🏷️ Tên KTV bán hàng (Hưởng hoa hồng)</span>
                      </label>
                      <span className="text-[10px] text-emerald-700 bg-emerald-100/70 px-1.5 py-0.5 rounded-md font-medium">
                        Cố định • Không đổi khi sửa trạm/kho
                      </span>
                    </div>
                    <SalesKtvSelect
                      value={selectedSalesKtv}
                      onChange={(id) => {
                        setSelectedSalesKtv(id);
                        if (!id && assignModal?.order?.salesKtvId) {
                          setIsSalesKtvManuallyCleared(true);
                        } else {
                          setIsSalesKtvManuallyCleared(false);
                        }
                      }}
                      ktvs={allKtvs}
                    />
                  </div>
                </DispatchStationSelect>
              </div>
            </div>

            <div className={`px-6 py-4 border-t flex flex-wrap items-center justify-end gap-3 transition-colors ${
              isAssignFormDirty ? 'border-amber-300 bg-amber-50' : 'border-gray-200 bg-gray-50'
            }`}>
              {isAssignFormDirty && !isSubmittingAssign && (
                <div className="mr-auto flex items-center gap-2 text-[13px] font-medium text-amber-800">
                  <AlertTriangle size={16} className="text-amber-600 shrink-0" />
                  <span>
                    Bạn có thay đổi chưa lưu. Nhấn <strong>
                      {assignModal.order.adminStatus === 'hoàn thành' ? 'Cập nhật KTV bán hàng' : 'Lưu thông tin & Phân bổ'}
                    </strong> để áp dụng.
                  </span>
                </div>
              )}
              <button
                onClick={() => { requestCloseAssignModal(); }}
                disabled={isSubmittingAssign}
                className="px-4 py-2 bg-white border rounded text-gray-700 hover:bg-gray-100 disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                onClick={submitAssign}
                disabled={isSubmittingAssign}
                className={`px-5 py-2 rounded-xl text-sm font-semibold shadow-xs transition-all cursor-pointer text-white flex items-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed ${
                  assignModal.order.adminStatus === 'hoàn thành'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-blue-600 hover:bg-blue-700'
                } ${
                  isAssignFormDirty && !isSubmittingAssign
                    ? 'ring-4 ring-amber-300 ring-offset-1 animate-pulse hover:animate-none'
                    : ''
                }`}
              >
                {isSubmittingAssign && <Loader2 size={16} className="animate-spin" />}
                <span>
                  {isSubmittingAssign
                    ? 'Đang lưu...'
                    : assignModal.order.adminStatus === 'hoàn thành'
                      ? 'Cập nhật KTV bán hàng'
                      : 'Lưu thông tin & Phân bổ'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CANCEL MODAL */}
      {cancelModal?.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 overscroll-contain">
          <div className="bg-white rounded-lg p-6 w-[400px] overscroll-contain">
            <h3 className="text-lg font-bold text-red-600 mb-4">Hủy yêu cầu dịch vụ</h3>
            <label className="block text-sm mb-2 text-gray-700">Lý do hủy (bắt buộc)</label>
            <textarea className="w-full border p-2 rounded mb-4 outline-none focus:border-red-500" rows={3} value={cancelReason} onChange={e => setCancelReason(e.target.value)} placeholder="Nhập lý do..."></textarea>
            <div className="flex justify-end gap-2">
              <button onClick={() => setCancelModal(null)} className="px-4 py-2 border rounded">Đóng</button>
              <button onClick={submitCancel} disabled={!cancelReason.trim()} className="px-4 py-2 bg-red-600 text-white rounded disabled:opacity-50">Xác nhận hủy</button>
            </div>
          </div>
        </div>
      )}

      {/* PANCAKE SYNC WARNING MODAL */}
      {syncWarningModal?.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl p-6 w-[450px] shadow-2xl border border-amber-100 animate-scale-up">
            <div className="flex items-center gap-3 text-amber-600 mb-4">
              <div className="p-2 bg-amber-50 rounded-full">
                <AlertTriangle size={24} />
              </div>
              <h3 className="text-lg font-bold text-gray-900">Không thể đồng bộ trạng thái</h3>
            </div>
            
            <p className="text-sm text-gray-600 mb-6 leading-relaxed">
              {syncWarningModal.message}
            </p>
            
            <div className="flex flex-col gap-2">
              {syncWarningModal.orderLink ? (
                <a
                  href={syncWarningModal.orderLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-semibold text-sm transition-colors shadow-sm"
                >
                  <ExternalLink size={16} />
                  <span>Mở đơn trên Pancake POS để khôi phục</span>
                </a>
              ) : (
                <div className="text-xs text-gray-500 text-center py-2 bg-gray-50 rounded-lg border border-dashed">
                  Không có link trực tiếp. Vui lòng khôi phục đơn hàng {syncWarningModal.pancakeOrderId ? `#${syncWarningModal.pancakeOrderId}` : ''} thủ công trên Pancake POS.
                </div>
              )}
              <button
                onClick={() => setSyncWarningModal(null)}
                className="px-4 py-2.5 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-xl font-semibold text-sm transition-colors mt-1"
              >
                Đóng thông báo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOG MODAL */}
      {auditModal?.isOpen && (
        <OrderAuditTimeline
          logs={auditLogs}
          loading={loadingAudit}
          stations={stations}
          allKtvs={allKtvs}
          orderLabel={(() => { const o = orders.find((x: any) => x.id === auditModal.orderId); return o ? formatOrderId(o.pancakeOrderId) : undefined; })()}
          onClose={() => setAuditModal(null)}
        />
      )}

      {/* CREATE MANUAL ORDER MODAL */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 backdrop-blur-2xs transition-all duration-300 overscroll-contain">
          <div className={`bg-white rounded-xl shadow-2xl w-full overflow-hidden flex flex-col max-h-[92vh] transition-all duration-300 ease-in-out overscroll-contain ${
            isCreateModalWide ? 'max-w-5xl' : 'max-w-2xl'
          }`}>
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50 flex justify-between items-center">
              <div className="flex items-center gap-2.5">
                <h3 className="text-lg font-bold text-gray-900">{editingOrderId ? 'Cập nhật ca dịch vụ độc lập' : 'Tạo ca dịch vụ độc lập'}</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsManualCreateModalExpanded(!isManualCreateModalExpanded)}
                  className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                  title={isCreateModalWide ? "Thu nhỏ cửa sổ" : "Mở rộng cửa sổ"}
                >
                  {isCreateModalWide ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
                </button>
                <button 
                  onClick={() => { 
                    setShowCreateModal(false); 
                    setEditingOrderId(null); 
                    setIsCreateProductSelectOpen(false); 
                    setIsManualCreateModalExpanded(false); 
                    setCustomerSuggestions([]);
                    setShowCustomerSuggestions(false);
                    setCustomerSearching(false);
                  }} 
                  className="text-gray-400 hover:text-gray-600 transition-colors p-1 hover:bg-gray-100 rounded-lg"
                >
                  <XCircle size={22} />
                </button>
              </div>
            </div>

            <div className="p-6 overflow-y-auto overflow-x-hidden flex-1 grid grid-cols-1 md:grid-cols-2 gap-6 overscroll-contain">
              {/* Cột trái: Khách hàng */}
              <div className="space-y-4">
                <h4 className="font-semibold text-gray-800 border-b pb-2">1. Thông tin Khách hàng</h4>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Tên khách hàng *</label>
                  <input
                    type="text"
                    required
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white"
                    placeholder="Nhập tên khách hàng..."
                    value={newOrderForm.customerName}
                    onChange={e => setNewOrderForm(prev => ({ ...prev, customerName: e.target.value }))}
                  />
                </div>

                <div className="relative" ref={phoneSuggestionRef}>
                  <label className="block text-sm text-gray-600 mb-1">Số điện thoại *</label>
                  <div className="relative">
                    <input
                      type="text"
                      required
                      maxLength={15}
                      className={`w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white ${
                        newOrderForm.customerPhone && !/^0\d{9}$/.test(newOrderForm.customerPhone)
                          ? 'border-amber-300 bg-amber-50/20'
                          : 'border-gray-300'
                      }`}
                      placeholder="Nhập 10 số (bắt đầu bằng 0)..."
                      value={newOrderForm.customerPhone}
                      onChange={e => {
                        const digits = formatPhoneInput(e.target.value);
                        setNewOrderForm(prev => ({ ...prev, customerPhone: digits }));
                        if (!/^0\d{9}$/.test(digits)) {
                          setCustomerSuggestions([]);
                          setShowCustomerSuggestions(false);
                        }
                      }}
                      onFocus={() => {
                        if (/^0\d{9}$/.test(newOrderForm.customerPhone) && customerSuggestions.length > 0) {
                          setShowCustomerSuggestions(true);
                        }
                      }}
                    />
                    {customerSearching && (
                      <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                        <Loader2 size={16} className="animate-spin text-blue-500" />
                      </div>
                    )}
                  </div>
                  {newOrderForm.customerPhone && newOrderForm.customerPhone.length > 0 && newOrderForm.customerPhone.length < 10 && (
                    <p className="text-xs text-amber-500 mt-0.5">Cần nhập đủ 10 số ({newOrderForm.customerPhone.length}/10)</p>
                  )}
                  {newOrderForm.customerPhone && newOrderForm.customerPhone.length === 10 && !/^0\d{9}$/.test(newOrderForm.customerPhone) && (
                    <p className="text-xs text-red-500 mt-0.5">SĐT phải bắt đầu bằng số 0</p>
                  )}
                  {showCustomerSuggestions && customerSuggestions.length > 0 && (
                    <div className="absolute left-0 right-0 z-50 mt-1 bg-white border border-gray-200 rounded-xl shadow-xl max-h-60 overflow-y-auto">
                      <div className="px-3 py-1.5 bg-gray-50 border-b border-gray-200 text-[11px] text-gray-500 font-semibold uppercase">
                        Gợi ý từ lịch sử ({customerSuggestions.length})
                      </div>
                      {customerSuggestions.map((cust, idx) => (
                        <div
                          key={`${cust.type || 'c'}-${cust.id || idx}`}
                          onClick={() => handleSelectCustomer(cust)}
                          className="px-3 py-2.5 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-b-0 flex items-center gap-2.5 transition-colors"
                        >
                          <div className="shrink-0">
                            {cust.type === 'customer' && <User size={16} className="text-blue-600" />}
                            {cust.type === 'order' && <ShoppingBag size={16} className="text-purple-600" />}
                            {cust.type === 'serial' && <span className="text-xs font-mono font-bold text-emerald-600 px-1 py-0.5 bg-emerald-50 rounded">SN</span>}
                            {!cust.type && <User size={16} className="text-blue-600" />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium text-gray-800 truncate">{cust.fullName}</div>
                            <div className="text-xs text-gray-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                              <span>{cust.phoneNumber}</span>
                              {cust.provinceName && <span>• 📍 {cust.provinceName}</span>}
                              {cust.productName && <span className="text-blue-600 font-medium truncate">• 📦 {cust.productName}</span>}
                              {cust.serialNumber && <span className="text-emerald-600 font-mono font-medium truncate">• 🏷️ {cust.serialNumber}</span>}
                            </div>
                            {(cust.fullAddress || cust.address) && (
                              <div className="text-[11px] text-gray-400 truncate mt-0.5">
                                ĐC: {cust.fullAddress || cust.address}
                              </div>
                            )}
                          </div>
                          {cust.type && (
                            <span className={`text-[10px] px-2 py-0.5 rounded font-semibold shrink-0 ${
                              cust.type === 'customer' ? 'bg-blue-100 text-blue-700' :
                              cust.type === 'order' ? 'bg-purple-100 text-purple-700' : 'bg-emerald-100 text-emerald-700'
                            }`}>
                              {cust.type === 'customer' ? 'KH' : cust.type === 'order' ? 'ĐH' : 'Serial'}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Địa chỉ chi tiết *</label>
                  <input
                    type="text"
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white"
                    placeholder="Số nhà, tên đường, phường/xã, quận/huyện..."
                    value={newOrderForm.address}
                    onChange={e => setNewOrderForm(prev => ({ ...prev, address: e.target.value }))}
                  />
                </div>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Tỉnh / Thành phố *</label>
                  <ProvinceSelect
                    value={newOrderForm.province}
                    onChange={prov => setNewOrderForm(prev => ({ ...prev, province: prov }))}
                    placeholder="Chọn hoặc gõ tỉnh thành..."
                    required
                  />
                </div>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Ghi chú *</label>
                  <textarea
                    rows={4}
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500"
                    placeholder="Ghi chú về ca dịch vụ..."
                    value={newOrderForm.note}
                    onChange={e => setNewOrderForm(prev => ({ ...prev, note: e.target.value }))}
                  ></textarea>
                </div>
              </div>

              {/* Cột phải: Công việc & Sản phẩm */}
              <div className="space-y-4">
                <h4 className="font-semibold text-gray-800 border-b pb-2">2. Chi tiết Công việc</h4>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Loại công việc *</label>
                  <select
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white"
                    value={newOrderForm.workType}
                    onChange={e => {
                      const wt = e.target.value;
                      setNewOrderForm(prev => ({
                        ...prev,
                        workType: wt,
                        serviceType: ['Giao hàng và Lắp đặt', 'Lắp đặt', 'Giao hàng', 'Thay lọc'].includes(wt)
                          ? 'Công việc đã bao gồm dịch vụ'
                          : ''
                      }));
                    }}
                  >
                    <option value="">-- Chọn loại --</option>
                    <option value="Giao hàng và Lắp đặt">Giao hàng và Lắp đặt</option>
                    <option value="Lắp đặt">Lắp đặt</option>
                    <option value="Giao hàng">Giao hàng</option>
                    <option value="Thay lọc">Thay lọc</option>
                    <option value="Bảo hành">Bảo hành</option>
                    <option value="Sửa chữa">Sửa chữa</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Loại dịch vụ chi tiết *</label>
                  {['Giao hàng và Lắp đặt', 'Lắp đặt', 'Giao hàng', 'Thay lọc'].includes(newOrderForm.workType) ? (
                    <input
                      type="text"
                      className="w-full border rounded p-2 text-sm outline-none bg-gray-50 text-gray-500"
                      value="Công việc đã bao gồm dịch vụ"
                      readOnly
                    />
                  ) : (newOrderForm.workType === 'Bảo hành' || newOrderForm.workType === 'Sửa chữa') ? (
                    <div className="relative">
                      <input
                        type="text"
                        className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white"
                        placeholder="Gõ để tìm kiếm & chọn dịch vụ..."
                        value={newOrderForm.serviceType}
                        onChange={e => setNewOrderForm(prev => ({ ...prev, serviceType: e.target.value }))}
                        onFocus={() => setShowCreateServiceDropdown(true)}
                        onBlur={() => setTimeout(() => setShowCreateServiceDropdown(false), 200)}
                      />
                      <div className="absolute right-2 top-2.5 text-gray-400 pointer-events-none">
                        <Search size={16} />
                      </div>
                      {showCreateServiceDropdown && (
                        <div className="absolute left-0 right-0 z-50 mt-1 bg-white border border-gray-200 rounded-md shadow-lg max-h-60 overflow-y-auto">
                          {(() => {
                            const options = newOrderForm.workType === 'Bảo hành'
                              ? Object.values(WARRANTY_SERVICE_GROUPS).flat()
                              : Object.values(REPAIR_SERVICE_GROUPS).flat();
                            const query = removeAccents(newOrderForm.serviceType || '');
                            const filteredOptions = options.filter(opt =>
                              removeAccents(opt).includes(query)
                            );

                            if (filteredOptions.length === 0) {
                              return <div className="px-3 py-2 text-sm text-gray-400 italic">Không tìm thấy dịch vụ nào</div>;
                            }

                            const groups = newOrderForm.workType === 'Bảo hành' ? WARRANTY_SERVICE_GROUPS : REPAIR_SERVICE_GROUPS;
                            return Object.entries(groups).map(([groupName, services]) => {
                              const matchingServices = services.filter(s => filteredOptions.includes(s));
                              if (matchingServices.length === 0) return null;
                              return (
                                <div key={groupName} className="border-b border-gray-100 last:border-0">
                                  <div className="px-3 py-1 text-xs font-semibold text-gray-500 bg-gray-50">
                                    {groupName}
                                  </div>
                                  <div className="divide-y divide-gray-50">
                                    {matchingServices.map(s => (
                                      <button
                                        key={s}
                                        type="button"
                                        className="w-full text-left px-3 py-2 text-sm text-gray-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
                                        onClick={() => {
                                          setNewOrderForm(prev => ({ ...prev, serviceType: s }));
                                          setShowCreateServiceDropdown(false);
                                        }}
                                      >
                                        {s}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              );
                            });
                          })()}
                        </div>
                      )}
                    </div>
                  ) : (
                    <input
                      type="text"
                      className="w-full border rounded p-2 text-sm outline-none bg-gray-100 text-gray-400 cursor-not-allowed"
                      value="Vui lòng chọn loại công việc trước"
                      disabled
                    />
                  )}
                </div>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Thời gian hẹn khách *</label>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <input
                        type="date"
                        className={`w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white ${
                          newOrderForm.appointmentDate && newOrderForm.appointmentDate < todayVnStr && (!editingOrderId || newOrderForm.appointmentDate !== originalAppointmentDate)
                            ? 'border-red-500 bg-red-50'
                            : ''
                        }`}
                        value={newOrderForm.appointmentDate}
                        min={editingOrderId && originalAppointmentDate && originalAppointmentDate < todayVnStr ? originalAppointmentDate : todayVnStr}
                        onChange={e => setNewOrderForm(prev => ({ ...prev, appointmentDate: e.target.value }))}
                      />
                      {newOrderForm.appointmentDate && newOrderForm.appointmentDate < todayVnStr && (!editingOrderId || newOrderForm.appointmentDate !== originalAppointmentDate) && (
                        <p className="text-xs text-red-500 mt-1 font-medium">
                          ⚠️ Ngày hẹn không được ở trong quá khứ.
                        </p>
                      )}
                    </div>
                    <div>
                      <input
                        type="time"
                        className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white"
                        value={newOrderForm.appointmentTime}
                        onChange={e => setNewOrderForm(prev => ({ ...prev, appointmentTime: e.target.value }))}
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Số tiền cần thu (VNĐ)</label>
                  <input
                    type="number"
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white font-medium"
                    placeholder="Ví dụ: 50000"
                    value={newOrderForm.moneyToCollect === 0 ? '' : newOrderForm.moneyToCollect}
                    onChange={e => setNewOrderForm(prev => ({ ...prev, moneyToCollect: parseInt(e.target.value, 10) || 0 }))}
                  />
                </div>

                <div>
                  <label className="block text-sm text-gray-600 mb-1">Chương trình khuyến mãi bảo hành (Mã khuyến mãi)</label>
                  <select
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white font-medium cursor-pointer"
                    value={newOrderForm.promoCode}
                    onChange={e => setNewOrderForm(prev => ({ ...prev, promoCode: e.target.value }))}
                  >
                    <option value="">Không áp dụng</option>
                    {promosList.filter(p => !p.isLocked).map(p => (
                      <option key={p.id} value={p.code}>
                        {p.code} (+{p.promoMonths} tháng bảo hành)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="border-t pt-4 space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="block text-sm font-semibold text-gray-800">Sản phẩm đi kèm *</label>
                    <button
                      type="button"
                      onClick={handleSyncPosProducts}
                      disabled={syncingPosProducts}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-800 flex items-center gap-1 bg-blue-50 hover:bg-blue-100 px-2.5 py-1 rounded-md transition-all border border-blue-200 shadow-2xs cursor-pointer"
                      title="Bấm để đồng bộ ngay lập tức các sản phẩm vừa mở trên POS"
                    >
                      <RefreshCw size={13} className={syncingPosProducts ? "animate-spin" : ""} />
                      <span>{syncingPosProducts ? "Đang đồng bộ..." : "Đồng bộ từ POS"}</span>
                    </button>
                  </div>

                  {newOrderForm.items.length > 0 ? (
                    <div className="border border-gray-200 rounded divide-y max-h-52 overflow-y-auto bg-gray-50">
                      {newOrderForm.items.map((item, idx) => {
                        const comboComps = getComboComponents(item.productName, item.sku);
                        return (
                          <div key={idx} className="p-2 text-xs flex flex-col gap-1 bg-white">
                            <div className="flex justify-between items-center">
                              <div className="font-semibold text-gray-800 truncate pr-2" title={item.productName}>
                                {item.productName} {item.sku ? `(${item.sku})` : ''}
                                {comboComps && (
                                  <span className="ml-1.5 px-1.5 py-0.5 bg-blue-100 text-blue-700 text-[10px] rounded font-bold">
                                    {(item.productName || '').toLowerCase().includes('w6412') ? 'Gói Giải pháp' : 'Combo'}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center space-x-2 shrink-0">
                                <input
                                  type="number"
                                  min={1}
                                  className="w-12 border rounded text-center py-0.5 text-xs outline-none focus:border-blue-500 bg-white text-gray-800 font-medium"
                                  value={item.quantity}
                                  onChange={(e) => {
                                    const val = parseInt(e.target.value, 10) || 1;
                                    setNewOrderForm(prev => {
                                      const newItems = [...prev.items];
                                      newItems[idx].quantity = val;
                                      return { ...prev, items: newItems };
                                    });
                                  }}
                                />
                                <button
                                  type="button"
                                  className="text-red-500 hover:text-red-700 font-bold px-1"
                                  onClick={() => {
                                    setNewOrderForm(prev => ({
                                      ...prev,
                                      items: prev.items.filter((_, i) => i !== idx)
                                    }));
                                  }}
                                >
                                  Xóa
                                </button>
                              </div>
                            </div>
                            {comboComps && (
                              <div className="text-[11px] text-blue-900 bg-blue-50/80 rounded p-1.5 border border-blue-200/70 leading-normal">
                                <div className="font-bold flex items-center gap-1 text-blue-800">
                                  <span>✨ Cấu thành từ {comboComps.length} thiết bị (Tự động liên kết & trừ kho):</span>
                                </div>
                                <div className="mt-0.5 pl-2 space-y-0.5 text-blue-950 font-medium">
                                  {comboComps.map((c, ci) => (
                                    <div key={ci}>• <strong>{c.quantity * (item.quantity || 1)}x</strong> {c.name} {c.sku ? `(${c.sku})` : ''}</div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-xs text-gray-400 italic bg-gray-50 border border-dashed rounded p-3 text-center">
                      Chưa chọn sản phẩm nào. Chọn bên dưới để thêm.
                    </div>
                  )}

                  <div className="w-full">
                    <ProductTreeSelect
                      categories={Array.from(new Set(productsStock.map(p => p.category).filter(Boolean))) as string[]}
                      products={productsStock}
                      selected={newOrderForm.items.map(item => `PROD:${item.productName}`)}
                      selectedWarehouseId={selectedWarehouseId}
                      warehouses={warehouses}
                      placeholder="-- Chọn sản phẩm --"
                      onOpenChange={setIsCreateProductSelectOpen}
                      onChange={(nextSelected) => {
                        const nextProductNames = nextSelected
                          .filter(id => id.startsWith('PROD:'))
                          .map(id => id.substring(5));

                        // Kiểm tra xem sản phẩm thêm mới có bị trùng lặp với linh kiện của gói Combo đang có hay không
                        const activeComboComps: string[] = [];
                        newOrderForm.items.forEach(it => {
                          const comps = getComboComponents(it.productName, it.sku);
                          if (comps) {
                            comps.forEach(c => {
                              activeComboComps.push(c.name.toLowerCase());
                              if (c.sku) activeComboComps.push(c.sku.toLowerCase());
                            });
                          }
                        });

                        setNewOrderForm(prev => {
                          let updatedItems = prev.items.filter(item =>
                            nextProductNames.includes(item.productName)
                          );

                          let duplicateBlockedName = '';
                          nextProductNames.forEach(name => {
                            const alreadyAdded = updatedItems.some(item => item.productName === name);
                            if (!alreadyAdded) {
                              const prodData = productsStock.find(p => p.name === name);
                              const cleanName = name.toLowerCase();
                              const cleanSku = (prodData?.sku || '').toLowerCase();

                              if (activeComboComps.includes(cleanName) || (cleanSku && activeComboComps.includes(cleanSku))) {
                                duplicateBlockedName = name;
                                return;
                              }

                              if (prodData) {
                                updatedItems.push({
                                  productName: name,
                                  sku: prodData.sku || '',
                                  quantity: 1,
                                  price: prodData.sellingPrice || 0
                                });
                              }
                            }
                          });

                          if (duplicateBlockedName) {
                            alert(`Sản phẩm "${duplicateBlockedName}" đã nằm trong gói Giải pháp/Combo của đơn hàng này. Bạn không cần thêm lẻ để tránh bị nhân đôi số lượng máy và trừ sai kho.`);
                          }

                          return { ...prev, items: updatedItems };
                        });
                      }}
                    />
                  </div>
                </div>

              </div>
            </div>

            <div className="px-6 py-4 border-t border-gray-200 bg-gray-50 flex justify-end gap-3">
              <button 
                onClick={() => { 
                  setShowCreateModal(false); 
                  setEditingOrderId(null); 
                  setIsCreateProductSelectOpen(false); 
                  setIsManualCreateModalExpanded(false); 
                  setCustomerSuggestions([]);
                  setShowCustomerSuggestions(false);
                  setCustomerSearching(false);
                }} 
                className="px-4 py-2 bg-white border rounded text-gray-700 hover:bg-gray-100 text-sm font-semibold transition-colors"
              >
                Hủy
              </button>
              <button onClick={submitCreateManualOrder} className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 text-sm font-semibold shadow-sm transition-colors">{editingOrderId ? 'Cập nhật' : 'Tạo ca dịch vụ'}</button>
            </div>
          </div>
        </div>
      )}

      {/* BULK ACTION BAR */}
      {selectedOrderIds.length > 0 && (currentUser?.role === 'ADMIN' || currentUser?.role === 'DEV' || currentUser?.role === 'COORDINATOR') && (
        <div className="fixed bottom-6 left-1/2 transform -translate-x-1/2 z-40 bg-slate-900/90 backdrop-blur-md text-white px-6 py-3.5 rounded-full shadow-2xl flex items-center gap-6 border border-slate-700/50 transition-all duration-300 animate-slide-up">
          <span className="text-sm font-semibold text-slate-200">
            Đã chọn <strong className="text-blue-400 text-base">{selectedOrderIds.length}</strong> đơn hàng
          </span>
          <div className="h-4 w-px bg-slate-700" />
          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                setBulkMainStationId('');
                setBulkTechStationId('');
                setBulkAssignedKtvId('');
                setBulkAppointmentDate('');
                setBulkAppointmentTime('08:30');
                setBulkRescheduleReason('');
                setBulkWarehouseId('');
                setBulkWarehouseSearch('');
                setBulkWorkType('');
                setBulkServiceType('');
                
                if (warehouses.length === 0) {
                  fetchApi('/inventory/stock')
                    .then(invData => {
                      const whs = invData.warehouses || [];
                      const prods = invData.products || [];
                      setWarehouses(whs);
                      setProductsStock(prods);
                    })
                    .catch(console.error);
                }

                setIsBulkAssignOpen(true);
              }}
              className="bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-bold px-4 py-2 rounded-full transition-all flex items-center gap-1.5 shadow-md shadow-blue-900/30"
            >
              <Users size={14} />
              <span>Phân bổ hàng loạt</span>
            </button>
            <button
              onClick={async () => {
                const confirmed = window.confirm(`Bạn có chắc chắn muốn HỦY ${selectedOrderIds.length} đơn hàng đã chọn?\n\nHành động này sẽ:\n- Chuyển trạng thái tất cả đơn sang \"hủy đơn\"\n- Xóa các báo cáo kỹ thuật liên quan\n- Hoàn trả tồn kho\n\nThao tác này KHÔNG THỂ hoàn tác tự động.`);
                if (!confirmed) return;
                try {
                  setLoading(true);
                  const res = await bulkCancelOrders(selectedOrderIds);
                  alert(res.message);
                  setSelectedOrderIds([]);
                  fetchOrdersData();
                } catch (err: any) {
                  alert(err.message || 'Lỗi hủy đơn hàng loạt');
                } finally {
                  setLoading(false);
                }
              }}
              className="bg-red-600 hover:bg-red-500 active:bg-red-700 text-white text-xs font-bold px-4 py-2 rounded-full transition-all flex items-center gap-1.5 shadow-md shadow-red-900/30"
            >
              <Trash2 size={14} />
              <span>Hủy đơn hàng loạt</span>
            </button>
            <button
              onClick={() => setSelectedOrderIds([])}
              className="bg-slate-800 hover:bg-slate-700 active:bg-slate-900 text-slate-300 hover:text-white text-xs font-medium px-4 py-2 rounded-full transition-all"
            >
              Bỏ chọn
            </button>
          </div>
        </div>
      )}

      {/* BULK ASSIGN MODAL */}
      {isBulkAssignOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs overscroll-contain">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh] animate-scale-up overscroll-contain">
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50 flex justify-between items-center">
              <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                <Users className="text-blue-600" size={20} />
                <span>Phân bổ hàng loạt ({selectedOrderIds.length} đơn)</span>
              </h3>
              <button onClick={() => setIsBulkAssignOpen(false)} className="text-gray-400 hover:text-gray-600 transition-colors">
                <XCircle size={24} />
              </button>
            </div>

            <div className="px-6 pt-6 pb-48 overflow-auto flex-1 space-y-4 text-gray-800 overscroll-contain">
               <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-800 leading-relaxed">
                📌 <b>Lưu ý:</b> Chỉ những trường được chọn giá trị mới được cập nhật hàng loạt cho các đơn hàng đã chọn. 
                Tất cả các trường (Loại công việc, Loại dịch vụ chi tiết, Trạm chính, Trạm kỹ thuật, KTV, Giờ hẹn và Kho xuất hàng) đều là không bắt buộc (bỏ trống sẽ giữ nguyên giá trị cũ của từng đơn).
              </div>

              {/* Loại công việc */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Loại công việc</label>
                <select 
                  className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 bg-white"
                  value={bulkWorkType} 
                  onChange={e => {
                    const wt = e.target.value;
                    setBulkWorkType(wt);
                    const noServiceTypes = ['Giao hàng và Lắp đặt', 'Lắp đặt', 'Giao hàng', 'Thay lọc'];
                    if (noServiceTypes.includes(wt)) {
                      setBulkServiceType('Công việc đã bao gồm dịch vụ');
                    } else {
                      setBulkServiceType('');
                    }
                  }}
                >
                  <option value="">-- Giữ nguyên loại công việc cũ (Không thay đổi) --</option>
                  <option value="Giao hàng và Lắp đặt">Giao hàng và Lắp đặt</option>
                  <option value="Lắp đặt">Lắp đặt</option>
                  <option value="Giao hàng">Giao hàng</option>
                  <option value="Thay lọc">Thay lọc</option>
                  <option value="Bảo hành">Bảo hành</option>
                  <option value="Sửa chữa">Sửa chữa</option>
                </select>
              </div>

              {/* Loại dịch vụ chi tiết */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Loại dịch vụ chi tiết</label>
                {['Giao hàng và Lắp đặt', 'Lắp đặt', 'Giao hàng', 'Thay lọc'].includes(bulkWorkType) ? (
                  <input type="text" className="w-full border rounded p-2 text-sm outline-none bg-gray-50 text-gray-500" value="Công việc đã bao gồm dịch vụ" readOnly />
                ) : (bulkWorkType === 'Bảo hành' || bulkWorkType === 'Sửa chữa') ? (
                  <div className="relative">
                    <input 
                      type="text"
                      className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 text-gray-800 bg-white"
                      placeholder="Gõ để tìm kiếm & chọn dịch vụ..."
                      value={bulkServiceType}
                      onChange={e => setBulkServiceType(e.target.value)}
                      onFocus={() => setShowBulkServiceDropdown(true)}
                      onBlur={() => setTimeout(() => setShowBulkServiceDropdown(false), 200)}
                    />
                    <div className="absolute right-2 top-2.5 text-gray-400 pointer-events-none">
                      <Search size={16} />
                    </div>
                    {showBulkServiceDropdown && (
                      <div className="absolute left-0 right-0 z-50 mt-1 bg-white border border-gray-200 rounded-md shadow-lg max-h-60 overflow-y-auto text-left">
                        {(() => {
                          const options = bulkWorkType === 'Bảo hành' 
                            ? Object.values(WARRANTY_SERVICE_GROUPS).flat() 
                            : Object.values(REPAIR_SERVICE_GROUPS).flat();
                          const query = removeAccents(bulkServiceType || '');
                          const filteredOptions = options.filter(opt => 
                            removeAccents(opt).includes(query)
                          );

                          if (filteredOptions.length === 0) {
                            return <div className="px-3 py-2 text-sm text-gray-400 italic">Không tìm thấy dịch vụ nào</div>;
                          }

                          const groups = bulkWorkType === 'Bảo hành' ? WARRANTY_SERVICE_GROUPS : REPAIR_SERVICE_GROUPS;
                          return Object.entries(groups).map(([groupName, services]) => {
                            const matchingServices = services.filter(s => filteredOptions.includes(s));
                            if (matchingServices.length === 0) return null;
                            return (
                              <div key={groupName} className="border-b border-gray-100 last:border-0">
                                <div className="px-3 py-1 text-xs font-semibold text-gray-500 bg-gray-50">
                                  {groupName}
                                </div>
                                <div className="divide-y divide-gray-50">
                                  {matchingServices.map(s => (
                                    <button
                                      key={s}
                                      type="button"
                                      className="w-full text-left px-3 py-2 text-sm text-gray-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
                                      onClick={() => {
                                        setBulkServiceType(s);
                                        setShowBulkServiceDropdown(false);
                                      }}
                                    >
                                      {s}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          });
                        })()}
                      </div>
                    )}
                  </div>
                ) : (
                  <input type="text" className="w-full border rounded p-2 text-sm outline-none bg-gray-50 text-gray-400" value="-- Vui lòng chọn loại công việc trước --" disabled />
                )}
              </div>

              {/* Trạm chính */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Trạm chính</label>
                <select 
                  className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 bg-white"
                  value={bulkMainStationId} 
                  onChange={e => { 
                    setBulkMainStationId(e.target.value); 
                    setBulkTechStationId(''); 
                    setBulkAssignedKtvId(''); 
                  }}
                >
                  <option value="">-- Giữ nguyên trạm chính cũ (Không thay đổi) --</option>
                  {stations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>

              {/* Trạm kỹ thuật (Không bắt buộc) */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Trạm kỹ thuật</label>
                <select 
                  className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 bg-white disabled:bg-gray-50 disabled:text-gray-400"
                  value={bulkTechStationId} 
                  onChange={e => { 
                    setBulkTechStationId(e.target.value); 
                    setBulkAssignedKtvId(''); 
                  }}
                  disabled={!bulkMainStationId}
                >
                  <option value="">-- Giữ nguyên trạm cũ (Không thay đổi) --</option>
                  {(() => {
                    const currentMain = stations.find(s => s.id === bulkMainStationId);
                    if (!currentMain || !currentMain.techStations) return null;
                    return currentMain.techStations.map((t: any) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ));
                  })()}
                </select>
              </div>

              {/* Kỹ thuật viên (Không bắt buộc) */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Kỹ thuật viên</label>
                <select 
                  className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 bg-white disabled:bg-gray-50 disabled:text-gray-400"
                  value={bulkAssignedKtvId} 
                  onChange={e => setBulkAssignedKtvId(e.target.value)}
                  disabled={!bulkTechStationId}
                >
                  <option value="">-- Giữ nguyên KTV cũ (Không thay đổi) --</option>
                  {bulkKtvs.map((k: any) => (
                    <option key={k.id} value={k.id}>
                      {k.fullName} ({k.pendingOrderCount || 0} đơn đang xử lý)
                    </option>
                  ))}
                </select>
              </div>

              {/* Giờ hẹn khách (Không bắt buộc) */}
              <div className="border-t pt-4">
                <label className="block text-sm font-semibold text-gray-700 mb-1">Ngày & Giờ hẹn khách</label>
                <div className="grid grid-cols-2 gap-3">
                  <input 
                    type="date" 
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 bg-white" 
                    value={bulkAppointmentDate} 
                    min={new Date().toISOString().split('T')[0]}
                    onChange={e => setBulkAppointmentDate(e.target.value)} 
                  />
                  <input 
                    type="time" 
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 bg-white disabled:bg-gray-50" 
                    value={bulkAppointmentTime} 
                    onChange={e => setBulkAppointmentTime(e.target.value)}
                    disabled={!bulkAppointmentDate}
                  />
                </div>
              </div>

              {/* Lý do hẹn lịch */}
              {bulkAppointmentDate && (
                <div className="animate-fade-in">
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Lý do cập nhật hẹn khách (nếu có)</label>
                  <textarea 
                    rows={2} 
                    className="w-full border rounded p-2 text-sm outline-none focus:border-blue-500 bg-white" 
                    value={bulkRescheduleReason} 
                    onChange={e => setBulkRescheduleReason(e.target.value)} 
                    placeholder="Nhập lý do hẹn lại..."
                  />
                </div>
              )}

              {/* Kho xuất hàng (Không bắt buộc) */}
              <div className="border-t pt-4 relative">
                <label className="block text-sm font-semibold text-gray-700 mb-1">Chọn kho xuất hàng hàng loạt</label>
                <div className="relative">
                  <input 
                    type="text"
                    placeholder="Gõ để tìm & chọn kho..."
                    className="w-full border rounded p-2 pr-8 text-sm outline-none focus:border-blue-500 bg-white text-gray-800"
                    value={bulkWarehouseSearch}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBulkWarehouseSearch(val);
                      setShowBulkWarehouseDropdown(true);
                      if (!val.trim()) {
                        setBulkWarehouseId('');
                      } else {
                        const cleanInput = removeAccents(val).trim().toLowerCase();
                        const matched = warehouses.find(w => removeAccents(w.name).trim().toLowerCase() === cleanInput);
                        if (matched) {
                          setBulkWarehouseId(matched.id);
                        }
                      }
                    }}
                    onFocus={() => {
                      setBulkWarehouseSearch('');
                      setShowBulkWarehouseDropdown(true);
                    }}
                    onBlur={() => {
                      if (bulkWarehouseBlurTimeoutRef.current) {
                        clearTimeout(bulkWarehouseBlurTimeoutRef.current);
                      }
                      bulkWarehouseBlurTimeoutRef.current = setTimeout(() => {
                        setShowBulkWarehouseDropdown(false);
                        // Restore display name of selected warehouse
                        const currentId = bulkWarehouseIdRef.current;
                        if (currentId) {
                          const currentWh = warehousesRef.current.find(w => String(w.id) === String(currentId));
                          if (currentWh) {
                            setBulkWarehouseSearch(currentWh.name);
                            return;
                          }
                        }
                        const searchVal = bulkWarehouseSearchRef.current.trim();
                        if (searchVal) {
                          const cleanInput = removeAccents(searchVal).toLowerCase();
                          const matched = warehousesRef.current.find(w => removeAccents(w.name).trim().toLowerCase() === cleanInput)
                            || warehousesRef.current.find(w => removeAccents(w.name).toLowerCase().includes(cleanInput));
                          if (matched) {
                            setBulkWarehouseId(String(matched.id));
                            setBulkWarehouseSearch(matched.name);
                          } else {
                            setBulkWarehouseSearch('');
                            setBulkWarehouseId('');
                          }
                        } else {
                          setBulkWarehouseSearch('');
                          setBulkWarehouseId('');
                        }
                      }, 200);
                    }}
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-xs focus:outline-none"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (bulkWarehouseBlurTimeoutRef.current) {
                        clearTimeout(bulkWarehouseBlurTimeoutRef.current);
                        bulkWarehouseBlurTimeoutRef.current = null;
                      }
                      if (!showBulkWarehouseDropdown) {
                        setBulkWarehouseSearch('');
                      } else if (bulkWarehouseId) {
                        const currentWh = warehouses.find(w => String(w.id) === String(bulkWarehouseId));
                        setBulkWarehouseSearch(currentWh ? currentWh.name : '');
                      }
                      setShowBulkWarehouseDropdown(!showBulkWarehouseDropdown);
                    }}
                  >
                    {showBulkWarehouseDropdown ? '▲' : '▼'}
                  </button>
                </div>

                {showBulkWarehouseDropdown && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => {
                      if (bulkWarehouseBlurTimeoutRef.current) {
                        clearTimeout(bulkWarehouseBlurTimeoutRef.current);
                        bulkWarehouseBlurTimeoutRef.current = null;
                      }
                      setShowBulkWarehouseDropdown(false);
                      if (bulkWarehouseId) {
                        const currentWh = warehouses.find(w => String(w.id) === String(bulkWarehouseId));
                        setBulkWarehouseSearch(currentWh ? currentWh.name : '');
                      }
                    }} />
                    <div 
                      className="absolute left-0 right-0 mt-1 max-h-40 overflow-y-auto bg-white border rounded shadow-lg z-20 divide-y divide-gray-100"
                      onMouseDown={(e) => e.preventDefault()}
                      onTouchStart={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="w-full text-left px-3 py-2.5 text-xs hover:bg-blue-50 text-amber-600 font-semibold active:bg-amber-100"
                        onPointerDown={(e) => {
                          e.preventDefault();
                          if (bulkWarehouseBlurTimeoutRef.current) {
                            clearTimeout(bulkWarehouseBlurTimeoutRef.current);
                            bulkWarehouseBlurTimeoutRef.current = null;
                          }
                          setBulkWarehouseId('');
                          setBulkWarehouseSearch('');
                          setShowBulkWarehouseDropdown(false);
                        }}
                        onClick={() => {
                          if (bulkWarehouseBlurTimeoutRef.current) {
                            clearTimeout(bulkWarehouseBlurTimeoutRef.current);
                            bulkWarehouseBlurTimeoutRef.current = null;
                          }
                          setBulkWarehouseId('');
                          setBulkWarehouseSearch('');
                          setShowBulkWarehouseDropdown(false);
                        }}
                      >
                        -- Giữ nguyên kho cũ (Không thay đổi) --
                      </button>
                      {warehouses
                        .filter(w => !bulkWarehouseSearch.trim() || removeAccents(w.name).toLowerCase().includes(removeAccents(bulkWarehouseSearch).toLowerCase()))
                        .map(w => (
                          <button
                            key={w.id}
                            type="button"
                            className={`w-full text-left px-3 py-2.5 text-xs hover:bg-blue-50 transition-colors active:bg-blue-100 ${
                              String(bulkWarehouseId) === String(w.id) ? 'bg-blue-50/70 font-semibold text-blue-700' : 'text-gray-700'
                            }`}
                            onPointerDown={(e) => {
                              e.preventDefault();
                              if (bulkWarehouseBlurTimeoutRef.current) {
                                clearTimeout(bulkWarehouseBlurTimeoutRef.current);
                                bulkWarehouseBlurTimeoutRef.current = null;
                              }
                              setBulkWarehouseId(String(w.id));
                              setBulkWarehouseSearch(w.name);
                              setShowBulkWarehouseDropdown(false);
                            }}
                            onClick={() => {
                              if (bulkWarehouseBlurTimeoutRef.current) {
                                clearTimeout(bulkWarehouseBlurTimeoutRef.current);
                                bulkWarehouseBlurTimeoutRef.current = null;
                              }
                              setBulkWarehouseId(String(w.id));
                              setBulkWarehouseSearch(w.name);
                              setShowBulkWarehouseDropdown(false);
                            }}
                          >
                            {w.name}
                          </button>
                        ))}
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="px-6 py-4 border-t border-gray-200 bg-gray-50 flex justify-end gap-3 shrink-0">
              <button 
                onClick={() => setIsBulkAssignOpen(false)} 
                className="px-4 py-2 bg-white border rounded text-gray-700 hover:bg-gray-100 text-sm font-semibold transition-colors"
              >
                Hủy
              </button>
              <button 
                onClick={submitBulkAssign} 
                className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 text-sm font-semibold shadow-sm transition-colors"
              >
                Xác nhận Phân bổ hàng loạt
              </button>
            </div>
          </div>
        </div>
      )}

      {overrideCustomerOrder && (
        <MaskedCustomerOverrideModal
          order={overrideCustomerOrder}
          context="order_list"
          onClose={() => setOverrideCustomerOrder(null)}
          onSuccess={(updatedOrder) => {
            setOrders((prev) =>
              prev.map((o) => (o.id === updatedOrder.id ? { ...o, ...updatedOrder } : o))
            );
            setToast({
              message: 'Đã ghi đè thông tin khách hàng bị che thành công!',
              type: 'success',
            });
            setTimeout(() => setToast(null), 4000);
          }}
        />
      )}

      {/* Toast Notification overlay */}
      {toast && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 z-[9999] animate-fade-in">
          <div className={`px-4 py-3 rounded-xl shadow-xl flex items-center gap-2.5 border font-semibold text-sm min-w-[300px] justify-between ${
            toast.type === 'success' 
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800' 
              : toast.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}>
            <div className="flex items-center gap-2">
              {toast.type === 'success' && <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />}
              {toast.type === 'error' && <XCircle size={18} className="text-rose-600 shrink-0" />}
              {toast.type === 'warning' && <AlertTriangle size={18} className="text-amber-600 shrink-0" />}
              <span>{toast.message}</span>
            </div>
            <button onClick={() => setToast(null)} className="text-gray-400 hover:text-gray-600 ml-4 font-bold text-base">&times;</button>
          </div>
        </div>
      )}


    </div>
  );
}
