# Anti-bot detection: research for the auto-apply browser layer

Written 2026-11-30 for the implementation agent. Scope: Quipply fills, and may auto-submit, the user's own applications
from the user's home machine and IP, using Playwright 1.65.1 and the installed Chrome (158.0.8127.38 on this machine)
with a persistent, app-only profile.

**Tags.** **[V]** means verified: I read the source, looked at the page, or measured it locally on this machine.
**[R]** means reported: it comes from docs, an issue or a vendor claim that I didn't reproduce.

**Local measurements.** These were scratch scripts that drove the project's own `node_modules/playwright` against local
pages on 127.0.0.1. They made no external requests and sent no data. All results are reproducible with the harness in §6.

---

## 0. Summary for the implementer

1. **The biggest leak isn't `navigator.webdriver`.** It is Playwright's CDP `Runtime` domain.
   - With `Runtime` enabled, a console call makes V8 run `Error.prepareStackTrace`, and the page can see that.
   - Playwright enables `Runtime` in the top frame and in every cross-site iframe (OOPIF). I measured the probe at
     top=1 and child=1 under Playwright, and 0/0 in plain Chrome **[V]**.
   - hCaptcha's `hsw.js` runs exactly this probe (`console.groupEnd(new EvalError())`) inside its iframe and withholds
     the token **[R, measured by a third party]**.
   - That explains Lever's "There was an error verifying your application", including the case where a human solved
     the CAPTCHA in a browser that was still attached.
   - Disconnecting the CDP client restores 0/0 **[V]**. The fix is in §4.1.
2. **`navigator.webdriver` is `true` today [V].** Playwright 1.65.1 no longer passes `--enable-automation`, but the
   remote-debugging switch alone sets the flag **[V]**. Adding `--disable-blink-features=AutomationControlled` makes it
   `false` **[V]**.
3. **Our own write guard is a tell [V].** Any `page.route()` makes Chrome send `Cache-Control: no-cache` and
   `Pragma: no-cache` on every request and drops revalidation (`If-None-Match`). A raw CDP `Fetch` session doesn't
   **[V]**. The guard also aborts the CAPTCHA and Cloudflare-detection POSTs, so it sabotages the very checks the
   submit depends on.
4. **Current input looks fully synthetic [V]:**
   - `fill()` produces `input` events with no key events and no pointer.
   - `pressSequentially` holds each key for exactly `delay` and has about 1 ms of flight time between keys.
   - `click()` teleports the pointer in one `mousemove` and presses 1–2 ms later.
   - `selectOption()` and `setInputFiles()` dispatch **untrusted** `input`/`change` events.
5. **The off-screen window leaks [V].** `screenX`/`screenY` read −32000, which is the Windows "minimized" sentinel.
   Mouse events carry `screenX` ≈ −31400, and `innerWidth` equals `outerWidth`. Use an on-screen window for any run
   that may auto-submit.
6. **Vendors by site [V from page source]:**

   | Site | Checks |
   |---|---|
   | Greenhouse | reCAPTCHA Enterprise (invisible, score-based); low scores get an emailed code |
   | Lever | hCaptcha (`secure-api.js`, run when Submit is pressed) plus Cloudflare JavaScript Detections |
   | Ashby | reCAPTCHA Enterprise plus an in-bundle device fingerprint taken at submit |
   | Workable | Cloudflare Turnstile |
   | SmartRecruiters | DataDome on the apply form (curl gets a 403 challenge) |
   | Workday | Cloudflare |

7. **Write the humanizer in-house.** It is small, deterministic and testable. For the `Runtime` leak, start with the
   in-house "attach, fill, detach, then press Submit with a client that never enables Runtime" design (§4.1). Keep
   patchright as the measured fallback. Avoid playwright-extra/stealth, camoufox and the Python tools.

---

## 1. Per-site table

| Site (host) | Edge / bot management | CAPTCHA and mode | When it triggers | Evidence |
|---|---|---|---|---|
| **Greenhouse** (`job-boards.greenhouse.io`) | CloudFront plus a Fastly Signal Sciences WAF (`x-sigsci-request-id` header) **[V]**. No bot-manager JS in the page **[V]**. | **reCAPTCHA Enterprise, invisible.** The page config has `GOOGLE_RECAPTCHA_INVISIBLE_KEY` and `GOOGLE_RECAPTCHA_ENDPOINT: https://www.recaptcha.net/recaptcha/enterprise.js` **[V]**. A per-board `use_cloudflare_turnstile` flag exists (false on the sample) **[V]**. | The score is built from activity on the job post and checked at submit. A low score, judged against the board's "spam sensitivity", leads to "submit a code from their email" **[R docs]**. Employers can blocklist IPs and email domains; blocked applications are auto-rejected **[R docs]**. | [sample page](https://job-boards.greenhouse.io/discord/jobs/8945798002), [Invisible reCAPTCHA](https://support.greenhouse.io/hc/en-us/articles/115005448066), [blocklist](https://support.greenhouse.io/hc/en-us/articles/41595563125787-Block-IP-addresses-and-email-domains), [FounderOS #1322](https://github.com/pushkarverma3698/FounderOS/issues/1322) |
| **Lever** (`jobs.lever.co`) | **Cloudflare**: `Server: cloudflare`, a `__cf_bm` cookie, and the JS Detections script `/cdn-cgi/challenge-platform/scripts/jsd/main.js` injected **[V]**. | **hCaptcha** via `js.hcaptcha.com/1/secure-api.js?host=jobs.lever.co&onload=onLoad` **[V]**. The loader's `secureApi` option points to the enterprise docs **[R]**. It is rendered with a sitekey and no `size`. `hcaptcha.execute(captchaId)` runs when `#btn-submit` is clicked and in the form's `submit` handler (which covers Enter) **[V]**. A page comment says an earlier execute on location focus was removed **[V]**. The page also fills a hidden `applicant-timezone` from `Intl` **[V]**. | **At submit.** Without a passive token, Lever returns HTTP 400 "There was an error verifying your application", even after a human solves the challenge, and the failed post clears file inputs. Reported by 5 independent projects **[R]**. Runtime enabled in the hCaptcha iframe gave 0/4 tokens; with no client attached it was 4/4 **[R, measured]**. If the check never answers, nothing is posted and the form stays as it was **[R]**. | [sample apply page](https://jobs.lever.co/palantir/6ed76ce8-4156-4b60-b120-403538bd66cd/apply), [web-plane #69](https://github.com/andylizf/web-plane/pull/69), [workit #340](https://github.com/workitjobs/workit/pull/340), [workit #728](https://github.com/workitjobs/workit/pull/728), [JobTomatik #539](https://github.com/TheHighBrid/JobTomatik/issues/539), [zenpilot #8](https://github.com/beSaif/zenpilot/issues/8), [Workie #123](https://github.com/DY0810/Workie/pull/123) |
| **Ashby** (`jobs.ashbyhq.com`) | Cloudflare (`Server: cloudflare`) **[V]**. Datadog RUM with session-replay code in the bundle **[V]**. | **reCAPTCHA Enterprise, score-based.** The bundle loads `/recaptcha/enterprise.js?render=<key>`, hides `.grecaptcha-badge`, and sends `recaptchaToken` with the submit mutation **[V]**. It also bundles an obfuscated **device fingerprint** (canvas, WebGL, `navigator.webdriver`, `userActivation`, geolocation with `canPrompt:false`), collected by `getDeviceFingerprintSession()` in the submit path **[V]**. | At submit (token plus fingerprint). | [sample application page](https://jobs.ashbyhq.com/ramp/34413f8d-26bf-4bbc-8ade-eb309a0e2245/application) and its main bundle |
| **Workday** (`*.myworkdayjobs.com`) | **Cloudflare**: `__cf_bm`, `__cflb`, `_cfuvid` **[V]**. | Applying needs a per-employer account. CAPTCHA on sign-in or account creation wasn't inspected because that needs a login **[not verified]**. | Account step. | [sample site](https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite) |
| **SmartRecruiters** (`jobs.smartrecruiters.com/oneclick-ui/...`) | **Cloudflare plus DataDome**: `X-DataDome: protected`, and a 403 with a `ct.captcha-delivery.com` challenge for a plain GET **[V]**. The listing pages also carry Cloudflare JSD **[V]**. | DataDome device check or slider **[R]**. | **At page load** of the apply form. | [sample](https://jobs.smartrecruiters.com/oneclick-ui/company/ServiceNow/publication/8df3abb7-3d85-4116-a298-51fc13dc7954), [workit #724](https://github.com/workitjobs/workit/pull/724) ("showed its DataDome check to every browser used here"), [hadoku #35](https://github.com/WolffM/hadoku-jobplatform/issues/35) |
| **iCIMS** (`*.icims.com`) | CloudFront (`Server-Timing: cdn-pop`). No bot-vendor JS on the public search page **[V]**. | Not observed. Applying goes through an email or account step first, and tools report CAPTCHA at sign-in **[R]**. | Account step. | [sample](https://careers-ibex.icims.com/jobs/search?ss=1&in_iframe=1), [autoapply #118](https://github.com/knietoagomez-blip/autoapply/pull/118) |
| **BambooHR** (`*.bamboohr.com/careers`) | The marketing site is on Cloudflare **[V]**. I couldn't find a tenant apply page to inspect. | Unknown. | — | — |
| **Workable** (`apply.workable.com`) | Cloudflare plus JSD **[V]**. | **Cloudflare Turnstile.** The page config has `"wjb_acp_turnstile_captcha_enabled":true` and `"recaptcha":false` **[V]**. | Probably at submit **[R]**. | [sample](https://apply.workable.com/huggingface/), [FounderOS #1322](https://github.com/pushkarverma3698/FounderOS/issues/1322) |

**Cloudflare JS Detections** (Lever, Workable, SmartRecruiters listings):

- It runs on every page and stores its result in `cf_clearance`.
- It is enforced only if the site writes a WAF rule on `cf.bot_management.js_detection.passed` **[R]**
  ([docs](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/)).
- Its result travels in requests to `/cdn-cgi/challenge-platform/...`. Our guard must not abort them.

**Scope advice.**

| Sites | Advice |
|---|---|
| Greenhouse, Lever, Ashby | Candidates for auto-submit. |
| Workable | Possible once Turnstile has been measured. |
| SmartRecruiters (DataDome at load), Workday and iCIMS (accounts) | Keep human-only: fill, then hand off. |

---

## 2. Per-signal table

"Leaks now" means the current `session.ts` setup: `launchPersistentContext`, `channel:'chrome'`, headful,
`viewport:null`, the off-screen window and the no-throttle flags.

| # | Signal | Leaks now? | Fix (legitimate) | Priority |
|---|---|---|---|---|
| S1 | **CDP Runtime domain** (console → `Error.prepareStackTrace` probe; hCaptcha `hsw.js`) | **Yes**: top=1, cross-site iframe=1. Plain Chrome gives 0/0 **[V]**. | Disconnect every CDP client before the CAPTCHA executes (Submit) and before any human takeover. After that, the probe reads 0/0 within about 1 s **[V]**. The alternative is patchright, which doesn't enable Runtime **[R]**. See §4.1. | **P0** |
| S2 | `navigator.webdriver` | **Yes, `true`** **[V]**. It is also `true` with only `--remote-debugging-port` **[V]**. | `--disable-blink-features=AutomationControlled` makes it `false` **[V]**. Don't override it in JS: the getter exists on `Navigator.prototype` in real Chrome too **[V]**, and a JS override is detectable. | **P0** |
| S3 | `--enable-automation` / automation infobar | No. Playwright 1.65.1's `chromiumSwitches` no longer includes it **[V source]**. | None needed. With our own launch (§4.1), we pass no Playwright switches at all. | — |
| S4 | `--no-sandbox` (with an "unsupported command-line flag" infobar) | **Yes.** Playwright adds `--no-sandbox` whenever `chromiumSandbox !== true` **[V source]**. The infobar shrinks `innerHeight` **[R]**. | Pass `chromiumSandbox: true`, or use our own launch. | P1 |
| S5 | Playwright's default switches (`--disable-extensions`, `--disable-component-update`, `--disable-field-trial-config`, `--disable-features=…ThirdPartyStoragePartitioning…`, `--enable-unsafe-swiftshader`, `--password-store=basic`, …) | Yes, about 35 non-default switches **[V source]**. Each one is a small difference from a real Chrome (for example, storage partitioning is off for third-party iframes). | Our own launch (§4.1) passes only the flags we choose. Patchright removes a few of them **[R]**. | P1 |
| S6 | **Off-screen window** at −32000 | **Yes.** `screenX/Y=-32000` (the Windows minimized sentinel), mouse `screenX≈-31404`, `screenY≈-31799` (off every screen), and `innerWidth==outerWidth` (1280) versus outer−16 on screen **[V]**. | Runs that may auto-submit use a normal on-screen window and don't need focus (focus is emulated: `hasFocus()` stays true **[V]**). Keep off-screen only for fill-and-hand-off runs. | **P1** |
| S7 | `document.hidden` / `visibilityState` / focus | No: `visible`, `hasFocus()=true` even off-screen **[V]**, thanks to the no-throttle flags and Playwright's focus emulation. | Leave alone. | — |
| S8 | UA, UA-CH, plugins (5), languages (`en-US,en`), WebGL (real ANGLE/AMD), `hardwareConcurrency`, timezone (`America/Chicago`) | No. All real **[V]**. | **Leave alone.** Never set `userAgent`, `locale`, `timezoneId`, a viewport or extra headers. Greenhouse treats a timezone/location mismatch as a fraud "weak signal" **[R docs]**. | — |
| S9 | `isTrusted` on keyboard and mouse | No. CDP `Input.*` events are trusted **[V]**. | — | — |
| S10 | `isTrusted` on `selectOption` / `setInputFiles` / `fileChooser.setFiles` | **Yes: untrusted `input`/`change`** for all three **[V]**. | Native `<select>`: humanized click, then type-ahead letters, then Tab. The whole sequence is trusted and sets the value **[V]**. Files: there is no clean fix; it is a residual signal. Explore CDP `Input.dispatchDragEvent` onto a dropzone (§4.10). | P1 |
| S11 | `fill()`: `focus` then `beforeinput/input:insertText`, with no keydown and no pointer **[V]** | **Yes** (agent.ts:234/318, greenhouse-fill.ts:134/201). | Humanized typing (§4.4). `fill('')` to clear becomes Ctrl+A then Backspace. | **P0** |
| S12 | `pressSequentially(delay)`: hold = `delay`, next keydown about 1 ms after keyup, constant **[V]** | **Yes** (keys.ts `typeText`, 25 ms). | Our own key scheduler using `keyboard.down/up` with separate hold and flight distributions and natural rollover (§4.4). | **P0** |
| S13 | `locator.click()`: one `mousemove` at the target, `mousedown` 1–2 ms later, `movementX=0`; `mouse.move(steps)` is linear and evenly spaced at about 7 ms; the cursor starts at (0,0) **[V]** | **Yes** (safe-click). | Humanized path, hover dwell, then down/up (§4.6, §4.7). | **P0** |
| S14 | Scrolling: Playwright's actionability check scrolls the element into view instantly, with no wheel events **[R docs]** | Yes. | Wheel-notch scrolling before any action on an off-view element (§4.8). | P1 |
| S15 | Focus moves with no pointer or Tab (`locator.focus()`, `fill()`) **[V]** | Yes. | Focus only by click or by Tab from the previous field. | P1 |
| S16 | Paste semantics: `keyboard.insertText` gives `inputType=insertText` with no `paste` event **[V]** | n/a today. | A real paste: put the text on the clipboard, press Ctrl+V, then restore the user's clipboard (§4.5). | P2 |
| S17 | Network TLS (JA3/JA4) and HTTP/2 fingerprint | No. Requests go through Chrome's own network stack. `route.fallback()`/`continue()` still use Chrome **[R]**. | Never send site traffic through `route.fetch()`, `APIRequestContext` or Node `fetch`. Never add a proxy. | — |
| S18 | **`page.route()` side effects** | **Yes.** With any route, even a pattern that never matches, every request carries `Cache-Control: no-cache` and `Pragma: no-cache`, there is no `If-None-Match`, and there is no favicon request **[V]**. | Reimplement the write guard on a raw `context.newCDPSession(page)` with `Fetch.enable`. That has no cache side effects **[V]** and doesn't enable Runtime. | **P0** |
| S19 | The guard aborts vendor POSTs (hCaptcha `getcaptcha`, `*.w.hcaptcha.com`, reCAPTCHA `reload`, Cloudflare `/cdn-cgi/challenge-platform/`) | **Yes.** `write-guard.ts` aborts every non-GET after load. | Allowlist vendor hosts and paths (§4.3), in both strict and normal mode. | **P0** |
| S20 | IP reputation | No: home residential IP. A datacenter IP is a Greenhouse "high-risk" signal **[R docs]**. | Leave alone. No proxies, no VPN. | — |
| S21 | Cookie/session age, navigation path | Partly. The persistent profile helps, but deep-linking straight to `/apply` gives no referrer. | Keep the profile. Open the posting page first, read, scroll, then click Apply (§4.9). | P2 |
| S22 | Time to complete, field order | Yes. A fill finishes in seconds. | Pacing (§4.9): about 2–4 min per form, top to bottom. | P1 |
| S23 | Acting on elements that aren't visible or in view | No: safe-click and Playwright's actionability checks cover it. | Keep it. The humanizer must also refuse a point where `elementFromPoint` isn't the target. | — |

---

## 3. Facts about human input that the spec relies on

**Typing.** From Dhakal et al., CHI 2018, 168k people and 136M keystrokes. I read the PDF.
[Paper](https://www.pokristensson.com/pubs/DhakalEtAlCHI2018.pdf), [site](https://userinterfaces.aalto.fi/136Mkeystrokes/). **[V]**

| Measure | Value |
|---|---|
| Speed | Mean 51.6 WPM (SD 20.2). The top 10% type above about 78 WPM. |
| Inter-key interval (IKI), all typists | Mean 238.7 ms (SD 111.6), lower bound about 60 ms. Strong right skew (skewness 1.98, kurtosis 7.1). |
| IKI, fast typists | Mean 120 ms (SD 11 ms across people). |
| IKI, slow typists | Over 480 ms. |
| Keypress duration (hold) | 116 ms (SD 24), roughly 80–150 ms. Fast typists hold about 20 ms less. |
| Errors | Uncorrected 1.17%. Correction keypresses (Backspace/Delete) are 6.3% of keypresses (about 2.3 per sentence). Substitutions 1.65% are more common than omissions 0.8% and insertions 0.67%. |
| Rollover (next key pressed before the last is released) | Average 25%. Fast typists: 40–70% of keystrokes. |
| Digraphs | Cross-hand pairs are 30–60 ms faster than same-hand pairs, and about 80 ms faster than same-finger pairs (cited in the paper). |

**What "90–110 WPM" means.** A word is 5 characters, so the mean IKI is 12000/WPM: 133 ms at 90 WPM and 109 ms at
110 WPM.

- That is above the 90th percentile of typists. It is realistic as burst speed for a fast typist entering strings they
  know well (their own name, email, school).
- It is not realistic as a sustained rate for composed free text, and real form-filling includes reading and pauses.
- So keep 90–110 WPM as the **burst** rate, with a default of about 85. Pauses (§4.4) bring the effective speed per
  field to about 55–75 WPM. Long text is pasted (§4.5).
- With a hold of about 100 ms and IKIs of about 110–130 ms, rollover appears on its own. A 100 WPM run with no rollover
  would itself look odd.

**Pointing.** [MacKenzie](https://www.yorku.ca/mack/ijhcs2004.html) **[R]**:

- Fitts's law: MT = a + b·log2(D/W + 1).
- Mouse throughput in ISO-style studies is about 4.3 bits/s, and rarely above 5. So b ≈ 1/TP ≈ 230 ms/bit.

**Paths.** **[R]**

- [ghost-cursor](https://github.com/Xetera/ghost-cursor) uses Bezier paths with control points on one side of the line
  and the number of points set by Fitts's law. It overshoots when the distance is over 500 px, then corrects.
- [WindMouse](https://windmouse.readthedocs.io/en/latest/algorithm.html) defaults: gravity 9, wind 3, max step 15,
  damping distance 12.

**Mouse-button hold.** I found no good published distribution. The values in §4.7 are engineering estimates, set close
to the keypress-hold numbers. Calibrate them with the harness's record mode (§6.1).

---

## 4. Implementation spec, in priority order

All randomness comes from one seeded PRNG per run, so tests are deterministic. The seed is logged with the run.

| Distribution | Meaning |
|---|---|
| `LN(median, σ)` | Log-normal: `median * exp(σ * N(0,1))` |
| `U(a,b)` | Uniform |
| `clamp` | Applied after sampling |

### 4.1 P0: the session architecture that removes the Runtime leak

**Option A (recommended, in-house, no dependency).** Quipply launches Chrome itself and attaches only while it
fills.

1. **Launch** with `child_process.spawn(chromePath, args)`. The only args:
   - `--user-data-dir=<dataDir>/browser-profile`
   - `--remote-debugging-port=0` (then read the `DevToolsActivePort` file in the profile)
   - `--disable-blink-features=AutomationControlled`
   - `--no-first-run`, `--no-default-browser-check`
   - `--window-position=…`, `--window-size=1280,1000`
   - Plus `NO_THROTTLE` only when the window is off-screen.

   Don't pass `--no-sandbox`, Playwright's switch list or `--remote-debugging-pipe`.
   - Chrome refuses remote debugging on the *default* profile **[R]**. Ours is a custom profile, so that's fine.
   - Port 0 plus 127.0.0.1 keeps the endpoint local and unguessable. Kill the process at the end.
2. **Attach** with `chromium.connectOverCDP('http://127.0.0.1:<port>')`, then fill with the humanizer.
   - Keep the write guard on a raw CDP `Fetch` session (§4.3).
3. **Before Submit**, in this order:
   - Scroll the Submit button into the middle of the viewport with the wheel.
   - Record its box and the humanizer's current mouse position.
   - Call `browser.close()`. Over CDP this only disconnects. Chrome and the page stay alive, and the probe goes back to
     0/0 **[V]**.
4. **Press Submit** with an **Input-only CDP client**. It is a raw `WebSocket` (global in Node 22+; this machine runs
   Node 24) to the page's `webSocketDebuggerUrl` from `GET /json/list`.
   - It sends only `Input.dispatchMouseEvent`: the path, `mousePressed`, then `mouseReleased`.
   - It never calls `Runtime.enable`, `Page.enable` or `Network.enable`. `Runtime.evaluate` without `enable` is allowed
     if it's needed, but verify it with the probe first (§6.1 T3).
5. **Wait for the result.** Poll with `GET /json/list` (the URL changes) or wait 10–20 s, then reattach Playwright to
   read the confirmation. Reattaching after the post has left is harmless.
6. **Human takeover uses the same detach.** Show the window, then disconnect every client. That is why a human-solved
   hCaptcha currently fails, and this fixes it.

Remaining exposure, which the live check (§6.2) will measure:

- Runtime is enabled during the fill, in the top frame and in the hCaptcha/reCAPTCHA iframes.
- If `hsw.js` probes at load and remembers the result, Option A isn't enough.

The third-party measurement found that turning Runtime off in the hCaptcha iframe took tokens from 0/4 to 4/4, and a
patched stack got 7/8 **[R]**.

**Option B (fallback if §6.2 shows A isn't enough): patchright.** It is a drop-in `require('patchright')` and avoids
`Runtime.enable` with isolated worlds **[R]**. Costs:

- Its latest is 1.64.3 (2026-11-02), behind our pinned 1.65.1 **[V npm]**. Pin it exactly.
- The console API is disabled.
- `evaluate` defaults to an isolated world, so it can't read page globals.
- It is a whole-driver swap.

It is Apache-2.0, pure JS, and has no install scripts **[V npm]**.

**Option C: rebrowser-playwright** (an npm alias, 1.64.102) or rebrowser-patches, which patches `node_modules`. That is
fragile under pnpm. Use it only if A and B both fail.

**Window placement.** Runs that may auto-submit use an on-screen window. The suggestion is the existing `ON_SCREEN`
(80,40), 1280×1000. Don't bring it to the front; focus emulation keeps `hasFocus()` true **[V]**. Off-screen stays for
fill-only runs.

### 4.2 P0/P1: launch flags

| Action | Flag | Reason |
|---|---|---|
| Add | `--disable-blink-features=AutomationControlled` | Sets `webdriver` to false **[V]** |
| Remove | `--no-sandbox` (implicit in Playwright) | Use our own launch, or pass `chromiumSandbox:true` |
| Remove | All of Playwright's `chromiumSwitches` | Our own launch passes none |
| Keep only off-screen | `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`, `--disable-background-timer-throttling` | Needed only when the window is off-screen |
| Never add | `--user-agent`, `--lang`, `--window-size` that disagrees with the real window, `--disable-web-security`, `--headless`, extensions, proxies | Each one creates a mismatch |

Check whether `--disable-blink-features` shows an "unsupported flag" infobar on Chrome 158 **[R, unconfirmed]** (§6.1
T1). If it does, it shows in `innerHeight`. Accept that; it is better than `webdriver=true`.

### 4.3 P0: write guard on raw CDP Fetch, with vendor allowlist

- **Replace `page.route('**/*')`** with `cdp = context.newCDPSession(page)`, then
  `Fetch.enable({patterns:[{urlPattern:'*', requestStage:'Request'}]})`, then `Fetch.requestPaused`.
  - Continue every GET, HEAD and OPTIONS.
  - Abort other methods with `Fetch.failRequest({errorReason:'BlockedByClient'})` unless they are allowlisted.
  - Verified locally: there are no `no-cache`/`Pragma` headers and conditional requests keep working **[V]**.
- **Coverage.** `Fetch` on the page session covers the main frame. Same-origin iframes are covered too.
  - For OOPIF workers this needs auto-attach. That's acceptable, because the employer's submit is a main-frame request.
  - Keep `submitAttempt()` logic as it is.
- **Always allowlisted**, including in strict mode:
  - `*.hcaptcha.com` and `hcaptcha.com`
  - `www.recaptcha.net/recaptcha/` and `www.google.com/recaptcha/`
  - `challenges.cloudflare.com`
  - same-origin `/cdn-cgi/challenge-platform/`
  - `*.captcha-delivery.com` (DataDome)

  These carry the bot checks. Blocking them guarantees a failed check later, including for a human who submits by
  hand **[R Workie #123]**.
- **Auto-submit runs.** The guard detaches with Playwright before Submit (§4.1). The Input-only client has no Fetch, so
  the employer's POST goes out.

### 4.4 P0: typing

Replace `fill()` and `pressSequentially()` on job sites with `humanType(locator, text, profile)`:

| Parameter | Value |
|---|---|
| Speed per run | `W ~ U(80, 95)` WPM by default, configurable up to 110. It stays fixed for the run, because a person's speed is stable. Base IKI median `m = 12000/W / 1.06`. |
| IKI (keydown to keydown) | `LN(m·k, 0.32)`, clamped to [45, 650] ms. `k` is the digraph factor below. |
| Digraph `k` (QWERTY finger map) | Hand alternation 0.85; same hand, different finger 1.10; same finger, different key 1.35; repeated letter 0.95; digit or symbol row 1.25 |
| Hold (keydown to keyup) | `LN(95, 0.22)`, clamped to [45, 190] ms. Scheduled independently of the IKI, so keyups can come after the next keydown. That is rollover. Expect 25–60% at W ≥ 85. |
| Shifted characters | `keyboard.down('Shift')` `LN(70, 0.3)` ms before the key's down. Release Shift `LN(40, 0.4)` ms after the key's up. Consecutive capitals keep Shift held. |
| Word boundary (after a space) | With p=0.30, add `LN(160, 0.5)` ms |
| After `, . ; : ? !` | Add `LN(260, 0.45)` ms |
| Thinking pause (free text only) | Every 8–15 words, with p=0.15, add `U(600, 1800)` ms |
| Field start (from the focusing click to the first keydown) | `LN(380, 0.35)` ms, clamped to [180, 1200] |
| Typos | Free-text and name fields only, never email, phone or URL. Per letter, p=0.015 (Dhakal: about 1.2–1.7%). Substitute an adjacent key. Notice after `geometric(p=0.6)` more characters (0–3), pause `LN(250, 0.35)`, press Backspace that many times plus one with IKI `LN(115, 0.25)`, then retype. |
| Characters outside the keymap (é, ñ, emoji) | `keyboard.insertText(ch)` with a normal IKI around it |
| Never | Enter, or newline characters. The keys.ts rule stays. Multi-line text is pasted. |
| Read-back | After the field, compare `inputValue()` with the intended value. On a mismatch, press Ctrl+A then Backspace, retype with typos off, and log it. Data must be correct. |
| Clearing a field | Click into it, Ctrl+A, `LN(120, 0.3)` ms, Backspace. Don't use `fill('')`. |

For each field, build a time-sorted list of `{t, down|up, key}` events, then run it with `keyboard.down/up` and
`setTimeout`-based waits. Wall-clock drift doesn't matter because the deltas are what count. Unit-test the scheduler
with no browser.

### 4.5 P2: paste rule

| Paste | Type |
|---|---|
| Free text over 150 characters (cover letters, "why us") | Names, email, phone, school, short answers under 60 characters |
| Any multi-line text | |
| URLs (LinkedIn, GitHub, portfolio), with p=0.7 | |

From 60 to 150 characters, type with thinking pauses.

To paste:

1. Read the clipboard and save it.
2. Write the text with `navigator.clipboard.writeText` after granting `clipboard-read`/`clipboard-write` to the
   context, or with the OS clipboard.
3. Click the field, wait `LN(400, 0.4)` ms, then press Control down → V down/up → Control up, with key holds of about
   80 ms.
4. Restore the user's clipboard.

The page should see a trusted `paste` event and `inputType=insertFromPaste`. Verify this in T5.

Never use `insertText` for a paste: it reports `insertText` and has no `paste` event **[V]**.

### 4.6 P0: mouse movement

| Parameter | Value |
|---|---|
| Starting point | The first move of a page comes in from the top edge (`x ~ U(0.3, 0.7)·vw`, `y = 0..10`), as if from the address bar or tab. Never from (0,0). |
| Movement time | `MT = 230 ms · log2(D/W + 1)`, where W is the target's size along the direction of travel. Multiply by `LN(1, 0.15)` and clamp to [180, 1500] ms. |
| Path | A cubic Bezier from start to end. Control points sit at `U(0.2, 0.4)` and `U(0.6, 0.8)` along the chord, offset to one side by `|N(0, 0.12·D)|`, clamped to 0.3·D. Pick the side at random. |
| Speed profile | Minimum jerk over time, τ∈[0,1]: s = 10τ³ − 15τ⁴ + 6τ⁵. It is bell-shaped: slow start, fast middle, slow arrival. |
| Sampling | One `page.mouse.move(x, y)` (steps=1) every `U(12, 20)` ms. Chrome aligns mousemove to frames, and real traces show about 16 ms spacing **[R]**. Check against the record mode. |
| Jitter | Perpendicular noise of `N(0, 0.6)` px at each sample. It tapers to 0 over the last 15% of the path. |
| Overshoot | If D > 500 px, with p=0.3: aim `U(3, 7)%·D` past the target, dwell `LN(80, 0.4)` ms, then make a corrective sub-movement with the same rules. |
| End point | Center + `N(0, 0.15·w)`, `N(0, 0.15·h)`, clamped to the inner 70% of the box. For text inputs, bias x to `U(0.1, 0.6)·w`. |
| Between actions | The cursor stays where it was. Never teleport. Occasionally (p=0.2) make a small idle drift of `LN(25, 0.6)` px while "reading". |

### 4.7 P0: click sequence

1. Ensure the target is in view (§4.8).
2. Move with the rules in §4.6.
3. Hover dwell: `LN(120, 0.4)` ms, clamped to [50, 450].
4. Check that `elementFromPoint(x, y)` is the target or inside it. Otherwise abort, and never click blind.
5. `mouse.down()`, hold `LN(90, 0.25)` ms clamped to [45, 180], then `mouse.up()`.
6. After the click, wait `LN(150, 0.4)` ms before the next action. Typing uses the field-start delay instead.

Safety:

- Every humanized click on a field still goes through `refuseReason()` in safe-click.
- **Submit** gets its own, separately gated function. It is used only by the auto-submit path after every check and the
  user's opt-in, and runs through the Input-only client (§4.1). The ESLint rule should allow it in that one file only.

**Native `<select>`:** click it (which opens the popup), wait `LN(500, 0.4)` ms, type the first letters of the option
with typing IKIs, wait `LN(250, 0.3)` ms, then press Tab. Every event is trusted and the value lands **[V]**. Afterwards
compare `inputValue()`. If it doesn't match, close the popup with Escape and fall back to `selectOption`. That fallback
fires untrusted events; log it.

**Custom dropdowns** (React-select and Greenhouse comboboxes): click, type to filter, then humanized-click the option.

**Checkbox or radio:** a humanized click on the input or its label. `check()` is trusted, but it teleports **[V]**.

### 4.8 P1: scrolling

- Use `page.mouse.wheel(0, ±100)` per "notch", with the cursor over the page content.
- Bursts of `ceil(dist/100)` notches, capped at `U(3, 8)` per burst, with `U(25, 60)` ms between notches. Between
  bursts, pause `LN(500, 0.5)` ms.
- Stop when the target sits between 30% and 70% of the viewport height.
- With p=0.15, overshoot by 1–2 notches, then come back by one.
- Never call `scrollIntoView` or `scrollIntoViewIfNeeded` before a visible action.
- If an element can't be reached by wheel (it is in a scrolled container), wheel over that container.
- Confirm the Windows notch delta (usually `deltaY=100`) with record mode **[R]**.

### 4.9 P1: field pacing and time per form

| Step | Timing |
|---|---|
| Arrival | Open the **posting page**, not `/apply`, when the site has one. Read for `U(4, 10)` s with 1–3 wheel bursts, then humanized-click "Apply". |
| Read each label before acting | 240 ms × words in the label and help text (about 250 WPM reading), clamped to [300, 2500] ms. |
| Next field | Go top to bottom. Focus by click for 70% of fields and by Tab for 30%, the latter only between adjacent text inputs. Tab is a keydown/keyup with a hold of `LN(90, 0.25)`. |
| Between fields | `LN(450, 0.4)` ms after the last keyup or click, plus the reading time of the next label. |
| Dropdown options | 150 ms × visible options, clamped to [400, 2500] ms. |
| Résumé upload | Click "Attach", wait `U(1500, 4000)` ms to stand in for the OS dialog, then set the files (§4.10). Then wait for the parse to finish plus `LN(1200, 0.4)` ms before the next field (Lever's /parseResume fills fields). |
| Review before Submit | Wheel up 1–2 bursts and back down, `U(3, 8)` s in total, then the submit sequence. |
| Total per form | A typical Greenhouse or Lever form (8–12 text fields, 2–4 selects, 1 upload, 2–4 questions) should take **about 2–4 min**. If the planned total is under 75 s, stretch the inter-field pauses. If it is over 10 min, shorten them (tokens expire and the user is waiting). |
| Between applications | No polling or timers. Each run starts from a button. When the user queues several jobs, pause `U(30, 120)` s between submits and cap auto-submits per site per day (suggest 10). |

### 4.10 P1: uploads

- `setInputFiles` and `fileChooser.setFiles` both fire **untrusted** `input`/`change` **[V]**. Playwright has no trusted
  way to set files.
- Prefer: humanized click on the visible "Attach" control, `waitForEvent('filechooser')`, the dialog wait, then
  `fileChooser.setFiles`. The pointer sequence is real and only `change` is untrusted.
  - safe-click currently refuses buttons. Add a narrow allowance for buttons whose text is an attach or upload control
    *and* that open a file chooser.
- Experiment: where a dropzone exists, try CDP `Input.dispatchDragEvent` with file data. It produces trusted drag and
  drop events, but it is unverified for files. Measure it in the harness before using it.

### 4.11 What to leave alone

Faking these creates inconsistencies:

- The UA string and UA-CH, platform, languages, timezone, geolocation, screen size and DPR, WebGL vendor and renderer,
  canvas and audio, fonts, plugins, `hardwareConcurrency`, `deviceMemory`, and permissions. All of them are real today
  **[V]**.
- Don't add init scripts that patch `navigator`, `Function.prototype.toString`, `chrome.runtime`, WebGL or canvas.
  Stealth-plugin-style overrides are detectable and stale.
- Don't set a Playwright `viewport`, `deviceScaleFactor`, `locale`, `timezoneId`, `userAgent` or `extraHTTPHeaders`.
  Keep `viewport:null`.
- The profile's cookies and history. Never clear them per run; age helps.
- Don't randomize the typing speed per keystroke beyond the distributions, and don't fake "mistakes" in data fields.

---

## 5. In-house utilities or dependencies

| Need | Choice | Why |
|---|---|---|
| Typing, mouse, scroll and pacing humanizer | **In-house**, about 400 lines of TS in `src/browser/human/`: `rng.ts`, `typing.ts`, `pointer.ts`, `scroll.ts`, `pace.ts` | Small, deterministic with a seed, unit-testable with no browser, and tuned to the measured stats. The alternatives are a poor fit (below). |
| Runtime-leak fix | **In-house Option A** (spawn, `connectOverCDP`, detach, Input-only WebSocket) | No dependency. It keeps Playwright 1.65.1 and also fixes human takeovers. |
| Write guard | **In-house** on a CDP `Fetch` session | `page.route` leaks no-cache headers **[V]**. |
| patchright 1.64.3 (npm, Apache-2.0, published 2026-11-02, pure JS, no install scripts) | **Fallback only** | A drop-in, but it lags 1.65.1, has no console API, isolates evaluate by default, and swaps the whole driver. |
| rebrowser-playwright 1.64.102 / rebrowser-patches 1.1.3 (Apache-2.0 / MIT, 2026-11-02) | Avoid unless A and B fail | Patches `node_modules`, which is fragile with pnpm. The fork lags as well. |
| playwright-extra 4.3.6 and puppeteer-extra-plugin-stealth 2.11.2 (MIT) | **No** | Last release 2023-03-01 **[V npm]**. JS overrides are detectable and don't touch Runtime. |
| ghost-cursor 1.4.2 (ISC on npm, 2026-01-12) and ghost-cursor-playwright 2.2.1 (MIT, 2026-09-15) | **No** (borrow the ideas) | ghost-cursor targets Puppeteer. The Playwright port depends on its own `playwright-core`, a second copy that we pin. The algorithm takes about 80 lines. |
| human-typing 0.5.0 (MIT, 2026-07-03) | No | Not reviewed. The spec is simple to own. |
| camoufox (PyPI 0.5.9) and camoufox-js 0.13.0 (MPL-2.0) | **No** | A custom Firefox build instead of the user's Chrome. camoufox-js depends on `impit` (a native addon), which falls under the native-build rule. |
| undetected-playwright (Py, 2024-05), nodriver (Py, AGPL-3.0, 2026-10), undetected-chromedriver (Py, GPL-3.0, 2024-02), selenium-stealth (Py, 2020) | **No** | Python or Selenium, with copyleft or stale licensing. |
| browser-use 1.0.9 (Py, MIT), Stagehand 4.5.0 (TS, MIT, 2026-11-25), Skyvern 1.0.58 (Py, AGPL-3.0 **[R]**), invisible-playwright-mcp 0.74.0 (Py, MIT, Firefox-based **[R]**) | **No** | Their stealth and CAPTCHA solving live in paid clouds: Browser Use Cloud, which advertises built-in CAPTCHA solving, and Browserbase **[R]**. That means sending data to a new service and solving CAPTCHAs, which is off-limits. Quipply's constrained agent already covers the LLM part. |

Versions and dates are from the npm and PyPI registries, queried 2026-11-30 **[V]**.

---

## 6. Local test plan

### 6.1 Harness: `test/fixtures/harness/` plus `scripts/harness.ts`

A tiny Node `http` server on **127.0.0.1** serves two hosts, `localhost:<p>` (top) and `127.0.0.1:<p>` (child), so the
iframe is a real cross-site OOPIF. It never touches the network.

The pages are a form like Greenhouse's: text inputs, a native select, a custom combobox, a checkbox, a radio, a file
input with an "Attach" button, a textarea, and a Submit button whose handler only records the click. Below the fold
there is enough content to need scrolling, plus a cross-site iframe.

**What the page records:**

| Group | Recorded |
|---|---|
| Environment | `navigator.webdriver`; the **Runtime probe** (below) in the top frame and the child, run on demand and every 500 ms; `screenX/Y`, `outer*`, `inner*`, `screen.*`; `document.hidden`; `hasFocus()`; `navigator.userActivation` |
| Events (capture phase on `document`) | `keydown`, `keyup`, `keypress`, `beforeinput`, `input`, `paste`, `focus`, `blur`, `focusin`, `pointermove`, `mousemove`, `mouseover`, `pointerdown`, `mousedown`, `pointerup`, `mouseup`, `click`, `wheel`, `scroll`, `change` |
| Event fields | `performance.now()`, `isTrusted`, `key`, `inputType`, `clientX/Y`, `screenX/Y`, `movementX/Y`, `deltaY`, target id |
| Delivery | The page POSTs results to the local server (`/report`), so reading them needs no CDP evaluate. This is how the plain-Chrome control works. |

The Runtime probe:

```js
let f = 0; const o = Error.prepareStackTrace; Error.prepareStackTrace = () => { f++; return 'x' };
const e = new EvalError('p'); console.groupEnd(e); console.debug(e); Error.prepareStackTrace = o; // f>0 => Runtime enabled
```

Baseline on this machine **[V]**:

| Setup | Top | Child | `webdriver` |
|---|---|---|---|
| Plain Chrome | 0 | 0 | false |
| Playwright | 1 | 1 | true |
| Playwright with the blink flag | 1 | 1 | false |
| After `connectOverCDP`, then `close()` | 0 | 0 | false |

**Automated tests.** Run them with `pnpm test:browser`. They launch the real Chrome, so keep them out of the default
`pnpm test`.

| Test | Asserts |
|---|---|
| T1 launch | `webdriver===false`. No `--no-sandbox` in `chrome://version` (read with a GET of `/json/version` plus the process command line). Note whether the infobar is present from the `innerHeight` delta. |
| T2 detach | While attached, the probe is ≥1, as a positive control. Within 1.5 s of `browser.close()`, the probe is 0 in top and child. Chrome is still alive. |
| T3 Input-only client | After detach, a mouse path and click from the raw WebSocket client arrive trusted, and the probe stays 0. Repeat with a `Runtime.evaluate` call without `Runtime.enable`, and record whether the probe stays 0. |
| T4 typing | For a 300-character run at W=90: median IKI within ±15% of target; IKI coefficient of variation 0.3–0.6; no IKI < 40 ms; hold median 80–115 ms; rollover ratio 0.2–0.7; every `input:insertText` preceded by the matching keydown; read-back equals intended. |
| T5 paste | Long text produces a trusted `paste` and `inputType=insertFromPaste`. The clipboard is restored. |
| T6 pointer | Every `mousedown` has ≥5 `mousemove`s in the preceding 1.5 s. Path-length to chord ratio 1.02–1.5. Median move spacing 12–20 ms. The speed peak falls in 30–70% of MT. Hover dwell ≥ 50 ms. Down-to-up 45–180 ms. Every `screenX` lies within `[0, screen.width)` when on screen. Nonzero `movementX` after the first move. |
| T7 focus | Every focus change into a field is preceded (≤1.5 s) by `pointerdown` on it or a `keydown:Tab`. No `focus` without one of those. |
| T8 scroll | Every action on an element that started off-view is preceded by `wheel` events. No scroll jumps without wheel. |
| T9 select and file | The native select is set through click, type-ahead and Tab, with all events trusted. The file input's untrusted `change` is the only allowed untrusted event. |
| T10 guard | The server log shows no `Cache-Control: no-cache` while the guard is active. A POST to the page origin is blocked. A POST to an allowlisted fake vendor path (use `/cdn-cgi/challenge-platform/x` on the local server) goes through. |
| T11 timing | A full harness form with the default profile takes 90–240 s. A unit-level "fast mode" for CI scales every delay by 0.01 but checks the same *ratios*. |

**Record mode (calibration, optional).** Open the harness in the user's own Chrome, with no automation, and let the
user type their real profile strings and click around for 2 minutes. Save the JSON locally. Then compare our
generator's distributions with the user's: KS distance for IKI, hold and click-hold, and the wheel `deltaY`. Retune
the medians. This data stays local and is the user's own.

**Unit tests (no browser).** Seeded samplers return their distribution quantiles. The key scheduler orders
down/up correctly with rollover. Shift wraps capitals. The typo planner always converges to the intended string. The
Fitts MT and Bezier sampler give monotone progress. The paste rule picks paste or type by field kind and length.

### 6.2 Live observation, safe: fill only, never submit

Run this by hand from a script. Use a public posting the user has chosen, and **clearly fake data**: no real profile
and no résumé upload.

1. **Strict guard first.**
   - On the CDP `Fetch` session, abort every non-GET to the employer: `jobs.lever.co`, `api.lever.co`, `hire.lever.co`,
     `boards-api.greenhouse.io`, `job-boards.greenhouse.io`, `jobs.ashbyhq.com`. This includes `/parseResume`.
   - Allow the vendor list (§4.3).
   - Log every request to a local file.
   - Abort the run if the guard isn't confirmed active (check with a test POST to an employer URL path that is
     guaranteed blocked).
2. **Lever (hCaptcha).**
   - Fill with the humanizer, then **don't click Submit**.
   - Get a token the way Lever's own Submit handler does, but without submitting. Evaluate
     `hcaptcha.execute(captchaId)` in the main world. Lever's `onSuccess` only clicks Submit when
     `executedFromSubmitButton` is set, and it isn't **[V source]**.
   - Record one of three outcomes:
     - `#hcaptchaResponseInput.value.length > 1000` means a passive pass.
     - A visible challenge iframe means a challenge. **Never solve it**; close the run.
     - No answer within 20 s means silence.
   - Compare three configurations, three trials each, no more than about 10 executes per day:
     - (a) the current setup;
     - (b) Option A, with `execute` issued by the raw client through `Runtime.evaluate` **without** `Runtime.enable`,
       after detach and after T3 has shown that the probe stays 0;
     - (c) patchright.

   This mirrors the third party's method, which used Lever's sitekey on a Lever page and called `execute` with no
   form posted **[R]**.
3. **Greenhouse and Ashby (reCAPTCHA Enterprise).** The score is server-side only.
   - Confirm from the request log that `enterprise.js` loaded and that no vendor request was blocked.
   - Nothing more can be seen without submitting.
   - The real metric is production telemetry (below). A personal reCAPTCHA test key would show scores, but it needs a
     Google Cloud project. That is a new service: ask the user first.
4. **Production telemetry for every auto-submit.** Record:
   - site, config hash and humanizer seed;
   - the outcome: confirmation page or email / Greenhouse email-code prompt / Lever "error verifying" / no response
     (treat it as **not sent**, as in workit #728) / DataDome or Turnstile shown.

   This is how to tell whether the changes work. Never retry automatically after "error verifying"; hand off to the
   human.

---

## 7. Auto-submit risk (brief, factual)

- **Lever.**
  - A failed bot check gives HTTP 400 "There was an error verifying your application" and clears file inputs. Retries
    from the same browser fail the same way **[R 5 repos]**.
  - A check that never answers leaves the form unsent with no error **[R]**.
  - Lever's job-seeker page has no anti-automation clause; it only says Lever can't help with applications **[V]**.
- **Greenhouse.**
  - A low reCAPTCHA score leads to an emailed verification code, depending on the board's sensitivity **[R docs]**.
  - Employers can blocklist IPs and email domains, and those applications are **auto-rejected** ("Rejected by
    organization blocklist") without showing in the pipeline **[R docs]**.
  - Fraud Detection (IPQS) checks device and IP information. A datacenter IP is a high-risk signal, a timezone/location
    mismatch is a weak one, and email age verifies identity.
  - It **doesn't auto-reject**. It flags the profile as "may be potentially fraudulent" for recruiters, and the article
    doesn't say candidates are notified **[R docs]**.
  - I found no candidate-facing terms that ban automation **[searched, not found]**.
- **Workday and iCIMS.** Both need accounts per employer. I found no vendor documentation about bans for automated
  applications, only vendor blogs and anecdotes **[R, low quality]**. Treat them as human-only.
- **SmartRecruiters.** DataDome blocks automated browsers at load; one project saw "unusual activity from your device or
  network" **[R]**. Human-only.
- **The main practical risk** is quiet reputational harm. A recruiter sees a fraud flag, or the application never
  arrives because of a silent non-send, a duplicate, or a blocklist. Account bans are a smaller risk.

## 8. Explicit non-goals

- No CAPTCHA solving, solver services, token farming or audio-challenge tricks. A visible challenge always goes to the
  human, after a full CDP detach.
- No LinkedIn automation of any kind.
- No residential or any other proxies, VPNs, or IP rotation. The user's home IP is the identity.
- No fingerprint spoofing that contradicts the real browser (§4.11), no stealth init scripts, and no alternative
  browsers (Camoufox and others).
- No timers, cron or background polling. Every run starts from a button (CLAUDE.md).
- No automation of account creation or sign-in (Workday, iCIMS).

## 9. Risks

1. **Detection is opaque and server-side.** A passive token or a clean harness doesn't guarantee acceptance. The fixed
   third-party stack was still 7/8, not 8/8 **[R]**. Ship auto-submit behind a per-site switch, and keep the outcome
   telemetry.
2. **Option A might not be enough.** If `hsw.js` or reCAPTCHA probe at load and keep the result, detaching only at
   Submit won't help. §6.2 measures this before Option B is chosen.
3. **Version churn.** Chrome or Playwright updates can bring back a leak (Playwright removed `--enable-automation`
   recently; another release could add something). Run `test:browser` after every Chrome or Playwright bump. It is the
   regression guard.
4. **Data correctness against humanization.** Typos and paste paths must always pass the read-back check. A wrong email
   on a real application is worse than detection.
5. **Double submission.** Never retry Submit automatically. Use the "same document, form still present" check
   (workit #728) to tell an unsent press from a maybe-sent one.
6. **Remote-debugging port exposure.** Any local process could attach while Chrome runs. Mitigate with port 0, the
   127.0.0.1 default, and killing Chrome at the end of the run.
7. **Clipboard side effects.** A paste overwrites the user's clipboard. Save and restore it, and never paste while the
   user is visibly working (which only matters in on-screen runs).
8. **Untrusted file `change` events** stay as a residual signal on every site.
9. **Over-humanizing.** Pauses that are too long, or randomness per keystroke without a stable per-run speed, look as
   odd as a bot. Calibrate against record mode.

## 10. Sources

- Pages observed with GET on 2026-11-30:
  [Greenhouse](https://job-boards.greenhouse.io/discord/jobs/8945798002),
  [Lever](https://jobs.lever.co/palantir/6ed76ce8-4156-4b60-b120-403538bd66cd/apply),
  [Ashby](https://jobs.ashbyhq.com/ramp/34413f8d-26bf-4bbc-8ade-eb309a0e2245/application) and its bundle,
  [Workday](https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite),
  [SmartRecruiters](https://jobs.smartrecruiters.com/oneclick-ui/company/ServiceNow/publication/8df3abb7-3d85-4116-a298-51fc13dc7954),
  [Workable](https://apply.workable.com/huggingface/),
  [iCIMS](https://careers-ibex.icims.com/jobs/search?ss=1&in_iframe=1).
- Playwright 1.65.1 source in `node_modules/.pnpm/playwright-core@1.65.1/.../lib/coreBundle.js`: `chromiumSwitches`,
  `--no-sandbox`, `Runtime.enable` **[V]**.
- Greenhouse docs: [Invisible reCAPTCHA](https://support.greenhouse.io/hc/en-us/articles/115005448066),
  [Fraud Detection](https://support.greenhouse.io/hc/en-us/articles/42738009117467-Fraud-Detection),
  [Fraud FAQ](https://support.greenhouse.io/hc/en-us/articles/45397232315035-Fraud-Detection-and-Spam-Blocklist-Security-Privacy-FAQ),
  [Blocklist](https://support.greenhouse.io/hc/en-us/articles/41595563125787-Block-IP-addresses-and-email-domains).
- [Cloudflare JS Detections](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/);
  [hCaptcha loader (`secureApi`)](https://www.npmjs.com/package/@hcaptcha/loader);
  [Lever job-seeker notice](https://www.lever.co/job-seeker-support).
- Lever and hCaptcha reports: [web-plane #69](https://github.com/andylizf/web-plane/pull/69) (the measurements),
  [workit #340](https://github.com/workitjobs/workit/pull/340),
  [#343](https://github.com/workitjobs/workit/pull/343),
  [#724](https://github.com/workitjobs/workit/pull/724),
  [#728](https://github.com/workitjobs/workit/pull/728),
  [JobTomatik #539](https://github.com/TheHighBrid/JobTomatik/issues/539),
  [Workie #123](https://github.com/DY0810/Workie/pull/123),
  [zenpilot #8](https://github.com/beSaif/zenpilot/issues/8),
  [FounderOS #1322](https://github.com/pushkarverma3698/FounderOS/issues/1322),
  [hadoku #35](https://github.com/WolffM/hadoku-jobplatform/issues/35).
  career-ops' claim that programmatic checkbox clicks trigger hCaptcha comes from the earlier research and wasn't
  re-verified **[R]**.
- Libraries: [patchright-nodejs](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright-nodejs),
  [rebrowser-patches](https://github.com/rebrowser/rebrowser-patches),
  [ghost-cursor](https://github.com/Xetera/ghost-cursor),
  [WindMouse](https://windmouse.readthedocs.io/en/latest/algorithm.html),
  [Browser Use stealth](https://docs.browser-use.com/cloud/browser/stealth),
  [Stagehand v3](https://browserbase.com/blog/stagehand-v3), and the npm and PyPI registry JSON.
- Human factors: [Dhakal et al. CHI 2018](https://www.pokristensson.com/pubs/DhakalEtAlCHI2018.pdf),
  [Soukoreff & MacKenzie 2004](https://www.yorku.ca/mack/ijhcs2004.html).
