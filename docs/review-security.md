# Security Review — MigrationWitness (`mksargin.tech`), round 2

Date: 2026-12-13 · Prior audit: `docs/audit-security.md` (F1–F11 verified in code, claims not trusted)
Scope re-read in full: `src/engine/client.ts`, `src/engine/worker.ts`, `src/engine/engine.ts`,
`src/App.tsx`, `src/components/Results.tsx`, plus spot checks `src/components/CodeEditor.tsx`,
`src/engine/types.ts`, `index.html`, `public/` listing, and `grep` sweeps over `src/`.

Threat model unchanged from the prior audit: no server, no accounts. Attacker = untrusted SQL
pasted into the tab + the user's own browser resources. Impact classes: tab/worker availability,
memory exhaustion, silent hangs, misleading verdicts. Severity is rated for that context.

Cheap adversarial probes were run in Node (results inline as T1–T6 under "New findings");
the engine itself was not re-run end-to-end in a browser for this review.

## Verdict table — F1–F11

| # | Prior finding | Verdict | Evidence in current code |
|---|---------------|---------|--------------------------|
| F1 | No overall deadline, no per-statement timeout | **Mostly fixed** (residual gaps → N1) | Main-thread watchdog: `client.ts:146-163` terminates the worker at `deadlineMs + 20_000` and resolves a structured `timeout` result (was: hang forever). Engine deadline checked between candidates and in the minimize loop (`engine.ts:183,430,491`). Per-statement `SET statement_timeout = '10000'` armed per trial (`engine.ts:305`). Gaps: schema exec and `verifyFresh` are untimed (N1). |
| F2 | No input-size limit (5 MB paste unbounded) | **Partially fixed** | Engine cap exists: `MAX_INPUT_CHARS = 200_000` (`engine.ts:16`), rejects before any `dbFactory()` call with `unsupported` (`engine.ts:193-199`). But nothing enforces it before the expensive path: editor accepts unbounded docs and `toString()`s per keystroke (`CodeEditor.tsx:82-85`), `client.run` posts the full strings via `postMessage` (`client.ts:165`) *before* the worker-side cap runs, and file import loads the whole file then slices (N2). A 50 MB paste still clones 50 MB across the worker boundary and churns the main thread before being rejected. |
| F3 | DB instance leaked when schema `exec` fails / startup times out | **Fixed** (one residual) | Probe path now closes on schema-exec failure (`engine.ts:212-218`: `if (db) await db.close()…`). Generator-throw path closes too (`engine.ts:407-409`). Factory closes on startup timeout (`worker.ts:62-68`). Residual: `close()` is awaited without a timeout in `worker.ts:66` / `closeDb()` (`engine.ts:225-228`) — a hanging close still hangs that path until the client watchdog kills the worker. Low. |
| F4 | `onerror` keeps dead worker; next run hangs forever; no `onmessageerror` | **Fixed** for the pending case (residual → N5) | `onerror` (`client.ts:106-113`) and `onmessageerror` (`client.ts:97-105`) now terminate + null the worker, settle (clear watchdog), and reject the pending promise. Next run spawns fresh via `ensureWorker()`. Residual: both handlers only act `if (p)` — an idle-worker crash with no pending run leaves the zombie registered until the watchdog catches the *next* run (N5). |
| F5 | `Promise.withResolvers` with no fallback (Safari < 17.4 crash) | **Fixed** | Feature-detected manual deferred fallback (`client.ts:132-143`). No `Promise.withResolvers` dependency remains on the required path. |
| F6 | `dispose()` not terminal, ref not nulled/captured | **Unresolved** | Identical to the audit: `App.tsx:130-131` still `clientRef.current = new AnalysisClient(); return () => clientRef.current?.dispose()` — no captured instance, no `clientRef.current = null`. `AnalysisClient` has no `disposed` flag (`client.ts:192-196`); `run()` after `dispose()` respawns via `ensureWorker()` (`client.ts:129-130`). Still safe today only because spawn is lazy. |
| F7 | `cancel()` eagerly respawns while old worker may still be dying | **Unresolved** (also in watchdog path) | `cancel()` → `cancelPending(true)` → `ensureWorker()` (`client.ts:175,189`). The watchdog now does the same eager respawn (`client.ts:152`). Double-WASM-footprint window on cancel/timeout remains; the lazy spawn in `run()` would make this unnecessary. |
| F8 | `postMessage` throw leaks pending promise forever | **Unresolved, now bounded** | `worker.postMessage(…)` is still unguarded (`client.ts:165`). Improvement is incidental: the watchdog (`client.ts:146-163`) eventually resolves the leaked pending as `timeout` after `deadlineMs + 20s` instead of forever. The synchronous throw still loses the real error. Wrap in `try/catch`, settle, reject. |
| F9 | Clipboard failure silent; fragile iOS fallback | **Unresolved** | `copyText` (`Results.tsx:22-42`) fallback still does only `ta.select()` — no `readOnly`, `focus()`, or `setSelectionRange`. Callers still treat `false` as silence (`Results.tsx:73-76, 380-383`): no "copy failed" feedback. Fix recipe in prior audit §5/F9 still applies verbatim. |
| F10 | Privacy claims hold (pass) | **Still passing** | Re-grepped: only `fetch(` calls in `src/` are the same-origin WASM/data assets (`worker.ts:27,34`); zero `localStorage/sessionStorage/indexedDB/WebSocket/EventSource/sendBeacon`, no analytics strings (sole hit is UI copy "no analytics on your SQL", `App.tsx:566`), no `import.meta.env`. Journal is memory-only (`App.tsx:199,221`, capped — see N7). |
| F11 | WASM MIME mitigation correct (pass) | **Still passing** | `WebAssembly.compile(await res.arrayBuffer())` (`worker.ts:27-31`), no `instantiateStreaming` anywhere in `src/`. Startup `withTimeout` 60 s retained (`worker.ts:62`). |

Summary: 2 fixed outright (F3, F5), 2 fixed with residuals (F1, F4), 1 partial (F2),
4 unresolved (F6, F7, F8-bounded, F9), 2 passes re-confirmed (F10, F11).

## New findings

### N1 — `statement_timeout` does not cover schema exec or fresh verification (Medium-Low)

The 10 s per-statement bound is armed only inside `runOn` (`engine.ts:305`), i.e. around
trial inserts + migration. Three exec sites run with the session default (`statement_timeout = 0`):

- Probe schema: `db.exec(req.schemaSql)` (`engine.ts:212`) — a schema containing
  `SELECT pg_sleep(3600);` (or a slow `CREATE INDEX` over generated series) hangs here.
- Fresh-mode trials: `fresh.exec(req.schemaSql)` before `runOn` arms the timeout (`engine.ts:329`).
- `verifyFresh`: both databases exec schema/statements/migration with no timeout armed
  (`engine.ts:355-373`). A candidate that passed trials can stall verification; the engine
  deadline check at `engine.ts:491` only *breaks the minimize loop*, then verification runs
  unbounded past the deadline.

Backstop is the client watchdog at `deadlineMs + 20s` (UI minimum deadline 60 s → worst case
~80 s instead of 10 s). Also note the arm itself is fail-open: `SET … .catch(() => undefined)`
(`engine.ts:305`) proceeds unbounded if the SET fails. And as the prior audit predicted,
`statement_timeout` does not interrupt pure PL/pgSQL loops — watchdog remains the real backstop.

Fix: arm the timeout in the `factory` right after `waitReady` (`worker.ts`) *and* re-arm at the
top of `verifyFresh` and before the probe schema exec; treat SET failure as a hard error.
Better single point: arm it in a wrapper around `exec` in the factory adapter so no call site
can forget.

### N2 — File import: silent truncation + whole file loaded into memory first (Low-Medium, UX-integrity)

`importSql` (`App.tsx:255-266`) does `file.text()` on the **entire** file, then
`setter(text.slice(0, 200_000))` with no warning. Problems, verified by probe T1:

- Silent data loss: a 5 MB `.sql` import becomes a 200 k-char *prefix* that passes the engine
  cap (`engine.ts:193`) and analyzes as if it were the whole schema — mid-statement cuts
  produce confusing PG errors far from the real cause. The user is never told truncation happened.
- Char-boundary slice can split a surrogate pair (T1: slice ended on a lone high surrogate),
  corrupting the tail character.
- Memory: a multi-GB file is fully materialized by `file.text()` before the slice; the
  `accept=".sql,text/plain"` attribute (`App.tsx:385,405`) is a hint, not enforcement.
- No `.catch` on `file.text()` — a read failure is a silent no-op (plus unhandled rejection).

Fix: reject (don't slice) over-limit files with a visible message, or slice + explicit
"truncated to 200,000 chars" notice; check `file.size` before reading; add `.catch`.

### N3 — `deadlineMs` / `budget` / `seed` unvalidated at the API boundary (Low)

UI constrains these (selects at `App.tsx:12-18`), but `AnalysisClient.run` / `analyze` accept
any number (`types.ts:61-66`). Probes T2/T5:

- `deadlineMs = NaN` → engine `timedOut()` never true (`x > NaN` is false); client
  `setTimeout(NaN + 20000)` fires ~immediately in browsers → instant false `timeout` verdict.
- `deadlineMs = Infinity` or `> 2^31-1` → `setTimeout` overflow clamps to ~1 ms (browser warning)
  → same false timeout; engine deadline simultaneously never fires. A huge-but-finite deadline
  (e.g. `10^12`) makes the watchdog effectively absent (clamped to 1 ms is the *other* failure).
- `budget = NaN` → clamp `Math.min(Math.max(NaN,1),200)` is `NaN` (T5); `stats.attempted >= NaN`
  is always false, so the loop bound silently degrades to `candidates.length` only. `budget = 1e9`
  clamps fine to 200.
- Negative `deadlineMs` → immediate timeout in both layers (arguably correct, but accidental).

Fix: sanitize once in `client.run` (and defensively in `analyze`): finite deadline clamped to
e.g. `[5_000, 600_000]`, budget via `Number.isFinite` guard before clamping.

### N4 — Markdown export is injectable via user SQL (Low, report integrity only)

Filenames are **safe** — all three downloads use fixed literals, no user input
(`Results.tsx:213,260,388`: `migrationwitness-result.json` / `-report.md` / `-reproduction.sql`).
Confirmed pass on filename injection. But the *content* of the Markdown report interpolates
title, summary, error text, counterexample values, reproduction SQL and both inputs verbatim
(`Results.tsx:217-260`). Probe T4: SQL containing <code>```</code> breaks out of the fenced
blocks and injects arbitrary Markdown structure/headings into the downloaded report; table
cells escape only `|` (`Results.tsx` export row rendering) — a newline in a cell value breaks
the table row. Impact is limited to a downloaded `.md` file (no in-browser execution; JSON
export via `JSON.stringify` is safe) — but a report whose structure can be reshaped by the
evidence itself undermines its purpose. Fix: fence with a longer/escaped fence
(e.g. ```` ```` ```` or ```sql with backtick-run length > max run in content), strip newlines
in table cells.

Minor related nit: `download()` revokes the object URL synchronously after `a.click()`
(`Results.tsx:44-53`); some engines (older Safari) occasionally cancel the download.
`requestAnimationFrame`/delayed revoke is the safer pattern.

### N5 — Worker error handlers are pending-only and worker-identity-blind (Low)

`w.onerror` / `w.onmessageerror` (`client.ts:97-113`) guard on `this.pending` but reference
`this.worker` / `this.pending`, not the closure's own `w` (contrast `onmessage`, which checks
`msg.id` at `client.ts:85-88`). Two residuals:

1. Idle crash gap: if the worker dies *between* runs (no pending), the dead worker stays
   registered; the next `run()` posts to it and hangs until the watchdog fires
   (`deadlineMs + 20s`), which then respawns. Recovery is bounded but slow.
2. Stale-handler race: a late error event from a worker being terminated could terminate the
   *new* worker and reject the *new* pending run, since identity isn't checked.

Fix: capture the worker instance is the closure (`w`), in handlers check `this.worker === w`
before terminating/rejecting, and clean up/null the worker even when there is no pending run.

### N6 — Progress flood: no watchdog bypass found; client has no rate limit (Info)

Checked specifically: the watchdog timer is created once per run (`client.ts:146`) and the
progress handler (`client.ts:87-88`) never clears or rearms it — flooding progress messages
**cannot** defer the hard terminate. Engine-side progress is also inherently bounded:
callsites are init/schema/empty/generating once each, `testing` once per candidate
(budget clamped ≤ 200, `engine.ts:437`), reducing/verify once, plus one `done` in `finish`
(`engine.ts:179`). User SQL has no path to emit progress events. Residual (Info): `client`
applies no rate limit, so a hypothetical buggy/compromised worker could churn React state
(`setProgress` + `setTicks(prev => [...prev.slice(-60), …])`, `App.tsx:192-194`) — bounded
array, timer still interleaves between tasks. Not exploitable via SQL today.

### N7 — Journal memory: bounded, but the bound is large (Info-Low)

Growth is capped: journal sliced to 20 entries on both paths (`App.tsx:199,221`), ticks to 60
(`App.tsx:194`), `runSeqRef`/`catalogRef` are plain counters (safe to 2^53 — non-issue),
`expanded` cell set is per-result. But each entry retains the full snapshot (2 × ≤200 k chars)
*plus* the result, whose `reproductionSql` embeds both inputs again plus statements
(`engine.ts` counterexample assembly). Probe T3 worst case ≈ 0.8 M chars/entry × 20 ≈ 16 M
chars ≈ 30 MiB UTF-16. Bounded and session-only, but on low-memory mobile this is the largest
retained structure in the app. Optional trim: store `reproductionSql` lazily or dedupe inputs.

### N8 — OG/meta: correct (Info pass, one nit)

`index.html:10-20`: canonical `https://mksargin.tech/`, `og:image` and `twitter:image` are
absolute URLs and `public/og-image.png` exists (84 KB); `og:title/description/url/type`,
`twitter:card=summary_large_image`, viewport and title all present and consistent. No
user input flows into meta. Nit only: no `og:image:type/width/height/alt` — some crawlers
render a smaller card; not a security issue.

### N9 — XSS surface re-checked: clean (Info pass)

`grep` for `dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|eval(|new Function|document.write|__html`
over `src/`: **zero hits**. All user SQL, error text, counterexample values render as React
text nodes (e.g. reproduction SQL in `<pre>` at `Results.tsx:390`, error `<pre>` at
`Results.tsx:83`). CodeMirror receives the doc as text via its state API (`CodeEditor.tsx:70-88`),
not HTML. No change from the prior audit; keep the P-3-style regression grep in CI.

### N10 — Worker accepts concurrent runs (Info, defense in depth)

`worker.ts:92` `self.onmessage = async …` still has no busy guard: two `analyze` messages
would interleave. Unreachable from the current client (new `run()` terminates the old worker,
`client.ts:129`), so this is API-hardening only. One-line guard (`if (busy) post error`)
whenever the worker protocol next changes.

## Adversarial probe log (Node, this review)

```text
T1 import slice: 200_000-char slice of "a"×199999 + "😀" + tail
   → ends on lone surrogate: true; 91 chars silently lost; result passes engine ≤200k cap
T2 deadline sanitization: Infinity/NaN/>2^31 → setTimeout overflow/clamp (both layers disagree);
   engine timedOut(): NaN→false, Infinity→false, negative→immediate
T3 journal bound: ~800k chars/entry worst case × 20 ≈ 16M chars ≈ 30 MiB UTF-16
T4 markdown export: "```" in SQL breaks fenced blocks (injected heading lands outside fence);
   table cells escape "|" only, newline breaks rows
T5 budget clamp: 1e9→200 ✓; NaN→NaN (loop guard "attempted >= NaN" always false)
T6 download filenames: fixed literals only (Results.tsx:213,260,388) — no injection path ✓
```

## Suggested fix order (new + residual only)

1. **N1** — arm `statement_timeout` in the factory adapter `exec` wrapper (covers probe schema,
   fresh trials, `verifyFresh` by construction); fail hard if the SET fails.
2. **N2** — import: `file.size` pre-check, reject-or-warn instead of silent slice, `.catch` feedback.
3. **F6+F7+F8+N5** — one client.ts/App.tsx hygiene pass: `disposed` flag, captured-instance
   cleanup in `App.tsx:130-131`, lazy spawn on cancel/watchdog, guarded `postMessage`,
   identity-checked error handlers that also clean up idle-dead workers.
4. **N3** — sanitize `deadlineMs`/`budget`/`seed` once in `client.run`.
5. **F9** — clipboard `readOnly/focus/setSelectionRange` + visible failure label.
6. **N4** — fence-length-safe Markdown export; delayed `revokeObjectURL`.
7. Optional: N7 journal trim, N10 worker busy guard, N8 `og:image` dimensions.
