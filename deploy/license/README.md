# Server license trên VPS

VPS cấp và kiểm tra key cho các app desktop, chạy cả ngày nên máy của bạn tắt cũng không sao. Bạn vẫn tạo và thu hồi key ở **Settings › Licenses** trong app trên máy bạn; app gọi lên VPS bằng token quản trị.

```
App desktop (mọi nơi) ──HTTPS──▶ VPS: Caddy ──▶ license server ──▶ Postgres (chỉ chứa key)
                                        ▲          ▲
App web trên máy bạn: Settings › Licenses ─┘ /admin (token)       backup: bản sao mỗi ngày, giữ 30 bản
```

Cần một VPS Linux nhỏ: 1 CPU, 1 GB RAM, Ubuntu 22.04 hoặc mới hơn.

## 1. GoDaddy: trỏ tên miền về VPS

| Type | Name | Value | TTL |
|---|---|---|---|
| A | `license` | IP của VPS | 600 |

## 2. Chuẩn bị trên máy bạn

```
npm run license:bundle
```

Lệnh này tạo `deploy/license/dist/license-server.cjs`, file duy nhất cần chạy trên VPS.

Sau đó chép `deploy/license/.env.example` thành `deploy/license/.env` rồi điền:

| Biến | Lấy từ đâu |
|---|---|
| `DOMAIN` | `license.tenmien.com` |
| `LICENSE_SIGNING_KEY` | **chép đúng** giá trị trong `.env.local` của project |
| `LICENSE_ADMIN_TOKEN` | chuỗi ngẫu nhiên, ít nhất 32 ký tự (lệnh tạo có trong `.env.example`) |
| `POSTGRES_PASSWORD` | chuỗi ngẫu nhiên |
| `GITHUB_RELEASES_TOKEN` | token GitHub đọc được repo (nên dùng loại fine-grained, chỉ *Contents: read-only*) |

## 3. Đưa lên VPS và chạy

```
scp -r deploy/license user@IP-VPS:~/creative-license
ssh user@IP-VPS "sh ~/creative-license/install.sh"
```

`install.sh` làm các việc sau:
- cài Docker nếu VPS chưa có;
- mở port 80 và 443 (khi ufw đang bật);
- khởi động mọi thứ, rồi thử gọi vào từ internet.

Thấy `https://license.tenmien.com reaches the license server` là xong.

Nhà cung cấp VPS có tường lửa riêng (security group) thì mở thêm TCP 80 và 443 ở đó.

## 4. Nối app trên máy bạn với VPS

Thêm vào `.env.local` của project trên máy bạn, rồi khởi động lại bản web:

```
LICENSE_ADMIN_URL=https://license.tenmien.com
LICENSE_ADMIN_TOKEN=<cùng giá trị như trên VPS>
```

Settings › Licenses giờ làm việc trên key của VPS.

## 5. Bật license cho bản cài

1. GitHub › repo › Settings › Secrets and variables › Actions:
   - **Variables:** `CT_LICENSE_SERVER` = `https://license.tenmien.com`
   - **Secrets:** `CT_SMOKE_LICENSE_KEY` = một key tạo ở Settings › Licenses, đặt tên "CI" và cho 20 máy. Mỗi lần build là một máy mới.
2. Gắn tag bản mới (`desktop-v…`). Bản cài này hỏi key khi mở.
3. Tạo key cho từng người. Máy chủ ở ổ E: cũng cần một key, tạo cho chính bạn; nó có sẵn 14 ngày để nhập.

## Ảnh khung cho Seedvis (`/f/`)

Seedvis đứng sau Cloudflare. Buổi tối, mạng nhà (Viettel) đẩy lên Cloudflare chỉ được 14-42KB/s, nên gửi kèm ảnh PNG 2-4MB trong request thì quá giờ. Vì vậy app đẩy ảnh khung đầu và khung cuối lên VPS này (`PUT /api/frames/<sha256>.png`), rồi gửi Seedvis link `https://<tên miền>/f/<sha256>.png`. Seedvis tự tải ảnh từ VPS.

- Ai được đẩy: app của bạn (dùng `LICENSE_ADMIN_TOKEN` trong `.env.local`) và app desktop có license còn hạn.
- Ảnh nằm ở `~/creative-license/frames`, tự xóa sau 1 ngày, vì Seedvis chỉ tải ảnh lúc tạo job (đổi bằng `FRAMES_KEEP_DAYS` trong `.env`).
- Tắt ở app: đặt `FRAME_HOST_URL=off`. Khi tắt, hoặc khi VPS không trả lời, ảnh lại được gửi kèm trong request: file trên 1MB đổi sang JPEG, cạnh dài tối đa 1920, chất lượng 90.

## Cập nhật và kiểm tra

- **Code license đổi:** chạy lại `npm run license:bundle`, chép `dist/` lên VPS, rồi chạy `docker compose restart license` trong `~/creative-license`.
- **Theo dõi:**
  - `docker compose ps` xem trạng thái;
  - `docker compose logs -f license` xem ai đang gọi, bị từ chối vì sao;
  - `docker compose logs caddy` xem HTTPS.
- **Sao lưu:** thư mục `~/creative-license/backup` có một file mỗi ngày, giữ 30 bản. Thỉnh thoảng chép về máy bạn.
- **Giữ an toàn:** `.env` trên VPS chứa khóa ký. Ai có khóa này tự cấp được license. Chỉ bạn được vào VPS.
