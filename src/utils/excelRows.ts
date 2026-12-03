import ExcelJS from 'exceljs';

// Giữ đúng dạng dữ liệu mà importSerials đã dùng với thư viện xlsx cũ (sheet_to_json header:1, defval:'', cellDates):
// mỗi dòng là mảng giá trị ô, ô trống = '', ngày là Date theo giờ địa phương.
function cellValue(v: ExcelJS.CellValue): any {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    // ExcelJS trả ngày dưới dạng giờ UTC; xlsx cũ trả theo giờ địa phương, nên đổi lại cho parseExcelDate xử lý như trước
    return new Date(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate(), v.getUTCHours(), v.getUTCMinutes(), v.getUTCSeconds(), v.getUTCMilliseconds());
  }
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map(t => t.text).join('');
    if ('formula' in v || 'sharedFormula' in v) return cellValue((v as any).result);
    if ('error' in v) return String(v.error);
    if ('text' in v) return cellValue((v as any).text);
    return '';
  }
  return v;
}

/** Đọc sheet đầu tiên của file .xlsx thành mảng các dòng (dòng 1 = header). Ném lỗi nếu file không đọc được. */
export async function readFirstSheetRows(buffer: Buffer): Promise<any[][] | null> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  const sheet = workbook.worksheets[0];
  if (!sheet) return null;

  const colCount = sheet.columnCount;
  const rows: any[][] = [];
  for (let r = 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const values: any[] = [];
    for (let c = 1; c <= colCount; c++) values.push(cellValue(row.getCell(c).value));
    rows.push(values);
  }
  return rows;
}
