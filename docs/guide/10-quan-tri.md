# Quản trị: thành viên, cài đặt, sao lưu

Dành cho chủ app: thêm người dùng, chọn dịch vụ mặc định, chỉnh tốc độ chạy, nhận thông báo và sao lưu dữ liệu.

Mọi thứ trong bài này nằm ở [Settings](/settings). Chỉ chủ app mở được trang này.

## Các tab của Settings

| Tab | Dùng để |
|---|---|
| **General** | Dịch vụ mặc định: vẽ ảnh, làm clip, giọng đọc, Claude cho kế hoạch/kiểm tra. Đổi xong có hiệu lực từ việc kế tiếp |
| **Proxies** | Thêm proxy, gán mỗi tài khoản một proxy riêng (**Give every account its own proxy**) |
| **Pacing** | Số clip chạy cùng lúc, số video worker làm cùng lúc (**Videos at once**, mặc định 2, chạy song song với việc làm lại cảnh), số ảnh mỗi dịch vụ API vẽ cùng lúc (**Images at once per API service**, mặc định 8), giới hạn theo giờ/ngày cho mỗi loại tài khoản. Tài khoản mới tự chạy chậm trong 3 ngày đầu |
| **Usage** | Số việc mỗi ngày, số lần bị từ chối, tài khoản sắp chạm giới hạn |
| **QC & auto-fix** | Bật tự sửa ảnh/clip bị lỗi, ngân sách, credit Flow, model dự phòng. Công tắc **Follow the Standard** (bật sẵn) khoá các luật chấm và sửa theo chuẩn của app: thử tối đa 4 lần, cùng lỗi trên 3 bản thì dừng và giữ bản tốt nhất (**Stop when the same problem shows**; chữ nhỏ, logo méo hoặc tay lỗi thì dừng sau 2 bản vì làm lại hiếm khi khỏi), chấm lại lần hai trước khi sửa lỗi hay bị bắt nhầm (**Second look**). Tắt công tắc để tự chỉnh (Advanced), bấm **Reset to Standard** để quay lại chuẩn. Clip sai được làm lại bằng chính model của video; model dự phòng chỉ dùng khi model chính từ chối làm. Model dự phòng cũng theo Standard: **Automatic — from the run’s model** (video làm bằng Veo thì dự phòng là Omni 1.2 Flash, làm bằng Omni hay model khác thì dự phòng là Veo 3.1 Lite); khi tắt Standard mới tự chọn được, và nếu trùng model chính app sẽ cảnh báo |
| **Worker** | Bộ phận chạy việc nền: đang chạy hay không, nút **Restart** |
| **Notifications** | Báo qua Telegram, Discord, Slack |
| **Activity** | Nhật ký sự kiện tài khoản 14 ngày gần nhất |
| **Users** | Người được đăng nhập |
| **API tokens**, **Webhooks** | Cho agent và hệ thống khác. Xem [Agent và API](11-agent-va-api.md) |
| **Sales** | Kết nối hệ thống quản lý đơn của bạn hoặc cửa hàng Shopify để biết sản phẩm nào bán chạy. Xem [Products](14-san-pham.md) |
| **Backup** | Sao lưu dữ liệu |

## Thêm thành viên

**Users** → **Add user** → tên đăng nhập, mật khẩu (ít nhất 10 ký tự), vai trò:

- **Member**: dùng mọi công cụ làm quảng cáo, không thấy Account và Settings.
- **Owner**: toàn quyền.

Menu của mỗi người: đặt lại mật khẩu, đổi vai trò, đăng xuất mọi nơi, tạm tắt, xoá. Ai cũng tự đổi được mật khẩu: bấm tên mình ở cuối menu → **Change password**.

**Ai phải đăng nhập?** Mở app desktop ngay trên máy chủ (hoặc máy cài riêng) thì license key còn hiệu lực là vào thẳng với quyền chủ. Vì vậy hãy khoá màn hình máy đó khi rời đi. Máy khác nối vào máy chủ, trình duyệt trên máy khác và bản web vẫn đăng nhập bằng tên và mật khẩu.

**Quên mật khẩu** (có hướng dẫn ở "Forgot password?" trên trang đăng nhập):

- **Member**: nhờ chủ vào **Settings** › **Users** → menu của người đó → **Reset password**.
- **Owner**: mở app desktop trên máy chủ, vào **Settings** › **Users** → **Reset password** ở dòng của mình; không hỏi mật khẩu cũ. Máy mới cài có sẵn chủ tên `owner`: đặt mật khẩu ở đây trước khi đăng nhập từ máy khác.

## Nhận thông báo qua Telegram

**Notifications** → điền "Bot token" (tạo bằng @BotFather) và "Chat id" (lấy từ @userinfobot) → chọn sự kiện ở "Send when" (ví dụ tài khoản cần đăng nhập lại, video đã xuất) → **Save** → **Send test**. Mỗi loại thông báo gửi tối đa 1 lần/giờ.

Nhóm **Channels** (xem [Channels](09-kenh.md), mục Thông báo Telegram):

- **A video tagged to one of our channels is ready to post**: video gắn kênh đã xuất xong (mặc định bật). Mỗi video trên mỗi kênh chỉ báo một lần.
- **A competitor has a new outlier**: lần quét kênh đối thủ thấy outlier mới (mặc định bật). Mỗi video chỉ báo một lần.
- **Daily: today’s posts not yet posted**: mỗi sáng (khoảng 8 giờ) báo các video hẹn đăng hôm nay mà chưa đăng, theo từng kênh (mặc định tắt).

Nhóm **Schedules** (xem [Schedules](13-lich-tu-dong.md)):

- **Videos wait for your pick: outliers a clone schedule found, or videos ready to clone on Trends**: lịch clone tìm thấy outlier chờ bạn chọn sản phẩm, hoặc lịch tìm từ khóa có cặp video và sản phẩm mới ở [Trends](09-kenh.md) (mặc định bật).
- **A schedule failed or was held back**: lịch lỗi, hoặc bị chặn vì vượt giới hạn, còn nhiều video chờ duyệt frame, hay lỡ giờ vì app tắt (mặc định bật).
- **A schedule ran**: mỗi lần lịch chạy xong (mặc định tắt, vì lịch quét chạy nhiều lần mỗi ngày).

Video do lịch tạo vẫn báo **A video’s frames wait for review** như mọi video khác, kèm link mở trang duyệt.

## Sao lưu

Tab **Backup** có hai phần:

- **Database**: **Back up now**, hoặc đặt lịch hằng ngày (giờ, số ngày giữ, thư mục chép thêm). Khôi phục phải gõ `RESTORE` để xác nhận.
- **Accounts and settings**: file `.ctbackup` có mật khẩu, chứa tài khoản và cài đặt.

Ảnh và video đã làm **không** nằm trong bản sao lưu. Hãy tự chép thư mục dữ liệu (khay → Data folder) sang ổ khác.

## License và cập nhật

- App kiểm tra license định kỳ và chạy được tối đa 3 ngày khi mất mạng. Khi license dừng, app hiện **"Creative Flow is locked"**. Không dữ liệu nào bị xoá: nhập key mới ở khay → **License…**.
- Kiểm tra bản mới: khay → **Updates › Check for updates**.

## Đọc tiếp

- [Agent và API](11-agent-va-api.md)
- [Lỗi thường gặp](12-loi-thuong-gap.md)
