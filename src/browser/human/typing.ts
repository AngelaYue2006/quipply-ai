import { clamp, type Rng } from './rng';

/**
 * Keystroke planning (docs/research/anti-bot-detection.md §3 and §4.4), pure and browser-free so it can be tested.
 * A field's text becomes a time-sorted list of key downs and ups:
 * - a stable speed per run (default 80–95 WPM burst, up to 110), log-normal gaps between key downs, scaled by
 *   QWERTY digraph effects (hand alternation is faster, same finger slower, the number row slower);
 * - key holds drawn separately from the gaps, so fast typing overlaps keys (rollover) like a real typist;
 * - Shift pressed before and released after shifted characters, held across consecutive capitals;
 * - pauses after words and punctuation, and thinking pauses in free text;
 * - optional typos (adjacent-key substitutions, noticed 0–3 characters later and corrected with Backspace),
 *   only for free text; the typed result always equals the intended text.
 * Enter and newlines are never planned: multi-line text is pasted, never typed.
 */

export type KeyEvent = { t: number; type: 'down' | 'up'; key: string } | { t: number; type: 'insert'; text: string };
export type TypingPlan = { events: KeyEvent[]; duration: number; typos: number };
export type TypingOptions = {
  /** Burst speed in words per minute (5 characters a word). */
  wpm: number;
  /** Plan adjacent-key typos with corrections (free text only). */
  typos?: boolean;
  /** Occasional longer pauses every 8–15 words (free text only). */
  thinking?: boolean;
};

export class UnsafeTypingError extends Error {}

const HAND_FINGER: Record<string, [hand: 'L' | 'R', finger: number]> = {};
const ROWS: [string, 'L' | 'R', number][] = [
  ['`1qaz', 'L', 0],
  ['2wsx', 'L', 1],
  ['3edc', 'L', 2],
  ['45rtfgvb', 'L', 3],
  ['67yuhjnm', 'R', 3],
  ['8ik,', 'R', 2],
  ['9ol.', 'R', 1],
  ["0-=p[]\\;'/", 'R', 0],
];
for (const [keys, hand, finger] of ROWS) for (const k of keys) HAND_FINGER[k] = [hand, finger];

const SHIFTED: Record<string, string> = {
  '~': '`', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/',
};
const NUMBER_ROW = new Set('`1234567890-='.split(''));

/** The unshifted key a character is typed with, and whether Shift is needed; null when it isn't on the keyboard. */
export function baseKey(ch: string): { base: string; shift: boolean } | null {
  if (ch === ' ') return { base: ' ', shift: false };
  if (/^[a-z0-9]$/.test(ch) || HAND_FINGER[ch]) return { base: ch, shift: false };
  if (/^[A-Z]$/.test(ch)) return { base: ch.toLowerCase(), shift: true };
  if (SHIFTED[ch]) return { base: SHIFTED[ch], shift: true };
  return null;
}

/** Digraph factor on the gap before `cur` (research §4.4). */
export function digraphFactor(prev: string | null, cur: string): number {
  const c = baseKey(cur);
  if (!c) return 1;
  let k = 1;
  const p = prev ? baseKey(prev) : null;
  if (p && p.base !== ' ' && c.base !== ' ') {
    const a = HAND_FINGER[p.base];
    const b = HAND_FINGER[c.base];
    if (a && b) {
      if (p.base === c.base) k = 0.95;
      else if (a[0] !== b[0]) k = 0.85;
      else if (a[1] === b[1]) k = 1.35;
      else k = 1.1;
    }
  }
  if (NUMBER_ROW.has(c.base)) k *= 1.25;
  return k;
}

const LETTER_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
/** A neighbouring letter on the keyboard, for a realistic substitution typo. */
export function adjacentKey(ch: string, rng: Rng): string | null {
  const lower = ch.toLowerCase();
  for (let r = 0; r < LETTER_ROWS.length; r++) {
    const i = LETTER_ROWS[r]!.indexOf(lower);
    if (i < 0) continue;
    const near = [LETTER_ROWS[r]![i - 1], LETTER_ROWS[r]![i + 1], LETTER_ROWS[r - 1]?.[i], LETTER_ROWS[r + 1]?.[i]].filter((x): x is string => Boolean(x));
    const k = rng.pick(near);
    return ch === lower ? k : k.toUpperCase();
  }
  return null;
}

/** Playwright's name for a planned key. */
const keyName = (ch: string) => (ch === ' ' ? 'Space' : ch);

type Stroke = { kind: 'char'; ch: string } | { kind: 'backspace' } | { kind: 'pause'; ms: number };

function planStrokes(text: string, rng: Rng, o: TypingOptions): { strokes: Stroke[]; typos: number } {
  const strokes: Stroke[] = [];
  let typos = 0;
  let words = 0;
  let nextThink = rng.int(8, 15);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const wrong = o.typos && /[a-zA-Z]/.test(ch) && rng.chance(0.015) ? adjacentKey(ch, rng) : null;
    if (wrong) {
      // The wrong key, then 0–3 more correct characters before noticing, then Backspace over all of them.
      let extra = 0;
      while (extra < 3 && i + 1 + extra < text.length && !rng.chance(0.6)) extra++;
      const ahead = text.slice(i + 1, i + 1 + extra);
      if (/\s/.test(ahead)) extra = ahead.search(/\s/); // people notice before the next word
      strokes.push({ kind: 'char', ch: wrong });
      for (const c of text.slice(i + 1, i + 1 + extra)) strokes.push({ kind: 'char', ch: c });
      strokes.push({ kind: 'pause', ms: rng.logNormal(250, 0.35) });
      for (let b = 0; b <= extra; b++) strokes.push({ kind: 'backspace' });
      typos++;
    }
    strokes.push({ kind: 'char', ch });
    if (ch === ' ') {
      words++;
      if (o.thinking && words >= nextThink) {
        nextThink = words + rng.int(8, 15);
        if (rng.chance(0.15)) strokes.push({ kind: 'pause', ms: rng.uniform(600, 1800) });
      }
    }
  }
  return { strokes, typos };
}

/** Plan the keystrokes for one field's text. Refuses newlines (Enter could submit a form). */
export function planTyping(text: string, rng: Rng, o: TypingOptions): TypingPlan {
  if (/[\r\n]/.test(text)) throw new UnsafeTypingError('Typing a newline could submit the form; paste multi-line text instead.');
  const wpm = clamp(o.wpm, 30, 110);
  const m = 12000 / wpm / 1.06;
  const { strokes, typos } = planStrokes(text, rng, o);
  const events: KeyEvent[] = [];
  let t = 0;
  let first = true;
  let prevCh: string | null = null;
  let prevKey: string | null = null;
  let prevUp = -Infinity;
  let shiftHeld = false;
  let pending = 0;

  const releaseShift = () => {
    if (!shiftHeld) return;
    const up = prevUp + rng.logNormal(40, 0.4);
    events.push({ t: up, type: 'up', key: 'Shift' });
    shiftHeld = false;
    t = Math.max(t, up + 10);
  };

  for (const s of strokes) {
    if (s.kind === 'pause') {
      pending += s.ms;
      continue;
    }
    // The gap before this key: speed, digraph effect, then word/punctuation pauses after the previous character.
    if (!first) {
      const k = s.kind === 'char' ? digraphFactor(prevCh, s.ch) : 1;
      let gap = s.kind === 'backspace' ? rng.logNormal(115, 0.25) : clamp(rng.logNormal(m * k, 0.32), 45, 650);
      if (s.kind === 'char' && prevCh === ' ' && rng.chance(0.3)) gap += rng.logNormal(160, 0.5);
      if (s.kind === 'char' && prevCh && /[,.;:?!]/.test(prevCh)) gap += rng.logNormal(260, 0.45);
      t += gap + pending;
    } else t += pending;
    pending = 0;
    first = false;

    if (s.kind === 'backspace') {
      releaseShift();
      if (prevKey === 'Backspace') t = Math.max(t, prevUp + 8);
      const hold = clamp(rng.logNormal(80, 0.25), 40, 160);
      events.push({ t, type: 'down', key: 'Backspace' }, { t: t + hold, type: 'up', key: 'Backspace' });
      prevKey = 'Backspace';
      prevUp = t + hold;
      prevCh = null;
      continue;
    }

    const bk = baseKey(s.ch);
    if (!bk) {
      // Not on the keyboard (é, emoji): inserted as text with a normal gap around it.
      releaseShift();
      events.push({ t, type: 'insert', text: s.ch });
      prevKey = null;
      prevUp = t;
      prevCh = s.ch;
      continue;
    }
    if (!bk.shift) releaseShift();
    const key = keyName(s.ch);
    // The same key can't go down again before it's up.
    if (prevKey === key || (prevKey && prevKey.toLowerCase() === key.toLowerCase())) t = Math.max(t, prevUp + 8);
    if (bk.shift && !shiftHeld) {
      const lead = clamp(rng.logNormal(70, 0.3), 20, 200);
      const lastDown = events.reduce((mx, e) => (e.type === 'down' ? Math.max(mx, e.t) : mx), -Infinity);
      const at = Math.max(t - lead, lastDown + 5, 0);
      t = Math.max(t, at + 15);
      events.push({ t: at, type: 'down', key: 'Shift' });
      shiftHeld = true;
    }
    const hold = clamp(rng.logNormal(95, 0.22), 45, 190);
    events.push({ t, type: 'down', key }, { t: t + hold, type: 'up', key });
    prevKey = key;
    prevUp = t + hold;
    prevCh = s.ch;
  }
  releaseShift();
  // Down before up at the same instant keeps the order sane.
  events.sort((a, b) => a.t - b.t || (a.type === 'down' ? -1 : 1));
  return { events, duration: events.length ? events[events.length - 1]!.t : 0, typos };
}

/** Replay a plan's key events (without timing) to get the text it produces; tests check it equals the intent. */
export function typedResult(plan: TypingPlan): string {
  let out = '';
  for (const e of plan.events) {
    if (e.type === 'insert') out += e.text;
    else if (e.type === 'down' && e.key === 'Backspace') out = out.slice(0, -1);
    else if (e.type === 'down' && e.key !== 'Shift') out += e.key === 'Space' ? ' ' : e.key;
  }
  return out;
}

/** Statistics of a plan, for tests and the harness: gaps between character key downs, holds and rollover. */
export function planStats(plan: TypingPlan) {
  const downs: { t: number; key: string }[] = [];
  const holds: number[] = [];
  const open = new Map<string, number>();
  let rolled = 0;
  for (const e of plan.events) {
    if (e.type === 'insert' || e.key === 'Shift') continue;
    if (e.type === 'down') {
      if (open.size > 0) rolled++;
      open.set(e.key, e.t);
      downs.push({ t: e.t, key: e.key });
    } else {
      const d = open.get(e.key);
      if (d !== undefined) holds.push(e.t - d);
      open.delete(e.key);
    }
  }
  const gaps = downs.slice(1).map((d, i) => d.t - downs[i]!.t);
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length / 2)]! : 0;
  };
  const mean = gaps.reduce((a, b) => a + b, 0) / (gaps.length || 1);
  const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / (gaps.length || 1));
  return { keys: downs.length, medianGap: median(gaps), minGap: gaps.length ? Math.min(...gaps) : 0, cv: mean ? sd / mean : 0, medianHold: median(holds), rollover: downs.length > 1 ? rolled / (downs.length - 1) : 0 };
}
