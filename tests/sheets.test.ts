import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { parseCsv, serializeCsv } from '../src/sheets/csv';
import { cellText, textToValue } from '../src/sheets/xlsx';
import { connectSheet, readSheet, saveSheet, uploadSheet } from '../src/sheets/service';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { TEST_TOKEN, testConfig, testDb } from './helpers';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'quipply-sheets-'));
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

/** A tracker workbook for clearly fake companies: header styling, a number, a date, a formula. */
async function trackerXlsx(dir: string, withFormula = true): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Tracker');
  ws.addRow(['Company', 'Role', 'Status', 'Applied', 'Pay']);
  ws.getRow(1).font = { bold: true };
  ws.addRow(['Example Test Co', 'Intern', 'Applied', new Date(Date.UTC(2026, 10, 1)), 25]);
  ws.addRow(['Fake Widgets Inc', 'SWE Intern', 'Interested', new Date(Date.UTC(2026, 10, 5)), 30]);
  if (withFormula) ws.addRow(['Total', '', '', '', { formula: 'SUM(E2:E3)', result: 55 }]);
  wb.addWorksheet('Notes').addRow(['just notes']);
  const file = path.join(dir, 'tracker.xlsx');
  await wb.xlsx.writeFile(file);
  return file;
}

async function reopen(file: string) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  return wb.getWorksheet('Tracker')!;
}

describe('csv', () => {
  it('parses quotes, escaped quotes and newlines inside fields, and round-trips byte for byte', () => {
    const text = 'Company,Notes\r\n"Example, Test Co","said ""hi""\r\nthen left"\r\nFake Inc,\r\n';
    const parsed = parseCsv(enc(text));
    expect(parsed.rows).toEqual([['Company', 'Notes'], ['Example, Test Co', 'said "hi"\r\nthen left'], ['Fake Inc', '']]);
    expect(parsed.dialect).toEqual({ delimiter: ',', newline: '\r\n', bom: false, finalNewline: true });
    expect(dec(serializeCsv(parsed.rows, parsed.dialect))).toBe(text);
  });

  it('keeps a semicolon delimiter, a BOM and a missing final newline', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...enc('a;b\n1;2')]);
    const parsed = parseCsv(bytes);
    expect(parsed.rows).toEqual([['a', 'b'], ['1', '2']]);
    expect(parsed.dialect).toMatchObject({ delimiter: ';', bom: true, finalNewline: false, newline: '\n' });
    expect(Array.from(serializeCsv(parsed.rows, parsed.dialect))).toEqual(Array.from(bytes));
  });

  it('refuses a file that is not UTF-8', async () => {
    const dir = tmp();
    const file = path.join(dir, 'latin1.csv');
    writeFileSync(file, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])); // "café" in Windows-1252
    const db = testDb();
    const s = connectSheet(db, { path: file });
    await expect(readSheet(db, s.id)).rejects.toThrow(/not UTF-8/);
  });

  it('saves edits, deletes and new rows, and leaves short untouched rows short', async () => {
    const dir = tmp();
    const file = path.join(dir, 'list.csv');
    writeFileSync(file, 'Company,Role,Status\nExample Test Co,Intern\nFake Widgets Inc,SWE,Applied\n');
    const db = testDb();
    const s = connectSheet(db, { path: `"${file}"` });
    const g = await readSheet(db, s.id);
    expect(g.rows[1]).toEqual(['Example Test Co', 'Intern', '']);
    await saveSheet(db, dir, s.id, {
      version: g.version,
      sheet: '',
      rows: [
        { src: 0, cells: g.rows[0]! },
        { src: 1, cells: g.rows[1]! },
        { src: null, cells: ['New Fake LLC', 'Intern', 'Interested'] },
      ],
    });
    expect(readFileSync(file, 'utf8')).toBe('Company,Role,Status\nExample Test Co,Intern\nNew Fake LLC,Intern,Interested\n');
    expect(readdirSync(path.join(dir, 'sheet-backups', String(s.id)))).toHaveLength(1);
  });
});

describe('xlsx', () => {
  it('reads cells as text and locks formula cells', async () => {
    const dir = tmp();
    const db = testDb();
    const s = connectSheet(db, { path: await trackerXlsx(dir) });
    const g = await readSheet(db, s.id);
    expect(g.sheets).toEqual(['Tracker', 'Notes']);
    expect(g.sheet).toBe('Tracker');
    expect(g.rows[1]).toEqual(['Example Test Co', 'Intern', 'Applied', '2026-11-01', '25']);
    expect(g.rows[3]).toEqual(['Total', '', '', '', '55']);
    expect(g.locked).toEqual(['3,4']);
    expect(g.canDeleteRows).toBe(false);
    expect((await readSheet(db, s.id, 'Notes')).rows).toEqual([['just notes']]);
  });

  it('writes only changed cells, keeping types, formulas and styles', async () => {
    const dir = tmp();
    const db = testDb();
    const file = await trackerXlsx(dir);
    const s = connectSheet(db, { path: file });
    const g = await readSheet(db, s.id);
    const rows: { src: number | null; cells: string[] }[] = g.rows.map((cells, src) => ({ src, cells: [...cells] }));
    rows[1]!.cells[2] = 'Offer';
    rows[2]!.cells[3] = '2026-11-20';
    rows[2]!.cells[4] = '32';
    rows[3]!.cells[4] = '999'; // a locked formula cell: ignored
    rows.push({ src: null, cells: ['Another Fake Co', 'Intern', 'Interested', '', '00123'] });
    const after = await saveSheet(db, dir, s.id, { version: g.version, sheet: 'Tracker', rows });
    expect(after.rows[1]![2]).toBe('Offer');

    const ws = await reopen(file);
    expect(ws.getCell('C2').value).toBe('Offer');
    expect(ws.getCell('D2').value).toEqual(new Date(Date.UTC(2026, 10, 1)));
    expect(ws.getCell('D3').value).toEqual(new Date(Date.UTC(2026, 10, 20)));
    expect(ws.getCell('E3').value).toBe(32);
    expect((ws.getCell('E4').value as { formula: string }).formula).toBe('SUM(E2:E3)');
    expect(ws.getCell('A1').font?.bold).toBe(true);
    expect(ws.getCell('A5').value).toBe('Another Fake Co');
    expect(ws.getCell('E5').value).toBe('00123');
    expect(readdirSync(path.join(dir, 'sheet-backups', String(s.id)))).toHaveLength(1);
  });

  it('deletes rows when the sheet has no formulas, and refuses when it has them', async () => {
    const dir = tmp();
    const db = testDb();
    const plain = connectSheet(db, { path: await trackerXlsx(dir, false) });
    const g = await readSheet(db, plain.id);
    expect(g.canDeleteRows).toBe(true);
    await saveSheet(db, dir, plain.id, { version: g.version, sheet: 'Tracker', rows: [{ src: 0, cells: g.rows[0]! }, { src: 2, cells: g.rows[2]! }] });
    expect((await readSheet(db, plain.id)).rows.map((r) => r[0])).toEqual(['Company', 'Fake Widgets Inc']);

    const dir2 = tmp();
    const withF = connectSheet(db, { path: await trackerXlsx(dir2) });
    const g2 = await readSheet(db, withF.id);
    await expect(
      saveSheet(db, dir2, withF.id, { version: g2.version, sheet: 'Tracker', rows: g2.rows.filter((_, i) => i !== 1).map((cells, i) => ({ src: i === 0 ? 0 : i + 1, cells })) }),
    ).rejects.toThrow(/formulas/);
  });

  it('refuses to save over a file that changed on disk, or one open in Excel', async () => {
    const dir = tmp();
    const db = testDb();
    const file = await trackerXlsx(dir);
    const s = connectSheet(db, { path: file });
    const g = await readSheet(db, s.id);
    const rows = g.rows.map((cells, src) => ({ src, cells }));

    writeFileSync(path.join(dir, '~$tracker.xlsx'), '');
    await expect(saveSheet(db, dir, s.id, { version: g.version, sheet: 'Tracker', rows })).rejects.toThrow(/open in Excel/);

    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later);
    await expect(saveSheet(db, dir, s.id, { version: g.version, sheet: 'Tracker', rows })).rejects.toThrow(/changed on disk/);
    expect(existsSync(path.join(dir, 'sheet-backups'))).toBe(false);
  });

  it('turns edited text back into typed values', () => {
    expect(textToValue('42', 'x')).toBe(42);
    expect(textToValue('5551234567890123', null)).toBe('5551234567890123');
    expect(textToValue('true', false)).toBe(true);
    expect(textToValue('true', 'x')).toBe('true');
    expect(textToValue('', 'x')).toBeNull();
    expect(cellText({ richText: [{ text: 'a' }, { text: 'b' }] })).toBe('ab');
    expect(cellText(new Date(Date.UTC(2026, 0, 2, 9, 30)))).toBe('2026-01-02 09:30');
  });
});

describe('sheet routes', () => {
  it('connects, lists, reads, saves and uploads', async () => {
    const dir = tmp();
    const file = path.join(dir, 'list.csv');
    writeFileSync(file, 'a,b\n1,2\n');
    const db = testDb();
    const cfg = testConfig();
    const app = await buildApp({ db, cfg });
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };

    const bad = await app.inject({ method: 'POST', url: '/api/sheets/connect', headers, payload: { path: path.join(dir, 'x.xls') } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/\.xlsx or \.csv/);
    const rel = await app.inject({ method: 'POST', url: '/api/sheets/connect', headers, payload: { path: 'list.csv' } });
    expect(rel.statusCode).toBe(400);

    const ok = await app.inject({ method: 'POST', url: '/api/sheets/connect', headers, payload: { path: file } });
    expect(ok.statusCode).toBe(200);
    const id = ok.json().id as number;
    const again = await app.inject({ method: 'POST', url: '/api/sheets/connect', headers, payload: { path: file } });
    expect(again.json().id).toBe(id);
    expect((await app.inject({ method: 'GET', url: '/api/sheets', headers })).json().sheets).toHaveLength(1);

    const g = (await app.inject({ method: 'GET', url: `/api/sheets/${id}`, headers })).json();
    const put = await app.inject({ method: 'PUT', url: `/api/sheets/${id}`, headers, payload: { version: g.version, rows: [{ src: 0, cells: ['a', 'b'] }, { src: 1, cells: ['1', '3'] }] } });
    expect(put.statusCode).toBe(200);
    expect(readFileSync(file, 'utf8')).toBe('a,b\n1,3\n');
    const stale = await app.inject({ method: 'PUT', url: `/api/sheets/${id}`, headers, payload: { version: g.version, rows: [] } });
    expect(stale.statusCode).toBe(409);

    const copy = uploadSheet(db, cfg.dataDir, { filename: 'mine.csv', bytes: Buffer.from('x\n') });
    expect(copy.managed).toBe(true);
    expect(copy.path.startsWith(path.join(cfg.dataDir, 'sheets'))).toBe(true);

    expect((await app.inject({ method: 'DELETE', url: `/api/sheets/${id}`, headers })).statusCode).toBe(200);
    expect(existsSync(file)).toBe(true);
    await app.close();
  });
});
