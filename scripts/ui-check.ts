/**
 * Dashboard UI check: visits every screen headless, exercises the main interactions, and records
 * console errors, failed requests, horizontal overflow, covered controls, clipped text and unnamed controls.
 * Screenshots plus a JSON and Markdown summary go to --out.
 *
 *   corepack pnpm test:ui -- --base http://127.0.0.1:5273 --out <folder> [--pass name]
 *
 * Needs a running dev server, ideally on a scratch DATA_DIR seeded by scripts/ui-seed.ts. Only talks to
 * localhost: every other request is blocked and reported. Never clicks anything that fills or submits an
 * application, scores a job, or fetches from a job site. Exits 1 on console errors, failed requests or overflow.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { summarize, type Finding, type StepResult } from './ui-check-lib';
import { buildDeck } from '../src/shared/swipe';
import type { JobRow } from '../src/shared/job';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const base = arg('base', process.env.UI_BASE ?? 'http://127.0.0.1:5273').replace(/\/$/, '');
const pass = arg('pass', 'latest');
/** --theme classic|observe: saves that theme on the checked (scratch) server and in the browser before each viewport. */
const themeArg = arg('theme', '');
if (themeArg && !['classic', 'observe'].includes(themeArg)) {
  console.error(`--theme must be classic or observe, not ${themeArg}`);
  process.exit(2);
}
const out = path.resolve(arg('out', path.join(os.tmpdir(), 'quipply-ui-check')), pass);
const baseUrl = new URL(base);
if (!['127.0.0.1', 'localhost'].includes(baseUrl.hostname)) {
  console.error(`Refusing to check ${base}: only localhost is allowed.`);
  process.exit(2);
}
const isLocal = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'data:' || u.protocol === 'blob:' || ['127.0.0.1', 'localhost'].includes(u.hostname);
  } catch {
    return false;
  }
};

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

/** Runs in the page: layout and accessibility checks for what's on screen now. */
function pageChecks(): Finding[] {
  const found: Finding[] = [];
  const describe = (el: Element) => {
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 3).join('.')}` : '';
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 50);
    return `${el.tagName.toLowerCase()}${id}${cls}${text ? ` "${text}"` : ''}`;
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    // Screen-reader-only text (1px, clipped) is meant to be invisible.
    if (r.width <= 1 || r.height <= 1 || s.clipPath.startsWith('inset(50%') || s.clip.startsWith('rect(0')) return false;
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  /** Is the point inside every scroll container around el? Outside means el is scrolled out of view, not covered. */
  const inView = (el: Element, x: number, y: number) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (!/(auto|scroll|hidden|clip)/.test(`${s.overflowX} ${s.overflowY}`)) continue;
      const r = p.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
    }
    return true;
  };
  // A modal dialog covers the page on purpose: then only check inside it.
  const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
  const scope: ParentNode = dialog ?? document;

  // 1. The page itself scrolls sideways.
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) found.push({ kind: 'overflow', detail: `page is ${doc.scrollWidth}px wide in a ${doc.clientWidth}px viewport` });

  // 2. Elements sticking out past the viewport's right edge without a scroll container that clips them.
  const clipsX = (el: Element | null): boolean => {
    for (let p = el?.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === 'hidden' || o === 'auto' || o === 'scroll' || o === 'clip') return true;
    }
    return false;
  };
  const wide: string[] = [];
  for (const el of Array.from(scope.querySelectorAll('body *'))) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth + 1 && r.left < window.innerWidth && !clipsX(el)) wide.push(`${describe(el)} (right edge ${Math.round(r.right)}px)`);
    if (wide.length >= 5) break;
  }
  for (const w of wide) found.push({ kind: 'overflow', detail: w });

  // 3. Controls with no accessible name.
  const named = (el: Element) => {
    const aria = el.getAttribute('aria-label') ?? '';
    const by = el.getAttribute('aria-labelledby');
    const byText = by ? by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ') : '';
    const id = el.getAttribute('id');
    const forLabel = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent ?? '' : '';
    const wrapping = el.closest('label')?.textContent ?? '';
    const own = el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' ? '' : el.textContent ?? '';
    const alt = Array.from(el.querySelectorAll('img[alt]')).map((i) => i.getAttribute('alt')).join(' ');
    const title = el.getAttribute('title') ?? '';
    return [aria, byText, forLabel, wrapping, own, alt, title].some((t) => t.trim().length > 0);
  };
  const controls = Array.from(scope.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"]')).filter(visible);
  for (const el of controls.filter((c) => !named(c)).slice(0, 8)) found.push({ kind: 'a11y', detail: `no accessible name: ${describe(el)}` });

  // 4. Controls covered by something else at their center (can't be clicked).
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight || !inView(el, x, y)) continue;
    // Cards stacked behind the top one are inert on purpose.
    if (el.closest('[inert]') || getComputedStyle(el).pointerEvents === 'none') continue;
    const top = document.elementFromPoint(x, y);
    if (!top || el.contains(top) || top.contains(el) || top.closest('label')?.contains(el)) continue;
    if (el.closest('label') && el.closest('label')!.contains(top)) continue;
    found.push({ kind: 'covered', detail: `${describe(el)} is covered by ${describe(top)}` });
    if (found.filter((f) => f.kind === 'covered').length >= 5) break;
  }

  // 5. Text cut off without an ellipsis or line clamp (clipped mid-word with no hint).
  let clipped = 0;
  for (const el of Array.from(scope.querySelectorAll('p, span, h1, h2, h3, button, a, label, strong, li'))) {
    if (!visible(el) || !el.childNodes.length || el.children.length > 2) continue;
    const s = getComputedStyle(el);
    if (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none' || s.overflowX === 'auto' || s.overflowX === 'scroll') continue;
    const he = el as HTMLElement;
    const hidden = s.overflow === 'hidden' || s.overflowX === 'hidden' || s.overflowY === 'hidden';
    if (hidden && (he.scrollWidth > he.clientWidth + 2 || he.scrollHeight > he.clientHeight + 2) && (el.textContent ?? '').trim()) {
      found.push({ kind: 'clipped', detail: `text cut off: ${describe(el)}` });
      if (++clipped >= 5) break;
    }
  }

  // 1b. The document itself must never scroll (each page scrolls inside its own container).
  const se = document.scrollingElement ?? doc;
  // Classic keeps its old phone Swipe layout (the page grows and the document scrolls) so it stays byte-identical: a warning there.
  if (se.scrollHeight > window.innerHeight + 1) found.push({ kind: document.documentElement.dataset.theme === 'classic' ? 'scroll-classic' : 'scroll', detail: `document is ${se.scrollHeight}px tall in a ${window.innerHeight}px viewport` });

  // 6b. Observe theme: primary actions are at least 40px tall (44px on phones).
  if (document.documentElement.dataset.theme === 'observe') {
    const min = window.innerWidth < 600 ? 44 : 40;
    for (const el of Array.from(scope.querySelectorAll('[data-ui="button"][data-variant="primary"]')).filter(visible).slice(0, 20)) {
      const r = el.getBoundingClientRect();
      if (r.height < min - 0.5) found.push({ kind: 'primary-target', detail: `${Math.round(r.width)}×${Math.round(r.height)}px primary control (min ${min}px): ${describe(el)}` });
    }
  }

  // 6. Touch targets under 24px on small screens (WCAG 2.2 minimum), reported as a warning.
  if (window.innerWidth < 600) {
    const small = controls.filter((c) => {
      const r = c.getBoundingClientRect();
      // A job board row is clickable as a whole, so the title inside it isn't the only target.
      return (r.width < 24 || r.height < 24) && c.tagName !== 'INPUT' && !c.closest('[role="row"]');
    });
    for (const el of small.slice(0, 5)) {
      const r = el.getBoundingClientRect();
      found.push({ kind: 'target', detail: `${Math.round(r.width)}×${Math.round(r.height)}px tap target: ${describe(el)}` });
    }
  }
  return found;
}

/**
 * Runs in the page: the computed style and box of every rendered element (and its ::before/::after), keyed by
 * its DOM path. scripts/ui-compare.ts diffs two passes of these to prove a restyle left a theme unchanged.
 */
function styleDump(): { props: string[]; elements: Record<string, (string | number)[]> } {
  const props = [
    'color', 'background-color', 'background-image', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-style', 'border-bottom-style',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'box-shadow', 'outline-color', 'outline-style', 'outline-width', 'outline-offset', 'font-family', 'font-size', 'font-weight',
    'font-style', 'line-height', 'letter-spacing', 'text-transform', 'text-decoration-color', 'opacity', 'fill', 'stroke',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'display', 'position', 'backdrop-filter', 'transform', 'filter',
    'visibility', 'z-index', 'overflow-x', 'overflow-y', 'accent-color', 'caret-color', 'transition-property',
  ];
  const elements: Record<string, (string | number)[]> = {};
  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    for (let e: Element | null = el; e && e !== document.documentElement; e = e.parentElement) {
      const parent: Element | null = e.parentElement;
      const i = parent ? Array.prototype.indexOf.call(parent.children, e) : 0;
      parts.unshift(`${e.tagName.toLowerCase()}:${i}`);
    }
    return parts.join('>') || 'html';
  };
  const all = [document.documentElement, ...Array.from(document.querySelectorAll('body, body *'))];
  for (const el of all) {
    const s = getComputedStyle(el);
    if (s.display === 'none') continue;
    const r = el.getBoundingClientRect();
    const key = pathOf(el);
    // What the element is (class and its own text): a different signature means different content, not a restyle.
    const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join('').trim().slice(0, 60);
    const sig = `${el.getAttribute('class') ?? ''}|${own}`;
    elements[key] = [...props.map((p) => s.getPropertyValue(p)), Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10, sig];
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo);
      if (ps.content === 'none' || ps.content === 'normal' || ps.display === 'none') continue;
      elements[`${key}${pseudo}`] = [...props.map((p) => ps.getPropertyValue(p)), 0, 0, 0, 0, `${sig}|${ps.content}`];
    }
  }
  return { props: [...props, 'x', 'y', 'width', 'height', 'sig'], elements };
}

type Ctx = { page: Page; context: BrowserContext; viewport: (typeof VIEWPORTS)[number] };
type Step = { name: string; run: (c: Ctx) => Promise<void> };

const settle = async (page: Page, ms = 400) => {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => !document.body.innerText.match(/Loading (jobs|details|your)…/), undefined, { timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(ms);
};
/** A full page load each time: changing only the hash would keep the previous screen's state (filters, panels). */
let loads = 0;
const go = async (page: Page, hash: string) => {
  await page.goto(`${base}/?load=${++loads}${hash}`);
  await settle(page);
};

/** Open a job's panel from the board by searching for its company. */
const openJob = async (page: Page, company: string) => {
  await go(page, '#/jobs');
  await page.getByLabel('Search company or title').fill(company);
  await page.locator('.job-title').first().click();
  await page.locator('.job-detail').waitFor();
  await settle(page, 600);
};

/** Serve a local API response with changes, for states that only exist while a browser window is open. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockJson = (page: Page, url: string, change: (body: any) => unknown) =>
  page.route(url, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    return route.fulfill({ response: res, json: change(await res.json()) });
  });

/** How many jobs are Interested, read from the local API with the page's own token (no change). */
const interestedCount = (page: Page) =>
  page.evaluate(async () => {
    const token = document.querySelector('meta[name="quipply-token"]')?.getAttribute('content') ?? '';
    const res = await fetch('/api/jobs?includeClosed=1', { headers: { 'x-quipply-token': token } });
    const body = (await res.json()) as { jobs: { userStatus: string }[] };
    return body.jobs.filter((j) => j.userStatus === 'interested').length;
  });

/** The open jobs, read from the local API with the page's own token (no change). */
const openJobs = (page: Page) =>
  page.evaluate(async () => {
    const token = document.querySelector('meta[name="quipply-token"]')?.getAttribute('content') ?? '';
    const res = await fetch('/api/jobs?includeClosed=0', { headers: { 'x-quipply-token': token } });
    return ((await res.json()) as { jobs: unknown[] }).jobs;
  }) as Promise<JobRow[]>;

const topCardLabel = (page: Page) => page.locator('.swipe-drag .swipe-card').getAttribute('aria-label');

const STEPS: Step[] = [
  { name: 'jobs', run: async ({ page }) => go(page, '#/jobs') },
  {
    name: 'jobs-all-platforms',
    run: async ({ page }) => {
      await page.getByRole('button', { name: 'Show all platforms' }).click();
      await settle(page);
    },
  },
  {
    name: 'jobs-sort-score',
    run: async ({ page }) => {
      await page.getByRole('button', { name: /^Sort by Match score/ }).click();
      await settle(page);
    },
  },
  {
    name: 'jobs-filters-open',
    run: async ({ page }) => {
      await page.getByRole('button', { name: /^Filters/ }).click();
      await page.getByPlaceholder('City, state, or country').fill('CA');
      await settle(page);
    },
  },
  {
    name: 'jobs-search-empty',
    run: async ({ page }) => {
      await go(page, '#/jobs');
      await page.getByLabel('Search company or title').fill('zzzz no such job');
      await settle(page);
    },
  },
  {
    name: 'jobs-panel',
    run: async ({ page }) => {
      await go(page, '#/jobs');
      await page.getByRole('button', { name: 'Show all platforms' }).click();
      await page.getByRole('button', { name: /^Sort by Match score/ }).click();
      await page.locator('.job-title').first().click();
      await page.locator('.job-detail').waitFor();
      await settle(page, 700);
    },
  },
  {
    name: 'jobs-panel-application',
    run: async ({ page }) => {
      await go(page, '#/jobs');
      await page.getByLabel('Search company or title').fill('SharkNinja');
      await page.locator('.job-title').first().click();
      await page.locator('.job-detail').waitFor();
      await settle(page, 700);
      // Scroll the panel to the application section without pressing any of its buttons.
      await page.locator('.job-detail').getByText(/application/i).last().scrollIntoViewIfNeeded().catch(() => undefined);
      await settle(page, 300);
    },
  },
  {
    name: 'jobs-panel-closed',
    run: async ({ page }) => {
      await page.keyboard.press('Escape');
      await settle(page);
      if (await page.locator('.job-detail').count()) throw new Error('Escape did not close the job panel');
    },
  },
  {
    name: 'bulk-confirm',
    run: async ({ page }) => {
      // Five rows selected, then Mark interested: a confirm box must appear. Only Cancel is pressed.
      await go(page, '#/jobs');
      // Five rows that aren't Interested yet, so the confirm box must show (only changing jobs count).
      const rows = page.getByRole('row').filter({ has: page.getByRole('checkbox', { name: /^Select .+ at / }) }).filter({ hasNotText: /interested/i });
      for (let i = 0; i < 5; i++) await rows.nth(i).getByRole('checkbox').check();
      const before = await interestedCount(page);
      await page.getByRole('button', { name: 'Mark interested' }).click();
      await page.getByRole('region', { name: 'Confirm bulk change' }).waitFor({ timeout: 3000 });
      await settle(page);
      if ((await interestedCount(page)) !== before) throw new Error('Mark interested changed jobs before the confirm');
    },
  },
  {
    name: 'bulk-cancel',
    run: async ({ page }) => {
      await page.getByRole('region', { name: 'Confirm bulk change' }).getByRole('button', { name: 'Cancel' }).click();
      await settle(page);
      if (await page.getByRole('region', { name: 'Confirm bulk change' }).count()) throw new Error('Cancel did not close the confirm box');
      await page.locator('.bulk-actions').getByRole('button', { name: 'Clear', exact: true }).click();
      await settle(page);
    },
  },
  {
    name: 'jobs-sort-recommended',
    run: async ({ page }) => {
      // The board opens in the Recommended order, with a header and count before each tier.
      await go(page, '#/jobs');
      if ((await page.getByLabel('Sort jobs').inputValue()) !== 'recommended') throw new Error('the board does not open on Recommended');
      const headers = await page.locator('.group-header').allTextContents();
      if (!headers.length || !/^Strong match\s*\d+/.test(headers[0]!)) throw new Error(`no tier headers with counts (got ${JSON.stringify(headers.slice(0, 3))})`);
    },
  },
  {
    name: 'jobs-filter-overridden',
    run: async ({ page }) => {
      await go(page, '#/jobs');
      // The seeded override is a Simplify listing, outside the board's default Greenhouse and Lever scope.
      await page.getByRole('button', { name: 'Show all platforms' }).click();
      await page.getByLabel('Eligibility filter').selectOption('overridden');
      await settle(page);
      const rows = page.getByRole('row').filter({ has: page.getByRole('checkbox', { name: /^Select .+ at / }) });
      if ((await rows.count()) < 1) throw new Error('the Overridden filter shows no job (the seed overrides one)');
      if (!(await page.locator('.group-header').first().textContent())?.startsWith('Eligible by your override')) throw new Error('overridden jobs are not in their own tier');
    },
  },
  { name: 'swipe', run: async ({ page }) => go(page, '#/swipe') },
  {
    name: 'swipe-score-first',
    run: async ({ page }) => {
      // A fresh deck opens on the top Recommended card, with its details from the list: no per-card request.
      await page.evaluate(() => {
        try {
          localStorage.removeItem('quipply.swipe.v1');
        } catch {
          // storage blocked: the deck starts fresh anyway
        }
      });
      const perCard: string[] = [];
      const onRequest = (r: { url: () => string; method: () => string }) => {
        if (/\/api\/jobs\/\d+/.test(r.url()) && r.method() === 'GET') perCard.push(r.url());
      };
      page.on('request', onRequest);
      await go(page, '#/swipe');
      await page.locator('.swipe-drag .swipe-card').waitFor();
      await settle(page, 600);
      page.off('request', onRequest);
      const expected = buildDeck(await openJobs(page))[0]!;
      const label = await topCardLabel(page);
      if (label !== `${expected.title} at ${expected.company}`) throw new Error(`top card is "${label}", expected "${expected.title} at ${expected.company}"`);
      if (perCard.length) throw new Error(`per-card requests: ${perCard.join(', ')}`);
      if (!(await page.locator('.swipe-drag .tier-badge').count())) throw new Error('no tier badge on the top card');
    },
  },
  {
    name: 'swipe-persist',
    run: async ({ page }) => {
      // Five swipes, the board, and back: the same next card. Then a reload: still the same.
      for (let i = 0; i < 5; i++) {
        await page.getByRole('button', { name: 'Skip', exact: true }).click();
        await page.waitForTimeout(450);
      }
      const next = await topCardLabel(page);
      // In-app navigation (no reload): the Swipe page unmounts and mounts again.
      await page.evaluate(() => (window.location.hash = '#/jobs'));
      await page.locator('.jobs-page').waitFor();
      await settle(page);
      await page.evaluate(() => (window.location.hash = '#/swipe'));
      await page.locator('.swipe-drag .swipe-card').waitFor();
      await settle(page);
      if ((await topCardLabel(page)) !== next) throw new Error(`after the board, the top card is "${await topCardLabel(page)}", not "${next}"`);
      await page.reload();
      await page.locator('.swipe-drag .swipe-card').waitFor();
      await settle(page);
      if ((await topCardLabel(page)) !== next) throw new Error(`after a reload, the top card is "${await topCardLabel(page)}", not "${next}"`);
      if (!/^5 of \d+ reviewed/.test((await page.locator('.swipe-progress').getByText(/reviewed/).first().textContent())?.trim() ?? '')) throw new Error('the deck progress was not kept');
    },
  },
  {
    name: 'swipe-right-left-undo',
    run: async ({ page }) => {
      const title = async () => (await page.locator('.swipe-drag .swipe-card h2').textContent()) ?? '';
      const first = await title();
      await page.getByRole('button', { name: 'Interested', exact: true }).click();
      await page.waitForTimeout(500);
      const second = await title();
      if (second === first) throw new Error('Interested did not advance the deck');
      await page.getByRole('button', { name: 'Skip', exact: true }).click();
      await page.waitForTimeout(500);
      await page.getByRole('button', { name: 'Undo last swipe' }).click();
      await page.waitForTimeout(500);
      if ((await title()) !== second) throw new Error('Undo did not bring the skipped card back');
      await settle(page);
    },
  },
  {
    name: 'swipe-keyboard-drag',
    run: async ({ page }) => {
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(450);
      await page.keyboard.press('z');
      await page.waitForTimeout(450);
      // Drag the top card a little (not a swipe): it must spring back.
      const card = page.locator('.swipe-drag');
      const box = await card.boundingBox();
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 });
        await page.mouse.up();
      }
      await settle(page);
    },
  },
  {
    name: 'swipe-key-repeat',
    run: async ({ page }) => {
      // A held arrow key: one real keydown, then 30 repeat events. At most one job may change, and the banner shows.
      await go(page, '#/swipe');
      const before = await interestedCount(page);
      await page.keyboard.down('ArrowRight');
      await page.evaluate(() => {
        for (let i = 0; i < 30; i++) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', repeat: true }));
      });
      await page.keyboard.up('ArrowRight');
      await page.waitForTimeout(800);
      const changed = (await interestedCount(page)) - before;
      if (changed > 1) throw new Error(`a held key marked ${changed} jobs Interested`);
      await page.locator('.swipe-slow-down').waitFor({ timeout: 2000 });
      await settle(page, 200);
    },
  },
  { name: 'applying', run: async ({ page }) => go(page, '#/applying') },
  {
    name: 'ready-to-fill',
    run: async ({ page }) => {
      // The tray lists the seeded Interested jobs; Start filling opens a confirm box. The check never confirms.
      await go(page, '#/applying');
      await page.getByRole('heading', { name: /^Ready to fill/ }).scrollIntoViewIfNeeded();
      if (!(await page.getByRole('checkbox', { name: /^Fill Fakeco Labs/ }).count())) throw new Error('the seeded job is not in Ready to fill');
      await page.getByRole('button', { name: /^Start filling \d+ applications?$/ }).click();
      await page.getByRole('region', { name: 'Confirm filling' }).waitFor({ timeout: 3000 });
      await settle(page);
    },
  },
  {
    name: 'ready-to-fill-not-yet',
    run: async ({ page }) => {
      await page.getByRole('region', { name: 'Confirm filling' }).getByRole('button', { name: 'Not yet' }).click();
      await settle(page);
      if (await page.getByRole('region', { name: 'Confirm filling' }).count()) throw new Error('"Not yet" did not close the confirm box');
    },
  },
  {
    name: 'applying-earlier-runs',
    run: async ({ page }) => {
      await page.getByRole('button', { name: /^Show \d+ earlier runs?$/ }).first().click();
      await settle(page);
      if (!(await page.getByRole('button', { name: /^Hide \d+ earlier run/ }).count())) throw new Error('earlier runs did not expand');
    },
  },
  {
    name: 'applying-queue',
    run: async ({ page }) => {
      await go(page, '#/applying');
      // The Queue section: pending items, then the finished ones expanded. Never Resume or the queue buttons.
      await page.getByRole('heading', { name: 'Queue' }).scrollIntoViewIfNeeded();
      await page.getByRole('button', { name: /^Show \d+ finished$/ }).click();
      if (!(await page.getByRole('button', { name: /^Hide \d+ finished$/ }).count())) throw new Error('finished queue items did not expand');
    },
  },
  {
    name: 'applying-remove',
    run: async ({ page, viewport }) => {
      // Removes one seeded EARLIER run (desktop pass only, so the phone pass sees the same rows). Never a job's latest
      // run: removing a filled form that waits for you would free a slot under the queue's waiting cap.
      if (viewport.name !== 'desktop') return;
      const waiting = async () => (await page.evaluate(async () => {
        const token = document.querySelector('meta[name="quipply-token"]')?.getAttribute('content') ?? '';
        return (await (await fetch('/api/queue', { headers: { 'x-quipply-token': token } })).json()) as { counts: { waitingForYou: number } };
      })).counts.waitingForYou;
      const waitingBefore = await waiting();
      await page.getByRole('button', { name: /^Show \d+ earlier runs?$/ }).first().click();
      const earlier = page.locator('li li').getByRole('button', { name: 'Remove', exact: true });
      const before = await earlier.count();
      if (!before) throw new Error('no earlier run to remove');
      await earlier.first().click();
      await page.waitForTimeout(800);
      await settle(page);
      const after = await page.locator('li li').getByRole('button', { name: 'Remove', exact: true }).count();
      if (after >= before) throw new Error(`Remove did not remove a run (${before} → ${after})`);
      if ((await waiting()) !== waitingBefore) throw new Error('Remove changed the number of forms waiting for you');
    },
  },
  {
    name: 'panel-unverified',
    run: async ({ page }) => {
      await openJob(page, 'SharkNinja');
      await page.getByRole('heading', { name: 'Fill the form' }).scrollIntoViewIfNeeded();
      await settle(page);
      if (!(await page.locator('.job-detail').getByText('check it', { exact: true }).count())) throw new Error('no "check it" badge for unverified fields');
    },
  },
  {
    name: 'panel-submit-confirm',
    run: async ({ page }) => {
      // Only a live window makes a run submit-ready, so the check shapes the API response; it never presses Submit application.
      await mockJson(page, '**/api/settings', (b) => ({ ...b, settings: { ...b.settings, submitMode: 'dashboard' } }));
      await mockJson(page, '**/api/jobs/*/application/run', (b) => (b.run ? { run: { ...b.run, windowOpen: true, submitReady: b.run.state === 'ready_for_review' } } : b));
      await openJob(page, 'Exowatt');
      await page.getByRole('button', { name: 'Submit…' }).click();
      await page.getByRole('region', { name: 'Check before submitting' }).scrollIntoViewIfNeeded();
      await settle(page);
    },
  },
  {
    name: 'panel-submit-not-yet',
    run: async ({ page }) => {
      await page.getByRole('button', { name: 'Not yet' }).click();
      await settle(page);
      if (await page.getByRole('region', { name: 'Check before submitting' }).count()) throw new Error('"Not yet" did not close the check');
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    },
  },
  {
    name: 'panel-refill-wiped',
    run: async ({ page }) => {
      await mockJson(page, '**/api/jobs/*/application/run', (b) => (b.run ? { run: { ...b.run, state: 'taking_over', mode: 'takeover', windowOpen: true, wiped: true } } : b));
      await openJob(page, 'Exowatt');
      await page.getByRole('button', { name: 'Refill' }).waitFor();
      await page.getByRole('heading', { name: 'Fill the form' }).scrollIntoViewIfNeeded();
      await settle(page);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    },
  },
  {
    name: 'panel-copy-answers',
    run: async ({ page }) => {
      await openJob(page, 'SharkNinja');
      await page.getByRole('button', { name: 'Finish in your own browser' }).click();
      await page.getByRole('button', { name: /^Copy answer for/ }).first().click();
      await page.getByText('Copied.').first().waitFor({ timeout: 4000 });
      await settle(page);
    },
  },
  {
    name: 'settings-applying',
    run: async ({ page }) => {
      await go(page, '#/settings');
      await page.getByRole('group', { name: 'Submitting' }).getByRole('radio').nth(1).check();
      await page.getByRole('group', { name: 'Submitting' }).scrollIntoViewIfNeeded();
      await settle(page);
    },
  },
  { name: 'profile', run: async ({ page }) => go(page, '#/profile') },
  {
    name: 'profile-sections',
    run: async ({ page }) => {
      const nav = page.locator('.profile-nav button');
      const n = await nav.count();
      if (n) await nav.nth(n - 1).click();
      await settle(page);
    },
  },
  { name: 'resume-import', run: async ({ page }) => go(page, '#/profile/import/1') },
  { name: 'settings', run: async ({ page }) => go(page, '#/settings') },
  { name: 'sheets', run: async ({ page }) => go(page, '#/sheets') },
  // Last: editing the profile makes every score and plan "changed since", so earlier screens stay as seeded.
  {
    name: 'profile-edit-save',
    run: async ({ page }) => {
      await go(page, '#/profile');
      const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Identity' }) }).first();
      // A value that differs from the saved one every run, so the form is always dirty and Save is enabled.
      const field = card.getByLabel(/^Preferred name/i).first();
      await field.fill(`Testy ${Date.now() % 100000}`);
      await card.getByRole('button', { name: /^Save/ }).click();
      await page.getByText(/saved/i).first().waitFor({ timeout: 5000 });
      await settle(page);
    },
  },
  // Brief 08 (theme) steps. Appended after the original steps so those keep their order and state (scripts/ui-compare.ts).
  {
    name: 'swipe-fold',
    run: async ({ page, viewport }) => {
      // The swipe buttons stay on screen at 1440x900 and 1366x768 (UI review bugs 6-7); the screenshot is the 1366x768 one.
      const sizes = viewport.name === 'desktop' ? [{ width: 1440, height: 900 }, { width: 1366, height: 768 }] : [{ width: viewport.width, height: viewport.height }];
      for (const size of sizes) {
        await page.setViewportSize(size);
        await go(page, '#/swipe');
        const bottom = await page.locator('.swipe-actions').evaluate((el) => el.getBoundingClientRect().bottom);
        if (viewport.name === 'desktop' && bottom > size.height) throw new Error(`the swipe buttons end at ${Math.round(bottom)}px in a ${size.width}x${size.height} window`);
      }
    },
  },
  {
    name: 'focus-ring',
    run: async ({ page, viewport }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await go(page, '#/jobs');
      // Tab from the top: every focused control shows a ring of 3:1 or more against the page background.
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab');
        const ring = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || el === document.body) return null;
          const s = getComputedStyle(el);
          const rgb = (c: string) => (c.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
          const lum = (c: number[]) => {
            const ch = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
            return 0.2126 * ch(c[0]!) + 0.7152 * ch(c[1]!) + 0.0722 * ch(c[2]!);
          };
          const a = lum(rgb(s.outlineColor));
          const b = lum(rgb(getComputedStyle(document.body).backgroundColor));
          const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          return { what: `${el.tagName.toLowerCase()} "${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 30)}"`, width: parseFloat(s.outlineWidth), style: s.outlineStyle, contrast };
        });
        if (!ring) continue;
        if (ring.style === 'none' || !(ring.width > 0)) throw new Error(`no focus ring on ${ring.what}`);
        if (ring.contrast < 3) throw new Error(`focus ring on ${ring.what} has ${ring.contrast.toFixed(2)}:1 contrast`);
      }
    },
  },
  {
    name: 'reduced-transparency',
    run: async ({ page, context }) => {
      // Observe only: with prefers-reduced-transparency the glass chrome turns solid (classic has no glass).
      await openJob(page, 'SharkNinja');
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'observe') return;
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }, { name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'dark' }] });
      if (!(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches))) throw new Error('could not emulate prefers-reduced-transparency');
      for (const sel of ['.job-detail', '.app-sidebar', '.tab-bar']) {
        const s = await page.evaluate((q) => {
          const el = document.querySelector(q);
          if (!el || getComputedStyle(el).display === 'none') return null;
          const c = getComputedStyle(el);
          return { bf: c.backdropFilter, bg: c.backgroundColor };
        }, sel);
        if (!s) continue;
        if (s.bf !== 'none') throw new Error(`${sel} still blurs with reduced transparency (${s.bf})`);
        // Fully transparent (the phone top bar isn't glass) is fine; partly transparent is glass that didn't turn solid.
        if (/rgba\(.*,\s*0?\.\d+\)$/.test(s.bg)) throw new Error(`${sel} is still translucent with reduced transparency (${s.bg})`);
      }
      await settle(page, 200);
      // Back to the check's normal media for the next steps (Playwright's reducedMotion and colorScheme stay).
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'dark' }] });
      await cdp.detach();
    },
  },
  {
    name: 'reduced-motion',
    run: async ({ page }) => {
      // The context prefers reduced motion: route content may only fade (no translate or scale).
      await go(page, '#/jobs');
      const anim = await page.evaluate(() => {
        const el = document.querySelector('#main-content > * > *');
        return el ? getComputedStyle(el).animationName : 'none';
      });
      if (anim.includes('up')) throw new Error(`route content still slides with reduced motion (${anim})`);
    },
  },
  // Last: switches the theme both ways (Settings › Appearance), checking it survives a reload, then restores it.
  {
    name: 'theme-switch',
    run: async ({ page }) => {
      const themeNow = () => page.evaluate(() => document.documentElement.dataset.theme);
      const saved = () =>
        page.evaluate(async () => {
          const token = document.querySelector('meta[name="quipply-token"]')?.getAttribute('content') ?? '';
          return ((await (await fetch('/api/settings', { headers: { 'x-quipply-token': token } })).json()) as { settings: { theme: string } }).settings.theme;
        });
      const start = (await themeNow()) ?? 'observe';
      const pick = async (want: string) => {
        await go(page, '#/settings');
        const radio = page.getByRole('radio', { name: want === 'classic' ? /^Classic/ : /^Observe/ });
        await radio.scrollIntoViewIfNeeded();
        const patched = page.waitForResponse((r) => r.url().includes('/api/settings') && r.request().method() === 'PATCH', { timeout: 5000 });
        await radio.check();
        if ((await patched).status() !== 200) throw new Error(`saving the ${want} theme failed`);
        if ((await themeNow()) !== want) throw new Error(`choosing ${want} did not apply it`);
        await page.reload();
        await settle(page);
        if ((await themeNow()) !== want) throw new Error(`${want} did not survive a reload`);
        if ((await saved()) !== want) throw new Error(`GET /api/settings does not say ${want}`);
      };
      await pick(start === 'classic' ? 'observe' : 'classic');
      await pick(start);
    },
  },
];

async function runViewport(viewport: (typeof VIEWPORTS)[number]): Promise<StepResult[]> {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, colorScheme: 'dark', reducedMotion: 'reduce' });
  // "Finish in your own browser" copies answers; let the check read and write the clipboard of this page only.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const results: StepResult[] = [];
  let current: StepResult | null = null;
  const record = (f: Finding) => (current ? current.findings.push(f) : undefined);
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (isLocal(url)) return route.continue();
    record({ kind: 'external', detail: `blocked request to ${url}` });
    return route.abort();
  });
  // tsx compiles named functions with a __name() helper; pageChecks runs in the page, so give it one there.
  await context.addInitScript('globalThis.__name = (f) => f;');
  if (themeArg) await context.addInitScript(`try { localStorage.setItem('quipply.theme', ${JSON.stringify(themeArg)}); } catch {}`);
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') record({ kind: 'console', detail: m.text().slice(0, 300) });
  });
  page.on('pageerror', (e) => record({ kind: 'console', detail: `uncaught: ${e.message.slice(0, 300)}` }));
  page.on('requestfailed', (r) => {
    if (isLocal(r.url()) && !/ERR_ABORTED/.test(r.failure()?.errorText ?? '')) record({ kind: 'request', detail: `${r.method()} ${r.url()} failed: ${r.failure()?.errorText}` });
  });
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400) record({ kind: 'request', detail: `${r.request().method()} ${new URL(r.url()).pathname} → ${r.status()}` });
  });
  // "Open posting" and similar links open job sites: never follow them during a check.
  context.on('page', (p) => {
    if (p !== page) void p.close();
  });

  for (const step of STEPS) {
    current = { viewport: viewport.name, step: step.name, findings: [], screenshot: '' };
    try {
      await step.run({ page, context, viewport });
    } catch (e) {
      current.findings.push({ kind: 'step', detail: (e as Error).message.split('\n')[0]! });
    }
    try {
      current.findings.push(...(await page.evaluate(pageChecks)));
    } catch (e) {
      current.findings.push({ kind: 'step', detail: `checks failed: ${(e as Error).message.split('\n')[0]}` });
    }
    const file = path.join(out, viewport.name, `${String(results.length + 1).padStart(2, '0')}-${step.name}.png`);
    const shot = current;
    try {
      writeFileSync(path.join(out, viewport.name, 'styles', `${step.name}.json`), JSON.stringify(await page.evaluate(styleDump)));
    } catch (e) {
      current.findings.push({ kind: 'step', detail: `style dump failed: ${(e as Error).message.split('\n')[0]}` });
    }
    await page.screenshot({ path: file }).then(() => (shot.screenshot = file)).catch(() => undefined);
    results.push(current);
  }
  current = null;
  await browser.close();
  return results;
}

// The checked server must run with QUIPPLY_NO_BROWSER=1, so nothing the check presses can open a browser or a job site.
{
  const html = await (await fetch(`${base}/`)).text();
  const token = /name="quipply-token" content="([^"]*)"/.exec(html)?.[1] ?? '';
  const res = await fetch(`${base}/api/settings`, { headers: { 'x-quipply-token': token } });
  const view = (await res.json().catch(() => ({}))) as { noBrowser?: boolean; settings?: Record<string, unknown> };
  if (view.noBrowser !== true) {
    console.error(`Refusing to check ${base}: start that server with QUIPPLY_NO_BROWSER=1 (see docs/ui-review.md).`);
    process.exit(2);
  }
  // --theme: save it on this scratch server (it already passed the QUIPPLY_NO_BROWSER check above).
  if (themeArg && view.settings) {
    const put = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'x-quipply-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ ...view.settings, theme: themeArg }),
    });
    if (!put.ok) {
      console.error(`Could not save theme ${themeArg}: ${put.status} ${await put.text()}`);
      process.exit(2);
    }
  }
}
mkdirSync(out, { recursive: true });
const results: StepResult[] = [];
for (const v of VIEWPORTS) {
  mkdirSync(path.join(out, v.name, 'styles'), { recursive: true });
  results.push(...(await runViewport(v)));
}
const { markdown, failed } = summarize(results, { base, pass });
writeFileSync(path.join(out, 'summary.json'), JSON.stringify(results, null, 2));
writeFileSync(path.join(out, 'summary.md'), markdown);
console.log(markdown);
console.log(`\nScreenshots and summary: ${out}`);
process.exit(failed ? 1 : 0);
