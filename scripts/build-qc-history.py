"""Adds the 'Lịch sử QC' tab to docs/giao-viec-agent.xlsx: one row per QC of one image or clip, so the
agent sees what already failed on a shot before it regenerates it (rules: sheet 'Rules', section 5).
The app keeps the same history (GET /api/runs/{id}: segments[].qc / frameQc, costs[].autoFix, run.qcRounds);
this tab is the copy people read. Fault groups, results and approaches use the app's own codes
(lib/social/clipQcTypes.ts, lib/queue/autoFix.ts), and the limits mirror Settings › QC & auto-fix.
Run alone: uv run --with openpyxl python scripts/build-qc-history.py <out.xlsx>
(build-task-sheet.py also calls add_qc_history_sheet.)"""
import os
import sys
from openpyxl import Workbook, load_workbook
from openpyxl.comments import Comment
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter as L
from openpyxl.worksheet.datavalidation import DataValidation

FONT = 'Arial'
NAVY = '1F2A44'
BLUE = '4285F4'
N_ROWS = 300
FIRST = 4
thin = Side(style='thin', color='D9D9D9')
B = Border(left=thin, right=thin, top=thin, bottom=thin)
WRAP = Alignment(wrap_text=True, vertical='top')
CENTER = Alignment(horizontal='center', vertical='center', wrap_text=True)

# The limits, as in Settings › QC & auto-fix (defaults). The formulas read these cells.
LIMITS = [('Số lần tối đa / ảnh-video', 5), ('Cùng nhóm lỗi → đổi cách', 3), ('Flow từ chối → đổi cách', 2), ('Ngân sách tự sửa / video (credit)', 30)]

# The app's fault codes (lib/social/clipQcTypes.ts QC_KINDS + FRAME_QC_KINDS, lib/queue/autoFix.ts signals).
GROUPS = [
    ('product_changed', 'sản phẩm biến đổi: chữ, số, patch, màu'),
    ('extra_hands', 'thêm tay'),
    ('hand_deformed', 'tay biến dạng'),
    ('fabric_glitch', 'lỗi vải / chất liệu'),
    ('object_appeared', 'đồ vật xuất hiện / biến mất'),
    ('added_text', 'thêm chữ / logo'),
    ('camera_mismatch', 'máy quay khác video gốc'),
    ('ending_wrong', 'kết thúc khác video gốc'),
    ('short_clip', 'clip ngắn hơn shot'),
    ('face_changed', 'mặt / người thay đổi'),
    ('motion_mismatch', 'không làm đúng động tác'),
    ('framing', 'khung hình khác gốc (quá gần / xa)'),
    ('proportions', 'tỉ lệ / form sản phẩm sai'),
    ('wrong_side', 'sai mặt sản phẩm'),
    ('design_wrong', 'sai chi tiết thiết kế'),
    ('material_wrong', 'sai cách làm chữ (thêu / in)'),
    ('hands_or_set', 'tay, bối cảnh, ánh sáng khác gốc'),
    ('not_photographic', 'trông như ảnh vẽ'),
    ('character_wrong', 'không đúng nhân vật'),
    ('prompt_mismatch', 'ảnh khác lệnh vẽ'),
    ('speed', 'tốc độ sai (vòng 4)'),
    ('motion', 'chuyển động lệch video gốc (vòng 4)'),
    ('round', 'lệch khi xem cả video (vòng 2–3)'),
    ('refused', 'Flow từ chối'),
    ('failed', 'tạo thất bại'),
    ('other', 'khác'),
]
APPROACHES = [
    ('same', 'tạo lại y như cũ'),
    ('suggestion', 'dùng câu prompt QC gợi ý'),
    ('drop_end_frame', 'bỏ ảnh cuối'),
    ('redraw_frame', 'vẽ lại ảnh đầu + clip'),
    ('zoom_out', 'lùi khung (ảnh quá gần)'),
]
LISTS = {
    'kind': ['Ảnh đầu', 'Ảnh cuối', 'Video', 'Video ghép'],
    'round': ['1. Từng cái', '2. Tất cả ảnh', '3. Tất cả video', '4. Tốc độ', 'Video ghép'],
    'source': ['App tự sửa', 'Agent', 'Người'],
    'result': ['OK', 'Xem lại', 'Đỏ', 'Từ chối'],
    'group': [f'{c}' for c, _ in GROUPS],
    'approach': [f'{c}' for c, _ in APPROACHES],
}
# (header, width, list key or None, note)
COLS = [
    ('Mã việc', 10, None, 'Mã việc ở sheet Video Ads (vd. VID-002).'),
    ('Shot', 6, None, 'Số shot (1, 2, …). Video ghép: để trống.'),
    ('Loại', 10, 'kind', None),
    ('Vòng QC', 13, 'round', None),
    ('Lần tạo', 7, None, 'Lần thứ mấy ảnh/video này được tạo (1 = lần đầu). App: costs[shot].autoFix[].attempt.'),
    ('Thời điểm', 15, None, None),
    ('Nguồn', 11, 'source', 'App tự sửa (Settings › QC & auto-fix bật) / Agent / Người.'),
    ('Kết quả', 9, 'result', 'App QC: pass = OK, warn = Xem lại (người xem, không tự tạo lại), fail = Đỏ. Từ chối = Flow không tạo.'),
    ('Lỗi thấy được', 32, None, 'Mô tả cụ thể, kèm thời điểm trong clip nếu có.'),
    ('Nhóm lỗi', 16, 'group', 'Mã lỗi của app (xem bảng mã bên phải). Dùng để đếm lỗi lặp lại.'),
    ('Nguyên nhân', 28, None, 'Vì sao bị lỗi (ảnh cuối, câu mô tả, model…).'),
    ('Cách sửa', 14, 'approach', 'Mã cách sửa của app (bảng mã bên phải). App: costs[shot].autoFix[].approach.'),
    ('Ghi chú cho lần sau', 28, None, 'Thay đổi cụ thể cho lần tạo tiếp theo. Không lặp cách đã thất bại.'),
    ('Link ảnh / video', 24, None, None),
    ('Credits', 8, None, 'Chi phí lần tạo này (Flow từ chối = 0, được hoàn).'),
    ('Cùng nhóm lỗi', 9, None, 'Tự tính: số lần Đỏ/Từ chối cùng nhóm lỗi của ảnh/video này tới dòng này.'),
    ('Việc tiếp theo', 20, None, 'Tự tính từ Kết quả, Lần tạo, Cùng nhóm lỗi và các giới hạn bên phải.'),
]
NCOL = len(COLS)
LIM_COL = NCOL + 2          # limits block: label, value
CODE_COL = NCOL + 5         # code tables: code, meaning

EXAMPLES = [
    ['VID-002', 3, 'Video', '4. Tốc độ', 1, '26/10/2026', 'Agent', 'Đỏ', 'Chạy nhanh 1,9x, lệch hẳn các shot 1,0x bên cạnh', 'speed',
     'Khoảng cắt tay cũ còn trong prompt ("Only seconds 2.0–4.7")', 'same', 'Bản mới tự về cửa sổ mặc định', '', 2.722],
    ['VID-002', 3, 'Video', '4. Tốc độ', 2, '26/10/2026', 'Agent', 'OK', 'Tốc độ 1,00x', '', '', '', '', '', 2.722],
    ['VID-002', 12, 'Video', '1. Từng cái', 1, '26/10/2026', 'Agent', 'Đỏ', 'Nửa sau: gói snack thành gói Welch\'s có nhãn; chân trần bỗng có tất trắng', 'object_appeared',
     'Ảnh cuối có tất trắng; mô tả chuyển động không giữ gói snack', 'drop_end_frame', 'Thêm câu "same pink-purple pouch, no brand name, bare feet"', '', 2.722],
    ['VID-002', 12, 'Video', '1. Từng cái', 2, '26/10/2026', 'Agent', 'OK', 'Gói snack giữ nguyên, chân trần suốt clip', '', '', '', '', '', 2.722],
    ['VID-002', 8, 'Video', '1. Từng cái', 4, '26/10/2026', 'Agent', 'Từ chối', 'Flow: "prominent people"', 'refused',
     'Ảnh cuối có tên cầu thủ sau lưng áo', 'drop_end_frame', '', '', 0],
    ['VID-002', 8, 'Video', '1. Từng cái', 5, '26/10/2026', 'Agent', 'Từ chối', 'Flow: "prominent people" dù đã bỏ ảnh cuối', 'refused',
     'Có thể do câu "quay lưng để lộ tên và số"', '', 'Viết lại chuyển động: không quay lưng, không nhắc tên/số', '', 0],
]


def add_qc_history_sheet(wb, title='Lịch sử QC'):
    """(Re)creates the history tab as the workbook's last sheet."""
    if title in wb.sheetnames:
        del wb[title]
    ws = wb.create_sheet(title)
    ws.sheet_view.showGridLines = False

    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=NCOL)
    c = ws.cell(row=1, column=1, value='LỊCH SỬ QC – mỗi lần QC một ảnh / một video = một dòng')
    c.font = Font(name=FONT, size=14, bold=True, color=NAVY)
    c.alignment = Alignment(vertical='center')
    ws.row_dimensions[1].height = 28
    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=NCOL)
    c = ws.cell(row=2, column=1, value=(
        'Lịch sử gốc nằm trong app (GET /api/runs/{id}: segments[].qc/frameQc, costs[].autoFix, run.qcRounds); tab này là bản chép để người đọc. '
        'Ghi dòng mới TRƯỚC khi tạo lại; trước khi tạo lại đọc mọi dòng cùng Mã việc + Shot + Loại. '
        'Các dòng VID-002 là lịch sử thật của video mẫu, để tham khảo cách ghi.'))
    c.font = Font(name=FONT, size=9, italic=True, color='555555')
    c.alignment = Alignment(wrap_text=True, vertical='center')
    ws.row_dimensions[2].height = 30

    for i, (head, width, _, note) in enumerate(COLS, start=1):
        h = ws.cell(row=3, column=i, value=head)
        h.font = Font(name=FONT, size=10, bold=True, color='FFFFFF')
        h.fill = PatternFill('solid', fgColor=BLUE)
        h.alignment = CENTER
        h.border = B
        ws.column_dimensions[L(i)].width = width
        if note:
            h.comment = Comment(note, 'Creative-tool')
    ws.row_dimensions[3].height = 30

    # Limits block (mirrors Settings › QC & auto-fix).
    lab, val = LIM_COL, LIM_COL + 1
    ws.column_dimensions[L(NCOL + 1)].width = 3
    ws.column_dimensions[L(lab)].width = 30
    ws.column_dimensions[L(val)].width = 8
    hc = ws.cell(row=3, column=lab, value='Giới hạn (khớp Settings › QC & auto-fix)')
    ws.merge_cells(start_row=3, start_column=lab, end_row=3, end_column=val)
    hc.font = Font(name=FONT, size=10, bold=True, color='FFFFFF'); hc.fill = PatternFill('solid', fgColor=NAVY); hc.alignment = CENTER
    for n, (text, v) in enumerate(LIMITS):
        a = ws.cell(row=FIRST + n, column=lab, value=text); a.font = Font(name=FONT, size=10); a.border = B
        b = ws.cell(row=FIRST + n, column=val, value=v); b.font = Font(name=FONT, size=10, bold=True, color='0000FF'); b.border = B
        b.fill = PatternFill('solid', fgColor='FFF7CC'); b.alignment = CENTER
    MAX, SAME, REFUSE = (f'${L(val)}${FIRST + i}' for i in range(3))

    # Code tables (also the dropdown sources).
    code, mean = CODE_COL, CODE_COL + 1
    ws.column_dimensions[L(CODE_COL - 1)].width = 3
    ws.column_dimensions[L(code)].width = 17
    ws.column_dimensions[L(mean)].width = 34
    ranges = {}
    r = 3
    for title_, rows, key in (('Mã nhóm lỗi', GROUPS, 'group'), ('Mã cách sửa', APPROACHES, 'approach')):
        t = ws.cell(row=r, column=code, value=title_)
        ws.merge_cells(start_row=r, start_column=code, end_row=r, end_column=mean)
        t.font = Font(name=FONT, size=10, bold=True, color='FFFFFF'); t.fill = PatternFill('solid', fgColor=NAVY); t.alignment = CENTER
        top = r + 1
        for k, (cd, meaning) in enumerate(rows):
            a = ws.cell(row=top + k, column=code, value=cd); a.font = Font(name='Consolas', size=9); a.border = B
            m = ws.cell(row=top + k, column=mean, value=meaning); m.font = Font(name=FONT, size=9); m.border = B
        ranges[key] = f'${L(code)}${top}:${L(code)}${top + len(rows) - 1}'
        r = top + len(rows) + 1

    # A Mã việc, B Shot, C Loại, E Lần tạo, H Kết quả, J Nhóm lỗi, P Cùng nhóm lỗi, Q Việc tiếp theo
    for r in range(FIRST, FIRST + N_ROWS):
        ex = EXAMPLES[r - FIRST] if r - FIRST < len(EXAMPLES) else None
        for i in range(1, NCOL + 1):
            cell = ws.cell(row=r, column=i)
            cell.border = B
            cell.font = Font(name=FONT, size=10)
            cell.alignment = WRAP if i in (9, 11, 13, 14) else Alignment(horizontal='center', vertical='top', wrap_text=True)
            if ex and i <= len(ex) and ex[i - 1] not in ('', None):
                cell.value = ex[i - 1]
        ws.cell(row=r, column=15).number_format = '0.000'
        ws.cell(row=r, column=16).value = (
            f'=IF(OR(A{r}="",H{r}="OK",H{r}="Xem lại",J{r}=""),"",COUNTIFS($A${FIRST}:A{r},A{r},$B${FIRST}:B{r},B{r},'
            f'$C${FIRST}:C{r},C{r},$J${FIRST}:J{r},J{r},$H${FIRST}:H{r},"<>OK",$H${FIRST}:H{r},"<>Xem lại"))')
        ws.cell(row=r, column=17).value = (
            f'=IF(A{r}="","",IF(H{r}="OK","Xong",IF(H{r}="Xem lại","Người xem lại",IF(E{r}>={MAX},"Dừng – báo người giao việc",'
            f'IF(OR(N(P{r})>={SAME},AND(H{r}="Từ chối",N(P{r})>={REFUSE})),"Đổi cách rồi tạo lại","Tạo lại")))))')
        ws.cell(row=r, column=17).font = Font(name=FONT, size=10, bold=True)

    end = FIRST + N_ROWS - 1
    for col, key in ((3, 'kind'), (4, 'round'), (7, 'source'), (8, 'result')):
        dv = DataValidation(type='list', formula1='"' + ','.join(LISTS[key]) + '"', allow_blank=True)
        ws.add_data_validation(dv)
        dv.add(f'{L(col)}{FIRST}:{L(col)}{end}')
    for col, key in ((10, 'group'), (12, 'approach')):
        dv = DataValidation(type='list', formula1=ranges[key], allow_blank=True)
        ws.add_data_validation(dv)
        dv.add(f'{L(col)}{FIRST}:{L(col)}{end}')

    h = f'H{FIRST}:H{end}'
    ws.conditional_formatting.add(h, FormulaRule(formula=[f'H{FIRST}="OK"'], fill=PatternFill('solid', fgColor='D7F0DD'), font=Font(name=FONT, color='047857', bold=True)))
    ws.conditional_formatting.add(h, FormulaRule(formula=[f'H{FIRST}="Đỏ"'], fill=PatternFill('solid', fgColor='FBD5DA'), font=Font(name=FONT, color='BE123C', bold=True)))
    ws.conditional_formatting.add(h, FormulaRule(formula=[f'H{FIRST}="Từ chối"'], fill=PatternFill('solid', fgColor='FFE7B3'), font=Font(name=FONT, color='92400E', bold=True)))
    ws.conditional_formatting.add(h, FormulaRule(formula=[f'H{FIRST}="Xem lại"'], fill=PatternFill('solid', fgColor='FFF7CC'), font=Font(name=FONT, color='92400E')))
    q = f'Q{FIRST}:Q{end}'
    ws.conditional_formatting.add(q, FormulaRule(formula=[f'LEFT(Q{FIRST},4)="Dừng"'], fill=PatternFill('solid', fgColor='FBD5DA')))
    ws.conditional_formatting.add(q, FormulaRule(formula=[f'LEFT(Q{FIRST},4)="Đổi "'], fill=PatternFill('solid', fgColor='FFE7B3')))
    ws.conditional_formatting.add(q, FormulaRule(formula=[f'Q{FIRST}="Xong"'], fill=PatternFill('solid', fgColor='D7F0DD')))
    ws.freeze_panes = f'A{FIRST}'
    ws.auto_filter.ref = f'A3:{L(NCOL)}{end}'
    return ws


if __name__ == '__main__':
    OUT = sys.argv[1]
    wb = load_workbook(OUT) if os.path.exists(OUT) else Workbook()
    if not os.path.exists(OUT):
        wb.remove(wb.active)
    add_qc_history_sheet(wb)
    wb.calculation.fullCalcOnLoad = True
    wb.save(OUT)
    print('saved', OUT)
