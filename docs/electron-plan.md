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

Tiến độ: giai đoạn 1 ✅ (f360672), 2 ✅ (609c6b5), 3 ✅ (d1ec834), 4 ✅ (e4bf79b; `npm run desktop:vendor` tải pg_dump + Real-ESRGAN cho OS đang chạy; yt-dlp app tự tải và tự cập nhật; Chrome tự tìm cả bản cài trong AppData), 5 ✅ (màn hình thiết lập Host/Client, nhập dữ liệu bản web, địa chỉ cho nhân sự ở icon khay; member vẫn do owner tạo ở Settings › Users) — chạy thử: `npm run build` rồi `npm run desktop` (hoặc `npm run desktop:dev`). Dữ liệu mặc định ở `%APPDATA%/CreativeTool/data`; `CT_DATA_DIR` để chỉ thư mục khác; log ở `<data>/logs`.

**Tổng cộng khoảng 5–6 tuần.** Phần bản quyền / bán (license key, Lemon Squeezy hoặc Paddle, ký số) để sau, khi nào quyết định bán thì thêm khoảng 2 tuần.

## 3. Cài đặt khi chưa ký số (hướng dẫn cho nhân sự)

- **Windows:** lần đầu chạy bộ cài, Windows hiện "Windows protected your PC". Bấm **More info → Run anyway**. Nếu antivirus chặn thì thêm thư mục app vào danh sách cho phép.
- **macOS:** mở app lần đầu sẽ bị chặn. Vào **System Settings → Privacy & Security**, bấm **Open Anyway**. Chỉ cần làm một lần.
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
