import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { loadConfig } from '../src/config';
import { DEFAULT_THEME, THEME_PLACEHOLDER, injectTheme, normalizeTheme } from '../src/shared/theme';
import { applyTheme, readStoredTheme, storeTheme, themeFromHtml } from '../web/src/theme-core';
import { TEST_TOKEN, testConfig, testDb } from './helpers';

/** Brief 08: the dashboard theme setting (observe default, classic = the look before 2026-12-01). Offline. */

const ok = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };

describe('theme setting', () => {
  it('defaults to observe, and an old settings file without a theme loads as observe', () => {
    const cfg = testConfig();
    expect(cfg.theme).toBe('observe');
    writeFileSync(path.join(cfg.dataDir, 'settings.json'), JSON.stringify({ fillMode: 'off', pullWindowDays: 3 }));
    const again = loadConfig({ dataDir: cfg.dataDir });
    expect(again.theme).toBe('observe');
    expect(again.pullWindowDays).toBe(3);
  });

  it('an unknown theme in the file loads as the default and keeps the other settings', () => {
    const cfg = testConfig();
    writeFileSync(path.join(cfg.dataDir, 'settings.json'), JSON.stringify({ theme: 'neon', pullWindowDays: 9 }));
    const again = loadConfig({ dataDir: cfg.dataDir });
    expect(again.theme).toBe(DEFAULT_THEME);
    expect(again.pullWindowDays).toBe(9);
  });

  it('PATCH saves only the theme; GET and a restart (fresh config from the file) agree', async () => {
    const cfg = testConfig();
    const app = await buildApp({ db: testDb(), cfg });
    const before = (await app.inject({ method: 'GET', url: '/api/settings', headers: ok })).json();
    expect(before.settings.theme).toBe('observe');

    const res = await app.inject({ method: 'PATCH', url: '/api/settings', headers: ok, payload: { theme: 'classic' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().settings.theme).toBe('classic');
    expect(res.json().settings.pullWindowDays).toBe(before.settings.pullWindowDays);
    expect((await app.inject({ method: 'GET', url: '/api/settings', headers: ok })).json().settings.theme).toBe('classic');

    const saved = JSON.parse(readFileSync(path.join(cfg.dataDir, 'settings.json'), 'utf8'));
    expect(saved.theme).toBe('classic');
    // A restart reads the settings file again.
    expect(loadConfig({ dataDir: cfg.dataDir }).theme).toBe('classic');
  });

  it('PUT without a theme keeps the saved one; PUT and PATCH refuse unknown themes and keys', async () => {
    const cfg = testConfig();
    const app = await buildApp({ db: testDb(), cfg });
    await app.inject({ method: 'PATCH', url: '/api/settings', headers: ok, payload: { theme: 'classic' } });
    const view = (await app.inject({ method: 'GET', url: '/api/settings', headers: ok })).json();
    const { theme: _omit, ...rest } = view.settings;
    const put = await app.inject({ method: 'PUT', url: '/api/settings', headers: ok, payload: { ...rest, pullWindowDays: 5 } });
    expect(put.statusCode).toBe(200);
    expect(put.json().settings.theme).toBe('classic');
    expect(put.json().settings.pullWindowDays).toBe(5);

    expect((await app.inject({ method: 'PUT', url: '/api/settings', headers: ok, payload: { ...view.settings, theme: 'neon' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/settings', headers: ok, payload: { theme: 'neon' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/settings', headers: ok, payload: { nope: 1 } })).statusCode).toBe(400);
    expect(cfg.theme).toBe('classic');
  });

  it('PATCH still refuses a conflicting combination', async () => {
    const cfg = testConfig({ submitMode: 'auto' });
    const app = await buildApp({ db: testDb(), cfg });
    const res = await app.inject({ method: 'PATCH', url: '/api/settings', headers: ok, payload: { fillMode: 'immediate' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('index.html theme injection', () => {
  it('puts the saved theme in, and anything unknown becomes the default', () => {
    const html = readFileSync('web/index.html', 'utf8');
    expect(html).toContain(`data-theme="${THEME_PLACEHOLDER}"`);
    expect(injectTheme(html, 'classic')).toContain('data-theme="classic"');
    expect(injectTheme(html, 'observe')).toContain('data-theme="observe"');
    expect(injectTheme(html, '"><script>alert(1)</script>')).toContain(`data-theme="${DEFAULT_THEME}"`);
    expect(injectTheme(html, undefined)).not.toContain(THEME_PLACEHOLDER);
    expect(normalizeTheme('$&')).toBe(DEFAULT_THEME);
  });
});

describe('web theme helpers', () => {
  const fakeRoot = () => ({ dataset: {} as Record<string, string | undefined> });
  const storage = (init: Record<string, string> = {}) => {
    const m = new Map(Object.entries(init));
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), map: m };
  };
  const throwing = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };

  it('applyTheme sets data-theme, and ignores invalid values', () => {
    const root = fakeRoot();
    applyTheme('classic', root);
    expect(root.dataset.theme).toBe('classic');
    applyTheme('neon' as never, root);
    expect(root.dataset.theme).toBe(DEFAULT_THEME);
  });

  it('reads and writes localStorage, ignoring invalid values and storage that throws', () => {
    const s = storage({ 'quipply.theme': 'classic' });
    expect(readStoredTheme(s)).toBe('classic');
    expect(readStoredTheme(storage({ 'quipply.theme': 'neon' }))).toBeNull();
    expect(readStoredTheme(throwing)).toBeNull();
    expect(readStoredTheme(undefined)).toBeNull();
    storeTheme('observe', s);
    expect(s.map.get('quipply.theme')).toBe('observe');
    expect(() => storeTheme('classic', throwing)).not.toThrow();
  });

  it('the page theme: the server-injected value wins, then storage, then the default', () => {
    expect(themeFromHtml('classic', 'observe')).toBe('classic');
    expect(themeFromHtml(THEME_PLACEHOLDER, 'classic')).toBe('classic');
    expect(themeFromHtml(THEME_PLACEHOLDER, null)).toBe(DEFAULT_THEME);
    expect(themeFromHtml(undefined, null)).toBe(DEFAULT_THEME);
  });
});
