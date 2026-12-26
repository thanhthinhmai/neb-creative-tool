# Kết nối tài khoản AI

Đăng nhập Google Flow, ChatGPT, Grok, Claude hoặc thêm khoá API, để app có "máy" vẽ ảnh, làm clip, đọc giọng và viết nội dung.

Chỉ **chủ app** làm được việc này, ở trang [Account](/accounts).

## Hai loại tài khoản

- **Plans** (đăng nhập gói): dùng gói trả tháng bạn đang có. Không tốn thêm tiền, chỉ trừ credit của gói.
- **API keys** (trả theo lượt): dán khoá API, mỗi lần dùng bị tính tiền.

Bấm **New account** để chọn loại cần thêm.

## Tối thiểu cần gì

| Việc | Cần | Ở đâu |
|---|---|---|
| Vẽ ảnh khung hình và làm clip | **Google Flow** (gói Google AI) | Plans |
| Lên kế hoạch shot, kiểm tra chất lượng, Copywriter | **Claude · plan** (gói Pro/Max) hoặc khoá **Claude API** | Plans / API keys |
| Giọng đọc AI | Khoá **ElevenLabs** | API keys |

Sau khi kết nối, nhớ vào [Settings](/settings) › **General** chọn các dịch vụ này làm mặc định. Bản mới cài đang để "Placeholders (test)".

## Đăng nhập Google Flow

1. Ở tab **Plans**, thẻ **Google Flow** → **Connect**.
2. Một cửa sổ Chrome mở ra. Đăng nhập Google trong cửa sổ đó (có 5 phút).
3. Thẻ hiện **Signed in** và số credit còn lại.

Lưu ý:

- **Tài khoản Google phải để ngôn ngữ tiếng Anh.**
- Lần đầu Flow có thể hiện thông báo **"Rights to use this image"** hoặc thẻ chào mừng. App không tự bấm thay bạn: tự đọc và trả lời trong cửa sổ Chrome, rồi làm lại việc đang dở.
- **Cửa sổ Chrome chạy ngầm, không hiện trên màn hình.** Khi có việc chỉ bạn trả lời được (đăng nhập lại, xác minh "tôi không phải robot", thông báo của Flow), cửa sổ tự bật lên trên cùng. Trả lời xong, nó tự chạy ngầm lại sau khoảng 10 giây. ChatGPT, Grok và Muse cũng vậy. Muốn tự mở: menu **⋯** trên thẻ tài khoản → **Open window**.
- Thêm tài khoản khác bằng **Add account** (tối đa 5). App tự dùng tài khoản còn nhiều credit nhất trước. Hai ô cùng một tài khoản Google thì không được thêm gì, vì chúng dùng chung credit.

## ChatGPT, Grok, Claude

- **ChatGPT · browser** và **Grok · browser**: đăng nhập giống Flow, qua cửa sổ Chrome.
- **ChatGPT · direct**: vẽ ảnh bằng ChatGPT mà không cần mở trình duyệt. Bấm **Sign in**, theo dõi hạn mức bằng **Check usage**.
- **Claude · plan**: bấm **Sign in**. Nếu trang đăng nhập hiện mã, dán vào ô "Code" → **Send**. Thanh "5-hour" và "Weekly" cho biết đã dùng bao nhiêu (dùng chung với claude.ai và Claude Code).

## Khoá API

Tab **API keys** → **New API key** → chọn nhà cung cấp → dán khoá → **Test and add**. Có thể dán nhiều khoá, mỗi dòng một khoá. App sẽ tự xoay vòng khi một khoá hết tiền hoặc bị giới hạn.

| Nhà cung cấp | Dùng cho |
|---|---|
| Claude API | Copywriter, lên kế hoạch, kiểm tra |
| OpenAI API | Vẽ ảnh |
| ElevenLabs | Giọng đọc, chép lời |
| fal | Clip video, sửa shot trong Edit video |
| Grok video (xAI) | Clip Grok có ảnh đầu + ảnh cuối. Khoá xAI: để trống Base URL. Khoá proxy (9router…): điền Base URL của proxy (proxy không nhận ảnh cuối thì chỉ dùng ảnh đầu). Khoá Seedvis: Base URL `https://seedvis.com/api/v1`, clip 6/10/15 giây |
| Gemini API (Veo) | Clip Veo và ảnh Nano Banana (để trống Base URL là dùng API của Google; điền Base URL nếu dùng proxy). Ảnh chỉ chạy với key Google thật: chọn **Gemini API · …** ở Settings › General › Images hoặc ở model ảnh của từng video |
| Google Flow API | Clip Veo 3.1 / Omni Flash qua dịch vụ Flow API mua theo khoá (cần Base URL của dịch vụ, ví dụ `https://seedvis.com/api/v1`) |
| Etsy API | Đọc trang sản phẩm Etsy cho Static Ads |

## Trạng thái tài khoản

- **Resting**: tài khoản đang nghỉ vài phút vì bị nhà cung cấp giới hạn. App tự dùng lại sau, hoặc bấm **Use again**.
- **Needs sign-in**: phiên đăng nhập hết hạn, cần đăng nhập lại.
- **Off**: bạn đã tắt, không việc nào dùng tài khoản này.

Proxy và tốc độ chạy (bao nhiêu clip cùng lúc) nằm ở Settings. Xem [Quản trị](10-quan-tri.md).

## Đọc tiếp

- [Tạo Video Ads](04-tao-video-ads.md)
- [Lỗi thường gặp](12-loi-thuong-gap.md)
