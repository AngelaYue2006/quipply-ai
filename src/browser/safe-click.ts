import type { Locator, Page } from 'playwright';
import type { Human } from './human';

/**
 * The only place in the app that clicks anything on a job site (ESLint bans `.click(` everywhere else in src/).
 * safeClick allows clicks only on controls inside a field: a dropdown option in a listbox, a radio button or a
 * checkbox (or the label wrapping one). It refuses buttons, submit inputs, links, and anything whose text
 * suggests submitting, applying, sending or finishing. A refused click throws, so a bug can't submit.
 * The one exception is clickSubmitButton, used only for a submit you approve in the dashboard.
 */
export class UnsafeClickError extends Error {}

export type ClickTarget = {
  tag: string;
  type: string;
  role: string;
  text: string;
  /** Inside a role=listbox (a dropdown menu). */
  inListbox: boolean;
  /** Inside a <button> or <a href>. */
  inButtonOrLink: boolean;
  /** A label whose control is a radio or checkbox. */
  labelForToggle: boolean;
  /** href present. */
  href: boolean;
};

const SUBMITTY = /\b(submit|apply|send|finish|confirm|complete application|next|continue|save)\b/i;

/**
 * Pure decision, so it can be tested without a browser. Returns why a click is refused, or null if allowed.
 * `suggestion`: the caller just typed into a text box and is picking one of the page's suggestions for it
 * (Lever's location list is plain divs, not role=option). Still never a button, link, input or form, and never
 * anything whose text looks like submitting.
 */
export function refuseReason(t: ClickTarget, opts: { suggestion?: boolean } = {}): string | null {
  if (t.inButtonOrLink) return 'inside a button or link';
  if (t.tag === 'button') return 'a button';
  if (t.tag === 'a' || t.href) return 'a link';
  if (t.tag === 'input' && ['submit', 'button', 'image', 'reset'].includes(t.type)) return `an input of type ${t.type}`;
  if (t.role === 'button' || t.role === 'link' || t.role === 'menuitem') return `role=${t.role}`;
  if (t.tag === 'form') return 'a form';
  if (opts.suggestion) {
    if (t.tag === 'input' || t.tag === 'select' || t.tag === 'textarea') return `an <${t.tag}>, not a suggestion`;
    if (SUBMITTY.test(t.text)) return `its text "${t.text.slice(0, 40)}" looks like submitting`;
    return t.text ? null : 'an empty element';
  }
  if (t.role === 'option' && t.inListbox) return null; // dropdown option: its text is the answer, so not checked for "apply"
  if (t.tag === 'input' && (t.type === 'radio' || t.type === 'checkbox')) return null;
  if (t.tag === 'label' && t.labelForToggle && !SUBMITTY.test(t.text)) return null;
  if (SUBMITTY.test(t.text)) return `its text "${t.text.slice(0, 40)}" looks like submitting`;
  return `a ${t.tag}${t.role ? ` (role=${t.role})` : ''}, which isn't a field option`;
}

export async function describeTarget(locator: Locator): Promise<ClickTarget> {
  return locator.evaluate((el) => {
    const label = el.tagName === 'LABEL' ? (el as HTMLLabelElement) : null;
    const control = label ? (label.control ?? label.querySelector('input')) : null;
    return {
      tag: el.tagName.toLowerCase(),
      type: (el.getAttribute('type') ?? '').toLowerCase(),
      role: (el.getAttribute('role') ?? '').toLowerCase(),
      text: (el.textContent ?? (el as HTMLInputElement).value ?? '').replace(/\s+/g, ' ').trim(),
      inListbox: Boolean(el.closest('[role="listbox"]')),
      inButtonOrLink: Boolean(el.parentElement?.closest('button, a[href], [role="button"]')),
      labelForToggle: Boolean(control && ['radio', 'checkbox'].includes((control as HTMLInputElement).type)),
      href: el.hasAttribute('href'),
    };
  });
}

/**
 * The submit buttons the app may click, and only from submitApproved() after you approve a dashboard submit
 * (setting submitFromDashboard). Verified live 2026-11-30 on 3 Greenhouse and 3 Lever forms: each had exactly one.
 * Lever also has a hidden `#hcaptchaSubmitBtn` (type=submit) that its own script uses; the app never clicks it.
 */
export const SUBMIT_BUTTONS = {
  greenhouse: { form: '#application-form', button: 'button[type="submit"]', text: /^submit application$/i },
  lever: { form: '#application-form', button: '#btn-submit[data-qa="btn-submit"]', text: /^submit application$/i },
} as const;
export type SubmitButton = (typeof SUBMIT_BUTTONS)[keyof typeof SUBMIT_BUTTONS];

/**
 * The form's own submit button, checked: exactly one matching button, inside the application form, visible,
 * enabled, and saying exactly "Submit application". Throws UnsafeClickError otherwise.
 */
export async function submitButton(page: Page, spec: SubmitButton): Promise<Locator> {
  const loc = page.locator(`${spec.form} ${spec.button}`);
  const n = await loc.count();
  if (n !== 1) throw new UnsafeClickError(`Expected exactly one submit button in the form, found ${n}.`);
  const info = await loc.evaluate(
    (el, formSel) => ({
      inForm: Boolean(el.closest(formSel)),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      visible: Boolean((el as HTMLElement).offsetWidth || (el as HTMLElement).offsetHeight),
      disabled: (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true',
    }),
    spec.form,
  );
  if (!info.inForm) throw new UnsafeClickError('The submit button is not inside the application form.');
  if (!spec.text.test(info.text)) throw new UnsafeClickError(`The submit button says "${info.text.slice(0, 40)}", not "Submit application".`);
  if (!info.visible || info.disabled) throw new UnsafeClickError('The submit button is hidden or disabled.');
  return loc;
}

/**
 * Click a form's own submit button, once, with Playwright. Only for a submit you approved (dashboard) or automatic
 * mode, and only when the browser can't be detached first (tests); the app's own Chrome presses it with plain mouse
 * input after disconnecting (src/browser/submit.ts). Never retried by the caller.
 */
export async function clickSubmitButton(page: Page, spec: SubmitButton): Promise<void> {
  await (await submitButton(page, spec)).click({ timeout: 5000 });
}

/** Click exactly one element after checking it's a field option (or, with `suggestion`, a typed box's suggestion). Throws UnsafeClickError otherwise. */
export async function safeClick(locator: Locator, timeoutMs = 5000, opts: { suggestion?: boolean; human?: Human | null } = {}): Promise<void> {
  const n = await locator.count();
  if (n !== 1) throw new UnsafeClickError(`safeClick needs exactly one element, found ${n}.`);
  const reason = refuseReason(await describeTarget(locator), opts);
  if (reason) throw new UnsafeClickError(`Refused to click ${reason}.`);
  // The same checks either way; a person-like click moves, hovers and presses (docs/research/anti-bot-detection.md §4.7).
  if (opts.human) await opts.human.click(locator);
  else await locator.click({ timeout: timeoutMs });
}

/**
 * The button that sends an emailed code, pressed once after the app typed the code (dashboard or automatic mode
 * only, and only when the browser can't be detached: tests). Marked in the page by MARK_CODE_SUBMIT
 * (src/browser/submit.ts), which already checked there is exactly one, visible, saying Submit / Verify / Confirm /
 * Continue.
 */
export async function clickCodeSubmit(page: Page): Promise<void> {
  const loc = page.locator('[data-quipply-code-submit="1"]');
  if ((await loc.count()) !== 1) throw new UnsafeClickError('Expected exactly one marked button for the emailed code.');
  const text = ((await loc.textContent()) ?? (await loc.inputValue().catch(() => ''))).replace(/\s+/g, ' ').trim();
  if (!/^(submit|submit application|verify|verify code|confirm|continue)$/i.test(text)) throw new UnsafeClickError(`The code button says "${text.slice(0, 40)}".`);
  await loc.click({ timeout: 5000 });
}
