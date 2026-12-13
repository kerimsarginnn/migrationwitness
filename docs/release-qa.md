# Release QA — measured report (production build)

Measured 2026-12-13 ~12:15 UTC on this machine (Intel Core Ultra 9 275HX, Linux 6.18
CachyOS), headless Chromium 159 via Playwright 1.66 (`executablePath` pinned to the
installed `chromium-1255` build because the npm package expected a newer revision).
All numbers below are actual runs against `vite preview` on `127.0.0.1:4173`, not
estimates — except where a row is explicitly marked CSS-derived or calculated.

Build note: the first `npm run build` attempt failed in `tsc -b` (5 `status`-property
type errors in `src/App.tsx`, `src/engine/client.ts`, `src/engine/engine.ts`) caused by
concurrent in-flight edits to `src/engine/types.ts`/`candidates.ts`. Those edits landed
and a retry succeeded (`✓ built in 377ms`, dist rebuilt 15:14 local). Vite still warns
that the chunks are >500 kB after minification. Everything below was measured on that
final build (preview was already running; it serves the rebuilt `dist/` from disk).

## 1. Cold vs warm first-run time

Method: temporary Playwright script (since removed), fresh `browser.newContext()` per
cold run, `page.goto('http://127.0.0.1:4173/')`, wait for the "Find the data that
breaks" heading, click the first "Run analysis" button, wait for the text
`BREAKS — VERIFIED` to appear. Warm = click Run a second time on the same page/context
(worker already booted, assets cached; the engine still builds a fresh database per run).

| Phase | nav → DOMContentLoaded | nav → heading visible | click → BREAKS verdict |
|---|---|---|---|
| Cold run 1 (fresh context) | 54 ms | 140 ms | **3,310 ms** |
| Cold run 2 (fresh context) | — | 167 ms (separate probe) | **3,808 ms** |
| Warm run 2 (same page) | — | — | **3,308 ms** |

Interpretation:

- Total cold time to first verdict ≈ **3.5–4.0 s** on localhost.
- Warm is **not meaningfully faster** (3.31 s vs 3.31 s cold-1): nearly all of the
  time is per-run PGlite initialisation + candidate search inside the worker, not
  first-load asset fetching. Caching the 15 MB engine payload does not remove it.
- Caveat: localhost transfer is ~free, so these numbers exclude real-network download
  of the engine payload (9.47 MB `.wasm` + 6.30 MB `.data` + 0.60 MB worker JS,
  §2). On a slow connection cold first-run will be dominated by that transfer;
  warm/second-run will not.

## 2. Asset inventory

`dist/` total: **18,836,306 bytes, 114 files** (103 of them font subsets).

| Asset | Raw bytes | gzip bytes | Notes |
|---|---|---|---|
| `assets/pglite-BFNLEMlP.wasm` | 9,465,583 | 3,381,737 | brotli: 2,665,812 |
| `assets/pglite-Nhgtrg8E.data` | 6,298,042 | 1,862,616 | PGlite data blob |
| `assets/index-ybrNSbQi.js` | 597,807 | 188,344 | brotli: 161,449 |
| `assets/worker-D07wPUIP.js` | 595,771 | 161,260 | analysis worker chunk |
| `assets/initdb-D0Jz49v4.wasm` | 299,102 | 128,620 | |
| `index-*.css` | 65,777 | 26,540 | |
| `og-image.png` (root) | 84,482 | 77,938 | not loaded by the app itself |
| All fonts (`*.woff`+`*.woff2`, 103 files) | 1,419,892 total | ≈ raw (already compressed) | browser downloads only the `unicode-range` subsets it uses; shipped ≠ downloaded |
| `index.html` | 1,917 | 720 | |

Content types as served by `vite preview` (`curl -I`):

| Path | Content-Type | Cache-Control (preview) |
|---|---|---|
| `/` | `text/html` | `no-cache` |
| `/assets/pglite-BFNLEMlP.wasm` | **`application/wasm`** ✓ | `no-cache` |
| `/assets/initdb-D0Jz49v4.wasm` | **`application/wasm`** ✓ | `no-cache` |
| `/assets/index-*.js`, `/assets/worker-*.js` | `text/javascript` | `no-cache` |
| `/assets/pglite-*.data` | **empty** (no Content-Type) ✗ | `no-cache` |
| `/assets/index-*.css` | `text/css` | `no-cache` |
| `/favicon.svg`, `/og-image.png` | correct image types | `no-cache` |

Finding: both `.wasm` files are correctly served as `application/wasm` by preview
(required for streaming compilation). The `.data` file gets **no Content-Type at all**
from preview — see §4 for the production fix. Preview sends `Cache-Control: no-cache`
on everything; production should not (§4).

## 3. Accessibility audit (code + measured)

### 3.1 Focus order (measured Tab traversal, fresh page, 1440px viewport)

DOM order holds, no `tabindex` tricks. Measured sequence from the top:

1. Brand link `a.brand` ("MigrationWitness home", 162×26)
2. Top nav links: Workspace, Examples, How it works, Limits & privacy, GitHub (each ~20 px tall)
3. **Top-bar "Run analysis" button** (109×32) — reachable within 7 Tabs, before scrolling
4. Example library `<summary>` (545×44); example cards follow only when expanded
5. Schema pane: "Reset" button (54×28), then schema editor (`role=textbox`,
   `aria-label="Existing schema SQL editor"`, 533×176)
6. Migration pane: "Reset", then migration editor (`aria-label="Proposed migration SQL editor"`)
7. Main "Run analysis" button (190×40, Ctrl+↵)
8. "Search settings" `<summary>` (111×36); budget/seed/deadline controls are inside a
   collapsed `<details>`, so correctly skipped until opened
9. Tab then wraps to the brand link — no focus traps, no unreachable regions.

Findings:

- **Import .sql is keyboard-unreachable.** Each editor's import control is a
  `<label class="mini-btn file-btn">` wrapping `<input type="file" hidden>`; labels are
  not focusable and the hidden input never enters the tab order (confirmed: neither
  import control appears in the traversal above). Mouse users are fine; keyboard/AT
  users cannot import a file. Fix: make the label `tabIndex={0}` with an Enter/Space
  handler that clicks the input, or use a real `<button>` that forwards the click.
- Duplicate run affordance (top-bar + run-bar) is intentional and both are early in
  the order — good.
- `:focus-visible` is a global 2 px outline (`--focus #8fc1f7`) with 2 px offset —
  covers every stop above including CodeMirror's `.cm-content`.

### 3.2 ARIA / semantics present

- Landmarks/labels: `nav[aria-label="Sections"]`, brand `aria-label`, editor panes
  `aria-label`, CodeMirror `contentAttributes` aria-label + `spellcheck=false`.
- Live regions: run status `role="status"`, in-progress steps
  `role="status" aria-live="polite"`, verdict blocks `role="status"`, import notice and
  stale banner `role="alert"`.
- Controls carry explicit `aria-label`s: budget select, seed input, deadline select,
  hidden file inputs, cell-expand toggle (`aria-expanded` + label), PostgreSQL error
  `<pre tabindex=0 role="note" aria-label="PostgreSQL error, verbatim: …">`.
- Decorative SVGs/dots/progress track are `aria-hidden="true"`.
- Minor issues: example cards are `<button role="option">` inside `div[role=listbox]`
  (a button-as-option hybrid — works, but strict AT may announce oddly); the
  reproduction-SQL `<pre tabindex=0>` has no accessible name.

### 3.3 Contrast (calculated from CSS hexes, WCAG relative luminance)

CSS variables (`src/index.css:11-31`): `--text-primary #e6e9ec`, `--text-secondary
#a7b0ba`, `--text-muted #8a949e`, `--accent #6cb2f5`, `--pass #5fd08a`, `--fail
#ff6b5e`, `--warn #f5b544`, `--focus #8fc1f7`, backgrounds `--bg #0e1113`,
`--surface-1 #15181b`, `--surface-2 #1c2024`, `--surface-code #101314`.

| Foreground / background | Ratio | WCAG AA normal text (≥4.5) |
|---|---|---|
| text-primary on bg / surface-1 / surface-2 / surface-code | 15.55 / 14.62 / 13.45 / 15.31 | pass |
| text-secondary on bg / surface-1 / surface-2 / surface-code | 8.63 / 8.11 / 7.46 / 8.50 | pass |
| text-muted on bg / surface-1 / surface-2 / surface-code | 6.15 / 5.78 / **5.31** / 6.05 | pass (worst case on surface-2) |
| accent (links, `.row-table`, hints) on bg / surface-2 / surface-code | 8.41 / 7.28 / 8.29 | pass |
| fail text on fail-tint `#2a1715` (verdict/chip/cancel) | 6.10 | pass |
| pass text on pass-tint `#122019` | 8.73 | pass |
| warn text on warn-tint `#241b0e` | 9.35 | pass |
| Run button text `#111417` on `#e6e9ec` (hover: on `#fff`) | 15.16 (hover 18.48) | pass |
| Focus outline `#8fc1f7` on bg / surface-1 / surface-2 | 10.05 / 9.45 / 8.69 | pass non-text (≥3.0) |
| Borders `--border #262b31` / `--border-strong #343b42` on bg | 1.33 / 1.67 | **below 3.0 non-text** — decorative on most surfaces, but chip borders (`chip-fail/pass/warn`) rely on the coloured text beside them, which passes, so meaning is not colour-alone. Acceptable, worth knowing. |

Verdict: every text pairing passes AA; the tightest is muted-on-surface-2 at 5.31:1
(used for small 11–12.5 px notes/stats labels — passes, but no margin to darken).

### 3.4 Touch targets < 44 px (measured bounding boxes, CSS height in brackets)

Pass (≥44 px): example cards 235×61, example-library summary 545×44 (exact).

Below 44 px height:

| Element | Measured h | Source |
|---|---|---|
| Top nav links (×5) | 20 px | font-size only, no padding |
| Brand link | 26 px | 26 px SVG mark |
| `.mini-btn` (Import, Reset, Download JSON/Markdown, repro primary) | 28 px | `height: 28px` |
| Top-bar Run / Cancel buttons | 32 px | `height: 32px` |
| `.control select` / `.control input` (seed) | 36 px | CSS height 36 (`src/index.css` control rule) |
| "Search settings" summary | 36 px | `height: 36px` |
| Main Run / Cancel buttons | 40 px | `height: 40px` |
| `.cell-expand` (long cell toggle) | ~16 px (CSS-derived: 11 px font, `padding: 0`) | not measured |
| `.journal-entry` rows | ~36–38 px (CSS-derived: 9 px vertical padding + 12 px text) | not measured |

WCAG 2.5.8 (AA minimum 24 px) is met everywhere; Apple HIG / WCAG AAA 44 px is not.
The most-used small targets are the top-bar Run (32 px) and mini buttons (28 px).
On touch devices the example cards and main run bar are the comfortable paths.

### 3.5 Reduced motion

`@media (prefers-reduced-motion: reduce)` (`src/index.css:305-308`) sets
`transition: none !important` on all elements and `scroll-behavior: auto`.
Coverage is complete for the current stylesheet: there are **no `@keyframes` and no
`animation` properties anywhere in `src/`** (grep: zero hits) — the only motion in the
app is the progress-fill width transition and hover colour transitions, both killed by
the `transition: none` rule. The pulsing custody trace is a colour change only.
Residual risk: CodeMirror internals are out of scope of this rule, but CM6 has no
CSS animations of its own either.

## 4. Deployment checklist

Base path: `vite.config.ts` sets **no `base`**, and `dist/index.html` references
absolute paths (`/assets/index-*.js`, `/favicon.svg`). Canonical/OG URLs are absolute
`https://mksargin.tech/`. Consequence: **deploy at the origin root only.** A subpath
deploy (e.g. `example.com/app/`) breaks every asset and the worker URL. If a subpath
is ever needed, set `base: './'` (or the subpath) in `vite.config.ts` and rebuild —
the worker is bundled relative to `import.meta.url`, so it follows the base.

SPA/fallback: single page, no router, no client-side routes (only in-page `#anchors`).
No SPA fallback is required for the app to work. If the host offers one, scope it to
HTML navigations only — a `.wasm`/`.js`/`.data` request that falls back to
`index.html` will fail loudly instead of 404ing, which is worse for debugging.
Unknown paths can safely 404.

Cache advice per asset type (preview sends `no-cache` on everything — do not ship that):

| Asset | Policy | Why |
|---|---|---|
| `/assets/*` (hashed JS/CSS/WASM/DATA/fonts) | `public, max-age=31536000, immutable` | Vite content hashes; new deploy = new filenames |
| `/` (`index.html`) | `no-cache` (or `max-age=0, must-revalidate`) | must always find the current hashes |
| `/favicon.svg`, `/icons.svg`, `/og-image.svg` | `public, max-age=86400` | unhashed, rarely change |
| `/og-image.png` | `public, max-age=604800` | unhashed, crawler-facing |

Required server/CDN settings:

- MIME: `.wasm → application/wasm` (mandatory for `compileStreaming`; preview already
  does this, most CDNs do too — verify after deploy, don't assume).
- MIME: `.data → application/octet-stream`. Preview sends an empty Content-Type for
  `pglite-*.data`; PGlite fetches it as a buffer so it works today, but an explicit
  type removes sniffing surprises behind CDNs/WAFs.
- Compression: gzip at minimum, brotli preferred — brotli takes the main WASM from
  9.47 MB → 2.67 MB and the main JS from 598 KB → 161 KB. Compress `.wasm`, `.data`,
  `.js`, `.css`, fonts; skip already-compressed `.woff2`/PNG.
- **No COOP/COEP headers needed** (proven in §5). Do not add
  `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy` for this build; COEP
  would only risk breaking same-origin asset loads for zero benefit here.

Example (nginx):

```nginx
server {
    listen 443 ssl http2;
    server_name mksargin.tech;
    root /var/www/mksargin.tech/dist;

    location / {
        try_files $uri $uri/ =404;
        add_header Cache-Control "no-cache";
    }
    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
        types { } default_type application/octet-stream;
        location ~* \.wasm$ { types { } default_type application/wasm; }
    }
    location ~* \.(svg|png)$ {
        expires 7d;
        add_header Cache-Control "public";
    }
    gzip on;
    gzip_types text/javascript text/css application/wasm application/octet-stream;
    # brotli on;  # if module available — preferred for .wasm/.data
}
```

(For Cloudflare Pages/Netlify-style hosts: set the same cache rules via
`_headers`/`cache-control` config and confirm `.wasm` MIME in the dashboard.)

## 5. Browser compatibility risk matrix

Measured environment check inside the running app (preview, no COOP/COEP headers):

```json
{"crossOriginIsolated": false, "hasSAB": false, "hasWithResolvers": true,
 "ua": "HeadlessChrome/159.0.0.0 (Linux)"}
```

The app produced a verified BREAKS verdict in that environment (3.3 s, §1).

| Risk | Evidence | Verdict |
|---|---|---|
| `Promise.withResolvers` missing (Safari < 17.4, older Firefox/Chrome) | `src/engine/client.ts:138-148` feature-detects it and falls back to a hand-rolled deferred (`new Promise` + captured resolve/reject). Only usage in app code. | **Covered.** Fallback present, tested path is the native one; fallback itself is unverified by a run (Chromium 159 has native support) but is plain ES2015. |
| `SharedArrayBuffer` / cross-origin isolation | `grep SharedArrayBuffer` over `node_modules/@electric-sql/pglite/dist/` and over the built `worker-*.js`/`index-*.js`: **zero hits**. Runtime proof: app ran to verdict with `crossOriginIsolated=false` and `SharedArrayBuffer` undefined. | **Not required.** This PGlite configuration runs single-threaded in a module worker (`new Worker(..., {type:'module'})`, `src/engine/client.ts:81`). No COOP/COEP needed in production (§4). Caveat: if a future PGlite upgrade opts into the threaded/SAB build, this conclusion flips — re-check then. |
| Module workers | Worker is `type: 'module'`; supported Safari 15+, all modern Chrome/Firefox. | Low risk. Older Safari (<15, 2021) would fail to boot the engine; no fallback exists. |
| WebAssembly | Core dependency (PGlite). Requires a WASM-capable browser; `application/wasm` MIME needed for the streaming path (§4). | Universal in evergreen browsers; no fallback possible. |
| WebKit / Safari specifics | **Untested.** No Safari or WebKit run was performed for this report; only Chromium (headless 159) was measured. Known unknowns to verify on a real Safari/WebKit pass: module-worker boot + PGlite init time (JIT warm-up differs), `crypto.randomUUID`/seed paths if used, font `unicode-range` subset selection, `color-scheme: dark` form-control rendering, and `<details>`/`<summary>` styling with the marker hidden. | **Open — schedule a Safari + Firefox smoke run before calling compat done.** The `withResolvers` fallback removes the most likely Safari blocker. |
| Firefox | **Untested** in this report (same as above). | Open; expect low risk given no SAB requirement, but PGlite worker/WASM perf and the watchdog timeouts (150 s default deadline) should be sanity-checked once. |

## Summary of release-blocking items

1. ✅ App runs and produces verified verdicts on the production build with **no
   COOP/COEP headers** and no `SharedArrayBuffer` — cross-origin isolation is not a
   deployment requirement.
2. ✅ Cold first verdict ≈ 3.5–4.0 s locally; warm ≈ same (per-run engine init
   dominates). Real-network cold time will be governed by the ~15.8 MB engine payload
   (2.67 MB brotli WASM + 1.86 MB `.data`).
3. ⚠️ Deploy at origin root with `immutable` caching for hashed `/assets/`, explicit
   `application/wasm` and `application/octet-stream` (`.data`) MIME types, and
   brotli/gzip — preview's `no-cache` + empty `.data` type must not carry over.
4. ⚠️ A11y: all text contrast passes AA (tightest 5.31:1); fix the keyboard-unreachable
   "Import .sql" label controls and consider raising the 28–40 px targets if touch is
   a primary audience.
5. ⚠️ Compat sign-off is Chromium-only today; Safari/WebKit and Firefox runs remain
   open items (the `Promise.withResolvers` fallback is in place for older Safari).
