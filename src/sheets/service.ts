import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { spreadsheets } from '../db/schema';
import { MAX_EDIT_COLS, MAX_EDIT_ROWS, MAX_SHEET_BYTES, type SheetFormat, type SheetGrid, type SheetSave, type SheetSummary } from '../shared/sheets';
import { UserError } from '../profile/resumes';
import { CsvEncodingError, parseCsv, serializeCsv } from './csv';
import { applyEdits, loadWorkbook, pickWorksheet, readGrid, worksheetNames } from './xlsx';

/** Backups kept per sheet; older ones are removed after each save. */
const KEEP_BACKUPS = 10;

type Row = typeof spreadsheets.$inferSelect;

function formatOf(file: string): SheetFormat {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.csv') return 'csv';
  if (ext === '.xlsx') return 'xlsx';
  throw new UserError(ext === '.xls' || ext === '.xlsm' || ext === '.numbers' || ext === '.ods'
    ? `${ext} files aren't supported. Save it as .xlsx or .csv first.`
    : 'Only .csv and .xlsx files can be connected.');
}

const summary = (r: Row): SheetSummary => ({
  id: r.id,
  name: r.name,
  path: r.path,
  format: r.format,
  managed: r.managed,
  missing: !existsSync(r.path),
  connectedAt: r.createdAt,
  lastSavedAt: r.lastSavedAt,
});

function getRow(db: Db, id: number): Row {
  const row = db.select().from(spreadsheets).where(eq(spreadsheets.id, id)).get();
  if (!row) throw new UserError('Spreadsheet not found.', 404);
  return row;
}

/** A stamp that changes whenever the file is written by anything (Excel, a sync client, this app). */
function versionOf(file: string): string {
  const s = statSync(file);
  return `${Math.floor(s.mtimeMs)}-${s.size}`;
}

function readBytes(row: Row): Buffer {
  if (!existsSync(row.path)) throw new UserError(`The file is no longer at ${row.path}. It may have been moved or renamed.`, 404);
  const size = statSync(row.path).size;
  if (size > MAX_SHEET_BYTES) throw new UserError('This file is larger than 20 MB, too big to edit here.', 413);
  return readFileSync(row.path);
}

export function listSheets(db: Db): SheetSummary[] {
  return db.select().from(spreadsheets).orderBy(desc(spreadsheets.createdAt)).all().map(summary);
}

/** Connect a file on this computer by its path. Saving later writes back to that file. */
export function connectSheet(db: Db, input: { path: string; name?: string }): SheetSummary {
  // "Copy as path" in File Explorer wraps the path in quotes.
  const raw = input.path.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  if (!path.isAbsolute(raw)) throw new UserError('Use the full path to the file, for example C:\\Users\\you\\Documents\\tracker.xlsx.');
  const file = path.resolve(raw);
  const format = formatOf(file);
  if (!existsSync(file) || !statSync(file).isFile()) throw new UserError(`No file found at ${file}.`, 404);
  const existing = db.select().from(spreadsheets).where(eq(spreadsheets.path, file)).get();
  if (existing) return summary(existing);
  const row = db
    .insert(spreadsheets)
    .values({ name: input.name || path.basename(file), path: file, format, managed: false })
    .returning()
    .get();
  return summary(row);
}

/** Keep an uploaded copy in the data folder and connect it. */
export function uploadSheet(db: Db, dataDir: string, input: { filename: string; bytes: Buffer }): SheetSummary {
  const base = path.basename(input.filename).replace(/[^\w.\- ()]/g, '_') || 'sheet.csv';
  formatOf(base);
  if (input.bytes.length > MAX_SHEET_BYTES) throw new UserError('This file is larger than 20 MB, too big to edit here.', 413);
  const dir = path.join(dataDir, 'sheets');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${base}`);
  writeFileSync(file, input.bytes);
  const row = db
    .insert(spreadsheets)
    .values({ name: path.basename(input.filename), path: file, format: formatOf(file), managed: true })
    .returning()
    .get();
  return summary(row);
}

export async function readSheet(db: Db, id: number, sheet = ''): Promise<SheetGrid> {
  const row = getRow(db, id);
  const bytes = readBytes(row);
  const version = versionOf(row.path);
  const head = { id: row.id, name: row.name, format: row.format, version };
  if (row.format === 'csv') {
    let parsed;
    try {
      parsed = parseCsv(bytes);
    } catch (err) {
      if (err instanceof CsvEncodingError) throw new UserError(err.message, 422);
      throw err;
    }
    const width = Math.min(Math.max(0, ...parsed.rows.map((r) => r.length)), MAX_EDIT_COLS);
    const tooBig = parsed.rows.length > MAX_EDIT_ROWS || parsed.rows.some((r) => r.length > MAX_EDIT_COLS);
    const rows = parsed.rows.slice(0, MAX_EDIT_ROWS).map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''));
    return {
      ...head,
      sheet: '',
      sheets: [],
      rows,
      locked: [],
      canDeleteRows: true,
      readOnly: tooBig ? `Showing the first ${MAX_EDIT_ROWS} rows and ${MAX_EDIT_COLS} columns; files this large are read-only here.` : null,
    };
  }
  const wb = await loadWorkbook(bytes);
  const ws = pickWorksheet(wb, sheet);
  const grid = readGrid(ws);
  return {
    ...head,
    sheet: ws.name,
    sheets: worksheetNames(wb),
    rows: grid.rows,
    locked: grid.locked,
    canDeleteRows: !grid.hasFormulas,
    readOnly: grid.truncated ? `Showing the first ${MAX_EDIT_ROWS} rows and ${MAX_EDIT_COLS} columns; sheets this large are read-only here.` : null,
  };
}

/** Excel keeps a "~$name" lock file next to a workbook while it's open. */
function openInExcel(file: string): boolean {
  const dir = path.dirname(file);
  const base = path.basename(file);
  return [`~$${base}`, `~$${base.slice(2)}`].some((n) => existsSync(path.join(dir, n)));
}

function backup(dataDir: string, row: Row, bytes: Buffer): void {
  const dir = path.join(dataDir, 'sheet-backups', String(row.id));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${Date.now()}-${path.basename(row.path)}`), bytes);
  const all = readdirSync(dir).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) rmSync(path.join(dir, old));
}

/** Write next to the file, then swap it in, so a crash never leaves a half-written spreadsheet. */
function writeAtomic(file: string, bytes: Uint8Array): void {
  const tmp = `${file}.quipply-tmp`;
  try {
    writeFileSync(tmp, bytes);
    renameSync(tmp, file);
  } catch (err) {
    if (existsSync(tmp)) unlinkSync(tmp);
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      throw new UserError('The file is open in another program or is read-only. Close it (Excel locks files it has open) and save again.', 409);
    }
    throw err;
  }
}

/**
 * Save edits back to the file. Refuses if the file changed on disk since it was read, so edits made in Excel are
 * never overwritten. The previous file is backed up first.
 */
export async function saveSheet(db: Db, dataDir: string, id: number, save: SheetSave): Promise<SheetGrid> {
  const row = getRow(db, id);
  const bytes = readBytes(row);
  if (versionOf(row.path) !== save.version) throw new UserError('The file changed on disk since you opened it. Reload to see the new version (your unsaved edits will be lost).', 409);

  let out: Uint8Array;
  if (row.format === 'csv') {
    const parsed = parseCsv(bytes);
    if (parsed.rows.length > MAX_EDIT_ROWS || parsed.rows.some((r) => r.length > MAX_EDIT_COLS)) throw new UserError('This file is too large to edit here.', 413);
    const rows = save.rows.map((r) => {
      if (r.src !== null && r.src >= parsed.rows.length) throw new UserError('Rows are out of order; reload the sheet and try again.');
      // Keep each existing row's own length, so untouched short rows don't gain trailing commas.
      const min = r.src === null ? r.cells.length : (parsed.rows[r.src]?.length ?? 0);
      let n = r.cells.length;
      while (n > min && r.cells[n - 1] === '') n--;
      return r.cells.slice(0, n);
    });
    out = serializeCsv(rows, parsed.dialect);
  } else {
    if (openInExcel(row.path)) throw new UserError('The workbook is open in Excel. Close it there and save again.', 409);
    const wb = await loadWorkbook(bytes);
    const ws = pickWorksheet(wb, save.sheet);
    const before = readGrid(ws);
    if (before.truncated) throw new UserError('This sheet is too large to edit here.', 413);
    applyEdits(ws, before, save);
    out = new Uint8Array(await wb.xlsx.writeBuffer());
  }

  backup(dataDir, row, bytes);
  writeAtomic(row.path, out);
  db.update(spreadsheets).set({ lastSavedAt: Date.now() }).where(eq(spreadsheets.id, id)).run();
  return readSheet(db, id, save.sheet);
}

/** Forget a sheet. The file itself is never deleted. */
export function disconnectSheet(db: Db, id: number): void {
  getRow(db, id);
  db.delete(spreadsheets).where(eq(spreadsheets.id, id)).run();
}

export function sheetFile(db: Db, id: number): { path: string; name: string; format: SheetFormat } {
  const row = getRow(db, id);
  if (!existsSync(row.path)) throw new UserError('The file is no longer there.', 404);
  return { path: row.path, name: row.name, format: row.format };
}
