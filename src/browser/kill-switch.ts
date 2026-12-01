/**
 * The browser kill switch for QA and scratch servers: with QUIPPLY_NO_BROWSER=1 in the environment, every browser
 * opener (the app's own Chrome, off-screen, on-screen or headless, and the description renderer) throws before it
 * launches anything, so a scratch server can never open a real job site. Read at call time, so tests can set it.
 */
export const NO_BROWSER_MESSAGE = 'Browser disabled (QUIPPLY_NO_BROWSER)';

export function browserDisabled(): boolean {
  return (process.env.QUIPPLY_NO_BROWSER ?? '').trim() === '1';
}

export class BrowserDisabledError extends Error {
  constructor() {
    super(NO_BROWSER_MESSAGE);
  }
}

/** Call first thing in every function that launches or connects to a browser. */
export function assertBrowserAllowed(): void {
  if (browserDisabled()) throw new BrowserDisabledError();
}
