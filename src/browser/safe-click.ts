import type { Locator } from 'playwright';

/**
 * The only place in the app that clicks anything on a job site (ESLint bans `.click(` everywhere else in src/).
 * It allows clicks only on controls inside a field: a dropdown option in a listbox, a radio button or a
 * checkbox (or the label wrapping one). It refuses buttons, submit inputs, links, and anything whose text
 * suggests submitting, applying, sending or finishing. A refused click throws, so a bug can't submit.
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

/** Click exactly one element after checking it's a field option (or, with `suggestion`, a typed box's suggestion). Throws UnsafeClickError otherwise. */
export async function safeClick(locator: Locator, timeoutMs = 5000, opts: { suggestion?: boolean } = {}): Promise<void> {
  const n = await locator.count();
  if (n !== 1) throw new UnsafeClickError(`safeClick needs exactly one element, found ${n}.`);
  const reason = refuseReason(await describeTarget(locator), opts);
  if (reason) throw new UnsafeClickError(`Refused to click ${reason}.`);
  await locator.click({ timeout: timeoutMs });
}
