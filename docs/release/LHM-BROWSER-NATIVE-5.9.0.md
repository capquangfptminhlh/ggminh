# LHM Browser Native 5.9.0

LHM Browser Native quản lý hồ sơ trên Google Chrome, Microsoft Edge và Mozilla Firefox đã cài trên Windows x64.

## Sao lưu và khôi phục dữ liệu hồ sơ

1. Đóng hồ sơ và đợi trạng thái **Đã đóng**. Chọn **Sao lưu** trên hàng của hồ sơ.
2. Nhập mật khẩu từ 12 đến 256 ký tự rồi chọn **Tạo bản sao lưu**. LHM mã hóa bản sao lưu và giữ nó trong dữ liệu ứng dụng trên máy.
3. Để quay về một bản đã lưu, chọn bản đó, nhập mật khẩu, rồi chọn **Khôi phục dữ liệu** và đọc xác nhận Windows. Khôi phục thay thế dữ liệu trang web thuộc phạm vi sao lưu của hồ sơ. Bạn có thể cần đăng nhập lại vào trang web.

Bản sao lưu dùng cho cùng hồ sơ, trình duyệt và bản cài LHM. Mỗi hồ sơ chứa tối đa 10 bản. Mỗi bản chứa tối đa 32 MiB và 1.200 tệp dữ liệu. Phạm vi gồm cookie và kho lưu trữ trang web được hỗ trợ, bao gồm `localStorage` và `IndexedDB`. Tải xuống, dấu trang, tiện ích và mật khẩu đã lưu được quản lý riêng trong trình duyệt.

## Cài đặt hoặc nâng cấp

1. Tải `LHM-Browser-Native-5.9.0-Setup-x64.exe` cùng `SHA256SUMS` và đối chiếu SHA‑256 của bộ cài.

   ```powershell
   Get-FileHash -Algorithm SHA256 -LiteralPath '.\LHM-Browser-Native-5.9.0-Setup-x64.exe'
   ```

2. Đóng các hồ sơ đang chạy và thoát LHM. Khi nâng cấp từ 5.8.1, dùng cùng tài khoản Windows và cài vào thư mục ứng dụng hiện tại. Dữ liệu và giấy phép dùng thư mục `%APPDATA%\com.lhmcrm.browser.native`.
3. Nếu cần kích hoạt hoặc gia hạn, dùng **Mã cài đặt** trong mục **Giấy phép** để xin mã từ bên cấp phép. LHM xác thực chữ ký của mã ngoại tuyến.

Bộ cài chưa ký Authenticode nên Windows SmartScreen có thể hiển thị cảnh báo về nhà phát hành.
