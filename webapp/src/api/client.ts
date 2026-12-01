import { compressImage } from '../utils/compressor';

export const API_URL = '/api';

export const PUBLIC_PATHS = [
  '/login',
  '/warranty-activate',
  '/forgot-password',
  '/reset-password'
];

export function isPublicPath(pathname: string = window.location.pathname): boolean {
  const cleanPath = pathname.toLowerCase();
  return PUBLIC_PATHS.some(p => cleanPath === p || cleanPath.startsWith(`${p}/`) || cleanPath.startsWith(`${p}?`));
}

export async function fetchApi(endpoint: string, options: RequestInit = {}) {
  const token = localStorage.getItem('session_token');
  const headers = {
    'Content-Type': 'application/json',
    ...options.headers,
  } as Record<string, string>;

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const response = await fetch(`${API_URL}${cleanEndpoint}`, {
    ...options,
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (response.status === 401) {
      localStorage.removeItem('session_token');
      localStorage.removeItem('session_user');
      // Only hard-redirect if NOT on a public route
      if (!isPublicPath()) {
        window.location.href = '/login';
      }
      throw new Error('Phiên làm việc đã hết hạn. Vui lòng đăng nhập lại.');
    }
    throw new Error(`Lỗi kết nối máy chủ (${response.status})`);
  }

  const data = await response.json();

  if (!response.ok) {
    if (response.status === 401) {
      localStorage.removeItem('session_token');
      localStorage.removeItem('session_user');
      // Only hard-redirect if NOT on a public route
      if (!isPublicPath()) {
        window.location.href = '/login';
      }
    }
    const error = new Error(data.error || 'Có lỗi xảy ra') as any;
    error.status = response.status;
    throw error;
  }

  return data;
}

export async function uploadImage(file: File): Promise<{ url: string; publicId?: string }> {
  const compressedFile = await compressImage(file);
  const formData = new FormData();
  formData.append('image', compressedFile);

  const token = localStorage.getItem('session_token');
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_URL}/upload`, {
    method: 'POST',
    headers,
    body: formData, // Không set Content-Type, trình duyệt tự set với boundary
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'Lỗi upload ảnh');
  }

  return data;
}

export async function uploadImages(files: File[]): Promise<string[]> {
  const compressedFiles = await Promise.all(files.map((f) => compressImage(f)));
  const formData = new FormData();
  compressedFiles.forEach((f) => formData.append('images', f));

  const token = localStorage.getItem('session_token');
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_URL}/upload/multiple`, {
    method: 'POST',
    headers,
    body: formData,
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'Lỗi upload ảnh');
  }

  return data.urls;
}

export async function uploadMedia(files: File[]): Promise<string[]> {
  const preparedFiles = await Promise.all(
    files.map((f) => (f.type.startsWith('image/') ? compressImage(f) : Promise.resolve(f)))
  );
  const formData = new FormData();
  preparedFiles.forEach((f) => formData.append('files', f));

  const token = localStorage.getItem('session_token');
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_URL}/upload/media`, {
    method: 'POST',
    headers,
    body: formData,
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'Lỗi tải lên tệp đính kèm');
  }

  return data.urls;
}

export async function getOrders(params: Record<string, any> = {}) {
  const query = new URLSearchParams();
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
  
  const queryString = query.toString();
  const endpoint = queryString ? `/orders?${queryString}` : '/orders';
  return fetchApi(endpoint);
}

export async function getOrderDetails(id: string) {
  return fetchApi(`/orders/${id}`);
}

export async function updateOrder(id: string, data: any) {
  return fetchApi(`/orders/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function bulkAssignOrders(orderIds: string[], data: any) {
  return fetchApi('/orders/bulk/assign', {
    method: 'PATCH',
    body: JSON.stringify({ orderIds, ...data }),
  });
}

export async function bulkCancelOrders(orderIds: string[]) {
  return fetchApi('/orders/bulk/cancel', {
    method: 'PATCH',
    body: JSON.stringify({ orderIds }),
  });
}


export async function syncOrders() {
  return fetchApi('/orders/sync', {
    method: 'POST',
  });
}

export async function syncSingleOrder(id: string) {
  return fetchApi(`/orders/${id}/sync`, {
    method: 'POST',
  });
}

export async function createOrder(data: any) {
  return fetchApi('/orders', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function searchCustomers(phone: string) {
  return fetchApi(`/orders/customers/search?phone=${encodeURIComponent(phone)}`);
}


export async function getFiltersData(): Promise<{
  categories: string[];
  productNames: string[];
  products: any[];
  techStations: any[];
  provinces: string[];
  creators: string[];
}> {
  return fetchApi('/orders/filters-data');
}

export async function getKtvUsers(params: { techStationId?: string; excludeOrderId?: string } = {}) {
  const query = new URLSearchParams();
  if (params.techStationId) query.append('techStationId', params.techStationId);
  if (params.excludeOrderId) query.append('excludeOrderId', params.excludeOrderId);
  const q = query.toString();
  return fetchApi(q ? `/users/ktvs?${q}` : '/users/ktvs');
}

export const getOrderAuditLog = async (id: string) => {
  return fetchApi(`/orders/${id}/audit`);
};

export const callCustomer = async (orderId: string) => {
  return fetchApi(`/orders/${orderId}/call-customer`, {
    method: 'POST',
  });
};

// --- STATIONS ---
export const getStations = async (status?: string) => {
  const query = status ? `?status=${status}` : '';
  return fetchApi(`/stations${query}`);
};

export const createMainStation = async (name: string) => {
  return fetchApi('/stations/main', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
};

export const createTechStation = async (name: string, mainStationId: string) => {
  return fetchApi('/stations/tech', {
    method: 'POST',
    body: JSON.stringify({ name, mainStationId }),
  });
};

export const updateMainStation = async (id: string, data: { name?: string; isActive?: boolean }) => {
  return fetchApi(`/stations/main/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
};

export const updateTechStation = async (id: string, data: { name?: string; isActive?: boolean; mainStationId?: string }) => {
  return fetchApi(`/stations/tech/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
};

export const deleteMainStation = async (id: string) => {
  return fetchApi(`/stations/main/${id}`, { method: 'DELETE' });
};

export const deleteTechStation = async (id: string) => {
  return fetchApi(`/stations/tech/${id}`, { method: 'DELETE' });
};

// --- DASHBOARD ---
export const getDashboardStats = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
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
  const q = query.toString();
  return fetchApi(q ? `/dashboard/stats?${q}` : '/dashboard/stats');
};

export const updateReport = async (id: string, data: Record<string, any>) => {
  return fetchApi(`/reports/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
};

export const deleteReport = async (id: string) => {
  return fetchApi(`/reports/${id}`, { method: 'DELETE' });
};

export const deleteReportWithReason = async (id: string, deleteReason: string) => {
  return fetchApi(`/reports/${id}`, {
    method: 'DELETE',
    body: JSON.stringify({ deleteReason }),
  });
};

export const getNotifications = async () => {
  return fetchApi('/notifications');
};

export const markNotificationRead = async (id: string) => {
  return fetchApi(`/notifications/${id}/read`, {
    method: 'PATCH',
  });
};

export const markAllNotificationsRead = async () => {
  return fetchApi('/notifications/read-all', {
    method: 'PATCH',
  });
};

export const getDispatchAnalysis = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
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
  const q = query.toString();
  return fetchApi(q ? `/dashboard/dispatch-analysis?${q}` : '/dashboard/dispatch-analysis');
};

export const getDispatchFlowAnalysis = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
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
  const q = query.toString();
  return fetchApi(q ? `/dashboard/dispatch-flow?${q}` : '/dashboard/dispatch-flow');
};

export const suggestSmartKtv = async (payload: {
  orderId?: string;
  workType?: string;
  province?: string;
  district?: string;
  commune?: string;
  fullAddress?: string;
  note?: string;
  phoneNumber?: string;
}) => {
  return fetchApi('/orders/smart-suggest', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const getProductQualityAnalysis = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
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
  const q = query.toString();
  return fetchApi(q ? `/dashboard/product-quality?${q}` : '/dashboard/product-quality');
};

export const getDashboardOverview = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length > 0) query.append(key, value.join(','));
    } else {
      query.append(key, String(value));
    }
  }
  const q = query.toString();
  return fetchApi(q ? `/dashboard/overview?${q}` : '/dashboard/overview');
};

export const getRevenueAnalysis = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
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
  const q = query.toString();
  return fetchApi(q ? `/dashboard/revenue?${q}` : '/dashboard/revenue');
};

export const rescheduleOrder = async (orderId: string, appointmentTime: string, rescheduleReason: string) => {
  return fetchApi(`/orders/${orderId}/reschedule`, {
    method: 'POST',
    body: JSON.stringify({ appointmentTime, rescheduleReason }),
  });
};

export const broadcastNotification = async (data: { title: string; content: string; targetRoles: string[] }) => {
  return fetchApi('/notifications/broadcast', {
    method: 'POST',
    body: JSON.stringify(data),
  });
};

export const approveReport = async (id: string, data?: { items: any[]; discount?: number }) => {
  return fetchApi(`/reports/${id}/approve`, {
    method: 'POST',
    body: data ? JSON.stringify(data) : undefined,
  });
};

export const rejectReport = async (id: string, rejectReason: string) => {
  return fetchApi(`/reports/${id}/reject`, {
    method: 'POST',
    body: JSON.stringify({ rejectReason }),
  });
};

