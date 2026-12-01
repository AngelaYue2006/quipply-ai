/**
 * The dashboard theme in the browser (brief 08). index.html sets <html data-theme> before the first paint (from the
 * server-injected value, else localStorage); this module keeps it in sync and lets Settings › Appearance change it.
 */
import { useSyncExternalStore } from 'react';
import { DEFAULT_THEME, isTheme, type Theme } from '../../src/shared/theme';
import { api } from './api';
import { applyTheme, safeLocalStorage, storeTheme } from './theme-core';

export type { Theme } from '../../src/shared/theme';

const listeners = new Set<() => void>();

function current(): Theme {
  const t = document.documentElement.dataset.theme;
  return isTheme(t) ? t : DEFAULT_THEME;
}

/** Apply a theme on this page now and remember it in this browser (no server call). */
export function setLocalTheme(theme: Theme): void {
  if (!isTheme(theme)) return;
  if (current() !== theme || document.documentElement.dataset.theme !== theme) applyTheme(theme, document.documentElement);
  storeTheme(theme, safeLocalStorage());
  for (const l of listeners) l();
}

/** The settings file is the source of truth: when /api/settings disagrees with the page, the server wins. */
export function syncThemeFromServer(theme: unknown): void {
  if (isTheme(theme) && theme !== current()) setLocalTheme(theme);
  else if (isTheme(theme)) storeTheme(theme, safeLocalStorage());
}

/** Settings › Appearance: apply instantly, then save to the settings file. Reverts the page if the save fails. */
export async function saveTheme(theme: Theme): Promise<void> {
  const before = current();
  setLocalTheme(theme);
  try {
    await api('/settings', { method: 'PATCH', body: { theme } });
  } catch (e) {
    setLocalTheme(before);
    throw e;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, current, () => DEFAULT_THEME);
}
