# Channels: kênh của mình và đối thủ

Theo dõi các kênh TikTok, YouTube, Instagram, Facebook của mình và của đối thủ: lượt xem từng video theo thời gian, và video nào vượt hẳn mức thường của kênh để clone lại.

## Dùng để làm gì

[Channels](/channels) có ba tab:

- **Our channels**: kênh của mình. Xem video nào đang lên, và đánh dấu mỗi bài đăng là video nào làm trong app.
- **Competitors**: kênh đối thủ. Tìm video có lượt xem gấp nhiều lần mức thường của họ (**Outlier**), rồi bấm **Clone this** để làm video tương tự.
- **Trends**: video đang lên trong ngách, gom từ kênh đối thủ và từ từ khóa, #hashtag bạn theo dõi (xem mục **Trends: video đang lên** bên dưới).

App chỉ đọc những gì ai cũng xem được: không đăng nhập, không đăng bài, không tải video về.

## Người quản lý kênh

Mỗi kênh của mình có một hoặc nhiều người quản lý (thành viên của app). Thẻ kênh và trang kênh ghi **Managed by …**.

- Chỉ owner chọn người quản lý: menu ⋯ của thẻ kênh (hoặc của trang kênh) → **Managers…**, tick người, bấm **Save**. Danh sách chỉ gồm các member (lấy từ Settings › Users); owner không có trong danh sách vì owner đã thấy mọi kênh.
- Thành viên (member) chỉ thấy ở tab **Our channels** các kênh mình quản lý; tab **Competitors** thì thấy hết. Ở [Videos](/videos), member chỉ thấy video mình làm và video được gắn với kênh mình quản lý (xem [Thư viện](08-thu-vien.md)).
- Mở thẳng bằng link cũng vậy: member mở trang video (`/runs/…`), Editor, trang Social, trang Edit video của một video không được thấy thì app báo không tìm thấy; API cũng trả 404 (kể cả API token của member). Owner và token của owner không bị giới hạn. Link chia sẻ để duyệt (`/share/…`) vẫn mở được cho người ngoài.
- Lô video (Batch, Import ở `/create/batch`): member chỉ thấy lô do mình tạo, hoặc lô có ít nhất một video mình được thấy. Mở lô người khác tạo thì chỉ hiện các video mình được thấy (các video còn lại ghi là của người khác), và chỉ người tạo lô hoặc owner mới bấm được **Stop the batch** / **Resume**. Lô không được thấy thì app báo không tìm thấy.
- Mở `/create?project=…` của một bản nháp không được thấy thì app báo không tìm thấy (không mở bước Shot plan trống).
- AI Copywriter (Flo) cũng theo đúng quy tắc này: khi Flo đọc các video đã làm để học giọng thương hiệu, member chỉ cho Flo xem video mình được thấy.
- Member tự thêm một kênh của mình thì thành người quản lý kênh đó.
- Owner thấy mọi kênh, mọi video.

## Thêm kênh

1. Mở tab cần thêm, bấm **+ Add channel**.
2. Dán link kênh, ví dụ `tiktok.com/@ten`, `youtube.com/@ten`, `instagram.com/ten`, `facebook.com/tentrang`. App hiện ngay nền tảng và tên kênh nhận ra được; link một video (trừ video TikTok) hoặc trang khác sẽ bị báo lỗi kèm cách sửa.
3. Chọn **Our channel** hoặc **Competitor**, ghi chú nếu muốn, bấm **Add channel**.

App đọc video của kênh ngay sau đó (kênh YouTube mất 1–2 phút). Thẻ kênh hiện số video, tổng lượt xem, lượt xem trung vị (**Median**), người theo dõi (khi nền tảng cho xem) và lần quét gần nhất.

Khi một tab có kênh của từ hai nền tảng trở lên, phía trên các thẻ có thanh lọc **All**, **TikTok**, **YouTube**, **Instagram**, **Facebook** (chỉ hiện nền tảng đang có kênh, kèm số kênh). Bấm một nền tảng để chỉ xem kênh của nền tảng đó; tải lại trang vẫn giữ lựa chọn. Ô **Search name, handle, note…** bên cạnh tìm theo tên kênh, handle, ghi chú, link hoặc tên người quản lý (gõ không dấu cũng được). Mỗi trang hiện 12 kênh; nhiều hơn thì dùng **← Previous**, **Next →** hoặc số trang ở cuối danh sách.

Menu ⋯ của thẻ: **Name and note…** (đổi tên, ghi chú), **Move to Competitors** / **Move to Our channels**, **Delete channel**. Xoá kênh chỉ xoá dữ liệu trong app, không đụng gì trên nền tảng.

## Nền tảng nào đọc tự động

| Nền tảng | Đọc tự động | Ghi chú |
|---|---|---|
| TikTok | Có | 40 video mới nhất: lượt xem, like, bình luận, ngày đăng. Không có số người theo dõi. |
| YouTube | Có | Gộp tab Shorts và Videos, 40 video mới nhất. Video dài chỉ có lượt xem và ngày đăng gần đúng; like và bình luận có khi bấm **Refresh numbers**. App đọc từng video một; khi YouTube từ chối vì hỏi quá nhiều, app tự nghỉ 3 giờ rồi mới đọc tiếp, clone do bạn bấm vẫn được thử. |
| Instagram | Có, khi đã kết nối Meta hoặc có key ScrapeCreators | Kênh của mình đã kết nối Meta: 40 reels mới nhất với lượt xem, like, bình luận. Kênh khác (đối thủ, kênh mình không quản lý) qua ScrapeCreators: video công khai với lượt xem, like, bình luận. Không có key mà kênh đối thủ là tài khoản doanh nghiệp/nhà sáng tạo: like và bình luận, không có lượt xem. |
| Facebook | Có, khi đã kết nối Meta hoặc có key ScrapeCreators | Trang của mình đã kết nối Meta: video và reels mới nhất với lượt xem, like, bình luận, độ dài. Trang khác qua ScrapeCreators: reels mới nhất với lượt xem (có thể làm tròn, kiểu 1.2K), like và bình luận của vài video mới nhất. |

Với Instagram và Facebook không đọc tự động được (chưa kết nối Meta, chưa có key ScrapeCreators, hoặc tài khoản để riêng tư): vào trang kênh, bấm **Add video by link** cho từng video. App thử đọc số liệu; đọc không được thì gõ tay lượt xem, like, bình luận (menu ⋯ → **Edit numbers…**).

## Ứng dụng Meta (cho Instagram và Facebook)

Để kênh Instagram và Facebook **của mình** tự cập nhật số liệu, app cần một ứng dụng Meta. Chỉ chủ app làm bước này, một lần.

1. Mở [developers.facebook.com/apps](https://developers.facebook.com/apps) bằng tài khoản Facebook của bạn. Chọn một ứng dụng loại **Business**, hoặc bấm **Create App** để tạo mới. Ứng dụng loại Consumer không đọc được số Instagram hay Trang.
2. Trong ứng dụng, thêm 2 use case: quản lý nội dung Instagram, và quản lý Trang (Pages).
3. **App ID** nằm ngay dưới tên ứng dụng. **App Secret** ở App settings › Basic › App secret › Show.
4. Trong app mình, vào **Settings › Meta app**, nhập App ID và App Secret rồi bấm **Save and check**. App hỏi Meta ngay: hiện **Works** cùng tên ứng dụng là đúng; hiện **Refused** thì xem lại hai ô.
5. Ở App roles › Roles của ứng dụng Meta, thêm tài khoản Facebook của người giữ từng kênh làm **Tester**. Mỗi người nhận lời mời một lần.

App Secret được mã hoá trên máy này, không bao giờ hiện lại (chỉ 4 ký tự cuối). Muốn đổi thì bấm **Replace**; để trống ô App Secret là giữ mã cũ.

Điều kiện với kênh: Instagram phải là tài khoản chuyên nghiệp (Business hoặc Creator) **đã liên kết với một Trang Facebook của mình**; Facebook phải là **Trang**, không phải trang cá nhân.

### Kết nối kênh

1. Trong ứng dụng Meta, mục Facebook Login for Business › Settings, thêm địa chỉ hiện ở **Settings › Meta app** (thường là `https://creative.dailyneb.co/meta/callback`) vào **Valid OAuth Redirect URIs**, rồi lưu.
2. Người đang quản lý các Trang Facebook (đã được thêm làm Tester) mở **Settings › Meta app**, bấm **Connect with Facebook**, đăng nhập và tích chọn các Trang của mình (kèm Instagram liên kết).
3. Xong, app quay về Settings, báo **Connected** và đọc ngay các kênh được kết nối. Từ đó việc quét hằng ngày tự cập nhật số liệu.

Trên thẻ kênh ở [Channels](/channels), kênh đã kết nối có nút **Scan now** và dòng **Scanned … · through Meta**; kênh Instagram đối thủ là tài khoản doanh nghiệp/nhà sáng tạo ghi **through Meta, no views**. Bảng **Our Instagram and Facebook channels** cho biết kênh nào đang đọc qua kết nối nào. Kênh hiện *not covered by a connection* nghĩa là tên kênh trong app không khớp tên Trang/Instagram đã kết nối, hoặc chưa tích chọn Trang đó khi đăng nhập: bấm **Connect with Facebook** lần nữa. Nếu Meta thu hồi quyền, kết nối hiện **Connect again**.

## ScrapeCreators (kênh Instagram, Facebook mình không quản lý)

Meta chỉ cho xem lượt xem của kênh mà bạn có quyền quản lý. Với kênh đối thủ, hoặc kênh của người khác mà bạn không phải owner/editor, app đọc qua dịch vụ trả phí ScrapeCreators. Dịch vụ này đọc dữ liệu công khai của trang.

1. Đăng ký ở **scrapecreators.com** (có credit miễn phí, không cần thẻ) và sao chép API key trong dashboard.
2. Trong app, vào **Settings › ScrapeCreators**, dán key rồi bấm **Save and check**. Hiện **Works** cùng số credit còn lại là đúng. Bước kiểm tra này không tốn credit.
3. Từ đó mọi kênh Instagram và Facebook chưa kết nối Meta đều tự quét mỗi ngày, cũng có nút **Scan now**. Thẻ kênh ghi **Scanned … · through ScrapeCreators**. Kênh đã kết nối Meta vẫn đọc qua Meta.

Chi phí: mỗi lần gọi tốn 1 credit. Một lần quét tốn khoảng 2–4 credit mỗi kênh; thêm một video bằng link, hoặc bấm làm mới số liệu một video, tốn 1 credit. Lượt xem Instagram là số công khai, không tính lượt xem từ Facebook của bài đăng chéo. Tài khoản riêng tư thì không đọc được.

## Quét hằng ngày

App tự quét lại mỗi kênh khoảng một lần mỗi ngày (vài kênh mỗi nửa tiếng, khi app đang chạy). Mỗi lần quét ghi lại số liệu của ngày hôm đó, nên cột **Views over time** dần thành đường lượt xem theo ngày. Muốn xem ngay thì bấm **Scan now**. Muốn tự chọn giờ quét (ví dụ 8h và 20h mỗi ngày) thì tạo lịch **Scan channels** ở [Schedules](13-lich-tu-dong.md); khi lịch đó bật, việc quét hằng ngày mặc định tắt.

## Trang của một kênh

Bấm **Open** trên thẻ kênh. Bảng video có: ảnh bìa, tiêu đề (bấm để mở trên nền tảng), ngày đăng, lượt xem, like, bình luận, điểm **×N** (lượt xem chia cho trung vị của 40 video mới nhất), và đường lượt xem theo ngày. Sắp xếp theo **Recent**, **Most views** hoặc **Best score**. Ô **Search title, app video…** tìm video theo tiêu đề hoặc tên video của app đã gắn; đổi cách sắp xếp vẫn giữ từ đang tìm. Mỗi trang hiện 25 video, chuyển trang ở cuối bảng.

- **Outlier**: video đạt từ 3× trung vị trở lên, tức khán giả phản ứng mạnh hơn hẳn thường lệ.
- **Clone this** (kênh đối thủ): mở [Tạo Video Ads](04-tao-video-ads.md) với link video đó điền sẵn làm video mẫu.
- **Link to app video** (kênh của mình): chọn video trong app tương ứng với bài đăng này.
- Menu ⋯ của từng video: **Refresh numbers** (đọc lại số liệu), **Edit numbers…** (gõ tay; số gõ tay thành số liệu của hôm nay), **Remove from list**.

## Gắn video với kênh sẽ đăng

Mỗi video có thể gắn với một hoặc nhiều kênh của mình mà nó sẽ đăng lên. App chưa tự đăng bài: đây là kế hoạch, kèm những gì cần khi đăng.

- **Lúc tạo video**: ô **Channels** ở bước Product của [Tạo Video Ads](04-tao-video-ads.md); khi làm batch thì chọn cho cả batch (đổi riêng từng sản phẩm được); khi import file thì dùng cột **Channel**.
- **Sau khi tạo**: ở [Videos](/videos), menu ⋯ → **Channels…**. Tick kênh, và với mỗi kênh ghi **Caption**, **#hashtags**, ngày giờ dự kiến đăng, rồi bấm **Save**. Nhiều video một lúc: tick các thẻ → **Tag channels**.
- Ai cũng gắn được; danh sách liệt kê mọi kênh của mình, kênh bạn quản lý ghi **mine**. Lúc tạo video, danh sách là ô xổ xuống, tìm được theo tên kênh hoặc nền tảng.
- Video làm bằng **Only a script** (VSL wizard): ô **Channels** ở tab **Visual brief**, như ở bước Product.
- Trang của video ghi các kênh đã gắn và trạng thái (**To post** kèm giờ, **Posted** kèm lượt xem, **Skipped**), có nút **Channels…** (cùng hộp thoại như ở Videos) và **Mark as published…** khi video đã xong.

**Cảnh báo đăng trùng**: khi gắn hoặc đánh dấu đã đăng một video lên kênh thứ hai **cùng nền tảng** (ví dụ hai kênh TikTok), app báo "This video is already on TikTok @x — post it again on @y?". Đây chỉ là cảnh báo, vẫn lưu được. Ở **Tag channels**, bấm **Apply** lần đầu sẽ hiện cảnh báo, bấm **Tag anyway** để làm tiếp.

Thẻ video ở Videos hiện các kênh đã gắn: **posted** (đã đăng, kèm lượt xem) đứng trước, rồi **to post** (chưa đăng, kèm ngày/tháng và giờ dự kiến, ví dụ 16/12 19:30), **skipped** (bỏ qua).

## Danh sách To post của kênh

Trang của một kênh của mình có mục **To post**: các video gắn với kênh mà chưa đăng, giờ dự kiến sớm nhất đứng đầu (quá giờ thì chữ chuyển màu).

- **Copy caption**, **Copy hashtags**, **Copy both**: chép để dán khi đăng.
- **Mark as posted…**: dán link bài đã đăng, bấm **Mark as posted**. Bài vào danh sách video của kênh, gắn với video, và video chuyển sang **posted**.
- **Edit**: sửa caption, hashtag, giờ dự kiến.
- **Skip**: bỏ qua, không đăng lên kênh này. **Show skipped** để xem lại, **Put back to post** để đưa trở lại.
- Video chưa làm xong ghi **Not made yet** hoặc **Not ready yet**. Bản nháp bị lỗi trước khi thành video ghi **Failed — not made** (mờ đi, không có nút **Mark as posted…**, không tính vào số chờ đăng): mở lại để làm lại, hoặc **Skip** để bỏ khỏi danh sách.
- Dòng **also on @x** (màu vàng): video này cũng đã gắn hoặc đã đăng trên một kênh khác cùng nền tảng.

## Lịch đăng (Calendar)

Ở [Channels](/channels), bấm **Calendar** (trang [Posting calendar](/channels/calendar)): các video gắn kênh xếp theo giờ dự kiến đăng.

- **Week** (mặc định) hoặc **Month**; **‹** **Today** **›** để chuyển tuần/tháng.
- Mỗi kênh một màu, chú thích tên kênh ở trên. Lọc một kênh (ô **All channels**) hoặc chỉ kênh mình quản lý (**My channels**, chỉ hiện khi bạn quản lý ít nhất một kênh).
- Mỗi ô ghi giờ, tên video, kênh, trạng thái (to post / posted / skipped). Bấm vào để mở khung bên phải: **Copy caption**, **Copy hashtags**, đổi **Planned date and time** rồi **Save**, **Mark as posted…**, **Skip** (hoặc **Put back to post**).
- **Unscheduled**: video cần đăng mà chưa đặt giờ.
- Member chỉ thấy các kênh mình quản lý.

## Gợi ý video cho bài vừa quét

Sau mỗi lần quét kênh của mình, app so mỗi bài mới (chưa gắn video app) với các video đang chờ đăng trên kênh đó: ngày đăng gần giờ dự kiến (trong vòng ±3 ngày), độ dài gần bằng bản xuất, chữ trong tiêu đề trùng với tên, caption, hashtag.

- Chỉ ngày đăng khớp thì chưa đủ: phải thêm độ dài khớp hoặc có chữ trùng.
- Độ dài lệch rõ (cả hai đều biết độ dài và chênh hơn 3 giây hoặc hơn 35% video dài hơn, lấy số lớn hơn) thì không gợi ý, dù ngày và chữ có khớp.

- Thẻ kênh hiện **N to confirm** khi có gợi ý.
- Trong bảng video của trang kênh, cột App video ghi **Suggested: <tên video>** kèm lý do. Bấm **Confirm** để gắn (video chuyển sang **posted**, như **Link to app video**), **Not this** để bỏ (gợi ý đó không hiện lại), **Other…** để chọn video khác.

## Báo cáo (Report)

Ở [Channels](/channels), bấm **Report** (trang [Performance report](/channels/report)), chọn **Last 7 / 30 / 90 days**:

- **Views gained by week**: mỗi kênh của mình một biểu đồ cột lượt xem tăng thêm mỗi tuần (tính từ số liệu các lần quét hằng ngày; rê chuột lên cột để xem số), kèm số bài đăng trong kỳ và lượt xem trung vị mỗi bài.
- **Top posts**: 10 bài nhiều lượt xem nhất trong kỳ.
- **App videos posted**: các bài đã gắn với video làm trong app, gom theo loại quảng cáo (Social, UGC, VSL), template, sản phẩm, người làm (**Made by**) và mô hình video (**Video model**): số bài, tổng và trung vị lượt xem, **×median** và **Outliers**.
  - **×median** là bài đó đạt gấp mấy lần video thường của chính kênh đăng nó (×1 = như thường, ×2 = gấp đôi). Nhờ vậy kênh to và kênh nhỏ so được với nhau. Từ 3 bài trở lên: ×1.5 trở lên tô xanh, dưới ×0.6 tô đỏ.
  - **Outliers**: số bài vượt hẳn mức thường của kênh.
- **Remakes against their original**: bài của mình làm từ video của kênh khác (nút **Make one like it**, hoặc dự án tạo từ link video đó), đặt cạnh video gốc để so lượt xem và ×median.

Ở trang [Templates](/templates), mẫu nào đã có video được đăng và gắn với bài thì hiện thêm một dòng kết quả, ví dụ **Works** · 4 posts · ×2.1 · 1 outlier. Từ 3 bài: **Works** khi trung vị ×median từ ×1.5, **Weak** khi dưới ×0.6. Số liệu chỉ có khi bài đăng được gắn với video trong app (Mark as published, Link to app video, hoặc nhận gợi ý), nên càng gắn đủ thì càng biết mẫu nào hiệu quả.

Kênh quét thưa thì lượt xem tăng dồn vào tuần có lần quét. Member chỉ thấy kênh mình quản lý.

## Thông báo Telegram

Owner bật ở Settings › **Notifications**, nhóm **Channels** (xem [Quản trị](10-quan-tri.md)):

- Video gắn kênh đã xuất xong: "Ready to post on TikTok @x: <video> (managers: …)" kèm giờ dự kiến. Mỗi video trên mỗi kênh báo một lần.
- Kênh đối thủ có outlier mới: kênh, tiêu đề, lượt xem, ×trung vị, link. Mỗi video báo một lần; lần quét đầu tiên của kênh không báo (mọi video đều "mới"), tối đa 5 tin mỗi lần quét.
- Tóm tắt hằng ngày (mặc định tắt): khoảng 8 giờ sáng, các video hẹn đăng hôm nay mà chưa đăng, theo kênh.

## Trends: video đang lên

Tab **Trends** gom vào một bảng các video đang lên, mỗi video có sẵn nút để làm video từ nó.

- **Nguồn** (thanh trên cùng): **All**, **Competitors** (outlier của kênh đối thủ), **Keywords & hashtags** (video tìm được theo từ khóa), **Sounds** (âm thanh được dùng nhiều).
- **Bộ lọc** (nút góc phải, ghi sẵn bộ lọc đang dùng, ví dụ **Worth copying · last 7 days · 3× or more**): bấm để đổi.
  - Thời gian đăng: 48 giờ, 7 ngày hoặc 30 ngày gần đây.
  - Điểm: từ 2×, 3×, 5× hoặc 10× trung vị trở lên.
  - **Worth copying / Every video**: mặc định chỉ hiện video đáng làm theo. Sau mỗi lần tìm, Claude xem ảnh bìa của từng video mới (mỗi video một lần, tính vào tài khoản Claude của app) và chỉ giữ video quay sản phẩm mà mình làm lại được; tin tức, trận đấu, video cầu thủ bị bỏ ra. Video quay đúng loại hàng shop đang bán (theo [Best sellers](14-san-pham.md)) nằm trên, rồi mới đến loại khác; trong mỗi phần, điểm cao đứng trước. Chọn **Every video** để xem hết, xếp theo điểm.

### Ready to clone: video đã ghép sẵn sản phẩm

Khi đã đọc đơn ở [Best sellers](14-san-pham.md), đầu trang Trends hiện tối đa 3 video đáng làm theo, mỗi video ghép sẵn một món đang bán chạy. App ưu tiên video quay đúng tên và loại hàng của món (áo 49ers với áo 49ers), thiếu thì lấy video cùng loại hàng. Mỗi đội hoặc thương hiệu một món.

Trước khi đưa một video vào đây, Claude xem các khoảnh khắc trải đều từ đầu đến cuối video (mỗi video một lần, tính vào tài khoản Claude của app). Video chê, đùa cợt hoặc làm hỏng sản phẩm, ví dụ cuối video vứt áo vào thùng rác, bị bỏ ra khỏi đây và khỏi **Worth copying**. Vì vậy cặp mới có thể hiện chậm vài phút sau khi tìm. Muốn đổi số video giữ sẵn hoặc tắt hẳn phần này: mở lịch **Scan channels** ở [Schedules](13-lich-tu-dong.md), ô **Videos kept ready to clone**.

App giữ sẵn file của các video này (tự xóa khi video không còn trong danh sách 7 ngày hoặc bị ẩn), nên bấm **Clone** là làm luôn, không phải tải lại từ TikTok hay YouTube.

- **Clone**: chạy luôn cho món đó và ở lại trang, để bạn duyệt tiếp cặp khác. Bấm **Started · open** để xem tiến độ. Chỉ tốn tiền từ lúc bấm nút này.
- **Other product**: vẫn video đó, chọn món khác.
- **Hide**: bỏ video này, cặp khác thế chỗ.

Với video ngoài phần này, khi bấm **Clone** app thử link trước vài giây. Video riêng tư, video chỉ cho người đã đăng nhập xem, hoặc trang đang chặn máy bạn thì app báo ngay lý do. Khi đó chọn video khác, hoặc tự tải video về rồi tạo clone mới bằng **or upload a file**.

Muốn sáng nào cũng được báo: tạo lịch **Scan channels** có tích **Also search the Trends keywords** ở [Schedules](13-lich-tu-dong.md). Tìm xong mà có cặp mới thì app gửi thông báo kèm link Trends.

### Theo dõi từ khóa và #hashtag

Cần key ScrapeCreators (xem mục ScrapeCreators ở trên). Bấm **Edit keywords** (chưa có từ khóa nào thì là **Add keywords**) để mở ô **Keywords & hashtags**, rồi gõ từ khóa (ví dụ `serum review`) hoặc hashtag (ví dụ `#skincareroutine`), tích nền tảng cần tìm (TikTok, Instagram, YouTube) rồi bấm **Follow**. App tìm ngay lần đầu, sau đó tự tìm lại mỗi ngày một lần. Muốn tìm ngay thì bấm **Search now**. Bấm × trên từ khóa để bỏ theo dõi.

- **Chi phí**: mỗi từ khóa tốn 1 credit ScrapeCreators cho mỗi nền tảng, mỗi lần tìm. Ví dụ 5 từ khóa trên 3 nền tảng, tìm mỗi ngày, tốn 15 credit một ngày. Tối đa 30 từ khóa.
- **Cách chấm điểm**: mỗi video được so với trung vị của các kết quả cùng từ khóa, cùng nền tảng. TikTok và YouTube tính theo lượt xem. Instagram tính theo like, vì kết quả tìm kiếm của Instagram không có lượt xem; cột điểm ghi thêm ♥.
- **Selling now**: từ khóa gợi ý từ những tên đang có đơn ở Best sellers mà chưa từ khóa nào phủ, kèm số đơn 7 ngày. Bấm vào từ khóa để theo dõi trên TikTok và Instagram (2 credit mỗi lần tìm). App không tự thêm. Từ khóa đang theo dõi có nhãn **no sales** nghĩa là shop gần như không bán món nào khớp; bấm × để thôi tốn credit. Theo dõi đủ 10 từ khóa thì app thôi gợi ý.
- TikTok và YouTube tìm video đăng trong tháng này. Instagram chỉ tìm được reel mà Google đã lưu, nên có thể thiếu.

### Làm gì với một video

- **Clone**: hiện ô **Which product is it for?** để chọn best seller sẽ làm theo video này. Món hợp với video (cùng tên, cùng loại hàng) nằm trên đầu ở **Suits this video**; món khác thì gõ vào ô tìm. **Bấm vào món nào là clone chạy luôn**, kiểu Social, dùng model mặc định: app đọc trang sản phẩm, phân tích video rồi vẽ khung hình (bắt đầu tốn tiền từ đây). App mở trang theo dõi; khung hình xong thì dừng chờ bạn duyệt, trừ khi đang bật Autopilot.
  - Bên trái mỗi món có ảnh. Bấm vào ảnh để xem ảnh lớn ngay trong ô này; bấm **Clone** nếu đúng món, hoặc **Back** để quay lại danh sách. Món từ Etsy hoặc file CSV có thể không có ảnh.
  - App không tìm được trang bán của món đó thì hỏi link.
  - Muốn chọn UGC, VSL, giọng đọc hay model: ⋯ → **Clone with options…**, chọn món, app mở [Tạo Video Ads](04-tao-video-ads.md) điền sẵn link video, tên, ảnh và thông tin.
  - Món không có trong danh sách: **Another product**, app mở trang tạo video với link video.
  - Chưa đọc đơn hàng nào ở [Best sellers](14-san-pham.md) thì **Clone** mở thẳng trang tạo video.
  - Video đã có bản clone thì hiện **Cloned · open** để mở project đó; muốn làm thêm cho món khác: ⋯ → **Clone again**.
- Menu ⋯:
  - **Offer to a clone schedule…**: đưa video vào một lịch **Clone new outliers**. Video chờ ở đầu trang [Schedules](13-lich-tu-dong.md) để bạn chọn sản phẩm rồi clone.
  - **Watch … as a competitor**: thêm kênh đã đăng video đó vào **Competitors**.
  - **Hide**: ẩn video khỏi Trends cho mọi người. Bấm **Undo** ngay sau đó nếu ẩn nhầm.

### Sounds

Tab **Sounds** liệt kê âm thanh mà nhiều video tìm được (TikTok, Instagram) cùng dùng. Âm thanh dùng trong từ 2 video trở lên mới hiện; từ 3 video trở lên được ghi **Rising**. Video trong bảng chính có âm thanh đang lên thì ghi **♪ Rising sound**. Bấm **Clone best** để clone video tốt nhất dùng âm thanh đó. Phần này tính từ kết quả tìm kiếm sẵn có, không tốn thêm credit.

## Đánh dấu video đã đăng

Ở [Videos](/videos), trên video đã xong, menu ⋯ → **Mark as published…**. Chọn kênh của mình (kênh đã gắn mà chưa đăng được chọn sẵn), dán link bài đăng (số liệu để trống thì app tự đọc), bấm **Mark as published**. Bài đăng vào danh sách của kênh, gắn với video đó, và được theo dõi lượt xem từ đó trở đi. Video chuyển sang **posted** ở kênh đó; chưa gắn kênh đó thì app tự gắn. Trang của video cũng ghi nó đã gắn và đã đăng ở kênh nào. Cần thêm kênh ở tab **Our channels** trước.

Ở trang kênh, **Link to app video** cũng làm video đó thành **posted**. Bỏ liên kết (**Unlink app video**) hoặc **Remove from list** thì video trở lại **to post**.

## Đọc tiếp

- [Thư viện: Videos, Templates, Folders](08-thu-vien.md)
- [Tạo Video Ads](04-tao-video-ads.md)
