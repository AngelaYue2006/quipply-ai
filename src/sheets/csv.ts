/** CSV read/write that keeps a file's own style (delimiter, line ending, BOM, final newline) when saving. */

export type CsvDialect = { delimiter: ',' | ';' | '\t'; newline: '\r\n' | '\n'; bom: boolean; finalNewline: boolean };
export type ParsedCsv = { rows: string[][]; dialect: CsvDialect };

export class CsvEncodingError extends Error {}

/** Pick the delimiter that appears most on the first line, outside quotes. */
function detectDelimiter(text: string): CsvDialect['delimiter'] {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch as keyof typeof counts]++;
  }
  const best = (Object.entries(counts) as [CsvDialect['delimiter'], number][]).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : ',';
}

export function decodeCsv(bytes: Uint8Array): { text: string; bom: boolean } {
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bom ? bytes.subarray(3) : bytes), bom };
  } catch {
    throw new CsvEncodingError('This CSV is not UTF-8, so saving could garble characters. In Excel, save it as "CSV UTF-8" and connect it again.');
  }
}

export function parseCsv(bytes: Uint8Array): ParsedCsv {
  const { text, bom } = decodeCsv(bytes);
  const delimiter = detectDelimiter(text);
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (ch === '"') quoted = false;
      else field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (ch === '\r' && text[i + 1] === '\n') i++;
    } else field += ch;
    i++;
  }
  const finalNewline = /\r?\n$/.test(text);
  if (field !== '' || row.length > 0 || (!finalNewline && text.length > 0)) {
    row.push(field);
    rows.push(row);
  }
  return { rows, dialect: { delimiter, newline, bom, finalNewline } };
}

function quote(field: string, d: CsvDialect['delimiter']): string {
  return field.includes('"') || field.includes(d) || field.includes('\n') || field.includes('\r')
    ?`"${field.replace(/"/g, '""')}"`
    : field;
}

export function serializeCsv(rows: string[][], dialect: CsvDialect): Uint8Array {
  const body = rows.map((r) => r.map((f) => quote(f, dialect.delimiter)).join(dialect.delimiter)).join(dialect.newline);
  const text = body + (dialect.finalNewline && rows.length ? dialect.newline : '');
  const encoded = new TextEncoder().encode(text);
  if (!dialect.bom) return encoded;
  const out = new Uint8Array(encoded.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(encoded, 3);
  return out;
}
