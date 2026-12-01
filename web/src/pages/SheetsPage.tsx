import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api, ApiError, openBlob } from '../api';
import { Badge, Button, EmptyState, Input, Select, cx } from '../components/ui';
import { PageTitle } from '../components/PageTitle';
import { Icon } from '../components/Icon';
import { useToast } from '../components/toast';
import { timeAgo } from '../format';
import { navigate } from '../router';
import type { SheetGrid, SheetSummary } from '../../../src/shared/sheets';

type EditRow = { src: number | null; cells: string[] };

const ROW_H = 34;
const COL_W = 168;
const NUM_W = 56;

/** A, B, …, Z, AA, AB, … */
function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function ConnectPanel({ onConnected }: { onConnected: (s: SheetSummary) => void }) {
  const toast = useToast();
  const [file, setFile] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const connect = useMutation({
    mutationFn: () => api<SheetSummary>('/sheets/connect', { body: { path: file } }),
    onSuccess: (s) => { setFile(''); onConnected(s); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const upload = useMutation({
    mutationFn: (f: File) => {
      const form = new FormData();
      form.append('file', f);
      return api<SheetSummary>('/sheets/upload', { form });
    },
    onSuccess: (s) => onConnected(s),
    onError: (e) => toast((e as Error).message, 'error'),
    onSettled: () => { if (fileInput.current) fileInput.current.value = ''; },
  });
  return (
    <div className="sheet-connect">
      <form onSubmit={(e) => { e.preventDefault(); if (file.trim()) connect.mutate(); }}>
        <label htmlFor="sheet-path" className="text-xs font-medium text-slate-300">Connect a file on this computer</label>
        <div className="mt-1.5 flex gap-2">
          <Input id="sheet-path" value={file} onChange={(e) => setFile(e.target.value)} placeholder="C:\Users\you\Documents\tracker.xlsx" className="min-w-0 flex-1 text-xs" />
          <Button size="sm" variant="primary" type="submit" loading={connect.isPending} disabled={!file.trim()}>Connect</Button>
        </div>
        <p className="mt-1.5 text-[11px] text-slate-500">.xlsx or .csv. Saves write back to this file. In File Explorer, Shift + right-click the file and choose "Copy as path".</p>
      </form>
      <div className="mt-3 flex items-center gap-2">
        <input ref={fileInput} type="file" accept=".csv,.xlsx" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); }} />
        <Button size="sm" variant="ghost" loading={upload.isPending} onClick={() => fileInput.current?.click()}><Icon name="plus" size={14} /> Upload a copy instead</Button>
      </div>
    </div>
  );
}

function SheetEditor({ summary, onDisconnected }: { summary: SheetSummary; onDisconnected: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [sheet, setSheet] = useState('');
  const q = useQuery({
    queryKey: ['sheet', summary.id, sheet],
    queryFn: () => api<SheetGrid>(`/sheets/${summary.id}${sheet ? `?sheet=${encodeURIComponent(sheet)}` : ''}`),
    retry: false,
    refetchOnWindowFocus: false,
    // A reload must hand back a new object even if the file is unchanged, so unsaved edits are reset.
    structuralSharing: false,
  });
  const grid = q.data;
  const [rows, setRows] = useState<EditRow[]>([]);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!grid) return;
    setRows(grid.rows.map((cells, i) => ({ src: i, cells: [...cells] })));
    setWidth(Math.max(1, ...grid.rows.map((r) => r.length)));
  }, [grid]);

  const locked = useMemo(() => new Set(grid?.locked ?? []), [grid]);
  const changed = useMemo(() => {
    if (!grid) return 0;
    let n = grid.rows.length - rows.filter((r) => r.src !== null).length; // deleted rows
    for (const r of rows) {
      if (r.src === null) n += r.cells.some(Boolean) ? 1 : 0;
      else r.cells.forEach((v, c) => { if (v !== (grid.rows[r.src!]?.[c] ?? '')) n++; });
    }
    return n;
  }, [rows, grid]);
  const dirty = changed > 0 || rows.some((r) => r.src === null);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = useMutation({
    mutationFn: () => api<SheetGrid>(`/sheets/${summary.id}`, { method: 'PUT', body: { version: grid!.version, sheet: grid!.sheet, rows } }),
    onSuccess: (g) => {
      qc.setQueryData(['sheet', summary.id, sheet], g);
      qc.invalidateQueries({ queryKey: ['sheets'] });
      toast('Saved to the file. The previous version was backed up.', 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const disconnect = useMutation({
    mutationFn: () => api(`/sheets/${summary.id}`, { method: 'DELETE' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['sheets'] }); onDisconnected(); },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const confirmDiscard = () => !dirty || window.confirm('Discard your unsaved edits?');
  const setCell = (ri: number, c: number, v: string) =>
    setRows((rs) => rs.map((r, i) => (i === ri ? { ...r, cells: Array.from({ length: Math.max(width, r.cells.length) }, (_, k) => (k === c ? v : (r.cells[k] ?? ''))) } : r)));
  const addRow = () => setRows((rs) => [...rs, { src: null, cells: Array.from({ length: width }, () => '') }]);
  const addColumn = () => {
    setWidth((w) => w + 1);
    setRows((rs) => rs.map((r) => ({ ...r, cells: [...r.cells, ...Array.from({ length: Math.max(0, width + 1 - r.cells.length) }, () => '')] })));
  };
  const deleteRow = (ri: number) => setRows((rs) => rs.filter((_, i) => i !== ri));

  const scrollRef = useRef<HTMLDivElement>(null);
  const body = rows.slice(1);
  const virtual = useVirtualizer({ count: body.length, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_H, overscan: 12 });
  const readOnly = grid?.readOnly ?? null;
  const innerWidth = NUM_W + width * COL_W;

  const cell = (r: EditRow, ri: number, c: number, header = false) => {
    const isLocked = r.src !== null && locked.has(`${r.src},${c}`);
    const value = r.cells[c] ?? '';
    const isChanged = r.src === null ? value !== '' : value !== (grid?.rows[r.src]?.[c] ?? '');
    return (
      <input
        key={c}
        aria-label={`${colName(c)}${ri + 1}`}
        className={cx('sheet-cell', header && 'is-header', isLocked && 'is-locked', isChanged && 'is-changed')}
        style={{ width: COL_W }}
        value={value}
        readOnly={isLocked || Boolean(readOnly)}
        title={isLocked ? 'Formula or merged cell: edit it in Excel' : value}
        onChange={(e) => setCell(ri, c, e.target.value)}
      />
    );
  };
  const rowNum = (ri: number) => (
    <div className="sheet-num" style={{ width: NUM_W }}>
      <span>{ri + 1}</span>
      {grid?.canDeleteRows && !readOnly && (
        <button type="button" aria-label={`Delete row ${ri + 1}`} title="Delete row" onClick={() => deleteRow(ri)}><Icon name="trash" size={13} /></button>
      )}
    </div>
  );

  return (
    <section className="sheet-editor" aria-label={summary.name}>
      <header className="sheet-toolbar">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-base font-semibold text-slate-100">{summary.name}</h2>
            <Badge color="indigo">{summary.format.toUpperCase()}</Badge>
            {summary.managed && <Badge>uploaded copy</Badge>}
            {dirty && <Badge color="amber">{changed} unsaved change{changed === 1 ? '' : 's'}</Badge>}
          </div>
          <p className="truncate text-[11px] text-slate-500" title={summary.path}>{summary.path}{summary.lastSavedAt ? ` · saved ${timeAgo(summary.lastSavedAt)}` : ''}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {grid && grid.sheets.length > 1 && (
            <Select aria-label="Worksheet" value={grid.sheet} onChange={(e) => { if (confirmDiscard()) setSheet(e.target.value); }} className="h-8 text-xs">
              {grid.sheets.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          )}
          <Button size="sm" variant="ghost" disabled={!grid || Boolean(readOnly)} onClick={addRow}><Icon name="plus" size={14} /> Row</Button>
          <Button size="sm" variant="ghost" disabled={!grid || Boolean(readOnly)} onClick={addColumn}><Icon name="plus" size={14} /> Column</Button>
          <Button size="sm" variant="ghost" onClick={() => { if (confirmDiscard()) q.refetch(); }} title="Read the file again"><Icon name="refresh" size={14} /> Reload</Button>
          <Button size="sm" variant="ghost" onClick={() => openBlob(`/sheets/${summary.id}/download`, summary.name).catch((e) => toast((e as Error).message, 'error'))}>Download</Button>
          <Button size="sm" variant="ghost" onClick={() => { if (window.confirm(`Disconnect "${summary.name}"? The file itself stays where it is.`)) disconnect.mutate(); }}>Disconnect</Button>
          <Button size="sm" variant="primary" disabled={!dirty || Boolean(readOnly)} loading={save.isPending} onClick={() => save.mutate()}>Save to file</Button>
        </div>
      </header>

      {q.isLoading && <p className="p-5 text-sm text-slate-400">Reading the file…</p>}
      {q.isError && (
        <div className="m-5 rounded-md border border-red-900 bg-red-950/40 p-3 text-sm text-red-200">
          {(q.error as Error).message}
          {(q.error as ApiError).status === 404 && <p className="mt-1 text-xs text-red-300">Connect it again from its new location, then disconnect this one.</p>}
        </div>
      )}
      {readOnly && <p className="mx-5 mt-3 rounded-md border border-amber-900 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">{readOnly}</p>}
      {grid && !grid.canDeleteRows && !readOnly && <p className="mx-5 mt-3 text-[11px] text-slate-500">This sheet has formulas, so deleting rows is off here (references would shift). Formula cells are greyed out.</p>}

      {grid && (
        rows.length === 0 ? (
          <div className="p-5"><EmptyState title="This sheet is empty">Add a row to start.</EmptyState></div>
        ) : (
          <div ref={scrollRef} className="sheet-scroll">
            <div style={{ width: innerWidth, minWidth: '100%' }}>
              <div className="sheet-head">
                <div className="sheet-letters">
                  <div className="sheet-num" style={{ width: NUM_W }} />
                  {Array.from({ length: width }, (_, c) => <div key={c} className="sheet-letter" style={{ width: COL_W }}>{colName(c)}</div>)}
                </div>
                <div className="sheet-row">{rowNum(0)}{Array.from({ length: width }, (_, c) => cell(rows[0]!, 0, c, true))}</div>
              </div>
              <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
                {virtual.getVirtualItems().map((v) => {
                  const ri = v.index + 1;
                  const r = body[v.index]!;
                  return (
                    <div key={v.key} className={cx('sheet-row', r.src === null && 'is-new')} style={{ position: 'absolute', top: 0, transform: `translateY(${v.start}px)`, height: ROW_H }}>
                      {rowNum(ri)}
                      {Array.from({ length: width }, (_, c) => cell(r, ri, c))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )
      )}
    </section>
  );
}

/** Connect spreadsheets on this computer (.xlsx, .csv) and edit them here. Nothing leaves this computer. */
export function SheetsPage({ id }: { id?: number }) {
  const listQ = useQuery({ queryKey: ['sheets'], queryFn: () => api<{ sheets: SheetSummary[] }>('/sheets') });
  const qc = useQueryClient();
  const sheets = listQ.data?.sheets ?? [];
  const selected = sheets.find((s) => s.id === id) ?? (id === undefined ? sheets[0] : undefined);

  return (
    <div className="sheets-page">
      <aside className="sheets-list" aria-label="Connected spreadsheets">
        <div className="eyebrow">SPREADSHEETS</div>
        <PageTitle className="page-title text-[22px]" em="sheets">Your sheets</PageTitle>
        <p className="page-description text-xs">Open a tracker you already keep in Excel or CSV and edit it next to your job board. Files stay on this computer.</p>
        <ConnectPanel onConnected={(s) => { qc.invalidateQueries({ queryKey: ['sheets'] }); navigate(`/sheets/${s.id}`); }} />
        <ul className="mt-4 space-y-1">
          {sheets.map((s) => (
            <li key={s.id}>
              <a href={`#/sheets/${s.id}`} className={cx('sheet-link', selected?.id === s.id && 'is-active')} aria-current={selected?.id === s.id ? 'page' : undefined}>
                <Icon name="sheets" size={16} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium">{s.name}</span>
                  <span className="block truncate text-[10px] text-slate-500">{s.missing ? 'file missing' : s.format.toUpperCase()}{s.managed ? ' · copy' : ''}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      </aside>
      <div className="min-w-0 flex-1">
        {listQ.isLoading ? null : selected ? (
          <SheetEditor key={selected.id} summary={selected} onDisconnected={() => navigate('/sheets')} />
        ) : (
          <div className="p-8">
            <EmptyState title={id !== undefined ? 'That spreadsheet is not connected' : 'No spreadsheets yet'}>
              Connect an .xlsx or .csv file on the left. Saving writes back to the file, after keeping a backup of the previous version.
            </EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}
