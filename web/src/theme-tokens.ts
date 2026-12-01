/**
 * The theme tokens: the single JS-readable source of every color, radius and font token in the dashboard.
 * web/src/tokens.css declares the same values as CSS custom properties; tests/theme-tokens.test.ts checks the
 * two agree, that classic is byte-identical to the look before 2026-12-01, and that text tokens meet WCAG contrast.
 *
 * - `classic` values are the exact literals web/src/index.css used before the restyle (brief 08). Never change them.
 * - `observe` values follow .superdesign/design-system.md ("Observe, for job hunting").
 *
 * New UI must use these tokens (var(--c-…)) or the remapped Tailwind slate/accent classes, never hex literals:
 * tests/no-hex.test.ts fails on a hex color anywhere in web/src outside this file and tokens.css.
 */
export type TokenName = keyof typeof TOKENS;

export const TOKENS = {
  // Tailwind's slate scale and accent (@theme in index.css points --color-slate-* and --color-accent* at these).
  '--c-slate-950': { classic: '#11131c', observe: '#000000' },
  '--c-slate-900': { classic: '#191c28', observe: '#0b0b0d' },
  '--c-slate-800': { classic: '#2a2e40', observe: '#1f1f23' },
  '--c-slate-700': { classic: '#40465e', observe: '#3f3f46' },
  '--c-slate-500': { classic: '#8790aa', observe: '#8b8b94' },
  '--c-slate-400': { classic: '#a0a9c0', observe: '#a1a1aa' },
  '--c-slate-300': { classic: '#c2c9dc', observe: '#d4d4d8' },
  '--c-slate-200': { classic: '#dce0ee', observe: '#e4e4e7' },
  '--c-slate-100': { classic: '#f0f0fa', observe: '#fafafa' },
  '--c-accent': { classic: '#b4a0ff', observe: '#34d399' },
  '--c-accent-hover': { classic: '#c6b7ff', observe: '#6ee7b7' },
  /** Text on an accent fill. */
  '--c-accent-ink': { classic: '#11131c', observe: '#022c22' },

  // Surfaces.
  '--c-bg': { classic: '#11131c', observe: '#000000' },
  '--c-surface': { classic: '#191c28', observe: '#0b0b0d' },
  '--c-surface-raised': { classic: '#1d2030', observe: '#0f0f12' },
  '--c-surface-header': { classic: '#202331', observe: '#0f0f12' },
  '--c-surface-sunken': { classic: '#161925', observe: '#0b0b0d' },
  /** Liquid glass fill (observe chrome only). */
  '--c-surface-glass': { classic: '#191c28', observe: 'rgba(255, 255, 255, 0.04)' },
  /** Solid stand-in for glass: no backdrop-filter, or prefers-reduced-transparency. */
  '--c-glass-solid': { classic: '#191c28', observe: '#0f0f12' },
  '--c-hover': { classic: '#242838', observe: 'rgba(255, 255, 255, 0.06)' },
  '--c-scrim': { classic: '#080910aa', observe: 'rgba(0, 0, 0, 0.6)' },
  '--c-progress-bg': { classic: '#212132', observe: '#0b0b0d' },
  '--c-note-bg': { classic: '#191c28f0', observe: '#0f0f12f0' },
  '--c-stamp-bg': { classic: '#11131ccc', observe: '#000000cc' },

  // Borders.
  '--c-border': { classic: '#2a2e40', observe: '#1f1f23' },
  '--c-border-strong': { classic: '#40465e', observe: '#3f3f46' },
  '--c-border-card': { classic: '#343a52', observe: '#27272a' },
  '--c-hairline': { classic: '#22263a', observe: '#18181b' },
  '--c-progress-border': { classic: '#38324d', observe: '#1f1f23' },
  '--c-scrollbar': { classic: '#49415e', observe: '#3f3f46' },

  // Text.
  '--c-text-strong': { classic: '#f0f0fa', observe: '#fafafa' },
  '--c-text-title': { classic: '#e8e8f6', observe: '#f4f4f5' },
  '--c-text': { classic: '#dce0ee', observe: '#e4e4e7' },
  '--c-text-reqs': { classic: '#cfd3e4', observe: '#d4d4d8' },
  '--c-text-label': { classic: '#c2c9dc', observe: '#d4d4d8' },
  '--c-text-field-label': { classic: '#b0b8cd', observe: '#a1a1aa' },
  '--c-text-2': { classic: '#a0a9c0', observe: '#a1a1aa' },
  '--c-text-meta': { classic: '#939db6', observe: '#a1a1aa' },
  '--c-text-3': { classic: '#8790aa', observe: '#8b8b94' },
  /** Decorative only (dividers, separators); never body text. */
  '--c-text-faint': { classic: '#65708a', observe: '#52525b' },
  '--c-note-text': { classic: '#b0a4d1', observe: '#a1a1aa' },

  // Accent tints (violet in classic, white/emerald in observe).
  '--c-accent-text': { classic: '#c3b2ff', observe: '#6ee7b7' },
  '--c-accent-soft': { classic: '#2c2545', observe: 'rgba(255, 255, 255, 0.08)' },
  '--c-avatar-bg': { classic: '#292438', observe: '#18181b' },
  '--c-tile-bg': { classic: '#302b42', observe: '#18181b' },
  '--c-link-text': { classic: '#d4c8ff', observe: '#e4e4e7' },
  '--c-link-bg': { classic: '#241f36', observe: 'rgba(255, 255, 255, 0.04)' },
  '--c-link-bg-hover': { classic: '#2e2745', observe: 'rgba(255, 255, 255, 0.08)' },
  '--c-link-border': { classic: '#3d3560', observe: '#3f3f46' },
  '--c-link-border-hover': { classic: '#5a4c8a', observe: '#52525b' },
  '--c-selection': { classic: '#493c6e', observe: 'rgba(52, 211, 153, 0.3)' },
  '--c-brand-ink': { classic: '#191326', observe: '#022c22' },
  '--c-brand-dot': { classic: '#493c6e', observe: '#065f46' },
  '--c-brand-soft': { classic: '#e5ddff', observe: '#065f46' },

  // Status: always paired with an icon or a word, never color alone.
  '--c-success': { classic: '#9be0c6', observe: '#34d399' },
  '--c-success-dot': { classic: '#8cd9bd', observe: '#34d399' },
  '--c-success-soft': { classic: '#24352f', observe: 'rgba(52, 211, 153, 0.12)' },
  '--c-success-hover': { classic: '#1f3a31', observe: 'rgba(52, 211, 153, 0.16)' },
  '--c-warn': { classic: '#ecc39a', observe: '#fbbf24' },
  '--c-warn-soft': { classic: '#382d26', observe: 'rgba(251, 191, 36, 0.12)' },
  '--c-warn-bg': { classic: '#2e2616', observe: '#1a1405' },
  '--c-warn-border': { classic: '#6b5326', observe: '#78350f' },
  '--c-changed-bg': { classic: '#3a3220', observe: '#2a2108' },
  '--c-danger': { classic: '#f0a0a0', observe: '#fb7185' },
  '--c-danger-2': { classic: '#e58f8f', observe: '#fb7185' },
  '--c-danger-hover': { classic: '#3a2026', observe: 'rgba(251, 113, 133, 0.14)' },
  '--c-info': { classic: '#7dd3fc', observe: '#7dd3fc' },

  // Shadows.
  '--c-shadow-board': { classic: '#20304003', observe: 'rgba(0, 0, 0, 0)' },
  '--c-shadow-drawer': { classic: '#00000066', observe: 'rgba(0, 0, 0, 0.6)' },
  '--c-shadow-card': { classic: '#00000055', observe: 'rgba(0, 0, 0, 0.5)' },
  '--c-shadow-btn': { classic: '#00000040', observe: 'rgba(0, 0, 0, 0.4)' },
  '--c-shadow-pop': { classic: '#00000060', observe: 'rgba(0, 0, 0, 0.5)' },

  // Header queue indicator.
  '--c-queue-border': { classic: 'rgb(51 65 85)', observe: 'rgba(255, 255, 255, 0.12)' },
  '--c-queue-text': { classic: 'rgb(203 213 225)', observe: '#e4e4e7' },
  '--c-queue-hover-border': { classic: 'rgb(94 234 212)', observe: '#34d399' },
  '--c-queue-hover-text': { classic: 'rgb(240 253 250)', observe: '#fafafa' },
  '--c-queue-dot': { classic: 'rgb(100 116 139)', observe: '#71717a' },
  '--c-queue-dot-busy': { classic: 'rgb(45 212 191)', observe: '#7dd3fc' },

  // Settings › Appearance previews: each theme's own colors, the same in both themes.
  '--c-swatch-classic-bg': { classic: '#11131c', observe: '#11131c' },
  '--c-swatch-classic-surface': { classic: '#2a2e40', observe: '#2a2e40' },
  '--c-swatch-classic-accent': { classic: '#b4a0ff', observe: '#b4a0ff' },
  '--c-swatch-observe-bg': { classic: '#000000', observe: '#000000' },
  '--c-swatch-observe-surface': { classic: '#fafafa', observe: '#fafafa' },
  '--c-swatch-observe-accent': { classic: '#34d399', observe: '#34d399' },

  // Shape and type.
  '--radius-card': { classic: '16px', observe: '20px' },
  '--radius-pill': { classic: '9999px', observe: '9999px' },
  '--radius-panel': { classic: '14px', observe: '28px' },
  '--c-font-sans': {
    classic: "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
    observe: "'Quipply Inter', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  },
  '--c-font-display': {
    classic: "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
    observe: "'Quipply Instrument Serif', 'Instrument Serif', ui-serif, Georgia, serif",
  },
} as const satisfies Record<string, { classic: string; observe: string }>;

/**
 * Observe only: Tailwind's other palettes, recolored to the design system's muted status hues (classic keeps
 * Tailwind's defaults, so these are not redefined there). red → rose, teal → emerald, indigo/violet → neutral.
 */
export const OBSERVE_PALETTE: Record<string, string> = {
  '--color-slate-600': '#52525b',
  '--color-red-200': '#fecdd3',
  '--color-red-300': '#fda4af',
  '--color-red-500': '#fb7185',
  '--color-red-800': '#9f1239',
  '--color-red-900': '#6b1027',
  '--color-red-950': '#1f0a10',
  '--color-amber-100': '#fef3c7',
  '--color-amber-200': '#fde68a',
  '--color-amber-300': '#fcd34d',
  '--color-amber-500': '#fbbf24',
  '--color-amber-800': '#78350f',
  '--color-amber-900': '#5c2a0c',
  '--color-amber-950': '#1a1405',
  '--color-teal-100': '#d1fae5',
  '--color-teal-200': '#a7f3d0',
  '--color-teal-300': '#6ee7b7',
  '--color-teal-500': '#34d399',
  '--color-teal-950': '#03241a',
  '--color-emerald-200': '#a7f3d0',
  '--color-emerald-300': '#6ee7b7',
  '--color-emerald-800': '#065f46',
  '--color-emerald-950': '#03241a',
  '--color-sky-200': '#bae6fd',
  '--color-sky-950': '#071d2b',
  '--color-indigo-100': '#f4f4f5',
  '--color-indigo-200': '#e4e4e7',
  '--color-indigo-800': '#3f3f46',
  '--color-indigo-950': '#18181b',
  '--color-violet-200': '#e4e4e7',
  '--color-violet-300': '#d4d4d8',
  '--color-violet-950': '#18181b',
};

/**
 * Which background each text token is read on, for the contrast test (4.5:1 for body and meta text; `large` tokens
 * are only used at 18px+ or bold 14px+, so 3:1).
 */
export const TEXT_PAIRS: { text: TokenName; on: TokenName; large?: boolean }[] = [
  { text: '--c-slate-100', on: '--c-slate-950' },
  { text: '--c-slate-200', on: '--c-slate-900' },
  { text: '--c-slate-300', on: '--c-slate-900' },
  { text: '--c-slate-400', on: '--c-slate-900' },
  { text: '--c-slate-400', on: '--c-slate-950' },
  { text: '--c-slate-500', on: '--c-slate-900' },
  { text: '--c-slate-500', on: '--c-slate-950' },
  { text: '--c-text', on: '--c-bg' },
  { text: '--c-text', on: '--c-surface' },
  { text: '--c-text-strong', on: '--c-surface' },
  { text: '--c-text-title', on: '--c-surface' },
  { text: '--c-text-label', on: '--c-surface' },
  { text: '--c-text-field-label', on: '--c-surface' },
  { text: '--c-text-2', on: '--c-surface' },
  { text: '--c-text-2', on: '--c-bg' },
  { text: '--c-text-meta', on: '--c-surface' },
  { text: '--c-text-3', on: '--c-surface' },
  { text: '--c-text-3', on: '--c-bg' },
  { text: '--c-text-3', on: '--c-glass-solid' },
  { text: '--c-text-2', on: '--c-glass-solid' },
  { text: '--c-note-text', on: '--c-surface' },
  { text: '--c-accent-text', on: '--c-surface' },
  { text: '--c-accent', on: '--c-bg' },
  { text: '--c-accent-ink', on: '--c-accent' },
  { text: '--c-link-text', on: '--c-surface-raised' },
  { text: '--c-success', on: '--c-glass-solid' },
  { text: '--c-warn', on: '--c-glass-solid' },
  { text: '--c-danger', on: '--c-glass-solid' },
  { text: '--c-info', on: '--c-glass-solid' },
  { text: '--c-warn', on: '--c-warn-bg' },
  { text: '--c-queue-text', on: '--c-bg' },
];
