# Làm một VSL hoàn chỉnh — ví dụ từng bước

Tài liệu này đi hết một ví dụ, từ lúc dán script tới lúc có file MP4, và ghi rõ ở mỗi bước hệ thống đang làm gì phía sau.

- Sản phẩm trong ví dụ: **Calmwell**, một viên uống hỗ trợ giấc ngủ **giả định**
- Độ dài: khoảng **45 giây**, khổ **9:16**
- Chế độ billing: **tắt** (công cụ nội bộ, không trừ credit của ai)

---

## Mục lục

1. [Chuẩn bị](#1-chuẩn-bị)
2. [Chọn chế độ chạy](#2-chọn-chế-độ-chạy)
3. [Bước 1 — Script](#3-bước-1--script)
4. [Bước 2 — Style](#4-bước-2--style)
5. [Bước 3 — Voice](#5-bước-3--voice)
6. [Bước 4 — Visual brief](#6-bước-4--visual-brief)
7. [Bước 5 — Xác nhận chi phí và tạo](#7-bước-5--xác-nhận-chi-phí-và-tạo)
8. [Bước 6 — Theo dõi 6 stage](#8-bước-6--theo-dõi-6-stage)
9. [Bước 7 — Sửa trong Editor](#9-bước-7--sửa-trong-editor)
10. [Bước 8 — Xuất MP4](#10-bước-8--xuất-mp4)
11. [Xử lý sự cố](#11-xử-lý-sự-cố)
12. [Giới hạn hiện tại](#12-giới-hạn-hiện-tại)

---

## 1. Chuẩn bị

### Dịch vụ cần chạy

| Dịch vụ | Lệnh | Kiểm tra |
|---|---|---|
| Postgres | Mở Docker Desktop, rồi `docker compose up -d` | `docker ps` thấy `creative_db … (healthy)` |
| Web app | `npm run dev` | mở được `http://localhost:3000` |
| **Worker** | `npm run worker` | terminal in `[worker] role=all, polling every 1000ms` |

> **Worker là bắt buộc.** Web app chỉ ghi run vào hàng đợi (`queued`). Worker mới là thứ nhận run và chạy. Không có worker thì run nằm ở `queued` mãi.

Chạy web app và worker ở **hai terminal riêng**.

### Key trong `.env.local`

| Biến | Dùng cho |
|---|---|
| `ANTHROPIC_API_KEY` | Claude — planner chia cảnh và viết prompt |
| `ELEVENLABS_API_KEY` | ElevenLabs — giọng đọc |
| `FAL_KEY` | fal — sinh ảnh và video (chỉ cần ở chế độ B) |

Kiểm tra key mà không in giá trị ra màn hình:

```bash
npm run check:key    # Anthropic
npm run check:tts    # ElevenLabs
npm run smoke:fal    # fal — sinh 2 ảnh thật, ~$0.08
```

---

## 2. Chọn chế độ chạy

| | **A. Thử luồng** | **B. Ra ad thật** |
|---|---|---|
| Giọng đọc | ElevenLabs thật | ElevenLabs thật |
| Planner | Claude thật | Claude thật |
| Ảnh + video | **mock** — khung màu giả | **fal thật** |
| Sửa `.env.local` | giữ nguyên | thêm 2 dòng bên dưới |
| Chi phí vendor ~45s | **~$0.33** | **~$1.85** |
| Thời gian | ~1 phút | ~3–5 phút |

Để bật chế độ B, thêm vào `.env.local`:

```
IMAGE_PROVIDER=fal
VIDEO_PROVIDER=fal
```

Sau đó **khởi động lại cả web app lẫn worker**.

Cấu hình video đang dùng:

```
FAL_VIDEO_MODEL=fal-ai/bytedance/seedance/v1.5/pro/image-to-video
FAL_VIDEO_RESOLUTION=720p
NEXT_PUBLIC_MIN_GEN_LENGTH=4
```

> Nên chạy **A trước một lần** để quen luồng, rồi mới chạy B.

---

## 3. Bước 1 — Script

Vào `http://localhost:3000/vsl`, dán script vào ô đầu tiên.

### Script mẫu

```
Why do you wake up tired after eight full hours of sleep?
It's not your mattress. You replaced it last spring and nothing changed.
It's not your phone either. You stopped scrolling in bed weeks ago.
Here's what nobody told you. Your body needs magnesium to switch off at night, and most of us run low without ever knowing it.
Coffee drains it. Stress drains it. Even a hard workout drains it.
So your brain stays half awake, all night long.
Calmwell is one small capsule you take with dinner. It tops your magnesium back up, gently, so your body can finally rest.
Thousands of people now wake up before their alarm, clear headed, for the first time in years.
Tap below and try Calmwell for thirty days. If you don't sleep better, you pay nothing.
```

Đặt tên run: `Calmwell test 1`, rồi bấm **Choose a style**.

### Vì sao script có cấu trúc này

| Đoạn | Vai trò | Planner dùng để |
|---|---|---|
| Câu hỏi mở đầu | **Hook** | Cảnh đầu phải giữ người xem trong 3 giây |
| "It's not…" ×2 | **Loại trừ** các nguyên nhân người xem đã nghĩ tới | Cảnh nhân vật, đời thường |
| Magnesium, não | **Cơ chế** | Cảnh **explainer** — minh họa bên trong cơ thể |
| Calmwell | **Sản phẩm** | Cảnh có sản phẩm trong khung |
| "Thousands of people…" | **Bằng chứng** | Cảnh kết quả |
| "Tap below…" | **CTA** + cam kết hoàn tiền | Cảnh cuối |

> **Tự viết script.** Người làm sản phẩm gốc nói rõ họ đã thử tự động hóa khâu viết script và kết quả không tốt. Có thể nhờ Flo (`/flo`) hỗ trợ, nhưng script cuối nên do người viết.

---

## 4. Bước 2 — Style

Hai hàng, **cuộn ngang** để xem hết (touchpad vuốt ngang, chuột thường giữ **Shift + lăn**).

| Hàng | Chọn cho ví dụ này | Lý do |
|---|---|---|
| **Character Shots** | `Self-Filmed UGC` | Người thật quay bằng điện thoại, không giống quảng cáo |
| **Explainer Shots** | `Hyper-Realism` | Cảnh cơ chế trông như ảnh y khoa thật |

### Các tổ hợp khác

| Muốn kiểu | Character | Explainer |
|---|---|---|
| Hoạt hình kiểu ad gummy | `Bold Ink Cartoon` | `Auto` |
| Hoạt hình 3D | `Pixar Character` | `Pixar Character` |
| Thủ công, ấm áp | `Cinematic Claymation` | `Needle Felt` |
| **Chỉ cảnh giải thích, không có người** | `Off — Explainer Only` | một style bất kỳ |

### Phía sau

- Mỗi style là **3 đoạn prompt**: `framePrompt` (look của ảnh), `animationPrompt` (chuyển động), `negative` (thứ cần tránh). Xem [styles.ts](../lib/domain/styles.ts).
- Đoạn style luôn được **code gắn vào cuối prompt**, planner không bao giờ tự viết phần này. Nhờ vậy look không bị trôi giữa các cảnh.
- Không thể tắt cả hai hàng cùng lúc: nút Off của hàng này tự mờ đi khi hàng kia đã tắt.

---

## 5. Bước 3 — Voice

- Chọn một giọng, bấm nghe thử
- **Speed: 1.1×** — mức mặc định được khuyến nghị

> Không có tốc độ 1.3×. ElevenLabs từ chối mọi tốc độ trên 1.2×, nên danh sách chỉ đưa ra những mức vendor thực sự đọc được.

---

## 6. Bước 4 — Visual brief

**Có thể để trống.** Planner tự quyết định từng cảnh.

Nếu muốn điều khiển, viết bằng lời thường:

```
Opening shot: a woman in her thirties sitting on the edge of her bed at 6am,
exhausted. Show the capsule bottle clearly in the last two scenes.
```

**Aspect ratio: 9:16** cho Reels, TikTok và Stories.

### Ảnh sản phẩm — phần quan trọng nhất của bước này

Bấm **▤ References** → chọn loại **product** → **Add image**, rồi tải lên ảnh chụp sản phẩm. Ghi chú ngắn cũng được gửi cho planner, ví dụ:

```
White jar with a teal label, apple-flavour gummies, 90 count.
Always upright, label facing camera.
```

Ảnh gắn theo **brand**, upload một lần dùng cho mọi ad. Tối đa 3 ảnh mỗi loại, tự thu nhỏ về 1280px.

Ảnh này được dùng theo **hai cách khác nhau**, và đó là điều quan trọng nhất cần hiểu:

| Loại cảnh | Cách dùng ảnh | Kết quả |
|---|---|---|
| **Pack shot** — sản phẩm là chủ thể, không có người | Dùng **thẳng ảnh thật**, camera đẩy chậm bằng ffmpeg | Bao bì và **mọi dòng chữ chính xác tuyệt đối**. Không tốn tiền vendor. |
| **Cảnh có sản phẩm trong tay người** | Ảnh làm tham chiếu cho AI sinh | Đúng màu nhãn, đúng bố cục, chữ lớn đọc được; **chữ nhỏ bị nhòe** |

Lý do tách đôi: mô hình sinh ảnh **không viết được chữ**. Cảnh khoe sản phẩm mà để AI vẽ lại nhãn thì luôn ra chữ giả, mà nhãn lại đúng là thứ người xem đối chiếu khi ra cửa hàng.

**Không upload ảnh thì sản phẩm sẽ do AI bịa ra hoàn toàn.**

---

## 7. Bước 5 — Xác nhận chi phí và tạo

Bấm **✦ Create VSL**. Hộp thoại **Estimated vendor cost** hiện ra.

Ví dụ ở chế độ B:

```
Voiceover   $0.08   750 chars · 40.9s master
Planning    $0.25   scene plan · estimate
Frames      $0.35   8 starter + 1 end × $0.039
Videos      $1.17   8 clips · 45s generated
─────────────────
Tổng        ~$1.84
```

- Đây là **ước tính số tiền vendor tính cho công ty**. **Không ai bị trừ credit.**
- Planning chỉ là ước tính. Sau khi chạy, hệ thống ghi lại **chi phí đo thật** theo số token Claude dùng.
- **Chưa có gì được sinh ra cho tới khi bấm xác nhận.**

Bấm xác nhận → trang chuyển sang `/runs/<id>`.

---

## 8. Bước 6 — Theo dõi 6 stage

Trang `/runs/<id>` tự cập nhật tiến độ.

| # | Stage | Hệ thống làm gì | Thời gian (B) |
|---|---|---|---|
| 1 | **Voiceover** | ElevenLabs đọc script, trả về audio **kèm mốc thời gian từng từ**, rồi cắt thành ~9 cảnh | ~10s |
| 2 | **Planning** | Claude phân loại từng cảnh (nhân vật / explainer), viết prompt, mô tả nhân vật, và **chọn một cảnh làm pack shot** | ~30–60s |
| 3 | **Images** | Sinh 1 starter frame cho mỗi cảnh. Riêng pack shot **dùng thẳng ảnh sản phẩm**, không sinh | ~15s |
| 4 | **Videos** | Animate từng frame thành clip 4–5s. Pack shot dựng bằng **ffmpeg tại chỗ**, không gọi vendor | ~1–3 phút |
| 5 | **Building Editor** | Dựng timeline, gắn caption mặc định | tức thì |
| 6 | **Opening Editor** | Sẵn sàng | tức thì |

### Ba nguyên tắc cần biết

**Giọng đọc là xương sống.** Stage 1 chạy trước, và mốc thời gian của từng từ quyết định **mọi** ranh giới cảnh. Sau stage 1, timing không bao giờ đổi. Hình ảnh chỉ là lớp phủ lên trên audio.

**Nhân vật giữ nguyên mặt qua các cảnh.** Cảnh sau lấy **frame của cảnh trước có cùng nhân vật** làm ảnh tham chiếu. Cảnh sau chờ frame đó sinh xong rồi mới chạy.

**Một cảnh hỏng không làm hỏng cả run.**
- Ảnh hoặc clip lỗi → cảnh đó chuyển `needs_review`, run vẫn tới `ready`, sửa trong Editor.
- Chỉ khi **toàn bộ** ảnh đều lỗi (thường do hỏng key hoặc vendor sập) thì run mới fail.

---

## 9. Bước 7 — Sửa trong Editor

Bấm mở Editor từ trang run.

### Tìm cảnh cần sửa

- **Viền vàng** trên timeline = cảnh lỗi. Thanh trên cùng đếm số cảnh cần xem.
- Cảnh **không có viền vàng nhưng trông sai** thì hệ thống **không tự phát hiện được**. Phải tự xem qua từng cảnh.

### Chọn cách sửa

Bấm chọn cảnh → **✦ Generate** → tab **Regenerate**:

| Triệu chứng | Chọn | Giá ~5s (chế độ B) |
|---|---|---|
| Ảnh ổn, chuyển động xấu | **Video only** | ~$0.13 |
| **Ảnh sai** — mặt méo, sai người, sai vật | **Frame + video** | ~$0.17 |
| Muốn tự viết lại mô tả cảnh | **Edit prompts** | ~$0.17 |
| Tả lỗi bằng lời, để AI viết lại | **Fix with AI** | tối đa ~$0.22 |
| Thay bằng clip khác đã có | tab **Replace** | miễn phí |
| Thêm clip hoàn toàn mới | tab **New clip** | ~$0.22 |

Ví dụ ghi chú cho **Fix with AI**:

```
her hand is deformed and the bottle label is unreadable
```

> Cảnh bị **mất ảnh** (ảnh lỗi) thì modal tự khóa lựa chọn "Video only", vì không còn ảnh nào để giữ lại.

### Những gì không đổi khi sửa

- **Timing không đổi.** Sửa cảnh chỉ thay hình, không bao giờ dời thời gian.
- **Style không đổi.** Dù sửa tay hay AI sửa, đoạn style vẫn được code gắn lại vào prompt.

### Phụ đề

Panel **Captions**: chọn preset, đổi font, màu, vị trí. Tự động lưu.

---

## 10. Bước 8 — Xuất MP4

Bấm **Export**. Worker thực hiện trong **một lệnh ffmpeg duy nhất**:

1. Ghép các clip theo thứ tự, cắt/đệm từng clip cho **khớp đúng độ dài** cảnh
2. Cảnh còn thiếu video → thay bằng khung giữ chỗ, không làm hỏng file
3. **Burn phụ đề theo từng từ**, theo mốc thời gian của giọng đọc
4. Trộn giọng đọc vào

Tải file MP4 về và upload thẳng lên Meta.

Kiểm tra file xuất:

```bash
npm run verify:render
```

Lệnh này kiểm tra độ dài video khớp audio, và phụ đề **thực sự được burn vào hình**.

---

## 11. Xử lý sự cố

| Triệu chứng | Nguyên nhân | Cách xử lý |
|---|---|---|
| Run nằm ở `queued` mãi | Worker không chạy | `npm run worker` |
| Trang `/vsl` báo **"Database not reachable"** | Docker hoặc Postgres chưa chạy | Mở Docker Desktop, `docker compose up -d` |
| Toàn hình khung màu giả | Đang ở chế độ A | Thêm `IMAGE_PROVIDER=fal`, `VIDEO_PROVIDER=fal`, restart |
| Voiceover fail: `no provider id yet` | Giọng chưa đồng bộ | `npm run voices:sync` |
| Planning fail vì credentials | Thiếu hoặc sai `ANTHROPIC_API_KEY` | `npm run check:key` |
| Lỗi `No price for video model …` | Đổi sang model chưa có giá | Thêm giá vào [priceSheet.ts](../lib/domain/priceSheet.ts) |
| Nhiều cảnh viền vàng | Vendor lỗi rải rác | Sửa từng cảnh trong Editor |
| Nhân vật đổi mặt giữa các cảnh | Ảnh tham chiếu cảnh trước bị sai | `Frame + video` cho cảnh đầu tiên của nhân vật, rồi sửa các cảnh sau |

---

## 12. Giới hạn hiện tại

| Thiếu | Ảnh hưởng tới ví dụ này |
|---|---|
| **Chữ nhỏ trên bao bì ở cảnh AI** | Cảnh nhân vật cầm sản phẩm: nhãn đúng màu, đúng bố cục, chữ lớn đọc được, nhưng **dòng thành phần nhỏ bị nhòe**. Cảnh pack shot thì chính xác tuyệt đối vì dùng thẳng ảnh thật. |
| **Nhạc nền** | Tab Music chưa nối thư viện, video chỉ có giọng đọc |
| **Phát hiện ảnh sai** | Ảnh sinh ra nhưng sai nội dung không được tự đánh dấu |
| **Khẩu hình** | Clip không có tiếng, nên nhân vật **nói vào camera sẽ không khớp miệng**. Ưu tiên cảnh nhân vật **không** nói trực tiếp vào camera. |

## Duyệt khung hình trước khi làm video

Ở bước xác nhận chi phí có hai nút:

| Nút | Chạy thế nào |
|---|---|
| **Review frames first** (khuyên dùng) | Voiceover → Planning → Images rồi **dừng**. Trang run hiện từng cảnh: khung hình bên cạnh prompt |
| **Full Auto → Editor** | Chạy thẳng tới Editor, không dừng |

Khi dừng ở bước duyệt, với mỗi cảnh:

- **Picture** (prompt khung hình): sửa rồi bấm **↻ Redraw frame**. Tốn đúng 1 ảnh (~$0.04), chỉ vẽ lại cảnh đó.
- **Motion** (prompt chuyển động): sửa rồi **Save**, miễn phí. Chỉ được dùng khi làm video.
- Cảnh pack shot dùng ảnh sản phẩm thật nên không sửa Picture. Redraw sẽ thay ảnh thật bằng ảnh AI, nên có hỏi xác nhận.

Xong thì bấm **Approve & make videos**, nút hiện luôn chi phí phần video. Run chạy tiếp từ Videos, **không** làm lại giọng đọc hay vẽ lại các khung đã duyệt. Nút **Discard run** bỏ run tại chỗ.

Lý do dừng ở Images chứ không ở Planning: ở Planning chưa có hình để so, chỉ đọc được chữ. Video lại chiếm phần lớn chi phí (run Grüns: ~$1.17 trên ~$1.87). Dừng ở Images là lúc thấy được hình mà sửa vẫn còn rẻ.

Khi run xong, nút **Open in Editor →** ở góc trên trang run mở thẳng Editor.

---

*Chi phí trong tài liệu tính theo giá niêm yết của vendor, kiểm ngày 2026-09-18: ElevenLabs `multilingual_v2` $0.10 / 1.000 ký tự · fal nano-banana $0.039 / ảnh · Seedance 1.5 Pro 720p ~$0.026 / giây video · Claude Opus 5 $5 / $25 mỗi 1M token.*
