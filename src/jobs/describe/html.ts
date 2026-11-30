import { JSDOM, VirtualConsole } from 'jsdom';

const BLOCK = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'UL', 'OL', 'LI', 'TABLE', 'TR',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'DL', 'DT', 'DD', 'HR',
]);
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);

export function quietDom(html: string, url?: string) {
  const virtualConsole = new VirtualConsole(); // swallow CSS/HTML parse noise
  return new JSDOM(html, { url, virtualConsole });
}

/** Decode HTML entities, e.g. Greenhouse's "&lt;p&gt;" content. */
export function decodeEntities(s: string): string {
  return JSDOM.fragment(`<textarea>${s.replace(/<\/textarea/gi, '')}</textarea>`).textContent ?? s;
}

/** HTML to readable plain text: block elements become line breaks, list items get "- ". */
export function htmlToText(html: string): string {
  const doc = quietDom(`<!doctype html><body>${html}</body>`).window.document;
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      out.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node as Element).tagName.toUpperCase();
    if (SKIP.has(tag)) return;
    if (tag === 'BR') {
      out.push('\n');
      return;
    }
    const block = BLOCK.has(tag);
    if (block) out.push('\n');
    if (tag === 'LI') out.push('- ');
    node.childNodes.forEach(walk);
    if (block) out.push('\n');
  };
  doc.body.childNodes.forEach(walk);
  return normalizeText(out.join(''));
}

/** Collapse spaces (including non-breaking ones) within lines, and runs of blank lines. */
export function normalizeText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/^- *$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------- Structured data and page-level heuristics ----------

export type JobPostingData = { title: string | null; text: string; html: string; validThrough: number | null };

function asArray<T>(v: T | T[] | undefined | null): T[] {
  return v == null ? [] : Array.isArray(v) ? v : [v];
}

function collectJobPostings(node: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(node)) {
    node.forEach((n) => collectJobPostings(n, out));
    return;
  }
  if (!node || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (asArray(o['@type'] as string | string[]).includes('JobPosting')) out.push(o);
  if (o['@graph']) collectJobPostings(o['@graph'], out);
}

/** Pull schema.org JobPosting data out of <script type="application/ld+json"> blocks. */
export function extractJobPostingJsonLd(doc: Document): JobPostingData | null {
  const found: Record<string, unknown>[] = [];
  for (const el of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    const raw = (el.textContent ?? '').trim();
    if (!raw) continue;
    try {
      collectJobPostings(JSON.parse(raw), found);
    } catch {
      // Some sites ship slightly broken JSON-LD (trailing commas, raw newlines). Skip the block.
    }
  }
  let best: JobPostingData | null = null;
  for (const p of found) {
    const desc = typeof p.description === 'string' ? p.description : '';
    if (!desc.trim()) continue;
    // Descriptions come as HTML, entity-escaped HTML ("&lt;p&gt;") or plain text.
    const html = /&lt;\w/.test(desc) ? decodeEntities(desc) : desc;
    const text = /<\w+[^>]*>/.test(html) ? htmlToText(html) : normalizeText(html);
    const vt = typeof p.validThrough === 'string' ? Date.parse(p.validThrough) : NaN;
    const data: JobPostingData = {
      title: typeof p.title === 'string' ? p.title : null,
      text,
      html,
      validThrough: Number.isNaN(vt) ? null : vt,
    };
    if (!best || data.text.length > best.text.length) best = data;
  }
  return best;
}

/** Remove navigation, cookie banners, forms and other page furniture before extracting text. */
export function stripChrome(doc: Document): void {
  const selectors = [
    'nav', 'header', 'footer', 'aside', 'form', 'iframe', 'dialog',
    '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]', '[role="dialog"]', '[aria-modal="true"]',
    '[id*="cookie" i]', '[class*="cookie" i]', '[id*="consent" i]', '[class*="consent" i]',
    '[class*="breadcrumb" i]', '[class*="similar-jobs" i]', '[class*="related-jobs" i]',
  ];
  for (const el of Array.from(doc.querySelectorAll(selectors.join(',')))) {
    const tag = el.tagName.toUpperCase();
    if (tag === 'BODY' || tag === 'HTML') continue;
    // Some sites wrap the whole page in a <form>, or put "cookie-open" on a big container.
    // Removing those would delete the posting itself, so only drop small furniture.
    if ((el.textContent ?? '').length > 4000) continue;
    el.remove();
  }
}

const JOB_WORDS =
  /\b(responsibilit|qualification|requirement|you will|you'll|what you|about the (role|job|team|internship)|skills|experience|preferred|minimum|basic qualifications|duties|who you are|job description)/i;

/** Does this text read like a job description rather than site boilerplate? */
export function looksLikeJobText(text: string): boolean {
  return JOB_WORDS.test(text);
}

const DESCRIPTION_SELECTORS = [
  '[itemprop="description"]',
  '[data-automation-id="jobPostingDescription"]',
  '[class*="job-description" i]', '[class*="jobdescription" i]', '[class*="job_description" i]',
  '[id*="job-description" i]', '[id*="jobdescription" i]', '[id*="job_description" i]',
  '[class*="posting-description" i]', '[class*="description" i]', '[id*="description" i]',
  '[class*="job-details" i]', '[class*="jobdetails" i]',
  'article', 'main', '[role="main"]',
];

/**
 * Backup when Readability returns too little: take the longest block that matches a description-style
 * selector and reads like a posting. Runs on a document that has already been through stripChrome.
 */
export function pickDescriptionBlock(doc: Document, minChars: number): { text: string; html: string } | null {
  let best: { text: string; html: string } | null = null;
  for (const sel of DESCRIPTION_SELECTORS) {
    for (const el of Array.from(doc.querySelectorAll(sel))) {
      const html = (el as Element).innerHTML;
      const text = htmlToText(html);
      if (text.length < minChars || !looksLikeJobText(text)) continue;
      if (!best || text.length > best.text.length) best = { text, html };
    }
    if (best) return best; // earlier selectors are more specific; stop at the first one that works
  }
  return null;
}

const CLOSED_RE =
  /(no longer (available|accepting|open|active)|(job|position|posting|role|requisition|opportunity)\s+(has\s+been\s+|is\s+(now\s+)?|was\s+)?(closed|filled|expired|removed|unavailable|withdrawn)|(has|have)\s+expired|page you (are looking for|requested) (could not be found|does not exist|doesn't exist)|job (not found|does not exist))/i;
const BLOCKED_RE =
  /(captcha|verify (that )?you('| a)re (a )?human|unusual traffic|access denied|request blocked|attention required|are you a robot|enable javascript and cookies to continue)/i;

export function looksClosed(text: string): boolean {
  return text.length < 3000 && CLOSED_RE.test(text);
}

export function looksBlocked(text: string): boolean {
  return text.length < 3000 && BLOCKED_RE.test(text);
}
