import { chromium } from 'playwright';
import { assertBrowserAllowed } from './kill-switch';

/** A posting page after its JavaScript has run: the rendered HTML and where the browser ended up. */
export type Rendered = { html: string; finalUrl: string };
/** Renders one page. Tests pass a fake; null means "no browser available". */
export type RenderPage = (url: string) => Promise<Rendered>;

/** Longest a render may take in total (load plus waiting for text). */
export const RENDER_TIMEOUT_MS = 25_000;
/** Stop waiting once the page shows this much text; a posting is usually several thousand characters. */
const ENOUGH_TEXT_CHARS = 1500;

export class BrowserMissingError extends Error {}

/**
 * Open the page in a fresh headless Chromium (no saved profile or cookies), let its JavaScript build the
 * posting, and return the HTML. Images, fonts and media are skipped. Nothing is clicked or typed.
 */
export const renderWithChromium: RenderPage = async (url) => {
  assertBrowserAllowed(); // QUIPPLY_NO_BROWSER=1: scratch and QA servers never open a browser
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Executable doesn't exist|playwright install/i.test(msg)) throw new BrowserMissingError(msg);
    throw err;
  }
  try {
    const context = await browser.newContext();
    await context.route('**/*', (route) =>
      ['image', 'media', 'font'].includes(route.request().resourceType()) ? route.abort() : route.continue(),
    );
    const page = await context.newPage();
    const deadline = Date.now() + RENDER_TIMEOUT_MS;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: RENDER_TIMEOUT_MS });
    const left = () => Math.max(1000, deadline - Date.now());
    // Wait until the page has real text, or the network goes quiet, whichever comes first.
    await Promise.race([
      page.waitForFunction((n) => (document.body?.innerText ?? '').length >= n, ENOUGH_TEXT_CHARS, { timeout: left() }),
      page.waitForLoadState('networkidle', { timeout: left() }),
    ]).catch(() => undefined);
    return { html: await page.content(), finalUrl: page.url() };
  } finally {
    await browser.close();
  }
};
