# V1 spec: profile, job board and matching scaffold

Oct 21, 2026 · @Aspire

V1 is where you enter your information once, pull the current internship list with one button, and browse it with a match score for each job against your profile: whether you're eligible, what matches, and what you're missing. Applying to jobs moves to V1 spec.

> **MVP status (Nov 1, 2026):** the core loop is built (profile, resume import, job board, single-job description fetch and Score match). Deferred from this spec for now: Score selected, bulk description fetch, `match:eval` with labeled jobs, and FTS5 search. The app lives at the repo root instead of `apply-engine/`, and UI components are hand-written Tailwind instead of shadcn/ui. See `CHANGELOG.md` for the full list of differences.

## Scope

**V1 is done when** you can:

1. Fill in your full profile in the dashboard, or import it from your resume PDF and correct it, and it survives a restart.
2. Click **Pull jobs** and see active postings from the Simplify/Pitt CSC internship list posted in the last 7 days (524 on Oct 16; the window is adjustable), with what's new since your last pull.
3. Filter and sort that list, open a job, fetch its description, and mark it interested, skipped or applied.
4. Click **Score match** on a job (or **Score selected** on many) and get a score, a verdict, eligibility blockers, strengths with evidence, and the skills you're missing. The verdicts agree with your own labels on at least 14 of 20 hand-labeled jobs.

**In V1:** profile entry with sections for identity, education, experience, projects, skills, preferences, standard application answers and writing samples; resume upload and import; on-demand job pulling; job board with filters and statuses; on-demand description fetching; match scoring (eligibility rules in code, one model call per job, the score computed in code) with its UI, a demo script and an evaluation script.

**Deferred:**

- **Cheaper bulk scoring** (Message Batches API, embedding pre-ranking) — only if scoring cost becomes a problem.
- **Applying to jobs** — that's V2.
- **Automatic or scheduled pulling** — jobs are pulled only when you click the button.
- **Job sources other than the Simplify internship list** — the source interface allows adding them.
- **Multiple users or accounts** — single user only.

## Hard rules

1. **Nothing runs on a timer.** Jobs are pulled, descriptions fetched and matches scored only when you click a button.
2. **Imports never overwrite the profile silently.** Resume import produces a draft you review field by field; nothing is saved until you accept it.
3. **Work authorization, sponsorship, citizenship and EEO answers are entered by you only.** Resume import never fills them, and no model infers them.
4. **Your data stays local.** The profile, resume and job data live on your machine. The only data sent to a model is what a specific action needs (the resume text for import; for scoring, the job description plus the education, experience, project and skill sections of your profile), and only when you trigger it.
5. **Be polite to job sites.** Description fetches go one at a time with at least 1 second between requests and a clear user agent, using public APIs where they exist.
6. **Every model call is logged** with the action, model, prompt version, token counts and cost.

## How the pieces connect

&#91;embedded content: V1 data flow · profile and jobs feed the matcher\]

Every arrow from the left column is a button you click; nothing moves on its own. Inside the matcher, only the fit check calls a model. Eligibility and the final score are plain code.

## Frameworks for the AI and agent parts

Use the plain Anthropic TypeScript SDK for anything that is one model call with a structured answer, and the Claude Agent SDK only where a model must use tools in a loop. Skip general agent frameworks; this project has no multi-agent orchestration that would justify them.

| Part | When | What it needs | Use | Why |
| --- | --- | --- | --- | --- |
| Resume import | V1 | PDF in, structured profile out, one call | Anthropic TS SDK (`@anthropic-ai/sdk`), PDF sent as a document block, output validated with Zod | One request; Claude reads PDFs directly, so no PDF-parsing library is needed for the model path |
| Match scoring | V1 | One call per job, structured score, many jobs | Anthropic TS SDK + Zod; Message Batches API for bulk scoring | No tools or loop needed; batches are cheaper for scoring hundreds of jobs |
| Job description fetch | V1 | HTTP + text extraction | No model: public ATS APIs, else `@mozilla/readability` on fetched HTML | Deterministic and free |
| Locator agent | V2 | Tool loop over a live browser | Claude Agent SDK + Playwright MCP, read-only tool allowlist | Needs MCP tools and multi-turn reasoning, which the Agent SDK provides |
| Company research + short answers | Later | Web search, then a draft | Decide then: SDK with tool use, or the Agent SDK with a search tool | Depends on how many steps research takes |

**One `llm` module.** Every model call goes through `src/llm/` with one function shape, roughly `structured({ schema, prompt, input, model, promptVersion })`. It handles retries, Zod validation (one repair retry on invalid JSON), logging to `llm_calls`, and cost. Prompts live as versioned files in `src/llm/prompts/`. If you ever want to swap providers, only this module changes.

**Providers (decided Nov 1, 2026):** `src/llm/` supports both Gemini (`@google/genai`, Interactions API) and Claude (`@anthropic-ai/sdk`). The provider comes from the model ID: `gemini-…` uses `GEMINI_API_KEY`, `claude-…` uses `ANTHROPIC_API_KEY`. With a Gemini key set, the defaults are `gemini-3.5-flash-lite` for matching and `gemini-3.8-flash` for resume import; otherwise `claude-haiku-5-5` and `claude-opus-5-5`. Gemini gets the same JSON Schema (from Zod) as structured output, the resume PDF as an inline document, and `store: false` so requests aren't kept on Google's servers. On Gemini's free tier, Google may use prompts to improve its products; a paid key doesn't. Matching rules are unchanged: the model still only returns the checklist, and code computes eligibility, score and verdict.

**TAMU AI Chat (added Nov 18, 2026):** models starting with `protected.` use `TAMU_CHAT_API_KEY` and TAMU's OpenAI-compatible endpoint. With that key set, defaults are `protected.gemini-3.5-flash` (matching and resume formatting) and `protected.Claude-Sonnet-5` (resume import; PDF text is extracted locally instead of sending the PDF). The model still only returns the checklist; cost is not tracked because the API publishes no prices.

**Considered and not recommended now:**

- **LangChain / LangGraph:** a large abstraction layer for chains and graphs you don't have. It adds debugging cost, and the TypeScript versions trail the Python ones.
- **Mastra (TypeScript agent framework):** reasonable, but its workflows, memory and agents duplicate what the `llm` module and SQLite already do here.
- **Vercel AI SDK:** a good choice if you want one API across several model providers (its `generateObject` with Zod is pleasant). Use it instead of the Anthropic SDK only if multi-provider support matters to you.

**No RAG or vector store in V1.** Matching scores one job at a time, and your whole profile (a few thousand tokens) fits in each request, so there is nothing to retrieve. Keyword search over jobs is handled by SQLite FTS5. Embeddings become worth adding in three later cases: pre-ranking hundreds of fetched descriptions against your profile so only the top ones get a model call; matching differently-worded application questions to stored answers (V2+); and picking your most similar past answers as style examples for written answers. When that happens, use `sqlite-vec` in the same database rather than a separate vector service.

Verify current option names (structured output, PDF input, batches) against the Anthropic docs when implementing; pin SDK versions.

## Stack and repo layout

One TypeScript app: a local server that stores data and serves a React dashboard. V2 adds the browser and runner folders to this same repo.

| Piece | Choice |
| --- | --- |
| Runtime | Node 22 LTS, TypeScript strict, pnpm |
| Server | Fastify on `127.0.0.1`, JSON REST API |
| Dashboard | React + Vite, Tailwind + shadcn/ui components, TanStack Query for data, TanStack Table (virtualized) for the job list, React Hook Form + Zod for profile forms |
| Database | SQLite via better-sqlite3, Drizzle ORM and migrations |
| Validation | Zod schemas in `src/shared/`, used by server and dashboard |
| Model calls | `@google/genai` and `@anthropic-ai/sdk` behind `src/llm/`, picked by model ID (see Frameworks) |
| HTML extraction | `jsdom` + `@mozilla/readability` for descriptions without an API |
| Tests | Vitest; saved JSON and HTML fixtures, no live network in tests |
| Config | `.env`: `GEMINI_API_KEY` and/or `ANTHROPIC_API_KEY`, port, data folder, model IDs |

```text
apply-engine/
  src/
    server/            # Fastify app, routes
    db/                # Drizzle schema, migrations
    shared/            # Zod schemas: Profile, Job, MatchResult, API types
    profile/           # profile service, resume import
    jobs/
      sources/         # JobSource interface + simplify-internships.ts
      pull.ts          # on-demand pull, upsert, closed detection
      describe/        # description fetchers: greenhouse, lever, ashby, generic
    match/
      matcher.ts       # Matcher interface, RubricMatcher, NotScoredMatcher fallback
      eligibility.ts   # rules, no model
      llm-fit.ts       # one model call, returns FitChecklist
      score.ts         # checklist -> score + verdict
      eval.ts          # match:demo and match:eval scripts
    llm/               # client, structured(), prompts/, cost logging
  web/                 # React dashboard
  data/                # SQLite file + uploaded resumes (gitignored)
  fixtures/            # sample listings.json slice, API responses, HTML pages
  tests/
  SPEC.md  CLAUDE.md  CHANGELOG.md
```

## Data model

Eight tables in one SQLite file. Every table has `id`, `created_at`, `updated_at`. The profile is one row of Zod-validated JSON sections, so adding a field later is a schema change in code, not a migration.

| Table | Purpose | Key columns |
| --- | --- | --- |
| `profile` | Your information, single row | `data` (JSON matching the `Profile` Zod schema, see Profile), `version` (increments on every save; used to know when match scores are stale) |
| `resumes` | Uploaded resume files | file\_path, original\_name, label (e.g. "SWE"), is\_default, extracted\_text |
| `resume_imports` | Drafts from resume import | resume\_id, draft (JSON), status (pending / accepted / discarded), llm\_call\_id |
| `job_pulls` | One row per Pull jobs click | source, started\_at, finished\_at, added, updated, closed, error, etag |
| `jobs` | One row per posting | source, source\_listing\_id (unique with source), company, company\_url, title, locations\[\], terms\[\], category, degrees\[\], sponsorship, url, ats\_type, date\_posted, date\_updated, active, first\_seen\_pull\_id, last\_seen\_pull\_id, user\_status (new / interested / skipped / applied), notes |
| `job_descriptions` | Fetched description text | job\_id, text, html (optional), method (greenhouse\_api / lever\_api / ashby\_api / workday\_api / oracle\_api / json\_ld / readability / manual), fetched\_at, error |
| `job_matches` | Match results | job\_id, profile\_version, matcher\_version, status (not\_scored / scored / error), result (JSON matching `MatchResult`), computed\_at |
| `llm_calls` | Audit of every model call | action, model, prompt\_version, input\_tokens, output\_tokens, cost\_usd, duration\_ms, ok, error |

`ats_type` is derived from the posting URL's host at pull time (workday, greenhouse, lever, ashby, oracle, icims, smartrecruiters, other), since V2 will need it.

## Profile

The profile is the single source of truth for matching now and for filling applications in V2. Each section is its own form card with its own Save button; fields marked "you only" are never filled by resume import.

| Section | Fields | Notes |
| --- | --- | --- |
| Identity | legal first, middle, last name; preferred name; pronouns (optional) |  |
| Contact | email, phone, street, city, state, postal code, country |  |
| Links | LinkedIn, GitHub, portfolio/website, other (label + URL) |  |
| Education (list) | school, degree type (BS/BA/MS/PhD/other), major(s), minor(s), GPA + scale, start date, expected graduation (month + year), relevant coursework, honors | Ordered; first entry is the current one |
| Experience (list) | company, title, employment type (internship / full-time / part-time / research / TA), location, start, end or current, bullet points, skills used |  |
| Projects (list) | name, role, dates, description bullets, skills, link |  |
| Skills | languages, frameworks/libraries, tools/platforms, domains (e.g. ML, distributed systems), each with an optional level (familiar / proficient / expert) | Used heavily by matching |
| Preferences | target roles/categories, terms (e.g. Summer 2027), locations, remote OK, willing to relocate (yes / no / some places), company exclusions, minimum pay (optional) | Drives job filters and the eligibility step |
| Work authorization (you only) | authorized to work in the US, need sponsorship now, need sponsorship in the future, citizenship status, security clearance | Stored as explicit answers, never inferred |
| Standard answers (you only for EEO) | over 18, earliest start date, available for full term, how you heard about us (default), gender, race/ethnicity, veteran, disability, transgender, sexual orientation, relocate, on-site, commute, internship dates, desired compensation, relatives employed, restrictive covenants (Dec 1, 2026) (each with "decline to answer" as a choice) | Feeds the V2 answer ladder |
| Writing samples (list) | title, kind (essay / application answer / email / other), text | For voice matching later |
| Resumes | uploaded PDFs with a label and a default | Managed on the same screen |

Add **Export** and **Import** buttons for the whole profile as a JSON file, so you have a backup and can edit in bulk.

## Resume import

Uploading a resume can pre-fill the profile, but only as a draft you approve. This is V1's only model call.

1. You upload a PDF (stored under `data/resumes/`) and click **Import from resume**.
2. The server sends the PDF to Claude as a document with a prompt asking for the profile sections that a resume can contain: identity, contact, links, education, experience, projects, skills. The response must match a Zod schema (a subset of `Profile`); invalid output gets one repair retry.
3. The draft is stored in `resume_imports` and shown as a side-by-side review: current profile value vs. imported value for each field, with a checkbox per field (new fields pre-checked, changed fields unchecked).
4. **Accept selected** merges the checked fields into the profile and bumps its `version`. **Discard** drops the draft.

Prompt rules: extract only what is written; never guess dates, GPA or contact details; leave a field empty rather than infer it; keep bullet text verbatim. Work authorization, standard answers and preferences are excluded from the schema entirely.

**Formatting pass (added Nov 27, 2026).** Between steps 2 and 3, a second model call (`FORMAT_MODEL`, a fast model by default) reformats the draft by a rubric in `src/llm/prompts/resume-format@1.md`:
- no bullet characters or trailing periods,
- broken words rejoined,
- straight quotes,
- spaced en dash between a name and its subtitle,
- capitalization of names kept.

Code then keeps a change only if the field's content is identical: the same letters and digits in order, plus `% ~ + $ # & @` and decimal points, ignoring case, spacing, dashes, bullets, quotes, commas and periods. Other rules:
- Bullets may be split or joined if the combined content matches.
- Dates, URLs, email, phone, GPA, degree type, employment type and `current` are never taken from the model.
- A section whose entry count changed is left as imported.

Applied and rejected changes are stored in `resume_imports.format_report` and shown, with before and after, on the review screen. If the call fails, the unformatted draft is used and the error is shown there.

Also store plain extracted text of the resume (with a PDF text library such as `pdf-parse`, no model) in `resumes.extracted_text`, for search and later matching.

## Job board

Jobs come from the public `listings.json` that powers the Simplify/Pitt CSC internship repo, a structured stand-in for the SWElist emails. It's pulled only when you click **Pull jobs**.

**Source** (`jobs/sources/simplify-internships.ts`, implementing a `JobSource` interface with `pull(): Promise<RawListing[]>`):

- URL, configurable: `https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json`. The repo name changes each recruiting season, so keep it in config.
- About 13 MB, about 17,000 entries, about 4,800 with `active && is_visible` (checked Oct 16).
- Send the last pull's `ETag` as `If-None-Match`; a 304 means nothing changed.
- Fields used: `id`, `company_name`, `company_url`, `title`, `locations`, `terms`, `category`, `degrees`, `sponsorship`, `url`, `active`, `is_visible`, `date_posted`, `date_updated`. Validate each entry with Zod and skip (and count) malformed ones rather than failing the pull. `date_posted` is a Unix timestamp in seconds.
- `sponsorship` is "Other" for nearly all active entries, so show it but don't filter on it by default.

**Pull window:** keep only postings whose `date_posted` falls in the last N days. N defaults to 7 and can be changed in Settings or in a dropdown next to the button (3, 7, 14, 30, or all). The file has no date query, so it is always downloaded whole and the window is a filter applied before the upsert. On Oct 16, the windows kept 315 (3 days), 524 (7), 1,069 (14) and 2,048 (30) of 4,821 active postings. Jobs already stored are still updated and still marked closed when they go inactive, even if they've aged out of the window. If the window was widened since the last pull, skip the ETag shortcut so older postings get added.

**Pull steps:** create a `job_pulls` row → download → validate → upsert into `jobs` in one transaction (insert new, update changed, set `active = false` on entries no longer active or visible) → record added/updated/closed counts → show them in a toast and on the Jobs screen header.

**Browsing:**

- Default view: active jobs in the **Recommended** order (decided and built Dec 1, 2026; see "Keyword match and the Recommended order" under Matching), with a header and count per tier, and a "New" badge on jobs first seen in the latest pull. A Sort menu switches to Newest or Match score; clicking a column header sorts by that column.
- Filters: text search over company, title and fetched descriptions (SQLite FTS5), category, term, location (text + "remote"), ATS, posted within N days, degree, user status, and later match score. "Apply my preferences" sets filters from your profile preferences.
- Row actions: open posting (new tab), mark interested / skipped / applied, add a note. Bulk actions on selected rows.
- Job detail panel: all listing fields, description (with a **Fetch description** button), match panel, your notes.

A second source (the Simplify new-grad repo) can be added later through the same interface; check its file path and schema before adding it.

## Job descriptions

The listings file has no description text, and matching needs it. Descriptions are fetched on demand: from the job detail panel, or for selected rows with **Fetch descriptions** (one at a time, at least 1 second apart, with a progress bar and a cancel button).

**Fetchers**, tried in order by `ats_type` (verify each endpoint against current docs and save a sample response as a fixture):

| ATS | Method |
| --- | --- |
| Greenhouse | Public Job Board API: `boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>` (board and id parsed from the URL) |
| Lever | Public postings API: `api.lever.co/v0/postings/<company>/<posting id>` |
| Ashby | Public posting API for the job board (check Ashby's docs for the endpoint) |
| Workday | The page's own JSON feed: `<host>/wday/cxs/<tenant>/<site>/job/<path>` → `jobPostingInfo.jobDescription` (tenant, site and path parsed from the URL; locale prefix and `/apply` dropped) |
| Oracle Recruiting Cloud (JPMorgan Chase and others on `*.oraclecloud.com/hcmUI/CandidateExperience`) | `<host>/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails` with `finder=ById;Id="<id>",siteNumber=<site>` → description, responsibilities and qualifications |
| BambooHR (`<company>.bamboohr.com/careers/<id>`) | The page's own JSON feed: `<origin>/careers/<id>/detail` → `result.jobOpening.description`; a status other than `Open` is reported as `expired` (verified live 2026-11-29) |
| Everything else | Fetch the page, then try in order: schema.org `JobPosting` JSON-LD; `@mozilla/readability` on the page with navigation and cookie banners removed; the best description-style block. If the result is under about 500 characters or does not read like a posting, report why (see below) |

**Browser step (added 2026-11-29):** when the plain page ends in `needs_browser` or `no_description`, the same page is opened once in a fresh headless Chromium (no saved profile or cookies; images, fonts and media skipped; nothing clicked or typed), and the same extraction runs on the rendered HTML (method `browser`, at most 25 seconds). It never runs after `blocked`, `expired` or `not_found`, and a bot check on the rendered page is still reported as `blocked`. If Chromium isn't installed, the error says to run `pnpm exec playwright install chromium`. Checked live on UKG/UltiPro and Workable, which only work this way.

A redirect that lands on a recognised platform is re-routed to that platform's fetcher, and if an ATS API is blocked or down the posting page is tried before giving up. Every request has a 20 second timeout so one stalled site cannot hold up the queue. Failures are reported as one of: `not_found`, `expired`, `blocked` (never bypassed), `unsupported`, `network`, `timeout`, `needs_browser`, `no_description`, `http_error`. A failed refresh keeps the earlier text.

Store plain text (HTML stripped, whitespace normalized) in `job_descriptions`. Pages that render their text with JavaScript and have no feed we recognise may still need a real browser; those can be handled once Playwright exists. Show the error state in the UI with an "Open posting" link and a box to paste the description manually.

## Matching

V1 scores each job in three steps. Code checks hard eligibility rules first. Then one model call lists the posting's qualifications and checks each against your profile, quoting evidence. Finally, code turns that checklist into a score and a verdict. The model never picks the number, so scores stay consistent across jobs, and a job with no description is not scored at all.

**Interface and types** (`src/match/` and `src/shared/match.ts`; `NotScoredMatcher` stays as the fallback for tests and for jobs without a description):

```ts
export interface Matcher {
  readonly version: string;                  // 'rubric@1'; bump when prompt, weights or rules change
  score(input: MatchInput): Promise<MatchResult>;
}

export type MatchInput = {
  profile: Profile; profileVersion: number;
  job: Job; description: string | null;
};

// What the dashboard renders (Zod schema)
export type MatchResult = {
  status: 'not_scored' | 'scored' | 'error';
  score: number | null;                                   // 0-100, computed in code
  verdict: 'strong' | 'good' | 'stretch' | 'weak' | 'ineligible' | null;
  eligibility: { eligible: boolean | null; blockers: { rule: string; detail: string }[];
                 checks?: EligibilityCheck[] };       // every code rule and its outcome (rubric@4+)
  modelChecks?: EligibilityCheck[];                    // field of study + hard requirements no rule handles; never block
  cap?: { limit: number; requiredMissing: number; uncapped: number } | null;  // set when the cap lowered the score
  strengths: { point: string; evidence: { job: string; profile: string } }[];
  gaps: { point: string; severity: 'required' | 'preferred' }[];
  skills: { required: { skill: string; have: boolean; partial?: boolean }[];   // partial = met "partial"
            preferred: { skill: string; have: boolean; partial?: boolean }[] };
  summary: string | null;
  warnings: string[];   // e.g. 'posting mentions a clearance requirement', 'low confidence'
  basis?: { judged: number; total: number };  // requirements the score rests on (not "unclear") out of all listed
  ignored?: { point: string; kind: 'required' | 'preferred'; claimed: 'yes' | 'partial' | 'no';
              jobQuote: string; profileEvidence: string | null;
              reasons: ('job_quote_not_found' | 'evidence_not_found')[] }[];  // quote-check rejects, shown under "Not counted"
};

// One checklist row. fail = blocker (code rules only); unknown = your profile doesn't answer it;
// warn = worth checking, never blocks; pending = judged by the model when you score.
export type EligibilityCheck = {
  rule: string; label: string;
  status: 'fail' | 'unknown' | 'warn' | 'pass' | 'pending' | 'not_mentioned';
  detail: string; quote: string | null;           // the listing/posting text the rule matched
  source: 'rule' | 'model';
};

// What the model returns (Zod schema); the model never returns a score
export type FitChecklist = {
  requirements: {
    text: string;                                  // short paraphrase
    kind: 'required' | 'preferred';
    category: 'skill' | 'experience' | 'education' | 'field_of_study' | 'other';
    met: 'yes' | 'partial' | 'no' | 'unclear';
    jobQuote: string;                              // exact words from the posting
    profileEvidence: string | null;                // exact words from the profile
  }[];                                             // at most 15
  hardRequirements: { text: string; jobQuote: string }[];  // citizenship, clearance, grad window, location
  summary: string;
};

export class RubricMatcher implements Matcher {
  version = 'rubric@4';   // rubric@1 until Nov 1, 2026; @2 and @3 loosened the quote check (see Quote check);
                          // @4 (Nov 27, 2026): eligibility checklist, two new rules, field of study, visible cap
  async score(input: MatchInput): Promise<MatchResult> {
    if (!input.description) return notScored('No description yet; fetch it first.');
    const elig = checkEligibility(input);           // eligibility.ts, no model
    if (!elig.eligible) return ineligible(elig);    // stops here, no model call
    const fit = await llmFit(input);                // llm-fit.ts, one call via src/llm
    return assemble(elig, verifyQuotes(fit, input)); // score.ts
  }
}
```

**Step 1 — Eligibility, no model** (`eligibility.ts`). A rule blocks only when the posting clearly states the requirement and your profile clearly conflicts; anything uncertain becomes a warning instead.

| Rule | Blocks when | Source of truth |
| --- | --- | --- |
| `term` | The listing's terms don't overlap your preferred terms (ignored when the listing says N/A) | Listing `terms`, profile preferences |
| `degree` | Your current degree level isn't in the listing's `degrees` list (check its exact values in the data) | Listing `degrees`, profile education |
| `citizenship` | The listing's `sponsorship` says citizenship is required, or the description matches phrases like "must be a U.S. citizen" / "U.S. citizenship is required", and you aren't a citizen | Description, work authorization |
| `clearance` | The description requires an active security clearance and you don't have one | Description, work authorization |
| `sponsorship` | The description says the company won't sponsor ("unable to sponsor", "will not provide sponsorship") and you need sponsorship now or later | Description, work authorization |
| `grad_window` | The description gives a graduation range ("graduating between Dec 2026 and Jun 2027") and your expected graduation is outside it | Description, education |
| `student_status` | The description says you must be returning to school ("returning to school after the internship", "at least one semester remaining") and you graduate before the earliest wanted listing term ends. Without that statement, graduating before the term ends is only a warning | Description, listing `terms`, education |
| `export_control` | The description clearly requires U.S. person status ("must be a U.S. person", "open only to U.S. persons") and you're on a visa. A bare ITAR or export-control mention, or citizenship "other" (refugees and asylees qualify), is a warning | Description, work authorization |

Location mismatches are a warning, not a blocker. Keep the phrase lists in one file with tests for wordings that must and must not trigger ("sponsorship is available" must not block).

*Added Nov 27, 2026 (`rubric@4`):* every rule records a checklist row (`checks`), including rules that passed or that the posting never mentions, with the text that triggered it. Rows that need a profile answer link to the profile. Field of study ("CS, CE or a related field") is too fuzzy for a phrase rule, so the model judges it as a `field_of_study` requirement. It counts toward the score like any other requirement and appears in the checklist marked "model", but it never makes a job ineligible; eligibility still never depends on the model. The rules also run live, with no model and no network, on every board and job load (`liveEligibility` in `src/jobs/queries.ts`, about 60 ms for 2,000 jobs), using the listing fields alone when there's no description. So there is no "check all" button: the board always shows current blockers and can hide ineligible jobs.

**Step 2 — Fit check, one model call** (`llm-fit.ts`, prompt in `src/llm/prompts/match-fit@2.md`; `@1` is kept for history). The model gets the job title, company and description (truncated at 15,000 characters with a warning) and only the education, experience, projects and skills sections of the profile, as JSON. It never sees contact details, work authorization, EEO answers or writing samples. Use a small model from config (`MATCH_MODEL`) and compare it against a stronger one on the labeled set before settling.

System prompt, version 2 (Nov 27, 2026; adds rule 3 on categories and field of study, asks for profile values instead of JSON in evidence, and lists export control and returning-to-school as hard requirements):

```text
You compare one job posting with one candidate profile and return a requirements
checklist as JSON. You do not score or rank; code does that.

Rules:
1. List each distinct qualification the posting asks for, at most 15. Merge
   duplicates. Skip benefits, company descriptions and application instructions.
2. kind = "required" if the posting says required, must, minimum or basic
   qualifications, or gives no qualifier. kind = "preferred" for preferred,
   nice to have, bonus or plus.
3. category:
   - "field_of_study" when the posting names majors or fields of study
     ("pursuing a degree in Computer Science, Computer Engineering or a related
     field"). Make it its own item, separate from the degree level. Judge it
     against the profile's majors and minors: "yes" if a major is named or is
     clearly the same field (Software Engineering counts for Computer Science);
     "partial" if it is plausibly "related" or only a minor matches; "no" if the
     major is clearly a different field.
   - "skill" for languages, frameworks and tools; "experience" for work or
     project experience; "education" for degree level, coursework or GPA;
     "other" for anything else.
4. met:
   - "yes" only if the profile explicitly shows it. Close synonyms count
     (JS = JavaScript, Postgres = PostgreSQL); related but different things do
     not (React is not Vue, C is not C++).
   - "partial" if the profile shows part of it (one year when two are asked;
     coursework but no project).
   - "no" if the profile is specific enough to show it is missing.
   - "unclear" for soft skills or anything a profile cannot show.
5. jobQuote: copy the exact words from the posting. profileEvidence: copy the
   exact words of a profile value ("Computer Science", "SQL"), never JSON field
   names, quotes or brackets; null when met is "no" or "unclear".
6. Put citizenship, U.S. person or export-control (ITAR), security clearance,
   sponsorship, graduation-date, returning-to-school or enrollment, and location
   requirements in hardRequirements with an exact quote. Do not decide
   eligibility, and do not also list them in requirements.
7. Never invent experience, skills or numbers. If the posting lists no real
   qualifications, return an empty requirements list.
8. summary: one or two plain sentences naming the biggest strength and the
   biggest gap.
Return only JSON matching the schema.
```

User message: `<job title="…" company="…">{description}</job>` followed by `<profile>{profile subset as JSON}</profile>`.

**Quote check (code).** For every requirement, `jobQuote` must appear in the description and `profileEvidence` must appear in the serialized profile, compared after normalizing whitespace and case. An item whose evidence isn't found is downgraded to `unclear` and counted in a warning, so invented evidence can't raise a score.

*Changed Nov 1, 2026 (`rubric@2`):* models often cite several profile entries at once ("Python, TypeScript, SQL", "BS in Computer Science", "Software Engineering Intern at Acme"), and the exact-quote rule rejected these, which left scores resting on one or two items. Evidence now also passes when it is a list (split on commas, semicolons, slashes, "and", "&") whose every part appears in the profile as whole words ("SQL" doesn't match inside "PostgreSQL"). Parts joined by "at" or "in" must all come from the same profile entry, so a title from one job can't be paired with another job's company. A part may also be built only from whole field values of one entry, plus that entry's field names and small connectors ("BS Computer Science", "graduation 2028-05", "Operating Systems coursework"). Paraphrases, partial values, wrong values and invented entries still fail. `jobQuote` is unchanged and must still be exact.

*Changed Nov 27, 2026:* some models quote the profile as the JSON they were given (`"majors": ["Computer Science"]`, `"name": "SQL"`); in a live run every such quote failed and the score fell to 0 on 2 of 9 items. Evidence with JSON keys is now unwrapped to `majors: Computer Science` (only quotes, brackets and braces are removed) and checked with the field-name rule above, so wrong or invented values still fail. Prompt v2 also asks for values instead of JSON. Each `hardRequirements` quote must appear in the description too, or it is dropped.

**Step 3 — Score and verdict, in code** (`score.ts`):

- Weights: required items 3, preferred 1. Values: yes 1, partial 0.5, no 0. Unclear items are left out.
- `score = round(100 × Σ(weight × value) / Σ weight)` over the judged items.
- Two or more required items marked "no" cap the score at 59. When the cap actually lowers the score, the result records `cap` and the match panel says "Capped at 59: N required items are missing. It would be X otherwise."
- Fewer than 3 judged items add the warning "low confidence".
- The result records `basis` (judged items out of all listed). The match panel shows "Based on X of Y requirements" and the job table shows "X of Y judged", highlighted when fewer than 3, so a score resting on one or two items is visible.
- The result also records `ignored`: each item the quote check rejected, with what the model claimed, its quotes and why it failed. The match panel lists them in a collapsed "Not counted" section. They never count toward the score and never appear as strengths.
- Verdict: 80+ strong, 65–79 good, 50–64 stretch, below 50 weak; `ineligible` comes only from step 1. Keep the weights and thresholds in config and tune them on your labels.
- Strengths = items met "yes" with their evidence; gaps = items met "no" or "partial", required first; the skills checklist = items in the skill category.
- `hardRequirements` the model found that no step-1 rule handled become `modelChecks` rows ("Location: Onsite in Torrance, CA. No rule checks this; read it yourself."), never blockers. Before rubric@4 they were warnings.
- Eligibility warnings are no longer copied into `warnings`; the checklist rows carry them.

**In the app:**

- **Score match** on the job panel and **Score selected** on the board. Score selected first shows the job count and an estimated cost (about 4 characters per token, prices from config) and asks to confirm; then it runs two jobs at a time with a progress bar and cancel.
- Results are saved to `job_matches` and reused until the profile version or the matcher version changes; then the panel says "profile changed, rescore".
- The match panel shows the eligibility checklist first (live code rules plus the model rows from the last score, failures first, unmentioned rules on one line), then the score, verdict, cap, strengths with evidence, gaps, skills checklist, summary and warnings. The board gets a sortable score column and a minimum-score filter.
- The board shows "Ineligible" and the blocking rules for any job the live rules block, scored or not (sorted below unscored jobs), and an Eligibility filter (All, Eligible, Overridden, Ineligible; it replaced the "Hide ineligible (N)" toggle on Dec 1, 2026).

### Keyword match and the Recommended order (decided and built Dec 1, 2026)

**Decision (the user, Dec 1):** "have first 50 in deck scored based on initial latex and ATS keyword matching which should be automatic if we retrieve description. from here we can do a more in depth scoring when swiping." And: "the scoring should retain the same logic." So there are two signals, and only one of them is a score:

- **Keyword match (code only, a ranking signal):** the posting's terms from a curated dictionary (`src/jobs/skills-dictionary.ts`: about 260 languages, frameworks, cloud and data tools, practices, degrees and majors, with aliases: JS = JavaScript, Postgres = PostgreSQL, k8s = Kubernetes; C++, C#, .NET kept whole) against your default resume's extracted text plus your profile skills, degrees and majors (`src/jobs/skills.ts`, `src/jobs/cards.ts`).
  - Whole words only, by tokenizing once (no substring matches, no backtracking). Words that are also everyday words or letters (Go, R, C, Swift, Spark) count only with their exact capitalization and in a skills context.
  - Terms under a Requirements-style heading weigh 3, under Nice to have (or marked "preferred" inline) 1, elsewhere 1. With one degree level you have ("BS or MS"), the others aren't counted missing.
  - `JobRow.keyword = { pct, matched[], missing[], required: {matched,total}, preferred: {matched,total} }`, computed on load and cached per job by description and keyword-set key. Shown as **"Keyword match 72%"**, never as a fit score. It never feeds the AI score, the verdict, the tier or eligibility.
- **The AI fit score is unchanged:** the same rules, matcher (`rubric@4`), prompt (`match-fit@2`), weights, caps, thresholds and quote check. A test pins `MATCHER_VERSION` and `SCORE_CONFIG`, and checks a scored job's result is identical with and without keyword data.
- **Recommended order** (`src/shared/rank.ts`, used by the board and Swipe): tiers Strong (≥ 80), Good (65–79), Likely fit not scored (eligible, matches your role, term and location preferences), Stretch (50–64), Not scored, Weak (< 50), Eligible by your override, Ineligible. Tier membership comes only from the AI score and the code eligibility rules. Inside a tier: AI score, then keyword match, then your skills it names, fewer unknown checks, newest. Old scores keep their tier, marked "rescore".
- **"Mark eligible anyway" (per job, your decision only):** `jobs.eligibility_override` plus the blocker rules it covers (migration `0008_eligibility_override`). `checkEligibility` moves covered blockers to `overridden`; a different blocker appearing later still blocks. An overridden job can be scored (one model call) and filled, ranks in its own tier near the bottom, and has a filter ("Overridden") on the board and in Swipe. The checklist shows the overridden rule struck through. No model or rule ever sets it; profile answers on forms don't change.
- **Card details in the list:** every `JobRow` carries `card` (pay, the top 3 requirement bullets with eligibility boilerplate last, and, for AI-scored jobs, the required and preferred stack from the match checklist plus the description, with the ones you have), `keyword`, `estimate` and `rank`. Swipe and the board need no per-job request. Measured: about 540 B per job extra, 786 KB for 800 jobs that all have long descriptions; the first load after a restart builds the cache (under a second for 800), later loads take under 100 ms.

**Demo and evaluation scripts:**

- `pnpm match:demo <jobId>` prints the exact system prompt, the user message, the raw model JSON and the final `MatchResult` for one job. Use it to show one real input and output.
- `pnpm match:eval` runs the matcher on `fixtures/match-labels.json`: about 20 jobs with saved descriptions, each labeled by you with the expected verdict, eligibility and key gaps. It reports verdict agreement, agreement within one step ("good" vs. "strong"), eligibility accuracy, and how many quotes failed the check, and lists every disagreement. It calls the model, so it runs by hand only, never in tests.

## Dashboard screens

Three screens and a settings page, at `http://127.0.0.1:<port>`.

| Screen | Shows | Actions |
| --- | --- | --- |
| Profile | Section cards (see Profile), resumes, completeness meter (which sections are empty) | Edit and save per section; upload resume; Import from resume → review screen; export/import JSON |
| Resume import review | Current vs. imported value per field | Check fields, Accept selected, Discard |
| Jobs | Pull jobs button with last-pull time and counts; filterable, sortable job table; detail panel with description and match panel | Pull jobs; filter; mark status; add note; fetch descriptions; score match; score selected (with a cost estimate) |
| Settings | Data folder, model IDs, API key status, listings source URL, pull window (default 7 days), cost so far (from `llm_calls`), Appearance (theme) | Save; pick a theme (saved at once) |
| Swipe | One job card at a time (company, title, locations, term, category, match score, eligibility blockers), with a progress sidebar: deck progress, this session's interested/skipped counts, pipeline counts and recently liked jobs | Swipe or press → for interested, ← to skip, Z to undo; category and eligibility filters; practice mode |
| Applying | The run in progress (job, state, latest steps), questions waiting for your answer across every prepared job, and recent runs with what each left for you | Answer a question once for every job; open a job; cancel the run; view the run screenshot |
| Spreadsheets | Connected .xlsx/.csv files and a grid editor for the chosen worksheet | Connect by path or upload a copy; edit cells; add rows and columns; delete rows; save to the file; reload; download; disconnect |

### V1 frontend design (2026-11-01)

- Dark ink surfaces, lilac accents, softly rounded shapes, and no decorative gradients or emoji. A persistent desktop sidebar becomes compact navigation on mobile.
- Jobs use a virtualized table with role/company together, location/term together, score, posted date, and status. The table shares the page's vertical scroll area, so the heading and filters scroll away and jobs can fill the viewport. Only wide columns use horizontal scrolling; there is no nested vertical list scrollbar. Listing metadata remains available in the detail dialog.
- Status tabs separate Explore (hides skipped), Interested, Applied, Skipped, and All jobs. Search, category, term, and minimum score stay visible; location, remote, platform, posting age, degree, profile preferences, and closed postings live under Filters.
- Minimum score accepts any integer from 0 to 100. Empty means any score; entering 0 includes numeric scores of zero but excludes unscored, failed, and ineligible results without a numeric score. Posting age accepts a custom number of days; empty means any date.
- Reset all restores the default filters and hides closed postings. **Temporary (2026-11-30):** the default platform filter is Greenhouse and Lever (`DEFAULT_ATS`), with a visible "Show all platforms" link. Changing filters clears selections; bulk actions target only the visible selected jobs and retain that target set while the request is running.
- The job detail dialog supports Escape, keyboard focus containment, and return of focus to the prior control. Notes retain their existing save-on-blur behavior with visible save feedback.
- Profile retains every section and its own Save button, with section shortcuts and saved-section indicators. Profile saves/imports refresh cached match results so stale scores are shown correctly.
- Settings accepts a custom default pull window (0?3650 days; 0 means all). The Jobs pull selector also displays a custom saved default.
- Empty states explain the next action: before the first pull, show the empty board, the listing source, and a Pull jobs action; a filtered empty result offers Reset filters.

### Themes and the design system (decided and built Dec 1, 2026)

The visual source of truth is `.superdesign/design-system.md` ("Observe, for job hunting"). The look above (dark ink, lilac) is kept as the **classic** theme.
- **Two themes**, chosen in **Settings › Appearance** and saved as `theme` in `<DATA_DIR>/settings.json`:
  - `observe` (default): black and white, one emerald accent, liquid glass on floating chrome only (sidebar rail, header queue pill, job drawer, toasts, swipe card and buttons, phone tab bar), Instrument Serif page titles, pill buttons, chips and inputs, a score ring.
  - `classic`: the look before Dec 1, 2026. Its colors, radii and fonts are byte-identical; `scripts/ui-compare.ts` checks computed styles and screenshots against a baseline taken before the restyle.
  - An old settings file without `theme`, or with an unknown one, loads as `observe` (other settings are kept).
- **How it applies:**
  - `<html data-theme>` selects the theme. Every color is a CSS custom property in `web/src/tokens.css`, generated from `web/src/theme-tokens.ts` (the one JS-readable token table). Tailwind's `slate-*`, `accent` and `font-sans` names point at those tokens, so utility classes follow the theme. Observe-only rules live in `web/src/observe.css`, each scoped to `:root[data-theme='observe']`.
  - Markup differs only where the design needs it, through `useTheme()` (`web/src/theme.ts`): the primary pill's nested icon circle (`Button trailingIcon`), `PageTitle` (serif with one italic word), `ScoreRing` (board, swipe card, job panel), the observe swipe card order, and the phone tab bar. Classic renders its old markup.
  - **First paint:** the server (and Vite in dev) replaces `__QUIPPLY_THEME__` in `index.html` with the saved theme on each request; an inline script falls back to `localStorage['quipply.theme']`, then `observe`. The app mirrors the choice to localStorage (every access in try/catch), and when `GET /api/settings` disagrees, the server wins. So the theme survives reloads and restarts.
  - **Saving:** Appearance applies the theme at once and saves it with `PATCH /api/settings` (`{ theme }`; merges into the saved settings). `PUT /api/settings` without `theme` keeps the saved one; an unknown theme is a 400.
- **Fonts:** Inter (variable) and Instrument Serif (regular, italic) are self-hosted as `woff2` in `web/public/fonts/` with their OFL licenses, loaded only under observe under our own family names (`Quipply Inter`, `Quipply Instrument Serif`), so classic still falls back to system fonts as before. No Google Fonts request and no new external host.
- **Layout rules kept in both themes:** the document never scrolls (each page scrolls in its own `position: relative` container); the floating rail sits in the flex row with margins, not `position: fixed`; the phone tab bar is fixed, and `main` reserves its height with padding.
- **Phones (observe):** a bottom glass tab bar with five places (Board, Swipe, Applying, Profile, Settings). Spreadsheets is linked from the top of Settings.
- **Glass fallbacks:** without `backdrop-filter`, or with `prefers-reduced-transparency: reduce`, glass becomes solid `--c-glass-solid` with a 1px border. Tables, forms, question lists and step logs are always solid.
- **Motion:** route content fades in and rises 12px; newly scored board rows flash emerald once (600 ms). With `prefers-reduced-motion`, only opacity changes and the flash is a static tint. Classic keeps its old transitions.
- **Accessibility:** observe text tokens meet 4.5:1 on their backgrounds (`tests/theme-tokens.test.ts`); the focus ring is 2px emerald with a 3px offset (classic keeps its 3px violet ring); primary actions are at least 40px tall (44px on phones); status always has a word or icon.
- **Rule for new UI:** use the tokens (`var(--c-…)`) or the remapped Tailwind classes and the components in `web/src/components/ui.tsx`, never hex literals (a test fails on any hex color in `web/src` outside the token files), and check both themes with `scripts/ui-check.ts --theme classic|observe`.
- **Revert:** Settings › Appearance › Classic, or the file snapshot of the old `web/` folder in `data/backups/ui-classic-2026-12-01/` (see its `RESTORE.md`).

### Swipe review and spreadsheets (added 2026-11-29)

**Swipe** is a faster way to triage the job board. It adds no new state: swiping right sets the job's status to `interested`, swiping left sets `skipped`, and undo sets it back to `new`, all through `PATCH /api/jobs/:id`.
- The deck holds open jobs with status `new`, in the Recommended order (see Matching), or newest first. Filters: category, Show (all with ineligible last, eligible only, overridden), order, practice.
- **The deck keeps its place (changed Dec 1, 2026):** cards you've swiped stay out and never reorder; the card on top is pinned (a score landing never swaps it); the cards below it follow the live order, so new scores and keyword matches re-rank only cards you haven't reached. The place (top card, swiped cards, undo history) is kept per filter choice outside the page (`web/src/pages/swipe-store.ts`), mirrored to localStorage, and the top card is in the URL (`#/swipe/<id>`), so leaving the page, a list reload or a page reload continue where you were. **New deck** starts over. (Brief 02's server-side deck table was not built; the local store covers navigation and reloads.)
- Practice mode swipes without saving, in its own deck.
- **Card details (changed Dec 1, 2026):** everything comes from the list payload, so no card makes its own request: the AI fit ring and tier badge (or "Keyword match 72%" with matched and missing keyword chips when there's no AI score), the pay chip, the stack chips (required solid, preferred outlined, an emerald dot on ones you have), up to 3 requirement bullets, and a linked title. A job without a description says "Description not fetched yet" with its queue state and a **Read it now** button. **Get details** and **Fetch details for each card** are gone.
- **Look-ahead AI scoring (added Dec 1, 2026):** when the top card changes, the page sends the deck from that card on (`POST /api/queue/lookahead`, your action, not a timer); the server queues an AI score, first in line, for the first 5 of them that are eligible (or overridden), open, not skipped or applied, without a current score and whose description fetch didn't fail. Setting **AI-score the next 5 cards while I swipe** (`scoreAhead`, on).
- **Key protection (added 2026-12-01):** held keys don't repeat swipes, keyboard swipes are at least 350 ms apart, and 5 Interested swipes in 10 seconds pause the arrow keys for 3 seconds. See "Spam and mass-change safety".
- **Scoring on Interested (added 2026-11-29):** right after a job is marked Interested (a right swipe, or the Interested button in the job panel), the dashboard calls `POST /api/jobs/:id/auto-score`. The server fetches the description if there is none, then scores the match: one model call per job. It is skipped when the job already has a current score, when the job is no longer Interested by the time its turn comes (undo), or when **Score jobs when I mark them Interested** is off in Settings (on by default). Requests are queued and run one job at a time, and each one starts from your swipe or click. Bulk status changes on the board don't trigger it, and Practice mode saves nothing so it never scores.

**Spreadsheets** open trackers you already keep, beside the board. Files never leave this computer and nothing is sent to any service.
- **Connecting:** by absolute path, which edits the file in place, or by uploading a copy kept in `DATA_DIR/sheets`. Only `.xlsx` and `.csv` are supported. Disconnecting never deletes the file.
- **Saving** rewrites the file only when its modification stamp still matches what was read; otherwise it returns 409 and asks you to reload, so edits made in Excel are never overwritten.
  - It refuses while Excel has the workbook open (Excel's `~$` lock file).
  - The previous file is copied to `DATA_DIR/sheet-backups/<id>/` first (the last 10 are kept), and the write is atomic (a temp file, then rename).
- **Excel files:** only cells whose text changed are written, so untouched cells keep their type, formula and formatting.
  - Formula and merged cells are read-only.
  - Deleting rows is off for sheets with formulas, because references would not shift.
  - New rows go at the end.
  - Edited text that looks like a plain number becomes a number. Leading zeros and IDs of 16 or more digits stay text.
  - A cell that held a date or a boolean keeps that type when the new text fits it.
- **CSV:** the delimiter, line ending, BOM and final newline are kept. Files that aren't UTF-8 are refused, since saving could garble them.
- **Size limits:** 20 MB per file. Above 5,000 rows or 200 columns the sheet opens read-only.
- **Google Sheets** is not supported. It would mean OAuth and sending sheet data to Google, which needs a separate decision.

## Security and testing

**Security:**

- Server binds to `127.0.0.1` only and checks `Host`/`Origin`; a random token generated on first run (in `.env`) is required on every API call.
- `data/` (SQLite file, resumes), `.env` and any fixtures with real personal data are gitignored from the first commit. Committed fixtures use fake profiles.
- Logs never include profile contents or resume text; log IDs and counts.
- The API key is read from `.env` only and never sent to the browser.

**Testing:**

- **Profile:** Zod schema round-trips; partial saves per section; export then import gives an identical profile; `version` increments on every write path, including resume import.
- **Resume import:** schema validation and the merge logic with recorded model responses (no live calls); sensitive sections can't appear in a draft.
- **Job pull:** run against a saved slice of `listings.json` (a few hundred entries plus deliberately malformed ones); assert counts, the pull window, upsert behavior, closed detection, 304 handling and `ats_type` mapping.
- **Descriptions:** each fetcher against a saved API response or HTML fixture.
- **Matching:** each eligibility rule against description snippets that must and must not trigger it; score and verdict math from fixed checklists (including the cap and low-confidence cases); the quote check downgrades invented evidence; `RubricMatcher` end to end with a recorded model response; no description returns `not_scored` without a model call; stale results flip when the profile or matcher version changes.
- No test touches the network or calls a model. `match:eval` is a manual script, not a test.

## Milestones

Build in order and stop for review after each acceptance check.

### M0 — Skeleton

- [ ] Repo: pnpm, TypeScript strict, ESLint, Vitest, `.gitignore`, `.env.example`, `CHANGELOG.md`.
- [ ] Fastify server with token check; React + Vite dashboard with Tailwind and shadcn/ui, three empty screens and navigation.
- [ ] Drizzle schema and first migration for all eight tables.
- [ ] `src/llm/` module with `structured()`, logging to `llm_calls`, and a fake client for tests.

**Accept:** `pnpm dev` serves the dashboard on localhost; API calls without the token get 401; tests pass.

### M1 — Profile

- [ ] `Profile` Zod schema covering every section in the Profile table.
- [ ] Section forms with validation and per-section save; list editing for education, experience, projects, writing samples.
- [ ] Resume upload and storage, default resume, plain-text extraction.
- [ ] Export/import JSON; completeness meter.

**Accept:** you enter your real profile, restart the app, and everything is still there; exporting and re-importing gives an identical profile.

### M2 — Resume import

- [ ] Import prompt (versioned) and draft schema excluding sensitive sections.
- [ ] Review screen with per-field checkboxes; accept and discard.

**Accept:** importing your resume fills education, experience, projects and skills correctly enough that you change fewer than five fields; work authorization and standard answers stay untouched; the call appears in `llm_calls` with its cost.

### M3 — Job board

- [ ] `JobSource` interface and the Simplify internships source with ETag support.
- [ ] Pull jobs button, `job_pulls` record, upsert and closed detection, counts toast.
- [ ] Job table with filters, sorting, New badge, statuses, notes, bulk actions; "Apply my preferences".

**Accept:** one click loads the last 7 days of active postings in under 30 seconds; a second click right after reports no changes; switching the window to 30 days adds the older postings; filtering stays responsive with the window set to all (about 4,800 rows).

### M4 — Descriptions and matching scaffold

- [ ] Greenhouse, Lever, Ashby and Readability fetchers; single and bulk fetch with progress and cancel; manual paste.
- [ ] `Matcher` interface, `MatchResult` schema, `NotScoredMatcher`, `job_matches` storage, staleness rule.
- [ ] Match panel and score column wired to the stub.

**Accept:** descriptions load for 10 Greenhouse, 5 Lever and 5 Ashby postings; every job shows the match panel with "Not scored yet"; changing the profile marks stored results stale.

### M5 — Match scoring

- [ ] `eligibility.ts` with the six rules, its phrase lists and tests.
- [ ] `match-fit@1` prompt, `FitChecklist` schema, `llm-fit.ts` through `src/llm/`, and the quote check.
- [ ] `score.ts` with weights and thresholds from config; `RubricMatcher` replaces the stub as the active matcher.
- [ ] Score match and Score selected (cost estimate, confirm, two at a time, progress, cancel); score column and minimum-score filter.
- [ ] `match:demo` and `match:eval` scripts; label about 20 jobs in `fixtures/match-labels.json` (roughly 5 strong, 5 weak, 5 in between, 3 ineligible, 2 without a description).

**Accept:** `match:eval` agrees with your verdict on at least 14 of 20 jobs and is within one step on at least 18; every job you labeled ineligible is caught; no evidence that failed the quote check appears as a strength or counts toward the score (it is listed only under "Not counted", labeled with why it failed); `match:demo` prints the prompt, input and output for one real job.

**Building matching first:** M5 needs only M0, the `Profile` schema from M1, and job descriptions. To build it before the rest, give `match:demo` file inputs (`--profile profile.json --job job.json --description description.txt`) and work from saved fixtures; wire it into the dashboard once M3 and M4 exist.

**Next after V1:** V2 applying, below. `SPECv2.md` stays the reference for the browser adapter, `safeClick` and the locator agent.

## V2: Auto-apply (decided Nov 29, 2026)

The app applies to jobs for you, one at a time at first, without opening portals in front of you. It reads each application form from the ATS's public data and answers every field it can from your profile and your saved answers, with no model. Later it fills the form in a background browser. Runs start only from a button; nothing runs on a timer.

**Decisions:**

- **Who presses Submit is a setting: Settings › Applying › `submitMode` (built Nov 30, 2026).** This replaces SPECv2 hard rule 1 ("never submit").
  - **`manual` (default, strictest):** the app never presses an application's Submit button. You submit in the takeover window.
  - **`dashboard`:** a fully filled form (ready for review, its window still open, nothing failed or unverified) shows **Submit…** in the job panel. It lists every answer, with sensitive answers and statements highlighted; the app presses Submit once only after you confirm.
  - **`auto` (least strict):** after a background fill, the app submits by itself only when all of these hold:
    - the site is Greenhouse or Lever;
    - every answered field was filled and read back (none failed or unverified);
    - no required question was left for you;
    - every sensitive or attestation answer came from your profile or your own saved answer, never from the agent;
    - fewer than `autoSubmitDailyCap` automatic submits today (default 15);
    - no application to the same company in the last 30 days, counting unconfirmed and in-flight ones;
    - at least 60 s since the last automatic submit (`AUTO_SUBMIT_GAP_MS`, added Dec 1, 2026);
    - a fill the work queue started was confirmed by you (`work_items.confirmed_at`: the Ready to fill tray or a fill button; added Dec 1, 2026). `fillMode: 'immediate'` with `submitMode: 'auto'` is refused in Settings.

    Anything else stops with the reason, and you submit yourself. Auto runs use an on-screen window, because an off-screen one is itself a bot signal.
  - **Every press, in either mode** (`submitRun` in `src/apply/runs.ts`):
    1. `submitting` is saved first. An app restart mid-submit records `submit_unconfirmed`, never a retry.
    2. Every filled answer is read back once more (`src/apply/verify.ts`). A mismatch hands the window to you.
    3. Playwright disconnects, so CDP Runtime is off.
    4. The form's own button, checked by `submitButton()` (exactly one, inside the form, text "Submit application"), is pressed with plain mouse input from a Runtime-free client (`src/browser/submit.ts`).
    5. Only a confirmation (`/confirmation`, `/thanks` or thank-you text with the form gone) counts as `submitted`. A send without one is `submit_unconfirmed`. A CAPTCHA, field errors, a refusal or no reaction hand the window to you.
    6. Nothing is ever retried. The app never solves a CAPTCHA.
  - **Settings text** warns that sites may detect automation (more CAPTCHAs, Greenhouse's emailed code, Lever's "error verifying your application", flagged applications) and that you're responsible for every answer.
- **No portal in front of you.** Forms are read without a browser where possible: Greenhouse's Job Board API returns every question (`?questions=true`), and Lever's apply page is server-rendered HTML. Ashby renders its form with JavaScript, so it's read in the browser step. Submitting through Greenhouse's API needs the employer's key, so filling always happens in a browser.
- **One at a time first.** Built idempotent and resumable so parallel runs can be added later.
- **ATS scope:** Greenhouse, Lever and Ashby.
- **CAPTCHAs are never bypassed.** Lever pages carry hCaptcha and Ashby pages reCAPTCHA (seen Nov 29), so auto-submit will often stop there and hand the job to you.

**Hard rules kept from SPECv2:** work authorization, sponsorship, citizenship and EEO answers come only from your profile or from you, never from a default or a model. Attestations ("I certify…", consents to background checks, texts or marketing, signatures, privacy and AI-use policies) are never answered or ticked by the app, not even from a saved answer: you answer them in the window (`ladder@3`, Nov 30, 2026). A field counts as sensitive or an attestation from its options too ("Please select one" with visa-sponsorship options is a work-authorization question). Required fields are never left blank silently. Every field records its value, source and status.

**Answer ladder (code, no model; `ladder@4`, Dec 1, 2026, brief 05):**

1. **The canonical question catalog** (`src/apply/catalog.ts`): every question the app knows, once, with its sensitivity class, the profile field or standard answer that answers it, example phrasings and regex families. Which entry a label is gets decided by code in tiers, first hit wins, cached per normalized label:
   1. exact: the normalized label equals one of the entry's phrasings;
   2. regex families, specific entries first, with per-entry exclusions ("race if not Hispanic" is race; "Do you identify as transgender?" never reaches gender; a question naming the UK, Canada or another country never reaches the US work-authorization rules);
   3. token-set similarity (threshold 0.75, margin 0.15 over the next entry, same polarity cues such as "without", "not", "future"), **non-sensitive entries only**.

   Normalization v2 (`src/apply/normalize.ts`) lowercases, swaps the company name for `{company}`, drops "(optional)", required marks, punctuation and leading frames ("please", "do you", "what is your"), and unifies spellings (US / U.S. / United States, e-mail, ZIP). `normalizeLabel` (v1) stays the storage key of question rows.
   The catalog covers identity, full address, links (Twitter, other URL), current employer, "worked here before" (derived from Experience), relatives employed, restrictive covenants, school, degree (by status: in progress when graduation is in the future), major, GPA, graduation, current student, work authorization (US, without sponsorship, sponsorship, citizen, citizen or green card, the job's country for US jobs only, clearance; F-1/J-1/CPT/OPT, sponsored statuses and export control as sensitive questions with no profile field), over 18, start and internship dates, full term, relocation, on-site, commute, desired compensation, how you heard, and EEO including transgender, sexual orientation and LGBTQ+.
2. **Profile › Application answers** (`profile.answerBank`): your answer to a question the profile has no field for, keyed by the catalog id or by the normalized question, with every wording seen. It matches by catalog id, by exact wording, or (non-sensitive questions only) by close similarity.
3. Your saved answer for the exact normalized question (answers saved before Dec 1, 2026).
4. An AI-chosen option you asked for (contextual answers, below): non-sensitive questions with options only, marked "AI-chosen, review".
5. Nothing answers it: required → "needs you", optional → blank. Written answers wait for you.

Option matching: exact, case-insensitive, synonyms, a unique whole word, and **by meaning** (`src/apply/options.ts`): yes / no / decline wordings ("Yes, I am"), degree level and status, graduation-year ranges ("2027 or later", "2026-2027"), GPA buckets ("3.5 - 4.0"), country (United States of America / USA) and EEO meanings. Two candidates, or none, is no match: never a guess.

Special cases:
- Hidden fields are left to the page.
- "If you selected Other, please specify" follow-ups are filled only if the page shows them.
- A paste-your-resume box is skipped when the file upload is answered.

**Idempotency:**
- A job's form is read once and stored with a hash. "Re-read form" fetches it again and changes nothing if the hash is the same.
- A plan is recomputed only when one of its inputs changes: form hash, profile version, Application answers, saved answers, AI-chosen answers, default resume or planner version. The recompute is local. Saving only Application answers doesn't bump the profile version, so it never makes match scores stale.

**Needs your answers (Applying page, Dec 1, 2026):**
- Lists questions only from jobs in play: Interested (the Ready to fill tray included), or with an active, needs-input or ready-for-review run. Skipped, applied, closed, and new jobs without such a run are left out.
- One row per unique question (catalog id, Application answers key, or a close wording), with "N jobs · M wordings" and the wordings listed. One answer is saved to the profile: the catalog's profile field (Contact › city, Standard answers › relocate, an EEO answer) when it fits, otherwise Application answers. Attestations are never saved.
- **Dismiss** hides a question everywhere; × on a job chip hides it for that job (`apply_dismissals`, migration `0009_answer_catalog`). **Show dismissed** restores them. A dismissed question stays unanswered, so the takeover still outlines it.
- The Ready to fill tray has **Remove** per job (unmark Interested, back to New, with Undo) and **Clear tray** (confirmed); both use the job status routes, so pending queue items are cancelled as for any status change.

**Profile:** new Standard answers (transgender, sexual orientation, relocate, on-site, commute, internship dates, desired compensation, relatives employed, restrictive covenants), Links › Twitter, a "Use United States" fill when the state is a US state or the phone starts with +1 (country is also derived at answer time, never overwriting yours), **Application answers** (edit, delete, wordings seen), and **What your profile can answer** (`GET /api/profile/coverage`): each empty field with the number of questions and jobs on the board that need it. Resume import fills city and state from a "City, ST" / "City, State" header line by code when the model leaves them empty; you still approve them in the review.

**Contextual answers (Settings › Applying › AI suggestions, off by default):** for situational multiple-choice questions the catalog can't answer from your profile ("In which of the mentioned locations are you currently located?" with London / Amsterdam), a **Suggest with AI** click makes one structured call (`apply-context@1`, action `apply_context`, through `src/llm`). The model receives the questions, their options, and **only these whitelisted facts**: city, state and country; relocation; remote preference; graduation and earliest start dates; target terms; current-student status. It returns one of the field's options word for word, or "not applicable", with a reason and a not-a-fit flag. Code checks the option exists; the answer shows as "AI-chosen, review" in the plan, the run and the takeover (outlined), and automatic submit refuses it unless **Automatic submit may send AI-chosen answers** is on (off by default). Never for sensitive, attestation or free-text questions. The apply agent's own mappings are cached per question (`apply_mappings`), so a question it mapped once costs no second call; its picks of a form option are AI-chosen too.
- A failed re-read keeps the earlier form.

**Milestones** (stop for review after each):

- **A1, forms and answers without a browser.**
  - Tables `application_forms`, `apply_questions`, `apply_answers` and `application_plans`.
  - Greenhouse and Lever form readers, and the answer ladder.
  - Prepare application in the job panel, with a field-by-field view and inline answers.
  - **Accept:** 10 real Greenhouse and Lever jobs are prepared with one request each and none on a second pass. Answering a question once fills it for every job that asks it.
- **A2, background filling, Greenhouse, one job at a time.** Built Nov 29, 2026.
  - **Browser:** Playwright 1.65.1 driving your installed Chrome (bundled Chromium if missing) in a real window placed off-screen (changed Nov 29, 2026 from headless). It uses its own profile folder (`DATA_DIR/browser-profile`), never your Chrome profile.
  - **Kept for you:** a run that ends `needs_input` or `ready_for_review` leaves its window open off-screen with the form filled. **Take over** moves that same window onto the screen and lifts the submit block, so nothing is refilled. Only one window is kept, since it holds the browser profile, and any new run closes it first. A takeover for a plan that changed since then opens a fresh window and fills it.
  - **Runs:** each run is stored in `apply_runs` with these states:
    - `queued` → `opening` → `filling`, saved before each step.
    - Then `ready_for_review` (everything planned was filled) or `needs_input` (a required field waits for you or failed).
    - Or `failed` / `cancelled`.
  - **Limits:** at most one active run per job (a unique index) and one run at a time overall.
  - **Idempotent:** a finished run is reused when the plan hasn't changed.
  - **After a restart:** an interrupted run is marked failed so it can be started again. Resuming mid-form isn't possible because the page is gone.
  - **Clicking:** only `safeClick()` in `src/browser/safe-click.ts` can click. It allows dropdown options, radios and checkboxes, and refuses buttons, submit inputs, links and submit-like text. Typing goes through `typeText()`, which refuses newlines. ESLint bans `.click(`, `.press(`, `.check(`, `.submit(` and `keyboard.*` anywhere else in `src/`.
  - **No-submit backstop:** while the page is open, every non-GET request to a Greenhouse host is blocked. A blocked request to the form's own path fails the run as a possible submit.
  - **Filling:** fields are matched by the API field name as the page id (`candidate-location` for `location`, and the bare id for demographic questions). Each field is filled, read back and retried once.
    - Dropdowns: type to filter, then click the option in the field's own listbox.
    - Location: matches "City, ST" to "City, State, Country".
    - Phone country: a required field that's only on the page, filled from Contact › country.
    - Resume: the default resume file.
  - **CAPTCHA:** detected and recorded, never touched.
  - **Before filling:** the run waits for the page's scripts to take over the form.
  - **When done:** a full-page screenshot is saved to `DATA_DIR/runs/`.
  - **Resume upload:** choosing the resume uploads it to the company's Greenhouse storage at fill time, before any submit.
  - **Starting a run:** only from Fill in background. If fields still need you, you must tick "fill anyway".
- **Takeover (built Nov 29, 2026; docs/manual-takeover.md steps 1–4).**
  - **Fill in a window** opens installed Chrome (bundled Chromium if Chrome is missing) with the app's own profile.
  - It fills from the plan while you watch, without the submit block. Unanswered fields don't stop it.
  - It outlines what's left (failed, needing you, required and empty) and hands over (`taking_over`). From then on the app only watches.
  - **Outcomes:**
    - `submitted`: the application request succeeded and a confirmation showed (a `/confirmation` URL, thank-you text, or the form gone). The job is marked Applied and a screenshot is kept.
    - `submit_unconfirmed`: sent, but nothing confirmed it. You're told to check your email.
    - `abandoned`: the window closed, or the app restarted. The plan is kept.
  - **Never twice:** `submitted` and `submit_unconfirmed` block any new run for that job.
  - **One window at a time,** shared with background runs.
  - **Not verified live:** Greenhouse's confirmation page, since that needs a real submit. The first real takeover will confirm it.
  - Runs have a `mode` (`background` | `takeover`), added in migration `0005_run_mode`.
- **EEO from your profile (Nov 29, 2026).**
  - Greenhouse's classic EEOC `compliance` block is read (gender, race, veteran_status, disability_status; 13 of 15 live postings had it).
  - When race is asked, a page-only "Are you Hispanic/Latino?" field is added (`#hispanic_ethnicity`: Yes / No / Decline To Self Identify). It's answered from the new Standard answers › Hispanic or Latino, or "Yes" when your race answer says Hispanic or Latino.
  - The page shows race only after "No", so an optional field the page doesn't show is skipped, not failed.
  - Your saved answers are matched to each form's wording by meaning (yes / no / decline, male / female / non-binary). Race is matched as text.
  - These stay sensitive: profile or you only, never a model.
- **Resume file name:** the upload uses the name you gave the file, not the stored copy's generated name.
- **Apply agent, AG1 (built Nov 30, 2026; docs/general-applier.md).** Lever forms are filled by a constrained agent. Greenhouse keeps its scripted filler.
  - **Reading:** code reads the form's fields from the live page (label, type, required, options) and tags each with a stable key: the input's name, else its id, else its position.
  - **Answering:** the answer ladder answers what it can (profile rules, then a saved answer to the same question). For questions no rule recognizes, one structured model call per page read (prompt `apply-map@2`, through `src/llm`) names only a source for each field:
    - a profile field key;
    - a saved answer's id;
    - one of the field's own options, only when it follows from the posting itself;
    - or "needs you".

    Code resolves the value, checks it fits the field, fills it and reads it back.
  - **What the model sees:** field labels and options, the names of the profile fields, the questions your saved answers were given to, and the form's accessibility outline. The outline is taken before anything is filled, with typed values and choices removed. The agent never sees a profile value and never acts on the page. The only profile values that reach a model in the apply path are the contextual-answer whitelist above (only the whitelisted facts, only after your click, only with the setting on).
  - **Sensitive questions never go to the model:** work authorization (including "right to work", H-1B, export control), sponsorship, citizenship, EEO, demographic and attestation questions, and fields whose options are acknowledgements ("I understand…", "I agree…"). Rules answer them from your profile, or they wait for you. The model can't name a sensitive rule, or the over-18 rule (a live run mapped "unrestricted right to work" to it). The planner is `ladder@2`, which recognizes the wider sensitive wording.
  - **Limits:** at most 12 model calls per job. This is a stop for a stuck loop, not a budget. Cost isn't capped, because users bring their own API keys.
  - **Model:** `APPLY_MODEL` on the Settings screen. Default: `protected.Claude-Sonnet-5` with TAMU (still in TAMU's live model list on Nov 30, 2026), `gemini-3.8-flash` with Gemini, otherwise `claude-sonnet-5-5`.
  - **The agent never submits** (only `submitRun` presses Submit, per `submitMode` above):
    - There is no submit action.
    - `safeClick` refuses buttons, links and anything whose text looks like submitting. A new `suggestion` mode allows clicking a typed box's suggestion, for example Lever's location list.
    - Background runs block every write request once the form has loaded, except for 10 seconds after the resume is attached (Lever posts it to `/parseResume`).
    - A blocked write to the form's own address fails the run as `submit_blocked`.
  - **Runs:** Lever runs use the same run states, hidden window, **Take over** and Applying page, and don't need a complete plan first. The takeover watcher accepts Lever's `/thanks` page. Not verified with a real submit.
- **Decided, not built (Nov 30, 2026):**
  - **Multi-application queue** (after AG1):
    - One form fills at a time.
    - When a form is filled as far as the agent can go, the worker moves straight on to the next queued job; it doesn't wait for a takeover.
    - At most 5 filled forms wait for a takeover at once. At 5, the queue pauses, and it resumes when one is submitted, abandoned or discarded.
    - Each waiting form keeps its own hidden window: one Chrome, one window per job.
    - AG1 keeps no single-instance state for the agent's page, so this can be built on it.
  - **Answers you type during a takeover are saved to your profile:**
    1. Before saving, code checks whether the answer names the company or the job title. If it does, the answer is company-specific and no model call is made.
    2. Otherwise one small structured model call, through `src/llm`, classifies the answer as `general` or `company_specific`, with a short reason. The call gets the question label, the answer, the company and the title.
    3. A general answer is saved to the profile and reused.
    4. A company-specific answer stays with that job only. It's offered as a draft to review on the next similar question, and never filled in automatically.
    5. Sensitive answers (EEO, work authorization) never go through this call; they already come from profile rules.
- **A3, Ashby filling**, including reading Ashby's form in the page. Lever is filled by the apply agent (AG1, above).
- **A4, the submit setting: built Nov 30, 2026** (`submitMode` above). It detects the confirmation page, never submits a job twice, and enforces a daily cap and one application per company per 30 days.
- **Browser layer and human-like input (built Nov 30, 2026; `docs/research/anti-bot-detection.md`):**
  - **Own launch** (`src/browser/session.ts`):
    - The app starts your installed Chrome itself, with its own profile and only these switches: a local debugging port, `--disable-blink-features=AutomationControlled`, first-run suppression and the window position.
    - None of Playwright's default switches, so no `--no-sandbox`.
    - `navigator.webdriver` is false.
    - Playwright connects over CDP only to fill. It disconnects before a takeover and before any Submit press, so a page's Runtime probe reads 0 (measured locally: 1 while attached, 0 after disconnecting).
    - No stealth scripts, no fingerprint changes, no proxies, no CAPTCHA solving.
  - **Write guard on a raw CDP `Fetch` session**, not `page.route()`, so there are no `no-cache` headers. Bot-check traffic always passes: hCaptcha, reCAPTCHA, Cloudflare challenges, DataDome.
  - **Human-like input** (`src/browser/human/`, setting `humanInput`, on by default):
    - Typing: log-normal key timing at about 80–95 WPM (up to 110), separate key holds with natural rollover, digraph effects, Shift handling, word and punctuation pauses, and typo-and-correct in free text only. A long text or URL is pasted with a real Ctrl+V and the clipboard is restored.
    - Mouse: curved paths with Fitts timing and a bell-shaped speed, a hover, then press and release. Scrolling is by wheel. A field is focused only by a click.
    - Native dropdowns: click, type the first letters, then Tab.
    - Reading time before each question.
    - Every field is read back, and retyped without typos on a mismatch.
    - Residual signal: file inputs can't be set with trusted events.
  - **Takeover handover:** the window is shown and Playwright disconnects. A detached watcher polls the page's URL and state without enabling Runtime. When the site refuses a submit and clears the form, the run shows **Refill** (your click only). **Finish in your own browser** lists every answer with copy buttons.
  - **Applying page:** one row per job (older runs folded under it). **Remove** and **Clear finished** delete finished runs and their screenshots. Submitted and unconfirmed runs can't be removed, because they're the never-apply-twice guard. A stale run offers **Fill again**; **Take over** shows only while that run's window is open and current.
- **A5, the multi-application queue** (decided Nov 30, 2026, above). It replaces "parallel runs (2–3 at once)": one form fills at a time, and up to 5 filled forms wait for you.

### Work queue (built Dec 1, 2026)

**Decision:** scoring and filling run on the server, so leaving a page or closing the tab loses nothing. Before this, a right swipe held a request open from the page, and its "scoring…" label was lost when you navigated away. Implements docs/recommended-jobs.md §3 and the multi-application queue decided Nov 30.

- **Storage and worker:**
  - Table `work_items` (migration `0006_work_queue`), processed in-process by `src/queue/`.
  - No timer: work is added only by your actions, and the worker starts the next item when one finishes.
  - After a restart, queued and running items become `paused`. **Resume queue** continues them; nothing resumes by itself.
- **What adds work:**
  - Marking a job Interested, in Swipe, the job panel or bulk: queues a score (setting **Score jobs I mark Interested**). Its fill depends on `fillMode` (Settings › Applying, changed Dec 1, 2026, see "Spam and mass-change safety" below): by default it waits in the **Ready to fill** tray until you confirm.
  - **Pull jobs (changed Dec 1, 2026):** queues a `describe` item (no model) for every new active job that passes the eligibility rules (setting **Read descriptions of new jobs after a pull**, `describeAfterPull`, on), so its keyword match ranks it. **AI-score all new jobs after a pull** (`scoreAfterPull`) queues score items instead; it's now off by default.
  - **Read descriptions** (Swipe and the board, for the backlog: eligible jobs with no description and no failed fetch) and **AI-score N eligible** (`/score-eligible`: eligible or overridden jobs with no current score, out-of-date ones included; failed fetches left out unless `retryFailed`), and **Start filling N applications** in the Ready to fill tray.
  - The Swipe look-ahead (see "Swipe review"): the next 5 cards that need an AI score, first in line.
- **Describe items (added Dec 1, 2026):** fetch the description through the existing retrieval (ATS API, JSON-LD, page text, then the browser), at most one request per site at a time, up to `queueConcurrency` at once; re-check eligibility with it; no model call. An HTTP 429 is retried once at the end of the pass.
- **Progress:** `GET /api/queue` adds `describeBatch` and `scoreBatch` (`{ total, done, ok, ineligible, failed, running }` for the run in progress), shown as "Reading descriptions 120 of 516" and "AI scoring 3 of 5" in a bar on Swipe and the board, and in the header pill (also on phones).
  - Undo and Skip cancel a job's pending items and stop its running fill.
- **Score items:**
  - Order: Interested first, then jobs matching your preferences, then newest.
  - Up to `queueConcurrency` at once (setting, 1–5, default 3), with at most one description fetch per site at a time.
  - Eligibility is re-checked with the description; an ineligible job is recorded without any model call.
  - Then one model call. An HTTP 429 is retried once, at the end of the pass.
- **Fill items** (Greenhouse and Lever, Interested, eligible, never applied to):
  - Its score runs first. Then the application is prepared and filled in the background with Settings › Applying (`submitMode`, `humanInput`).
  - One at a time, and never while a takeover or submit is open: the app's Chrome profile can only be open once.
  - Never for a company with another job being filled, waiting for you or being submitted.
  - Filling stops at 5 filled forms waiting for you (`WAITING_CAP`), and continues when one is submitted, removed or closed.
  - Only the newest waiting form keeps its window open. Taking over an older one fills it again in a window. One window per job needs a shared-browser manager; that's not built.
- **API:**
  - `GET /api/queue`, `GET /api/queue/ready`, `GET /api/queue/score-eligible` (counts), `POST /api/queue/enqueue` (score, describe, or confirmed fills), `/confirm-fill`, `/score-eligible`, `/describe-eligible`, `/lookahead`, `/fill-interested`, `/items/:id/cancel`, `/pause`, `/resume`, `/clear-finished`. `POST /api/jobs/:id/eligibility-override { on }`.
  - The dashboard reads `GET /api/queue` from this computer every 2 s, only while items are queued or running. It never polls a job site.
  - `POST /jobs/:id/auto-score` and `src/match/auto.ts` are removed.
- **UI:**
  - **Every page:** a header indicator ("Scoring 1 of 3 · Filling 1 · 2 waiting for you").
  - **Applying page:** a Queue section listing each item and its state, with Cancel, Pause/Resume and Clear finished.
  - **Swipe:** liked cards show their queue state from the server.
  - **Job board:** refreshes as scores land.

### Spam and mass-change safety (decided and built Dec 1, 2026)

**Decision:** one stray key-repeat, double click, Select-all or race must not start more than a handful of fills, and a fill never starts without a deliberate confirmation (docs/briefs/01-spam-and-mass-change-safety.md). There is still no server timer: the confirm tray is the delay.

- **Settings › Applying:**
  - `fillMode`: `'confirm'` (default), `'immediate'` or `'off'`. It replaces the boolean `fillInterested`; an old settings file maps `true` to `'confirm'` and `false` to `'off'` when it loads.
    - **confirm:** marking Interested only scores. The job waits in **Ready to fill**; fills start when you confirm there.
    - **immediate:** marking Interested also queues the fill, still under the cap and spacing. The page warns, and it can't be combined with `submitMode: 'auto'` (Settings returns 400).
    - **off:** the queue never fills; the tray is hidden. A job's own Fill button still works.
  - `dailyFillCap` (1–100, default 25): fill items started since local midnight (running, done or failed, plus cancelled ones that had opened a form). At the cap, fills stay queued with "Daily fill cap reached (25). Raise it in Settings, or continue tomorrow." Nothing wakes at midnight; the next action that kicks the queue continues.
  - `fillSpacingSeconds` (0–600, default 45): before a fill prepares its form, it waits until this long after the previous fill that opened a form finished. It's an awaited wait inside the running item (detail `pacing: waiting Ns`), and **Cancel** or Undo ends it.
- **Ready to fill** (derived, no table): Interested, open, eligible Greenhouse or Lever jobs with no pending fill, none finished in the last 24 hours, and no form waiting for you, being filled or sent. Best score first. `work_items.confirmed_at` (migration `0007_fill_safety`) records the confirmation.
  - `GET /api/queue/ready`; `POST /api/queue/confirm-fill { jobIds }` queues at most 25 per call (`CONFIRM_FILL_CAP`), only jobs in the tray, scoring unscored ones first.
  - `POST /api/queue/fill-interested` needs `{ confirm: true, expected: N }`, the count you saw; a different count returns 409.
  - `POST /api/queue/enqueue` with `kind: 'fill'` is a button confirmation: at most 25 ids, tray jobs only.
- **Never a duplicate fill:** `enqueue('fill')` refuses a job filled in the last 24 hours, or whose latest run is waiting for you or being filled, or that was ever sent. The reason is recorded as a skipped item.
- **Idempotent status changes:** `PATCH /api/jobs/:id` and `POST /api/jobs/bulk-status` pass only jobs whose status really changed to the queue. Re-sending a status adds nothing. PATCH returns `statusChanged`; bulk returns `changed` and `changedIds`.
- **Bulk:** at most 2,000 ids. Interested for more than 25 needs `confirm: true` (400 "Confirm marking N jobs Interested."). The board asks first for any bulk change to more than 3 jobs, naming the count and the effect.
- **Undo stops work:** Undo or Skip cancels queued and paused items, ends a fill's spacing wait, and cancels a run that is still queued, opening or filling, through the job panel's Cancel path (`cancelRun`). A form being submitted or open in a takeover window is never interrupted. The fill rechecks Interested after its spacing wait and after reading the form, before it opens a browser.
- **Swipe keys** (`web/src/pages/swipe-gate.ts`): key-repeat events are ignored, and keyboard swipes are at least 350 ms apart (a key inside the window is dropped, not queued). After 5 Interested swipes in 10 seconds, a "Slow down" banner shows and arrow keys pause for 3 seconds. A held key also shows the banner. Undo (Z, Backspace) is never held back except its repeats. Those are UI-only timers that send nothing. Swipe saves are chained per job, so an Undo can't overtake its swipe.
- **Browser kill switch:** with `QUIPPLY_NO_BROWSER=1`, every browser opener throws before launching, and a queue fill fails with "Browser disabled (QUIPPLY_NO_BROWSER)" before it reads the form. Every scratch or QA server must use it. `GET /api/settings` reports `noBrowser`, and the UI check refuses a server without it.
- **UI:** the Applying page's **Ready to fill** section has a checkbox per job (25 ticked at most), **Start filling N applications**, and a confirm box with the daily cap left. The header shows "N ready to fill". **Fill all Interested** is replaced by the tray. Settings › Applying has the fill mode, fills per day and seconds between fills.

### Email codes (decided and built Nov 30, 2026)

**Decision:** the app may read verification codes and verification links from your Gmail, so a run can finish an emailed-code step itself. Gmail over IMAP with an app password. Scope: codes and verification links.

- **Connection** (`src/email/gmail.ts`, `imapflow` 2.12.1 and `mailparser` 3.14.5, pure JS, pinned):
  - `imap.gmail.com:993` with implicit TLS, and `GMAIL_ADDRESS` / `GMAIL_APP_PASSWORD` from .env.
  - Those settings are never logged, shown or sent to a model. Settings shows the address masked.
- **Read-only by construction:**
  - INBOX is opened read-only (EXAMINE), and bodies are fetched with `BODY.PEEK`, so nothing is marked read.
  - Nothing is ever moved, flagged, deleted, stored or sent.
- **Narrow search:**
  - Only messages from the sender allowlist, matched exactly or as subdomains: `greenhouse.io`, `greenhouse-mail.io`, `lever.co`, `myworkday.com`, `myworkdayjobs.com`, `workday.com`, `icims.com`, `ashbyhq.com`, `smartrecruiters.com`, `oraclecloud.com`. `EMAIL_SENDER_DOMAINS` replaces the list. Greenhouse's senders are verified: `no-reply@greenhouse.io`, `no-reply@us.greenhouse-mail.io` and `eu.`.
  - Only mail received since the run started waiting, with 2 minutes of clock skew allowed.
  - Only mail that names the job's company, and when known, comes from the posting's site. A code for another company is never used.
- **Codes and links are found by code, never a model:**
  - A code is 4–8 letters and digits, next to words like code, verification or security.
  - A link counts only when it is https, its host is on the allowlist, and its path or text says verify, confirm or activate.
  - A link is opened only with GET, in a new tab of the app's own profile. Navigations to any other host are aborted.
- **When it reads:**
  - Only while a run you started is waiting for a code or link: after an approved or automatic Submit, or while you finish a takeover.
  - It uses IMAP IDLE between looks, with a hard limit of 10 minutes. Then the window is handed to you with "No code arrived".
  - No background polling.
- **What happens with a code:**
  - **Dashboard and automatic modes:** the code is typed with person-like keys into the page's code box. Then the first Submit, Verify, Confirm or Continue button after it in the same form is pressed once, and the confirmation watch goes on. On a detached window this is plain input from a Runtime-free client.
  - **Manual mode:** the run log says "Code received: 12••56", and `GET /api/jobs/:id/application/email-code` gives the job panel the code for a copy button (`web/src/pages/jobs/EmailCodeNotice.tsx`).
- **Audit:** each step goes in the run's log without any email content: sender domain, what was found (a code, a link, or why a message was ignored) and the masked code.
- **Settings › Email** (`web/src/pages/settings/EmailConnection.tsx`):
  - shows whether email is connected;
  - **Test connection** logs in and counts allowlisted messages from the last 7 days, without showing content;
  - shows the setup steps: 2-Step Verification, an app password, .env, restart.
- **Not in scope:** creating Workday or iCIMS accounts. The reader (`waitForVerification`) is reusable for it.
- **Not verified live:** the Greenhouse security-code page's exact layout. It's detected by a code-labelled input. Live IMAP needs your app password.

**Design notes (not yet decided):**
- `docs/auto-apply-reliability.md` covers failure modes, how bot flags work, and recommendations for A2–A5.
- `docs/manual-takeover.md` proposes how you step in when a run can't finish: a visible window, then you submit, then the app records the outcome. It has to land before A4. Its decisions were made Nov 29, 2026:
  - installed Chrome with the app's own profile;
  - you click Submit in the takeover window by default, and auto-submit stays a setting (off by default, with a bot-detection warning when turned on);
  - resume upload during background filling is fine.
- `docs/general-applier.md` covers the constrained apply agent (AG1 built for Lever on Nov 30, 2026), the next sites (BambooHR, SmartRecruiters, Workable), and sending account and verification walls to the takeover.