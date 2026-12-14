# Release correctness audit — five suspected holes

Scope: `src/engine/engine.ts` (`trial`, `verifyFresh`, `categorizeError`), `src/engine/hints.ts`
(`needsFreshDatabase`), `src/engine/sql.ts` (`splitStatements`), PGlite runtime (worker adapter
in `src/engine/worker.ts`).

Method: every claim below was executed. Probes run against the installed
`@electric-sql/pglite@0.6.3` on Node v24. Probe scripts are embedded per item; save as
`./probe-<n>.mjs` in the repo root (so the bare `@electric-sql/pglite` import resolves from
`node_modules`), run `node probe-<n>.mjs`, delete afterwards. Item 2 additionally ran the real
`analyze()` end-to-end through a temporary vitest file (deleted after capture; results quoted).

Line numbers refer to the working tree at the end of this audit. The tree changed during the
audit (another agent landed fixes for items 1, 2 and 4 while probing was in progress); where
that matters, the verdict says so explicitly: **as first read** (629-line `engine.ts`) vs
**current tree** (796-line `engine.ts`).

## Summary

| # | Item | Verdict | Severity | Status in current tree |
|---|------|---------|----------|------------------------|
| 1 | Fingerprint: mismatched failures accepted as verified | Real hole (as first read) | Medium — wrong category/title reported as verified | Fixed for SQLSTATE-level mismatch (`failureFingerprint`, `engine.ts:41`, mismatch → inconclusive at `:691`); residuals below |
| 2 | 57014 timeout claimed as data-dependent counterexample | Not reachable in shipped runtime; claim path closed in tree | Medium (availability, not false claim): the 10s arm is a no-op in PGlite | `RESOURCE_CODES` guard (`:31`, search `:602`, verify `:680`); arm still unenforced |
| 3 | Execution-semantics mismatch (SET LOCAL, SAVEPOINT/ROLLBACK) | Real hole | Medium for search integrity/probe pollution; Low for final-claim safety (fresh-DB verify prevents false claims in tested paths) | Open: trial = whole-string, verify = split autocommit; bare `ROLLBACK` undetected |
| 4 | 23502 attribution | Real but cosmetic | Low — category correct, title/cause can misattribute mechanism | Mostly fixed: statement-keyed attribution (`:82`); residuals below |
| 5 | Deferred constraints outside a transaction | Already safe against false claims; misclassified outcome | Low–Medium | Open: `verifyFresh` inserts in autocommit (`:488`); insert errors escape as `worker-failed` |

---

## 1. Fingerprint — two fresh DBs failing *differently* were accepted as "verified"

**Verdict: real hole as first read. Severity: Medium.** The reported category/title/fingerprint
could describe a failure that the exported reproduction does not produce.

### Proof

Migration that always fails with data present, but with a coin-flip SQLSTATE
(volatile `random()` branch — no deterministic fixture can pin which branch fires):

```js
// probe-1.mjs
import { PGlite } from '@electric-sql/pglite';
const SCHEMA = `CREATE TABLE t(id int PRIMARY KEY, v int);`;
const MIGRATION = `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM t) THEN RETURN; END IF;
  IF random() < 0.5 THEN RAISE EXCEPTION 'branch-A' USING ERRCODE='23505';
  ELSE RAISE EXCEPTION 'branch-B' USING ERRCODE='22001'; END IF;
END $$;`;
async function fixtureOnce() {
  const db = new PGlite(); await db.waitReady;
  try {
    await db.exec(SCHEMA); await db.exec(`INSERT INTO t VALUES (1,42);`);
    try { await db.exec(MIGRATION); return 'PASS'; }
    catch (e) { return `${e.code}:${e.message}`; }
  } finally { await db.close(); }
}
const runs = [];
for (let i = 0; i < 14; i++) runs.push(await fixtureOnce());
console.log(runs.join(' | '));
// then the as-first-read verifyFresh predicate, verbatim logic:
//   baselineOk = passes() && passes();  ok = baselineOk && first.failed && second.failed
```

Output (14 fresh DBs):

```text
fixture outcomes over 14 fresh DBs: 23505:branch-A | 23505:branch-A | 23505:branch-A | 22001:branch-B |
22001:branch-B | 23505:branch-A | 22001:branch-B | 23505:branch-A | 22001:branch-B | 22001:branch-B |
22001:branch-B | 22001:branch-B | 22001:branch-B | 23505:branch-A
attempt 2: first=23505:branch-A second=22001:branch-B -> verifyFresh.ok=true
           reportedError=23505:branch-A SAME=false
```

### Code trace (as first read, `verifyFresh` old lines 373–415)

```ts
const baselineOk = (await baselinePasses()) && (await baselinePasses());
const first = await fixtureFails();
if (!first.failed) return { ok: false, baselineOk: true };
const second = await fixtureFails();
if (!second.failed) return { ok: false, baselineOk: true };
return { ok: true, baselineOk: true, error: first.error };   // ← no comparison of first vs second
```

`error: first.error` is then the only error categorized (`categorizeError(verifiedError)`) and
printed in the summary ("Reproduced independently in two fresh PostgreSQL databases (SQLSTATE …)").
In the probe above, a `23505`/`unique-violation` claim is issued on a run whose second fresh DB
produced `22001` — and 50% of user re-runs of the exported `reproductionSql` produce the other
branch. Minimization already had a same-SQLSTATE preference; final verification did not — the
stricter check was missing exactly where the claim is made.

### Current tree

Fixed at the SQLSTATE level: `failureFingerprint()` (`engine.ts:41`) =
`code|constraint|schema|table|column|statementIndex`; mismatch →
`{ ok:false, fingerprintMismatch:true }` (`:516`) → `inconclusive` /
"Failure could not be reproduced consistently" (`:691`). A post-verification volatile scan
(`random|setseed|clock_timestamp|timeofday|txid_current|nextval|setval|pg_sleep`, `:718`) also
demotes volatile migrations to inconclusive. The probe migration above is now rejected twice over.

### Residuals + fix recipe for lead

1. **Fingerprint excludes `message`/`detail`.** Two failures with same code/constraint/table/
   column/statement but different messages (e.g. same CHECK constraint violated by different
   mechanisms after `random()`-driven data rewrite in a trigger) still pass as "same".
   Recipe: append a normalized message (collapse digit runs) to `failureFingerprint`; store
   *both* errors on mismatch in the inconclusive result (currently only the first
   fingerprint string is surfaced, `:691`).
2. **Volatile scan covers `migrationSql` only.** Volatile defaults/triggers/functions defined
   in `schemaSql` escape it. Recipe: run the same regex over `schemaSql` (or over pgproc bodies
   of functions the migration creates/calls) before claiming determinism.
3. Add regression test: the probe migration above → expect `inconclusive`, never
   `counterexample-found`.

---

## 2. 57014 — the armed 10s `statement_timeout`

**Verdict: the claimed-verified path is not reachable in the shipped runtime, and is closed in
the current tree even if timeouts become enforced. Severity: Medium for availability — the
10s arm against pathological SQL is currently decorative.**

Two premise corrections first, both proven below:

- `categorizeError` does **not** fall through to `data-dependent-failure` for 57014. There is
  an explicit case (`engine.ts:148`): `55000`/`57014` → category `execution-failure`, title
  "Existing data makes the migration fail", cause "PostgreSQL rejected the migration against
  the generated data: canceling statement due to statement timeout (SQLSTATE 57014)."
  (Verified by importing the real `categorizeError` in vitest; see output in item 4 notes.)
- In PGlite 0.6.3 the timeout **never fires**, so 57014 from the arm cannot occur at all.

### Proof A — PGlite does not enforce `statement_timeout`

```js
// probe-2a.mjs
import { PGlite } from '@electric-sql/pglite';
async function timed(label, fn) {
  const t = Date.now();
  try { await fn(); console.log(label, 'OK elapsed', Date.now() - t, 'ms'); }
  catch (e) { console.log(label, 'ERROR elapsed', Date.now() - t, 'ms', e.code, e.message); }
}
let db = new PGlite(); await db.waitReady;
await db.exec(`SET statement_timeout = '10000'`);
console.log('SHOW =', (await db.query(`SHOW statement_timeout`)).rows);
await timed('pg_sleep(12) direct SELECT', async () => { await db.query(`SELECT pg_sleep(12)`); });
await db.close();
db = new PGlite(); await db.waitReady;
await db.exec(`SET statement_timeout = '2000'`);
await timed('expensive join, timeout=2000', async () => {
  await db.exec(`SELECT count(*) FROM generate_series(1,100000000) a JOIN generate_series(1,100000) b ON a=b;`);
});
await db.close();
```

Output:

```text
SHOW statement_timeout = [ { statement_timeout: '10s' } ]
pg_sleep(12) direct SELECT OK elapsed 12001 ms
expensive query timeout=2000 OK elapsed 24076 ms
```

`SHOW` reports the armed value; cancelling never happens (24 s query sails past a 2 s timeout).

### Proof B — real `analyze()` end-to-end (temp vitest, deleted after capture)

Schema `CREATE TABLE t(id int PRIMARY KEY, v int);`, migration fails-by-timeout *only with data*
under a real PostgreSQL timeout, budget 8:

```sql
DO $$ BEGIN IF EXISTS (SELECT 1 FROM t) THEN PERFORM pg_sleep(11); END IF; END $$;
```

Result (exact JSON captured from the run):

```json
{ "elapsedMs": 71577, "outcome": "no-counterexample",
  "emptyDb": { "status": "passed", "ok": true },
  "finalVerification": { "performed": false, "ok": false },
  "stats": { "generated": 15, "attempted": 8, "rejectedBySchema": 2,
             "validDatasets": 6, "migrationExecutions": 6, "migrationFailures": 0,
             "minimizationAttempts": 0, "finalVerificationAttempts": 0 } }
```

Six valid datasets × 11 s sleeps ≈ the 71.6 s elapsed: every trial paid the full sleep, no
57014, no claim. The trial-path comment (`engine.ts:380`, "Bound every statement … so
pathological SQL … aborts instead of occupying the worker until the main-thread watchdog
fires") describes behavior the runtime does not provide. A truly unbounded statement
(recursive CTE without terminator) hangs inside `adapter.exec` until the main-thread watchdog
kills the whole worker — losing the entire run, with no per-trial recovery, because the
deadline is only polled between candidates.

### Code trace — what happens *if* a future PGlite/adapter enforces the timeout

Current tree closes the claim path at every stage:

- `RESOURCE_CODES = {'57014','55P03','53300','53400'}` + `isResourceFailure()` (`:31`).
- Baseline trial resource error → `emptyDb.status='interrupted'` → outcome `timeout`, no claim (`:527`).
- Search trial resource error → immediate `timeout` finish, no claim (`:602`).
- `verifyFresh`: resource error in either baseline or fixture run → `resourceError` → `timeout`
  finish (`:680`).

So under enforced-timeout semantics the trace hypothesised in the assignment
(trial 57014 → `found` → verifyFresh → categorize) is cut at the first arrow; the
`execution-failure` categorization branch is now unreachable for verified claims. Good.

### Residuals + fix recipe for lead

1. **(Medium) Arm is a no-op in PGlite.** Recipe: enforce a per-statement wall clock in the
   worker adapter (`src/engine/worker.ts`): race each `exec` against a timer; on breach,
   mark the trial resource-interrupted *locally* (synthesized, never presented as a PG
   error), close and recreate the probe DB (the wasm execution cannot be cancelled
   in-flight, so the DB instance must be discarded — this is why freshMode-style trials are
   the safe vehicle). Until then, fix the `:380` comment to state the arm is best-effort and
   only effective on enforcing adapters; do not rely on it for the "pathological SQL aborts"
   guarantee in UI copy.
2. **(Low) First resource hit aborts the whole search** (`:602` returns `timeout` immediately).
   One slow first candidate masquerades as "execution limit reached" even if the next
   candidate would produce a fast, real constraint failure. Recipe: count resource trials,
   skip the candidate (with a note), continue; only return `timeout` if *all* valid trials
   were resource-interrupted.
3. Keep `RESOURCE_CODES` regardless of (1): if the adapter is ever swapped for real
   PostgreSQL, the claim path stays closed. Note the exported `reproductionSql` deliberately
   contains no `statement_timeout` SET — correct only because timeouts are never claimed.

---

## 3. Execution-semantics mismatch — whole-string trials vs statement-by-statement verify

**Verdict: real hole. Severity: Medium (search integrity), Low (final-claim safety).**
Trials execute the migration as one `adapter.exec(req.migrationSql)` string
(`engine.ts:397`) — inside an explicit `BEGIN` on the probe DB (`:414`) or, in freshMode, as a
single simple-query string (implicit transaction block) on a fresh DB. `verifyFresh` replays
via `splitStatements` + one `exec` per statement in autocommit (`execScriptTracked`, `:446`;
fixture use `:490`). PostgreSQL gives these two modes different semantics for
transaction/session-coupled statements; both divergences below were reproduced in PGlite.

### 3a. `SET LOCAL` — trial fails, verify passes (false "not reproduced")

```js
// probe-3a.mjs (excerpt)
const MIG = `SET LOCAL myapp.mode = 'strict';
DO $$ BEGIN IF current_setting('myapp.mode', true) = 'strict'
  THEN RAISE EXCEPTION 'strict-seen' USING ERRCODE='23514'; END IF; END $$;`;
// whole-string (trial replica), both autocommit and inside BEGIN:
await db.exec(MIG);            // → ERROR 23514 strict-seen
// split (verifyFresh replica):
await db.exec(`SET LOCAL myapp.mode = 'strict'`);                       // OK (warning only)
await db.query(`SELECT current_setting('myapp.mode', true) AS mode`);  // [{"mode":""}]
await db.exec(`DO $$ ... strict-seen ... END $$`);                     // OK — setting already gone
```

Output:

```text
whole-string exec(migration): ERROR {"code":"23514","message":"strict-seen"}
whole-string inside BEGIN:    ERROR {"code":"23514","message":"strict-seen"}
stmt1 SET LOCAL (alone): OK
setting after stmt1: [{"mode":""}]
stmt2 DO: OK
```

Mechanism: in a simple-query string (or explicit txn) `SET LOCAL` lasts to end of transaction
and statement 2 sees it. Executed alone in autocommit it warns ("SET LOCAL can only be used in
transaction blocks" — swallowed by `exec`) and evaporates. Engine consequence: search finds a
"counterexample", minimization (whole-string) keeps it, `verifyFresh` fixture succeeds →
`ok:false` → `inconclusive` with the misleading summary blaming sequence state. No false claim,
but a real, data-dependent failure under the trial's (single-transaction) semantics is reported
as flaky. Note the exported reproduction contract now declares autocommit-sequential replay
(header added in current tree) — under that contract the trial, not verify, is the divergent one.

### 3b. `SAVEPOINT` / `ROLLBACK TO` — trial succeeds, verify aborts at statement 0

```js
// probe-3b.mjs (excerpt)
const MIG = `SAVEPOINT sp; INSERT INTO t VALUES (2,'x'); ROLLBACK TO SAVEPOINT sp;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM t WHERE id=2)
  THEN RAISE EXCEPTION 'row2 survived' USING ERRCODE='23514'; END IF; END $$;`;
// trial replica: BEGIN; exec(MIG); → OK, rows = [1]            (insert 2 correctly rolled back)
// verify replica (per-statement, autocommit):
//   SAVEPOINT sp            → ERROR 25P01 "SAVEPOINT can only be used in transaction blocks"
//   INSERT INTO t VALUES(2) → OK (autocommitted — persists!)
//   ROLLBACK TO SAVEPOINT sp → ERROR 25P01
//   DO ...                  → ERROR 23514 "row2 survived";  rows = [1,2]
```

Output:

```text
=== trial-style (BEGIN + whole-string) ===
whole-string inside BEGIN: OK
rows inside txn after migration: [{"id":1,"v":"a"}]
=== verifyFresh-style (split autocommit, per-statement continuation) ===
stmt SAVEPOINT sp...:            ERROR {"code":"25P01","message":"SAVEPOINT can only be used in transaction blocks"}
stmt INSERT INTO t VALUES (2,'x'): OK
stmt ROLLBACK TO SAVEPOINT sp...:  ERROR {"code":"25P01","message":"ROLLBACK TO SAVEPOINT can only be used in transaction blocks"}
stmt DO ...:                     ERROR {"code":"23514","message":"row2 survived"}
rows after split replay: [{"id":1,"v":"a"},{"id":2,"v":"x"}]
```

Note: the real `execScriptTracked` stops at the first failing statement, so in the engine the
baseline itself fails at the `SAVEPOINT` statement → `baselineOk=false` → inconclusive. Any
migration whose first statement is `SAVEPOINT` (common in hand-written transactional
migrations) can never be verified, even when the search-legitimate failure is real. (The
per-statement-continuation replay above is shown only to expose the partial-commit side
effects autocommit replay would have on a surviving DB.)

### 3c. Bare `ROLLBACK` in the migration — undetected, pollutes the probe DB

`needsFreshDatabase` (`hints.ts:286`) detects `concurrently`, `start transaction`, and
statement-boundary `begin|commit|end` — **not** `rollback`, `savepoint`, or `set local`.
Verified with the verbatim regex: `needsFreshDatabase('ROLLBACK; INSERT …') === false`.

```js
// probe-3c.mjs (rollback-trial replica)
await db.exec('BEGIN');
await db.exec(`INSERT INTO t VALUES(1,'fixture');`);                  // candidate insert, in outer txn
await db.exec(`ROLLBACK; INSERT INTO t VALUES (99,'pollution');`);   // migration whole-string: OK
await db.exec('ROLLBACK');                                            // trial cleanup: OK (warning)
await db.query(`SELECT * FROM t ORDER BY id`);
// → [{"id":99,"v":"pollution"}]   ← fixture insert rolled back by the migration itself;
//                                   post-ROLLBACK statement autocommitted and SURVIVED cleanup
```

Output:

```text
migration whole-string: OK
trial cleanup ROLLBACK: OK
probe DB after trial cleanup: [{"id":99,"v":"pollution"}]
needsFreshDatabase('ROLLBACK; INSERT...')= false
```

Consequences: (i) the migration runs against an *empty* table (its own `ROLLBACK` undid the
fixture), so its verdict is meaningless; (ii) rows written after the inner rollback persist in
the probe DB for every subsequent search and minimization trial — spurious `found`s,
phantom inconclusives, wasted budget. Final claims remain guarded by fresh-DB verification,
hence Low claim-safety severity, but search integrity (Medium) is gone for any migration
containing a bare `ROLLBACK`.

Side note (perf only): the `(^|;)\s*(begin|commit|end)\b` pattern also matches `; END $$` of
plpgsql blocks, so many `DO $$ … END $$` migrations are forced into freshMode unnecessarily
(confirmed: probe migrations 3a/3b returned `true` largely via `END`). Safe direction, wasted
DB creations per trial.

### Fix recipe for lead

1. Extend `needsFreshDatabase` (`hints.ts:286`) to statement-boundary
   `rollback|savepoint|release|set\s+local`, after stripping dollar-quoted bodies
   (reuse the dollar-quote awareness from `splitStatements`, `sql.ts:119`) so `END$$`, string
   literals, and function bodies stop false-triggering.
2. In freshMode, make `runOn` execute the migration **statement-by-statement with tracked
   indices** (same helper as verify) instead of whole-string, so search and verification share
   one canonical semantics — the autocommit-sequential contract already printed in
   `reproductionSql`. (If single-transaction semantics are ever chosen as canonical instead,
   wrap verify's replay in `BEGIN` and export `BEGIN` in the reproduction header; pick one
   and use it everywhere.)
3. Belt-and-braces: after any rollback-trial whose migration contained transaction control,
   recreate the probe DB rather than trusting `ROLLBACK` cleanup + `resetSequences`.
4. Until (1)–(2) land, surface an explicit note ("migration uses transaction/session-coupled
   statements; search used single-transaction semantics, verification uses per-statement
   autocommit") instead of the generic sequence-state inconclusive text.

---

## 4. 23502 attribution — identical messages, different mechanisms

**Verdict: real attribution gap, now mostly fixed by statement-keyed categorization.
Severity: Low** (category `not-null-violation` was always correct; only the title/cause
mechanism could be wrong).

### Proof — exact PostgreSQL messages (PGlite 0.6.3)

```js
// probe-4.mjs (four fresh DBs)
```

| Case | Statement | code | message | detail | table / column fields |
|------|-----------|------|---------|--------|-----------------------|
| 4a `SET NOT NULL`, existing NULLs | `ALTER TABLE t ALTER COLUMN v SET NOT NULL` (row `(1,NULL)` exists) | `23502` | `column "v" of relation "t" contains null values` | — | `t` / `v` |
| 4b `ADD COLUMN … NOT NULL` no default, non-empty | `ALTER TABLE t ADD COLUMN w int NOT NULL` (1 row exists) | `23502` | `column "w" of relation "t" contains null values` | — | `t` / `w` |
| 4c INSERT omitting new NOT NULL column | `INSERT INTO t(id,v) VALUES (1,10)` after 4b on empty table | `23502` | `null value in column "w" of relation "t" violates not-null constraint` | `Failing row contains (1, 10, null).` | `t` / `w` |
| 4c′ INSERT explicit NULL | `INSERT INTO t VALUES (2,10,NULL)` | `23502` | same as 4c | `Failing row contains (2, 10, null).` | `t` / `w` |
| contrast | `ALTER TABLE t ADD CONSTRAINT … CHECK (v IS NOT NULL)` | `23514` | `check constraint "t_v_nn" of relation "t" is violated by some row` | — | constraint field set |

Key fact for the lead: **4a and 4b are indistinguishable by message, code, table and column.**
Only the failing statement text separates "existing column set NOT NULL over NULLs" from
"new NOT NULL column without default over existing rows".

### Code trace

- As first read: `categorizeError` branched on `/contains null values/i` alone → both 4a and 4b
  got title *"Existing rows break a new NOT NULL column without a default"* — false mechanism
  for 4a.
- Current tree (`engine.ts:82`): attribution keys on the tracked failing statement
  (`verification.failingStatement`, from `execScriptTracked` index, `:446`/`:495`) —
  `/add\s+column/` → new-column title; `/set\s+not\s+null/` or the
  `violates not-null constraint` message shape → existing-NULLs title; otherwise a generic
  title with the verbatim message. This is the correct discriminator. (Confirmed live by
  importing the real `categorizeError`: the `contains null values` shape without a statement
  now yields generic *"Existing data breaks a NOT NULL requirement"*, not the false specific
  title; 57014 yields `execution-failure` as noted in item 2.)

### Residuals + fix recipe for lead

1. **Multi-action ALTER**: `ALTER TABLE t ADD COLUMN w int, ALTER COLUMN v SET NOT NULL`
   matches the `add column` regex first, but may fail on the `SET NOT NULL` action.
   Recipe: if both patterns match one statement, fall back to the generic title.
2. **Case 4c wording**: the `violates not-null constraint` branch cause says the column
   "contains NULL values" — for an INSERT during the migration the mechanism is the migration
   *writing* NULL/omitting the column, there may be no pre-existing NULLs. Recipe: special-case
   that message shape with cause "…because a row written by the migration leaves column …
   NULL (SQLSTATE 23502, detail: …)". Category stays `not-null-violation`.
3. Keep requiring the failing statement for any specific 23502 title; never attribute from
   message shape alone (4a ≡ 4b proves message-only attribution is unsound).

---

## 5. Deferred constraints — `SET CONSTRAINTS ALL IMMEDIATE` outside a transaction

**Verdict: already safe against false claims. Severity: Low–Medium** (a valid-in-transaction
fixture can escape verification as `worker-failed`; freshMode search loses coverage).

Schema for all probes: `p(id int PRIMARY KEY)`,
`c(id int PRIMARY KEY, pid int REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED)`.

### Proof

```js
// probe-5.mjs (four fresh DBs; key excerpts)
```

```text
=== 5a autocommit ===
autocommit INSERT violating deferred FK: ERROR {"code":"23503","message":"insert or update on table \"c\" violates foreign key constraint \"c_pid_fkey\"","detail":"Key (pid)=(999) is not present in table \"p\"."}
c after autocommit insert attempt: []                                  ← checked at implicit commit, row NOT stored
SET CONSTRAINTS ALL IMMEDIATE (autocommit): OK                         ← no-op success (PG warning, not surfaced by exec)
c after SET CONSTRAINTS: []
=== 5b explicit txn ===
INSERT in txn: OK
SET CONSTRAINTS ALL IMMEDIATE in txn: ERROR {"code":"23503", …same message/detail…}   ← fires HERE, txn aborted
c after rollback: []
=== 5c explicit txn + COMMIT ===
COMMIT with deferred violation: ERROR {"code":"23503", …}              ← fires at COMMIT instead
=== 5d child-before-parent across statements ===
txn:        INSERT child (1,7) OK; INSERT parent (7) OK; SET CONSTRAINTS OK; COMMIT OK; c=[{1,7}]
autocommit: INSERT child (1,7) ERROR 23503 "Key (pid)=(7) is not present in table \"p\"."
            INSERT parent (7) OK; SET CONSTRAINTS OK; c=[]
```

Answers to the assignment questions:

- **Outside a transaction, `SET CONSTRAINTS ALL IMMEDIATE` is a successful no-op** (PostgreSQL
  emits a WARNING, "SET CONSTRAINTS can only be used in transaction blocks", which PGlite's
  `exec` does not surface as an error). It checks nothing — but in autocommit there is also
  nothing pending to check: each statement's implicit commit already ran deferred triggers,
  so a violating row was rejected at INSERT time (5a) and never stored.
- **Rows inserted in an explicit transaction are checked at the `SET CONSTRAINTS` statement**
  (23503, transaction aborted, rollback required — 5b), or at `COMMIT` if not forced (5c).

### Code trace — where the engine stands

- Rollback trials (`trial`, `:392`): inserts + `SET CONSTRAINTS` all inside `BEGIN` → correct
  deferred semantics (5b). A deferred-violating fixture is rejected as `insertOk:false`. ✔
- `verifyFresh` fixture stage (`:488`): inserts are *autocommit per statement*, then
  `SET CONSTRAINTS` with no transaction open → the no-op of 5a. Two consequences:
  1. Plain violating fixtures can no longer exist at this point (minimization already filtered
     them under trial semantics, and autocommit rejects them at insert) — **no false claim**.
  2. But a fixture that is valid *within one transaction* yet invalid statement-by-statement
     (child-before-parent ordering across statements, deferred cycles — 5d) throws out of the
     bare `for (const stmt of statements) await fresh.exec(stmt)` loop (`:488`, no try/catch),
     propagates through `verifyFresh`, and lands in the `worker-failed` finish
     ("Final verification could not run") — a misclassified outcome for perfectly valid found
     fixtures. Same stricter semantics in freshMode search trials (autocommit inserts):
     child-first candidates are `rejectedBySchema` — coverage loss, not unsoundness.

### Fix recipe for lead

Minimal (safe, no contract change): wrap the insert loop + `SET CONSTRAINTS` in
`fixtureFails` (`:488`) in try/catch; on insert-class error return `{ failed:false, error }`
so the outcome becomes `inconclusive` ("fixture not valid under replay semantics") instead of
`worker-failed`. 

Structural (pick one canonical semantics and use it in trial, verify, and export):

- **(a) Autocommit canonical** (matches the current `reproductionSql` header): keep per-statement
  replay everywhere; rollback-trial `BEGIN` is then only an isolation device — after
  `SET CONSTRAINTS` inside the trial txn, also require the fixture to be valid when replayed
  per-statement (verifyFresh already enforces this; just stop crashing on it, per above).
- **(b) Single-transaction canonical**: wrap verify's fixture inserts in `BEGIN … COMMIT`
  around data + `SET CONSTRAINTS`, and export the same `BEGIN` in `reproductionSql` header.
  More faithful to deferred-by-design schemas; requires the reproduction-contract text update
  and care with migrations containing their own transaction control (item 3).

Recommendation: land the minimal catch now; adopt (a) explicitly (document that cross-statement
deferral fixtures are out of scope) unless deferred-FK-heavy schemas are a target use case,
in which case (b).

---

## Cross-cutting notes for the release

- **One canonical execution mode.** Items 3 and 5 are the same root cause: trial, verify, and
  the exported reproduction currently run under two different semantics. Whichever mode is
  chosen, all three must match; the reproduction header already states the contract — make
  the code obey it everywhere.
- **Determinism budget.** Item 1's fingerprint + volatile guard are the right shape; extend
  both to schema-defined volatiles and record both errors on mismatch so users can see the
  two branches (the probe in item 1 is a ready-made regression fixture).
- **Timeout honesty.** Item 2: either enforce per-statement deadlines at the adapter layer
  (discard-and-recreate DB) or stop claiming the arm bounds pathological SQL. Do not ship
  the comment as behavior.
- **Attribution needs the failing statement.** Item 4's fix (statement-index tracking in
  `execScriptTracked`) is the pattern to keep; apply the same tracked statement to any future
  categorization branch.
