import type { RawPage } from './cdp-raw';
import { planPath, aimPoint, type Box, type Point } from './human/pointer';
import { clamp, type Rng } from './human/rng';

/**
 * Press an application's Submit button after Playwright has disconnected (docs/research/anti-bot-detection.md §4.1
 * step 4): a human-like mouse path, a hover, then press and release, all as plain `Input.dispatchMouseEvent` calls on
 * a client that never enables Runtime. Used only by an approved dashboard submit or automatic mode, after every check
 * in src/apply/runs.ts `submitRun`. The caller has already checked the button (src/browser/safe-click.ts
 * submitButton) and scrolled it into view while attached.
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Runs in the page: is the topmost element at (x, y) the application form's submit button (or inside it)? */
const hitExpr = (p: Point, selector: string) =>
  `(() => { const hit = document.elementFromPoint(${p.x}, ${p.y}); const btn = document.querySelector(${JSON.stringify(selector)}); return Boolean(hit && btn && (hit === btn || btn.contains(hit))); })()`;

export async function pressSubmitRaw(raw: RawPage, opts: { from: Point | null; box: Box; selector: string; rng: Rng; speed: number }): Promise<void> {
  const { box, rng, speed } = opts;
  const wait = (ms: number) => (ms * speed >= 1 ? sleep(ms * speed) : Promise.resolve());
  const target = aimPoint(box, rng);
  if (!(await raw.evaluate<boolean>(hitExpr(target, opts.selector)))) throw new Error('Something covers the Submit button, so it was not pressed.');
  const from = opts.from ?? { x: target.x + rng.uniform(-200, 200), y: Math.max(5, target.y - rng.uniform(150, 400)) };
  await raw.mouse('mouseMoved', from.x, from.y);
  for (const s of planPath(from, target, Math.min(box.width, box.height), rng)) {
    await wait(s.dt);
    await raw.mouse('mouseMoved', s.x, s.y);
  }
  await wait(clamp(rng.logNormal(120, 0.4), 50, 450));
  if (!(await raw.evaluate<boolean>(hitExpr(target, opts.selector)))) throw new Error('The Submit button moved under the pointer, so it was not pressed.');
  await raw.mouse('mousePressed', target.x, target.y);
  await wait(clamp(rng.logNormal(90, 0.25), 45, 180));
  await raw.mouse('mouseReleased', target.x, target.y);
}

/**
 * Type a short value (an emailed code) with the Runtime-free client: the same timing plan as human typing, as
 * trusted key events. Shift isn't sent separately; each key carries its own character.
 */
export async function typeRaw(raw: RawPage, text: string, rng: Rng, speed: number, wpm = 85): Promise<void> {
  const { planTyping } = await import('./human/typing');
  const plan = planTyping(text, rng, { wpm });
  const t0 = performance.now();
  for (const e of plan.events) {
    const due = t0 + e.t * speed - performance.now();
    if (due >= 1) await sleep(due);
    if (e.type === 'insert') await raw.insertText(e.text);
    else if (e.key === 'Shift') continue;
    else if (e.type === 'down') await raw.key('keyDown', e.key === 'Space' ? ' ' : e.key, e.key === 'Backspace' ? undefined : e.key === 'Space' ? ' ' : e.key);
    else await raw.key('keyUp', e.key === 'Space' ? ' ' : e.key);
  }
}

/** The words a code step's own button may say. Anything else is never pressed. */
export const CODE_SUBMIT_TEXT = /^(submit|submit application|verify|verify code|confirm|continue)$/i;

/**
 * Runs in the page: find the button that sends the emailed code, mark it, and return its box. It must be inside the
 * code box's form, visible, enabled and saying one of CODE_SUBMIT_TEXT; of those, the first one after the code box
 * in page order (the step's own button, or the form's Submit when the code box sits above it). Null when none.
 */
export const MARK_CODE_SUBMIT = `(() => {
  const input = document.querySelector('[data-quipply-code-input="1"]');
  if (!input) return null;
  const scope = input.closest('form') || document;
  const re = ${CODE_SUBMIT_TEXT.toString()};
  const buttons = [...scope.querySelectorAll('button, input[type=submit]')].filter((b) => {
    const t = ((b.value || b.textContent) || '').replace(/\\s+/g, ' ').trim();
    const r = b.getBoundingClientRect();
    return re.test(t) && r.width > 0 && r.height > 0 && !b.disabled;
  });
  const after = buttons.filter((b) => input.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const btn = after[0];
  if (!btn) return null;
  btn.setAttribute('data-quipply-code-submit', '1');
  const r = btn.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
})()`;

/** Runs in the page: the box of the marked code input (null if gone). */
export const CODE_INPUT_BOX = `(() => { const i = document.querySelector('[data-quipply-code-input="1"]'); if (!i) return null; i.scrollIntoView({ block: 'center' }); const r = i.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`;
