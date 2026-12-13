# Security & Robustness Audit — MigrationWitness (`mksargin.tech`)

Date: 2026-12-13 · Scope: `src/engine/client.ts`, `src/engine/worker.ts`,
`src/engine/engine.ts`, `src/App.tsx`, `vite.config.ts` (+ spot checks:
`src/components/CodeEditor.tsx`, `src/components/Results.tsx`, `src/index.css`,
`src/main.tsx`, `src/engine/types.ts`, `tests/e2e.spec.ts`,
`playwright.config.ts`).

Method: full read of the five target files, then `grep` for
`fetch(/XMLHttpRequest/localStorage/sessionStorage/indexedDB/sendBeacon/
WebSocket/EventSource`, `clipboard/execCommand/Promise.withResolvers/
AbortSignal/statement_timeout`, and
`dangerouslySetInnerHTML/innerHTML/eval/import.meta.env/analytics`.

Threat model (read this before the severities): there is no server, no
account, no multi-tenancy. The "attacker" is untrusted SQL pasted into the
tab (e.g. copied from a blog post, issue, or LLM output) plus the user's own
browser resources. So the realistic impact classes are **tab/worker
availability, memory exhaustion, and silent hangs** — not data exfiltration
or host compromise. PGlite runs real PostgreSQL compiled to WASM with no
network/filesystem bridge to the host page; executing hostile SQL inside it
cannot reach origin data beyond what the page already holds. Severity below
is rated for this single-user, local-only context.

## Findings summary

| # | Severity | Finding | Location |
|---|----------|---------|----------|
| F1 | **High** | No overall deadline and no per-statement timeout — one statement can hang the worker forever | `client.ts` (whole file), `worker.ts:52-58` (only timeout is startup), `engine.ts` (no `statement_timeout`) |
| F2 | **High** | No input-size limit on schema/migration SQL (5 MB paste flows unbounded through editor → `postMessage` → PGlite → per-trial re-exec) | `App.tsx` `setSchema/setMigration`, `CodeEditor.tsx`, `engine.ts:62-69` (empty-check only) |
| F3 | Medium | DB instance leaked when schema `exec` fails, and when the 60 s startup race times out | `engine.ts:88-97`, `worker.ts:70,72-74` |
| F4 | Medium | `onerror` leaves a dead worker registered; next run reuses it and hangs forever. No `onmessageerror`, no watchdog | `client.ts:42-49` |
| F5 | Medium | `Promise.withResolvers` with no fallback — hard crash on Safari < 17.4 / older engines, misreported as a worker error | `client.ts:63` |
| F6 | Low | `dispose()` is not terminal and doesn't null the ref; StrictMode double-mount is safe today only because spawn is lazy | `App.tsx:37-40`, `client.ts:93-97` |
| F7 | Low | `cancel()` eagerly respawns a worker while the old one may still be dying (brief double WASM footprint) | `client.ts:86-88` |
| F8 | Low | `postMessage` throw (or any synchronous throw after `pending` is set) leaks the pending promise forever | `client.ts:61-68` |
| F9 | Low | Clipboard failure is silent (no user feedback when both paths fail); iOS `execCommand` path is fragile | `Results.tsx:31-53` |
| F10 | Info (pass) | Privacy claims hold at the code level: only same-origin WASM/data fetches, zero storage, zero analytics | `worker.ts:26-38`, grep evidence §4 |
| F11 | Info (pass) | WASM MIME-type risk is correctly mitigated (`arrayBuffer()` + `WebAssembly.compile`, no streaming compile) | `worker.ts:26-31` |
| F12 | Medium/Low | A11y/mobile nits: `role="status"` elapsed timer re-announces every 100 ms; CodeMirror focus outline removed; mobile nav links unreachable | `App.tsx:247`, `CodeEditor.tsx:36`, `index.css:297` |

---

## 1. Worker lifecycle

### 1.1 Pending promise on terminate — handled, with one asymmetry

`client.ts:73-84` (`cancelPending`) is the only termination path, and it is
correct on the happy path: it nulls `this.pending` **before** calling
`worker.terminate()`, then resolves the pending promise with an
`interrupted` `AnalysisResult` (resolve, not reject — so `App.tsx`'s
`await client.run(...)` settles normally and no unhandled rejection can
occur). Stale messages from a dying worker are doubly guarded: the
terminated worker cannot post, and `onmessage` drops anything whose
`msg.id !== pending.id` (`client.ts:27`).

Asymmetry: the promise resolves **synchronously**, before the browser has
confirmed the old worker actually died. On `cancel()` (`restart=true`,
`client.ts:86-88`) a fresh worker is spawned immediately (F7). On a
subsequent `run()`, `cancelPending(false)` resolves run #1 as interrupted,
then `ensureWorker()` spawns — correct, but the old caller in `App.tsx`
(`run`, lines 57-86) will still execute its `setResult(interrupted)` +
`finally { setStatus('done') }` continuation. With the UI guard
(`status === 'running'` early-return, `App.tsx:60`) a manual
cancel→Run click sequence is safe in practice (the button only reappears
after `status` flips to `done`), but the *client API* itself allows
run/cancel/run interleavings where an older continuation writes state
after a newer run started. Any future caller must treat the interrupted
resolution as "superseded" and check a token before touching UI state.

### 1.2 `onerror` paths — the dead-worker trap (F4)

`client.ts:42-49`:

```ts
w.onerror = (ev) => {
  const p = this.pending;
  if (p) {
    this.pending = null;
    p.reject(new Error(ev.message || 'Analysis worker failed.'));
  }
};
```

Two defects:

1. **The broken worker is kept.** `this.worker` is neither terminated nor
   nulled. The next `run()` calls `ensureWorker()`, which returns the same
   dead/zombie worker, posts a message nobody will ever answer, and the new
   promise hangs forever (there is no watchdog — F1). A worker that throws
   during module evaluation (bad deploy, WASM compile failure in some
   engines, OOM-kill surfacing as `error` with empty message) bricks all
   subsequent runs until page reload — exactly the recovery scenario a
   worker exists to provide.
2. **No `onmessageerror` handler.** A non-cloneable response (not reachable
   today — results are plain data) would fire `messageerror`, not
   `error`, and the pending promise would hang.

Also note `ev.message` is empty for many worker crashes (OOM, abort), so
the fallback string is usually what users see — acceptable, but it means
real crash reasons are lost. Log `ev` to console in the handler for
diagnosability.

### 1.3 Synchronous-throw pending leak (F8)

In `run()` (`client.ts:61-68`), `this.pending` is assigned **before**
`worker.postMessage(...)`. If `postMessage` throws (quota/clone errors on
huge payloads in some engines), the promise returned to the caller never
settles and `pending` blocks nothing yet leaks until the next `run()`
silently cancels it. Wrap the post in `try/catch`, clear `pending`, reject.

### 1.4 StrictMode double-mount & dispose races (F6)

`src/main.tsx` wraps `<App/>` in `<StrictMode>`. `App.tsx:37-40`:

```tsx
useEffect(() => {
  clientRef.current = new AnalysisClient();
  return () => clientRef.current?.dispose();
}, []);
```

Why it works today: `AnalysisClient` spawns its worker **lazily** (first
`run()`), so the dev double-mount (mount → dispose → mount) creates two
idle clients, disposes the first (no worker, no pending — a no-op), and
keeps the second. No worker/DB leak in dev or prod.

Latent defects, in order of bite:

- The cleanup closure reads `clientRef.current` **at cleanup time**, not the
  instance it created. It also never sets `clientRef.current = null`. If
  mount order ever changes (e.g. a second effect creates the client), the
  cleanup could dispose the *live* client and orphan the dead one.
  Fix: capture the instance: `const client = new AnalysisClient();
  clientRef.current = client; return () => { if (clientRef.current ===
  client) clientRef.current = null; client.dispose(); };`
- `dispose()` (`client.ts:93-97`) is not terminal: `run()` after `dispose()`
  happily respawns (`ensureWorker` recreates). After unmount that is
  masked by React ignoring setState on unmounted trees, but a disposed
  client resurrecting silently makes lifecycle bugs undebuggable. Add a
  `disposed` flag; `run()` after dispose rejects immediately.
- `dispose()` during a pending run resolves it as `interrupted`
  (`cancelPending(false)`), so an unmounting `App` still runs its
  continuation (`setResult`, `finally setStatus`). Harmless in React 19
  (no-op), wasteful only.

### 1.5 DB instances leaked when the factory succeeds but schema exec fails (F3)

Traced every `dbFactory()` / `db.exec()` path in `engine.ts`:

| Path | `close()` called? |
|------|-------------------|
| **`db = await dbFactory(); await db.exec(schemaSql)` fails at `exec`** (`engine.ts:88-97`) — invalid user schema, the *most common* failure | **No. Leaked.** The `catch` returns `invalid-schema` with `db` still open. |
| `introspect(db)` throws (`engine.ts:103-108`) | Yes |
| Zero tables found (`engine.ts:109-114`) | Yes |
| Empty-DB migration fails → early return (`engine.ts:194-204`) | Yes |
| Candidate loop: `signal.aborted` (`engine.ts:221-227`) | Yes |
| Candidate loop: `trial()` throws (`engine.ts:233-240`) | Yes |
| No counterexample (`engine.ts:248-257`) | Yes |
| Counterexample found, after minimize loop (`engine.ts:277` area, `await db.close()`) | Yes |
| Minimize loop `trial()` throws → `break` (`engine.ts:270-273`) → falls through to close | Yes |
| Fresh-DB trials (`freshMode`): `finally { await fresh.close() }` (`engine.ts:144-146`) | Yes, incl. schema-exec failure inside the `try` |
| **`generator.generate(hints)` throws** (`engine.ts:210-211`) — no `try` around it | **No. Leaked** (propagates to worker `catch`, posts `error`, probe DB stays open) |
| Factory `waitReady` 60 s timeout (`worker.ts:72`) — see §1.6 | **No. Leaked inside the factory** |
| Worker terminated mid-run (Cancel) | Moot — whole worker context is destroyed by the browser |

Consequence of the main leak: the **same worker is reused** across runs
(only Cancel respawns). Every invalid-schema run strands one live PGlite
instance in that worker — WASM memory + its in-memory FS — until the user
happens to press Cancel or reload. Repeated invalid runs (a user debugging
a broken schema by pressing Run repeatedly) accumulate instances
linearly. Not a crash, but unbounded growth on the most common error path.
Fresh-mode trials don't leak this way (their `finally` covers it), which
proves the pattern was known — the probe-DB path just missed it.

Also: `await db.close().catch(() => undefined)` guards rejection but not a
**hanging** `close()` — a stuck close blocks `finish()` forever (no timeout
anywhere, F1). Wrap closes in the same `withTimeout` used for startup.

### 1.6 The 60 s startup race leaks the DB it timed out on (F3, factory side)

`worker.ts:50-58` `withTimeout` is `Promise.race`. When the 60 s timer wins
(l.72: `await withTimeout(db.waitReady, 60_000, 'PostgreSQL startup')`):

- the race rejects, `factory` throws, the `DbAdapter` wrapper is never
  built, and the local `db` reference is dropped **without `db.close()`**;
- `db.waitReady` keeps running in the background (race cannot cancel it —
  PGlite exposes no abort), consuming CPU/memory in a worker that the
  client believes is idle, and possibly completing later as a zombie
  instance;
- the underlying rejection is *not* unhandled (`Promise.race` subscribes),
  so this is a resource leak, not a crash.

Fix recipe in §5 (F3): `try { await withTimeout(...) } catch (e) { await
db.close().catch(()=>undefined); throw e; }`, and ideally close-on-timeout
fire-and-forget even if `close()` itself needs a timeout guard.

### 1.7 Worker-side concurrency (defense in depth, Low)

`worker.ts:81-96`: `self.onmessage = async (...)`. The worker accepts
concurrent `analyze` messages — two in flight would interleave on the
module-level `assetsPromise` (safe, it's a shared promise) and run two
`analyze()` calls against separate PGlite instances concurrently. The
client never does this (new `run()` terminates the old worker), so this is
unreachable from the UI. A one-line in-flight guard in the worker ("if
busy, post `error: busy`") makes the worker robust to future clients.

### 1.8 Pre-existing good news

- `loadAssets()` (`worker.ts:24-47`) resets `assetsPromise = null` on
  failure, so a transient WASM/data fetch failure is retryable on the next
  run without reload. Correct.
- AbortSignal plumbing exists in `engine.ts` (param l.139, checked per
  candidate l.221) but **the worker never passes one** (`worker.ts:85-87`
  calls `analyze(req, factory, onProgress)`), and even if it did, the check
  only runs *between* candidates — it cannot interrupt a stuck statement.
  It is dead code in production; termination is the real cancel mechanism
  (see §2.3).

---

## 2. Resource bounds

### 2.1 No input size limit (F2)

Nothing caps `schemaSql`/`migrationSql` length at any layer:

- `CodeEditor` accepts an unbounded doc; its `updateListener` calls
  `update.state.doc.toString()` on **every keystroke** (`CodeEditor.tsx:85-89`)
  — O(doc) per key, so a 5 MB paste makes typing progressively janky on the
  main thread before analysis even starts.
- `App.tsx` stores both strings verbatim; `run()` forwards them.
- `client.ts` posts them (structured-clone copy #1).
- `engine.ts:62-69` checks only `.trim()` emptiness.
- In-worker: `db.exec(req.schemaSql)` parses the whole blob (copy #2), and
  in `freshMode` the **full schema is re-executed for every trial**
  (`engine.ts:137`, up to the 200-candidate budget cap) — a 5 MB schema ×
  200 trials is a self-inflicted CPU denial-of-service on easy mode.
- The result echoes `req.schemaSql` + `req.migrationSql` back into
  `reproductionSql` (`engine.ts` counterexample assembly), so a huge input
  also produces a huge result object held in React state.

What's bounded already: `budget` is clamped 1–200 (`engine.ts:41`), the UI
select offers ≤160 (`App.tsx:12`), candidate count is finite, stats strings
are small. The unbounded axis is **bytes per statement**, which budget
does not constrain: one statement can be `SELECT count(*) FROM
generate_series(1, 10**12)`.

### 2.2 No overall deadline; only startup has a timeout (F1)

- Client: no timer at all. A run that never replies keeps
  `status === 'running'`, the elapsed clock ticking (`App.tsx:42-46`,
  100 ms interval), forever. The user *can* press Cancel (§2.3), but a
  user who walks away (or whose screen-reader/driver waits on
  `role="status"`) waits forever.
- Worker: the only `withTimeout` is PGlite startup, 60 s (`worker.ts:72`).
  `analyze` itself, each `db.exec`, each `trial`, each `close` — untimed.
- Engine: no `SET statement_timeout`, no per-trial deadline, no wall-clock
  budget. `budget` bounds *count*, not *time*.

Concrete hang payloads that all survive today (schema or migration slot):

```sql
-- unbounded series materialized by count/aggregate
SELECT count(*) FROM generate_series(1, 1000000000000);

-- infinite recursive CTE (never reaches its 1000000 in practice is not the
-- point; drop the WHERE and it never terminates)
WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r)
SELECT count(*) FROM r;

-- sleep-based: subject to nothing today
SELECT pg_sleep(3600);

-- PL/pgSQL busy loop in a DO block / function called by the migration
DO $$ BEGIN LOOP END LOOP; END $$;
```

Each hangs **inside one `db.exec`**, i.e. below every cooperative check the
engine has (the `signal.aborted` check runs between candidates only).

### 2.3 Does the current Cancel actually work? — Yes, mechanically

Verified by reading `client.ts`: Cancel → `cancelPending(true)` →
`this.worker.terminate()` (`client.ts:77-79`) → pending resolves
`interrupted` immediately → fresh worker spawned. `Worker.terminate()` is
a browser-level kill of the worker thread/agent; it does **not** need
cooperation from stuck WASM, and an infinite synchronous loop inside a
worker does not block the main thread's ability to call it. This is the
one reliable way out of F1/F2 hangs, and it is wired to the UI Cancel
button (`App.tsx:203-207`, rendered whenever `status === 'running'`).

Caveats, in decreasing importance:

1. **No automatic trigger.** Termination only happens if the human clicks
   Cancel. There is no watchdog that turns "hung for 2 minutes" into
   "timed out" by itself (F1). The `timeout` outcome already exists in
   `types.ts` (`Outcome` union) and `Results.tsx` already renders a
   NOT VERIFIED chip for it — the plumbing for a timeout verdict is
   half-built and unused by client/engine.
2. **Respawn-before-death (F7).** The new worker starts while the browser
   reaps the old one; two PGlite WASM contexts (each tens of MB) can
   coexist briefly. On low-memory mobile this is the most likely moment
   for an OOM kill of the *new* worker — which then hits the F4 trap.
3. **Termination confirmation is assumed.** If a given engine is slow to
   honor `terminate()` for a spinning worker (historically WebKit has been
   the flakiest here), the client has already resolved and moved on; the
   zombie may linger until the browser gets around to it. Nothing to do
   in app code except not spawn eagerly (F7 fix) and keep the watchdog
   (F1 fix) as the trigger.
4. `statement_timeout` (fix §5/F1) would let PostgreSQL itself interrupt
   most hangs *inside* the worker, preserving the worker and its compiled
   WASM assets for the next run — strictly better than terminate-every-
   hang when it works, with terminate retained as the backstop for
   statements that don't poll interrupts.

---

## 3. Browser compatibility

### 3.1 `Promise.withResolvers` — Safari 17.4+ only, no fallback (F5)

`client.ts:63` is the sole use. Baseline availability:
Chrome/Edge 119 (Nov 2023), Firefox 129 (Jul 2024), **Safari 17.4
(Mar 2024)**. On anything older the call throws
`TypeError: Promise.withResolvers is not a function` *synchronously* inside
`client.run()`. `App.tsx` catches it (the `await` is inside `try`) and
renders "Analysis worker failed … worker reported an error:
Promise.withResolvers is not a function" — a misleading message that sends
the user to "reload the page" for a permanent condition. On iOS, where
Safari updates ride OS updates, < 17.4 is a large installed base.
`vite.config.ts` sets no `build.target` and no browserslist exists in
`package.json`, and Vite/esbuild do not polyfill runtime APIs anyway —
transpilation will not save this.

Fix (§5): a 6-line manual deferred is trivial and removes the dependency
entirely; prefer that over a global polyfill.

### 3.2 WASM MIME reliance — correctly mitigated (F11, pass)

`worker.ts:26-31` fetches each `.wasm` URL and compiles from
`await res.arrayBuffer()` via `WebAssembly.compile` — **not**
`WebAssembly.instantiateStreaming`, which is the API that demands
`application/wasm`. The `.data` bundle is fetched as a `Blob` (l.34-37).
A static host serving `.wasm` as `application/octet-stream` (or
`vite preview`'s defaults) therefore works; the comment at `worker.ts:2-8`
documents exactly why the `?init` path was avoided. Verified: no
`instantiateStreaming` anywhere in `src/`.

Residual compat notes (not defects in current code):

- Full-buffer compile trades streaming startup latency for MIME immunity:
  the worker downloads + compiles both modules before first run. Acceptable
  (off main thread), but first-run time on slow connections is what the
  60 s startup timeout in F3 is really budgeting for.
- No `crossOriginIsolated`/COOP-COEP requirement: PGlite here uses no
  `SharedArrayBuffer`, so no special host headers are needed. Good — a
  COOP/COEP-trying host config would *break* nothing but gain nothing.
- If the deployment host ever adds a strict CSP, WASM compilation needs
  `'wasm-unsafe-eval'` in `script-src` (Chrome). There is currently no CSP
  in `index.html` or `vite.config.ts`; note it in the deploy checklist,
  don't add a blanket CSP for a static page without testing asset hashes.
- `new Worker(..., { type: 'module' })` (`client.ts:21-23`): Safari 15+,
  all evergreen browsers. Self-hosted hashed worker chunk via `new URL`
  is the Vite-standard pattern. Fine.
- No WebAssembly feature check: on a browser without WASM (ancient, or
  JIT-disabled enterprise policy) `WebAssembly.compile` throws inside the
  worker → `error` post → App's generic "worker failed" result. A
  `typeof WebAssembly === 'undefined'` preflight in `App` with an honest
  message is a 3-line improvement (§5/F5 companion).

### 3.3 Clipboard (F9)

`Results.tsx:31-53` `copyText`: tries `navigator.clipboard.writeText`
first; on *any* throw (no `navigator.clipboard` on insecure origins,
permission denial, missing secure context) falls back to a temp
`<textarea>` + `document.execCommand('copy')`. Correct layering, and the
fallback covers pre-Clipboard-API engines. defects are minor:

- If both fail, callers silently do nothing (`if (await copyText(...))`
  gates the "Copied" label, `Results.tsx:69-74,235-240`) — no feedback, no
  fallback to "select this text manually". Low; add a `Copy failed —
  select manually` state.
- The textarea is `position:fixed; opacity:0` but not `readOnly` and never
  focused/`setSelectionRange`d: iOS Safari historically requires a
  real selection (and may scroll to the element). Add
  `ta.readOnly = true; ta.focus(); ta.setSelectionRange(0, ta.value.length)`
  in the fallback. `execCommand` is deprecated but remains the only
  fallback; keep it behind the modern API as now.
- Download path (`Results.tsx:152-161`): `Blob` + `URL.createObjectURL` +
  programmatic anchor click, revoking immediately after click. Fine on
  all mobile browsers; no `a.remove()` needed since it's never attached.

### 3.4 Assorted compat

- `structuredClone` not used; `postMessage` with plain-data payloads only. Good.
- Optional chaining / `??` in source are syntax — esbuild lowers them for
  the default Vite target. Runtime APIs are the risk surface (§3.1) and
  they are otherwise modern-but-universal (`URL`, `Blob`, `TextEncoder`
  not used). No `Array.prototype.at`, `Object.hasOwn`, etc. found.
- `AbortSignal` param exists but unused (§1.8) — not a compat issue.

---

## 4. Privacy claims — verified at code level (F10, pass with caveats)

Claim under test (UI, `App.tsx:326`, §Limits; `index.html` meta
description): *"Your schema and migration SQL are never sent to a server" /
"nothing leaves the tab".*

Evidence:

- **Network:** the only `fetch(` calls in `src/` are `worker.ts:27` and
  `worker.ts:34` — `compile(pgliteWasmUrl)`, `compile(initdbWasmUrl)`, and
  the `pglite.data` blob. All three are same-origin Vite `?url` assets
  (hashed files under `/assets/`). No `XMLHttpRequest`, `WebSocket`,
  `EventSource`, `sendBeacon`, or third-party URL anywhere in `src/`,
  `index.html`, or `vite.config.ts`.
- **Storage:** zero hits for `localStorage`, `sessionStorage`, or
  `indexedDB` in `src/`. PGlite is created with in-memory defaults (no
  persisted FS), so closing the tab destroys the database — matching the
  UI claim. (This also means no `OPFS` persistence to audit.)
- **Analytics/trackers:** none. Fonts are self-hosted
  `@fontsource/*` packages imported in `index.css:1-6` — no Google Fonts
  or CDN calls. No `gtag`/Sentry/analytics strings (sole hit is the
  word "analytics" in UI copy). No `import.meta.env` usage, so no
  build-time env values leak into the bundle.
- **Outbound links:** the only external href is each example's
  `sourceUrl` (`App.tsx:180`, `target="_blank" rel="noreferrer"`), a static
  citation link — no SQL or state is ever put in a URL. `rel="noreferrer"`
  also suppresses `Referer` on that navigation.
- **Worker channel:** `postMessage` between page and its own same-origin
  worker only.
- **XSS surface:** no `dangerouslySetInnerHTML`/`innerHTML`/`eval` in
  `src/`. All SQL and error text render through React text nodes. User SQL
  is executed, but only inside the WASM PostgreSQL sandbox (§Threat model).

Caveats (claim wording, not code defects):

1. "Nothing leaves the tab" is true of *content* (SQL). The hosting server
   still inevitably sees connection metadata (IP, UA, asset fetch times)
   and could log them; a CDN/static host's logs are outside the app's
   control. Suggested honest wording: *"Your SQL is never sent anywhere —
   it runs in a WASM worker in this tab. The host still sees ordinary
   page-load requests (IP/UA) like any static site."*
2. `@fontsource` CSS may reference font files as cacheable static assets —
   same-origin, no third party. Fine.
3. Browser extensions with page access, and OS-level accessibility tools,
   can read the editor contents. Out of scope for the app; worth a footnote
   only if the privacy copy is ever expanded.
4. `vite.config.ts` is bare (react plugin only, no proxy/`define` env
   injection) — nothing to fix.

Verdict: the architecture makes the claim substantially true by
construction, not by policy. Keep it that way: any future telemetry must
be opt-in and must never include editor contents (test case P-3 §6).

---

## 5. Fix recipes

Ordered by finding. Each is self-contained; line refs are to current files.

### F1 — Overall deadline (main-thread watchdog) + per-statement timeout

**(a) Client watchdog — the backstop.** In `client.ts`, give `run()` a
deadline timer; on expiry, terminate and resolve with the existing
`timeout` outcome (already in `types.ts`, already rendered by
`Results.tsx`):

```ts
export interface AnalysisClientOptions { timeoutMs?: number }
constructor(private opts: AnalysisClientOptions = {}) {}
// 120 s default: startup (≤60 s, F3) + 200 candidates; make it ≥ 2× the
// slowest legitimate run seen in tests, and document it in the UI copy.
private static readonly DEFAULT_TIMEOUT_MS = 120_000;

run(req, onProgress?): Promise<AnalysisResult> {
  this.cancelPending(false);
  const worker = this.ensureWorker();
  const id = ++this.seq;
  const { promise, resolve, reject } = Promise.withResolvers<AnalysisResult>();
  const startedAt = Date.now();
  const timer = setTimeout(() => {
    // Reuse the terminate path, but report timeout, not interrupted:
    const p = this.pending;
    if (!p || p.id !== id) return;
    this.pending = null;
    this.worker?.terminate(); this.worker = null;
    resolve({ outcome: 'timeout', title: 'Analysis timed out',
      summary: '… exceeded the Ns limit and the worker was terminated. …',
      emptyDb: { ok: false }, candidatesTested: 0,
      elapsedMs: Date.now() - startedAt, seed: req.seed ?? 42,
      budget: req.budget ?? 48, targetedHints: [], notes: [] });
  }, this.opts.timeoutMs ?? AnalysisClient.DEFAULT_TIMEOUT_MS);
  const clear = () => clearTimeout(timer);
  this.pending = {
    id, startedAt, req, onProgress,
    resolve: (r) => { clear(); resolve(r); },
    reject: (e) => { clear(); reject(e); },
  };
  try { worker.postMessage({ id, type: 'analyze', req }); } catch (e) { /* F8 */ }
}
```

Cleaner: store the timer on `pending` and clear it in the `onmessage`
done/error branches and in `cancelPending`. Keep it dead simple: one
timer per pending, cleared wherever `this.pending` is nulled.

**(b) In-engine per-statement timeout — the graceful path.** In
`worker.ts` factory, after `waitReady`, run
`await db.exec("SET statement_timeout = '10s'")` **and re-assert it before
each trial**, because user SQL executes in the same session and a schema
containing `SET statement_timeout = 0` would otherwise disarm it for the
rest of the run. In `engine.ts` `trial()`, prefix executions accordingly
(e.g. wrap each `db.exec(s)`), or expose it in the `DbAdapter` as a
session default reset per trial. Effects:

- `pg_sleep`, infinite recursive CTEs, giant `generate_series`
  aggregates: PG raises `57014 (query_canceled)` → existing error paths
  format it via `toPgError`; the worker survives, assets stay compiled,
  next run is fast.
- Does **not** reliably interrupt pure PL/pgSQL compute loops
  (`DO $$ LOOP ... END $$` with no query inside) — those don't poll
  interrupts. That's what (a) is for. Defense in depth, both layers.

**(c) Wire the dead AbortSignal or delete it.** Either pass an
`AbortController` from the worker and abort on a worker-side deadline
(belt; the client timer in (a) is what actually fires in practice), or
remove the param to avoid implying cooperative cancellation works
mid-statement. Recommendation: remove; terminate + statement_timeout are
the two real mechanisms.

### F2 — Input size limits

```ts
// engine/types.ts or a new engine/limits.ts, imported by both layers:
export const MAX_SQL_BYTES = 256 * 1024; // 256 KiB per input, generous for real schemas
export function sqlTooLarge(sql: string): boolean {
  return new TextEncoder().encode(sql).length > MAX_SQL_BYTES;
}
```

- **Engine (authoritative):** at the top of `analyze()` (next to the empty
  checks, `engine.ts:62-69`), if either input exceeds the cap return
  `finish('invalid-schema', 'Input too large', …)` **before** any
  `dbFactory()` call. This protects every future caller (worker, tests).
- **Client (fail fast, no worker spawn):** check in `client.run()` and
  reject/resolve with the same shape? Resolving an `invalid-schema` result
  (not rejecting) keeps `App`'s flow uniform. Either is fine if consistent;
  document the choice.
- **UI (feedback):** in `App.tsx` show a mono note under the editors when
  over cap ("Schema is 1.2 MB — limit is 256 KB; trim generated dumps /
  split large schemas"), disable Run. Also cap the CodeMirror
  `updateListener` cost: it already `toString()`s per keystroke — with the
  cap enforced at paste (CM `EditorView` has no built-in max-doc; check in
  `onChange` and truncate-with-warning if you want paste protection
  main-thread-side too).
- Pick the number by test: largest real-world schema you want to support
  (10k-line `pg_dump` headers ≈ 300–500 KB is common). 512 KiB is a safer
  product choice than 256 KiB; the point is *a* cap, enforced in the
  engine, plus `statement_timeout` for the statements themselves. State
  the limit in the Limits section copy.

### F3 — Close the leaked DBs

Probe path (`engine.ts:88-97`): restructure so `db` is closed on every exit
once created:

```ts
let db: DbAdapter | undefined;
try {
  onProgress?.({ phase: 'schema', … });
  db = await dbFactory();
  await db.exec(req.schemaSql);
} catch (err) {
  await db?.close().catch(() => undefined);
  return finish('invalid-schema', …);
}
// then the existing explicit closes below stay, or fold everything into one
// outer try/finally once db exists.
```

Better: wrap the *entire* post-probe body in `try { … } finally { await
db.close().catch(…) }` and delete the scattered closes — then
`generate()` throwing, future early-returns, etc. all close by
construction. Keep the fresh-mode per-trial `finally` as is.

Factory timeout (`worker.ts:70-74`):

```ts
const db = new PGlite(assets);
try {
  await withTimeout(db.waitReady, 60_000, 'PostgreSQL startup');
} catch (e) {
  // Fire-and-forget close; race itself against 5 s so a stuck close can't hang us.
  await withTimeout(db.close(), 5_000, 'PGlite close').catch(() => undefined);
  throw e;
}
```

(`withTimeout` already swallows nothing — wrap the close call accordingly;
ignore its rejection.) Also wrap *adapter* `close()` calls in `engine.ts`
with a short timeout for the same hanging-close reason. There is no
`DbAdapter`-level timeout today; add a `withDbTimeout` helper in
`engine.ts` or pass timeouts from `worker.ts`.

### F4 — Kill and null the worker on error; handle `messageerror`

```ts
w.onerror = (ev) => {
  const p = this.takePending(); // nulls this.pending, clears watchdog timer
  this.worker?.terminate();
  if (this.worker === w) this.worker = null;
  console.error('[analysis-worker] error', ev);
  p?.reject(new Error(ev.message || 'Analysis worker failed.'));
};
w.onmessageerror = (ev) => { /* same body */ };
```

Extract a `takePending()` used by `onmessage` (done/error), `onerror`,
`cancelPending`, and the F1 watchdog so timer-clearing and nulling happen
in exactly one place. After this fix, the next `run()` spawns fresh —
recovery without reload.

### F5 — Drop `Promise.withResolvers` (or polyfill narrowly)

Preferred — manual deferred, zero dependency, works back to ES2015:

```ts
let resolve!: (r: AnalysisResult) => void;
let reject!: (e: Error) => void;
const promise = new Promise<AnalysisResult>((res, rej) => { resolve = res; reject = rej; });
```

Alternative: a feature-detected polyfill at module top of `client.ts`:

```ts
if (typeof Promise.withResolvers !== 'function') {
  Promise.withResolvers = function withResolvers() { /* …standard impl… */ };
}
```

(needs a `declare` shim or cast; more code than the manual deferred).
Also add the WASM preflight in `App.tsx` mount:

```ts
const wasmOk = typeof WebAssembly !== 'undefined';
```

and render an honest "this browser can't run in-browser PostgreSQL"
notice instead of a worker error if false.

### F6 — Client lifecycle hygiene

- Capture instance in the effect closure; null the ref in cleanup only if
  it still points at that instance (snippet §1.4).
- Add `private disposed = false`; `dispose()` sets it and terminates;
  `run()`/`cancel()` after dispose are no-ops/reject with
  `Error('AnalysisClient disposed')`. `ensureWorker` stays the only spawn
  site.

### F7 — Don't respawn eagerly on cancel

`cancel()` → `cancelPending(false)` (terminate + resolve, **no**
`ensureWorker()`). The next `run()` spawns via `ensureWorker()` anyway —
that is already the lazy path. Deletes the double-WASM window and the
wasted compile if the user never runs again. (Keep `restart` param only if
a measured case needs pre-warming; default off.)

### F8 — Guard `postMessage`

```ts
try { worker.postMessage({ id, type: 'analyze', req }); }
catch (err) { this.pending = null; clearTimeout(timer); reject(err as Error); }
```

(order per F1's timer plumbing.)

### F9 — Clipboard feedback

In `copyText` fallback add `readOnly`, `focus()`, `setSelectionRange`.
In callers, on `false` set an error label ("Copy failed — select the text
and copy manually") for ~2 s instead of nothing. Also clear the
`setTimeout` on unmount in `ErrorBlock`/`Results` (store id in a ref,
clear in an effect cleanup) — currently a setState-after-unmount no-op,
harmless but sloppy.

### F12 — A11y quick fixes

- Remove the 100 ms elapsed text from the `role="status"` element
  (`App.tsx:247`): keep a visually-updated `<span aria-hidden="true">` for
  the timer and let `role="status"` announce only phase changes (the
  `Results` progress block at `Results.tsx:131` already does this well —
  mirror it). Alternatively throttle the live region text to phase changes
  only while keeping the visual timer.
- `CodeEditor.tsx:36` `'.cm-focused': { outline: 'none' }` kills the
  global `:focus-visible` indicator (`index.css:46`) inside the editor.
  Replace with an outline (or a caret-adjacent indicator CodeMirror
  provides via `EditorView.theme` — simplest: drop the `outline:'none'`
  rule and let the app-level focus-visible style apply, accepting the CM
  default ring inside `.cm-content`).
- Progress bar: add `role="progressbar"` + `aria-valuenow={pct}` to the
  track (currently `aria-hidden="true"` with text beside it — acceptable,
  but progressbar is more correct for AT users who land mid-run).
- Example selector is `role="listbox"`/`option` (`App.tsx:156-168`) but
  every button is a tab stop and there is no arrow-key/roving-tabindex
  behavior the listbox pattern promises. Either implement roving tabindex
  or demote to a plain `<div>` of buttons (buttons are already fully
  keyboard-operable; honest semantics beat pattern cosplay).
- Mobile: `.topnav { display:none }` ≤640 px (`index.css:297`) removes the
  only in-page nav with no alternative. Content is scroll-reachable, so
  this is Low, but a compact anchor row or simply letting the brand +
  note remain is friendlier. Editor height 200 px at ≤640 px
  (`index.css:300`) is usable; verify with the on-screen keyboard open
  (test M-2 §6) — CM scrolls internally, page behind it may jump.
- Positives to keep: viewport meta (`index.html:6`), breakpoints at
  1024/640 px collapsing the two-pane layout, `:focus-visible` global,
  `prefers-reduced-motion` block (`index.css:303-306`), editor
  `aria-label` via CM `contentAttributes` (`CodeEditor.tsx:84`), implicit
  `<label>` wrapping budget/seed controls (`App.tsx:221-241`), error
  `<pre>` is focusable with `role="note"` + verbatim label
  (`Results.tsx:83`).

---

## 6. Adversarial Playwright test cases

File: new `tests/audit-adversarial.spec.ts`, reusing
`playwright.config.ts` (build+preview on :4173, 180 s test timeout —
hang-related cases must assert *well inside* that). Existing coverage in
`tests/e2e.spec.ts` already includes: happy-path counterexample,
SET NOT NULL + harmless control, invalid schema, and a basic cancel.
The cases below are the gaps. Each lists setup SQL (paste via the
`Existing schema SQL editor` / migration editor the same way `e2e.spec.ts:33-38`
does — `page.getByLabel(/Existing schema SQL editor/)`, click, Ctrl+A,
`keyboard.type` / `insertText`), the trigger, and the oracle.

### Hang / deadline (F1)

| ID | Case | Setup | Oracle |
|----|------|-------|--------|
| H-1 | Infinite recursive CTE in migration | Valid 1-table schema; migration = the recursive-CTE `count(*)` from §2.2 | Without fix: test times out (documents F1). **With F1 fix:** `NOT VERIFIED` + timeout-ish verdict visible within the client deadline (assert < deadline + slack), then a normal example run still succeeds in the same page (worker recovered or respawned) |
| H-2 | `pg_sleep(3600)` in schema | Schema = `SELECT pg_sleep(3600);` + valid table | Same as H-1; also assert page main thread responsive throughout: `page.evaluate(() => document.title)` resolves promptly while supposed-hung |
| H-3 | Giant `generate_series` aggregate in migration | `SELECT count(*) FROM generate_series(1, 1000000000000);` as migration over valid schema | Completes as NOT VERIFIED (statement_timeout 57014 or watchdog) within deadline; no 180 s test timeout |
| H-4 | PL/pgSQL busy loop | Migration = `DO $$ BEGIN LOOP END LOOP; END $$;` | `statement_timeout` may **not** fire (expected — §5/F1b); watchdog must: verdict within deadline, worker terminated, subsequent run OK. This case is the proof the watchdog (not just PG timeout) exists |
| H-5 | Cancel during hang | H-4 setup, click Run, wait 1 s, click Cancel | `NOT VERIFIED` (interrupted) within 5 s of click; immediate re-run of the default example reaches `BREAKS — VERIFIED` |

### Input size (F2)

| ID | Case | Setup | Oracle |
|----|------|-------|--------|
| S-1 | 5 MB schema paste | Generate 5 MB of `-- comment\n` lines + valid table; `insertText` | With fix: size-limit message shown, **no** worker run (assert no `NOT VERIFIED` from PG, Run disabled or immediate limit verdict), main thread not janked (evaluate round-trip < 1 s after paste) |
| S-2 | 5 MB migration paste | Mirror of S-1 in migration editor | Same |
| S-3 | Just-under-limit schema still works | Largest example padded with comments to just under the cap | Normal verdict reachable (guards against an over-tight cap) |

### Lifecycle races (F3/F4/F6/F7/F8)

| ID | Case | Setup | Oracle |
|----|------|-------|--------|
| L-1 | Rapid run/cancel/run ×10 | Loop: Run default example → (random 50–400 ms) → Cancel → Run → await terminal verdict | Every iteration ends in a terminal chip; final iteration (no cancel) reaches correct verdict (`BREAKS — VERIFIED`); no `NOT VERIFIED` "leftover interrupted" overwrite after the final verdict (wait 1 s, assert unchanged) |
| L-2 | Double-click Run + Ctrl+Enter spam | Click Run 5× fast, press Ctrl+Enter 5× | Exactly one analysis; terminal verdict correct; no pageerror events (`page.on('pageerror')` collected and asserted empty) |
| L-3 | Worker crash recovery | `page.route('**/*.wasm', abort once)` then unroute; Run | First run: NOT VERIFIED/worker-failed visible (not a hang — assert within 30 s). Second run (no abort): succeeds. **This is the F4 regression test**: with current code the second run reuses the dead worker and hangs |
| L-4 | WASM fetch 404 → retry | Route `pglite.data` to 404 once, Run, then allow, Run again | First: error verdict (retryable per `assetsPromise` reset). Second: succeeds — proves the reset-on-failure path (`worker.ts:43-45`) |
| L-5 | Assets delayed 8 s, cancel mid-startup, re-run | `route` with `setTimeout` delay on `.wasm`; Run → Cancel at 2 s → Run (delay removed) | Cancel settles promptly (interrupted verdict); re-run reaches correct verdict; total wall time sane |
| L-6 | Repeated invalid schema, then valid (leak proxy) | Run broken schema 5×, then default example | Valid run completes with normal timing (assert < the single-run baseline ×3). Optional Chromium-only soft check: `performance.memory.usedJSHeapSize` growth bounded (don't hard-fail on GC variance) |
| L-7 | Fresh-mode (CONCURRENTLY) invalid-schema leak path | Example/legacy migration using `CREATE INDEX CONCURRENTLY` with broken schema, run twice, then valid example | Same oracle as L-6 (this path already closes via `finally` — guards against regression when refactoring to the F3 `finally` shape) |

### Compat (F5/F9)

| ID | Case | Setup | Oracle |
|----|------|-------|--------|
| C-1 | `Promise.withResolvers` absent | `page.addInitScript(() => { delete Promise.withResolvers; })` before `goto` | With F5 fix: default example still reaches verdict. Without fix: documents the crash (assert the misleading message is *not* what we ship going forward) |
| C-2 | Clipboard denied | New context with `permissions: []` revoked / `navigator.clipboard` stubbed to reject via init script; trigger a result with "Copy error" | Fallback path taken; with F9 fix a failure label appears if forced to fail, no uncaught errors |
| C-3 | WASM served with wrong MIME | `page.route('**/*.wasm')` fulfill with `contentType: 'application/octet-stream'` | Analysis still succeeds (F11 regression guard for the `arrayBuffer`+compile design) |
| C-4 | (Manual/browser-matrix, not Playwright) | Real Safari 17.3- / iOS < 17.4 device or BrowserStack | Post-F5-fix: runs. Pre-fix expected broken (F5 evidence) |

### Privacy regression guards (F10) — cheap, keep forever

| ID | Case | Setup | Oracle |
|----|------|-------|--------|
| P-1 | No non-asset requests during a run | `page.on('request')` collector; run default example to completion | Every request URL is same-origin (`127.0.0.1:4173`) and path ends in `.js/.css/.wasm/.data/.svg` or `/`; zero POSTs; **no request URL contains any substring of the schema/migration text** |
| P-2 | No storage writes | `page.evaluate` snapshot `localStorage/sessionStorage` lengths + `indexedDB.databases()` before/after a full run | Unchanged (empty) after run |
| P-3 | No analytics on future changes | Same collector as P-1, full session incl. example switching | Fails the suite if any third-party host appears (guards F10 against regressions) |

### Mobile / a11y (F12)

| ID | Case | Setup | Oracle |
|----|------|-------|--------|
| M-1 | 390×844 viewport end-to-end | `page.setViewportSize({width:390,height:844})`, run default example | Verdict reachable; Run/Cancel button visible & tappable without horizontal scroll; screenshots at idle/running/done (extend `tests/baseline-shots.spec.ts` pattern) |
| M-2 | Editor usable with virtual keyboard | M-1 viewport, focus schema editor, type, dismiss | Text lands; editor not obscured (element remains in viewport via CM scroll) |
| M-3 | Keyboard-only run | Tab through page (no mouse), activate Run via keyboard using Ctrl+Enter | Analysis completes; focus lands somewhere sane on completion; focus outline visible on editor (assert computed `outlineStyle` on `.cm-content:focus` is not `none` after F12 fix) |
| M-4 | Screen-reader chatter check | Accessibility-tree snapshot / `page.accessibility` during a run (Chromium) | Live region (`role=status`) text changes only on phase transitions, not every 100 ms (fails pre-F12-fix on the elapsed timer; passes after) |
| M-5 | Reduced motion | `page.emulateMedia({ reducedMotion: 'reduce' })` | No animated transitions (computed `transition-duration` ≈ 0 on sampled elements) — guards `index.css:303` block |

### Execution notes for the suite

- Hang cases (H-1…H-5) are the expensive ones: each burns up to the client
  deadline. Once F1 lands with a 120 s default, set the client timeout via
  constructor/options in a test build or accept ~2 min for H-4. Prefer
  injecting a short `timeoutMs` for tests (e.g. expose
  `window.__mwTimeoutMs` only in `import.meta.env.DEV`?) — simplest
  maintainable route: `AnalysisClient` options param, and in tests drive
  it through a query-flag-free build-time constant override. Decide when
  implementing F1; do not test against the production 120 s.
- Collect `pageerror` + `console` errors in every case (L-2 pattern) —
  a silent unhandled rejection is how F4/F8 class bugs announce themselves
  in production.
- The valid-schema-for-hang-tests must be truly minimal (one table) so the
  hang is unambiguously in the statement under test.

---

## 7. Suggested fix order

1. **F4 + F1a + F8** (client: error-kills-worker, watchdog timer, guarded
   post, shared `takePending()`) — three small edits in one file, kills the
   "hangs forever" class completely.
2. **F3** (engine `finally`-close + factory timeout close) — small, removes
   the per-invalid-run leak on the most common path.
3. **F5** (manual deferred) — 4 lines, un-breaks Safari < 17.4.
4. **F2** (engine cap + UI note) — pick 512 KiB unless a test says otherwise.
5. **F1b** (`statement_timeout` per trial) — graceful-path complement to 1.
6. **F6/F7/F9/F12** — hygiene/a11y batch with the tests in §6 (L-*, C-*,
   M-*) as acceptance.

No changes needed for F10/F11 — they are the two things the current code
already gets right; the P-* and C-3 tests exist to keep them that way.
