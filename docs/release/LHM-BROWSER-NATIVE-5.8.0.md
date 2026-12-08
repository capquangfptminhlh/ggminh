# LHM Browser Native 5.8.0

LHM Browser Native quản lý hồ sơ cho Google Chrome, Microsoft Edge và Mozilla Firefox đã cài trên Windows x64. Mỗi hồ sơ lưu cookie, phiên đăng nhập và dữ liệu website trong thư mục riêng trên máy.

## Cài đặt

1. Tải `LHM-Browser-Native-5.8.0-Setup-x64.exe` và tệp `SHA256SUMS` đi kèm từ kênh phát hành chính thức. Mở PowerShell trong thư mục chứa bộ cài và đối chiếu kết quả với dòng ghi tên tệp EXE trong `SHA256SUMS`.

   ```powershell
   Get-FileHash -Algorithm SHA256 -LiteralPath '.\LHM-Browser-Native-5.8.0-Setup-x64.exe'
   ```

2. Khi giá trị SHA-256 khớp, mở bộ cài và làm theo hướng dẫn. Bộ cài NSIS chưa có chữ ký Authenticode nên Windows SmartScreen có thể hiện cảnh báo về nhà phát hành. Nếu chính sách của thiết bị chặn cài đặt, hãy liên hệ quản trị viên.
3. Mở **LHM Browser Native**. Mục **Trình duyệt trên máy** cho biết những trình duyệt nào đã sẵn sàng. Hãy cài trình duyệt bạn muốn dùng nếu mục này hiển thị **Chưa cài**.

## Tạo, mở và kiểm tra hồ sơ

1. Chọn **Tạo hồ sơ**, nhập tên, chọn trình duyệt, nhập một địa chỉ HTTP hoặc HTTPS đầy đủ vào **Trang khởi động** rồi chọn **Lưu hồ sơ**. Để dùng trình duyệt khác, hãy tạo hồ sơ mới.
2. Chọn **Mở** để mở phiên duyệt riêng. Dùng **Đóng** và đợi trạng thái **Đã đóng** trước khi sửa hoặc cho hồ sơ vào thùng rác. Nếu trình duyệt hiện hộp thoại xác nhận, hãy xử lý trong cửa sổ trình duyệt rồi chọn **Thử đóng lại** nếu cần.
3. Bật **Chặn mặc định vị trí, camera và micrô** nếu muốn từ chối mặc định các yêu cầu mới. Thay đổi có hiệu lực vào lần mở hồ sơ tiếp theo và giữ lại ngoại lệ đã đặt cho từng website. Bỏ chọn sau khi đã bật để trình duyệt hỏi khi có yêu cầu mới.
4. Chọn **Kiểm tra** cạnh hồ sơ để đối chiếu cấu hình và đường dẫn dữ liệu cục bộ. LHM chỉ kiểm tra đường dẫn và thuộc tính tệp, không đọc nội dung cookie. Hồ sơ mới có thể hiện **Chưa có thư mục dữ liệu trình duyệt**. Nếu phát hiện vấn đề về lưu trữ, LHM sẽ chặn mở hồ sơ. Việc xác định các tài khoản có liên kết với nhau nằm ngoài phạm vi kiểm tra.

Nếu cùng một hồ sơ mở thất bại ít nhất 3 lần trong một phút, LHM hiện lỗi của lần thử gần nhất và nhắc kiểm tra lỗi trước khi thử lại. Cảnh báo chỉ dựa trên lỗi mở hồ sơ mà LHM ghi nhận. Hoạt động trong website và điểm rủi ro của Google nằm ngoài phạm vi cảnh báo.

## Dùng thử và kích hoạt Starter

- Bản dùng thử tự bắt đầu khi mở LHM lần đầu, kéo dài **10 ngày** và cho phép tối đa **10 hồ sơ** trong danh sách.
- Trong mục **Giấy phép**, chọn **Sao chép** cạnh **Mã cài đặt** và gửi mã đó cho bên cấp phép qua kênh riêng. Dán mã nhận được vào **Mã kích hoạt** rồi chọn **Kích hoạt giấy phép**. Ứng dụng xác thực mã Starter ngoại tuyến và hiển thị thời hạn cùng giới hạn hồ sơ. Nhập mã mới được cấp cho cùng mã cài đặt khi gia hạn.
- Khi hết thời gian dùng thử hoặc giấy phép hết hạn, bạn vẫn có thể xem danh sách và đóng hồ sơ đang mở. Tạo, mở và khôi phục hồ sơ cần giấy phép còn hiệu lực hoặc thời gian dùng thử còn hạn.

## Dữ liệu và phạm vi

- Hồ sơ trong **Thùng rác** có thể **Khôi phục** trong 30 ngày nếu còn chỗ trong giới hạn hồ sơ. Ứng dụng dọn dữ liệu đã quá hạn khôi phục khi khởi động.
- Bộ gỡ cài đặt giữ dữ liệu hồ sơ và giấy phép trong thư mục `%APPDATA%\com.lhmcrm.browser.native` của tài khoản Windows.
- Bản Native dùng trình duyệt gốc với kết nối trực tiếp. Proxy do LHM quản lý, tùy chỉnh dấu vân tay, tự động hóa, API và đồng bộ hồ sơ qua đám mây nằm ngoài phạm vi phiên bản này.

## Tình trạng kiểm thử

Ở vòng RC1, đội phát triển đã kiểm thử 12 bước bằng dữ liệu mô phỏng trên máy phát triển. Các bước gồm cài đặt, dùng thử, kích hoạt và gia hạn bằng khóa thương mại, kiểm tra hai hồ sơ Chrome mở cùng website với cookie riêng, khôi phục hồ sơ và gỡ cài đặt. Tùy chọn quyền website đã được kiểm tra trên Chrome, Edge và Firefox. Cài đặt tương tác trên máy Windows sạch độc lập và nâng cấp giữa hai bản thương mại vẫn chờ nghiệm thu.
