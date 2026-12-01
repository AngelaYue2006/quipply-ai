import type { Page } from 'playwright';
import type { FieldResult } from '../shared/apply';
import { pageIdFor } from './greenhouse-fill';

/**
 * The strict read-back before any submit the app makes (dashboard approval or automatic): every field the run
 * filled must still show what was read back after filling. Anything missing, changed or unreadable stops the
 * submit, and the window is handed to you.
 */

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

type Shown = { found: boolean; kind: 'text' | 'select' | 'file' | 'combo' | 'choice' | 'unknown'; values: string[] };

/** Runs in the page: what the field shows now, found by the agent's tag, the Greenhouse id or the input name. */
function readShown(args: { key: string; id: string }): Shown {
  const { key, id } = args;
  const tagged: Element[] = [...document.querySelectorAll(`[data-quipply-key="${CSS.escape(key)}"]`)];
  const single: Element | null = document.getElementById(id) ?? document.querySelector(`[name="${CSS.escape(key)}"]`);
  const els: Element[] = tagged.length ? tagged : single ? [single] : [];
  if (!els.length) {
    // Greenhouse replaces the file input after an upload; the filler marks its wrapper to find the file name.
    const name = document.querySelector(`[data-quipply="quipply-${CSS.escape(key)}"] .file-upload__filename`)?.textContent?.trim();
    return name ? { found: true, kind: 'file', values: [name] } : { found: false, kind: 'unknown', values: [] };
  }
  const labelOf = (el: Element) => {
    const l = el.closest('label') ?? (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
    return ((l?.textContent ?? el.getAttribute('aria-label') ?? (el as HTMLInputElement).value) || '').replace(/\s+/g, ' ').trim();
  };
  const first = els[0]!;
  if (first instanceof HTMLInputElement && (first.type === 'radio' || first.type === 'checkbox')) {
    return { found: true, kind: 'choice', values: els.filter((e) => (e as HTMLInputElement).checked).map(labelOf) };
  }
  if (first instanceof HTMLSelectElement) return { found: true, kind: 'select', values: [...first.selectedOptions].map((o) => (o.textContent ?? '').trim()) };
  if (first instanceof HTMLInputElement && first.type === 'file') {
    const box = first.closest('.file-upload, [class*="upload"], fieldset, div');
    const shown = first.files?.[0]?.name ?? box?.querySelector('.file-upload__filename')?.textContent?.trim() ?? '';
    return { found: true, kind: 'file', values: shown ? [shown] : [] };
  }
  if (first.getAttribute('role') === 'combobox') {
    const box = first.closest('.select__container') ?? first.closest('.select-shell') ?? first.parentElement?.parentElement?.parentElement;
    const multi = box ? [...box.querySelectorAll('.select__multi-value__label')].map((e) => (e.textContent ?? '').trim()) : [];
    const single = box?.querySelector('.select__single-value')?.textContent?.trim();
    // Typed comboboxes (Lever location) keep the value in the input itself.
    const own = (first as HTMLInputElement).value?.trim();
    return { found: true, kind: 'combo', values: multi.length ? multi : single ? [single] : own ? [own] : [] };
  }
  if (first instanceof HTMLInputElement || first instanceof HTMLTextAreaElement) return { found: true, kind: 'text', values: [first.value] };
  return { found: true, kind: 'unknown', values: [] };
}

export type Verification = { ok: boolean; problems: string[] };

/** Check every filled field against its read-back. Fields the run didn't fill aren't checked here. */
export async function verifyFilled(page: Page, fields: FieldResult[]): Promise<Verification> {
  const problems: string[] = [];
  for (const f of fields) {
    if (f.status !== 'filled' || f.readBack === null) continue;
    const shown = await page.evaluate(readShown, { key: f.key, id: pageIdFor(f.key) }).catch(() => null);
    if (!shown || !shown.found) {
      problems.push(`${f.label}: not found on the page`);
      continue;
    }
    const want = squash(f.readBack);
    let ok: boolean;
    if (shown.kind === 'choice') ok = want.split(',').map((w) => w.trim()).filter(Boolean).every((w) => shown.values.some((v) => squash(v).includes(w)));
    else if (shown.kind === 'unknown') ok = false;
    else ok = squash(shown.values.join(', ')) === want;
    if (!ok) problems.push(`${f.label}: shows "${shown.values.join(', ').slice(0, 40)}" instead of "${f.readBack.slice(0, 40)}"`);
  }
  return { ok: problems.length === 0, problems };
}
