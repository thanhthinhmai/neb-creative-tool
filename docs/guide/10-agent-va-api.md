# Agent và API

Cho Claude Code, Claude Desktop hoặc script của bạn điều khiển app qua API và MCP, bằng một mã token có giới hạn.

## Tạo token

Chủ app vào [Settings](/settings) › **API tokens** → **New token**:

1. Đặt **Name**, chọn quyền **Can do** (Member hoặc Owner) và hạn dùng **Ends**.
2. Đặt luật:
   - "May spend money or credits": mặc định **tắt**. Khi tắt, agent chỉ đọc và làm việc miễn phí, không tốn credit.
   - Số lệnh tốn tiền mỗi ngày, số lệnh mỗi phút, chỉ cho phép từ địa chỉ IP nào.
3. **Make token**. Token (`ct_…`) **chỉ hiện một lần**, hãy chép ngay.

Mỗi lần token được dùng đều có ghi lại (menu token → Requests). Thu hồi bất cứ lúc nào bằng **Revoke**.

## Kết nối Claude Code (MCP)

Bấm **Copy MCP command** rồi dán vào terminal. Lệnh có dạng:

```sh
claude mcp add --transport http creative-tool <địa chỉ app>/api/mcp --header "Authorization: Bearer ct_…"
```

Sau đó nói với Claude bằng lời thường, ví dụ: "liệt kê video đang chờ duyệt", "làm video từ template X cho sản phẩm này". Việc tốn tiền được đánh dấu PAID, agent sẽ hỏi bạn trước.

Agent khác: **Copy for an agent** chép một đoạn hướng dẫn ngắn (địa chỉ, header, link tài liệu API) để dán cho agent.

**Lưu ý:** dùng địa chỉ mạng LAN hoặc tên miền của máy chủ, không dùng `localhost` nếu agent chạy ở máy khác. Qua internet thì dùng HTTPS.

## Tài liệu API

Mục **API docs** trong menu mở trang Swagger: mọi lệnh API, tham số, ví dụ. Agent cũng đọc được chính bộ hướng dẫn này qua API:

- `GET /api/guide`: danh sách bài.
- `GET /api/guide/<tên bài>`: nội dung một bài (Markdown).

## Webhooks

[Settings](/settings) › **Webhooks**: app gửi thông báo đến URL của bạn khi có sự kiện (video xong, cần duyệt…). Điền **URL**, chọn sự kiện, **Send test**. Mỗi request có chữ ký `X-CT-Signature` để bạn kiểm tra.

## Đọc tiếp

- [Quản trị](09-quan-tri.md)
