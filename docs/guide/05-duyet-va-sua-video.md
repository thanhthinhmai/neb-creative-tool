# Duyệt và sửa video

Theo dõi một video đang làm, duyệt ảnh khung hình trước khi tốn tiền làm clip, sửa shot hỏng, rồi chỉnh trong Editor và xuất MP4.

## Trang theo dõi video

Sau khi bấm tạo, app mở trang của video (lúc nào cũng mở lại được từ [Videos](/videos)).

- Dòng trạng thái cho biết app đang làm gì: "Recording the voiceover…", "Drawing frames · 3 of 8", "Making videos…". Mỗi ảnh mất vài giây đến một phút, mỗi clip mất 1–3 phút.
- **Show steps** hiện các bước: Sound/Voiceover → Planning → Images → Videos → Building Editor.
- Bấm **Notify me in the browser** để được báo khi có việc cần duyệt. Không cần ngồi chờ: đóng trang rồi quay lại sau cũng được.
- Cuối trang có chi phí ước tính, số đã tiêu, và nút **Stop run**.
- Nếu bật auto-fix (Settings › QC & auto-fix), dòng **Auto-fix** cho biết app đang tự sửa shot lỗi hoặc QC agent đang xem lại. Muốn dừng thì bấm **■ Stop auto-fix**. Các lần sửa đã xếp hàng sẽ bị huỷ (lần nào chưa chạy thì được hoàn credit), QC agent dừng sau vài giây, và app không tự sửa, tự duyệt hay tự xuất video nữa. Những gì đã làm xong vẫn giữ nguyên. Muốn cho chạy lại thì bấm **▶ Resume auto-fix**.
- Mở ô **Time & QC tokens** để xem thời gian đi đâu: từng bước (vẽ khung, làm clip, các vòng Autopilot), số lần vẽ lại khung và làm lại clip, và số token Claude mà từng loại kiểm tra đã dùng. Bấm **Refresh** để đọc lại khi video còn đang chạy. Video làm trước khi có ô này chỉ hiện phần job.

## Điểm duyệt 1: ảnh khung hình

Khi thấy **"Frames ready for your review"**, xem từng shot trong mục **Shots**. Mỗi shot có ảnh đầu (Start), có thể có ảnh cuối (End), và mô tả chuyển động (Motion).

Cần soi kỹ:

- Sản phẩm đúng hình dáng, màu, chữ và logo không méo. App soi theo loại sản phẩm: giày xem đế và dây, mỹ phẩm xem nhãn và nắp, túi xem khoá và quai…
- Người, bối cảnh, góc máy giống video mẫu.
- App tự kiểm tra và ghi chú các shot có vấn đề. Đọc ghi chú này trước.

Sửa một shot:

- Sửa chữ ở **Picture** / **End frame** / **Motion** → **Save · free** (miễn phí, chưa vẽ lại).
- **↻ Redraw frame** để vẽ lại (tốn một ít).
- Ghi chú kiểm tra có thể gợi ý **⤢ Zoom out**, **⤡ Crop in · free** hoặc **Use it and Redraw frame**. Không có gì bị vẽ lại cho đến khi bạn bấm chọn.
- Model cũ vẽ lại vẫn lỗi: chọn model khác ở ô **Draw the next try with** (trong ghi chú lỗi) rồi mới bấm vẽ lại. Chỉ áp dụng cho lần vẽ đó của shot này, cả run vẫn giữ model cũ.
- **Frame history**: lấy lại ảnh cũ bằng **Restore**.

Khi mọi shot đã ổn: **Approve & make videos**. Lúc này app mới làm clip. Không muốn làm nữa: **Discard run**.

> Vẽ lại ảnh thì rẻ, làm clip thì đắt. Sửa hết ở bước ảnh, đừng để đến bước clip.

## Điểm duyệt 2: clip

Khi thấy **"Clone ready"** / **"VSL ready"**, mỗi clip có kết quả kiểm tra:

- **✓ Clip checked: no problems found**: ổn.
- **⚠ Clip check: worth a look**: nên xem lại.
- **✕ Clip check: serious problem found**: nên làm lại.

Dòng "the picture trembles more than the reference" nghĩa là clip rung hơn video mẫu. App chỉ báo, không tự làm lại: xem clip rồi quyết định.

Clip hỏng (sản phẩm biến dạng, tay lỗi, nhân vật nhảy hình): **↻ Regenerate clip**. Nếu kiểm tra bỏ sót lỗi, bấm "Report a problem the check missed" để ghi lỗi rồi làm lại. Shot chưa có clip: **↻ Make clip**.

Làm lại mà model cũ vẫn lỗi: chọn model video khác ở ô **Make the next try with** rồi bấm **↻ Regenerate clip** (hoặc **Use it and Regenerate clip**, **↻ Make clip**). Chỉ shot này, lần này dùng model đó; muốn đổi cho mọi clip sau, dùng ô **Next clips with** ở đầu trang.

**Clip tools** cho phép chọn đoạn dùng (from/to), xem trước, rồi **✓ Use this edit**. Cách này chỉ để cắt bớt đầu hoặc đuôi clip. Clip bị giật hay lỗi ở giữa thì làm lại clip, đừng cố cắt.

Muốn sửa lời đọc: panel **Script Voice** → **Edit the lines** → **Read again and replace the sound**. Sau đó phải **xuất lại** trong Editor thì video mới có tiếng mới.

## Khi video dừng hoặc lỗi

Thấy **"Run failed"** hoặc **"Run stopped"**: bấm **↻ Retry from where it stopped**. Những gì đã làm được giữ lại. Đọc dòng lỗi để biết nguyên nhân:

| Lỗi | Nghĩa là | Làm gì |
|---|---|---|
| Out of credits at the provider | Hết credit ở tài khoản AI | Nạp thêm hoặc thêm tài khoản khác, rồi Retry |
| Refused by the provider's content filter | Bị bộ lọc nội dung chặn | Sửa mô tả shot cho nhẹ hơn, rồi làm lại |
| Not authorised at the provider | Tài khoản bị đăng xuất hoặc khoá hết hạn | Đăng nhập lại ở [Account](/accounts) |

Xem thêm [Lỗi thường gặp](12-loi-thuong-gap.md).

## Editor: chỉnh lần cuối và xuất

Bấm **Open in Editor** (nút sáng lên khi đã có clip).

- **Captions**, **Headline**: kiểu chữ phụ đề và tiêu đề (font, màu, hiệu ứng). Video làm từ video mẫu có phụ đề sẽ mở sẵn kiểu phụ đề của video mẫu; chọn một preset là quay về kiểu một chữ một lần ở dưới.
- Chữ trên màn hình chép từ video mẫu (ví dụ "Vice City Jersey") giữ kiểu của video mẫu. Đổi bất kỳ thiết lập nào ở **Captions** (preset, font, màu…) thì chữ đó đổi theo, vẫn ở đúng chỗ và đúng cỡ, cả khi export. Muốn quay lại: **↺ Back to the reference look**. Video Social không có voiceover nên không có phụ đề từng chữ: phần Captions chỉ đổi chữ trên màn hình và Headline.
- **Safe zone** (góc trên khung Canvas): tô tối phần mà nút bấm và chữ của TikTok, Reels, Shorts sẽ che. Phụ đề, tiêu đề và chữ trên màn hình kiểu preset luôn được đặt trong khung sáng. Chữ chép vị trí từ video mẫu thì giữ đúng chỗ của video mẫu.
- **Assets**: clip, giọng, nhạc. **+ Upload** để thêm clip của bạn.
- Chọn một clip → **✦ Fix this clip**:
  - **Regenerate**: mô tả lỗi để làm lại clip (tốn tiền), hoặc **Use still · free** để dùng ảnh tĩnh.
  - **Replace**: thay bằng clip dự phòng, miễn phí.
  - **New clip**: tạo clip mới.
- **Music** → **+ Add music**, chỉnh độ nhỏ dưới giọng. Chỉ dùng nhạc bạn có quyền.
- App tự lưu ("Saved").

Xuất video: **⤓ Export MP4 (1x)**. App render rồi tải về. **Formats & versions** cho phép làm thêm bản 4:5, 1:1, 16:9 miễn phí và tải lại các bản xuất cũ. Nếu thấy "Changed since export" thì bản tải về chưa có thay đổi mới nhất, cần xuất lại.

## So với video mẫu

Video làm từ một video mẫu và đã xuất: ở trang của video, bấm **Compare with reference**. Hai video chạy cùng lúc, video mẫu bên trái, video của bạn bên phải.

- **Shot 1, 2, 3…**: nhảy tới đúng shot đó ở cả hai video.
- **Speed**: **0.5x**, **0.25x** để soi chỗ giật, rung hoặc chữ bị méo.
- **Sound**: nghe tiếng của bạn (**Yours**), của video mẫu (**Reference**) hoặc tắt (**Off**).

Nếu đã đổi độ dài hoặc thứ tự clip trong Editor thì không còn nút chọn shot: hai video chỉ chạy cùng nhau từ đầu.

## Gửi cho người khác duyệt

Ở [Videos](/videos), menu ⋯ của video → **Share for review**. Người nhận link không cần tài khoản: họ nhập tên rồi bấm **Approve** hoặc **Request changes** kèm nhận xét. Kết quả hiện trên thẻ video.

## Đọc tiếp

- [Thư viện: Videos, Templates, Folders](08-thu-vien.md)
- [Lỗi thường gặp](12-loi-thuong-gap.md)
