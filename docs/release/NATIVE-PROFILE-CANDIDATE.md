# Bản ứng viên LHM Browser Native

Bản ứng viên quản lý hồ sơ Chrome, Edge và Firefox đã cài trên Windows. Mỗi hồ sơ có thư mục dữ liệu riêng và dùng trình duyệt được chọn khi tạo. Người dùng có thể đặt quyền mặc định cho vị trí, camera và micrô. Bản này có định danh cài đặt và thư mục dữ liệu riêng.

1. Dùng luồng tạo, mở và đóng hồ sơ với dữ liệu giả lập để xác nhận trình duyệt đúng lựa chọn, nhả khóa sau khi đóng và áp dụng tùy chọn quyền khi mở lại.
2. Đóng gói bộ cài QA với khóa công khai thử nghiệm. Kiểm tra cài, mở giao diện, kích hoạt, mở lại ứng dụng và gỡ cài trên môi trường thử.
3. Dùng khóa công khai thương mại đã được xác nhận để tạo đúng bộ cài ứng viên giao khách. Nghiệm thu trên Windows sạch với luồng cài mới, cấp phép ngoại tuyến, gia hạn, hết hạn, nâng cấp và gỡ cài. Lưu SHA-256 của bộ cài nghiệm thu.
4. Phát hành bộ cài đã nghiệm thu cùng hướng dẫn, phiên bản và SHA-256.

Khóa riêng và mã kích hoạt chỉ được xử lý ở nơi cấp phép. Khóa công khai cùng SHA-256 được dùng để kiểm tra đúng nhà cấp phép trong bộ cài.

## Đóng gói bản giao khách

Chạy trên Windows với các gói phát triển của repo đã cài. Dùng khóa công
khai Ed25519 của bên bán và giá trị SPKI SHA-256 đã đối chiếu với bên cấp.

```powershell
node tools/build-native-windows.js --mode commercial `
  --issuer-public-key 'D:\ReleaseInputs\issuer-public.pem' `
  --issuer-spki-sha256 '<64 ký tự hex viết thường>' `
  --output 'D:\ReleaseBuilds\lhm-native-rc1'
```

Lệnh cần một thư mục đầu ra mới. Tệp `out/native-package-evidence.json`
ghi SHA-256 của bộ cài và nội dung gói đã đối chiếu. Dùng đúng bộ cài này
khi nghiệm thu trên Windows sạch. Bản QA có mã ứng dụng, thư mục dữ liệu
và khóa cấp phép riêng.

## Cấp và gia hạn giấy phép

Bản Native dùng gói Starter, cấp ngoại tuyến và gắn với mã cài đặt của
khách. Chạy công cụ dưới đúng tài khoản Windows đã khởi tạo khóa. Khóa
riêng mã hóa và mật khẩu bọc bằng DPAPI nằm trong vùng riêng của tài khoản
đó. Chuẩn bị phương án khôi phục khóa trước khi thay máy hoặc xóa tài
khoản Windows.

```powershell
$edition = 'D:\ReleaseBuilds\lhm-native-rc1\stage\src\native\edition.json'
$ledger = 'D:\LHM-Private\native-ledger.json'
./tools/Invoke-NativeLicenseAdmin.ps1 -Edition $edition -Ledger $ledger `
  -Action Add -CustomerName '<tên khách>' -InstallationId '<mã cài đặt>'
./tools/Invoke-NativeLicenseAdmin.ps1 -Edition $edition -Ledger $ledger `
  -Action Issue -CustomerId '<ID từ lệnh Add>' -Days 30 -MaxProfiles 20
./tools/Invoke-NativeLicenseAdmin.ps1 -Edition $edition -Ledger $ledger `
  -Action Renew -LicenseId '<ID từ lệnh Issue>' -Days 30
```

Giữ tệp `.native-edition.json` cạnh sổ khách hàng để công cụ đối chiếu
khóa của đúng bộ cài. Chuyển mã kích hoạt cho khách qua kênh riêng. Bản
này áp dụng thời hạn trong mã đã ký. Gia hạn sẽ cấp mã mới cho cùng bản cài.

## Kết quả RC1

Bộ cài Windows x64 `LHM-Browser-Native-5.8.0-Setup-x64.exe` có SHA-256
`6d978d3ec0c5cca0218316b5e13772f9ee848de1e56ae9f18d29fe29327187e3`.
Phần kiểm thử trên máy phát triển đạt 12 bước với dữ liệu giả lập, gồm
cài đặt, dùng thử, cấp phép bằng khóa thương mại, gia hạn, tách cookie
giữa hai hồ sơ Chrome mở cùng website, khôi phục hồ sơ và gỡ cài. Kiểm
tra nội dung gói và thông báo quyền website đạt trên Chrome, Edge và Firefox.

Trạng thái phát hành vẫn là ứng viên. Luồng cài đặt tương tác trên máy
Windows sạch độc lập và nâng cấp giữa hai bản thương mại chưa có kết quả.
Bộ cài RC1 chưa ký Authenticode.
