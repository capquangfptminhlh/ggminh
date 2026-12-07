# Ghi chú phát hành — LHM Ads Browser 5.8.0 Preview

**Nền tảng:** Windows x64.
**Trạng thái:** bản **Preview** — chưa phải bản phát hành thương mại
chính thức.

> **Đọc trước khi dùng.** Bản 5.8.0 Preview đã qua kiểm thử tự động
> và đo kiểm trong môi trường kiểm thử, nhưng **chưa được nghiệm
> thu sau khi cài đặt trên máy Windows độc lập** (cổng nghiệm thu
> Gate 3 của dự án chưa thực hiện). Ở giai đoạn này, bản Preview
> dùng cho thử nghiệm nội bộ có giám sát. Việc dùng thử với khách
> thật chỉ bắt đầu sau khi bản cài qua được kiểm thử tối thiểu trên
> máy độc lập, kèm công khai rõ các tính năng chưa hỗ trợ — các giới
> hạn đó được liệt kê ngay trong tài liệu này và đầy đủ hơn ở
> chương 7 của Sổ tay người dùng ("Những gì sản phẩm KHÔNG hứa").

## Tệp cài đặt của bản này

| Mục | Giá trị |
| --- | --- |
| Tên tệp | `LHM-Ads-Browser-5.8.0-Preview-Setup-x64.exe` |
| Kích thước và SHA-256 | Theo `release-evidence.json` của đúng lượt build bộ cài |

Bộ cài Preview có thể chưa ký Authenticode và Windows có thể hiện
cảnh báo SmartScreen. Hãy đối chiếu kích thước và SHA-256 với hồ sơ
đi kèm bộ cài. Nếu Windows hoặc tổ chức chặn cài đặt, kiểm tra nguồn
tệp và chính sách của máy trước khi tiếp tục.

## Có gì mới so với bản 5.7.0

**Hồ sơ Camoufox có danh tính ghim theo từng hồ sơ.** Khi tạo hồ
sơ Camoufox, ứng dụng dùng công cụ sinh danh tính chính thức của
Camoufox để cấp một danh tính và ghim vào hồ sơ đó. Nếu tại thời
điểm tạo, công cụ sinh hoặc engine chưa sẵn sàng, hồ sơ vẫn được
tạo nhưng **không** kèm danh tính đã ghim, và ứng dụng ghi rõ trạng
thái này trên hồ sơ thay vì im lặng; một danh tính sinh ra không
hợp lệ sẽ không được gắn vào hồ sơ. Hồ sơ tạo từ trước có thể cấp
danh tính bằng nút **Cấp danh tính** trong ứng dụng. Sau khi tạo hồ
sơ, ứng dụng thông báo kết quả cấp danh tính kèm việc bạn có thể
làm tiếp theo.

**Nhập engine Camoufox từ ZIP.** Engine được cung cấp riêng cho đợt
thử nghiệm. Khi đã nhận đúng gói, vào **Công cụ → Engine → Chọn file ZIP
Camoufox**.

| Mục | Giá trị |
| --- | --- |
| Tên tệp ZIP | `camoufox-156.0.1-win.x86_64-lhm-clean508.zip` |
| SHA-256 | `2d1d7713797dfeca01533a098a1d00ad312bb3d73697ca5f110381ef522fdebb` |

Các bản thử trước có thể trùng tên ZIP. Ứng dụng đối chiếu mã băm
ghim của ZIP và từng tệp trong gói. Camoufox hỗ trợ duyệt web thủ
công qua kết nối trực tiếp trong bản Preview.

**Lịch sử cảnh báo lưu trên máy.** Ứng dụng lưu thời điểm, hồ sơ và nội dung quan sát để bạn xem lại. Nếu tệp trạng thái hỏng, ứng dụng hiển thị lỗi đọc dữ liệu.

**API cục bộ giảm dữ liệu trả ra.** API cục bộ không còn trả về
ghi chú của hồ sơ và toàn bộ dữ liệu danh tính của hồ sơ qua HTTP;
thay vào đó chỉ trả thông tin nguồn gốc của danh tính (định dạng,
phiên bản, công cụ sinh, thời điểm sinh). Đường dữ liệu đầy đủ qua
giao diện ứng dụng không thay đổi.

**Xóa vĩnh viễn hồ sơ xóa đủ bốn vùng lưu trữ.** Khi một hồ sơ bị
xóa vĩnh viễn, dữ liệu của nó được xóa ở cả bốn vùng lưu trữ của
ứng dụng — gồm vùng hồ sơ Camoufox và vùng tiện ích mở rộng. Các
bản dựng trước của dòng 5.8 chỉ dọn hai vùng, khiến dữ liệu của hồ
sơ Camoufox đã xóa vẫn còn trên đĩa; lỗi này đã được sửa và có
kiểm thử ghim lại. Sao lưu và khôi phục cấu hình cũng đã qua diễn
tập kiểm chứng: khôi phục đúng nội dung đã sao lưu, mật khẩu sai
hoặc tệp sao lưu bị sửa dù một byte đều bị từ chối.

**License bền hơn khi tệp trạng thái hỏng.** Nếu tệp trạng thái
license trên máy bị hỏng, ứng dụng không còn dừng khi khởi động;
trạng thái được báo là không hợp lệ và việc dùng tính năng bị
chặn theo đúng chính sách, và việc kích hoạt lại bằng license hợp
lệ sẽ tự khôi phục.

**Trải nghiệm lần đầu rõ ràng hơn.** Hộp thoại Nguồn trình duyệt ghi rõ gói Camoufox cần nhập, cách nhận biết tệp và trạng thái sau khi kiểm tra. Màn hình Giấy phép chỉ dẫn cách lấy mã cài đặt và nhập mã đã được cấp.

## Giới hạn đã biết của bản Preview

Danh sách đầy đủ nằm ở chương 7 của Sổ tay người dùng. Các điểm
chính:

- **Chưa nghiệm thu trên máy Windows độc lập** (Gate 3): bản cài
  chưa được cài và kiểm chứng trên một máy Windows thật ngoài môi
  trường CI, gồm cả hành vi với Windows Defender và dữ liệu còn
  lại sau khi gỡ cài đặt.
- **Phạm vi kiểm chứng.** Các bài thử lưu trữ đã chạy với hồ sơ giả lập. Chúng xác nhận dữ liệu được cách ly trong các kịch bản đã thử.
- **Cập nhật theo yêu cầu.** Ứng dụng kiểm tra khi bạn bấm. Tải bản cập nhật cần manifest có chữ ký hợp lệ và bộ cài khớp SHA-256. Luồng cập nhật thực tế cho khách vẫn cần nghiệm thu.
- **Camoufox được nhập riêng:** dùng ZIP có đúng SHA-256 ở bảng trên.
  Bản Preview không kèm engine trong bộ cài.

## Bắt đầu sử dụng

Bản Preview dùng thử 10 ngày với tối đa 10 hồ sơ. Sau khi hết hạn, cần
mã có chữ ký của đơn vị phát hành để tạo hồ sơ hoặc mở phiên mới. Ứng dụng
kiểm tra mã tương ứng với mã cài đặt ngay trên máy. Xác minh trực tuyến đang tắt
ở bản Preview. Mở **Công cụ → Giấy phép & gia hạn** để lấy mã cài đặt
và nhập mã kích hoạt đã nhận.

Xem chương 1 của Sổ tay người dùng để biết cách cài đặt và chương 7
để biết phạm vi kiểm chứng. Các kết quả kiểm tra cục bộ không xác nhận
kết quả phía các nền tảng quảng cáo.

---

## Phụ lục biên tập — nguồn của các khẳng định (xóa trước khi công bố)

| Khẳng định | Nguồn |
| --- | --- |
| Trạng thái Preview, chưa nghiệm thu máy Windows độc lập | Hiến pháp §12 (Gate 3 chưa có bằng chứng); `docs/customer-guide/README.md`; chương 7 §7.5 |
| SHA-256 và kích thước tệp cài đặt | `release-evidence.json` trong artifact `LHM-Release-Evidence-Windows` của lượt build cung cấp đúng bộ cài |
| Bản cài chưa ký Authenticode theo lựa chọn của bên bán | Quyết định của chủ dự án ghi ngày 2026-10-22; hướng dẫn SmartScreen ở chương 1 §1.1 của Sổ tay |
| Nhập Camoufox bằng ZIP ghim SHA-256 và xác minh từng tệp | `src/engine/camoufoxPinnedManager.js`, `src/engine/camoufoxPinnedZip.js` và `docs/CAMOUFOX-SOURCE-BACKED-CANDIDATE.md` |
| Preview dùng thử 10 ngày, tối đa 10 hồ sơ và tắt xác minh trực tuyến | `src/licensing/enforcement.js` và `resources/license-authority/authority.json` |
| Bản Preview không đóng gói engine Camoufox thương mại | Điều kiện kiểm tra staging trong workflow đóng gói (thư mục engine đóng gói không chứa tệp engine thương mại ở bản Preview) |
| Cảnh báo hợp nhất theo định dạng bằng chứng; lịch sử lưu bền; hỏng tệp báo lỗi | `src/health/` + `src/monitor/warningService.js`; `src/monitor/warningHistory.js` (projection whitelist, retention, trạng thái lỗi khi hỏng) |
| API không trả ghi chú và dữ liệu danh tính qua HTTP | `src/api/server.js` (`apiProfile()` thay blob danh tính bằng metadata nguồn gốc có `redacted: true`) |
| Xóa vĩnh viễn đủ bốn vùng lưu trữ | `src/db/store.js`: `PROFILE_DATA_ROOTS` (dòng 25), dùng ở `cleanupTrashedFolders` và `deleteProfile`; kiểm thử `test/profile-deletion-backup-drill.js` |
| Diễn tập sao lưu/khôi phục; sai mật khẩu hoặc sửa tệp bị từ chối | Kiểm thử diễn tập agent-17 trên đường sao lưu thật (`ConfigBackup`) |
| License hỏng không dừng ứng dụng, chặn theo chính sách | Sửa lỗi agent-18 trong `src/licensing/`; ma trận trạng thái `test/license-state-matrix.js` |
