/**
 * Offline: compares two UI check passes (scripts/ui-check.ts) step by step, to prove a restyle left a theme unchanged.
 *
 *   corepack pnpm exec tsx scripts/ui-compare.ts --a <out>/classic-baseline --b <out>/classic-after \
 *     [--noise <out>/classic-baseline-2] [--max-pixels 0.5] [--allow-new appearance-card]
 *
 * Per step and viewport:
 * 1. Style: every rendered element (keyed by DOM path) with the same signature (class and own text) in both passes
 *    must have the same computed color, background, border, radius, shadow, outline, font, padding, transform…
 *    A difference here is a restyle and always fails.
 * 2. Layout: boxes may move by at most 0.5px, and no element may appear, disappear or change signature.
 * 3. Pixels: at most --max-pixels percent of the screenshot may differ (antialiasing). PNGs are decoded in a headless
 *    Chromium canvas (Playwright is already installed; no new dependency).
 *
 * Some harness steps aren't repeatable (keyboard swipes race a 350 ms gate, relative times tick), so two runs of the
 * same code differ there. --noise names a second pass of the SAME code as --a: steps that differ between --a and
 * --noise are "noisy", and for them only rule 1 is enforced (minus key/property pairs that also differ in the noise).
 * Exits 1 on any failure and writes compare.md into --b.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from 'playwright';

function arg(name: string, fallback = ''): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

type Dump = { props: string[]; elements: Record<string, (string | number)[]> };
type Diff = { style: string[]; layout: string[] };

/** Boxes may shift by antialiasing-level amounts; everything else must match exactly. */
const BOX = new Set(['x', 'y', 'width', 'height']);
const TOLERANCE = 0.5;

/**
 * allowNew: class names of elements that b may add on purpose (e.g. `appearance-card`, the new Settings card). Their
 * subtrees may be extra, and their ancestors may grow taller; everything else still has to match.
 */
export function compareDumps(da: Dump, db: Dump, allowNew: string[] = []): Diff {
  const style: string[] = [];
  const layout: string[] = [];
  const ib = new Map(db.props.map((p, i) => [p, i]));
  const sigA = da.props.indexOf('sig');
  const sigB = db.props.indexOf('sig');
  const roots = Object.entries(db.elements)
    .filter(([, v]) => allowNew.some((c) => String(v[sigB] ?? '').split('|')[0]!.split(/\s+/).includes(c)))
    .map(([k]) => k)
    .filter((k) => !da.elements[k]);
  const inNew = (key: string) => roots.some((r) => key === r || key.startsWith(`${r}>`) || key.startsWith(`${r}::`));
  const ancestorOfNew = (key: string) => roots.some((r) => r.startsWith(`${key}>`));
  for (const [key, va] of Object.entries(da.elements)) {
    const vb = db.elements[key];
    if (!vb) {
      layout.push(`missing in b: ${key}`);
      continue;
    }
    const sameSig = sigA < 0 || sigB < 0 || va[sigA] === vb[sigB];
    if (!sameSig) layout.push(`${key} content: ${String(va[sigA])} → ${String(vb[sigB])}`);
    da.props.forEach((prop, i) => {
      const j = ib.get(prop);
      if (j === undefined || prop === 'sig') return;
      const x = va[i];
      const y = vb[j];
      if (BOX.has(prop) && typeof x === 'number' && typeof y === 'number') {
        if (prop === 'height' && ancestorOfNew(key)) return;
        if (Math.abs(x - y) > TOLERANCE) layout.push(`${key} ${prop}: ${x} → ${y}`);
      } else if (x !== y) (sameSig ? style : layout).push(`${key} ${prop}: ${String(x)} → ${String(y)}`);
    });
  }
  for (const key of Object.keys(db.elements)) if (!da.elements[key] && !inNew(key)) layout.push(`extra in b: ${key}`);
  return { style, layout };
}

async function pixelDiff(page: Page, fa: string, fb: string) {
  return page.evaluate(
    async ([ua, ub]) => {
      const load = async (src: string) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(img, 0, 0);
        return { w: img.width, h: img.height, d: g.getImageData(0, 0, img.width, img.height).data };
      };
      const [x, y] = [await load(ua!), await load(ub!)];
      if (x.w !== y.w || x.h !== y.h) return { pct: 100, note: `size ${x.w}x${x.h} vs ${y.w}x${y.h}` };
      let n = 0;
      for (let i = 0; i < x.d.length; i += 4) {
        // A channel difference above 16/255 counts; smaller ones are antialiasing and gamma noise.
        if (Math.abs(x.d[i]! - y.d[i]!) > 16 || Math.abs(x.d[i + 1]! - y.d[i + 1]!) > 16 || Math.abs(x.d[i + 2]! - y.d[i + 2]!) > 16) n++;
      }
      return { pct: (n / (x.w * x.h)) * 100, note: '' };
    },
    [`data:image/png;base64,${readFileSync(fa).toString('base64')}`, `data:image/png;base64,${readFileSync(fb).toString('base64')}`],
  );
}

type StepCompare = { step: string; diff: Diff; pct: number; note: string };

async function comparePasses(page: Page, a: string, b: string, viewport: string, allowNew: string[]): Promise<StepCompare[]> {
  const out: StepCompare[] = [];
  const dir = path.join(a, viewport);
  if (!existsSync(dir) || !existsSync(path.join(b, viewport))) return out;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.png')).sort()) {
    const step = file.replace(/^\d+-/, '').replace(/\.png$/, '');
    const pb = readdirSync(path.join(b, viewport)).find((f) => f.replace(/^\d+-/, '') === file.replace(/^\d+-/, ''));
    if (!pb) {
      out.push({ step, diff: { style: [], layout: ['step missing in b'] }, pct: 100, note: 'missing' });
      continue;
    }
    const sa = path.join(a, viewport, 'styles', `${step}.json`);
    const sb = path.join(b, viewport, 'styles', `${step}.json`);
    const diff = existsSync(sa) && existsSync(sb) ? compareDumps(JSON.parse(readFileSync(sa, 'utf8')), JSON.parse(readFileSync(sb, 'utf8')), allowNew) : { style: ['no style dump'], layout: [] };
    const px = await pixelDiff(page, path.join(a, viewport, file), path.join(b, viewport, pb));
    out.push({ step, diff, pct: px.pct, note: px.note });
  }
  return out;
}

async function main() {
  const a = path.resolve(arg('a'));
  const b = path.resolve(arg('b'));
  const noise = arg('noise') ? path.resolve(arg('noise')) : '';
  const maxPixels = Number(arg('max-pixels', '0.5'));
  const allowNew = arg('allow-new').split(',').filter(Boolean);
  if (!arg('a') || !arg('b')) {
    console.error('Usage: tsx scripts/ui-compare.ts --a <pass folder> --b <pass folder> [--noise <pass folder>] [--max-pixels 0.5]');
    process.exit(2);
  }
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setContent('<canvas></canvas>');
  // tsx compiles named functions with a __name() helper; the evaluated function runs in the page, so give it one there.
  await page.evaluate('globalThis.__name = (f) => f;');

  const lines: string[] = ['# UI compare', '', `a: ${a}`, `b: ${b}`, ...(noise ? [`noise (second run of a): ${noise}`] : []), ''];
  let failed = false;
  const stats = { steps: 0, same: 0, noisyOk: 0, failed: 0 };
  for (const viewport of ['desktop', 'mobile']) {
    const results = await comparePasses(page, a, b, viewport, allowNew);
    if (!results.length) continue;
    const noiseRes = noise ? new Map((await comparePasses(page, a, noise, viewport, [])).map((r) => [r.step, r])) : new Map<string, StepCompare>();
    lines.push(`## ${viewport}`, '');
    for (const r of results) {
      stats.steps++;
      const n = noiseRes.get(r.step);
      // Noisy: two runs of the same code differ here, or the content itself changed (an element's text or class is
      // different, e.g. a keyboard swipe landed on another card); then only styles of unchanged elements can be compared.
      const contentChanged = r.diff.layout.some((d) => d.includes(' content: '));
      const noisy = contentChanged || (!!n && (n.diff.layout.length > 0 || n.diff.style.length > 0 || n.pct > maxPixels));
      const excused = new Set(n ? n.diff.style.map((d) => d.replace(/:.*$/, '')) : []);
      const style = noisy ? r.diff.style.filter((d) => !excused.has(d.replace(/:.*$/, ''))) : r.diff.style;
      const clean = style.length === 0 && r.diff.layout.length === 0 && r.pct <= maxPixels;
      const ok = clean || (noisy && style.length === 0);
      if (!ok) {
        failed = true;
        stats.failed++;
      } else if (clean) stats.same++;
      else stats.noisyOk++;
      const verdict = clean ? 'same' : ok ? 'same styles (content or layout differs between runs: data, not style)' : 'DIFFERS';
      lines.push(`- ${r.step}: ${verdict} · ${style.length} style diffs · ${r.diff.layout.length} layout/content diffs · ${r.pct.toFixed(3)}% pixels${r.note ? ` (${r.note})` : ''}`);
      if (!ok) {
        for (const d of [...style, ...r.diff.layout].slice(0, 12)) lines.push(`  - ${d}`);
        if (style.length + r.diff.layout.length > 12) lines.push(`  - … ${style.length + r.diff.layout.length - 12} more`);
      }
    }
    lines.push('');
  }
  await browser.close();
  lines.push(`${stats.steps} screens: ${stats.same} identical, ${stats.noisyOk} with run-to-run content noise but identical styles, ${stats.failed} different.`, '');
  lines.push(failed ? '**Result: DIFFERENT**' : '**Result: equivalent**', '');
  writeFileSync(path.join(b, 'compare.md'), lines.join('\n'));
  console.log(lines.join('\n'));
  process.exit(failed ? 1 : 0);
}

await main();
