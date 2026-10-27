"""Adds the 'Rules' tab to docs/giao-viec-agent.xlsx: the rule sheet a Video Ads agent reads before every job,
in the same layout as the team's email-agent rule sheet (MỤC | NỘI DUNG | QUAN TRỌNG).
Run: uv run --with openpyxl python scripts/build-video-rules.py docs/giao-viec-agent.xlsx
(build-task-sheet.py also calls add_rules_sheet, so a rebuilt task sheet keeps the tab.)
Lessons come from the Dodgers Valenzuela clone (run a7d741e9, 2026-10-26) and earlier clones."""
import sys
import os
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

FONT = 'Arial'
NAVY = '1F2A44'
BLUE = '4285F4'   # section rows
CRIT_FILL = 'FFF2CC'
CHECK_FILL = 'EFEFEF'
RED_FILL = 'FCE4E4'
thin = Side(style='thin', color='D0D0D0')
B = Border(left=thin, right=thin, top=thin, bottom=thin)

# (kind, label, text, critical)  kind: section | row | check | red
ROWS = [
    ('section', '0. NGUYÊN TẮC CỐT LÕI (áp dụng cho MỌI loại sản phẩm – đọc trước mỗi việc)'),
    ('row', 'Cốt lõi', 'Quy tắc này dùng chung cho mọi sản phẩm (quần áo, đồ gia dụng, mỹ phẩm, đồ chơi…). Ví dụ áo jersey trong sheet chỉ để minh hoạ; với sản phẩm khác, áp dụng cùng ý cho chi tiết tương ứng.', True),
    ('row', 'Cốt lõi', 'Chuẩn là VIDEO GỐC + ẢNH SẢN PHẨM + MÔ TẢ TRÊN TRANG SẢN PHẨM, không phải câu prompt. Khi QC luôn đặt cạnh video gốc và ảnh sản phẩm; thông tin sản phẩm lấy từ mô tả, không đoán.', True),
    ('row', 'Cốt lõi', 'MỌI ảnh và MỌI video vừa tạo ra đều phải QC ngay. Cái nào QC báo ĐỎ → TẠO LẠI cho đến khi QC báo OK (quy trình tự động, xem mục 5). Không chuyển sang bước sau khi còn cái đỏ.', True),
    ('row', 'Cốt lõi', 'Hai cách chạy vòng tạo lại: (A) APP TỰ SỬA – bật Settings › QC & auto-fix: worker tự QC 4 vòng và tự tạo lại; agent chỉ theo dõi, chép lịch sử và xử lý khi app dừng. (B) AGENT TỰ SỬA – khi app tắt: agent làm vòng lặp qua API với CÙNG giới hạn. Không chạy cả hai cùng lúc trên một video.', True),
    ('row', 'Cốt lõi', 'Giới hạn lấy từ Settings › QC & auto-fix (GET /api/settings/auto-fix), mặc định: 5 lần tạo / ảnh-video; cùng nhóm lỗi 3 lần → đổi cách; Flow từ chối 2 lần → đổi cách; tự sửa tối đa 30 credit / video. Cộng thêm "Ngân sách tối đa" của dòng việc. Chạm giới hạn → dừng và báo người giao việc.', True),
    ('row', 'Cốt lõi', 'Lịch sử gốc nằm trong app: GET /api/runs/{id} (segments[].qc / frameQc, frameHistory, videoHistory, costs[shot].autoFix, run.qcRounds). Tab "Lịch sử QC" là bản chép: mỗi lần QC / tự sửa chép 1 dòng, dùng mã lỗi và mã cách sửa của app. Trước khi tạo lại, đọc lịch sử của đúng shot đó, KHÔNG lặp cách đã thất bại.', True),
    ('row', 'Cốt lõi', 'Sửa bằng cách TẠO LẠI, không cắt clip để giấu lỗi. Shot đã OK hoặc người giao việc đã duyệt → bật "Keep as is" (trang run, hoặc PATCH /api/runs/{id}/auto-fix) để không bị tạo lại.', True),
    ('row', 'Cốt lõi', 'Concept: clone đúng NHỊP + BỐI CẢNH + GÓC MÁY của video gốc; chỉ đổi những gì sản phẩm buộc phải đổi. Lời thoại và nội dung viết lại theo sản phẩm của mình, không giữ claim của sản phẩm trong video gốc.', True),
    ('row', 'Cốt lõi', 'Vẫn phải chờ người giao việc khi: "Duyệt frame" = "Tôi duyệt"; chi phí vượt ngân sách; một ảnh/video đã hết số lần; app báo auto-fix "stopped"; QC báo "Xem lại" (warn); lỗi không do QC (job chết giữa chừng, tài khoản hết credit).', False),
    ('row', 'Cốt lõi', 'Báo cáo cuối: từng shot ✅/❌, số lần tạo, chi phí, lỗi còn lại kèm bằng chứng (ảnh, số đo) và MỘT đề xuất cụ thể.', False),

    ('section', '1. QUY TRÌNH VẬN HÀNH MỖI VIDEO (từ file giao-viec-agent)'),
    ('row', 'Bước 1', 'Lấy dòng trong sheet Video Ads: có Mã việc, cột Kiểm tra = OK, Trạng thái = "Mới" hoặc bỏ trống. Bỏ qua "Ví dụ – bỏ qua", "Xong", "Đã huỷ". Dòng đang dở thì làm tiếp.', False),
    ('row', 'Bước 2', 'Đọc MÔ TẢ sản phẩm trên trang (chất liệu, kích thước/form, dành cho ai, cách dùng, chi tiết in/thêu/khắc, vị trí logo) + xem ảnh sản phẩm KÍCH THƯỚC ĐẦY ĐỦ. Viết Product facts từ đó, không đoán.', True),
    ('row', 'Bước 3', 'Xem video gốc (sheet 1 hình/giây + transcript): ghi từng shot gồm tư thế, động tác, hướng nhìn, tay ở đâu, sản phẩm ở đâu và to cỡ nào trong khung, máy quay cầm tay hay đứng yên, độ dài.', True),
    ('row', 'Bước 4', 'Tạo project → ĐỌC KẾ HOẠCH trước khi Create: swap + framing từng shot, lời thoại, claim sai về sản phẩm. Sửa xong mới Create.', True),
    ('row', 'Bước 5', 'Ghi "Chi phí ước tính". Vượt "Ngân sách tối đa" → Trạng thái "Chờ duyệt chi phí", chờ cột "Bạn duyệt" = "Đã duyệt".', False),
    ('row', 'Bước 6', 'Create run → frame vẽ xong → QC vòng 1 từng ảnh + vòng 2 tất cả ảnh (mục 5), tạo lại ảnh đỏ đến khi OK. Rồi: "Duyệt frame" = "Agent tự duyệt" → duyệt luôn; "Tôi duyệt" → Trạng thái "Chờ duyệt frame", chờ "Bạn duyệt" = "Đã duyệt".', True),
    ('row', 'Bước 7', 'Trạng thái "Đang làm clip" → QC vòng 1 từng video + vòng 3 tất cả video + vòng 4 tốc độ, tạo lại video đỏ đến khi OK.', True),
    ('row', 'Bước 8', 'Tất cả OK → QC video ghép (mục 9) → Export ("Đang xuất video") → ghi link MP4, Trạng thái "Xong".', True),

    ('section', '2. KẾ HOẠCH / PROMPT'),
    ('row', 'Khác biệt', 'Sản phẩm khác sản phẩm trong video gốc (dáng, kích thước, cách dùng) → ghi rõ DÁNG + KÍCH THƯỚC + CÁCH DÙNG vào swap / câu MUST của MỌI shot. Nếu không, AI vẽ theo sản phẩm cũ (vd. jersey ôm bị vẽ thành váy rộng như video gốc).', True),
    ('row', 'Prompt', 'Sửa lệnh vẽ ở plan.framePrompt KHÔNG có tác dụng với pipeline copy. Sửa ở swap (trước khi Create) hoặc lệnh vẽ của segment (PATCH /api/segments/:id) rồi vẽ lại.', True),
    ('row', 'Vị trí chi tiết', 'Logo, nhãn, patch, nút bấm… ghi theo TRÁI/PHẢI CỦA ẢNH, có câu riêng cho mỗi mặt sản phẩm xuất hiện (trước/sau/cạnh).', True),
    ('row', 'Tên thật', 'KHÔNG đưa tên người thật hay thương hiệu khác vào mô tả chuyển động. Chữ tên người thật nằm TRÊN sản phẩm (vd. tên cầu thủ sau lưng áo) cũng có thể khiến Flow từ chối "prominent people" → tránh để mặt có tên chiếm khung chính.', True),
    ('row', 'Người thật', 'Có người trong shot: ghi "no tattoos anywhere" + không chép khuôn mặt, hình xăm, vết vẽ của người trong video gốc.', True),
    ('row', 'Đạo cụ', 'Đạo cụ (trên người hoặc trong cảnh) ghi cho CẢ ảnh đầu và ảnh cuối. Ảnh cuối không được thêm hay đổi đồ so với ảnh đầu (vd. tự có thêm tất).', False),
    ('row', 'Đồ vật', 'Đồ vật phụ (gói snack, chai lọ, hộp…) ghi rõ giữ nguyên màu, hình dạng, không hiện tên thương hiệu – Veo hay biến thành sản phẩm có nhãn hiệu khác.', False),
    ('row', 'Chuyển động', 'Tả TỪNG NHỊP như video gốc: mở đầu → giữa → kết thúc, hướng nhìn, tay ở đâu, sản phẩm di chuyển thế nào. Tư thế trong frame phải khớp câu mô tả chuyển động.', True),
    ('row', 'Chuyển động', 'KHÔNG viết "hand-held" (Veo sẽ thêm tay). Video gốc quay tay/selfie: "the phone she films with moves with her, so the picture sways gently". KHÔNG viết "almost nothing moves" cho shot cần sống động.', False),
    ('row', 'Chuyển động', 'Ghi rõ sản phẩm GIỮ NGUYÊN trạng thái khi tay chạm vào (không mở, không biến dạng, không đổi màu).', True),

    ('section', '3. RIÊNG TỪNG LOẠI SẢN PHẨM (bổ sung khi gặp loại mới)'),
    ('row', 'Quần áo', 'Ghi form (ôm/rộng, đúng size), độ dài, cách mặc (cài cúc, sơ vin) + ĐỒ MẶC KÈM một mẫu cố định cho mọi shot. Áo ngắn không bị vẽ thành váy; tay gần vạt áo → "stays buttoned, hands never pull or lift the hem".', True),
    ('row', 'Quần áo', 'Câu mẫu: "MUST show, wherever that part is in view: fitted true-to-size cut ending at the hip, never long/loose/dress-like; under it plain white lounge shorts (never denim), never bare-legged as if a nightdress; ..."', False),
    ('row', 'Đồ có chữ/số', 'Áo đấu, bao bì, đồ khắc tên: ghi kiểu chữ (thường / trang trí), cách làm (thêu / in / khắc), màu viền. QC bằng ảnh cắt phóng to, không dựa vào ảnh nhỏ.', True),
    ('row', 'Hộp / bao bì', 'Nhãn quay về phía máy, không xoay mất chữ (trừ khi video gốc có xoay); nắp giữ trạng thái đóng/mở như mô tả; chất lỏng ở trong vật chứa.', False),
    ('row', 'Đồ treo / bày', 'Sản phẩm treo (móc, giá) cần xoay → dựng thành tay xoay móc (ảnh đầu mặt trước, ảnh cuối mặt sau); không bảo Veo tự xoay (hay xoay 1–2 vòng).', False),

    ('section', '4. LỜI THOẠI / ÂM THANH'),
    ('row', 'Nội dung', 'Bỏ mọi claim của sản phẩm trong video gốc mà sản phẩm của mình không có (vd. oversized, túi to, vải co giãn). Viết lại theo Product facts.', True),
    ('row', 'Độ dài', 'Mỗi câu phải VỪA khung thời gian của câu gốc (~3–3,5 từ/giây). Tên riêng nước ngoài đọc rất chậm → không nhét vào khung ngắn.', True),
    ('row', 'Khớp hình', 'Câu nào nói về thứ ĐANG HIỆN trên hình lúc đó (vd. nói về chi tiết khi đang chỉ vào chi tiết đó, nói về mặt sau khi đang quay mặt sau).', True),
    ('row', 'CTA', 'Câu kêu gọi mua cuối cùng phải TRỌN VẸN trong video (không bị cắt ở giây cuối).', True),
    ('row', 'Kiểm tra', 'Đọc xong → chép lời (transcript) → xếp từ theo từng shot để kiểm tra. Không có tiếng thừa ("Uh").', False),

    ('section', '5. QUY TRÌNH QC TỰ ĐỘNG (4 vòng + vòng lặp tạo lại)'),
    ('row', 'Vòng 1', 'TỪNG CÁI: app tự QC mỗi ảnh (frameQc) và mỗi video (qc) ngay khi tạo xong. Kết quả: pass = OK, warn = Xem lại (người xem, không tự tạo lại), fail = Đỏ. Agent đọc kết quả + xem bằng mắt theo mục 6 hoặc 7 (auto QC nhìn ảnh nhỏ, hay sót).', True),
    ('row', 'Vòng 2', 'TẤT CẢ ẢNH một lượt (khi mọi ảnh đã OK): sản phẩm, đồ mặc kèm, đạo cụ, nhân vật, ánh sáng nhất quán giữa các shot. App: run.qcRounds.frames.', True),
    ('row', 'Vòng 3', 'TẤT CẢ VIDEO một lượt (khi mọi video đã OK): liên tục qua điểm cắt, không shot nào lệch hẳn so với video gốc. App: run.qcRounds.clips.', True),
    ('row', 'Vòng 4', 'TỐC ĐỘ + CHUYỂN ĐỘNG: tốc độ phát từng shot và mức chuyển động so với cùng đoạn video gốc theo mục 8. App: run.qcRounds.speed (speed, motion). Mã lỗi: speed / motion.', True),
    ('row', 'Chạy vòng', 'App bật auto-fix → các vòng tự chạy. App tắt → GET /api/runs/{id}/auto-fix?preview=1 chạy các vòng và trả về shot nào đỏ, sẽ sửa bằng cách nào, tốn bao nhiêu – không tạo gì.', False),
    ('row', 'Báo đỏ', 'Cái nào ĐỎ ở bất kỳ vòng nào → ghi lịch sử → tạo lại → QC lại từ vòng 1 cho cái đó → lặp đến khi OK, trong giới hạn ở mục 0. App tự sửa: khi run.qcRounds.autoFix.state = "working" thì agent KHÔNG gửi thêm job.', True),
    ('row', 'Đổi cách', 'Thứ tự đổi cách (giống app): clip → câu prompt QC gợi ý (suggestion) → bỏ ảnh cuối (drop_end_frame) → vẽ lại ảnh đầu + clip (redraw_frame). Ảnh → lùi khung (zoom_out) → câu gợi ý → vẽ lại. Hết cách → dừng, báo.', True),
    ('row', 'Dừng', 'run.qcRounds.autoFix.state = "stopped" → đọc note (shot nào, vì sao: hết số lần, hết ngân sách, hết cách) → báo người giao việc với đề xuất. Telegram nhận thông báo "qc-stopped".', True),
    ('row', 'Clip cũ', 'Trước khi tạo lại video, xem "Earlier clips" của shot: có bản cũ đã QC OK thì Restore (miễn phí) thay vì tạo mới.', False),
    ('row', 'Từ chối', 'Flow từ chối (không phải lỗi QC) → Kết quả "Từ chối", nhóm lỗi "refused"; tính vào số lần. Từ chối 2 lần → đổi cách.', False),

    ('section', '6. TIÊU CHÍ QC ẢNH (ảnh đầu / ảnh cuối) – rẻ nhất, sửa ở đây'),
    ('row', 'Sản phẩm', 'Dáng, kích thước, tỉ lệ đúng sản phẩm thật; cùng cỡ và vị trí trong khung như sản phẩm của video gốc.', True),
    ('row', 'Chi tiết', 'Logo, nhãn, patch, phụ kiện đúng vị trí (từng mặt), đúng số lượng, đúng màu so với ảnh sản phẩm.', True),
    ('row', 'Chữ số', 'Cắt PHÓNG TO chữ/số (≥ 400 px) đặt cạnh ảnh sản phẩm để so kiểu chữ, cách làm, màu. Không kết luận từ ảnh nhỏ.', True),
    ('row', 'Đầu – cuối', 'Ảnh cuối không thêm/đổi đồ vật, đồ mặc, đạo cụ so với ảnh đầu; tư thế khớp câu mô tả chuyển động.', True),
    ('row', 'Bối cảnh', 'Giữ nguyên bối cảnh video gốc: tranh tường, đạo cụ, ánh sáng. Không đổi đạo cụ thành logo của thương hiệu.', False),
    ('row', 'Người', 'Không chép hình xăm, khuôn mặt, vết vẽ trên tay của người trong video gốc.', True),
    ('row', 'Sạch', 'Không thêm chữ, caption, watermark; không trông như ảnh vẽ.', False),

    ('section', '7. TIÊU CHÍ QC VIDEO (từng shot)'),
    ('row', 'Nhịp', 'So TỪNG NHỊP với video gốc: tư thế mở đầu, động tác, hướng nhìn, tư thế kết thúc.', True),
    ('row', 'Sản phẩm', 'Sản phẩm giữ nguyên suốt clip: chữ/số không biến dạng khi xoay (vd. "Dodgers" → "Heaorea"), không đổi màu, không biến dạng, không tự mở/bung.', True),
    ('row', 'Đồ vật', 'Đồ vật khác không biến thành vật khác giữa clip (vd. gói snack thành gói có nhãn hiệu khác), không tự thêm đồ (tất, phụ kiện).', True),
    ('row', 'Tay', 'Tay không che logo / chữ quan trọng; không tự thêm động tác; không thêm tay; đủ 5 ngón.', False),
    ('row', 'Máy quay', 'Khung hình không trôi / zoom / tối dần, trừ khi video gốc có.', False),
    ('row', 'Glitch', 'Xem DÀY 10 hình/giây để bắt lỗi 1–3 frame (chớp, nhòe chồng, nhảy hình).', False),
    ('row', 'Đoạn dùng', 'Hệ thống tự chỉ dùng đoạn đầu của clip Veo 8 giây (nửa sau hay phai chi tiết). Agent không tự chỉnh khoảng này.', False),
    ('row', 'Tạo lại', 'Lỗi "Only seconds X–Y" của khoảng cắt cũ đã sửa trong code; vẫn mở animationPrompt kiểm tra nếu worker có thể đang chạy code cũ.', False),

    ('section', '8. TIÊU CHÍ TỐC ĐỘ / NHỊP ĐỘNG'),
    ('row', 'Tốc độ', 'Mỗi shot có người phát trong khoảng 0,8–1,25x (Settings › QC & auto-fix; 1 = tốc độ thật). Không để shot 1,0x xen 1,9x → lúc nhanh lúc chậm. Shot chỉ có sản phẩm được phép tua nhanh.', True),
    ('row', 'Chuyển động', 'Mức chuyển động = khác biệt giữa các frame (15 hình/giây) của clip ÷ của cùng đoạn video gốc. Ngưỡng trong Settings › QC & auto-fix › Motion vs reference: mặc định dưới 0,6 = đơ (đỏ), trên 1,6 = quá giật (đỏ). Video gốc gần như đứng yên → bỏ qua tỉ lệ ("still ref"), so bằng mắt.', True),
    ('row', 'Cầm tay', 'Video gốc quay bằng tay (khung hình đung đưa) → clip KHÔNG được đứng yên hoàn toàn.', False),

    ('section', '9. QC VIDEO GHÉP (trước khi Export)'),
    ('row', 'Âm thanh', 'Chép lời giọng đọc, xếp theo shot: lời khớp hình, không bị cắt cuối, không có tiếng thừa.', True),
    ('row', 'Liên tục', 'Sản phẩm / đồ mặc kèm / bối cảnh / nhân vật liên tục qua mọi điểm cắt.', True),
    ('row', 'Kỹ thuật', 'Không có khung đen / hình đứng; tổng độ dài = video gốc.', False),
    ('row', 'Chữ', 'Chữ trên màn hình / phụ đề đúng nội dung, vị trí, thời điểm.', False),

    ('section', '10. VẬN HÀNH / CÔNG CỤ / API'),
    ('row', 'API', 'Mọi POST tốn tiền gửi Idempotency-Key = <Mã việc>:<bước> (vd. VID-002:create; tạo lại: VID-002:shot12:v3). Gửi lại không tạo việc hai lần.', True),
    ('row', 'API QC', 'GET /api/runs/{id}: QC từng shot + lịch sử + costs[shot].autoFix + run.qcRounds. GET /api/runs/{id}/auto-fix(?preview=1): các vòng và kế hoạch sửa. POST /api/runs/{id}/auto-fix: chạy tự sửa ngay. PATCH /api/runs/{id}/auto-fix {segmentId, keep}: giữ nguyên shot. POST /api/segments/{id}/generate: tạo lại (cách B).', True),
    ('row', 'Token', 'Token của agent: bật Can spend + giới hạn số lần gọi tốn tiền/ngày đủ cho vòng tạo lại. /api/segments/:id/generate bị đếm cả thao tác miễn phí → tính trước số lượt. Bật/tắt auto-fix chỉ làm được trong trình duyệt (owner), không bằng token.', False),
    ('row', 'Worker', 'Sửa code lib/* → PHẢI khởi động lại worker; worker cũ chạy code cũ. Worker còn sống khi beat < 30 giây (bảng workers).', True),
    ('row', 'Flow', 'KHÔNG bấm hộp thoại rights-consent của Flow. KHÔNG xóa watermark Veo. Flow báo lỗi/từ chối thì được hoàn tiền.', True),
    ('row', 'Billing', 'Job tốn tiền đã bắt đầu KHÔNG gửi lại sang tài khoản khác. Job chết giữa chừng → báo người giao việc, không tự gửi lại.', True),
    ('row', 'File', 'Cập nhật dòng việc (Trạng thái, link, ghi chú, Cập nhật lúc) và "Lịch sử QC" sau MỖI bước.', False),

    ('section', "11. CHECKLIST KIỂM TRA TRƯỚC KHI BÁO 'XONG' (bắt buộc)"),
    ('check', 'Product facts viết từ mô tả trang sản phẩm + ảnh kích thước đầy đủ'),
    ('check', 'Đã đọc kế hoạch: swap từng shot ghi đủ dáng/kích thước/cách dùng, đồ mặc kèm một mẫu, vị trí chi tiết trái/phải ảnh'),
    ('check', 'Không có tên người thật / thương hiệu khác trong mô tả chuyển động; có "no tattoos" nếu có người'),
    ('check', 'Mọi ảnh và video đều có dòng QC OK cuối cùng trong "Lịch sử QC" (hoặc "Keep as is")'),
    ('check', 'Đã chạy đủ 4 vòng: run.qcRounds có frames, clips, speed không còn ✕; autoFix.state = "done" (nếu bật)'),
    ('check', 'Tốc độ người trong khoảng 0,8–1,25x; mức chuyển động 0,6–1,6 so với video gốc (trừ shot gốc đứng yên)'),
    ('check', 'Giọng đọc: từng câu khớp shot, CTA trọn vẹn, không có "Uh"'),
    ('check', 'Video ghép: liên tục, không có khung đen, độ dài = video gốc'),
    ('check', 'Tổng chi phí trong ngân sách; dòng việc và lịch sử đã cập nhật'),

    ('section', 'RED LINES'),
    ('red', 'RED LINES', 'Không vượt ngân sách hay số lần tạo tối đa. Không gửi job khi app đang tự sửa. Không tạo lại shot "Keep as is". Không cắt clip để giấu lỗi. Không dùng tên/khuôn mặt người thật. Không xóa watermark Veo. Không bấm rights-consent của Flow. Không lách reCAPTCHA. Không gửi job tốn tiền đã chạy sang tài khoản khác. Không in key/token/mật khẩu. Không xóa dữ liệu thật.', True),
]

def add_rules_sheet(wb, title='Rules'):
    """(Re)creates the rules tab as the workbook's last sheet."""
    if title in wb.sheetnames:
        del wb[title]
    ws = wb.create_sheet(title)
    ws.sheet_view.showGridLines = False
    ws.column_dimensions['A'].width = 14
    ws.column_dimensions['B'].width = 128
    ws.column_dimensions['C'].width = 16

    ws.merge_cells('A1:C1')
    c = ws['A1']
    c.value = 'VIDEO ADS - AGENT WORKFLOW'
    c.font = Font(name=FONT, size=16, bold=True, color=NAVY)
    c.alignment = Alignment(horizontal='center', vertical='center')
    ws.row_dimensions[1].height = 34
    ws.merge_cells('A2:C2')
    c = ws['A2']
    c.value = 'Ghi chú / Lưu ý / Quy tắc tổng hợp (Creative-tool – Video Ads clone) | Cập nhật: 2026-10-26 | áp dụng cho MỌI video sau'
    c.font = Font(name=FONT, size=9, italic=True, color='555555')
    c.alignment = Alignment(horizontal='center', vertical='center')
    for col, text in zip('ABC', ['MỤC', 'NỘI DUNG', 'QUAN TRỌNG']):
        h = ws[f'{col}3']
        h.value = text
        h.font = Font(name=FONT, size=11, bold=True, color=NAVY)
        h.alignment = Alignment(horizontal='center', vertical='center')
        h.border = B
    ws.row_dimensions[3].height = 20

    r = 4
    for row in ROWS:
        kind = row[0]
        if kind == 'section':
            ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=3)
            c = ws.cell(row=r, column=1, value=row[1])
            c.font = Font(name=FONT, size=11, bold=True, color='FFFFFF')
            c.fill = PatternFill('solid', fgColor=BLUE)
            c.alignment = Alignment(vertical='center')
            ws.row_dimensions[r].height = 20
        elif kind == 'check':
            a = ws.cell(row=r, column=1, value='[ ]')
            b = ws.cell(row=r, column=2, value=row[1])
            for cell in (a, b, ws.cell(row=r, column=3)):
                cell.fill = PatternFill('solid', fgColor=CHECK_FILL)
                cell.border = B
                cell.font = Font(name=FONT, size=10)
            a.alignment = Alignment(horizontal='center', vertical='center')
            b.alignment = Alignment(vertical='center', wrap_text=True)
        else:
            _, label, text, crit = row
            red = kind == 'red'
            a = ws.cell(row=r, column=1, value=label)
            b = ws.cell(row=r, column=2, value=text)
            cc = ws.cell(row=r, column=3, value='!!!' if crit else None)
            fill = RED_FILL if red else (CRIT_FILL if crit else None)
            for cell in (a, b, cc):
                cell.border = B
                if fill:
                    cell.fill = PatternFill('solid', fgColor=fill)
            a.font = Font(name=FONT, size=10, bold=red, color='C00000' if red else '000000')
            b.font = Font(name=FONT, size=10, bold=crit or red, color='C00000' if red else '000000')
            cc.font = Font(name=FONT, size=10, bold=True, color='C00000')
            a.alignment = Alignment(vertical='center')
            b.alignment = Alignment(vertical='center', wrap_text=True)
            cc.alignment = Alignment(horizontal='center', vertical='center')
            # Long lines wrap: give them room (about 150 characters per line at this width).
            ws.row_dimensions[r].height = 15 * max(1, -(-len(text) // 150)) + 3
        r += 1

    ws.freeze_panes = 'A4'
    ws.page_setup.orientation = 'landscape'
    ws.page_setup.fitToWidth = 1
    return r - 1


if __name__ == '__main__':
    OUT = sys.argv[1]
    wb = load_workbook(OUT) if os.path.exists(OUT) else Workbook()
    if not os.path.exists(OUT):
        wb.remove(wb.active)
    n = add_rules_sheet(wb)
    wb.save(OUT)
    print('saved', OUT, 'rows', n)
