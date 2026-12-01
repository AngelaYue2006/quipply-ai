import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { normalizeTheme, type Theme } from './shared/theme';

/**
 * The theme saved in <dataDir>/settings.json, read on each dev-server request (vite.config.ts injects it into
 * index.html, as the API server does in production). Missing file, bad JSON or an unknown value: the default theme.
 */
export function readSavedTheme(dataDir: string): Theme {
  try {
    const file = path.join(path.resolve(dataDir), 'settings.json');
    if (!existsSync(file)) return normalizeTheme(undefined);
    return normalizeTheme((JSON.parse(readFileSync(file, 'utf8')) as { theme?: unknown }).theme);
  } catch {
    return normalizeTheme(undefined);
  }
}
