# Products: thư viện sản phẩm

Lưu mỗi sản phẩm một lần rồi chọn lại ở [Schedules](13-lich-tu-dong.md) và Batch, thay vì dán link mỗi lần. Mở [Products](/products) ở thanh bên. Ai đăng nhập cũng thêm và sửa được.

## Thêm sản phẩm

1. Bấm **+ Add product**.
2. **Link to its page**: link trang sản phẩm (Etsy, Shopify hoặc trang bất kỳ). App đọc ảnh và thông tin từ đây. Mỗi link chỉ lưu một lần.
3. **Name**: tên sản phẩm; để trống thì app dùng tiêu đề trang.
4. **More photos** (không bắt buộc): bấm **+ Add** để thêm ảnh trang sản phẩm không có, như mặt sau, patch, tay áo. Tối đa 8 ảnh (PNG, JPEG, WebP, 15 MB mỗi ảnh). Mọi video làm cho sản phẩm này đều dùng chúng cùng ảnh của trang, tổng cộng tối đa 10 ảnh.
5. **Tags**: các từ cách nhau bằng dấu phẩy, ví dụ `Dodgers, Día de los Muertos`. Dùng để ghép sản phẩm với video đối thủ (xem bên dưới).
6. **Facts** (không bắt buộc): mỗi dòng một sự thật, như chất liệu, chữ thêu hay in, những gì sản phẩm **không** có, cách mở hoặc chuyển động (ví dụ "Nắp vặn, không có vòi xịt", "Chỉ sáng màu trắng ấm"). Mọi video làm cho sản phẩm này đều theo các dòng đó: lúc lên kế hoạch, viết lời và kiểm tra (QC).
7. Bấm **Add**.

Bấm tên sản phẩm để sửa. Nút **⋯** có **Edit…**, **Open its page** và **Delete**. Ô tìm kiếm tìm theo tên, link, tag và facts.

Sửa facts ngay khi làm video cũng được: ở ô **Product facts** lúc tạo, hoặc mục **QC notes** của video. Để tích **Also for this product's next videos** thì những dòng bạn đổi được lưu về sản phẩm; bỏ tích thì chỉ dùng cho video đó. Ô tích chỉ hiện khi video được làm từ sản phẩm trong thư viện (ở ô lúc tạo thì hiện sau khi bạn sửa).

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

## Best sellers: sản phẩm nào đáng làm video

Tab **Best sellers** ([Products › Best sellers](/products?tab=sales)) đọc số đơn từ cửa hàng rồi gợi ý sản phẩm nên làm video. App chỉ gợi ý, không tự làm.

### Kết nối hệ thống quản lý đơn của bạn (chủ app)

Dành cho người có hệ thống riêng gom đơn từ nhiều store và shop Etsy, và hệ thống đó có API. API phải trả đúng định dạng ở mục **Định dạng API của hệ thống riêng** bên dưới. Không có thì dùng Shopify hoặc file CSV.

1. Lấy **địa chỉ API** và **API key** của một tài khoản có quyền xem đơn trong hệ thống của bạn.
2. Mở [Settings › Sales](/settings?tab=sales), điền **API address** (ví dụ `https://api.example.com/v1`) và **API key**, bấm **Save and check key**. App ghi rõ key đọc được đơn store, đơn Etsy hay cả hai.
3. Quay lại **Best sellers**, bấm **Read sales now**. Lần đầu đọc 58 ngày nên có thể mất vài phút.

App chỉ giữ sản phẩm, ngày và số lượng, không giữ thông tin người mua. Nguồn này không có giá nên cột doanh thu hiện "—".

### Kết nối Shopify (chủ app)

1. Vào **dev.shopify.com** bằng tài khoản sở hữu cửa hàng → **Apps › Create app › Start from Dev Dashboard**.
2. Ở phần Scopes điền `read_orders,read_products`, bấm **Release**.
3. Trong phần access requests của app, xin **Protected customer data access** (Shopify coi đơn hàng là dữ liệu khách). Không cần xin tên, địa chỉ, điện thoại, email.
4. Bấm **Install app**, chọn cửa hàng.
5. Trong app của mình, mở [Settings › Sales](/settings?tab=sales), điền địa chỉ `…myshopify.com`, **Client ID**, **Client secret** → **Save and check**. Hiện **Works** là được.
6. Quay lại **Best sellers**, bấm **Read sales now**. Sau đó app tự đọc khoảng 2 lần mỗi ngày khi đang mở.

App chỉ đọc, không sửa gì trên cửa hàng, và không lấy thông tin khách.

### Etsy, TikTok Shop và sàn khác

Xuất file CSV từ sàn, bấm **Import CSV**, gõ tên nơi bán (ví dụ `Etsy`), chọn file. File cần cột ngày, tên hoặc SKU sản phẩm, và số lượng. Nên lấy 5 tuần gần nhất. Nhập lại cùng tên nơi bán thì những ngày có trong file được thay, không bị cộng đôi.

### Biết video nào ra đơn

Dùng được khi hệ thống đơn của bạn cho biết khách đến từ đâu (mục `/revenue-email` hoặc `/sales` ở phần định dạng bên dưới).

- Dòng **Orders came from, 30 days** trên bảng **What sold**: tổng số đơn theo từng nguồn, gồm mạng xã hội (TikTok, YouTube, Instagram, Facebook, Threads, Pinterest, Reddit, Snapchat, X), tìm kiếm tự nhiên (Google, Bing, Yahoo, DuckDuckGo, Other search), quảng cáo tìm kiếm (Google Ads, Bing Ads), AI chat (ChatGPT, Perplexity…), Email, SMS, Direct (gõ thẳng địa chỉ hoặc không rõ link), Other sites và Not known. Phần này đọc chạy nền, có thể mất vài phút sau khi đọc đơn.
- Cột **Came from, 30 days** ở bảng **What sold**: khách của món đó đến từ đâu (rê chuột để xem đủ). Chỉ tính những đơn mà hệ thống biết nguồn, nên có thể ít hơn tổng số đơn.
- Trang của một video đã xong có nút **Product link…**: link trang bán đã gắn dấu riêng của video đó, mỗi nền tảng một link. Copy đúng link của nơi bạn đăng rồi đặt vào mô tả, bình luận hoặc bio. Khi có người mua qua link, số đơn hiện ngay cạnh nút.
- Đăng video mà không dùng link này thì app không biết đơn nào do video mang lại.
- Nếu hệ thống chỉ cho biết nguồn của những đơn được ghi cho một người (theo mã trên link, ví dụ `ref=anna`), [Settings › Sales](/settings?tab=sales) có thêm ô **Add to the product links of videos** để điền mã đó. Không thấy ô này nghĩa là không cần điền.

### Định dạng API của hệ thống riêng

Gửi phần này cho người làm hệ thống của bạn. App gọi hai địa chỉ dưới đây bằng `GET`, kèm header `x-api-key`. Có một trong hai là đủ; cái không có thì trả 404, không có quyền thì trả 403.

| Địa chỉ | App gửi | Hệ thống trả |
|---|---|---|
| `/orders` | `startAt`, `endAt` (giờ ISO), `skip`, `take` (100) | `{ "data": { "items": [...] } }` |
| `/etsy-orders` | `startDate`, `endDate` (`YYYY-MM-DD`), `page`, `limit` (100) | `{ "data": { "data": [...], "totalPages": 3 } }` |

Lúc kiểm tra key, app gọi `/orders` bằng `startDate`, `endDate` và `take`. Mỗi dòng là một món trong đơn. Ngày tính theo giờ New York.

- Dòng của `/orders`: `_id` (mã đơn), `lineItemId`, `name` (số đơn), `orderTime`, `title`, `product_id`, `quantity`, `store.name`; nếu có thì thêm `store.storeUrl` (địa chỉ web của store ShopBase, để app tự tìm trang bán theo `product_id`), `titleSearch`, `cancelledAt`, `refunds[].refundLineItem[].quantity`. Đơn huỷ và đơn có số kết thúc bằng `-resend` hoặc `-gift` không tính.
- Dòng của `/etsy-orders`: `_id` (mã dòng), `orderId`, `date`, `shopName`, `productName`, `quantity`; nếu có thì thêm `sku`, `isRefund`, `isCancel`, `customStatus` (`Canceled`, `Refunded`).

Không bắt buộc, để biết khách đến từ đâu. Nên có `/revenue-email` vì nó biết mọi đơn; không có thì app dùng `/sales`:

| Địa chỉ | App gửi | Hệ thống trả |
|---|---|---|
| `/revenue-email` | `startDate`, `endDate` (tối đa 32 ngày), `page`, `limit` (10000) | `{ "data": { "items": [...], "totalPages": 1 } }`: mọi đơn kèm lượt vào web; được trả lời trong tối đa 4 phút |
| `/sales` | `startDate`, `endDate`, `page`, `limit` (100) | `{ "data": { "items": [{ "_id", "ordersCount" }], "totalPages": 1 } }`: những người được ghi đơn |
| `/sales/<_id>` | như trên | `{ "data": { "items": [...], "totalPages": 1 } }`: các đơn của người đó |

Mỗi đơn của `/revenue-email` có `_id`, `orderId` (số đơn), `orderCreatedAt`, `store.name`, `utmSource`, `utmMedium`, `utmCampaign` (dấu của video), `referrer`, `channel` và `lineItems[].product_id`.

Mỗi đơn của `/sales/<_id>` có `_id`, `name`, `created_at`, `page_url` (link khách vào, còn nguyên `utm_source`, `utm_content`) và `line_items[].product_id` (cùng số với `/orders`); có thể thêm `cancelled_at`. App chỉ lưu nguồn, dấu của video và số đơn theo ngày, không lưu link.

### Các trạng thái

Tính theo **số đơn**, 7 ngày trọn gần nhất so với tuần thường (trung bình 28 ngày trước đó).

| Trạng thái | Nghĩa là | Gợi ý làm video khi |
|---|---|---|
| **Rising** | Từ 5 đơn, gấp rưỡi tuần thường trở lên và không phải do ngẫu nhiên | Chưa đủ 2 video trong 30 ngày |
| **Steady** | Từ 5 đơn một tuần, không đổi rõ | Chưa có video nào trong 30 ngày |
| **Fading** | Còn một nửa tuần thường hoặc ít hơn | Chưa có video nào trong 30 ngày |
| **Few orders** | Dưới 5 đơn, quá ít để kết luận | Không |
| **Many refunds** | Từ 20% số món bị hoàn | Không |
| **Sold out** | Hết hàng hoặc đã ngừng bán | Không |

Cột **Usual week** hiện "—" khi chưa đọc đủ 14 ngày trước đó. Doanh thu chỉ chủ app thấy.

### Làm video từ gợi ý

- **Make a video**: thêm sản phẩm vào thư viện nếu chưa có (app tự tìm trang bán của nó; không tìm được, thường là món Etsy hoặc món nhập từ CSV, thì app hỏi link trang bán), rồi mở [Batch](/create/batch) đã điền sẵn sản phẩm. Bạn chọn template và bấm chạy, lúc đó mới tốn tiền.
- Muốn làm theo một video đang lên: vào [Trends](09-kenh.md), bấm **Clone** ở video đó rồi chọn best seller.
- Mỗi đội hoặc thương hiệu chỉ được gợi ý một món, món đáng làm nhất. Các mẫu khác nằm trong bảng **What sold**, bấm ⋯ để làm video.
- **Not now**: hai tuần không gợi ý món này. Muốn gợi ý lại: ⋯ của món đó trong bảng → **Suggest it again**.
- **⋯ › Same as a library product…**: ghép món bán ở nhiều nơi về cùng một sản phẩm để cộng chung. Mẫu copy sang nhiều store ShopBase trong hệ thống đơn của bạn thì app tự gộp thành một dòng khi tên trang giống nhau (phần sau `/products/`); trùng tên sản phẩm thôi thì không gộp, vì có thể là hai mẫu khác nhau. Gộp nhầm thì chọn **None** trong mục này để tách ra. App cũng tự ghép khi trùng link hoặc SKU (SKU dùng chung cho nhiều mẫu thì bỏ qua).

Bán chạy có thể do quảng cáo hoặc mùa lễ, nên xem lại trước khi làm nhiều video.
