import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { chromium, type BrowserContext, type Page } from 'playwright';

/**
 * A page to fill in, and how to close it. `show` (off-screen windows only) moves the same window onto the screen,
 * so a filled form can be handed over without refilling. Tests pass their own (offline) opener.
 */
export type PageSession = { page: Page; close: () => Promise<void>; show?: () => Promise<void> };
export type OpenPage = () => Promise<PageSession>;

const SIZE = { width: 1280, height: 1000 };
const OFF_SCREEN = { left: -32000, top: -32000 };
const ON_SCREEN = { left: 80, top: 40 };

/** Keep an off-screen window working at full speed: Chrome otherwise throttles windows it thinks nobody sees. */
const NO_THROTTLE = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];

/**
 * Your installed Chrome (`channel: 'chrome'`) with the app's own profile folder, or Playwright's bundled Chromium when
 * Chrome isn't installed. Never your everyday Chrome profile.
 */
async function launchChrome(dataDir: string, args: string[]): Promise<BrowserContext> {
  const profileDir = path.join(dataDir, 'browser-profile');
  mkdirSync(profileDir, { recursive: true });
  const launch = (channel?: string) => chromium.launchPersistentContext(profileDir, { headless: false, viewport: null, args, ...(channel ? { channel } : {}) });
  return launch('chrome').catch(() => launch());
}

/** Move the page's window. Chrome may restore a saved position from the profile, so this is set after launch too. */
async function placeWindow(context: BrowserContext, page: Page, at: { left: number; top: number }) {
  const cdp = await context.newCDPSession(page);
  try {
    const { windowId } = (await cdp.send('Browser.getWindowForTarget')) as { windowId: number };
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { ...at, ...SIZE } });
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/** A visible window for a takeover started from scratch. */
export function visibleOpener(dataDir: string): OpenPage {
  return async () => {
    const context = await launchChrome(dataDir, []);
    const page = context.pages()[0] ?? (await context.newPage());
    await page.bringToFront().catch(() => undefined);
    return { page, close: () => context.close() };
  };
}

/**
 * Background runs: a real Chrome window placed off-screen, so nothing shows while it fills. If the run ends needing
 * you, the window is kept and `show()` brings that same filled form onto the screen for the takeover.
 */
export function offScreenOpener(dataDir: string): OpenPage {
  return async () => {
    const context = await launchChrome(dataDir, [`--window-position=${OFF_SCREEN.left},${OFF_SCREEN.top}`, `--window-size=${SIZE.width},${SIZE.height}`, ...NO_THROTTLE]);
    const page = context.pages()[0] ?? (await context.newPage());
    await placeWindow(context, page, OFF_SCREEN).catch(() => undefined);
    return {
      page,
      close: () => context.close(),
      show: async () => {
        await placeWindow(context, page, ON_SCREEN);
        await page.bringToFront();
      },
    };
  };
}
