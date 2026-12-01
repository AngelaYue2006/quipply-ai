# Quipply design system: "Observe, for job hunting"

Adapted on Dec 1, 2026 from two references: an emerald-on-monochrome glass system and "Observe" (Liquid Glass with an Instrument Serif headline). It's rewritten for a **dense, daily-use dashboard**, not a landing page.

The aim is calm, premium and readable. The structure is black and white, there is **one accent** (emerald, meaning "good fit / go"), and glass is used only where it adds depth.

## What changed from the references, and why

| Reference idea | In Quipply | Reason |
| --- | --- | --- |
| Background video, hero sections, 22vw ghost text | **Dropped** | Tool screens are read for minutes at a time, and motion behind data hurts focus and battery |
| "Monochrome only, zero accent" | Monochrome structure, plus **emerald** for positive meaning, plus **muted status hues** (amber, rose, sky) | A tracker needs status at a glance (needs you, failed, running) |
| Glass on every surface | Glass on **chrome and floating layers** (sidebar, header pills, drawers, dialogs, the swipe card). **Solid** surfaces for long lists and tables | Blur over long scrolling lists is costly and lowers contrast |
| Instrument Serif headline only | Instrument Serif for **page titles, the swipe card company name and empty-state headlines** | Keeps the editorial touch without hurting UI legibility |
| Zinc-500 body text on black | **Zinc-400** body text, with zinc-500 only for meta text of 12px or more | Zinc-500 on black is about 4.3:1, below the 4.5:1 AA minimum for normal text |
| 40px containers, all shapes `rounded-full` | Pills for buttons, chips, inputs and nav; **20px** cards; **28px** drawers and modals | Dense forms and tables need calmer corners |
| Entry animation on everything | `fade-in-up` only on route content and newly arrived cards. All motion respects `prefers-reduced-motion` | Moving data is distracting |
| Grain overlay at 15% | Grain at **4%**, only on the app background behind glass | Gives the glass texture without dirtying text |

## Tokens (Tailwind 4 `@theme` in `web/src/index.css`)

The app already maps every component to a remapped `slate-*` scale plus `--color-accent`, so most of the restyle is a token swap.

```css
@theme {
  --font-sans: 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  --font-display: 'Instrument Serif', ui-serif, Georgia, serif;

  /* Neutral scale (keeps the slate-* names so existing classes recolor). */
  --color-slate-950: #000000;   /* app background */
  --color-slate-900: #0b0b0d;   /* solid panels, table body */
  --color-slate-800: #1f1f23;   /* borders, dividers, row hover */
  --color-slate-700: #3f3f46;   /* strong borders, disabled fill */
  --color-slate-500: #71717a;   /* meta text, 12px and up only */
  --color-slate-400: #a1a1aa;   /* secondary/body text */
  --color-slate-300: #d4d4d8;   /* labels */
  --color-slate-200: #e4e4e7;   /* primary text */
  --color-slate-100: #fafafa;   /* headings, emphasis */

  /* The one accent: emerald = match, go, done. */
  --color-accent: #34d399;
  --color-accent-hover: #6ee7b7;
  --color-accent-ink: #022c22;  /* text on emerald fills */

  /* Status (muted; always paired with an icon or word, never color alone). */
  --color-warn: #fbbf24;   /* needs you, stale, unverified */
  --color-danger: #fb7185; /* failed, ineligible */
  --color-info: #7dd3fc;   /* running, queued */
}
```

**Spacing:** 4px base. Page padding 32/36px desktop, 16px mobile. Card padding 20–24px.

**Radius:** pills `9999px`; inputs `9999px` single-line, `16px` multi-line; cards `20px`; drawers and modals `28px`; chips `9999px`.

## Typography

| Role | Style |
| --- | --- |
| Page title (Job board, Swipe, Applying…) | Instrument Serif, 40/44px, regular; the italic for one key word, e.g. "Your *matches*"; tracking -0.02em |
| Swipe card company | Instrument Serif, 32px |
| Section title | Inter 600, 15px, tracking -0.01em, slate-100 |
| Eyebrow / label | Inter 700, 10px, uppercase, tracking 0.2em, slate-500 |
| Body | Inter 400, 14px, line height 1.55, slate-400 (slate-200 for primary content) |
| Numbers (scores, counts) | Inter 600, `tabular-nums` |

Load Instrument Serif (regular and italic) and Inter (300–700) from Google Fonts, with `display=swap`.

## Surfaces

### Liquid glass (floating chrome only)
```css
.liquid-glass {
  background: rgba(255,255,255,0.04);
  backdrop-filter: blur(12px) saturate(120%);
  -webkit-backdrop-filter: blur(12px) saturate(120%);
  box-shadow: inset 0 1px 1px rgba(255,255,255,0.08);
  position: relative; isolation: isolate;
}
.liquid-glass::before {
  content: ''; position: absolute; inset: 0; border-radius: inherit; padding: 1px; pointer-events: none;
  background: linear-gradient(180deg, rgba(255,255,255,.35), rgba(255,255,255,.10) 22%, rgba(255,255,255,0) 45%,
                                      rgba(255,255,255,0) 60%, rgba(255,255,255,.10) 82%, rgba(255,255,255,.30));
  -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  -webkit-mask-composite: xor; mask-composite: exclude;
}
```
- **Use on:** the sidebar rail, the header queue pill, the job detail drawer, dialogs, toasts, the swipe card, and the floating "Now applying" card.
- **Don't use on:** table rows, long question lists, form sections or step logs. Those are solid `slate-900` with a 1px `slate-800` border.
- **Fallback:** when `backdrop-filter` is unsupported or `prefers-reduced-transparency` is set, use solid `#0f0f12`.

### App background
A pure black base, a 4% grain overlay (fixed, `pointer-events:none`), and one very soft radial glow behind the content area: emerald at 6% opacity, top-right, 900px. No video.

## Components

**Buttons (all pills)**
- **Primary action**, at most one per view (Pull jobs, Take over, Submit…, Start filling):
  - white fill, `slate-950` text, `pl-5 pr-1.5 py-1.5`, with a **nested 32px black circle** holding the icon (from the reference);
  - hover: scale 1.03, and the circle turns `slate-700`.
- **Secondary:** liquid glass pill, `slate-200` text.
- **Ghost:** text-only pill, with a `white/6%` background on hover.
- **Danger:** a ghost pill with `--color-danger` text and a matching 30% border. Remove, Discard and Clear finished always use this.
- **Focus ring:** 2px emerald, 3px offset, on every interactive element.

**Chips and badges (pills, 11px, 600)**
- Verdict:
  - Strong: emerald fill at 15% with emerald text;
  - Good: emerald outline;
  - Stretch: slate outline;
  - Weak and Ineligible: rose outline.
- Run states:
  - running: sky with a pulsing dot;
  - needs you: amber;
  - ready: emerald;
  - submitted: emerald plus a check icon;
  - failed: rose;
  - abandoned: slate.
- Skill chips (Swipe card and job panel): required = solid `slate-800`, preferred = outline. **You have it** = emerald dot plus emerald text. Missing = slate-500 text.

**Inputs:** glass pill single-line, `slate-200` text, `slate-500` placeholder. Selects use the same pill with a chevron. Textareas are solid `slate-900` with a 16px radius. Labels go above each field, never placeholder-only.

**Score:** a 0–100 number in Inter 600 tabular, plus a 4px emerald ring or bar whose fill equals the score. Below 50 the ring is slate. Ineligible shows "—" and a rose label.

**Sidebar:**
- A floating liquid-glass rail, 16px from the viewport edges, 28px radius.
- Nav items are pills; the active item is `white/8%` with `slate-100` text and a 4px emerald dot.
- On mobile it becomes a bottom glass tab bar of 5 icons.

**Header queue indicator:** a glass pill fixed top-right, e.g. "Scoring 3/12 · Filling 1 · 2 waiting". Clicking it opens a glass popover listing in-progress jobs, each linking to its job panel.

**Swipe card:**
- A liquid-glass card, 28px radius, max height in the viewport so the buttons are always visible.
- **Order:**
  1. logo or initials circle;
  2. company (Instrument Serif);
  3. title (Inter 600);
  4. meta row (location · term · posted);
  5. score ring and tier badge;
  6. salary chip;
  7. skill chips (required, then preferred);
  8. up to 3 requirement bullets;
  9. linked "Open posting".
- Swipe buttons: two 56px glass circles, ✕ and ✓, with the ✓ ring emerald on hover.

**Job board table:** solid surfaces, 44px rows, sticky header with the eyebrow-style labels, row hover `slate-800/60`, and a selected row with a 2px emerald left bar. Group headers (Strong, Good…) are eyebrow labels with a count.

**Drawers and dialogs:** liquid glass, 28px radius, scrim `black/60` with a 4px blur. A confirm dialog lists the consequences ("Start filling 4 applications") with the primary button on the right.

**Toasts:** small glass pills at the bottom center, auto-dismissed after 3 s, never covering an action button (offset above the bottom bar on mobile).

**Empty states:** an Instrument Serif headline ("Nothing to *review* yet"), one line of slate-400 body text and one primary pill.

## Motion
- **Route content:** `fade-in-up`, 12px to 0, opacity 0 to 1, 0.5s, `cubic-bezier(0.16,1,0.3,1)`.
- **Newly scored rows:** a 600ms emerald background flash at 8%.
- **Swipe:** the card follows the drag, then leaves with translate and rotate in 250ms.
- **Hover:** 150–300ms color and scale changes, up to 1.03.
- **Reduced motion:** with `prefers-reduced-motion`, there is no translate and no scale, only opacity.

## Accessibility rules
- Body text is at least 4.5:1 contrast. Never put text on glass without a dark enough backdrop; glass sits on black, not on images.
- Status is never shown by color alone: always an icon or a word.
- Hit targets are at least 40px (44px on touch).
- Keyboard: every action is reachable; the swipe keys are ← / → / Z (undo).

## Product context (for generating screens)
Quipply is a local, single-user internship tracker:
- **Job board:** pull, filter, Recommended groups;
- **Swipe:** triage cards;
- **Applying:** the queue, runs, questions waiting for you, takeover and submit;
- **Profile:** contact, links, education, standard and EEO answers, bot-detection switches;
- **Resume import**, **Sheets** and **Settings**.

Tone: calm, honest, no hype. Copy is sentence case and concise. Example data must use clearly fake people (e.g. "Testy McTestface").
