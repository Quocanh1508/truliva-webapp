import { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { PermissionProvider } from './context/PermissionContext';
import { ConfirmProvider } from './context/ConfirmContext';
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { fetchApi } from './api/client';
import LoginPage from './pages/LoginPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import ProtectedRoute from './components/ProtectedRoute';
import Layout from './components/Layout';
import OfflineScreen from './components/OfflineScreen';
import MaintenanceScreen from './components/MaintenanceScreen';
import SandboxBanner from './components/SandboxBanner';

// Shared Pages
import ChangePasswordPage from './pages/ChangePasswordPage';
import ProfilePage from './pages/ProfilePage';

// KTV Pages
import ReportForm from './pages/ktv/ReportForm';
import MyReports from './pages/ktv/MyReports';
import MyOrders from './pages/ktv/MyOrders';
import Notifications from './pages/ktv/Notifications';
import KtvInventory from './pages/ktv/KtvInventory';
import RegisterSerialMember from './pages/ktv/RegisterSerialMember';

// Admin Pages
import Dashboard from './pages/admin/Dashboard';
import ReportList from './pages/admin/ReportList';
import UserManage from './pages/admin/UserManage';
import OrderList from './pages/admin/OrderList';
import HotlineManagePage from './pages/admin/HotlineManagePage';
import StationManage from './pages/admin/StationManage';
import SampleImageManage from './pages/admin/SampleImageManage';
import InventoryManage from './pages/admin/InventoryManage';
import BroadcastNotification from './pages/admin/BroadcastNotification';
import SerialManage from './pages/admin/SerialManage';
import PromoManage from './pages/admin/PromoManage';
import SalaryManage from './pages/admin/SalaryManage';
import IotMonitor from './pages/admin/IotMonitor';
import AiAssistantManage from './pages/admin/AiAssistantManage';
import WarrantyActivate from './pages/public/WarrantyActivate';

// Feedback / DEV Pages
import FeedbackPage from './pages/FeedbackPage';
import FeedbackList from './pages/dev/FeedbackList';
import SystemMap from './pages/dev/SystemMap';
import ZnsManage from './pages/dev/ZnsManage';

function PushNotificationManager({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [bannerType, setBannerType] = useState<'NONE' | 'INSTALL_GUIDE' | 'PERMISSION_PROMPT'>('NONE');

  // Helper chuyển đổi VAPID key sang định dạng Uint8Array
  const urlBase64ToUint8Array = (base64String: string) => {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding)
      .replace(/\-/g, '+')
      .replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  };

  // Hàm đăng ký Web Push lên Backend
  const doRegisterWebPush = async () => {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        return;
      }

      const registration = await navigator.serviceWorker.ready;

      // Lấy VAPID Public Key từ Backend
      const keyRes = await fetchApi('/notifications/vapid-public-key');
      if (!keyRes || !keyRes.publicKey) {
        console.warn('Backend không trả về VAPID Public Key hợp lệ.');
        return;
      }
      
      const applicationServerKey = urlBase64ToUint8Array(keyRes.publicKey);

      // Đăng ký/Lấy Subscription từ trình duyệt
      let subscription = await registration.pushManager.getSubscription();
      
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });
      }

      // Lưu subscription lên database qua API
      await fetchApi('/notifications/subscribe', {
        method: 'POST',
        body: JSON.stringify(subscription),
      });
      
      console.log('Đăng ký Web Push PWA lên database thành công.');
    } catch (err) {
      console.error('Lỗi chi tiết khi đăng ký Web Push PWA:', err);
      throw err; // Ném lỗi để bên gọi biết và xử lý/hiển thị
    }
  };

  useEffect(() => {
    if (!user) {
      setBannerType('NONE');
      return;
    }

    if (Capacitor.isNativePlatform()) {
      // ── Luồng Native App (Capacitor FCM) ──
      const registerNativePush = async () => {
        try {
          let permStatus = await PushNotifications.checkPermissions();
          
          if (permStatus.receive === 'prompt') {
            permStatus = await PushNotifications.requestPermissions();
          }

          if (permStatus.receive !== 'granted') {
            console.warn('Quyền thông báo native app bị từ chối.');
            return;
          }

          // 1. Đăng ký thành công Token
          await PushNotifications.addListener('registration', async (token) => {
            console.log('Push token native success:', token.value);
            try {
              await fetchApi('/notifications/register-token', {
                method: 'POST',
                body: JSON.stringify({ token: token.value }),
              });
              console.log('Native push token saved to backend.');
            } catch (apiErr) {
              console.error('Failed to save native push token:', apiErr);
            }
          });

          // 2. Lỗi đăng ký
          await PushNotifications.addListener('registrationError', (err) => {
            console.error('Native push registration error:', err.error);
          });

          // 3. Nhận thông báo khi đang mở app (Foreground)
          await PushNotifications.addListener('pushNotificationReceived', (notification) => {
            console.log('Push notification in foreground:', notification);
            alert(`${notification.title}\n${notification.body}`);
          });

          // 4. Nhấn chọn thông báo (Background/Màn hình khóa/Cold-start)
          await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
            console.log('Push notification action clicked:', action);
            const rawData = action.notification.data;
            const data = typeof rawData === 'string' 
              ? (() => { try { return JSON.parse(rawData); } catch { return {}; } })() 
              : (rawData || {});
            const orderId = data.orderId;
            const pancakeOrderId = data.pancakeOrderId;
            if (orderId && pancakeOrderId) {
              navigate(`/ktv/my-orders?orderId=${encodeURIComponent(orderId)}&search=${encodeURIComponent(pancakeOrderId)}`);
            } else if (orderId) {
              navigate(`/ktv/my-orders?orderId=${encodeURIComponent(orderId)}&search=${encodeURIComponent(orderId)}`);
            } else if (pancakeOrderId) {
              navigate(`/ktv/my-orders?search=${encodeURIComponent(pancakeOrderId)}`);
            } else {
              navigate('/ktv/my-orders');
            }
          });

          await PushNotifications.register();
        } catch (err) {
          console.error('Error setting up native Push Notifications:', err);
        }
      };

      registerNativePush();

      return () => {
        PushNotifications.removeAllListeners();
      };
    } else {
      // ── Luồng PWA Web Push (Safari, Chrome, Firefox...) ──
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || 
                    (navigator.userAgent.includes('Mac') && 'ontouchend' in document);
      const isStandalone = window.matchMedia('(display-mode: standalone)').matches || 
                           (window.navigator as any).standalone;
      const supportsNotifications = 'Notification' in window;
      const permission = supportsNotifications ? Notification.permission : 'denied';

      // Chỉ kích hoạt banner và đăng ký với tài khoản KTV
      console.log('PushNotificationManager Web Check:', {
        role: user.role,
        isIOS,
        isStandalone,
        supportsNotifications,
        permission,
      });

      if (user.role === 'KTV') {
        const dismissedInSession = sessionStorage.getItem('hide_push_prompt_session') === '1';
        if (isIOS && !isStandalone) {
          // iPhone/iPad nhưng đang mở bằng tab Safari thường (chưa Add to Home Screen)
          if (!dismissedInSession) setBannerType('INSTALL_GUIDE');
        } else if (permission === 'default') {
          // Chưa quyết định cho phép/chặn thông báo
          if (!dismissedInSession) setBannerType('PERMISSION_PROMPT');
        } else if (permission === 'granted') {
          // Quyền đã cấp sẵn, tự động đăng ký/cập nhật ngầm mà không cần click
          setBannerType('NONE');
          doRegisterWebPush();
        } else {
          console.warn('Web Push permission is denied or unsupported.');
        }
      }

      // Lắng nghe lệnh điều hướng từ Service Worker
      const handleMessage = (event: MessageEvent) => {
        if (event.data && event.data.type === 'REDIRECT' && event.data.url) {
          navigate(event.data.url);
        }
      };

      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', handleMessage);
      }

      return () => {
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.removeEventListener('message', handleMessage);
        }
      };
    }
  }, [user, navigate]);

  // Click handler xin quyền trực tiếp (User Gesture hợp lệ trên iOS)
  const handleEnableNotifications = async () => {
    try {
      if (!('Notification' in window)) {
        alert('Trình duyệt hoặc thiết bị của bạn không hỗ trợ nhận thông báo đẩy.');
        setBannerType('NONE');
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission === 'granted') {
        setBannerType('NONE');
        await doRegisterWebPush();
        alert('Bật nhận thông báo đẩy thành công!');
      } else {
        alert('Bạn đã từ chối quyền. Vui lòng cho phép quyền thông báo trong cài đặt Safari/Trình duyệt của bạn để nhận tin đơn hàng mới.');
        setBannerType('NONE');
      }
    } catch (err: any) {
      console.error('Lỗi khi kích hoạt quyền thông báo:', err);
      alert(`Không thể bật thông báo: ${err.message || err}`);
    }
  };

  return (
    <>
      {bannerType === 'INSTALL_GUIDE' && (
        <div className="bg-gradient-to-r from-amber-50 to-orange-50 border-b border-amber-200 text-amber-900 px-4 py-3 relative flex items-center justify-between text-xs sm:text-sm font-medium shadow-sm transition-all duration-300">
          <div className="flex items-center space-x-2 pr-6">
            <span className="text-base animate-bounce">📱</span>
            <span>
              Để nhận thông báo đơn hàng mới tức thì, vui lòng thêm ứng dụng vào Màn hình chính: 
              chọn biểu tượng <strong>Chia sẻ (Share)</strong> <span className="inline-block px-1.5 py-0.5 bg-white border border-gray-300 rounded shadow-xs mx-0.5">📤</span> rồi chọn <strong>Thêm vào MH chính (Add to Home Screen)</strong>.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              sessionStorage.setItem('hide_push_prompt_session', '1');
              setBannerType('NONE');
            }}
            className="text-amber-500 hover:text-amber-800 font-bold px-2 py-1 text-sm absolute right-2 top-1/2 -translate-y-1/2 transition-colors"
          >
            ✕
          </button>
        </div>
      )}

      {bannerType === 'PERMISSION_PROMPT' && (
        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 border-b border-blue-200 text-blue-900 px-3.5 sm:px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between text-xs sm:text-sm font-medium shadow-sm gap-2 transition-all duration-300">
          <div className="flex items-start sm:items-center gap-2">
            <span className="text-base animate-pulse shrink-0 mt-0.5 sm:mt-0">🔔</span>
            <span className="leading-snug">
              Bạn chưa bật thông báo đẩy. Vui lòng cho phép nhận thông báo để không bỏ lỡ các đơn hàng mới được phân công.
            </span>
          </div>
          <div className="flex items-center gap-3 self-end sm:self-auto shrink-0">
            <button
              type="button"
              onClick={handleEnableNotifications}
              className="bg-blue-600 hover:bg-blue-700 text-white font-semibold px-3.5 py-1.5 rounded-lg shadow-sm text-xs transition-all active:scale-95"
            >
              Bật ngay
            </button>
            <button
              type="button"
              onClick={() => {
                sessionStorage.setItem('hide_push_prompt_session', '1');
                setBannerType('NONE');
              }}
              className="text-blue-600 hover:text-blue-800 font-medium px-2 py-1.5 text-xs transition-colors"
            >
              Để sau
            </button>
          </div>
        </div>
      )}

      {children}
    </>
  );
}


export default function App() {
  return (
    <AuthProvider>
      <PermissionProvider>
        <BrowserRouter>
          <PushNotificationManager>
            <ConfirmProvider>
              <SandboxBanner />
              <OfflineScreen />
              <MaintenanceScreen />
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                <Route path="/reset-password" element={<ResetPasswordPage />} />
                <Route path="/warranty-activate" element={<WarrantyActivate />} />
                
                <Route element={<Layout />}>
                {/* KTV Routes */}
                <Route element={<ProtectedRoute allowedRoles={['KTV', 'ADMIN', 'COORDINATOR', 'SALE_SUPERVISOR', 'SALER', 'HOTLINE', 'STAFF']} />}>
                  <Route path="/ktv/report" element={<ReportForm />} />
                </Route>
                <Route element={<ProtectedRoute featureKey="SERIAL_MEMBER_ADD_BY_KTV" allowedRoles={['KTV', 'ADMIN', 'DEV', 'COORDINATOR']} />}>
                  <Route path="/ktv/register-member" element={<RegisterSerialMember />} />
                </Route>

                <Route element={<ProtectedRoute allowedRoles={['KTV']} />}>
                  <Route path="/ktv/my-reports" element={<MyReports />} />
                  <Route path="/ktv/my-orders" element={<MyOrders />} />
                  <Route path="/ktv/inventory" element={<KtvInventory />} />
                </Route>

                {/* Dashboard Route */}
                <Route element={<ProtectedRoute featureKey="DASHBOARD_VIEW" allowedRoles={['ADMIN', 'DEV', 'STAFF']} />}>
                  <Route path="/admin" element={<Dashboard />} />
                </Route>

                {/* Admin & Coordinator Settings Routes */}
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'COORDINATOR']} featureKey="INVENTORY_VIEW" />}>
                  <Route path="/admin/inventory" element={<InventoryManage />} />
                </Route>
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'COORDINATOR']} featureKey="STATION_MANAGE" />}>
                  <Route path="/admin/stations" element={<StationManage />} />
                </Route>
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'DEV', 'COORDINATOR']} featureKey="SAMPLE_IMAGE_MANAGE" />}>
                  <Route path="/admin/sample-images" element={<SampleImageManage />} />
                </Route>
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'COORDINATOR']} featureKey="USER_MANAGE" />}>
                  <Route path="/admin/users" element={<UserManage />} />
                </Route>

                {/* Serial Management Route */}
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'DEV', 'COORDINATOR', 'HOTLINE', 'STAFF']} featureKey="SERIAL_VIEW" />}>
                  <Route path="/admin/serials" element={<SerialManage />} />
                </Route>

                {/* Admin & Dev Broadcast Routes */}
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'DEV']} featureKey="BROADCAST_MANAGE" />}>
                  <Route path="/admin/broadcast" element={<BroadcastNotification />} />
                </Route>

                {/* Salary Route */}
                <Route element={<ProtectedRoute allowedRoles={['ADMIN']} featureKey="SALARY_VIEW" />}>
                  <Route path="/admin/salaries" element={<SalaryManage />} />
                </Route>
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'DEV']} featureKey="IOT_MONITOR_VIEW" />}>
                  <Route path="/admin/iot" element={<IotMonitor />} />
                </Route>
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'DEV']} featureKey="AI_ASSISTANT_VIEW" />}>
                  <Route path="/admin/ai-assistant" element={<AiAssistantManage />} />
                </Route>

                {/* All Office/Administrative Routes */}
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'COORDINATOR', 'SALE_SUPERVISOR', 'SALER', 'HOTLINE', 'STAFF']} featureKey="ORDER_VIEW" />}>
                  <Route path="/admin/orders" element={<OrderList />} />
                </Route>
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'COORDINATOR', 'SALE_SUPERVISOR', 'SALER', 'HOTLINE', 'STAFF']} featureKey="HOTLINE_TICKET_VIEW" />}>
                  <Route path="/admin/hotlines" element={<HotlineManagePage />} />
                </Route>
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'COORDINATOR', 'SALE_SUPERVISOR', 'SALER', 'HOTLINE', 'STAFF']} featureKey="REPORT_VIEW" />}>
                  <Route path="/admin/reports" element={<ReportList />} />
                </Route>
                <Route element={<ProtectedRoute allowedRoles={['ADMIN', 'COORDINATOR', 'SALE_SUPERVISOR', 'SALER', 'HOTLINE', 'STAFF']} featureKey="PROMO_MANAGE" />}>
                  <Route path="/admin/promos" element={<PromoManage />} />
                </Route>

                {/* Dev Routes */}
                <Route element={<ProtectedRoute featureKey="DEV_FEEDBACK_MANAGE" allowedRoles={['DEV', 'ADMIN']} />}>
                  <Route path="/dev/feedbacks" element={<FeedbackList />} />
                </Route>
                <Route element={<ProtectedRoute featureKey="DEV_SYSTEM_MAP" allowedRoles={['DEV', 'ADMIN']} />}>
                  <Route path="/dev/system-map" element={<SystemMap />} />
                </Route>
                <Route element={<ProtectedRoute featureKey="DEV_ZNS_MANAGE" allowedRoles={['DEV', 'ADMIN']} />}>
                  <Route path="/dev/zns-manage" element={<ZnsManage />} />
                </Route>

                {/* Shared Routes */}
                <Route element={<ProtectedRoute allowedRoles={['KTV', 'ADMIN', 'DEV', 'COORDINATOR', 'SALE_SUPERVISOR', 'SALER', 'HOTLINE', 'STAFF']} />}>
                  <Route path="/profile" element={<ProfilePage />} />
                  <Route path="/change-password" element={<ChangePasswordPage />} />
                  <Route path="/feedback" element={<FeedbackPage />} />
                  <Route path="/notifications" element={<Notifications />} />
                </Route>
              </Route>

              <Route path="/" element={<Navigate to="/login" replace />} />
              <Route path="*" element={<Navigate to="/login" replace />} />
            </Routes>
            </ConfirmProvider>
          </PushNotificationManager>
        </BrowserRouter>
      </PermissionProvider>
    </AuthProvider>
  );
}
