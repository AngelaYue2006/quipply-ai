/**
 * The browser window the fill demo drives. fill.ts only talks to the FormPage interface, so tests use a fake page
 * and never open a browser.
 *
 * Greenhouse's hosted form (job-boards.greenhouse.io, inspected 2026-12-02 on a real posting):
 * - text fields are <input id="<field name>">, e.g. first_name, question_20884299004;
 * - choices are react-select widgets: <input role="combobox" id="<field name>">, options rendered on click as
 *   [id^="react-select-<field name>-option-"];
 * - the location field is the combobox #candidate-location (an autocomplete), and the phone has a #country combobox;
 * - the Submit button is a plain <button type="submit">. Nothing here ever touches it.
 */
export type Mark = 'needs_you' | 'your_call' | 'failed';

export interface FormPage {
  /** Is there an element with this id on the page? */
  has(id: string): Promise<boolean>;
  /** Type a value into a text field; true when the field reads back the same value. */
  fillText(id: string, value: string): Promise<boolean>;
  /** Open a choice widget and click the first option `accept` agrees to; returns the option's text, or null. */
  choose(id: string, accept: (option: string) => boolean, typeFirst?: string): Promise<string | null>;
  /** Outline a field so you can find it in the window. */
  mark(id: string, kind: Mark, note: string): Promise<void>;
  /** Scroll a field into view. */
  scrollTo(id: string): Promise<void>;
  /** Done: lift the request block so you can submit yourself, and bring the window to the front. */
  handOver(): Promise<void>;
}

export type OpenForm = (url: string) => Promise<FormPage>;

/** Element ids on the hosted page that differ from the API's field names. */
export const PAGE_ID: Record<string, string> = { location: 'candidate-location' };

const COLORS: Record<Mark, string> = { needs_you: '#f59e0b', your_call: '#38bdf8', failed: '#ef4444' };

let current: import('playwright').Browser | null = null;

/**
 * The real window: your installed Chrome (channel "chrome"), visible, with a fresh temporary profile (no cookies,
 * logins or history from your own Chrome). While the app fills, every request other than GET/HEAD/OPTIONS is
 * aborted, so nothing can be submitted even by accident. handOver() lifts that block. Only one window at a time:
 * opening a new one closes the previous one.
 */
export const openFormInChrome: OpenForm = (url) => openForm(url, {});

/**
 * Options for checks run from a script: headless (no window) and a hook that gets the page after hand-over, e.g. for
 * a screenshot. The app itself always uses a visible window.
 */
export async function openForm(url: string, opts: { headless?: boolean; afterHandOver?: (page: import('playwright').Page) => Promise<void> }): Promise<FormPage> {
  const { chromium } = await import('playwright');
  if (current) await current.close().catch(() => undefined);
  const browser = await chromium.launch({ channel: 'chrome', headless: opts.headless ?? false, args: ['--start-maximized'] });
  current = browser;
  browser.on('disconnected', () => {
    if (current === browser) current = null;
  });
  const context = await browser.newContext(opts.headless ? { viewport: { width: 1280, height: 900 } } : { viewport: null });
  const page = await context.newPage();
  const blockWrites = (route: import('playwright').Route) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method()) ? route.continue() : route.abort('blockedbyclient');
  await page.route('**/*', blockWrites);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await page.waitForSelector('[id="first_name"]', { timeout: 30_000 });

  const byId = (id: string) => page.locator(`[id="${id.replace(/"/g, '\\"')}"]`);
  return {
    has: async (id) => (await byId(id).count()) > 0,
    async fillText(id, value) {
      const el = byId(id).first();
      await el.scrollIntoViewIfNeeded();
      await el.fill(value);
      return (await el.inputValue()) === value;
    },
    async choose(id, accept, typeFirst) {
      const el = byId(id).first();
      await el.scrollIntoViewIfNeeded();
      await el.click();
      if (typeFirst) await el.pressSequentially(typeFirst, { delay: 35 });
      const options = page.locator(`[id^="react-select-${id}-option-"]`);
      try {
        await options.first().waitFor({ state: 'visible', timeout: typeFirst ? 8_000 : 4_000 });
      } catch {
        await page.keyboard.press('Escape');
        return null;
      }
      const texts = (await options.allTextContents()).map((t) => t.trim());
      const i = texts.findIndex(accept);
      if (i < 0) {
        await page.keyboard.press('Escape');
        return null;
      }
      await options.nth(i).click();
      return texts[i]!;
    },
    async mark(id, kind, note) {
      await byId(id)
        .first()
        .evaluate(
          (el, [color, title]) => {
            const box = (el.closest('.field-wrapper, .select, .text-input-wrapper, fieldset') as HTMLElement | null) ?? el.parentElement?.parentElement ?? (el as HTMLElement);
            box.style.outline = `3px solid ${color}`;
            box.style.outlineOffset = '4px';
            box.style.borderRadius = '6px';
            box.title = title!;
          },
          [COLORS[kind], note] as const,
        )
        .catch(() => undefined);
    },
    async scrollTo(id) {
      await byId(id).first().scrollIntoViewIfNeeded().catch(() => undefined);
    },
    async handOver() {
      await page.unroute('**/*', blockWrites);
      await page.bringToFront();
      await opts.afterHandOver?.(page);
    },
  };
}
