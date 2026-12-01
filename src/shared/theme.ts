/**
 * Dashboard themes (SPEC "V1 frontend design", brief 08). Shared by the server (settings, index.html injection)
 * and the web app (web/src/theme.ts).
 * - observe (default): the design system in .superdesign/design-system.md (glass, black and white, emerald).
 * - classic: the look before 2026-12-01, kept byte-identical.
 */
export const THEMES = ['observe', 'classic'] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = 'observe';
/** localStorage key the web app mirrors the saved theme to, for first paint. */
export const THEME_STORAGE_KEY = 'quipply.theme';
/** Placeholder in web/index.html (`<html data-theme="__QUIPPLY_THEME__">`), replaced per request. */
export const THEME_PLACEHOLDER = '__QUIPPLY_THEME__';

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

/** Any value to a valid theme: unknown or missing values become the default. */
export function normalizeTheme(value: unknown): Theme {
  return isTheme(value) ? value : DEFAULT_THEME;
}

/** index.html with the saved theme in place of the placeholder (never anything but a known theme name). */
export function injectTheme(html: string, theme: unknown): string {
  return html.replace(THEME_PLACEHOLDER, () => normalizeTheme(theme));
}
