# Luồng trừ hàng tồn kho - Hệ thống Truliva

Tài liệu này mô tả ai trừ kho, khi nào trừ, và Truliva lấy số tồn kho từ đâu. Cập nhật 30/11/2026.

---

## 1. Nguyên tắc

- **Pancake POS là nơi duy nhất trừ kho.** Truliva không có sổ tồn kho riêng và không tự cộng/trừ tồn kho.
- **Truliva chỉ lưu bản sao tồn kho của POS** trong bảng `products` (`rawData.variations_warehouses`, mỗi kho có `remain_quantity` = Có thể bán, `actual_remain_quantity` = Tồn thực tế). Bản sao được cập nhật bằng:
  1. Webhook `variations_warehouses` của Pancake: mỗi khi tồn kho một sản phẩm ở một kho đổi trên POS, Truliva ghi số mới (`handleOrderStockUpdateEvent` trong `src/services/eventRouter.ts`).
  2. Đồng bộ toàn bộ sản phẩm định kỳ (`productSyncScheduler`): 30 phút/lần trong giờ hành chính (8h-18h), 2 tiếng/lần ngoài giờ. Lần đồng bộ này ghi đè toàn bộ bản sao bằng số của POS (`src/scripts/syncProducts.ts`).
  3. Nút **Đồng bộ sản phẩm** trên webapp (`POST /api/inventory/sync`), chạy giống mục 2.
- **Popup phân bổ đơn** đọc tồn kho trực tiếp từ POS mỗi lần mở (`GET /api/inventory/stock?live=1`, chỉ ADMIN/DEV/COORDINATOR). Nếu POS lỗi thì dùng bản sao. Các màn hình khác đọc bản sao.

> Trước 30/11/2026, Truliva có tự cộng/trừ trên bản sao (`syncOrderInventoryState` / `adjustLocalStock`) cho đơn tự tạo, đơn Lắp đặt và đơn không có sản phẩm. Phần này đã bị xoá: các con số đó bị webhook hoặc lần đồng bộ kế tiếp ghi đè sau tối đa 30 phút, nên chỉ là trừ tạm và làm số trên Truliva lệch POS trong khoảng đó.

---

## 2. Đơn nào bị trừ kho

| Loại đơn | POS trừ kho? | Ghi chú |
|---|---|---|
| Đơn từ Pancake POS (`pancakeOrderId > 0`), mọi loại công việc | Có, theo sản phẩm của đơn trên POS | Trừ ở kho của đơn trên POS khi đơn được giao/hoàn thành trên POS. Đơn trên POS không có sản phẩm thì không có gì để trừ. Truliva đẩy kho, sản phẩm trong báo cáo và trạng thái sang POS như mục 3 và 4. |
| Đơn tự tạo trên Truliva (`pancakeOrderId < 0`) | Không | Đơn không tồn tại trên POS, Truliva không gửi gì sang POS. Theo thiết kế, hàng của đơn tự tạo không bị trừ ở đâu; nếu cần trừ thì phải làm phiếu xuất tay trên POS. |

> Popup phân bổ hiện nhãn "Không trừ kho" cho đơn Lắp đặt và đơn không có sản phẩm ban đầu. Đây chỉ là nhãn hiển thị: với đơn từ POS, POS vẫn trừ theo sản phẩm có trên đơn POS.

---

## 3. Đổi kho xuất hàng (điều phối)

Áp dụng cho đơn từ POS (không phải đơn tự tạo). Code: `updateOrder` / `bulkAssignOrders` trong `src/controllers/orderController.ts`, `syncOrderWarehouseToPancake` trong `src/services/pancakeWarehouseSync.ts`.

1. Điều phối chọn kho mới và bấm Lưu.
2. Truliva gửi lệnh đổi kho sang POS **trước khi lưu**, rồi đọc lại đơn trên POS để chắc kho đã đổi thật.
3. Kết quả:
   - POS chấp nhận: Truliva lưu kho mới.
   - POS từ chối (thường gặp: kho đích không đủ hàng, hoặc đơn đã giao nên POS không cho đổi kho): popup báo lỗi kèm câu của POS, **đơn không được lưu**. Phân bổ hàng loạt thì đơn đó giữ kho cũ, các thay đổi khác vẫn lưu, và có cảnh báo liệt kê đơn bị từ chối.

Vì vậy kho trên Truliva luôn trùng kho trên POS, và POS trừ hàng đúng kho mà Truliva hiển thị.

> Đơn có sản phẩm combo phải gửi kèm `items` khi đổi kho, nếu không POS nhân đôi dòng thành phần. Chi tiết trong `pancakeWarehouseSync.ts`.

---

## 4. KTV nộp báo cáo và đơn hoàn thành

Code: `src/controllers/reportController.ts`.

```mermaid
sequenceDiagram
    autonumber
    actor KTV as KTV (app)
    participant T as Truliva
    actor A as Admin/Điều phối
    participant POS as Pancake POS

    KTV->>T: Nộp báo cáo (sản phẩm thực tế đã dùng)
    T->>T: Cập nhật sản phẩm của đơn trên Truliva
    alt Bảo hành / Sửa chữa / Thay lọc có sản phẩm phát sinh ngoài đơn
        T->>T: Đơn chuyển "chờ duyệt" (chưa gửi gì sang POS)
        A->>T: Duyệt báo cáo
    end
    T->>POS: Đơn từ POS: đổi kho nếu lệch, gửi danh sách sản phẩm
    T->>POS: Đổi trạng thái sang Đã nhận (3)
    POS->>POS: Trừ hàng ở kho của đơn
    POS-->>T: Webhook đơn + webhook tồn kho, Truliva cập nhật bản sao
```

- Đơn tự tạo: chỉ đổi trạng thái trên Truliva, không gửi gì sang POS, không trừ kho.
- Đơn từ POS bị "hoàn một phần" (status 15): không gửi trạng thái 3 đè lên, để kế toán xử lý phần hoàn trên POS.
- Truliva không gửi lại trạng thái 3 (Đã nhận) nếu đơn trên POS đã ở 3 hoặc 16 (Đã thu tiền), để không kéo "Đã thu tiền" về "Đã nhận".

---

## 5. Tự sửa khi gửi sang POS bị lỗi

- Khi đẩy trạng thái hoặc kho sang POS bị lỗi, đơn được đánh dấu `pancakeSyncStatus = 'FAILED'`. `pancakeRetryScheduler` thử lại mỗi 10 phút các đơn `FAILED` có thay đổi trong 3 ngày gần nhất: đổi kho (nếu lệch), gửi sản phẩm (nếu đơn đã hoàn thành/chờ duyệt), rồi gửi trạng thái.
- Nếu bước đổi kho thất bại (kể cả trường hợp POS báo thành công nhưng kho không đổi), lần thử đó dừng lại, **không** gửi sản phẩm và trạng thái.
- Khi webhook đơn từ POS báo kho khác Truliva mà POS chưa nhận lệnh đổi kho, đơn bị đánh dấu `FAILED` để thử lại (`processOrderEvent` trong `src/services/orderProcessor.ts`).

---

## 6. Kiểm tra

- `node scripts/verify_inventory_live_stock.js` (chỉ đọc, chạy được trên production): `?live=1` khớp số POS, mặc định đọc bản sao, KTV không thấy tồn kho chi tiết.
