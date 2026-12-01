import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromeArgs, headlessOpener, type PageSession } from '../src/browser/session';
import { Human } from '../src/browser/human';
import { guardWrites } from '../src/browser/write-guard';

/**
 * The anti-detection layer against a local signals page (docs/research/anti-bot-detection.md §6.1): the app's own
 * Chrome launch (headless here, so no window opens), the CDP Runtime probe before and after detaching, trusted
 * humanized input, and the Fetch write guard. Only 127.0.0.1/localhost: no external network.
 */

type Ev = { type: string; t: number; trusted: boolean; id: string | null; key?: string; inputType?: string };
type Report = { webdriver: boolean; probeTop: number; probeChild: number | null; events: Ev[]; submitted?: boolean };

const SIGNALS = readFileSync(path.join(__dirname, '../fixtures/browser/signals.html'), 'utf8');
const CHILD = `<!doctype html><script>
function p(){let f=0;const o=Error.prepareStackTrace;Error.prepareStackTrace=()=>{f++;return 'x'};const e=new EvalError('p');console.groupEnd(e);console.debug(e);Error.prepareStackTrace=o;return f;}
setInterval(()=>parent.postMessage({probe:p()},'*'),200);</script>`;

const reports: Report[] = [];
const requests: { method: string; url: string; cacheControl: string | undefined }[] = [];
let server: http.Server;
let port = 0;
let session: PageSession;
let dataDir: string;

const allEvents = () => reports.flatMap((r) => r.events);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function nextReport(pred: (r: Report) => boolean, timeoutMs = 8000): Promise<Report> {
  const start = reports.length;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const r = reports.slice(start).find(pred);
    if (r) return r;
    await sleep(100);
  }
  throw new Error('no matching report');
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ method: req.method!, url: req.url!, cacheControl: req.headers['cache-control'] });
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/report') reports.push(JSON.parse(body) as Report);
        res.end('ok');
      });
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/child' ? CHILD : SIGNALS);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'quipply-browser-'));
  session = await headlessOpener(dataDir)();
  await session.page.goto(`http://localhost:${port}/`);
}, 60_000);

afterAll(async () => {
  await session?.close();
  server?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('own Chrome launch', () => {
  it('passes only the chosen switches: no automation or sandbox switches, webdriver off', async () => {
    const args = chromeArgs('/p', 'offscreen');
    expect(args).toContain('--disable-blink-features=AutomationControlled');
    expect(args.some((a) => /--no-sandbox|--enable-automation|--remote-debugging-pipe/.test(a))).toBe(false);
    const r = await nextReport(() => true);
    expect(r.webdriver).toBe(false);
  }, 30_000);

  it('shows the Runtime probe while attached, and a clean page after detaching, also with the raw client', async () => {
    const attached = await nextReport((r) => r.probeTop >= 1);
    expect(attached.probeTop).toBeGreaterThanOrEqual(1);

    await session.detach!();
    await sleep(1500);
    const clean = await nextReport((r) => r.probeTop === 0 && r.probeChild === 0);
    expect(clean).toMatchObject({ probeTop: 0, probeChild: 0, webdriver: false });

    // The raw client: value-only evaluation and plain mouse input never turn Runtime on.
    const raw = await session.raw!();
    const box = await raw.evaluate<{ x: number; y: number }>("(() => { const r = document.getElementById('agree').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
    for (const [dx, dy] of [[-60, -30], [-30, -15], [-10, -5], [0, 0]]) await raw.mouse('mouseMoved', box.x + dx!, box.y + dy!);
    await raw.mouse('mousePressed', box.x, box.y);
    await sleep(80);
    await raw.mouse('mouseReleased', box.x, box.y);
    await sleep(700);
    const after = await nextReport((r) => r.events.some((e) => e.type === 'click' && e.id === 'agree') || r.probeTop === 0);
    expect(after.probeTop).toBe(0);
    await sleep(400);
    const clicks = allEvents().filter((e) => e.id === 'agree' && ['mousedown', 'mouseup', 'click'].includes(e.type));
    expect(clicks.length).toBeGreaterThanOrEqual(3);
    expect(clicks.every((e) => e.trusted)).toBe(true);
    expect(await raw.evaluate<boolean>("document.getElementById('agree').checked")).toBe(true);
    raw.close();
    await session.attach!();
  }, 60_000);
});

describe('humanized input', () => {
  it('types with trusted keys, real gaps and holds, and reads back the intended value', async () => {
    const page = session.page;
    reports.length = 0;
    const human = new Human(page, { seed: 7, wpm: 90 });
    const shown = await human.typeInto(page.locator('#first_name'), 'Testy McTestface', 'name');
    expect(shown).toBe('Testy McTestface');
    await sleep(700);
    const ev = allEvents().filter((e) => e.id === 'first_name');
    const downs = ev.filter((e) => e.type === 'keydown' && e.key !== 'Shift');
    expect(downs.length).toBeGreaterThanOrEqual(16);
    expect(ev.filter((e) => /^key|input/.test(e.type)).every((e) => e.trusted)).toBe(true);
    // Every inserted character comes from a key press, not a direct value set.
    const inputs = ev.filter((e) => e.type === 'input');
    expect(inputs.length).toBeGreaterThan(0);
    expect(inputs.every((e) => e.inputType === 'insertText')).toBe(true);
    const gaps = downs.slice(1).map((d, i) => d.t - downs[i]!.t).sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)]!;
    expect(median).toBeGreaterThan(70);
    expect(median).toBeLessThan(260);
    // Focus came from a pointer press on the field.
    expect(ev.some((e) => e.type === 'mousedown' && e.trusted)).toBe(true);
  }, 60_000);

  it('moves along a path before pressing, and sets a native select by type-ahead', async () => {
    const page = session.page;
    reports.length = 0;
    const human = new Human(page, { seed: 11 });
    const shown = await human.selectNative(page.locator('#school'), 'Texas Example University', 't');
    expect(shown).toBe('Texas Example University');
    await human.click(page.locator('#agree'));
    await sleep(700);
    const ev = allEvents();
    const down = ev.filter((e) => e.type === 'mousedown');
    expect(down.length).toBeGreaterThanOrEqual(2);
    for (const d of down) {
      const moves = ev.filter((e) => e.type === 'mousemove' && e.t <= d.t && e.t >= d.t - 1500);
      expect(moves.length).toBeGreaterThanOrEqual(5);
    }
    const ups = ev.filter((e) => e.type === 'mouseup');
    const hold = ups[0]!.t - down[0]!.t;
    expect(hold).toBeGreaterThanOrEqual(30);
    expect(hold).toBeLessThanOrEqual(250);
    expect(ev.filter((e) => e.id === 'school' && ['keydown', 'change', 'input'].includes(e.type)).every((e) => e.trusted)).toBe(true);
  }, 60_000);

  it('scrolls with the wheel to reach a field below the fold', async () => {
    const page = session.page;
    reports.length = 0;
    const human = new Human(page, { seed: 3 });
    await human.typeInto(page.locator('#late'), 'ok', 'data');
    await sleep(700);
    const ev = allEvents();
    const firstFocus = ev.find((e) => e.type === 'mousedown' && e.id === 'late');
    expect(firstFocus).toBeTruthy();
    expect(ev.some((e) => e.type === 'wheel' && e.trusted && e.t < firstFocus!.t)).toBe(true);
  }, 60_000);
});

describe('write guard', () => {
  it('blocks writes to the site, lets bot checks through, and adds no no-cache headers', async () => {
    const page = session.page;
    await page.goto(`http://localhost:${port}/`);
    const guard = await guardWrites(page);
    guard.markLoaded();
    const before = requests.length;
    const outcome = await page.evaluate(async () => {
      const post = (u: string) => fetch(u, { method: 'POST', body: 'x' }).then(() => 'sent', () => 'blocked');
      const apply = await post('/apply');
      const check = await post('/cdn-cgi/challenge-platform/h/b/jsd');
      await fetch('/ping').catch(() => undefined);
      return { apply, check };
    });
    expect(outcome).toEqual({ apply: 'blocked', check: 'sent' });
    expect(guard.blocked.some((b) => b.startsWith('POST') && b.endsWith('/apply'))).toBe(true);
    const seen = requests.slice(before);
    expect(seen.some((r) => r.url === '/apply')).toBe(false);
    expect(seen.some((r) => r.url.startsWith('/cdn-cgi/challenge-platform/'))).toBe(true);
    expect(seen.filter((r) => r.method === 'GET').every((r) => r.cacheControl !== 'no-cache')).toBe(true);
    await guard.release();
  }, 30_000);
});
