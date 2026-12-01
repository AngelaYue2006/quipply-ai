import type { Locator, Page } from 'playwright';
import { createRng, clamp, type Rng } from './rng';
import { planTyping } from './typing';
import { aimPoint, planPath, type Box, type Point } from './pointer';

/**
 * Human-like input on a job site (docs/research/anti-bot-detection.md §4): curved mouse paths with a hover before a
 * press, wheel scrolling instead of instant jumps, keystrokes with real timing (rollover, Shift, pauses), a real
 * Ctrl+V paste for long text, and reading time before each question. Every typed field is read back and retyped
 * without typos if it doesn't match: correct data matters more than looking human.
 *
 * Never presses Enter (typing plans refuse newlines) and never clicks a submit button: callers check targets with
 * safeClick() first, and the one submit path lives in src/browser/submit.ts.
 */

export type HumanConfig = {
  /** Delay multiplier: 1 is real time, 0 skips every wait (tests). */
  speed?: number;
  /** Burst typing speed; default drawn once per run from U(80, 95). */
  wpm?: number;
  seed?: number;
  log?: (message: string) => void;
};

/** What a field holds, which decides typos (free text only) and pasting (long text, often URLs). */
export type FieldKind = 'data' | 'name' | 'url' | 'free';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The kind of a text field from its question and value: links may be pasted, free text may have corrected typos. */
export function fieldKind(label: string, type: string, value: string): FieldKind {
  if (type === 'textarea') return 'free';
  if (/^https?:\/\//i.test(value) || /\b(url|website|linkedin|github|portfolio|link)\b/i.test(label)) return 'url';
  if (/\bname\b/i.test(label)) return 'name';
  return 'data';
}

export class Human {
  readonly rng: Rng;
  readonly wpm: number;
  private readonly speed: number;
  private pos: Point | null = null;
  private readonly log: (m: string) => void;

  constructor(
    readonly page: Page,
    cfg: HumanConfig = {},
  ) {
    this.rng = createRng(cfg.seed);
    this.speed = cfg.speed ?? 1;
    this.wpm = clamp(cfg.wpm ?? this.rng.uniform(80, 95), 40, 110);
    this.log = cfg.log ?? (() => undefined);
  }

  /** Where the pointer is (null before the first move on this page). */
  get position(): Point | null {
    return this.pos;
  }

  /** The delay multiplier (1 real time, 0 for tests). */
  get delayScale(): number {
    return this.speed;
  }

  /** Wait `ms` (scaled by speed). */
  async wait(ms: number): Promise<void> {
    const scaled = ms * this.speed;
    if (scaled >= 1) await sleep(scaled);
  }

  /** Reading time before acting on a question: about 250 words a minute, clamped to [300, 2500] ms. */
  async read(text: string): Promise<void> {
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    await this.wait(clamp(240 * words, 300, 2500));
  }

  /** The pause between one field and the next. */
  async betweenFields(): Promise<void> {
    await this.wait(this.rng.logNormal(450, 0.4));
  }

  private async viewport(): Promise<{ w: number; h: number }> {
    return this.page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  }

  /** The first move on a page comes in from the top edge, as from the address bar, never from (0, 0). */
  private async start(): Promise<Point> {
    if (this.pos) return this.pos;
    const { w } = await this.viewport();
    this.pos = { x: w * this.rng.uniform(0.3, 0.7), y: this.rng.uniform(0, 10) };
    await this.page.mouse.move(this.pos.x, this.pos.y);
    return this.pos;
  }

  /** Move along a human path to `to`. */
  async moveTo(to: Point, targetSize = 40): Promise<void> {
    const from = await this.start();
    for (const s of planPath(from, to, targetSize, this.rng)) {
      await this.wait(s.dt);
      await this.page.mouse.move(s.x, s.y);
    }
    this.pos = to;
  }

  /** The element's box once wheel scrolling (which animates) has stopped moving it: real time, even in tests. */
  private async settled(locator: Locator, fallback: Box): Promise<Box> {
    let prev = (await locator.boundingBox()) ?? fallback;
    for (let i = 0; i < 30; i++) {
      await sleep(50);
      const cur = (await locator.boundingBox()) ?? prev;
      if (Math.abs(cur.y - prev.y) < 0.5 && Math.abs(cur.x - prev.x) < 0.5) return cur;
      prev = cur;
    }
    return prev;
  }

  /** Scroll with the wheel until the element sits in the middle band of the window (30–70% of its height). */
  async ensureInView(locator: Locator): Promise<Box> {
    await this.start();
    let box = await locator.boundingBox();
    if (!box) throw new Error('The element has no box on the page.');
    const { h } = await this.viewport();
    let notches = 0;
    let lastY = box.y;
    for (let burst = 0; burst < 12; burst++) {
      const mid = box.y + box.height / 2;
      if (mid >= h * 0.3 && mid <= h * 0.7) return box;
      // Near the top or bottom of the page the band may be unreachable; visible is good enough then.
      if (burst > 0 && box.y >= 0 && box.y + box.height <= h && Math.abs(box.y - lastY) < 1) return box;
      lastY = box.y;
      const dir = mid > h * 0.5 ? 1 : -1;
      const need = Math.ceil(Math.abs(mid - h * 0.5) / 100);
      const n = Math.min(need, this.rng.int(3, 8));
      for (let i = 0; i < n; i++) {
        await this.page.mouse.wheel(0, dir * 100);
        notches++;
        await this.wait(this.rng.uniform(25, 60));
      }
      if (this.rng.chance(0.15) && n === need) {
        await this.page.mouse.wheel(0, dir * 100);
        await this.wait(this.rng.uniform(40, 90));
        await this.page.mouse.wheel(0, -dir * 100);
      }
      await this.wait(this.rng.logNormal(500, 0.5));
      box = await this.settled(locator, box);
    }
    // Inside a scrolled container the page wheel may not reach it: fall back, and say so.
    if (box.y < 0 || box.y + box.height > h) {
      this.log(`wheel scrolling couldn't reach an element after ${notches} notches; scrolled it into view directly`);
      await locator.scrollIntoViewIfNeeded();
      box = (await locator.boundingBox()) ?? box;
    }
    return box;
  }

  /** True when the topmost element at the point is the target, inside it, or its label. */
  private async hits(locator: Locator, p: Point): Promise<boolean> {
    return locator.evaluate(
      (el, pt) => {
        const hit = document.elementFromPoint(pt.x, pt.y);
        if (!hit) return false;
        if (el === hit || el.contains(hit)) return true;
        const label = hit.closest('label');
        return Boolean(label && (label.contains(el) || (el.id && label.htmlFor === el.id)));
      },
      p,
    );
  }

  /**
   * A humanized click: scroll into view, move along a curve, hover, check that the point really hits the target,
   * then press and release. Call only after safeClick()'s checks (or for focusing a text field).
   */
  async click(locator: Locator, opts: { text?: boolean } = {}): Promise<void> {
    let box = await this.ensureInView(locator);
    let p = aimPoint(box, this.rng, opts.text);
    if (!(await this.hits(locator, p))) {
      // The aim may land on padding or a covering element: try the exact centre once.
      box = (await locator.boundingBox()) ?? box;
      p = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      if (!(await this.hits(locator, p))) throw new Error('Something covers the element, so it was not clicked.');
    }
    await this.moveTo(p, Math.min(box.width, box.height));
    await this.wait(clamp(this.rng.logNormal(120, 0.4), 50, 450));
    if (!(await this.hits(locator, p))) {
      // Menus re-render options on hover (react-select): find the element again and correct the aim once.
      const again = await locator.boundingBox();
      const q = again ? { x: again.x + again.width / 2, y: again.y + again.height / 2 } : null;
      if (!again || !q || !(await this.hits(locator, q))) throw new Error('The element moved under the pointer, so it was not clicked.');
      await this.moveTo(q, Math.min(again.width, again.height));
      await this.wait(clamp(this.rng.logNormal(80, 0.4), 40, 300));
      if (!(await this.hits(locator, q))) throw new Error('The element moved under the pointer, so it was not clicked.');
    }
    await this.page.mouse.down();
    await this.wait(clamp(this.rng.logNormal(90, 0.25), 45, 180));
    await this.page.mouse.up();
    await this.wait(this.rng.logNormal(150, 0.4));
  }

  /** Run a typing plan with its timing. */
  private async typeKeys(text: string, kind: FieldKind): Promise<void> {
    const plan = planTyping(text, this.rng, { wpm: this.wpm, typos: kind === 'free', thinking: kind === 'free' });
    const kb = this.page.keyboard;
    const t0 = performance.now();
    for (const e of plan.events) {
      const wait = t0 + e.t * this.speed - performance.now();
      if (wait >= 1) await sleep(wait);
      if (e.type === 'insert') await kb.insertText(e.text);
      else if (e.type === 'down') await kb.down(e.key);
      else await kb.up(e.key);
    }
  }

  private async chord(key: string): Promise<void> {
    const kb = this.page.keyboard;
    await kb.down('ControlOrMeta');
    await this.wait(this.rng.logNormal(70, 0.3));
    await kb.down(key);
    await this.wait(clamp(this.rng.logNormal(80, 0.25), 40, 160));
    await kb.up(key);
    await this.wait(this.rng.logNormal(40, 0.4));
    await kb.up('ControlOrMeta');
  }

  /** Clear the focused field the way a person does: select all, then Backspace. */
  async clearFocused(): Promise<void> {
    await this.chord('a');
    await this.wait(this.rng.logNormal(120, 0.3));
    const kb = this.page.keyboard;
    await kb.down('Backspace');
    await this.wait(clamp(this.rng.logNormal(80, 0.25), 40, 160));
    await kb.up('Backspace');
  }

  /** Move focus to the next field with Tab (only between adjacent text fields). */
  async tab(): Promise<void> {
    const kb = this.page.keyboard;
    await kb.down('Tab');
    await this.wait(clamp(this.rng.logNormal(90, 0.25), 45, 180));
    await kb.up('Tab');
  }

  /**
   * Paste text with a real Ctrl+V, then put back what the clipboard held. Only when the clipboard could be read
   * first (so it can be restored); returns false so the caller types instead.
   */
  private async paste(text: string): Promise<boolean> {
    const origin = new URL(this.page.url()).origin;
    try {
      await this.page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      const saved = await this.page.evaluate(() => navigator.clipboard.readText());
      await this.page.evaluate((t) => navigator.clipboard.writeText(t), text);
      await this.wait(this.rng.logNormal(400, 0.4));
      await this.chord('v');
      await this.page.evaluate((t) => navigator.clipboard.writeText(t), saved).catch(() => this.log('could not restore the clipboard after pasting'));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Type (or paste) `text` into a field: click to focus (unless it already has focus), wait as a person does before
   * typing, clear what's there, type, then read back. A mismatch is cleared and retyped without typos.
   */
  async typeInto(locator: Locator, text: string, kind: FieldKind, opts: { verify?: (shown: string) => boolean; focused?: boolean } = {}): Promise<string> {
    const verify = opts.verify ?? ((v: string) => v.trim() === text.trim());
    if (!opts.focused) await this.click(locator, { text: true });
    await this.wait(clamp(this.rng.logNormal(380, 0.35), 180, 1200));
    if ((await locator.inputValue().catch(() => '')) !== '') await this.clearFocused();
    const multiline = /[\r\n]/.test(text);
    const pasteIt = multiline || (kind === 'free' && text.length > 150) || (kind === 'url' && this.rng.chance(0.7));
    let pasted = pasteIt && (await this.paste(text));
    if (pasteIt && !pasted && multiline) throw new Error('Multi-line text needs a paste, and the clipboard is not available.');
    if (!pasted) await this.typeKeys(text, text.length > 150 ? 'free' : kind);
    let shown = await locator.inputValue();
    if (!verify(shown)) {
      this.log(`read back "${shown.slice(0, 40)}" instead of the intended value; retyping it`);
      await this.clearFocused();
      pasted = multiline && (await this.paste(text));
      if (!pasted) await this.typeKeys(text.replace(/[\r\n]+/g, ' '), 'data');
      shown = await locator.inputValue();
    }
    return shown;
  }

  /**
   * A native <select>: click it, type the first letters of the option, then Tab. All events are trusted. If the
   * value didn't land, falls back to selectOption (untrusted change events; logged). Returns the option shown.
   */
  async selectNative(locator: Locator, label: string, value: string): Promise<string> {
    await this.click(locator);
    await this.wait(this.rng.logNormal(500, 0.4));
    const prefix = label.replace(/[^\x20-\x7e]/g, '').slice(0, Math.min(label.length, 6));
    if (prefix && !/[\r\n]/.test(prefix)) await this.typeKeys(prefix, 'data');
    await this.wait(this.rng.logNormal(250, 0.3));
    await this.tab();
    const shown = await locator.evaluate((e) => [...(e as HTMLSelectElement).selectedOptions].map((o) => (o.textContent ?? '').trim()).join(', '));
    if (shown.trim().toLowerCase() === label.trim().toLowerCase()) return shown;
    this.log(`type-ahead picked "${shown}" instead of "${label}"; set it directly`);
    await locator.selectOption(value);
    return locator.evaluate((e) => [...(e as HTMLSelectElement).selectedOptions].map((o) => (o.textContent ?? '').trim()).join(', '));
  }

  /** Hover near a control before attaching a file (the file itself is set directly: no trusted way exists). */
  async hover(locator: Locator): Promise<void> {
    const box = await this.ensureInView(locator).catch(() => null);
    if (!box) return;
    await this.moveTo(aimPoint(box, this.rng), Math.min(box.width, box.height));
    await this.wait(clamp(this.rng.logNormal(120, 0.4), 50, 450));
  }

  /** A short look over the form before submitting: wheel up a little and back down. */
  async review(): Promise<void> {
    await this.start();
    const n = this.rng.int(2, 5);
    for (let i = 0; i < n; i++) {
      await this.page.mouse.wheel(0, -100);
      await this.wait(this.rng.uniform(25, 60));
    }
    await this.wait(this.rng.uniform(1500, 4000));
    for (let i = 0; i < n; i++) {
      await this.page.mouse.wheel(0, 100);
      await this.wait(this.rng.uniform(25, 60));
    }
    await this.wait(this.rng.uniform(1000, 3000));
  }
}
