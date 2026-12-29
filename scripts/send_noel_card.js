/**
 * Gửi thiệp Giáng sinh 2026 vào mục Thông báo (kèm push) cho toàn bộ nhân sự đang hoạt động, trừ nhóm CUSTOMER.
 * Frontend vẽ thiệp khi rawData.type = 'NOEL_CARD_2026' (webapp/src/components/NoelCard.tsx).
 * Chạy lại không gửi trùng: ai đã có thiệp thì bỏ qua. Sandbox chỉ ghi DB, không push (sandbox giữ token máy thật).
 *
 * Trên VPS:  node scripts/send_noel_card.js            # dry-run
 *            node scripts/send_noel_card.js --apply    # gửi thật
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const prisma = require('../dist/config/database').default;
const { isSandboxEnvironment } = require('../dist/utils/sandboxGuard');
const { sendPushNotification } = require('../dist/services/notificationService');
const { sendWebPushNotification } = require('../dist/services/webPushService');

const TYPE = 'NOEL_CARD_2026';
const TITLE = '🎄 Chúc mừng Giáng sinh An lành từ Truliva';
const WISH = 'Chúc anh chị một Giáng sinh an lành và một năm mới hạnh phúc.';

// [cách gọi, lời cảm ơn riêng]
const ROLES = {
  KTV: ['Kỹ thuật viên', 'đến từng nhà lắp đặt và chăm sóc máy cho khách hàng'],
  ADMIN: ['Quản trị viên', 'giữ cho mọi công việc vận hành trôi chảy mỗi ngày'],
  DEV: ['Lập trình viên', 'xây dựng và chăm chút hệ thống mỗi ngày'],
  SALE_SUPERVISOR: ['Giám sát kinh doanh', 'dẫn dắt và hỗ trợ đội ngũ kinh doanh'],
  SALER: ['Nhân viên kinh doanh', 'tư vấn và đưa sản phẩm đến với khách hàng'],
  HOTLINE: ['Tổng đài viên', 'lắng nghe và hỗ trợ khách hàng qua từng cuộc gọi'],
  COORDINATOR: ['Điều phối viên', 'sắp xếp chu đáo từng ca dịch vụ'],
  STAFF: ['Nhân viên Truliva', 'góp sức trong từng công việc hằng ngày'],
};

function contentFor(role) {
  const [name, thanks] = ROLES[role];
  return `Thân gửi anh chị ${name},\n${WISH}\nCảm ơn anh chị đã đồng hành cùng Truliva trong năm qua, ${thanks}.`;
}

(async () => {
  const apply = process.argv.includes('--apply');
  const sandbox = isSandboxEnvironment();
  console.log('DB:', process.env.DATABASE_URL.split('/').pop().split('?')[0], '| sandbox:', sandbox, '| apply:', apply);

  const users = await prisma.user.findMany({
    where: {
      isActive: true,
      // group null phải liệt kê riêng: SQL coi NOT (NULL = 'CUSTOMER') là không khớp
      OR: [{ group: null }, { NOT: { group: 'CUSTOMER' } }],
      notifications: { none: { rawData: { path: ['type'], equals: TYPE } } },
    },
    select: { id: true, role: true, pushToken: true, webPushSubscription: true },
  });

  const byRole = {};
  users.forEach((u) => { byRole[u.role] = (byRole[u.role] || 0) + 1; });
  console.log('Người nhận:', users.length, byRole);
  Object.keys(byRole).forEach((r) => console.log(`--- ${r}\n${contentFor(r)}`));
  if (!apply) return;

  await prisma.notification.createMany({
    data: users.map((u) => ({ userId: u.id, title: TITLE, content: contentFor(u.role), rawData: { type: TYPE } })),
  });
  console.log('Đã ghi thông báo:', users.length);
  if (sandbox) return;

  const body = `${WISH} Cảm ơn anh chị đã đồng hành cùng Truliva trong năm qua!`;
  const sent = await Promise.all(users.flatMap((u) => [
    u.pushToken && sendPushNotification(u.id, TITLE, body, { type: TYPE }),
    u.webPushSubscription && sendWebPushNotification(u.id, TITLE, body, { type: TYPE }),
  ].filter(Boolean)));
  console.log(`Push: ${sent.filter(Boolean).length}/${sent.length} thành công`);
})()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
