# LHM Browser Native 5.9.4 cho Windows x64

Ứng dụng quản lý hồ sơ Chrome, Edge và Firefox đã cài trên máy. Mỗi hồ sơ có thư mục dữ liệu riêng. Bản thử nghiệm dùng tính năng Camoufox cần gói trình duyệt riêng. Gói này không đi kèm bộ cài.

## Trước khi cài hoặc cập nhật

1. Đối chiếu SHA-256 của bộ cài với dòng trong tệp `SHA256SUMS`. Có thể dùng lệnh PowerShell bên dưới. Bản ứng viên hiện chưa có chữ ký Authenticode. Nếu Windows chặn bộ cài hoặc mã băm khác, dừng cài và liên hệ nhà cung cấp.

   ```powershell
   Get-FileHash -Algorithm SHA256 -LiteralPath '.\LHM-Browser-Native-5.9.4-Setup-x64.exe'
   ```

2. Nếu đang dùng bản thương mại 5.9.1, đóng các hồ sơ và sao lưu dữ liệu cần giữ trước khi cập nhật. Thoát LHM. Dùng cùng tài khoản Windows và thư mục cài hiện tại. Ứng dụng thương mại giữ dữ liệu trong `%APPDATA%\com.lhmcrm.browser.native`. Bản QA có dữ liệu và giấy phép riêng.
3. Khi mở lại, kiểm tra mã cài đặt, thời hạn và danh sách hồ sơ. Nếu có dữ liệu bị thiếu, giữ nguyên thư mục cũ và liên hệ hỗ trợ trước khi tạo lại hồ sơ.

## Dùng thử và kích hoạt

Bản cài mới có 10 ngày dùng thử với tối đa 10 hồ sơ. Để mua hoặc gia hạn, mở **Giấy phép**, sao chép **Mã cài đặt** và chuyển riêng cho bên bán. Nhập mã nhận được vào **Mã kích hoạt**, chọn **Kích hoạt giấy phép**, rồi kiểm tra hạn dùng và số hồ sơ. Mã được xác minh ngoại tuyến và gắn với bản cài. Giữ kín mã kích hoạt.

## Làm việc với Google Ads

- Chọn **Tạo hồ sơ → Dùng trang Google Ads**. Đặt tên riêng, chọn trình duyệt và nhập đúng 10 chữ số của mã khách hàng. Chỉ gắn mã khi đã đối chiếu với khách hàng. Mỗi hồ sơ đã gắn mã sẽ giữ mã đó.
- Với hồ sơ Google Ads từ 5.9.1, chọn **Sửa**, áp dụng mẫu Google Ads rồi bổ sung mã khách hàng nếu ứng dụng yêu cầu. Tên có ký tự ẩn có thể cần đổi. Nếu hồ sơ cũ nằm trong thùng rác, khôi phục trước khi sửa.
- Ứng dụng kiểm tra tên và mã trùng trong kho hồ sơ hiện tại, kể cả thùng rác còn khôi phục được. Trước khi mở, đối chiếu mã trong hộp xác nhận. Sau khi đăng nhập, kiểm tra lại mã trong Google Ads trước khi thay đổi chiến dịch hay ngân sách. Ứng dụng không tự xác định tài khoản Google đang đăng nhập.
- Windows bảo vệ mã khách hàng khi lưu, nhưng mã vẫn hiển thị trong ứng dụng. Không ghi mật khẩu hoặc thông tin thanh toán vào tên, nhóm hay ghi chú.

## Bảo vệ dữ liệu

Đóng hồ sơ trước khi chọn **Sao lưu**. Giữ mật khẩu sao lưu ở nơi an toàn. Khôi phục sẽ thay thế dữ liệu trang web trong phạm vi bản sao lưu của cùng hồ sơ, trình duyệt và bản cài. Một số trang có thể yêu cầu đăng nhập lại. Bản sao lưu trong ứng dụng không thay thế bản sao dự phòng của toàn bộ máy.

Nếu đã nhập Camoufox hợp lệ, chọn **Trình duyệt → Kiểm tra cách ly**. Playwright dùng hai hồ sơ tạm và trang thử trên máy. Kết quả đạt cho biết 56 phép so sánh cookie, localStorage và IndexedDB đều đúng, kể cả sau khi mở lại. Phép thử không kiểm tra lưu lượng mạng, hồ sơ đang dùng hay nhận dạng thiết bị.
