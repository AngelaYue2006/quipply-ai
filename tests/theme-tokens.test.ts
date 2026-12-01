import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { OBSERVE_PALETTE, TEXT_PAIRS, TOKENS } from '../web/src/theme-tokens';

/**
 * Brief 08: the theme tokens. tokens.css must declare exactly web/src/theme-tokens.ts; classic must stay the
 * pre-restyle look byte for byte; observe text must meet WCAG AA contrast; no hex colors outside the token files.
 */

const CSS = readFileSync('web/src/tokens.css', 'utf8');

/** The declarations inside the first block whose selector list contains `selector`. */
function block(selector: string): Map<string, string> {
  const start = CSS.indexOf(selector);
  expect(start, `no ${selector} block in tokens.css`).toBeGreaterThanOrEqual(0);
  const open = CSS.indexOf('{', start);
  const close = CSS.indexOf('}', open);
  const out = new Map<string, string>();
  for (const decl of CSS.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const m = /^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(decl);
    if (m) out.set(m[1]!, m[2]!);
  }
  return out;
}

/** The classic look as it was before brief 08: the literals web/src/index.css used (see data/backups/ui-classic-2026-12-01). */
const RECORDED_CLASSIC: Record<string, string> = {
  '--c-slate-950': '#11131c', '--c-slate-900': '#191c28', '--c-slate-800': '#2a2e40', '--c-slate-700': '#40465e',
  '--c-slate-500': '#8790aa', '--c-slate-400': '#a0a9c0', '--c-slate-300': '#c2c9dc', '--c-slate-200': '#dce0ee',
  '--c-slate-100': '#f0f0fa', '--c-accent': '#b4a0ff', '--c-accent-hover': '#c6b7ff', '--c-bg': '#11131c',
  '--c-surface': '#191c28', '--c-surface-raised': '#1d2030', '--c-surface-header': '#202331', '--c-surface-sunken': '#161925',
  '--c-hover': '#242838', '--c-scrim': '#080910aa', '--c-progress-bg': '#212132', '--c-note-bg': '#191c28f0',
  '--c-stamp-bg': '#11131ccc', '--c-border': '#2a2e40', '--c-border-strong': '#40465e', '--c-border-card': '#343a52',
  '--c-hairline': '#22263a', '--c-progress-border': '#38324d', '--c-scrollbar': '#49415e', '--c-text-strong': '#f0f0fa',
  '--c-text-title': '#e8e8f6', '--c-text': '#dce0ee', '--c-text-reqs': '#cfd3e4', '--c-text-label': '#c2c9dc',
  '--c-text-field-label': '#b0b8cd', '--c-text-2': '#a0a9c0', '--c-text-meta': '#939db6', '--c-text-3': '#8790aa',
  '--c-text-faint': '#65708a', '--c-note-text': '#b0a4d1', '--c-accent-text': '#c3b2ff', '--c-accent-soft': '#2c2545',
  '--c-avatar-bg': '#292438', '--c-tile-bg': '#302b42', '--c-link-text': '#d4c8ff', '--c-link-bg': '#241f36',
  '--c-link-bg-hover': '#2e2745', '--c-link-border': '#3d3560', '--c-link-border-hover': '#5a4c8a', '--c-selection': '#493c6e',
  '--c-brand-ink': '#191326', '--c-brand-dot': '#493c6e', '--c-brand-soft': '#e5ddff', '--c-success': '#9be0c6',
  '--c-success-dot': '#8cd9bd', '--c-success-soft': '#24352f', '--c-success-hover': '#1f3a31', '--c-warn': '#ecc39a',
  '--c-warn-soft': '#382d26', '--c-warn-bg': '#2e2616', '--c-warn-border': '#6b5326', '--c-changed-bg': '#3a3220',
  '--c-danger': '#f0a0a0', '--c-danger-2': '#e58f8f', '--c-danger-hover': '#3a2026', '--c-shadow-board': '#20304003',
  '--c-shadow-drawer': '#00000066', '--c-shadow-card': '#00000055', '--c-shadow-btn': '#00000040', '--c-shadow-pop': '#00000060',
  '--c-queue-border': 'rgb(51 65 85)', '--c-queue-text': 'rgb(203 213 225)', '--c-queue-hover-border': 'rgb(94 234 212)',
  '--c-queue-hover-text': 'rgb(240 253 250)', '--c-queue-dot': 'rgb(100 116 139)', '--c-queue-dot-busy': 'rgb(45 212 191)',
  '--c-font-sans': "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
};

/** #rgb, #rrggbb, #rrggbbaa or rgb()/rgba() to [r, g, b, a]. */
function parse(color: string): [number, number, number, number] {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color.trim());
  if (hex) {
    let h = hex[1]!;
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(color.trim());
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  throw new Error(`can't parse color ${color}`);
}
const lum = ([r, g, b]: number[]) => {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r!) + 0.7152 * ch(g!) + 0.0722 * ch(b!);
};
/** Translucent colors are composited over the next layer down (black for the observe app background). */
function over(top: [number, number, number, number], under: [number, number, number, number]): [number, number, number, number] {
  const a = top[3];
  return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
}
export function contrast(fg: string, bg: string, base = '#000000'): number {
  const b = over(parse(bg), parse(base));
  const f = over(parse(fg), b);
  const [l1, l2] = [lum(f), lum(b)].sort((x, y) => y - x);
  return (l1! + 0.05) / (l2! + 0.05);
}

describe('theme tokens', () => {
  it('tokens.css declares exactly the tokens in theme-tokens.ts, for both themes', () => {
    const observe = block(":root:not([data-theme='classic'])");
    const classic = block(":root[data-theme='classic']");
    for (const [name, v] of Object.entries(TOKENS)) {
      expect(observe.get(name), `observe ${name}`).toBe(v.observe);
      expect(classic.get(name), `classic ${name}`).toBe(v.classic);
    }
    for (const [name, v] of Object.entries(OBSERVE_PALETTE)) expect(observe.get(name), `observe ${name}`).toBe(v);
    expect([...classic.keys()].sort()).toEqual(Object.keys(TOKENS).sort());
    expect([...observe.keys()].sort()).toEqual([...Object.keys(TOKENS), ...Object.keys(OBSERVE_PALETTE)].sort());
  });

  it('classic is byte-identical to the recorded pre-restyle values', () => {
    for (const [name, value] of Object.entries(RECORDED_CLASSIC)) expect(TOKENS[name as keyof typeof TOKENS].classic, name).toBe(value);
  });

  it('the Tailwind theme points at the tokens', () => {
    const css = readFileSync('web/src/index.css', 'utf8');
    for (const n of ['950', '900', '800', '700', '500', '400', '300', '200', '100']) expect(css).toContain(`--color-slate-${n}: var(--c-slate-${n});`);
    expect(css).toContain('--color-accent: var(--c-accent);');
    expect(css).toContain('--font-sans: var(--c-font-sans);');
  });

  it('observe text tokens meet WCAG AA on their backgrounds', () => {
    const failures: string[] = [];
    for (const p of TEXT_PAIRS) {
      const ratio = contrast(TOKENS[p.text].observe, TOKENS[p.on].observe);
      const min = p.large ? 3 : 4.5;
      if (ratio < min) failures.push(`${p.text} on ${p.on}: ${ratio.toFixed(2)} < ${min}`);
    }
    // The design's status hues on the glass fallback, and emerald on black.
    for (const [fg, bg] of [['#fbbf24', '#0f0f12'], ['#fb7185', '#0f0f12'], ['#7dd3fc', '#0f0f12'], ['#34d399', '#000000'], ['#022c22', '#34d399']] as const) {
      const r = contrast(fg, bg);
      if (r < 4.5) failures.push(`${fg} on ${bg}: ${r.toFixed(2)} < 4.5`);
    }
    // Observe's recolored Tailwind palettes: badge and notice text on their own fills.
    for (const [fg, bg] of [['--color-red-200', '--color-red-950'], ['--color-amber-200', '--color-amber-950'], ['--color-teal-200', '--color-teal-950'], ['--color-emerald-200', '--color-emerald-950'], ['--color-sky-200', '--color-sky-950'], ['--color-indigo-200', '--color-indigo-950'], ['--color-violet-200', '--color-violet-950']] as const) {
      const r = contrast(OBSERVE_PALETTE[fg]!, OBSERVE_PALETTE[bg]!);
      if (r < 4.5) failures.push(`${fg} on ${bg}: ${r.toFixed(2)} < 4.5`);
    }
    expect(failures, `\n${failures.join('\n')}`).toEqual([]);
  });

  it('the focus ring is visible: emerald on black and on the surface at 3:1 or more', () => {
    expect(contrast(TOKENS['--c-accent'].observe, TOKENS['--c-bg'].observe)).toBeGreaterThanOrEqual(3);
    expect(contrast(TOKENS['--c-accent'].observe, TOKENS['--c-surface'].observe)).toBeGreaterThanOrEqual(3);
  });
});

describe('no hex colors outside the token files', () => {
  const ALLOWED = new Set(['theme-tokens.ts', 'tokens.css']);
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = path.join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.(css|ts|tsx)$/.test(f) ? [p] : [];
    });

  it('web/src uses theme tokens, never hex literals', () => {
    const found: string[] = [];
    for (const file of files('web/src')) {
      if (ALLOWED.has(path.basename(file))) continue;
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          // A hex color: # then 3, 4, 6 or 8 hex digits, not part of a URL hash route (#/jobs) or an id (#main-content).
          for (const m of line.matchAll(/(?<![\w&/])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g)) found.push(`${file}:${i + 1} ${m[0]}`);
        });
    }
    expect(found, `\nUse a var(--c-…) token from web/src/theme-tokens.ts instead:\n${found.join('\n')}`).toEqual([]);
  });
});
