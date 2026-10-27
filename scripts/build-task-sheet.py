"""Run: uv run --with openpyxl python scripts/build-task-sheet.py docs/giao-viec-agent.xlsx
Builds docs/giao-viec-agent.xlsx: a task sheet people fill in and an AI agent works through
via the Creative-tool API / MCP (Video Ads + Static Ads)."""
import os
import sys
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.comments import Comment
from openpyxl.formatting.rule import FormulaRule
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

OUT = sys.argv[1]
FONT = 'Arial'
N_ROWS = 60          # blank task rows per sheet (after the example)
FIRST = 4            # first data row (1 = group, 2 = header, 3 = API field)

# ── Look ────────────────────────────────────────────────────────────────
def f(bold=False, size=10, color='1C1C1F', italic=False):
    return Font(name=FONT, bold=bold, size=size, color=color, italic=italic)

INPUT_FILL = PatternFill('solid', fgColor='FFF7CC')     # people fill these
AGENT_FILL = PatternFill('solid', fgColor='EEF2F7')     # the agent writes these
CHECK_FILL = PatternFill('solid', fgColor='F3F3F3')     # formulas
HEAD_IN = PatternFill('solid', fgColor='F2C94C')
HEAD_AG = PatternFill('solid', fgColor='9DB4D3')
HEAD_CK = PatternFill('solid', fgColor='D0D0D0')
EXAMPLE_FILL = PatternFill('solid', fgColor='E9F5E9')
thin = Side(style='thin', color='D9D9D9')
BORDER = Border(left=thin, right=thin, top=thin, bottom=thin)
WRAP = Alignment(wrap_text=True, vertical='top')
CENTER = Alignment(horizontal='center', vertical='center', wrap_text=True)

# ── Lists (sheet "Danh mục") ────────────────────────────────────────────
TEMPLATES = [
    ('Dodgers Valenzuela 34 template', 'c168b78a-b42f-4d60-8169-3bf0b551355c'),
    ('Zip-lock bag template', 'dd78d3ec-5924-4249-b19c-793f380c32f8'),
    ('Zip bag to Día de los Muertos altar template', 'ba897bca-a553-4b71-a257-016a10f957e5'),
]
STATIC_REFS = [('Reference of Ginzan Onsen Book Nook Kit', '1737c260-ccee-4e20-b57b-7c0bbfaa328f')]
LISTS = {
    'Ưu tiên': ['Cao', 'Thường', 'Thấp'],
    'Cách làm video': ['Từ template', 'Từ video mẫu'],
    'Loại quảng cáo': ['social', 'ugc', 'vsl'],
    'Tỉ lệ khung hình': ['9:16', '1:1', '16:9'],
    'Chữ trên video': ['onscreen', 'captions', 'none'],
    'Chữ in hay thêu': ['printed', 'stitched'],
    'Model ảnh': ['default', 'chatgpt', 'codex', 'openai', 'flow'],
    'Model video': ['default', 'flow', 'grok', 'fal'],
    'Duyệt frame': ['Tôi duyệt', 'Agent tự duyệt'],
    'Bạn duyệt': ['Đã duyệt', 'Huỷ'],
    'Ngôn ngữ': ['en', 'vi', 'es', 'fr', 'de', 'pt', 'ja', 'th', 'id'],
    'Trạng thái video': ['Mới', 'Đang làm', 'Chờ duyệt chi phí', 'Chờ duyệt frame', 'Đang làm clip', 'Đang xuất video', 'Xong', 'Lỗi', 'Đã huỷ', 'Ví dụ – bỏ qua'],
    'Trạng thái ảnh': ['Mới', 'Đang làm', 'Xong', 'Lỗi', 'Đã huỷ', 'Ví dụ – bỏ qua'],
}
EXPLAIN = {
    'Cách làm video': ['Dùng template có sẵn: nhanh, ổn định (khuyên dùng)', 'Làm lại từ một video mẫu (link TikTok/Reels/Shorts…)'],
    'Loại quảng cáo': ['Quảng cáo mạng xã hội', 'Người thật review (UGC)', 'Video bán hàng dài (VSL)'],
    'Chữ trên video': ['Chữ hiện trên video như video mẫu', 'Phụ đề theo lời nói', 'Không có chữ'],
    'Chữ in hay thêu': ['Chữ/số in phẳng', 'Chữ/số thêu (may nổi)'],
    'Model ảnh': ['Theo cài đặt chung của app', 'ChatGPT (trình duyệt)', 'ChatGPT direct (Codex)', 'OpenAI API', 'Google Flow'],
    'Model video': ['Theo cài đặt chung của app', 'Google Flow (Veo)', 'Grok', 'fal'],
    'Duyệt frame': ['Agent dừng ở bước duyệt frame, chờ bạn', 'Agent tự duyệt rồi làm clip luôn (tốn tiền ngay)'],
    'Bạn duyệt': ['Cho agent làm clip', 'Dừng và huỷ video này'],
}

wb = Workbook()

# ── Sheet: Danh mục ─────────────────────────────────────────────────────
dm = wb.active
dm.title = 'Danh mục'
ranges = {}
col = 1
for name, values in LISTS.items():
    c = dm.cell(row=1, column=col, value=name)
    c.font = f(True, color='FFFFFF'); c.fill = PatternFill('solid', fgColor='4A4A52'); c.alignment = CENTER
    for i, v in enumerate(values):
        cell = dm.cell(row=2 + i, column=col, value=v); cell.font = f(); cell.border = BORDER
    L = get_column_letter(col)
    ranges[name] = f"'Danh mục'!${L}$2:${L}${1 + len(values)}"
    if name in EXPLAIN:
        e = dm.cell(row=1, column=col + 1, value='Nghĩa'); e.font = f(True, color='FFFFFF'); e.fill = PatternFill('solid', fgColor='6B6B74'); e.alignment = CENTER
        for i, t in enumerate(EXPLAIN[name]):
            cell = dm.cell(row=2 + i, column=col + 1, value=t); cell.font = f(color='4A4A52'); cell.border = BORDER
        dm.column_dimensions[get_column_letter(col + 1)].width = 34
        col += 1
    dm.column_dimensions[L].width = max(14, max(len(str(v)) for v in values + [name]) + 2)
    col += 2

def id_table(start_col, title, rows, key):
    h = dm.cell(row=1, column=start_col, value=title); h.font = f(True, color='FFFFFF'); h.fill = PatternFill('solid', fgColor='7C3AED'); h.alignment = CENTER
    h2 = dm.cell(row=1, column=start_col + 1, value='ID (agent dùng)'); h2.font = f(True, color='FFFFFF'); h2.fill = PatternFill('solid', fgColor='7C3AED'); h2.alignment = CENTER
    for i, (n, i_d) in enumerate(rows):
        dm.cell(row=2 + i, column=start_col, value=n).font = f()
        dm.cell(row=2 + i, column=start_col + 1, value=i_d).font = f(size=9, color='6B6B74')
        dm.cell(row=2 + i, column=start_col).border = BORDER; dm.cell(row=2 + i, column=start_col + 1).border = BORDER
    L = get_column_letter(start_col)
    # Room for more: the list range runs to row 40, so names added below are offered too.
    ranges[key] = f"'Danh mục'!${L}$2:${L}$40"
    dm.column_dimensions[L].width = 44
    dm.column_dimensions[get_column_letter(start_col + 1)].width = 38

id_table(col, 'Template video (Video Ads)', TEMPLATES, 'templates'); col += 3
id_table(col, 'Ảnh mẫu trong thư viện (Static Ads)', STATIC_REFS, 'refs'); col += 3
note = dm.cell(row=12, column=col - 6, value='Danh sách template / ảnh mẫu lấy từ app ngày 26/10/2026. Template mới: thêm tên + ID vào bảng (agent lấy được bằng GET /api/social/templates và GET /api/static/references).')
note.font = f(italic=True, size=9, color='6B6B74'); note.alignment = WRAP
dm.merge_cells(start_row=12, start_column=col - 6, end_row=14, end_column=col - 1)
dm.freeze_panes = 'A2'

# ── Task sheets ─────────────────────────────────────────────────────────
STATUS_COLORS = {
    'Xong': 'D7F0DD', 'Lỗi': 'FBD5DA', 'Chờ duyệt frame': 'FFE7B3', 'Chờ duyệt chi phí': 'FFE7B3',
    'Đang làm': 'DCE6FF', 'Đang làm clip': 'DCE6FF', 'Đang xuất video': 'DCE6FF', 'Đã huỷ': 'E6E6E6', 'Ví dụ – bỏ qua': 'E9F5E9',
}

def build(ws, cols, example, check_formula, status_list):
    """cols: list of dicts {key, head, api, width, kind: in|agent|check|decide, list?, note?}"""
    ws.sheet_view.zoomScale = 100
    groups = []
    for i, c in enumerate(cols, start=1):
        L = get_column_letter(i)
        kind = c['kind']
        hfill = {'in': HEAD_IN, 'decide': HEAD_IN, 'agent': HEAD_AG, 'check': HEAD_CK}[kind]
        h = ws.cell(row=2, column=i, value=c['head']); h.font = f(True); h.fill = hfill; h.alignment = CENTER; h.border = BORDER
        a = ws.cell(row=3, column=i, value=c.get('api', '')); a.font = f(size=8, color='6B6B74', italic=True); a.alignment = CENTER; a.border = BORDER
        a.fill = PatternFill('solid', fgColor='FAFAF9')
        if c.get('note'):
            h.comment = Comment(c['note'], 'Creative-tool'); h.comment.width = 320; h.comment.height = 140
        ws.column_dimensions[L].width = c['width']
        group = 'BẠN ĐIỀN' if kind == 'in' else 'BẠN QUYẾT' if kind == 'decide' else 'KIỂM TRA' if kind == 'check' else 'AGENT GHI'
        if groups and groups[-1][0] == group:
            groups[-1][2] = i
        else:
            groups.append([group, i, i])
        for r in range(FIRST, FIRST + 1 + N_ROWS):
            cell = ws.cell(row=r, column=i)
            cell.font = f(); cell.border = BORDER; cell.alignment = WRAP
            cell.fill = {'in': INPUT_FILL, 'decide': INPUT_FILL, 'agent': AGENT_FILL, 'check': CHECK_FILL}[kind]
            if c.get('fmt'):
                cell.number_format = c['fmt']
        if c.get('list'):
            dv = DataValidation(type='list', formula1=ranges[c['list']], allow_blank=True, showDropDown=False)
            dv.error = 'Chọn một giá trị trong danh sách (sheet Danh mục).'; dv.errorTitle = 'Giá trị không hợp lệ'
            dv.prompt = c.get('prompt', ''); dv.showInputMessage = bool(c.get('prompt'))
            ws.add_data_validation(dv); dv.add(f'{L}{FIRST}:{L}{FIRST + N_ROWS}')
    for name, a, b in groups:
        ws.merge_cells(start_row=1, start_column=a, end_row=1, end_column=b)
        g = ws.cell(row=1, column=a, value=name)
        g.font = f(True, 11, 'FFFFFF'); g.alignment = CENTER
        g.fill = PatternFill('solid', fgColor={'BẠN ĐIỀN': 'B7791F', 'BẠN QUYẾT': 'B7791F', 'KIỂM TRA': '6B6B74', 'AGENT GHI': '3B5B8C'}[name])
    ws.row_dimensions[1].height = 20; ws.row_dimensions[2].height = 34; ws.row_dimensions[3].height = 16
    # Example row
    for key, val in example.items():
        i = next(n for n, c in enumerate(cols, start=1) if c['key'] == key)
        ws.cell(row=FIRST, column=i, value=val)
    for i in range(1, len(cols) + 1):
        ws.cell(row=FIRST, column=i).fill = EXAMPLE_FILL
    ws.cell(row=FIRST, column=1).comment = Comment('Dòng ví dụ: trạng thái "Ví dụ – bỏ qua" nên agent không làm. Xoá hoặc giữ để tham khảo.', 'Creative-tool')
    # Check formula + status colours
    ci = next(n for n, c in enumerate(cols, start=1) if c['kind'] == 'check')
    si = next(n for n, c in enumerate(cols, start=1) if c['key'] == 'status')
    for r in range(FIRST, FIRST + 1 + N_ROWS):
        ws.cell(row=r, column=ci, value=check_formula(r))
    CL = get_column_letter(ci)
    rng = f'{CL}{FIRST}:{CL}{FIRST + N_ROWS}'
    ws.conditional_formatting.add(rng, FormulaRule(formula=[f'AND({CL}{FIRST}<>"",{CL}{FIRST}<>"OK")'], fill=PatternFill('solid', fgColor='FBD5DA'), font=Font(name=FONT, color='BE123C', bold=True)))
    ws.conditional_formatting.add(rng, FormulaRule(formula=[f'{CL}{FIRST}="OK"'], fill=PatternFill('solid', fgColor='D7F0DD'), font=Font(name=FONT, color='047857', bold=True)))
    SL = get_column_letter(si)
    srng = f'{SL}{FIRST}:{SL}{FIRST + N_ROWS}'
    for st, color in STATUS_COLORS.items():
        ws.conditional_formatting.add(srng, FormulaRule(formula=[f'{SL}{FIRST}="{st}"'], fill=PatternFill('solid', fgColor=color)))
    ws.freeze_panes = ws.cell(row=FIRST, column=3)
    ws.auto_filter.ref = f'A3:{get_column_letter(len(cols))}{FIRST + N_ROWS}'
    for r in range(FIRST, FIRST + 1 + N_ROWS):
        ws.row_dimensions[r].height = 30
    ws.row_dimensions[FIRST].height = 62
    return si

# Video Ads
vs = wb.create_sheet('Video Ads', 0)
V = [
    dict(key='id', head='Mã việc', api='taskId', width=11, kind='in', note='Mã riêng cho mỗi việc, không trùng, ví dụ VID-001. Agent dùng nó làm Idempotency-Key nên gửi lại không bao giờ tạo việc hai lần.'),
    dict(key='prio', head='Ưu tiên', api='—', width=9, kind='in', list='Ưu tiên'),
    dict(key='mode', head='Cách làm', api='template | reference', width=14, kind='in', list='Cách làm video', prompt='Từ template: dùng template có sẵn. Từ video mẫu: làm lại theo một video trên mạng.'),
    dict(key='video', head='Link video mẫu', api='videoLink', width=26, kind='in', note='Chỉ khi "Từ video mẫu": link TikTok, Reels, Shorts, Facebook, X… hoặc link file .mp4.'),
    dict(key='tpl', head='Template', api='templateId', width=26, kind='in', list='templates', note='Chỉ khi "Từ template": chọn trong danh sách (sheet Danh mục).'),
    dict(key='product', head='Tên sản phẩm', api='productName', width=22, kind='in'),
    dict(key='photos', head='Ảnh sản phẩm (link, mỗi dòng 1 link)', api='photos[] (URL)', width=34, kind='in', note='1–10 link ảnh PNG/JPG/WebP công khai, mỗi ảnh tối đa 15MB. Alt+Enter để xuống dòng trong ô. Nên có ảnh mặt trước và mặt sau.'),
    dict(key='facts', head='Thông tin sản phẩm', api='productFacts', width=30, kind='in', note='Điều đúng về sản phẩm: chất liệu, kích thước, chi tiết đặc biệt. AI giữ đúng những điều này.'),
    dict(key='kind', head='Loại quảng cáo', api='adKind', width=10, kind='in', list='Loại quảng cáo'),
    dict(key='aspect', head='Tỉ lệ', api='aspectRatio', width=8, kind='in', list='Tỉ lệ khung hình', note='Chỉ dùng khi "Từ video mẫu". Template giữ tỉ lệ của template.'),
    dict(key='text', head='Chữ trên video', api='textMode', width=11, kind='in', list='Chữ trên video'),
    dict(key='talent', head='Người đóng thay', api='talent', width=18, kind='in', note='Ai thay cho người trong video mẫu, ví dụ: "nữ 30 tuổi, tóc nâu". Bỏ trống nếu không có người.'),
    dict(key='letter', head='Chữ in hay thêu', api='lettering', width=10, kind='in', list='Chữ in hay thêu', note='Chỉ khi "Từ template" và sản phẩm có chữ/số (áo đấu…).'),
    dict(key='imgm', head='Model ảnh', api='imageProvider', width=10, kind='in', list='Model ảnh'),
    dict(key='vidm', head='Model video', api='videoProvider', width=10, kind='in', list='Model video'),
    dict(key='budget', head='Ngân sách tối đa (credits)', api='budget', width=12, kind='in', fmt='#,##0', note='Agent xem ước tính chi phí trước. Cao hơn số này thì agent dừng ở "Chờ duyệt chi phí". Bỏ trống = không giới hạn.'),
    dict(key='approve', head='Duyệt frame', api='frameReview', width=13, kind='in', list='Duyệt frame', note='"Tôi duyệt" (mặc định nên chọn): agent dừng khi frame đã vẽ xong, chờ bạn xem rồi mới làm clip (phần tốn tiền nhất). "Agent tự duyệt": làm luôn.'),
    dict(key='brief', head='Ghi chú cho video', api='brief / notes', width=28, kind='in'),
    dict(key='due', head='Hạn', api='—', width=11, kind='in', fmt='dd/mm/yyyy'),
    dict(key='check', head='Kiểm tra', api='(công thức)', width=18, kind='check', note='Tự kiểm tra thông tin bắt buộc. Agent chỉ làm dòng có "OK".'),
    dict(key='status', head='Trạng thái', api='status', width=16, kind='agent', list='Trạng thái video', note='Bạn để "Mới" (hoặc bỏ trống) khi giao việc. Agent cập nhật các bước tiếp theo.'),
    dict(key='decide', head='Bạn duyệt', api='decision', width=11, kind='decide', list='Bạn duyệt', note='Khi trạng thái là "Chờ duyệt frame" hoặc "Chờ duyệt chi phí": xem link rồi chọn "Đã duyệt" để agent làm tiếp, hoặc "Huỷ".'),
    dict(key='estimate', head='Chi phí ước tính (credits)', api='estimate', width=12, kind='agent', fmt='#,##0'),
    dict(key='project', head='Project ID', api='projectId', width=14, kind='agent'),
    dict(key='run', head='Run ID', api='runId', width=14, kind='agent'),
    dict(key='view', head='Link xem / duyệt', api='appUrl', width=26, kind='agent'),
    dict(key='file', head='Link video (MP4)', api='exportUrl', width=26, kind='agent'),
    dict(key='note', head='Agent ghi chú / lỗi', api='note', width=30, kind='agent'),
    dict(key='at', head='Cập nhật lúc', api='updatedAt', width=15, kind='agent', fmt='dd/mm/yyyy hh:mm'),
]
def L_of(cols, key):
    return get_column_letter(next(n for n, c in enumerate(cols, start=1) if c['key'] == key))
vA, vC, vD, vE, vF, vG = (L_of(V, k) for k in ('id', 'mode', 'video', 'tpl', 'product', 'photos'))
def v_check(r):
    return (f'=IF({vA}{r}="","",IF({vC}{r}="","Chọn cách làm",IF({vF}{r}="","Thiếu tên sản phẩm",IF({vG}{r}="","Thiếu ảnh sản phẩm",'
            f'IF(AND({vC}{r}="Từ video mẫu",{vD}{r}=""),"Thiếu link video mẫu",IF(AND({vC}{r}="Từ template",{vE}{r}=""),"Chọn template","OK"))))))')
v_example = {
    'id': 'VID-001', 'prio': 'Thường', 'mode': 'Từ template', 'tpl': 'Dodgers Valenzuela 34 template', 'product': 'Dodgers Kershaw 22 Jersey',
    'photos': 'https://example.com/kershaw-front.jpg\nhttps://example.com/kershaw-back.jpg', 'facts': 'Áo đấu sân nhà màu trắng, chữ "Dodgers" xanh, số 22, chữ thêu',
    'kind': 'social', 'text': 'onscreen', 'letter': 'stitched', 'imgm': 'default', 'vidm': 'default', 'budget': 600, 'approve': 'Tôi duyệt',
    'brief': 'Giữ nhịp nhanh như template', 'status': 'Ví dụ – bỏ qua',
}
build(vs, V, v_example, v_check, 'Trạng thái video')

# Static Ads
ss = wb.create_sheet('Static Ads', 1)
S = [
    dict(key='id', head='Mã việc', api='taskId', width=11, kind='in', note='Mã riêng, không trùng, ví dụ IMG-001.'),
    dict(key='prio', head='Ưu tiên', api='—', width=9, kind='in', list='Ưu tiên'),
    dict(key='ref', head='Ảnh mẫu trong thư viện', api='referenceId', width=26, kind='in', list='refs', note='Chọn một mẫu đã lưu trong app, HOẶC dán link ở cột bên cạnh.'),
    dict(key='reflink', head='Link ảnh mẫu / Meta Ad Library', api='referenceLink', width=28, kind='in', note='Link ảnh quảng cáo mẫu, hoặc link trang Meta Ad Library của quảng cáo đó.'),
    dict(key='plink', head='Link trang sản phẩm', api='productLink', width=28, kind='in', note='Shopify, Etsy hoặc trang có ảnh sản phẩm. App tự lấy tên, ảnh, thông tin. Hoặc điền tên + ảnh ở các cột sau.'),
    dict(key='product', head='Tên sản phẩm', api='productName', width=22, kind='in', note='Bắt buộc nếu không có link trang sản phẩm.'),
    dict(key='photos', head='Ảnh sản phẩm (link, mỗi dòng 1 link)', api='photos[] (URL)', width=32, kind='in'),
    dict(key='facts', head='Thông tin sản phẩm', api='facts', width=28, kind='in'),
    dict(key='example', head='Ví dụ cá nhân hoá', api='example', width=20, kind='in', note='Với sản phẩm in tên riêng: một ví dụ, ví dụ "Emma · 2026". Tối đa 300 ký tự.'),
    dict(key='lang', head='Ngôn ngữ chữ', api='language', width=9, kind='in', list='Ngôn ngữ'),
    dict(key='sizes', head='Kích thước', api='sizes', width=16, kind='in', note='Cách nhau bằng dấu phẩy. Hay dùng: 1:1, 4:5, 9:16, 1.91:1. Banner: 300x250, 728x90… Tuỳ chỉnh: custom:1080x1350. Bỏ trống = theo mặc định của app.'),
    dict(key='headlines', head='Tiêu đề gợi ý (mỗi dòng 1)', api='headlines', width=30, kind='in', note='Tối đa 12 tiêu đề, ví dụ lấy từ AI Copywriter. Bỏ trống: AI tự viết.'),
    dict(key='brief', head='Ghi chú cho agent', api='— (không gửi app)', width=22, kind='in'),
    dict(key='due', head='Hạn', api='—', width=11, kind='in', fmt='dd/mm/yyyy'),
    dict(key='check', head='Kiểm tra', api='(công thức)', width=18, kind='check'),
    dict(key='status', head='Trạng thái', api='status', width=14, kind='agent', list='Trạng thái ảnh'),
    dict(key='adid', head='Static ad ID', api='staticAdId', width=14, kind='agent'),
    dict(key='view', head='Link xem / sửa', api='appUrl', width=26, kind='agent'),
    dict(key='files', head='Link ảnh (mỗi kích thước 1 dòng)', api='exports', width=34, kind='agent'),
    dict(key='note', head='Agent ghi chú / lỗi', api='note', width=28, kind='agent'),
    dict(key='at', head='Cập nhật lúc', api='updatedAt', width=15, kind='agent', fmt='dd/mm/yyyy hh:mm'),
]
sA, sR, sRL, sPL, sP, sPh = (L_of(S, k) for k in ('id', 'ref', 'reflink', 'plink', 'product', 'photos'))
def s_check(r):
    return (f'=IF({sA}{r}="","",IF(AND({sR}{r}="",{sRL}{r}=""),"Thiếu ảnh mẫu",IF(AND({sPL}{r}="",{sPh}{r}=""),"Thiếu link hoặc ảnh sản phẩm",'
            f'IF(AND({sPL}{r}="",{sP}{r}=""),"Thiếu tên sản phẩm","OK"))))')
s_example = {
    'id': 'IMG-001', 'prio': 'Thường', 'ref': 'Reference of Ginzan Onsen Book Nook Kit', 'plink': 'https://example-shop.com/products/kyoto-book-nook',
    'example': '', 'lang': 'en', 'sizes': '1:1, 4:5, 9:16', 'headlines': 'Build a tiny Kyoto street\nA weekend project you will keep forever',
    'status': 'Ví dụ – bỏ qua',
}
build(ss, S, s_example, s_check, 'Trạng thái ảnh')

# ── Sheet: Hướng dẫn ────────────────────────────────────────────────────
hd = wb.create_sheet('Hướng dẫn', 0)
hd.column_dimensions['A'].width = 3
hd.column_dimensions['B'].width = 30
hd.column_dimensions['C'].width = 16
hd.column_dimensions['D'].width = 16
hd.column_dimensions['E'].width = 60
hd['B2'] = 'Giao việc cho agent — Creative-tool'; hd['B2'].font = f(True, 16)
hd['B3'] = 'Mỗi dòng ở sheet "Video Ads" / "Static Ads" là một việc. Agent đọc file, làm việc qua API của app, rồi ghi kết quả vào các cột màu xanh.'
hd['B3'].font = f(color='4A4A52'); hd.merge_cells('B3:E3'); hd['B3'].alignment = WRAP; hd.row_dimensions[3].height = 30

r = 5
hd.cell(row=r, column=2, value='Màu các ô').font = f(True, 12); r += 1
for fill, text in [(INPUT_FILL, 'Vàng — bạn điền (giao việc, và cột "Bạn duyệt")'), (CHECK_FILL, 'Xám — công thức tự kiểm tra, không sửa'),
                   (AGENT_FILL, 'Xanh — agent ghi (trạng thái, link, lỗi)'), (EXAMPLE_FILL, 'Xanh lá — dòng ví dụ, agent bỏ qua')]:
    c = hd.cell(row=r, column=2, value=''); c.fill = fill; c.border = BORDER
    t = hd.cell(row=r, column=3, value=text); t.font = f(); hd.merge_cells(start_row=r, start_column=3, end_row=r, end_column=5); r += 1

r += 1
hd.cell(row=r, column=2, value='Cách giao một việc').font = f(True, 12); r += 1
steps = [
    '1. Điền một dòng mới: Mã việc (không trùng), các cột vàng. Rê chuột vào tiêu đề cột để xem hướng dẫn.',
    '2. Cột "Kiểm tra" phải hiện OK. Nếu báo thiếu gì thì điền thêm.',
    '3. Để Trạng thái là "Mới" (hoặc bỏ trống). Lưu file, báo agent làm.',
    '4. Video: khi Trạng thái là "Chờ duyệt frame", mở "Link xem / duyệt", xem frame. Ổn thì chọn "Đã duyệt" ở cột "Bạn duyệt" (hoặc bấm duyệt ngay trong app). Không ổn: sửa trong app hoặc chọn "Huỷ".',
    '5. Khi "Xong": link video MP4 / link ảnh từng kích thước nằm ở cột xanh.',
]
for s in steps:
    c = hd.cell(row=r, column=2, value=s); c.font = f(); c.alignment = WRAP; hd.merge_cells(start_row=r, start_column=2, end_row=r, end_column=5)
    hd.row_dimensions[r].height = 30 if len(s) > 110 else 16; r += 1

r += 1
hd.cell(row=r, column=2, value='Tiền và an toàn').font = f(True, 12); r += 1
for s in [
    '• Video: agent chỉ làm clip (phần tốn tiền nhất) sau khi frame được duyệt, trừ khi bạn chọn "Agent tự duyệt".',
    '• "Ngân sách tối đa": ước tính cao hơn thì agent dừng ở "Chờ duyệt chi phí", chọn "Đã duyệt" để làm tiếp.',
    '• Token API của agent (Settings › API tokens) phải bật "May spend" và có giới hạn số lần gọi tốn tiền mỗi ngày.',
    '• Gửi lại cùng Mã việc không tạo việc mới (Idempotency-Key), nên agent chạy lại file nhiều lần vẫn an toàn.',
]:
    c = hd.cell(row=r, column=2, value=s); c.font = f(); c.alignment = WRAP; hd.merge_cells(start_row=r, start_column=2, end_row=r, end_column=5); r += 1

r += 1
hd.cell(row=r, column=2, value='Tổng quan').font = f(True, 12); r += 1
for i, t in enumerate(['Trạng thái', 'Video Ads', 'Static Ads']):
    c = hd.cell(row=r, column=2 + i, value=t); c.font = f(True, color='FFFFFF'); c.fill = PatternFill('solid', fgColor='4A4A52'); c.alignment = CENTER; c.border = BORDER
r += 1
vs_col = L_of(V, 'status'); ss_col = L_of(S, 'status'); va_col = L_of(V, 'id'); sa_col = L_of(S, 'id')
last = FIRST + N_ROWS
top = r
for st in ['Mới', 'Đang làm', 'Chờ duyệt chi phí', 'Chờ duyệt frame', 'Đang làm clip', 'Đang xuất video', 'Xong', 'Lỗi', 'Đã huỷ']:
    hd.cell(row=r, column=2, value=st).font = f()
    if st == 'Mới':
        # "Mới" also counts rows with a task id and no status yet.
        hd.cell(row=r, column=3, value=f"=COUNTIF('Video Ads'!{vs_col}{FIRST}:{vs_col}{last},\"Mới\")+COUNTIFS('Video Ads'!{va_col}{FIRST}:{va_col}{last},\"<>\",'Video Ads'!{vs_col}{FIRST}:{vs_col}{last},\"\")")
        hd.cell(row=r, column=4, value=f"=COUNTIF('Static Ads'!{ss_col}{FIRST}:{ss_col}{last},\"Mới\")+COUNTIFS('Static Ads'!{sa_col}{FIRST}:{sa_col}{last},\"<>\",'Static Ads'!{ss_col}{FIRST}:{ss_col}{last},\"\")")
    else:
        hd.cell(row=r, column=3, value=f"=COUNTIF('Video Ads'!{vs_col}{FIRST}:{vs_col}{last},B{r})")
        hd.cell(row=r, column=4, value=f"=IF(COUNTIF({ranges['Trạng thái ảnh']},B{r})=0,\"–\",COUNTIF('Static Ads'!{ss_col}{FIRST}:{ss_col}{last},B{r}))")
    for cc in (2, 3, 4):
        hd.cell(row=r, column=cc).border = BORDER; hd.cell(row=r, column=cc).font = f()
    hd.cell(row=r, column=3).alignment = CENTER; hd.cell(row=r, column=4).alignment = CENTER
    r += 1
hd.cell(row=r, column=2, value='Tổng việc').font = f(True)
hd.cell(row=r, column=3, value=f'=SUM(C{top}:C{r - 1})').font = f(True)
hd.cell(row=r, column=4, value=f'=SUM(D{top}:D{r - 1})').font = f(True)
for cc in (2, 3, 4):
    hd.cell(row=r, column=cc).border = BORDER
hd.cell(row=r, column=3).alignment = CENTER; hd.cell(row=r, column=4).alignment = CENTER
hd.sheet_view.showGridLines = False

# ── Sheet: Cho Agent ────────────────────────────────────────────────────
ag = wb.create_sheet('Cho Agent')
ag.column_dimensions['A'].width = 3
ag.column_dimensions['B'].width = 120
lines = [
    ('h', 'Instructions for the AI agent (người dùng không cần đọc sheet này)'),
    ('p', 'You work through this workbook with the Creative-tool API (or its MCP server). Base URL, token and the full reference (OpenAPI: /docs-json) come from Settings › API tokens › "Copy for an agent". Send Authorization: Bearer <token> on every call.'),
    ('h2', 'Which rows'),
    ('p', 'Sheets "Video Ads" and "Static Ads", data from row 4 (row 2 = Vietnamese header, row 3 = API field name). Take a row when: Mã việc is filled, Kiểm tra = "OK", and Trạng thái is empty or "Mới". Skip "Ví dụ – bỏ qua", "Xong", "Đã huỷ". Continue rows you already started (Đang làm / Chờ duyệt … / Đang làm clip / Đang xuất video). Higher Ưu tiên and earlier Hạn first.'),
    ('p', 'Write only the blue columns (and set Trạng thái). Never change the yellow columns. Fill "Cập nhật lúc" with the current time on every change. Save the workbook after each row update.'),
    ('h2', 'Safety rules (must follow)'),
    ('p', '1. Idempotency: send header Idempotency-Key: <Mã việc>:<step> on every POST (e.g. VID-001:project, VID-001:create, VID-001:approve, VID-001:export, IMG-001:clone). A retry then returns the first answer instead of starting the work twice.'),
    ('p', '2. Paid calls are marked [Paid] in the reference. A 403 "may not spend" or 429 "paid calls today" means stop: write the message in "Agent ghi chú / lỗi", leave the status as it is, and tell the user.'),
    ('p', '3. Never approve frames when "Duyệt frame" = "Tôi duyệt" unless the user wrote "Đã duyệt" in "Bạn duyệt" (or the run is already approved in the app). A paid step that crashed (not a QC fault) is never resent by yourself: set "Lỗi", write the error, and let the user decide.'),
    ('p', '3b. QC loop (sheet "Rules", section 5): every image and clip is QC-ed as it is made, then all images together, all clips together, and the speed of every shot; a red item is made again until QC says OK. Two ways: (A) Settings › QC & auto-fix is on (GET /api/settings/auto-fix → enabled): the worker does the loop — do not queue fixes yourself; watch GET /api/runs/{id}/auto-fix (qcRounds.autoFix.state working / done / stopped) and copy each fix from GET /api/runs/{id} → costs[segmentId].autoFix into sheet "Lịch sử QC". (B) It is off: do the loop yourself with POST /api/segments/{id}/generate, within the same limits (that GET); GET /api/runs/{id}/auto-fix?preview=1 tells you which shots are red and which fix comes next. Either way: log every QC in "Lịch sử QC" with the app codes, read the shot rows before regenerating and never repeat a fix that already failed; follow its "Việc tiếp theo" column; never touch a shot kept with PATCH /api/runs/{id}/auto-fix {segmentId, keep:true}; never trim a clip to hide a fault; a stop (tries, budget) = set "Lỗi" and tell the user.'),
    ('p', '4. Budget: if "Ngân sách tối đa" is set and the estimate is higher, set "Chờ duyệt chi phí" and wait for "Đã duyệt" in "Bạn duyệt".'),
    ('p', '5. "Bạn duyệt" = "Huỷ": DELETE /api/runs/{runId} if a run is still in progress, set "Đã huỷ".'),
    ('p', '6. Poll every 30–60 s (or register a webhook in Settings › Webhooks). Long steps: analysis 2–5 min, frames 5–15 min, clips 10–40 min.'),
    ('h2', 'Video Ads — "Từ template"'),
    ('p', 'a. Template name → id: sheet "Danh mục" (or GET /api/social/templates). Optional: GET /api/social/templates/{id}/estimate → "Chi phí ước tính"; apply the budget rule.'),
    ('p', 'b. POST /api/social/templates/{id}/use (multipart) with productName, photos (each URL as its own "photos" field), productFacts, adKind, textMode, talent, lettering, imageProvider, videoProvider, notes = "Ghi chú cho video". → projectId. Status "Đang làm", link <base>/social/{projectId}.'),
    ('p', 'c. Poll GET /api/social/{projectId} until status "created" (runId set) or "failed". Write Run ID, link <base>/runs/{runId}.'),
    ('p', 'd. Then the frame review steps below.'),
    ('h2', 'Video Ads — "Từ video mẫu"'),
    ('p', 'a. POST /api/social (multipart) with videoLink, productName, photos (URLs), productFacts, adKind, aspectRatio, textMode, talent, brief. → projectId. Status "Đang làm".'),
    ('p', 'b. Poll GET /api/social/{projectId} until status "ready" (plan done) or "failed". GET /api/social/{projectId}/estimate → "Chi phí ước tính"; apply the budget rule.'),
    ('p', 'c. POST /api/social/{projectId}/create with { imageProvider, videoProvider } → runId. Then the frame review steps.'),
    ('h2', 'Video Ads — frame review, clips, export'),
    ('p', 'e. Poll GET /api/runs/{runId}. When status = "awaiting_frame_review": first run the QC loop (3b) on every frame until all are OK; then "Duyệt frame" = "Agent tự duyệt" → POST /api/runs/{runId}/approve; otherwise set "Chờ duyệt frame" with link <base>/runs/{runId} and wait for "Đã duyệt" (then approve) or for the run to leave that status (the user approved in the app).'),
    ('p', 'f. After approval: "Đang làm clip". Poll until run status "ready" (clips done) — or "failed" → "Lỗi" + run.error. Run the QC loop (3b) on every clip; export only when every image and clip has an OK as its last row in "Lịch sử QC".'),
    ('p', 'g. POST /api/editor/{runId}/export → "Đang xuất video". Poll GET /api/editor/{runId}/export until done; write the MP4 URL (absolute: <base> + path) in "Link video (MP4)" and set "Xong".'),
    ('h2', 'Static Ads'),
    ('p', 'a. POST /api/static/clone (multipart) with referenceId (library name → id in "Danh mục", or GET /api/static/references) or referenceLink; productLink, or productName + photos (URLs) + facts; example, language, sizes (comma list), headlines (newline list). → static ad id. Status "Đang làm", link <base>/static/{id}.'),
    ('p', 'b. Poll GET /api/static/{id} until status "ready" or "failed". Ready: write each size\'s PNG URL on its own line in "Link ảnh" as "<size>: <absolute URL>", set "Xong". Failed: "Lỗi" + the error.'),
    ('h2', 'At the end'),
    ('p', 'Reply to the user with a short summary: rows done, rows waiting for them (Chờ duyệt frame / chi phí, with links), rows failed and why.'),
]
row = 2
for kind, text in lines:
    c = ag.cell(row=row, column=2, value=text)
    c.font = f(True, 14) if kind == 'h' else f(True, 11, '3B5B8C') if kind == 'h2' else f()
    c.alignment = WRAP
    if kind == 'p':
        ag.row_dimensions[row].height = 15 * (1 + len(text) // 140)
    if kind == 'h2':
        row += 0
    row += 1 if kind == 'p' else 1
    if kind == 'h2':
        ag.row_dimensions[row - 1].height = 22
ag.sheet_view.showGridLines = False

# Order: Hướng dẫn, Video Ads, Static Ads, Danh mục, Cho Agent, Rules
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from importlib import import_module
add_rules_sheet = import_module('build-video-rules').add_rules_sheet
add_qc_history_sheet = import_module('build-qc-history').add_qc_history_sheet
wb._sheets = [hd, vs, ss, dm, ag]
add_rules_sheet(wb)
add_qc_history_sheet(wb)
wb.active = 1
wb.calculation.fullCalcOnLoad = True  # no cached values: Excel computes every formula when the file opens
wb.save(OUT)
print('saved', OUT)
