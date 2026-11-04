# Creative-tool Desktop (Electron) — kế hoạch triển khai

Cập nhật: 2026-10-29

Đã chốt:
- **Người dùng:** phần mềm nội bộ, phát cho nhân sự cài trên máy. Chưa bán.
- **Đăng nhập:** giữ owner / member.
- **Ký số:** không đăng ký (không Apple Developer, không chứng chỉ Windows). Dùng bản chưa ký, có hướng dẫn cài.
- **Hệ điều hành:** Windows và macOS.

## 1. Mô hình

Một bộ cài duy nhất. Lần đầu mở, người dùng chọn một trong hai chế độ.

| Chế độ | Ai dùng | Chạy gì |
|---|---|---|
| **Máy chủ (Host)** | Owner, một máy trong team | Toàn bộ: database, worker, Chrome đăng nhập Flow / ChatGPT / Muse, ảnh và video |
| **Máy trạm (Client)** | Member | Chỉ cửa sổ app, nối vào máy chủ qua LAN, Tailscale hoặc Cloudflare Tunnel. Đăng nhập bằng tài khoản member. |

- Team dùng chung một kho video, một bộ tài khoản AI và một nguồn credit.
- Owner / member hoạt động như bản web hiện tại.
- Máy chủ có thể là máy ở văn phòng (IP nhà mạng, an toàn khi đăng nhập AI) hoặc VPS.
- Bản web/VPS vẫn chạy từ **cùng một bộ code**, chỉ khác biến môi trường.

```
Máy chủ: CreativeTool (Electron)
 ├─ cửa sổ app → http://127.0.0.1:<cổng>
 ├─ Postgres nhúng (không Docker)          ┐
 ├─ Next.js (standalone)                    │ tiến trình con
 ├─ Worker                                  ┘
 ├─ kèm: ffmpeg, Real-ESRGAN, yt-dlp, Claude Agent SDK
 └─ Chrome thật của máy (đăng nhập AI)

Dữ liệu (APP_DATA_DIR, người dùng chọn ổ):
 ├─ db\  generated\  backup\
 └─ browser\  (profile Chrome + kho tài khoản, khoá: đã mã hoá)
```

## 2. Các giai đoạn

| # | Việc | Thời gian |
|---|---|---|
| 1 | **Tách chỗ lưu dữ liệu:** `APP_DATA_DIR`, `APP_RESOURCES_DIR`. Không đặt thì chạy như cũ. | 2–3 ngày |
| 2 | **Database:** embedded-postgres; migration có đánh số, tự chạy khi mở hoặc cập nhật, backup trước khi chạy; `pg_dump` kèm theo thay cho `docker exec` | 3 ngày |
| 3 | **Lõi Electron:** một phiên duy nhất; khởi động Postgres → migration → Next → worker; icon khay; thoát an toàn (hỏi khi job tốn tiền đang chạy, tắt sạch cây tiến trình) | 4 ngày |
| 4 | **Công cụ kèm theo cho Windows và mac:** ffmpeg, yt-dlp, Real-ESRGAN, Claude SDK (để ngoài asar); tìm Chrome đã cài | 3 ngày |
| 5 | **Host / Client và lần mở đầu:** chọn chế độ, thư mục dữ liệu, tạo owner, nhập API key, đăng nhập AI, nhập dữ liệu từ bản cũ (`.ctbackup` + dump + `generated`), mời member (link + mã) | 4 ngày |
| 6 | **Bộ cài và cập nhật (chưa ký số):** electron-builder (Windows NSIS cài cho riêng user, mac DMG ký ad-hoc); build cả hai bản trên GitHub Actions; máy chủ phát bản mới cho máy trạm (`/desktop/latest`), Windows tự cập nhật, mac báo có bản mới kèm link tải | 3–4 ngày |
| 7 | **Riêng macOS:** khoá bí mật trong Keychain (`safeStorage`) thay DPAPI; đường dẫn Chrome; Real-ESRGAN trên Apple Silicon; quyền hệ thống | 3–4 ngày |
| 8 | **Kiểm thử trên máy sạch** (Windows và mac): cài đặt; làm trọn một video Social; đăng nhập AI; tắt giữa job; cập nhật bản 1 → 2 còn dữ liệu; Client nối Host | 5 ngày |

Tiến độ: giai đoạn 1 ✅ (f360672), 2 ✅ (609c6b5), 3 ✅ (d1ec834), 4 ✅ (e4bf79b; `npm run desktop:vendor` tải pg_dump + Real-ESRGAN cho OS đang chạy; yt-dlp app tự tải và tự cập nhật; Chrome tự tìm cả bản cài trong AppData), 5 ✅ (màn hình thiết lập Host/Client, nhập dữ liệu bản web, địa chỉ cho nhân sự ở icon khay; member vẫn do owner tạo ở Settings › Users), 6 ✅ (bộ cài Windows chưa ký + DMG mac ký ad-hoc, GitHub Actions, máy chủ phát bản mới cho máy trạm, Windows tự cập nhật — xem §6), 7 🧪 (đã viết, chờ chạy trên mac ở GitHub Actions — xem §7) — chạy thử: `npm run build` rồi `npm run desktop` (hoặc `npm run desktop:dev`). Dữ liệu mặc định ở `%APPDATA%/CreativeTool/data`; `CT_DATA_DIR` để chỉ thư mục khác; log ở `<data>/logs`.

**Tổng cộng khoảng 5–6 tuần.** Phần bản quyền / bán (license key, Lemon Squeezy hoặc Paddle, ký số) để sau, khi nào quyết định bán thì thêm khoảng 2 tuần.

## 3. Cài đặt khi chưa ký số (hướng dẫn cho nhân sự)

- **Windows:** lần đầu chạy bộ cài, Windows hiện "Windows protected your PC". Bấm **More info → Run anyway**. Nếu antivirus chặn thì thêm thư mục app vào danh sách cho phép.
- **macOS:** mở app lần đầu sẽ bị chặn. Vào **System Settings → Privacy & Security**, bấm **Open Anyway**. Chỉ cần làm một lần.
- **macOS 15 trở lên, máy trạm:** lần đầu mac hỏi "CreativeTool muốn tìm thiết bị trong mạng cục bộ". Bấm **Allow**, nếu không app không nối được máy chủ trong LAN. Lỡ bấm Don't Allow thì bật lại ở **System Settings → Privacy & Security → Local Network**.
- **Cập nhật trên mac:** bản chưa ký không tự cập nhật được. App báo có bản mới, nhân sự tải DMG từ máy chủ rồi kéo đè bản cũ. Dữ liệu không mất.
- **Nơi phát bộ cài:** máy chủ của team (trang `/desktop`), hoặc Google Drive nội bộ.

## 4. Rủi ro

- **Điều khoản của AI:** điều khiển Flow, ChatGPT web và Muse web bằng trình duyệt có thể trái điều khoản của họ. Ưu tiên kết nối bằng API (fal, OpenAI, Claude, Muse Image API) khi có thể.
- **Antivirus:** bản chưa ký dễ bị báo nhầm hơn, vì app điều khiển Chrome.
- **Bản chưa ký** chỉ nên phát trong nội bộ. Nếu sau này bán thì phải ký số.
- **Máy chủ:** cần khoảng 16 GB RAM; upscale cần GPU.

## 5. Nguyên tắc

- Mỗi giai đoạn làm trên nhánh `electron`. Bản web/VPS hiện tại phải chạy y nguyên sau mỗi bước.
- Không thêm logic riêng cho desktop vào giữa code nghiệp vụ. Khác biệt chỉ nằm ở biến môi trường và thư mục `desktop/`.

## 6. Phát hành bản mới

1. **Tạo bản:** chạy `git tag desktop-v0.2.0` rồi `git push origin desktop-v0.2.0`.
   - GitHub Actions (`.github/workflows/desktop.yml`) build bộ cài Windows (`.exe` + `latest.yml`) và mac Apple silicon (`.dmg`), rồi đưa lên một GitHub Release.
   - Số trong tag thành số phiên bản của app.
2. **Máy chủ nhận bản mới:**
   - Có GitHub token: máy chủ tự chép bản mới nhất vào `<data>/releases`, 4 giờ một lần, hoặc ngay khi bấm icon khay › Updates › Check for updates.
     - Token nhập ở màn hình thiết lập, mục *Updates from GitHub*.
     - Dùng loại fine-grained, chỉ cấp quyền *Contents: read-only* trên repo này.
   - Không có token: tải các file của Release về rồi chép vào thư mục đó (icon khay › Updates › Releases folder). Với Windows phải chép cả `latest.yml`.
3. **Cập nhật:**
   - Máy chủ và máy trạm Windows tự tải bản mới qua máy chủ, rồi cài khi thoát app hoặc khi bấm *Restart to update*. Nếu đang có job tốn tiền, app vẫn hỏi trước khi thoát.
   - Mac: app báo có bản mới và tải DMG. Nhân sự kéo bản mới đè lên bản cũ; dữ liệu giữ nguyên.
4. **Cài lần đầu cho nhân sự:** mở `http://<máy chủ>:3210/desktop` trong trình duyệt và đăng nhập. Icon khay của máy chủ có mục *Copy download page for staff*.
5. **Build thử trên máy:** chạy `npm run build`, rồi `npm run desktop:vendor`, rồi `npm run desktop:pack`.
   - Bộ cài nằm trong `release-build/`.
   - Windows cài vào `%LOCALAPPDATA%\Programs\creative-tool`. Gỡ cài đặt không xoá dữ liệu.

Ghi chú kỹ thuật:
- Không dùng asar: Next, worker, Postgres, ffmpeg và Claude Code đều chạy từ file thật.
- Turbopack tạo các link `.next/node_modules/<tên>-<mã>`. `desktop/after-pack.cjs` thay chúng bằng các gói nhỏ trỏ sang `node_modules` của app.
- Bộ cài Windows nặng khoảng 440 MB; riêng Claude Code chiếm 249 MB.

## 6b. License key (mỗi người một key)

Mỗi người cài app tự chạy một mình (chế độ Máy chủ, tắt staff access) và nhập key riêng. Thu hồi key của ai thì app trên máy người đó khoá.

- **Nơi cấp key:** một VPS Linux nhỏ, chạy bằng Docker (`deploy/license/`, hướng dẫn trong README).
  - Server license `scripts/license-server.ts` được đóng gói thành một file bằng `npm run license:bundle`.
  - Postgres chỉ chứa key; Caddy lo HTTPS và chỉ mở `/api/license/*` và `/admin/*`; có sao lưu mỗi ngày.
  - Quản lý key ở trang Settings › Licenses của app trên máy owner, gọi lên VPS bằng `LICENSE_ADMIN_URL` và `LICENSE_ADMIN_TOKEN` (`lib/license/remote.ts`).
  - Bản web nào có `LICENSE_SIGNING_KEY` cũng tự cấp key được.
- **App:** lần đầu mở, cửa sổ license hỏi key. Sau đó cứ 15 phút app gia hạn giấy phép tạm, loại có chữ ký Ed25519 và hạn 3 ngày.
  - Thu hồi: app khoá trong 15 phút nếu online, tối đa 3 ngày nếu offline.
  - Khi khoá, job đang chạy được chạy xong rồi worker và web dừng, nhưng dữ liệu không bị xoá. Nhập key hợp lệ thì app khởi động lại.
  - `proxy.ts` cũng tự kiểm tra (`lib/license/gate.ts`): trang và API trả về 423.
- **Máy đã cài từ trước:** được 14 ngày để nhập key, có nút *Later*.
- **Bản cập nhật:** đi qua server license bằng giấy phép tạm, nên không máy nào cần GitHub token. Key bị thu hồi thì không nhận bản mới.
- **Cài không người ngồi máy:** đặt biến `CT_LICENSE_KEY`. Key này vẫn được kiểm tra với server như key gõ tay.
- **Bật cho bản cài:**
  1. Dựng VPS theo `deploy/license/README.md`. Khóa ký `LICENSE_SIGNING_KEY` phải giống bản dev.
  2. Trên GitHub đặt biến `CT_LICENSE_SERVER` (địa chỉ VPS) và secret `CT_SMOKE_LICENSE_KEY` (key cho bước kiểm tra trong CI, cho nhiều máy).
  3. Gắn tag bản mới.
  - Chưa đặt `CT_LICENSE_SERVER` thì bản cài không đòi key.
- **Giới hạn:** code app nằm trên máy người dùng, người rành kỹ thuật vẫn sửa được để bỏ kiểm tra. License chặn người dùng bình thường, không chặn tuyệt đối.

## 7. Riêng macOS

- **Khoá bí mật:** khoá chính của kho bí mật (API key, proxy, đăng nhập ChatGPT · direct) nằm trong Keychain, mục *CreativeTool vault*; `vault.key` chỉ ghi tên mục đó. Token GitHub của máy chủ cũng nằm trong Keychain (mục *CreativeTool update token*).
  - Ghi qua lệnh `security` của Apple, không qua `safeStorage` của Electron: bản chưa ký có chữ ký ad-hoc đổi theo từng phiên bản, nên với `safeStorage` mac sẽ hỏi mật khẩu Keychain sau mỗi lần cập nhật.
  - Vì cùng lý do, cửa sổ app chạy với `use-mock-keychain`: cookie đăng nhập của cửa sổ không dùng Keychain.
  - Bản cũ đã có `vault.key` dạng thường: lần đọc đầu tiên tự chuyển khoá vào Keychain.
  - Keychain không trả lời (ví dụ chạy qua SSH khi Keychain đang khoá): khoá mới được giữ trong `vault.key`, chỉ chủ máy đọc được, như trên Linux.
- **Icon thanh menu:** `desktop/assets/trayTemplate.png` (+ `@2x`), mac tự đổi màu theo nền sáng / tối.
- **Mạng LAN:** `NSLocalNetworkUsageDescription` trong Info.plist (electron-builder `mac.extendInfo`).
- **Công cụ trên chip Apple:** Real-ESRGAN cho mac là bản universal (x86_64 + arm64). electron-builder ký ad-hoc cả gói `.app`, gồm các công cụ kèm theo. Công cụ app tự tải lúc chạy (yt-dlp) được gỡ cờ quarantine và ký ad-hoc nếu chưa có chữ ký (`lib/tools/install.ts`).
- **Kiểm thử trên GitHub Actions** (cả Windows và mac, chạy trước khi tạo Release):
  - `scripts/desktop-smoke.mjs`: các công cụ trong bản đóng gói chạy được (ffmpeg, pg_dump, Real-ESRGAN, Claude Code, Postgres), chữ ký mac hợp lệ, app khởi động làm máy chủ trên thư mục dữ liệu trống và trả lời `/api/health`, `--quit` tắt sạch (cả Postgres).
  - `scripts/desktop-vault-check.ts` (mac): một tiến trình tạo khoá trong Keychain và mã hoá, tiến trình khác mở được.
  - Chạy thử trên máy: `node scripts/desktop-smoke.mjs` sau `npm run desktop:pack`.
- **Chọn thư mục dữ liệu trong Documents, Desktop hoặc ổ ngoài:** mac sẽ hỏi quyền truy cập thư mục một lần. Thư mục mặc định (`~/Library/Application Support/CreativeTool/data`) không bị hỏi.
