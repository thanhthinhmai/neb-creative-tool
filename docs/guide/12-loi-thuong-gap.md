# Lỗi thường gặp

Các thông báo lỗi hay gặp nhất, nghĩa là gì và bấm gì để chạy tiếp.

## Ảnh ra khung xám, clip rỗng

App đang dùng dịch vụ thử "Placeholders (test)". Chủ app vào [Settings](/settings) › **General**, đổi **Images** và **Video clips** sang dịch vụ thật (ví dụ Google Flow). Xem [Bắt đầu](01-bat-dau.md).

## Model bị mờ, không chọn được

Dòng chú thích bên cạnh ghi lý do, thường là:

- "… is signed out — sign in on the Accounts page": tài khoản chưa đăng nhập hoặc đã bị đăng xuất.
- "Not configured — add a key under Accounts › API keys …": chưa có khoá API.

Sửa ở [Account](/accounts). Xem [Kết nối tài khoản AI](02-ket-noi-tai-khoan.md).

## "The AI Copywriter cannot answer yet"

Chưa có Claude. Đăng nhập **Claude · plan** hoặc thêm khoá **Claude API** ở [Account](/accounts).

## Lỗi Google Flow

| Thông báo | Làm gì |
|---|---|
| "Flow: waiting for you to confirm a notice in the Flow window" | Cửa sổ Flow tự bật lên: tự đọc và trả lời thông báo (ví dụ "Rights to use this image"), rồi **Retry**. Không thấy cửa sổ: Account → thẻ Flow → **Open window** |
| "… is waiting for you in its Chrome window" | Cửa sổ Chrome của tài khoản đó tự bật lên: làm bước xác minh trong đó, rồi **Retry**. Không thấy cửa sổ: Account → thẻ tài khoản → **Open window** |
| "Flow: out of credits" / "not enough credits left" | Hết credit. Đợi gói làm mới, thêm tài khoản Flow khác, hoặc chọn model khác |
| "Google Flow is not signed in" | Đăng nhập lại trên thẻ Flow |
| "Every … account is resting; the first is back in …" | Mọi tài khoản đang nghỉ vì bị giới hạn. Đợi vài phút, app tự chạy tiếp |
| "Every … account is busy (pace)" | Đang chạy tối đa số việc cho phép. Đợi, hoặc tăng ở Settings › Pacing |

Tài khoản Google phải để ngôn ngữ tiếng Anh.

## Video dừng giữa chừng

- **"Run failed"** / **"Run stopped"**: bấm **↻ Retry from where it stopped**, phần đã làm được giữ lại.
- **"Refused by the provider's content filter"**: mô tả shot bị chặn. Sửa chữ cho nhẹ hơn (bớt từ nhạy cảm) rồi làm lại.
- **"Out of credits at the provider"**: nạp thêm hoặc thêm tài khoản khác.
- **"Not authorised at the provider"**: đăng nhập lại hoặc thay khoá API.

## Nút Approve không bấm được

App đang vẽ lại ảnh hoặc đang kiểm tra chất lượng. Đợi đến khi hết dòng "checking", rồi bấm lại.

## Xuất video bị treo

"Queued, but no worker is picking it up": bộ phận chạy việc nền không chạy. Chủ app vào [Settings](/settings) › **Worker** → **Restart**.

## Sửa lời đọc nhưng video tải về vẫn tiếng cũ

Sau khi **Read again and replace the sound**, phải mở Editor và **xuất lại**. Tương tự với "Changed since export".

## "Creative Flow is locked"

License hết hạn hoặc bị thu hồi. Dữ liệu không mất. Nhập key mới ở khay → **License…**. Xem [Quản trị](10-quan-tri.md).

## Đóng cửa sổ rồi mà app vẫn chạy

Đúng như thiết kế: app chạy dưới khay để làm tiếp video. Tắt hẳn: chuột phải biểu tượng khay → **Quit**.
