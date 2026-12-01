/**
 * A minimal Chrome DevTools Protocol client over Node's built-in WebSocket (Node 22+), used while Playwright is
 * disconnected. It only sends what it's asked to: it never enables Runtime, Page or Network, so a page can't see a
 * debugger attached (docs/research/anti-bot-detection.md §4.1, the Runtime probe stays 0/0).
 *
 * Used for: pressing an approved Submit with plain mouse input, moving the window, and watching a takeover or a
 * submit by URL and by `Runtime.evaluate` without `Runtime.enable` (verified with the probe in tests/browser-*.test.ts).
 */

export type Target = { id: string; type: string; url: string; title: string; webSocketDebuggerUrl?: string };

const local = (port: number, p: string) => `http://127.0.0.1:${port}${p}`;

export async function listTargets(port: number): Promise<Target[]> {
  const res = await fetch(local(port, '/json/list'));
  if (!res.ok) throw new Error(`DevTools list failed (HTTP ${res.status}).`);
  return (await res.json()) as Target[];
}

export async function browserWsUrl(port: number): Promise<string> {
  const res = await fetch(local(port, '/json/version'));
  if (!res.ok) throw new Error(`DevTools version failed (HTTP ${res.status}).`);
  return ((await res.json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export class RawCdp {
  private id = 0;
  private readonly pending = new Map<number, Pending>();
  private closed = false;

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (msg.id === undefined) return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error('DevTools connection closed.'));
      this.pending.clear();
    });
  }

  static connect(url: string, timeoutMs = 10_000): Promise<RawCdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('DevTools connection timed out.'));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new RawCdp(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('Could not connect to the browser.'));
      });
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('DevTools connection closed.'));
    const id = ++this.id;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DevTools call ${method} timed out.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    if (!this.closed) this.ws.close();
  }
}

/**
 * The page client used after Playwright disconnects: plain mouse input and value-only evaluation.
 * `evaluate` uses Runtime.evaluate WITHOUT Runtime.enable (no console events, no execution-context tracking).
 */
export class RawPage {
  private constructor(
    readonly port: number,
    readonly targetId: string,
    private readonly cdp: RawCdp,
  ) {}

  static async open(port: number, targetId: string): Promise<RawPage> {
    const t = (await listTargets(port)).find((x) => x.id === targetId);
    if (!t?.webSocketDebuggerUrl) throw new Error('The form window is gone.');
    return new RawPage(port, targetId, await RawCdp.connect(t.webSocketDebuggerUrl));
  }

  /** The page's current URL, or null once the window/tab is closed. */
  async url(): Promise<string | null> {
    const t = (await listTargets(this.port).catch(() => [])).find((x) => x.id === this.targetId);
    return t ? t.url : null;
  }

  async evaluate<T>(expression: string): Promise<T> {
    const r = await this.cdp.send<{ result: { value?: T }; exceptionDetails?: { text: string } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`Page script failed: ${r.exceptionDetails.text}`);
    return r.result.value as T;
  }

  mouse(type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', x: number, y: number, extra: Record<string, unknown> = {}): Promise<unknown> {
    return this.cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1, ...extra });
  }

  /** A trusted key event (keyDown with `text` inserts it). Never used with Enter: callers type codes only. */
  key(type: 'keyDown' | 'keyUp', key: string, text?: string): Promise<unknown> {
    if (key === 'Enter') return Promise.reject(new Error('Enter is never pressed.'));
    return this.cdp.send('Input.dispatchKeyEvent', { type, key, ...(text ? { text, unmodifiedText: text } : {}) });
  }

  insertText(text: string): Promise<unknown> {
    return this.cdp.send('Input.insertText', { text });
  }

  /** Raise the tab's window (for a takeover you should see). */
  bringToFront(): Promise<unknown> {
    return this.cdp.send('Page.bringToFront');
  }

  wheel(x: number, y: number, deltaY: number): Promise<unknown> {
    return this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  }

  close(): void {
    this.cdp.close();
  }
}
