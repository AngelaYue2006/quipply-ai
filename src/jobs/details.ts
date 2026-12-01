import type { JobDetails } from '../shared/job';

/**
 * Card details pulled from a stored description by code (no model): the posted pay range and the first few
 * requirement bullets. Both are best-effort; null / [] means the description didn't say in a way we recognise.
 */
export function extractDetails(text: string | null): JobDetails {
  if (!text) return { salary: null, requirements: [] };
  return { salary: extractSalary(text), requirements: extractRequirements(text) };
}

// ---------- pay ----------

const CUR = String.raw`(?:US\$|CA\$|C\$|\$|USD\s?|CAD\s?|€|£)`;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?([kK])?`;
const MONEY = new RegExp(String.raw`${CUR}\s?${NUM}(?:\s*(?:-|–|—|to)\s*${CUR}?\s?${NUM})?`, 'g');
const PAY_WORDS = /\b(pay|salary|compensation|wage|rate|range|hourly|stipend|per hour|annual|base)\b/i;

type Unit = '/hr' | '/wk' | '/mo' | '/yr' | '';

function unitOf(around: string): Unit {
  if (/\/\s?(hour|hr)\b|per\s+hour|hourly|an hour/i.test(around)) return '/hr';
  if (/per\s+week|weekly|\/\s?week/i.test(around)) return '/wk';
  if (/per\s+month|monthly|\/\s?month/i.test(around)) return '/mo';
  if (/per\s+(year|annum)|annual|annually|\/\s?(year|yr)\b|salary|salaried/i.test(around)) return '/yr';
  return '';
}

function amount(whole: string | undefined, cents: string | undefined, k: string | undefined): number {
  const n = Number((whole ?? '').replace(/,/g, '')) + (cents ? Number(`0.${cents}`) : 0);
  return k ? n * 1000 : n;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2);
}

/** "$27–$34/hr", "CA$40,500–80,000/yr", or null. Needs a pay word or a unit nearby, and a plausible amount. */
export function extractSalary(text: string): string | null {
  for (const m of text.matchAll(MONEY)) {
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - 80), start);
    const after = text.slice(start + m[0].length, start + m[0].length + 50);
    const around = `${before} ${m[0]} ${after}`;
    let unit = unitOf(`${m[0]} ${after}`) || unitOf(before);
    if (!unit && !PAY_WORDS.test(around)) continue;
    const low = amount(m[1], m[2], m[3]);
    const high = m[4] ? amount(m[4], m[5], m[6]) : null;
    const top = high ?? low;
    if (!unit) unit = top >= 10_000 ? '/yr' : top >= 8 && top <= 300 ? '/hr' : '';
    const ok = unit === '/hr' ? top >= 8 && top <= 400 : unit === '/yr' ? top >= 10_000 && top <= 1_000_000 : unit ? top > 0 : false;
    if (!ok || (high !== null && high < low)) continue;
    const symbol = /CA\$|C\$|CAD/.test(around) ? 'CA$' : m[0].includes('€') ? '€' : m[0].includes('£') ? '£' : '$';
    return `${symbol}${fmt(low)}${high !== null && high !== low ? `–${fmt(high)}` : ''}${unit}`;
  }
  return null;
}

// ---------- requirements ----------

export const REQ_HEADING =
  /(qualifications|requirements|what you need|what you['’]ll need|you['’]ll need|looking for|who you are|you have|you bring|you should have|skills|about you|must[- ]haves?)/i;
export const PREFERRED = /(preferred|nice[- ]to[- ]have|bonus|plus)/i;
export const BULLET = /^\s*(?:[-*•·▪◦]|\d{1,2}[.)])\s+/;
const MAX_ITEMS = 4;
const MAX_ITEM_CHARS = 140;

// A heading ends with a colon, or is a few words that don't end like a sentence.
export const isHeading = (line: string) =>
  !BULLET.test(line) && line.length <= 80 && (/:\s*$/.test(line) || (line.split(' ').length <= 8 && !/[.;!?]$/.test(line)));

const clip = (s: string) => (s.length > MAX_ITEM_CHARS ? `${s.slice(0, MAX_ITEM_CHARS - 1).trimEnd()}…` : s);

/** Bullets under the heading; or, when the first line isn't a bullet, short plain lines (one item per paragraph). */
function itemsAfter(lines: string[], i: number, max: number): string[] {
  const out: string[] = [];
  let plain: boolean | null = null;
  for (let j = i + 1; j < lines.length && out.length < max; j++) {
    const line = lines[j]!.trim();
    if (!line) continue;
    const bullet = BULLET.test(line);
    plain ??= !bullet;
    if (bullet && !plain) out.push(clip(line.replace(BULLET, '').trim()));
    else if (plain && !bullet && !isHeading(line) && line.length <= 300) out.push(clip(line));
    else break; // the list ended, or another section began
  }
  return out;
}

/** The first few bullets under a "Requirements" / "Qualifications" style heading; required ones before preferred. */
export function extractRequirements(text: string, max = MAX_ITEMS): string[] {
  const lines = text.split('\n');
  const headings = lines.map((l, i) => ({ l: l.trim(), i })).filter(({ l }) => isHeading(l) && REQ_HEADING.test(l));
  const ordered = [...headings.filter(({ l }) => !PREFERRED.test(l)), ...headings.filter(({ l }) => PREFERRED.test(l))];
  for (const { i } of ordered) {
    const items = itemsAfter(lines, i, max);
    if (items.length) return items;
  }
  return [];
}
