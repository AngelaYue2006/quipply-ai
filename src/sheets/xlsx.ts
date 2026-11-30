import ExcelJS from 'exceljs';
import { MAX_EDIT_COLS, MAX_EDIT_ROWS, type SheetSave } from '../shared/sheets';
import { UserError } from '../profile/resumes';

export type XlsxGrid = { rows: string[][]; locked: string[]; hasFormulas: boolean; truncated: boolean };

const pad = (n: number) => String(n).padStart(2, '0');

/** Excel dates arrive as UTC Dates holding the wall-clock value shown in Excel. */
function dateText(d: Date): string {
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return d.getUTCHours() || d.getUTCMinutes() ? `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : day;
}

/** The text a person sees for a stored cell value. */
export function cellText(v: ExcelJS.CellValue | undefined): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return dateText(v);
  if ('richText' in v) return v.richText.map((t) => t.text).join('');
  if ('formula' in v || 'sharedFormula' in v) return cellText((v as { result?: ExcelJS.CellValue }).result ?? null);
  if ('hyperlink' in v) return typeof v.text === 'string' ? v.text : cellText(v.text as ExcelJS.CellValue);
  if ('error' in v) return String(v.error);
  return '';
}

/** Turn edited text back into a cell value, keeping numbers, dates and booleans typed. */
export function textToValue(text: string, prev: ExcelJS.CellValue | undefined): ExcelJS.CellValue {
  if (text === '') return null;
  // Plain numbers only: "00123" (a zip code) and long digit strings (IDs, phone numbers) stay text.
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(text)) return Number(text);
  if (prev instanceof Date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(text);
    if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)));
  }
  if (typeof prev === 'boolean' && /^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  return text;
}

export async function loadWorkbook(bytes: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  } catch {
    throw new UserError('Could not read this file as an Excel workbook (.xlsx).', 422);
  }
  return wb;
}

export function worksheetNames(wb: ExcelJS.Workbook): string[] {
  return wb.worksheets.map((w) => w.name);
}

export function pickWorksheet(wb: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  const ws = name ? wb.getWorksheet(name) : wb.worksheets[0];
  if (!ws) throw new UserError(name ? `No worksheet named "${name}".` : 'This workbook has no worksheets.', 404);
  return ws;
}

const isMergedSlave = (cell: ExcelJS.Cell) => cell.isMerged && cell.master.address !== cell.address;

/** The used area of a worksheet as text, plus the cells that must not be edited. */
export function readGrid(ws: ExcelJS.Worksheet): XlsxGrid {
  let maxRow = 0;
  let maxCol = 0;
  let hasFormulas = false;
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      if (cell.type === ExcelJS.ValueType.Formula) hasFormulas = true;
      if (cellText(cell.value) !== '' && !isMergedSlave(cell)) {
        maxRow = Math.max(maxRow, r);
        maxCol = Math.max(maxCol, c);
      }
    });
  });
  const truncated = maxRow > MAX_EDIT_ROWS || maxCol > MAX_EDIT_COLS;
  const nRows = Math.min(maxRow, MAX_EDIT_ROWS);
  const nCols = Math.min(maxCol, MAX_EDIT_COLS);
  const rows: string[][] = [];
  const locked: string[] = [];
  for (let r = 0; r < nRows; r++) {
    const row = ws.getRow(r + 1);
    const cells: string[] = [];
    for (let c = 0; c < nCols; c++) {
      const cell = row.getCell(c + 1);
      const slave = isMergedSlave(cell);
      cells.push(slave ? '' : cellText(cell.value));
      if (slave || cell.type === ExcelJS.ValueType.Formula) locked.push(`${r},${c}`);
    }
    rows.push(cells);
  }
  return { rows, locked, hasFormulas, truncated };
}

/**
 * Apply an edited grid to the worksheet in place. Only cells whose text changed are written, so untouched cells keep
 * their type, formula and formatting. Rows can be edited, deleted, or added at the end.
 */
export function applyEdits(ws: ExcelJS.Worksheet, before: XlsxGrid, save: SheetSave): void {
  const locked = new Set(before.locked);
  const kept: number[] = [];
  let sawNew = false;
  for (const row of save.rows) {
    if (row.src === null) {
      sawNew = true;
      continue;
    }
    if (sawNew) throw new UserError('New rows can only go at the end of the sheet.');
    if (row.src >= before.rows.length || row.src <= (kept[kept.length - 1] ?? -1)) throw new UserError('Rows are out of order; reload the sheet and try again.');
    kept.push(row.src);
  }
  const keptSet = new Set(kept);
  const deleted = before.rows.map((_, i) => i).filter((i) => !keptSet.has(i));
  if (deleted.length && before.hasFormulas) throw new UserError('This sheet has formulas, and deleting rows would shift their references. Delete rows in Excel instead.');
  for (const i of [...deleted].reverse()) ws.spliceRows(i + 1, 1);

  const deletedBefore = (src: number) => deleted.filter((d) => d < src).length;
  let last = -1;
  for (const row of save.rows) {
    const pos = row.src === null ? last + 1 : row.src - deletedBefore(row.src);
    last = pos;
    const xRow = ws.getRow(pos + 1);
    row.cells.forEach((text, c) => {
      const orig = row.src === null ? '' : (before.rows[row.src]?.[c] ?? '');
      if (text === orig || (row.src !== null && locked.has(`${row.src},${c}`))) return;
      const cell = xRow.getCell(c + 1);
      cell.value = textToValue(text, cell.value);
    });
    xRow.commit();
  }
}
