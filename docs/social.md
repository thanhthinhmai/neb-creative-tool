# Social — clone một video mạng xã hội cho sản phẩm của mình

Menu **Social** lấy một video mẫu (ví dụ reel giới thiệu áo jersey), cắt thành từng cảnh, rồi **dựng lại từng cảnh bằng sản phẩm của bạn**:
- Cảnh cận chi tiết dùng **ảnh thật** kèm chuyển động camera, nên chi tiết đúng 100% và miễn phí.
- Chỉ những cảnh cần người hoặc bối cảnh mới dùng AI.

Tool **clone cấu trúc** của video mẫu (thứ tự cảnh, nhịp cắt, kiểu khung hình, chữ trên màn hình). Hình, nhạc và logo của video mẫu **không được dùng lại**.

---

## 1. Chuẩn bị

| Cần | Ghi chú |
|---|---|
| **Link video mẫu** (Instagram, TikTok, YouTube Shorts, Facebook, X…) **hoặc file** (MP4 / MOV / WebM, tối đa 200MB) | Dán link là tool tự tải về (qua **yt-dlp**, cài bằng `winget install yt-dlp`). Bài **riêng tư hoặc bắt đăng nhập** thì tải file về rồi upload, hoặc khai báo `YTDLP_COOKIES` (xem mục 5) |
| **Ảnh sản phẩm**, 1–10 ảnh | Nên có: **mặt trước**, **mặt sau**, **cận các chi tiết đặc trưng** (patch, hoa văn, cổ tay, nhãn), và **ảnh người mặc** nếu có. Ảnh nền trắng hoặc nền trơn là tốt nhất |
| Nhạc (không bắt buộc) | Bài bạn có quyền sử dụng. Không có nhạc thì video im lặng |
| `npm run dev` + `npm run worker` | Như các luồng khác |

## 2. Các bước

1. **Social → dán link** video mẫu (hoặc tải file lên), ảnh sản phẩm, tên sản phẩm, ghi chú (đối tượng, ưu đãi, giọng văn), khổ (9:16…), và **Look of AI shots** (style cho các cảnh AI). Bấm **✦ Analyse reference**.
2. **Chờ 1–3 phút** (khoảng $0.2–0.5 tiền Claude). Tool sẽ:
   - cắt video thành từng cảnh, dò theo cả cấu trúc lẫn màu sắc;
   - đọc từng cảnh: loại cảnh, khung hình, chuyển động, chữ trên màn hình, vai trò trong video;
   - **nhận diện từng ảnh** của bạn (front / back / detail / worn…) và mô tả chi tiết đặc trưng;
   - đối chiếu **video cần góc nào** với **ảnh bạn có**: ✓ là có, ✗ là thiếu, kèm lời khuyên.
3. **Duyệt kế hoạch**: mỗi cảnh mẫu (bên trái) được đặt cạnh cách dựng lại (bên phải).
   - **Cách dựng**:
     - *Real photo + camera move*: ảnh thật, miễn phí, chi tiết chính xác. Chuyển động: push-in, pull-out, pan trái/phải/lên/xuống.
     - *AI scene*: cảnh có người hoặc bối cảnh mà ảnh không có. Có ô Picture và Motion để sửa; ô Motion có cảnh báo ⚠ như ở luồng VSL.
     - *Text card*: nền trơn kèm chữ.
   - **On-screen text**: chữ trên màn hình của cảnh, đã viết lại cho sản phẩm của bạn.
   - **💡 Gợi ý** (vàng): cách dựng khác phù hợp hơn, ví dụ thiếu ảnh mặt sau thì đổi sang cận patch. Bấm **Use this** để áp dụng.
   - **Remove shot** để bỏ một cảnh. **Suggested extra scenes** là các cảnh thêm do tool đề xuất; tích để thêm vào.
   - Thiếu góc ảnh nào thì bấm **+ Add photos & re-plan**: tải thêm ảnh, tool lên lại kế hoạch.
4. **Music** (tùy chọn): nhạc tự lặp hoặc cắt cho đủ độ dài, và mờ dần ở cuối.
5. **✦ Create video (review frames first)**: tạo run, vẽ khung cho các cảnh AI, rồi **dừng cho bạn duyệt**. Từ đây giống hệt luồng VSL: Redraw frame, **Approve & make videos**, **Open in Editor**, Speed, Export.

## 3. Chi phí

| Phần | Chi phí |
|---|---|
| Phân tích + lên kế hoạch (Claude) | ~$0.2–0.5 mỗi lần, cộng thêm mỗi lần re-plan |
| Cảnh từ ảnh thật, card chữ | **Miễn phí** (chạy ffmpeg trên máy) |
| Mỗi cảnh AI | ~$0.04 khung + ~$0.13 clip (720p) |

Video càng nhiều cảnh cận sản phẩm thì càng rẻ và càng chính xác.

## 4. Lưu ý

- Link được tải **chỉ để tham khảo nội bộ**. Tải video từ các nền tảng này thường không được điều khoản của họ cho phép, nên không đăng lại video gốc.

- Video mẫu là **của người khác**: chỉ học cấu trúc. Không tái tạo logo, tên đội hay thương hiệu trong video mẫu. Planner đã được dặn chỉ mô tả những gì có trong **ảnh của bạn**.
- Cảnh AI có người: model ảnh nhận ảnh sản phẩm của cảnh đó và ảnh chân dung nhân vật. Model video thì **không thấy ảnh sản phẩm**, nên chi tiết nhỏ có thể bị méo khi chuyển động. Gặp trường hợp này, dùng **Still frame** trong Editor.
- Nhịp cắt nhanh (cảnh dưới 1 giây) vẫn được giữ: cảnh AI được tạo dài tối thiểu 4 giây rồi cắt lại cho vừa.

## 5. Bài cần đăng nhập

Phần lớn bài công khai tải được không cần đăng nhập. Với bài cần đăng nhập, thêm **một** trong hai dòng vào `.env.local` rồi khởi động lại `npm run dev`:

- `YTDLP_COOKIES=C:đườngdẫncookies.txt`: file cookies.txt xuất từ trình duyệt đang đăng nhập (dùng extension "Get cookies.txt LOCALLY").
- `YTDLP_COOKIES_BROWSER=firefox`: đọc cookies trực tiếp từ Firefox. Chrome và Edge bản mới mã hóa cookies nên cách này thường không chạy với hai trình duyệt đó.

File cookies chứa phiên đăng nhập của bạn, **không chia sẻ** cho ai và không đưa vào git.
