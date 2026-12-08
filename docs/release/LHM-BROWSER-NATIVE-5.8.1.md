# LHM Browser Native 5.8.1

LHM Browser Native quản lý hồ sơ cho **Google Chrome, Microsoft Edge và Mozilla Firefox** đã cài trên Windows x64. Mỗi hồ sơ dùng thư mục riêng để lưu cookie, phiên đăng nhập và dữ liệu trang web trên máy.

## Giao diện hồ sơ

- Khi danh sách thu hẹp, các nút thao tác chuyển xuống hàng dưới để tên và trạng thái hồ sơ dễ đọc hơn.
- Nút **Kiểm tra** hiển thị tiến trình và kết quả ngay dưới hồ sơ đang được kiểm tra. LHM đối chiếu đường dẫn và thuộc tính tệp lưu trữ cục bộ. Khi phát hiện đường dẫn lưu trữ có vấn đề, ứng dụng chặn mở hồ sơ.
- Kết quả mở, đóng và lỗi thao tác cũng hiện ở hồ sơ tương ứng. Nếu cùng một hồ sơ mở thất bại ít nhất ba lần trong một phút, LHM hiện cảnh báo kèm lỗi gần nhất.

## Cài đặt và nâng cấp

1. Tải `LHM-Browser-Native-5.8.1-Setup-x64.exe` và `SHA256SUMS` từ trang phát hành. Mở PowerShell trong thư mục đã tải và đối chiếu mã băm với dòng tương ứng trong `SHA256SUMS`.

   ```powershell
   Get-FileHash -Algorithm SHA256 -LiteralPath '.\LHM-Browser-Native-5.8.1-Setup-x64.exe'
   ```

2. Khi mã băm khớp, đóng tất cả hồ sơ đang chạy và thoát LHM trước khi mở bộ cài. Nếu nâng cấp từ 5.8.0, dùng cùng tài khoản Windows và chọn thư mục đã cài LHM Browser Native. Hồ sơ và giấy phép được lưu tại `%APPDATA%\com.lhmcrm.browser.native`.
3. Sau khi cài đặt, mở **LHM Browser Native**. Mục **Trình duyệt trên máy** hiển thị trình duyệt nào đã sẵn sàng.

Bộ cài phát hành dưới dạng EXE chưa ký Authenticode nên Windows SmartScreen có thể hiện cảnh báo về nhà phát hành. Nếu thiết bị áp dụng chính sách chặn cài đặt, hãy liên hệ quản trị viên.

## Kích hoạt giấy phép

Trong **Giấy phép**, chọn **Sao chép** cạnh **Mã cài đặt** và gửi mã qua kênh riêng cho bên cấp phép. Dán mã nhận được vào **Mã kích hoạt** rồi chọn **Kích hoạt giấy phép**. LHM xác thực chữ ký của mã ngoại tuyến. Khi gia hạn, nhập mã mới được cấp cho cùng mã cài đặt.
