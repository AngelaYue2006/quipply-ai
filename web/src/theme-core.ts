/**
 * Theme helpers without React, so tests can run them in node (tests/theme.test.ts).
 * The saved theme lives in the server's settings file; localStorage only mirrors it for the first paint, and every
 * storage access is wrapped in try/catch (private windows and blocked site data throw).
 */
import { DEFAULT_THEME, THEME_PLACEHOLDER, THEME_STORAGE_KEY, isTheme, type Theme } from '../../src/shared/theme';

type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };
type RootLike = { dataset: Record<string, string | undefined> };

export function readStoredTheme(storage: StorageLike | undefined): Theme | null {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

export function storeTheme(theme: Theme, storage: StorageLike | undefined): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage is a convenience for the first paint; the settings file is the source of truth.
  }
}

/** The theme for this page: what the server put in index.html, else what this browser last saw, else the default. */
export function themeFromHtml(injected: string | undefined | null, stored: Theme | null): Theme {
  if (injected && injected !== THEME_PLACEHOLDER && isTheme(injected)) return injected;
  return stored ?? DEFAULT_THEME;
}

export function applyTheme(theme: Theme, root: RootLike): void {
  root.dataset.theme = isTheme(theme) ? theme : DEFAULT_THEME;
}

/** localStorage, or undefined where even reading the property throws. */
export function safeLocalStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
