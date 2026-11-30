import type { Page } from 'playwright';
import { FIELD_TYPES, type FieldType, type FormField } from '../shared/apply';

/**
 * The general applier's form reader (AG1): every visible control of the application form, read from the live
 * page, in the same `FormField` shape A1 reads from an ATS API, so the same answer ladder runs on it.
 *
 * Each field gets a stable key (the input's name, else its id, else its position) and the page's elements are
 * tagged with it (`data-quipply-key` on the controls, `data-quipply-box` on the question's box), so filling,
 * reading back and outlining for a takeover all find the same element again. Code finds the fields; the model
 * only ever refers to them by key.
 */

/**
 * Runs inside the page. A plain string, so the bundler can't add helpers to it. Returns raw fields.
 * Question boxes: fieldset, Lever's .application-question, ARIA groups and common form-row classes.
 */
const READ_FORM = String.raw`(() => {
  const root = document.querySelector('form#application-form') || document.querySelector('form') || document.body;
  const clean = (s) => (s || '').replace(/[✱*]+/g, ' ').replace(/\s+/g, ' ').trim();
  const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length) && getComputedStyle(e).visibility !== 'hidden';
  const textOf = (el) => {
    if (!el) return '';
    const c = el.cloneNode(true);
    c.querySelectorAll('input, select, textarea, option, script, style, button, ul, ol, .sr-only').forEach((n) => n.remove());
    // Join text nodes with spaces: "ethnicity as" + "Select all that apply" mustn't run together.
    const parts = [];
    const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) parts.push(walk.currentNode.nodeValue);
    return clean(parts.join(' '));
  };
  const BOX = 'fieldset, .application-question, [role="radiogroup"], [role="group"], .form-group, .form-field, .field, .question';
  // Most specific first: a legend or Lever's .application-label beats a wrapping <label> (which can hold helper text).
  const LABELISH = ['legend', '.application-label', '[class*="label" i]', 'label', 'h3, h4, p'];
  const skip = new Set(['hidden', 'submit', 'button', 'image', 'reset']);
  const controls = [...root.querySelectorAll('input, select, textarea')].filter((e) => {
    const t = (e.getAttribute('type') || '').toLowerCase();
    if (skip.has(t) || e.disabled) return false;
    if (t === 'file') return true; // upload inputs are usually hidden behind a styled button
    if (t === 'radio' || t === 'checkbox') return visible(e) || (e.labels && e.labels[0] && visible(e.labels[0]));
    return visible(e);
  });
  const groups = new Map();
  const order = [];
  controls.forEach((e, i) => {
    const t = (e.getAttribute('type') || '').toLowerCase();
    const name = e.getAttribute('name') || '';
    const groupKey = (t === 'radio' || t === 'checkbox') && name ? t + ':' + name : 'el:' + i;
    if (!groups.has(groupKey)) { groups.set(groupKey, []); order.push(groupKey); }
    groups.get(groupKey).push(e);
  });
  const used = new Map();
  const out = [];
  for (const gk of order) {
    const els = groups.get(gk);
    const first = els[0];
    const tag = first.tagName.toLowerCase();
    const t = (first.getAttribute('type') || '').toLowerCase();
    const name = first.getAttribute('name') || '';
    let box = first.parentElement;
    while (box && box !== root && !(box.matches(BOX) && els.every((x) => box.contains(x)))) box = box.parentElement;
    if (box === root || !box) box = null;
    // The question's own words: the box's label-like element that holds no control, else the control's label.
    let label = '';
    if (box) {
      for (const sel of LABELISH) {
        for (const cand of box.querySelectorAll(sel)) {
          if (cand.querySelector('input, select, textarea') && !(cand.tagName === 'LABEL' && els.length === 1)) continue;
          const txt = textOf(cand);
          if (txt) { label = txt; break; }
        }
        if (label) break;
      }
    }
    const by = first.getAttribute('aria-labelledby');
    if (!label && by) label = clean(by.split(/\s+/).map((id) => textOf(document.getElementById(id))).join(' '));
    if (!label && els.length === 1 && first.labels && first.labels[0]) label = textOf(first.labels[0]);
    if (!label) label = clean(first.getAttribute('aria-label') || first.getAttribute('placeholder') || name);
    const rawText = (box || first.parentElement || first).textContent || '';
    const required = els.some((x) => x.required || x.getAttribute('aria-required') === 'true') ||
      !!(box && box.querySelector('.required, [aria-required="true"]')) || /✱/.test(rawText.slice(0, 300));
    let type;
    let options = [];
    const optionText = (x) => textOf(x.labels && x.labels[0]) || textOf(x.closest('label')) || clean(x.getAttribute('aria-label') || x.value);
    if (tag === 'select') {
      type = first.multiple ? 'multiselect' : 'select';
      options = [...first.options].filter((o) => o.value !== '' && !/^select\b/i.test(clean(o.textContent))).map((o) => ({ label: clean(o.textContent), value: o.value }));
    } else if (t === 'radio') {
      type = 'radio';
      options = els.map((x) => ({ label: optionText(x), value: x.value }));
    } else if (t === 'checkbox') {
      type = els.length > 1 ? 'multiselect' : 'checkbox';
      options = els.map((x) => ({ label: optionText(x), value: x.value }));
    } else if (tag === 'textarea') type = 'textarea';
    else if (t === 'file') type = 'file';
    else if (t === 'email') type = 'email';
    else if (t === 'tel') type = 'tel';
    else if (t === 'url' || /^urls\[/.test(name)) type = 'url';
    else type = 'text';
    let key = name || first.id || 'field-' + out.length;
    const n = used.get(key) || 0;
    used.set(key, n + 1);
    if (n > 0) key = key + '#' + (n + 1);
    els.forEach((x) => x.setAttribute('data-quipply-key', key));
    if (box && !box.hasAttribute('data-quipply-box')) box.setAttribute('data-quipply-box', key);
    out.push({ key, label, type, required, options, demographic: /^(eeo\[|surveysResponses\[)/.test(name) });
  }
  return out;
})()`;

type RawField = { key: string; label: string; type: string; required: boolean; options: { label: string; value: string }[]; demographic: boolean };

/** Read the form's fields from the page and tag their elements with their keys. Safe to call again after changes. */
export async function readPageForm(page: Page): Promise<FormField[]> {
  const raw = (await page.evaluate(READ_FORM)) as RawField[];
  return raw
    .filter((f) => f.label || f.type === 'file')
    .map((f) => ({
      key: f.key,
      // Lever labels its "Other" link field with the company name; say what it is (as A1's reader does).
      label: /^urls\[(.+)\]$/.exec(f.key)?.[1]?.concat(' URL') ?? (f.label || 'File upload'),
      type: (FIELD_TYPES as readonly string[]).includes(f.type) ? (f.type as FieldType) : 'text',
      required: f.required,
      // Kept in page order (radio and checkbox options are found again by position), so never filtered.
      options: f.options.map((o) => ({ label: o.label || o.value, value: o.value })),
      section: f.demographic ? 'demographic' : 'main',
    }));
}

/** Every element of a field: one for a text box, one per choice for a radio or checkbox group. */
export const fieldLocator = (page: Page, key: string) => page.locator(`[data-quipply-key="${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`);

/**
 * The form's accessibility snapshot, as context for the model. It's taken before anything is filled, and typed
 * values and checked or selected marks are removed anyway, so none of your answers can reach the model.
 */
export async function formSnapshot(page: Page, maxChars = 8_000): Promise<string> {
  const form = page.locator('form#application-form, form').first();
  const target = (await form.count()) ? form : page.locator('body');
  const snap = await target.ariaSnapshot({ timeout: 10_000 }).catch(() => '');
  const clean = sanitizeSnapshot(snap);
  if (clean.length <= maxChars) return clean;
  const tail = Math.floor(maxChars / 4);
  return `${clean.slice(0, maxChars - tail)}\n  (… ${clean.length - maxChars} characters left out …)\n${clean.slice(-tail)}`;
}

/** Drop typed values (`- textbox "Name": value`) and state marks from an ARIA snapshot. */
export function sanitizeSnapshot(snap: string): string {
  return snap
    .split('\n')
    // Links' targets and dropdown options add tokens, not meaning (the fields asked about carry their options).
    .filter((l) => !/^\s*- \/url:/.test(l) && !/^\s*- option\b/.test(l))
    .map((l) => l.replace(/^(\s*- (?:textbox|searchbox|spinbutton|combobox)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*): .*$/, '$1'))
    .map((l) => l.replace(/ \[(?:checked|selected|pressed)(?:=[^\]]*)?\]/g, ''))
    .join('\n');
}
