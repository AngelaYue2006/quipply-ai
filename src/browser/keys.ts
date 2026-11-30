import type { Locator } from 'playwright';

/**
 * The only keyboard helpers the app uses on job sites (ESLint bans `.press(` elsewhere in src/).
 * Typing never includes Enter, so it can't submit a form.
 */

export class UnsafeKeyError extends Error {}

/** Type text one key at a time, as a person would; refuses newlines. */
export async function typeText(locator: Locator, text: string, delayMs = 25): Promise<void> {
  if (/[\r\n]/.test(text)) throw new UnsafeKeyError('Typing a newline could submit the form.');
  await locator.pressSequentially(text, { delay: delayMs });
}

/** Close an open dropdown menu. */
export async function pressEscape(locator: Locator): Promise<void> {
  await locator.press('Escape');
}
