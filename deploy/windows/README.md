# Đưa Creative-tool lên Windows VPS

Hướng dẫn cho người cài đặt. Làm theo thứ tự; mỗi bước có cách kiểm tra.

## Kiến trúc

```
Internet ──HTTPS──> Caddy (cổng 80/443, Windows service)
                       │  ghi đè X-Forwarded-For bằng IP thật
                       ▼
                 web: next start (127.0.0.1:3000)   ┐  PM2, chạy trong phiên
                 worker: scripts/worker.ts          ┘  đăng nhập của user Windows
                       │                               (cần thấy cửa sổ Chrome)
                       ▼
                 PostgreSQL 16 (127.0.0.1:5432)
```

- App và worker **không** chạy dạng Windows service: worker mở cửa sổ Chrome cho Flow / ChatGPT, mà service (session 0) không hiện được cửa sổ. PM2 được bật khi user đăng nhập (Task Scheduler), máy khởi động lại thì tự đăng nhập (Autologon).
- Cổng 3000 và 5432 chỉ nghe trên 127.0.0.1: từ ngoài chỉ vào được qua Caddy.

## 0. Chuẩn bị

- **VPS Windows Server 2019/2022**, 4–8 vCPU, 16 GB RAM, SSD 150 GB+ (thêm một ổ D: cho backup nếu được).
- **Tên miền**: tạo bản ghi DNS `A` cho `app.tenmien.com` trỏ về IP VPS.
- Trên máy hiện tại, tải về 2 bản backup (Settings › Backup):
  1. **Database › Back up now › Download** → file `creative-....dump`
  2. **Accounts and settings › Download backup** (đặt mật khẩu) → file `.ctbackup`
- Chép thư mục `public\generated` (ảnh/video đã làm, ~2 GB) — sẽ đặt vào VPS ở bước 3.

## 1. Cài phần mềm trên VPS (Remote Desktop vào VPS)

| Phần mềm | Ghi chú |
|---|---|
| Node.js 24 LTS | nodejs.org, bản Windows x64 |
| Git | git-scm.com |
| Google Chrome | bản thường |
| PostgreSQL 16 | enterprisedb.com — nhớ mật khẩu user `postgres`; chỉ cần Server + Command Line Tools |
| Caddy | caddyserver.com/download (Windows amd64) → đổi tên thành `caddy.exe`, đặt vào `C:\caddy\` |

## 2. Lấy code

```powershell
cd C:\
git clone <địa chỉ repo private> creative-tool
cd C:\creative-tool
```

## 3. Cài đặt (một lệnh)

PowerShell **Run as Administrator**, đăng nhập bằng user Windows sẽ chạy app:

```powershell
cd C:\creative-tool
powershell -ExecutionPolicy Bypass -File deploy\windows\setup.ps1 -Domain app.tenmien.com -Email ban@tenmien.com -RestoreDump C:\path\creative-....dump
```

Script sẽ: kiểm tra phần mềm → tạo database + user `creative` với mật khẩu ngẫu nhiên → tạo `.env.local` → `npm ci` → khôi phục database từ file `.dump` → tạo bảng → build → cài Caddy làm service + mở tường lửa 80/443 → chạy app và worker bằng PM2 → đặt lịch bật PM2 khi đăng nhập → kiểm tra `/api/health`.

Sau đó:

1. Mở `.env.local`, điền `ELEVENLABS_API_KEY`, `ETSY_API_KEY` (lấy từ máy cũ), rồi `pm2 restart all`.
2. Chép ảnh/video cũ vào `C:\creative-tool\public\generated\`.
3. Vào `https://app.tenmien.com`, đăng nhập `thinhmt` (đã có trong database).
4. **Settings › Backup › Accounts and settings › Restore from file** với file `.ctbackup` + mật khẩu → API key, proxy, đăng nhập ChatGPT direct / Claude plan, cài đặt quay về. `pm2 restart worker`.
5. **Account**: đăng nhập lại từng tài khoản Flow / ChatGPT trình duyệt (cửa sổ Chrome mở trên VPS), gắn proxy residential cho từng tài khoản.
6. **Settings › Webhooks › Public URL** = `https://app.tenmien.com`.
7. **Settings › Backup › Database › Change**: chọn giờ, và "Also copy to" một thư mục ở ổ khác.

## 4. Để máy chạy không cần người

- **Tự đăng nhập sau khi khởi động lại**: tải *Autologon* (Sysinternals, Microsoft) → nhập user/mật khẩu Windows → Enable. Khi user đăng nhập, Task Scheduler bật PM2 (`pm2 resurrect`).
- **Thoát Remote Desktop đúng cách**: đừng chỉ đóng cửa sổ RDP (Windows có thể ngừng vẽ màn hình, Chrome của worker bị treo). Chạy `deploy\windows\disconnect-keep-desktop.cmd` (Run as Administrator) để ngắt RDP mà màn hình vẫn chạy. **Không Sign out** — sign out là tắt app và worker.
- **Theo dõi**: tạo monitor miễn phí ở UptimeRobot gọi `https://app.tenmien.com/api/health` (200 = ổn, 503 = database lỗi). Telegram (Settings › Notifications) báo khi tài khoản cần người, video xong/lỗi, backup lỗi.

## 5. Cập nhật code sau này

```powershell
cd C:\creative-tool
powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1
```

Script dừng nếu worker đang làm dở một job (tránh cắt ngang lần tạo video đang tốn tiền), backup database, `git pull`, cài gói, build, khởi động lại, kiểm tra health. App tắt trong lúc build (vài phút). Build lỗi thì bản cũ được chạy lại.

## Lệnh hay dùng

| Việc | Lệnh |
|---|---|
| Xem trạng thái | `pm2 status` |
| Xem log | `pm2 logs web` / `pm2 logs worker` |
| Khởi động lại worker | `pm2 restart worker` |
| Backup database ngay | `npm run backup:db` |
| Caddy | `Restart-Service caddy`, log ở `C:\caddy\logs\` |

## Bảo mật đã làm sẵn

- HTTPS tự động (Let's Encrypt), HSTS.
- App và database chỉ nghe trên 127.0.0.1; tường lửa chỉ mở 80/443.
- Mật khẩu database ngẫu nhiên 32 ký tự; `.env.local` chỉ user chạy app đọc được.
- Caddy ghi IP thật vào `X-Forwarded-For` → quy tắc "chỉ từ các địa chỉ này" của API token đáng tin.
- Key và token đăng nhập trong máy được mã hoá bằng khoá Windows (DPAPI) của user này.
