# Products: thư viện sản phẩm

Lưu mỗi sản phẩm một lần rồi chọn lại ở [Schedules](13-lich-tu-dong.md) và Batch, thay vì dán link mỗi lần. Mở [Products](/products) ở thanh bên. Ai đăng nhập cũng thêm và sửa được.

## Thêm sản phẩm

1. Bấm **+ Add product**.
2. **Link to its page**: link trang sản phẩm (Etsy, Shopify hoặc trang bất kỳ). App đọc ảnh và thông tin từ đây. Mỗi link chỉ lưu một lần.
3. **Name**: tên sản phẩm; để trống thì app dùng tiêu đề trang.
4. **Tags**: các từ cách nhau bằng dấu phẩy, ví dụ `Dodgers, Día de los Muertos`. Dùng để ghép sản phẩm với video đối thủ (xem bên dưới).
5. **Facts** (không bắt buộc): điều người viết cần biết, như size, chất liệu, hình in. App đưa vào mỗi video làm cho sản phẩm này.
6. Bấm **Add**.

Bấm tên sản phẩm để sửa. Nút **⋯** có **Edit…**, **Open its page** và **Delete**. Ô tìm kiếm tìm theo tên, link, tag và facts.

## Dùng sản phẩm đã lưu

- **Schedules**: trong hộp thoại lịch Batch hoặc Clone, bấm **+ From the library** cạnh ô Products, tích sản phẩm, bấm **Add**. Sau này sửa sản phẩm trong thư viện thì lịch dùng bản mới ở lần chạy sau.
- **Batch** ([Video Ads › Batch](/create/batch)): bấm **+ From the library** cạnh **+ Add product**. Mỗi sản phẩm chọn thành một dòng có sẵn link, tên và facts.

## Tag: clone đúng sản phẩm theo chủ đề

Lịch **Clone new outliers** mặc định ghép theo tag (**By its tags, then in turn**). Khi tìm được một outlier, app xem tiêu đề video:

- Sản phẩm nào có tag nằm trong tiêu đề thì được chọn. App không phân biệt hoa thường hay dấu, và chỉ khớp nguyên từ: "Dodgers" khớp "dodgers jersey" nhưng không khớp "dodgersfan".
- Nhiều sản phẩm khớp thì chọn sản phẩm khớp nhiều tag nhất; bằng nhau thì chọn sản phẩm gần lượt nhất.
- Không sản phẩm nào khớp thì lấy sản phẩm đến lượt như bình thường.

Ví dụ: sản phẩm "Dodgers Día jersey" có tag `Dodgers, Día de los Muertos`, sản phẩm "Lakers jersey" có tag `Lakers`. Video đối thủ "POV: the Dia de los Muertos Dodgers jersey" sẽ được clone cho Dodgers Día jersey.

Xoá một sản phẩm thì các lịch đang dùng nó vẫn giữ tên và link, nhưng mất facts và tag.
