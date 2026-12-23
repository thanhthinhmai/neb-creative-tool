# Schedules: lịch tự động

Cho app tự làm việc theo giờ: quét kênh, làm một loạt video từ template, clone video outlier mới của đối thủ. Mở [Schedules](/schedules) ở thanh bên.

Mọi người đều xem được các lịch, lần chạy kế tiếp và kết quả. Chỉ chủ app thêm, sửa, bật/tắt và bấm **Run now**.

## Ba loại lịch

| Loại | Làm gì khi đến giờ |
|---|---|
| **Scan channels** | Quét kênh: tất cả, chỉ kênh mình (**Ours**) hoặc chỉ đối thủ (**Competitors**), có thể chọn nền tảng; có thể tìm lại cả từ khóa ở Trends |
| **Batch from a template** | Làm video từ một template cho các sản phẩm kế tiếp trong danh sách, lần lượt |
| **Clone new outliers** | Tìm outlier mới của đối thủ, và video đang lên theo từ khóa ở Trends, rồi clone cho các sản phẩm kế tiếp trong danh sách |

**Video do lịch tạo dừng ở bước duyệt frame**, giống Batch bình thường. App chỉ tự vẽ frame; chưa làm clip nào trước khi bạn duyệt. Ngoại lệ: nếu bật **Autopilot** trong Settings › QC & auto-fix, video có mọi frame qua QC sẽ được tự duyệt và làm clip luôn (tốn credit video); frame nào còn lỗi thì vẫn dừng chờ bạn. Video nằm trong một batch, xem ở nút **Open batch →** của lần chạy.

## Tạo lịch

1. Bấm **+ New schedule**.
2. **What it does**: chọn một trong ba loại.
3. **Name**: đặt tên dễ nhận ra, ví dụ "Quét sáng tối" hay "Clone outlier Dodgers".
4. **When**:
   - **At set times**: gõ giờ dạng `08:00, 20:00`. Bấm các ngày (Sun…Sat) để chỉ chạy những ngày đó; không chọn ngày nào là chạy mỗi ngày.
   - **Every few hours**: chạy cách nhau N giờ (1–24).
   - **Time zone**: mặc định là múi giờ của máy (ví dụ `Asia/Ho_Chi_Minh`).
5. Điền phần riêng của từng loại (xem bên dưới), rồi bấm **Add schedule**.

### Scan channels

Chọn **All**, **Ours** hoặc **Competitors**, và tích nền tảng nếu chỉ muốn quét một số nền tảng (không tích là tất cả). Kênh Instagram và Facebook đọc qua ScrapeCreators tốn credit mỗi lần quét, nên đừng đặt quét quá dày.

Khi có ít nhất một lịch **Scan channels** đang bật, việc quét mỗi ngày mặc định của app sẽ tắt: lịch của bạn quyết định giờ quét. Tắt hết lịch quét thì việc quét mặc định chạy lại.

Tích **Also search the Trends keywords** để lịch tìm lại cả các từ khóa đang theo dõi ở [Channels › Trends](09-kenh.md) (mỗi từ khóa tốn 1 credit ScrapeCreators cho mỗi nền tảng). Khi có lịch quét đang bật mà tích ô này, việc tìm từ khóa mỗi ngày mặc định của app sẽ tắt.

Tích ô đó thì có thêm **Videos kept ready to clone**: số video app giữ sẵn cho mục **Ready to clone** ở Trends, mặc định 5, nhiều nhất 12. Claude xem mỗi video một lần trước khi đưa vào (khoảng 7.000 token một video, tính vào tài khoản Claude của app); đủ số rồi thì không xem thêm. Trends hiện 3 video một lúc, số còn lại thế chỗ khi bạn bấm **Clone** hoặc **Hide**. Chọn **Off** để không xem video nào, và mục **Ready to clone** cũng không hiện. Có nhiều lịch cùng tìm từ khóa thì app lấy số lớn nhất.

### Batch from a template

- **Template**: template dùng để làm video (lưu từ một video đã xong, xem [Thư viện](08-thu-vien.md)).
- **Products, one a line, in turn**: mỗi dòng một sản phẩm, dạng `Tên | link trang sản phẩm`. App đọc ảnh và thông tin sản phẩm từ link (Etsy, Shopify hoặc trang bất kỳ). Bấm **+ From the library** để chọn sản phẩm đã lưu trong [Products](14-san-pham.md) thay vì dán link: sửa sản phẩm trong thư viện thì lịch dùng bản mới ở lần chạy sau.
- **Videos per run**: số video mỗi lần chạy. Mỗi lần app lấy các sản phẩm kế tiếp; hết danh sách thì quay lại sản phẩm đầu.
- **For our channels**: tick kênh sẽ đăng, video sẽ nằm sẵn trong danh sách **To post** của kênh đó.

### Clone new outliers

- **Take outliers from**: lấy video từ đâu, tick một hoặc cả hai.
  - **Competitors' channels**: outlier của kênh đối thủ. Tick kênh để chỉ lấy từ những kênh đó; không tick kênh nào là lấy từ tất cả.
  - **Keywords & hashtags (Trends)**: video đang lên mà từ khóa ở [Trends](09-kenh.md) tìm được, chấm theo trung vị của kết quả cùng từ khóa (Instagram tính theo like). Tick từ khóa để chỉ lấy từ những từ khóa đó; không tick là lấy từ tất cả.
- **Outlier at least (×median)**: chỉ lấy video đạt từ mức này trở lên, mặc định ×3.
- **Posted in the last (days)**: chỉ lấy video đăng trong N ngày gần đây, mặc định 7.
- **Outliers per run**: số outlier mỗi lần, mặc định 1, tối đa 5.
- **Scan those competitors first**: quét đối thủ (và tìm lại các từ khóa, nếu đã tick Keywords) trước khi chọn, để có số liệu mới nhất.
- **When it finds outliers**:
  - **Ask me to pick** (mặc định): lịch không tự clone. Outlier tìm được nằm ở đầu trang Schedules, mục **Outliers waiting for your pick**, và Telegram báo cho bạn. Với mỗi outlier, chọn sản phẩm trong ô bên dưới rồi bấm **Clone**, hoặc **Dismiss** để bỏ (lịch không đưa lại video đó nữa). Chưa bấm Clone thì không tốn gì.
  - **Clone at once**: tự clone luôn cho các sản phẩm kế tiếp, trong giới hạn (xem bên dưới).
- **Products**: như ở Batch.
- **Which product for each outlier**:
  - **By its tags, then in turn** (mặc định): nếu tiêu đề video đối thủ có tag của một sản phẩm (đặt tag ở [Products](14-san-pham.md), ví dụ "Dodgers", "Día de los Muertos"), video đó được clone cho sản phẩm ấy. Không khớp tag nào thì lấy sản phẩm đến lượt.
  - **In turn**: luôn lấy sản phẩm đến lượt, bất kể video nói về gì.

  Ở chế độ Ask me to pick, ô chọn sản phẩm gợi ý sẵn theo cách này; nếu gợi ý do tag, bên dưới ghi "Matches “…” in its title".

Mỗi outlier chỉ được clone một lần: lịch không clone lại video đã clone, và bỏ qua video mà app đã có project clone từ chính link đó. Không có outlier mới thì lần chạy ghi **Skipped**.

## Giới hạn để không tiêu quá tay

Lịch **Batch** và lịch **Clone at once** có mục **Limits** (để trống là không giới hạn):

- **Videos a day, at most**: số video tối đa mỗi ngày (theo múi giờ của lịch).
- **Videos in 7 days, at most**: số video tối đa trong 7 ngày gần nhất.
- **Hold back while waiting** (mặc định 5): nếu còn từng ấy video của lịch chưa qua bước duyệt frame (đang chuẩn bị hoặc đang chờ duyệt), lần chạy này không làm thêm. Duyệt bớt ở [Videos](/videos) thì lịch chạy tiếp.

Ngoài ra, nút **Daily limit** đầu trang đặt giới hạn chung cho **tất cả lịch cộng lại**, tính bằng số video mỗi ngày.

Khi chạm giới hạn, lần chạy làm ít video hơn hoặc không làm, ghi **Skipped: Held back…** kèm lý do, và Telegram báo cho bạn. Outlier bạn tự bấm **Clone** không bị chặn bởi giới hạn, nhưng vẫn được tính vào số video của lịch.

## Chạy thử (Dry run)

Muốn biết lịch sẽ làm gì mà không tốn gì, bấm **Dry run** trên thẻ lịch, hoặc ở góc trái hộp thoại khi đang tạo hay sửa lịch (thử luôn cấu hình chưa lưu). App cho xem:

- 3 lần chạy kế tiếp.
- **Scan**: những kênh sẽ quét.
- **Batch**: sản phẩm đến lượt, và khoảng bao nhiêu credit cho cả video (clip chỉ làm sau khi bạn duyệt frame, hoặc khi Autopilot tự duyệt vì mọi frame qua QC).
- **Clone**: outlier sẽ đưa ra chọn hoặc sẽ clone, mỗi cái cho sản phẩm nào và vì sao (khớp tag hay đến lượt).
- Có bị chặn vì giới hạn không.

Chạy thử không quét, không tạo và không trả tiền gì. Lịch Clone có **Scan those competitors first** thì chạy thử dùng số liệu đã quét lần trước.

## Thông báo Telegram

Bật ở **Settings › Notifications**, nhóm **Schedules** (xem [Quản trị](10-quan-tri.md)): có outlier chờ chọn, lịch lỗi hoặc bị chặn, và (tuỳ chọn) mỗi lần lịch chạy. Khi frame của video do lịch tạo đã xong, bạn nhận thông báo **frames are ready for your review** như mọi video khác.

## Theo dõi và điều khiển

Mỗi thẻ lịch cho biết lịch chạy khi nào, lần kế tiếp (ví dụ "next Fri 18 Dec, 20:00 (in 3 h)") và các lần chạy gần nhất:

| Trạng thái | Nghĩa |
|---|---|
| **Done** | Đã chạy xong; dòng bên cạnh nói đã làm gì |
| **Skipped** | Không có gì để làm (không có outlier mới, không kênh nào khớp), bị chặn vì giới hạn, hoặc lỡ giờ vì app tắt |
| **Failed** | Lỗi; dòng bên cạnh nói lý do |
| **Running** | Đang chạy |

- Công tắc **On/Off**: tạm dừng hoặc chạy lại. Bật lại thì lịch tính giờ từ lúc bật, không chạy bù các lần đã lỡ.
- **Run now**: chạy ngay, không đổi giờ chạy kế tiếp.
- **Dry run**: chạy thử (xem trên).
- **Edit**.
- Nút **⋯**:
  - **Pause until…**: tạm dừng đến một ngày (ví dụ nghỉ Tết). Lịch không chạy theo giờ cho đến đầu ngày đó, rồi tự chạy lại; thẻ ghi **Paused until …**. Muốn chạy lại sớm, bấm **⋯ › Resume now**. Trong lúc tạm dừng, **Run now** vẫn dùng được.
  - **Duplicate**: tạo bản sao (tên thêm "(copy)", đang tắt) để sửa nhanh thành lịch khác rồi bật.
  - **Delete**: xoá lịch không xoá video hay batch nó đã tạo.

## Khi app tắt đúng giờ chạy

Lịch chỉ chạy khi app đang mở. Nếu app tắt đúng giờ:
- **Scan channels** chạy bù một lần khi app mở lại.
- **Batch** và **Clone** trễ quá 2 tiếng thì **không chạy bù** (ghi **Skipped**), để app không tự tiêu tiền vào giờ bạn không chọn. Lần kế tiếp vẫn chạy đúng giờ.
