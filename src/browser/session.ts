import path from 'node:path';
import os from 'node:os';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { chromium, type Browser, type Page } from 'playwright';
import { browserWsUrl, listTargets, RawCdp, RawPage } from './cdp-raw';
import { assertBrowserAllowed } from './kill-switch';

/**
 * The browser the app fills forms in (docs/research/anti-bot-detection.md §4.1–4.2).
 *
 * The app launches your installed Chrome itself, with its own profile folder (never your everyday profile) and only
 * these switches: a local debugging port, `--disable-blink-features=AutomationControlled` (so `navigator.webdriver`
 * is false), first-run suppression and the window position. None of Playwright's ~35 default switches, no
 * `--no-sandbox`, no `--enable-automation`. No stealth scripts and no fingerprint changes: everything else is the
 * real browser. CAPTCHAs are never solved.
 *
 * Playwright connects over CDP only while it fills. While connected, CDP's Runtime domain is on, which hCaptcha can
 * detect; so before a takeover (you may solve a CAPTCHA) and before an approved submit, the app disconnects
 * (`detach()`) and the page's probe reads clean again within about a second. After that only `raw()` is used: plain
 * mouse input and value-only evaluation that never enable Runtime.
 */
export type PageSession = {
  /** The page while attached. After detach(), call attach() first. */
  readonly page: Page;
  close: () => Promise<void>;
  /** Off-screen windows: move the same window onto the screen. */
  show?: () => Promise<void>;
  /** Own-launched Chrome: disconnect Playwright, keeping the window and page alive. */
  detach?: () => Promise<void>;
  /** Own-launched Chrome: reconnect Playwright to the same page. */
  attach?: () => Promise<Page>;
  /** Own-launched Chrome: a Runtime-free client for the page (use after detach()). */
  raw?: () => Promise<RawPage>;
  /** Own-launched Chrome: whether Playwright is connected. */
  attached?: () => boolean;
};
export type OpenPage = () => Promise<PageSession>;

const SIZE = { width: 1280, height: 1000 };
const OFF_SCREEN = { left: -32000, top: -32000 };
export const ON_SCREEN = { left: 80, top: 40 };

/** Keep an off-screen window working at full speed: Chrome otherwise throttles windows it thinks nobody sees. */
const NO_THROTTLE = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];

export type Placement = 'offscreen' | 'onscreen' | 'headless';

/** The switches the app's own launch uses, in full (tests check this list). */
export function chromeArgs(profileDir: string, placement: Placement): string[] {
  const at = placement === 'offscreen' ? OFF_SCREEN : ON_SCREEN;
  return [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--disable-blink-features=AutomationControlled',
    '--no-first-run',
    '--no-default-browser-check',
    `--window-position=${at.left},${at.top}`,
    `--window-size=${SIZE.width},${SIZE.height}`,
    ...(placement === 'offscreen' ? NO_THROTTLE : []),
    // Tests only: no window at all.
    ...(placement === 'headless' ? ['--headless=new'] : []),
    'about:blank',
  ];
}

/** Your installed Chrome, else Playwright's bundled Chromium. CHROME_PATH overrides. */
export function findChrome(): string {
  const env = process.env.CHROME_PATH;
  if (env && existsSync(env)) return env;
  const candidates =
    process.platform === 'win32'
      ? [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
          .filter((x): x is string => Boolean(x))
          .map((base) => path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'];
  return candidates.find((c) => existsSync(c)) ?? chromium.executablePath();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Start Chrome and wait for its DevTools port (written by Chrome to the profile's DevToolsActivePort file). */
async function spawnChrome(profileDir: string, placement: Placement): Promise<{ proc: ChildProcess; port: number }> {
  assertBrowserAllowed();
  mkdirSync(profileDir, { recursive: true });
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  rmSync(portFile, { force: true });
  const proc = spawn(findChrome(), chromeArgs(profileDir, placement), { stdio: 'ignore', windowsHide: placement !== 'onscreen' });
  let exited = false;
  proc.on('exit', () => {
    exited = true;
  });
  for (let waited = 0; waited < 20_000; waited += 100) {
    if (existsSync(portFile)) {
      const port = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
      if (port > 0) return { proc, port };
    }
    if (exited) throw new Error("The app's browser is already open (or Chrome failed to start). Close its window and try again.");
    await sleep(100);
  }
  proc.kill();
  throw new Error('Chrome did not start in time.');
}

async function browserCall<T>(port: number, method: string, params: Record<string, unknown>): Promise<T> {
  const cdp = await RawCdp.connect(await browserWsUrl(port));
  try {
    return await cdp.send<T>(method, params);
  } finally {
    cdp.close();
  }
}

/** Move a page's window with the browser-level DevTools endpoint (works attached or not). */
async function placeWindow(port: number, targetId: string, at: { left: number; top: number }) {
  const { windowId } = await browserCall<{ windowId: number }>(port, 'Browser.getWindowForTarget', { targetId });
  await browserCall(port, 'Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  await browserCall(port, 'Browser.setWindowBounds', { windowId, bounds: { ...at, ...SIZE } });
}

/** Launch the app's own Chrome and connect Playwright to its first tab. */
export async function launchSession(dataDir: string, placement: Placement): Promise<PageSession> {
  assertBrowserAllowed(); // QUIPPLY_NO_BROWSER=1: scratch and QA servers never open a browser
  const profileDir = path.join(dataDir, 'browser-profile');
  const { proc, port } = await spawnChrome(profileDir, placement);
  const targetId = (await listTargets(port)).find((t) => t.type === 'page')?.id;
  if (!targetId) {
    proc.kill();
    throw new Error('Chrome started without a tab.');
  }
  let browser: Browser | null = null;
  let page: Page | null = null;

  const attach = async (): Promise<Page> => {
    if (browser?.isConnected() && page && !page.isClosed()) return page;
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    // The same tab: Playwright's guid differs per connection, so match by DevTools target id.
    let found: Page | null = null;
    for (const p of context.pages()) {
      const s = await context.newCDPSession(p);
      const info = (await s.send('Target.getTargetInfo').catch(() => null)) as { targetInfo?: { targetId: string } } | null;
      await s.detach().catch(() => undefined);
      if (info?.targetInfo?.targetId === targetId) found = p;
    }
    if (!found) throw new Error('The form window is gone.');
    page = found;
    return page;
  };
  const detach = async () => {
    const b = browser;
    browser = null;
    page = null;
    // Over CDP, close() only disconnects: Chrome and the page stay as they are.
    if (b) await b.close().catch(() => undefined);
  };
  const close = async () => {
    await detach();
    await browserCall(port, 'Browser.close', {}).catch(() => undefined);
    for (let i = 0; i < 30 && proc.exitCode === null; i++) await sleep(100);
    if (proc.exitCode === null) proc.kill();
  };

  await attach();
  if (placement !== 'headless') await placeWindow(port, targetId, placement === 'offscreen' ? OFF_SCREEN : ON_SCREEN).catch(() => undefined);

  return {
    get page() {
      if (!page) throw new Error('Not connected to the form window (detached).');
      return page;
    },
    close,
    detach,
    attach,
    attached: () => Boolean((browser as Browser | null)?.isConnected()),
    raw: () => RawPage.open(port, targetId),
    show: placement === 'headless' ? undefined : () => placeWindow(port, targetId, ON_SCREEN),
  };
}

/** Background runs: a real Chrome window placed off-screen, so nothing shows while it fills. `show()` hands it over. */
export function offScreenOpener(dataDir: string): OpenPage {
  return async () => (assertBrowserAllowed(), launchSession(dataDir, 'offscreen'));
}

/** A window on the screen: a takeover started from scratch, or a run that may submit by itself (research S6). */
export function visibleOpener(dataDir: string): OpenPage {
  return async () => (assertBrowserAllowed(), launchSession(dataDir, 'onscreen'));
}

/** Tests and harness checks: the same launch without any window. */
export function headlessOpener(dataDir: string): OpenPage {
  return async () => (assertBrowserAllowed(), launchSession(dataDir, 'headless'));
}
