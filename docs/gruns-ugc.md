# Làm video UGC cho Grüns — từng bước

Tài liệu này đi hết một video quảng cáo kiểu **UGC** (người thật tự quay bằng điện thoại) cho **Grüns Superfoods Greens Gummies**, theo đúng 4 bước của wizard: **Script → Style → Voice → Visual brief**, sau đó duyệt khung hình, sửa và xuất file.

- Sản phẩm: **Grüns** (túi xanh lá, chữ "grüns" vàng, kẹo gấu xanh đậm)
- Độ dài: khoảng **45 giây**, khổ **9:16**
- Chi phí vendor dự kiến: khoảng **$1.9** một video (ước tính, xem mục 5)

---

## Mục lục

0. [Chuẩn bị](#0-chuẩn-bị)
1. [Bước 1 — Script](#1-bước-1--script)
2. [Bước 2 — Style](#2-bước-2--style)
3. [Bước 3 — Voice](#3-bước-3--voice)
4. [Bước 4 — Visual brief và ảnh tham chiếu](#4-bước-4--visual-brief-và-ảnh-tham-chiếu)
5. [Xác nhận chi phí](#5-xác-nhận-chi-phí)
6. [Duyệt khung hình](#6-duyệt-khung-hình)
7. [Sửa trong Editor và xuất MP4](#7-sửa-trong-editor-và-xuất-mp4)
8. [Lỗi thường gặp](#8-lỗi-thường-gặp)

---

## 0. Chuẩn bị

Mở **hai terminal**:

| Terminal | Lệnh | Thấy dòng này là được |
|---|---|---|
| 1 | `npm run dev` | `Ready` — mở `http://localhost:3000/vsl` |
| 2 | `npm run worker` | `[worker] role=all, polling every 1000ms` |

> Không có worker thì run nằm im ở `queued` và Editor báo *"no worker is picking it up"*. Web app chỉ xếp việc vào hàng đợi, worker mới là thứ làm.

**Ảnh sản phẩm** cần có sẵn (PNG / JPEG / WebP, tối đa 12MB):

| Ảnh | Dùng để | Ghi chú |
|---|---|---|
| Túi Grüns chụp thẳng, nền sạch | Ảnh chính, **dùng luôn làm cảnh pack shot cuối** | Tải lên **đầu tiên** |
| Gói nhỏ (sachet) + vài viên kẹo thật | Cho AI thấy đúng hình và màu viên kẹo | Kẹo là **gấu xanh đậm** |

Ảnh PNG tách nền cũng dùng được: nền trong suốt sẽ tự thành nền trắng.

---

## 1. Bước 1 — Script

Dán script vào ô **Source script**, đặt tên run (ví dụ `Grüns — UGC #1`), rồi bấm **→ Choose a style**.

### Script mẫu (~150 từ, ~45 giây)

> **Chỉ copy phần chữ tiếng Anh bên trong khung**, không copy tiêu đề, dấu ``` hay bảng bên dưới. Mọi chữ trong ô script đều bị **đọc thành tiếng** và tính tiền. Wizard sẽ chặn nếu thấy tiêu đề `#`, khung ```, bảng `| … |` hoặc chữ đậm `**`.

```
Okay, I have to be honest about something. I was the person buying spinach every
Sunday and throwing it out every Friday. I tried the green powders. They taste like
a lawn, and the shaker bottle just lived in my sink. Then my sister sent me these.
Grüns. They're superfoods greens gummies, in one little pack a day. I keep a pack in
my bag, one on my desk, one in the car. Tear it open, eat the gummies, done. And they
actually taste good. Fresh and sweet, not like a salad. Every pack is made to support
gut health, energy, immunity, recovery, beauty and cognition. Twenty-eight daily
packs in a bag, so one bag is my whole month. If greens just never happen for you
either, tap below and try Grüns.
```

### Viết script UGC thế nào

| Nguyên tắc | Vì sao |
|---|---|
| **Ngôi thứ nhất, giọng nói chuyện** ("Okay, I have to be honest…") | UGC phải nghe như người thật kể, không như quảng cáo |
| **Hook trong câu đầu**, nêu một vấn đề ai cũng gặp | Người xem lướt qua trong 2–3 giây đầu |
| **Chỉ dùng công dụng in trên bao bì** (gut health, energy, immunity, recovery, beauty, cognition) | Không bịa số liệu hay công dụng. Grüns là thực phẩm bổ sung, không được nói "chữa" bệnh |
| **Mô tả hành động có thể quay được** (xé gói, bỏ vào túi, để trên bàn) | Mỗi câu thành một cảnh; câu có hình ảnh rõ thì AI vẽ đúng hơn |
| **CTA ở câu cuối** ("tap below and try Grüns") | Câu cuối luôn rơi vào cảnh pack shot bằng ảnh thật |
| Viết **"Grüns"** có dấu ü | Phụ đề hiện đúng tên thương hiệu |

> Nếu dùng cho quảng cáo chạy thật: chi tiết cá nhân như "my sister sent me these" nên dựa trên trải nghiệm thật của creator, và tuân theo quy định công bố quảng cáo của nền tảng.

**Độ dài:** giọng đề xuất đọc ~3.3 từ/giây ở tốc độ 1.1, nên **150 từ ≈ 45 giây**. Mỗi 4–5 giây thành một cảnh, tức khoảng 10–11 cảnh.

---

## 2. Bước 2 — Style

Có hai hàng. **Cuộn ngang** để xem hết (giữ **Shift + lăn chuột**).

| Hàng | Chọn | Lý do |
|---|---|---|
| **Character Shots** | **Self-Filmed UGC** | Trông như quay bằng camera trước của điện thoại: hơi méo góc rộng, ánh sáng lẫn lộn, cửa sổ cháy sáng, có nhiễu, phòng bừa. Cố tình **không** trông như quảng cáo |
| **Explainer Shots** | **Off** (khuyên dùng) | Các cảnh không có người (kẹo, túi, rau) cũng mang look quay điện thoại, nên cả video liền một mạch UGC |

**Cách chọn khác:** nếu muốn cảnh cận kẹo và bao bì sắc nét như B-roll chụp sản phẩm, chọn Explainer = **Hyper-Realism**. Video sẽ trông "được sản xuất" hơn, đổi lại cảnh sản phẩm đẹp hơn.

Cảnh **pack shot cuối** luôn dựng từ ảnh túi thật, bất kể chọn style nào, nên nhãn luôn đúng tuyệt đối.

---

## 3. Bước 3 — Voice

| Chọn | Giọng ElevenLabs | Lý do |
|---|---|---|
| **House - Female 1** (khuyên dùng) | Nichalia Schwartz — *Friendly, Bright 20s-30s* | Giọng nữ trẻ, thân thiện, hợp vai creator |
| House - Female 4 | Laura — *Enthusiast, Quirky Attitude* | Nhiều năng lượng, hơi "lầy" |
| Warm, grounded | Jessica — *Playful, Bright, Warm* | Ấm hơn, bớt quảng cáo |

- Bấm **▶** trên từng thẻ để nghe thử.
- **Tốc độ: 1.1x (Recommended)**. UGC nghe tự nhiên ở 1.05–1.1; nhanh hơn sẽ thành giọng quảng cáo.
- Dòng dưới cho biết video dài khoảng bao nhiêu giây. Đổi tốc độ là đổi độ dài, và **đổi cả chi phí**.

Bấm **Add optional guidance →**.

---

## 4. Bước 4 — Visual brief và ảnh tham chiếu

### 4a. Visual brief

Dán đoạn sau vào ô **✦ Claude will create the visual brief** (viết bằng tiếng Anh vì planner và model ảnh làm việc bằng tiếng Anh):

```
Product: Grüns Superfoods Greens Gummies. UGC ad, everything looks filmed on a phone.

Packaging (match the reference photos exactly, never invent packaging):
- a glossy GREEN stand-up pouch with a huge YELLOW "grüns" wordmark and a yellow
  outline bear-face logo
- single-serving GREEN sachets with a big yellow bear face and a small "grüns" wordmark
The gummies are small DARK GREEN BEAR-shaped gummies. Never orange, never round,
never any other colour.

Creator: one recurring woman, late 20s, casual clothes, natural no-makeup look, the
same person in every shot. She mostly DOES things rather than talking to camera:
tearing a sachet open, tipping gummies into her palm, dropping a sachet into her bag,
setting the pouch on her desk, eating gummies in the car.

Settings: a real lived-in kitchen, a home desk, a parked car, a tote bag. Morning and
daytime light. Real clutter, nothing staged.

Problem shots: wilting spinach in a fridge drawer, a shaker bottle of murky green
powder drink in the sink.

End on the pouch.
```

**Vì sao viết như vậy:**
- **Tả bao bì và màu kẹo thật cụ thể:** không có dòng này, AI đoán màu kẹo theo hương vị. Lần trước nó vẽ kẹo **cam** cho một sản phẩm kẹo xanh.
- **"She mostly DOES things rather than talking to camera":** clip AI không có tiếng, nên nhân vật nói vào camera sẽ **không khớp miệng** với giọng đọc. Cho nhân vật làm hành động thì không bị lộ.
- **"the same person in every shot":** planner tạo một nhân vật cố định. Hệ thống gửi khung hình trước của nhân vật sang cảnh sau để giữ gương mặt.

### 4b. Ảnh tham chiếu — bước quan trọng nhất

Bấm **▤ References → Choose**.

1. Chọn tab **product**.
2. **Add image** để tải ảnh túi Grüns. Ô ghi chú:
   `Green stand-up pouch, big yellow grüns wordmark, yellow outline bear-face logo`
3. Tải tiếp ảnh sachet + kẹo. Ghi chú:
   `Single-serving green sachet with a yellow bear face. The gummies are small dark green bears.`
4. **Kiểm tra dấu ✓ Used / Not used trên từng ảnh.** Thư viện ảnh là **chung cho cả brand**, nên có thể đang chứa ảnh của sản phẩm khác (ví dụ hũ *Calm & Stress Relief*). Bấm vào ảnh đó cho thành **Not used**.
5. Bấm **Done**. Dưới nút References phải hiện đúng:
   `product: Grüns pouch` · `product: Grüns sachet + gummies`

> **Nếu để lọt ảnh sản phẩm khác:** các cảnh có sản phẩm sẽ trộn hai sản phẩm, và cảnh pack shot cuối có thể là **sản phẩm khác hẳn**. Luôn đọc lại dòng tên ảnh dưới nút References trước khi tạo.

Giới hạn: tối đa **3 ảnh mỗi loại cho cả brand**. Nếu tab product đã đủ 3, xóa ảnh không dùng nữa (rê chuột lên ảnh → **Remove**).

### 4c. Image model

Chọn model vẽ khung hình cho **run này**. Mỗi run chọn riêng, nên có thể so hai model trên cùng một brand:

| Lựa chọn | Đặc điểm |
|---|---|
| **Nano Banana (fal)** (mặc định) | Dùng ảnh tham chiếu (bao bì, gương mặt nhân vật), ~15 giây mỗi khung |
| **OpenAI · …** | Ảnh rất chân thực, ~1 phút mỗi khung. Qua **9router** thì ảnh tham chiếu **bị bỏ qua**, nên bao bì sẽ bị vẽ theo trí nhớ và gương mặt không cố định. Qua API chính thức của OpenAI thì dùng được ảnh tham chiếu |

Cấu hình OpenAI nằm trong `.env.local`: `OPENAI_IMAGE_MODEL`, `OPENAI_IMAGE_QUALITY`, `OPENAI_BASE_URL`, `OPENAI_API_KEY`. Lựa chọn này không đổi được model video (vẫn là fal).

### 4d. Advanced

Mở **Advanced**, giữ **9:16**.

Bấm **✦ Create VSL** ở cuối wizard.

---

## 5. Xác nhận chi phí

Hộp **Estimated vendor cost** hiện chi phí từng phần. Với video ~45 giây và ~10 cảnh:

| Mục | Ước tính |
|---|---|
| Voiceover | ~$0.07 |
| Planning | ~$0.25 |
| Frames | ~$0.40 |
| Videos | ~$1.20 |
| **Tổng** | **~$1.9** |

Chọn **Review frames first** (nút chính). Run sẽ dừng sau khi vẽ xong khung hình để bạn duyệt **trước khi** trả tiền phần video, là phần tốn nhất.

Chọn **Full Auto → Editor** chỉ khi đã quen và chấp nhận sửa sau trong Editor.

---

## 6. Duyệt khung hình

Trang run hiện 6 bước. Mỗi bước có dòng giải thích ngay dưới tên:

| Bước | Làm gì |
|---|---|
| Voiceover | Đọc script. Thời điểm từng chữ quyết định mọi điểm cắt và phụ đề |
| Planning | Chia thành cảnh, viết prompt hình và prompt chuyển động cho từng cảnh |
| Images | Vẽ khung đầu cho từng cảnh. Pack shot dùng ảnh thật |
| **⏸ Videos** | **Dừng ở đây chờ bạn duyệt** |
| Building / Opening Editor | Ghép clip, giọng và phụ đề |

Khoảng 1–2 phút sau khi tạo, bên dưới hiện danh sách **Shots**: mỗi cảnh có **khung hình bên trái**, prompt bên phải. Bấm vào ảnh để xem cỡ lớn.

### Checklist cho Grüns UGC

| Kiểm tra | Nếu sai |
|---|---|
| Kẹo là **gấu xanh đậm** | Sửa **Picture**, thêm "dark green bear-shaped gummies", rồi **↻ Redraw frame** |
| Túi / sachet đúng **xanh lá + chữ vàng**, logo mặt gấu | Thêm mô tả bao bì vào **Picture** → Redraw |
| **Cùng một cô gái** ở mọi cảnh có người | Redraw cảnh bị lệch. Hệ thống tự gửi khung trước của nhân vật làm tham chiếu |
| Trông như **quay điện thoại**, không như studio | Nếu quá bóng bẩy, thêm "casual phone photo, messy real room" vào Picture → Redraw |
| Tay, ngón tay bình thường | Redraw |
| **Bối cảnh khớp prompt** (prompt nói "bàn làm việc" thì ảnh không được ở trong xe) | Redraw. Ảnh nhân vật chỉ được dùng để giữ gương mặt, bối cảnh phải theo prompt |
| **Kẹo đủ to để thấy hình gấu** ở cảnh cần thấy kẹo | Sửa Picture thành cận cảnh (`extreme close-up of an open palm holding four dark green bear-shaped gummies`) → Redraw |

### Viết Motion thế nào để video không hỏng

Mỗi dòng dưới đây là một lỗi đã gặp thật. Hệ thống tự áp các quy tắc này khi lập kế hoạch và khi dùng Fix with AI. Khi tự sửa Motion, cũng làm theo:

| Tránh | Vì sao | Viết thay bằng |
|---|---|---|
| Lệnh camera (`camera tilts down into the drawer`) | Model phải tự bịa phần ngoài khung, ví dụ mọc thêm ngăn kéo thứ hai | Chỉ tả hành động; camera do style quyết định |
| Chất lỏng chảy (`tilts the shaker so the sludge slides`) | Model làm quá tay: cô gái đổ nước ra sàn | `She holds the shaker still and wrinkles her nose` |
| Kẹo rơi, lăn, xê dịch (`the gummies tumble into her palm`) | Model video không có ảnh sản phẩm, kẹo bị vẽ lại thành cục tròn | `She raises her open palm holding the gummies toward the lens` |
| Nhân vật nói | Clip không có tiếng, miệng sẽ lệch giọng đọc | Biểu cảm: nhăn mặt, cười, gật đầu |

Ở bước duyệt, nếu ô **Motion** có lệnh camera, nhân vật nói, chất lỏng đổ hoặc vật rơi, dưới ô sẽ hiện dòng **⚠** màu cam kèm lý do. Sửa cho hết cảnh báo rồi mới Approve.

**Độ nét:** mặc định video tạo ở **720p** rồi phóng lên 1080p khi xuất, nên hình hơi mềm. Muốn nét hơn, đặt `FAL_VIDEO_RESOLUTION=1080p` trong `.env.local` rồi khởi động lại web và worker. Chi phí video tăng ~2.25 lần: một quảng cáo 45 giây từ ~$1.1 lên ~$2.45.

**Cảnh cận sản phẩm (kẹo, nhãn) vẫn bị méo khi thành video?** Dùng **Still frame**: trong Editor bấm **✦ Fix this clip** rồi chọn **Use still · free**. Khung đầu do model ảnh vẽ (có ảnh sản phẩm làm mẫu) nên kẹo đúng. Model video thì không có ảnh sản phẩm và vẽ lại kẹo ở mỗi khung. Still frame giữ nguyên khung đã duyệt và chỉ cho camera đẩy chậm, không tốn tiền.

**Gương mặt:** mỗi run tạo một ảnh chân dung chuẩn cho nhân vật, nền trơn, tốn ~$0.04 một lần. Mọi cảnh dùng ảnh này để giữ gương mặt, nên bối cảnh của cảnh trước không còn bị chép sang cảnh sau.

Cuối mỗi prompt Motion, hệ thống còn tự nối thêm câu: "chỉ hành động được tả mới chuyển động; cửa, ngăn kéo, nắp không tự mở; không có chất lỏng đổ; sản phẩm giữ nguyên hình dạng; nhân vật không nói".

- **Picture** = nội dung khung hình. Sửa xong phải **Redraw** mới thấy, mỗi lần tốn ~$0.04.
- **Motion** = chuyện gì xảy ra trong clip. Sửa rồi **Save** là đủ, **miễn phí**. Nội dung này được dùng khi làm video.
- Cảnh **real product photo** (pack shot) khóa phần Picture vì đang dùng ảnh thật. Đừng Redraw cảnh này.

Duyệt xong, bấm **Approve & make videos**. Nút hiện luôn chi phí phần video. Run chạy tiếp từ Videos (~2–3 phút), **không** làm lại giọng đọc hay các khung đã duyệt.

Không ưng cả run thì bấm **Discard run**.

---

## 7. Sửa trong Editor và xuất MP4

Run xong, bấm **Open in Editor →** ở góc trên trang run.

### Xem lại từng clip

Bấm **▶** để xem cả video có tiếng. Clip nào lỗi (tay méo, kẹo biến dạng, cử động kỳ):

1. Bấm clip đó trên timeline → **✦ Fix this clip**.
2. Chọn cách sửa:

| Lỗi | Chọn | Chi phí |
|---|---|---|
| Khung đẹp, chỉ chuyển động hỏng | **Video only** | ~$0.13 |
| Khung sai | **Fix with AI**, ghi lỗi bằng lời, ví dụ `the gummies are orange, they must be dark green bears` | ~$0.22 |
| Muốn tự viết lại | **Edit prompts** | ~$0.17 |
| Có clip quay thật của creator | **Upload** clip trong panel Assets → bấm vào clip → **Replace** | Miễn phí |

### Phụ đề và headline cho UGC

- **T Captions:** chọn **Yellow Word Pop** hoặc **Big White Pop**, animation **word-pop**. Đây là kiểu phụ đề phổ biến trên TikTok/Reels.
- **T Headline** (tùy chọn): một dòng hiện suốt video phía trên, ví dụ `My lazy-girl greens hack`. Để trống nếu muốn tự nhiên hơn.
- Sửa nhầm thì **Ctrl+Z**.

### Tốc độ video

Ô **Speed** cạnh nút ▶ chỉnh tốc độ của **cả video**: 1x, 1.1x, 1.15x, 1.2x, 1.25x, 1.3x hoặc 1.5x.
- Xem trước chạy đúng tốc độ đã chọn. Giọng đọc nhanh hơn nhưng giữ nguyên cao độ, và đồng hồ hiện độ dài thật của video, ví dụ 44 giây ở 1.2x thành 37 giây.
- Hình, giọng đọc và phụ đề cùng nhanh lên một tỉ lệ nên luôn khớp nhau. Không clip nào phải làm lại, và không tốn tiền.
- Đổi tốc độ xong phải **Export lại**. Nếu file đã xuất khác tốc độ đang chọn, Editor báo "Exported at 1x — re-export for 1.2x". Tên file tải về có ghi tốc độ, ví dụ `Grüns UGC 1 1.2x.mp4`.

### Xuất file

Bấm **⤓ Export MP4**. Khoảng 30–60 giây sau hiện **⤓ Download MP4** (1080×1920, có giọng đọc và phụ đề).

---

## 8. Lỗi thường gặp

| Hiện tượng | Nguyên nhân | Cách xử lý |
|---|---|---|
| Run nằm ở `queued` mãi / Editor báo *no worker* | Chưa chạy worker | `npm run worker` ở terminal thứ hai |
| Kẹo sai màu | Brief không nói màu, hoặc thiếu ảnh sachet | Thêm câu màu kẹo vào brief; ở bước duyệt, sửa Picture → Redraw |
| Pack shot là **sản phẩm khác** | Ảnh của sản phẩm khác vẫn đang **Used** | Bước 4b: đặt ảnh đó thành **Not used** |
| Miệng nhân vật không khớp giọng | Clip AI không có tiếng | Sửa **Motion** thành hành động, không nói vào camera |
| Chữ nhỏ trên bao bì bị nhòe ở cảnh AI | Model ảnh không viết chữ nhỏ chính xác | Chữ lớn ("grüns") thường đúng. Cảnh cần nhãn rõ thì để pack shot ảnh thật đảm nhận |
| Nhân vật đổi mặt giữa các cảnh | Cảnh bị vẽ không có khung tham chiếu | Redraw cảnh đó ở bước duyệt |
| Video dài hơn dự kiến | Giọng đọc chậm hơn ước tính | Giảm số từ trong script, hoặc tăng tốc độ lên 1.15 |
