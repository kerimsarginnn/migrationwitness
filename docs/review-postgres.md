# Adversarial review: can the tool still produce a FALSE verified counterexample?

Date: 2026-12-13. Scope: `src/engine/engine.ts`, `src/engine/candidates.ts`,
`src/engine/hints.ts`, `src/engine/types.ts`, against `docs/audit-postgres.md`.
Current code already contains most audit fixes (sequence snapshot/reset,
`SET CONSTRAINTS ALL IMMEDIATE` after inserts, hardened `needsFreshDatabase`,
categorize-from-real-error, and the mandatory `verifyFresh`). This review hunts
what survives those fixes.

**Replay contract used below** (the tool never states one — that itself is F4):
`reproductionSql` run against a fresh database as one script, statement by
statement in autocommit (psql default), one session. "False verified" means:
outcome `counterexample-found` where (a) that replay does not reproduce the
failure, or (b) the failure is not caused by the fixture rows merely existing
(session side effects, luck), or (c) the reported cause is wrong even though
some failure reproduces.

**Headline: yes, still possible — but narrowly.** `verifyFresh`
(`engine.ts:359-394`) now correctly kills the audit's big false-positive
classes at the *claim* level: sequence-drift artifacts (E1a), deferred-FK
`55006` artifacts (E2 shape 1), and rows leaked by an undetected `COMMIT`
cannot pass DB#2, because DB#2 is a fresh database executing exactly the
emitted statements. Those leaks now degrade to `inconclusive` /
`worker-failed` / false negatives (search poisoning), which is still serious
but is not a false *verified* claim. What survives verification:

1. **Single-sample verification of nondeterministic schemas/migrations** (F1).
2. **Session-coupled causation**: DB#2 runs fixture inserts and the migration
   on one connection, so insert-time session side effects (GUCs set by
   triggers, advisory locks, `currval`, temp-table writes) can be the real
   cause while the tool claims "fails once these records exist" (F2).
3. **Execution-granularity divergence**: trial/verify send the whole migration
   as one `exec()` string (one implicit transaction block); `reproductionSql`
   invites statement-by-statement replay. `SET LOCAL` and multi-statement
   atomicity therefore differ (F4).
4. **SQLSTATE-only attribution**: even when a failure genuinely reproduces,
   `categorizeError` invents a semantic story ("new NOT NULL constraint",
   "new CHECK") that is frequently the wrong story (F3).

Everything else found is catalogued with its *actual* blast radius, including
where `verifyFresh` downgrades a soundness bug to a completeness/robustness
bug. That distinction is the main adversarial correction to a naive reading
of the audit: probe-DB leaks are no longer launch-blocking for the verified
claim, because the claim is re-earned in a fresh DB.

## What was checked and passes

- **`reproductionSql` matches the verified statements exactly (textually).**
  `verifyFresh(statements)` is called with the minimized array
  (`engine.ts:526`), and the same array is spread into `reproductionSql`
  (`engine.ts:550-565`, spread at `:560`) and returned as
  `counterexample.statements` (`engine.ts:591`). Schema and migration are
  emitted with `.trim()` only (`:557`, `:563`). Rows↔statements lockstep is
  sound: `make()` builds statements by mapping rows 1:1
  (`candidates.ts:324-330`), and minimization filters both arrays by the same
  index (`engine.ts:506-507`). Caveats are F4 (session/granularity semantics
  are not part of the text) and F11 (displayed `rows` are intended values,
  not stored values).
- **Deferred-FK insert validity in the fast path.** `SET CONSTRAINTS ALL
  IMMEDIATE` after inserts (`engine.ts:323`) closes audit E2 for search, and
  DB#2's autocommit inserts close it for verification. Residuals are F7.
- **Hints cannot fabricate a claim.** `parseHints` only orders/narrows
  generation; trial and `verifyFresh` execute real PostgreSQL. Mis-parsing is
  wasted-but-safe for soundness (F13 discusses the completeness exception).
- **Categorization input.** Title/cause category now derives from the
  *verified* error, not the generator hint (`engine.ts:548`). F3 is about the
  mapping from that error, not about hint leakage.

---

## F1. Nondeterministic migration/trigger: DB#1-pass + DB#2-fail by luck is "verified"

- **Severity: High. Launch-blocking: YES.**
- **Where:** `src/engine/engine.ts:359-394` (`verifyFresh` runs DB#1 baseline
  once at `:368` and DB#2 fixture once at `:385`); search trial at
  `engine.ts:328`.
- **Scenario:**

```sql
CREATE TABLE t (v TEXT);
-- migration: fails with probability 1/2 regardless of data
DO $$BEGIN
  IF random() < 0.5 THEN RAISE EXCEPTION 'boom'; END IF;
END$$;
```

Empty trial passes ~50% of runs, some candidate trial fails ~50%, DB#1 passes
~50%, DB#2 fails ~50% → `counterexample-found` with a fixture that has nothing
to do with the failure; replay is a coin flip. `DB#1 pass ∧ DB#2 fail` on two
*different* databases, sampled once each, does not establish data-dependence
for any volatile construct. Same shape with a volatile trigger rewriting
`NEW` (`random()`, `clock_timestamp()`), a volatile column default affected
by omitted columns, or a time-boundary migration (`CHECK (created_at <
clock_timestamp())`) where DB#1 and DB#2 straddle the boundary.
- **Fix:** verify repeatedly (≥3× each of DB#1/DB#2) and require baseline-pass
  every time, fixture-fail every time with the same SQLSTATE/constraint;
  additionally scan schema+migration for volatile functions
  (`random`, `clock_timestamp`, `txid_current`, `now` in comparisons,
  `provolatile='v'` functions/triggers in `pg_proc`) and downgrade to
  `inconclusive` with a nondeterminism note when present. A single sample is
  a sample, not a proof — the word "verified" in the UI promises proof.

## F2. Session-coupled causation: the INSERT's side effects, not the rows, break the migration

- **Severity: High. Launch-blocking: YES.**
- **Where:** `src/engine/engine.ts:380-385` (DB#2: schema, fixture inserts and
  migration all on one adapter/session, no session reset between `:382` and
  `:385`); same structure in trial `runOn` (`engine.ts:317-328`). DB#1 never
  inserts, so trigger side effects never fire there — the DB#1/DB#2 difference
  is *either* stored rows *or* session state left by executing the inserts.
- **Scenario (deterministic, reproduces in DB#2 and in a one-session replay,
  passes the moment the migration runs in its own connection — the normal
  deployment shape, where data already exists):**

```sql
CREATE TABLE t (v TEXT);
CREATE FUNCTION bump() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('mw.bad', '1', false); RETURN NEW; END $$;  -- session-level
CREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW EXECUTE FUNCTION bump();
-- any candidate INSERT INTO t ... fires bump()
-- migration:
DO $$BEGIN
  IF current_setting('mw.bad', true) = '1' THEN
    RAISE EXCEPTION 'flag set' USING ERRCODE = '23514';
  END IF;
END$$;
```

DB#1: no insert → flag unset → passes. DB#2: fixture insert sets the session
GUC → migration raises `23514` → `verifyFresh` ok → result claims an existing
row violates a new CHECK (F3 doubles the error). Stored rows are irrelevant;
deleting them in a separate session changes nothing. The same hole works via:
trigger/migration `pg_advisory_lock` (session lock survives, `pg_try_advisory_lock`
branch differs), trigger writing a schema temp table that the migration then
reads/raises on, and `currval('seq')` depending on which inserts ran earlier
in the session (including `currval` planted by the sequence-reset exec, F9).
- **Fix:** between fixture inserts and migration in DB#2, reset session state
  (`RESET ALL`, `DISCARD SEQUENCES`, `SELECT pg_advisory_unlock_all()`,
  `DEALLOCATE ALL`) — noting `DISCARD ALL` also drops temp tables, so schema
  temp tables are the hard case. PGlite exposes one connection per DB
  (`types.ts:104-115` `DbAdapter`), so true two-connection verification
  (fixture session ends, migration session begins) is unavailable in-browser;
  at minimum, statically flag schemas/migrations using `set_config`,
  `pg_advisory_*lock`, `currval/lastval`, or temp-table-writing triggers
  (`pg_trigger`/`pg_proc.prosrc` scan) and downgrade those claims to
  `inconclusive` with a "session-coupled" note. Also state the replay
  contract in the `reproductionSql` header (F4).

## F3. Attribution: SQLSTATE → story mapping asserts a "new constraint" it cannot know

- **Severity: High (wrong cause presented as fact). Launch-blocking: YES**
  (existence may be true; the headline cause is fabricated).
- **Where:** `src/engine/engine.ts:45-118` (`categorizeError`), esp. `23502`
  (`:55-60`), `23505` (`:61-66`), `23514` (`:67-72`), `23503` (`:73-78`),
  `22001` (`:81-86`), `22P02/22007/22008` (`:92-100`), dead case `'23502 '`
  at `:79` (unreachable after `:55`; evidence the intended distinct path was
  never implemented).
- **Scenarios (all pass `verifyFresh`: DB#1 empty passes, DB#2 fails):**

```sql
-- (a) 23502 ADD COLUMN, not SET NOT NULL — prompt's case
CREATE TABLE t (v TEXT);
ALTER TABLE t ADD COLUMN c INT NOT NULL;   -- any existing row → 23502 'column "c" contains null values'
-- Reported: "Existing NULLs break the new NOT NULL constraint … contains NULL values".
-- There were no NULLs; column c did not exist. Fix implied (clean NULLs) is wrong;
-- real fix is a DEFAULT/backfill. Same code as genuine SET NOT NULL on a
-- pre-existing nullable column with a NULL row — indistinguishable to this switch.

-- (b) 23502 from the migration's own DML under an ORIGINAL constraint
CREATE TABLE dest (id INT PRIMARY KEY, v TEXT NOT NULL);
-- migration: INSERT INTO dest SELECT id, note FROM src;  -- src.note is NULL
-- Reported: existing NULLs break the new NOT NULL constraint (on dest).
-- No constraint changed; the migration copied a NULL into an old constraint.

-- (c) 23514/23505/23503 from migration DML violating ORIGINAL constraints
ALTER TABLE t ADD CONSTRAINT ck NEW CHECK (true);       -- passes
UPDATE t SET v = 'x';                                    -- violates ORIGINAL check → 23514
-- Reported: "an existing row violates the new CHECK constraint". Variants:
-- INSERT duplicating an existing PK → 23505 'collide under the new uniqueness rule';
-- INSERT ... SELECT orphan under an existing FK → 23503 'break the new foreign key'.
```

`categorizeError` has `err.constraint/table/column` available (`types.ts:5-14`,
populated in `toPgError`, `types.ts:124-139`) but never checks whether that
constraint is one the migration introduced, whether the column pre-existed,
or whether the error table is even a fixture table (see also F11). DB#1/DB#2
proves *data-dependent failure*, full stop; everything past that in the switch
is invention.
- **Fix:** make title/cause quote the raw PostgreSQL message/detail/constraint
  ("migration failed with SQLSTATE 23502: column \"c\" of relation \"t\"
  contains null values") and only use the semantic templates when the blamed
  constraint/column is positively identified as migration-introduced (e.g.
  constraint name parsed from the migration DDL, or `err.column` absent from
  the original schema for the ADD COLUMN case). Delete the dead `'23502 '`
  branch.

## F4. Granularity: verify/trial send the migration as ONE exec string; reproduction is replayed per-statement

- **Severity: Medium-High. Launch-blocking: YES for the `SET LOCAL` FP;
  the `CONCURRENTLY` half is a false-negative (below).**
- **Where:** migrations executed as a single `adapter.exec(req.migrationSql)`
  at `engine.ts:328` (trial), `:368` (DB#1), `:385` (DB#2); `DbAdapter.exec`
  is a bare passthrough (`src/engine/worker.ts` factory, `exec: db.exec(sql)`).
  `reproductionSql` (`engine.ts:550-565`) is a text script with no stated
  client contract — no `BEGIN`, no `--single-transaction`, no "run as one
  query" instruction.
- **Why it matters:** PostgreSQL treats a multi-statement simple-query string
  as one implicit transaction block. Statement-by-statement autocommit
  (psql/GUI default) is a different execution. Two concrete divergences:
  1. **`SET LOCAL` FP.** Schema sets a session `search_path`; migration's
     `SET LOCAL` is effective in trial/DB#2 (inside BEGIN / implicit block)
     and a no-op warning in per-statement replay:

```sql
CREATE SCHEMA app; CREATE TABLE app.t (v TEXT); CREATE TABLE public.t (v TEXT);
-- schemaSql also: SET search_path = public, app;   (plain session SET: persists
-- in probe, DB#1 and DB#2, and in a one-session replay; fixture INSERTs are
-- schema-qualified ("app"."t"), so generation is unaffected either way)
-- fixture: INSERT INTO "app"."t" (v) VALUES ('bad');
-- migrationSql:
SET LOCAL search_path = app, public;
ALTER TABLE t ADD CONSTRAINT ck CHECK (v <> 'bad');
```

     Trial/DB#2: `SET LOCAL` applies (inside BEGIN / implicit block) →
     `ALTER TABLE t` resolves to `app.t` → fails on the fixture → verified.
     Per-statement psql replay in one session: the plain session
     `search_path = public, app` from the schema still stands, `SET LOCAL`
     warns and no-ops → `ALTER TABLE t` resolves to empty `public.t` →
     passes. (A client that submits the whole script as one Query string
     reproduces the failure — which is precisely the problem: the verdict
     depends on an unstated client behaviour.)
  2. **`CREATE INDEX CONCURRENTLY` FN.** In a multi-statement one-string exec,
     CIC cannot run inside the implicit transaction block, so a migration
     like `CREATE INDEX CONCURRENTLY ...; ALTER TABLE ...` fails in
     trial/DB#1 with a transaction-block error → `migration-fails-empty`
     before search, although psql replay works fine. `needsFreshDatabase`
     detecting `concurrently` does not fix this: fresh-mode trials still use
     one whole-string `exec` (`engine.ts:328` via `runOn`).
- **Fix:** pick one contract and make verify ≡ repro. Either (i) split the
  migration into top-level statements (dollar-quote aware) and `exec` them
  sequentially in trial-fresh/DB#1/DB#2, matching autocommit replay; or
  (ii) wrap `reproductionSql` in `BEGIN; ... COMMIT;` and state "run as a
  single transaction" in the header, and execute verifyFresh under the same
  wrapping. Option (i) additionally fixes atomicity/error-stop divergence
  (one-string exec stops at first error and rolls back earlier DDL;
  per-statement replay leaves earlier DDL committed and continues).

## F5. Minimization "same-SQLSTATE = same failure" is neither same-failure nor checked at verify time

- **Severity: Medium. Launch-blocking: NO** (existence is still fresh-proven;
  minimality and original-error identity are not).
- **Where:** `src/engine/engine.ts:511` (`r.migrationError.code ===
  currentError.code`, comment "same failure identity" at `:509-510`),
  `currentError` overwritten at `:514`; `verifyFresh` (`:385-388`) accepts
  *any* error code.
- **Scenarios:**
  1. **Identity drift across statements.** Migration:
     `ALTER TABLE a ADD CHECK (v<>'bad'); ALTER TABLE b ADD CHECK (w<>'evil');`
     Candidate `[a.bad, b.evil]` fails at statement 1 (`23514`). Removing
     `a.bad` still fails (`23514`, statement 2, on `b.evil`) → subset accepted
     as "the same failure". The minimized fixture proves a *different*
     statement's failure; explanation still narrates the original candidate
     label/strategy (`engine.ts:567-571`). The claim reproduces, but
     "minimized version of the found failure" is false.
  2. **Undefined-code bypass.** `toPgError` sets `code` only for string codes
     (`types.ts:124-139`). Two codeless errors (adapter/worker-level failures
     surfaced as `migrationError` at `engine.ts:330-331`) compare
     `undefined === undefined` → accepted regardless of message, table or
     constraint.
  3. **Verify-stage drift.** A subset that fails with `23514` on the probe DB
     may fail with a different code in DB#2 (volatile defaults, F1); nothing
     compares codes there. Final title/cause honestly use the DB#2 error, so
     this is narrative drift, not a false claim.
- **Fix:** compare a failure identity tuple `(code, constraint, table, column)`
  with `code !== undefined` required; if identity changes during minimization,
  restart/report against the new identity explicitly.

## F6. verifyFresh uncaught exceptions: fixture/schema failures become `worker-failed`, not a verdict

- **Severity: Medium. Launch-blocking: NO** (no claim emitted; wrong outcome).
- **Where:** DB#1 schema exec unguarded (`engine.ts:366`, only the migration
  exec at `:368` is try/caught); DB#2 fixture inserts unguarded
  (`engine.ts:382`); caller maps any throw to `worker-failed`
  (`engine.ts:526-535`).
- **Scenarios:**
  1. Legitimate deferred pattern found by the fast path (child inserted
     before parent, flushed by `SET CONSTRAINTS` at `engine.ts:323` — see F7):
     in DB#2 the first autocommit insert throws `23503` → whole verification
     throws → user sees "Final verification could not run / internal failure"
     for what is actually "fixture invalid under autocommit replay".
  2. Schema with a volatile seed (`INSERT ... VALUES(random-uuid)` into a
     UNIQUE column) succeeds on the probe, collides in DB#1's schema exec →
     `worker-failed`, although the probe already proved the schema applies.
- **Fix:** catch fixture-insert errors → `{ok:false, baselineOk:true,
  fixtureError}` → `inconclusive` with that error; catch DB#1 schema errors →
  distinguish "baseline DB could not be built" from migration failure.

## F7. Deferred constraints: fresh-mode/DB#2 placement is a no-op flush; post-migration flush still missing

- **Severity: Medium. Launch-blocking: NO** (false negatives + mode inconsistency;
  DB#2 autocommit is stricter than the fast trial, never laxer, for inserts).
- **Where:** trial flush `engine.ts:323`; fresh-mode trial `:336-344` (fresh DB,
  no `BEGIN` — inserts autocommit via `runOn` `:317-321`, so `:323` is outside
  a transaction block and only warns); `verifyFresh` DB#2 `:382-383` (same
  no-op, despite the comment "fixture (deferred constraints forced)").
  No post-migration flush anywhere (`:328`, `:385`) — audit RT-13 remains open.
- **Scenarios:**
  1. **Child-before-parent fixture** (legal under an `INITIALLY DEFERRED` FK,
     the pattern the fast trial's flush exists to preserve):

```sql
CREATE TABLE parent (id INT PRIMARY KEY);
CREATE TABLE child (id INT PRIMARY KEY,
  parent_id INT REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
-- statements: INSERT INTO child VALUES (1, 1); INSERT INTO parent VALUES (1);
```

     Fast trial: accept (flush after both). Fresh-mode trial and DB#2:
     first autocommit insert fails `23503` (freshMode: candidate silently
     rejected; DB#2: F6 throw). Generation currently orders parents first
     (`candidates.ts:294-312`), so reachability is narrow — but the three
     paths implement three different validity contracts, and the comments
     claim one.
  2. **Migration's own deferred orphan (RT-13):** migration DML inserts an
     orphan under an original/new deferred FK and the string ends without
     `COMMIT`. Fast trial: rolled back, never fires → missed counterexample.
     Fresh/DB#2 one-string exec: implicit commit at string end fires it →
     caught *only if* search ever reaches verifyFresh. With explicit
     `BEGIN; ...; COMMIT;` it fires at COMMIT in all paths (correct).
- **Fix:** decide the contract (F4's choice): either wrap fixture+flush in
  `BEGIN … SET CONSTRAINTS ALL IMMEDIATE … COMMIT` in DB#2 *and* in
  `reproductionSql`, or drop the claim that DB#2 "forces" anything and treat
  autocommit as canonical (then remove the fast-path-only acceptance).
  Independently, add a post-migration `SET CONSTRAINTS ALL IMMEDIATE` in
  trial (mapped to `migrationError`) and after the migration exec in DB#2
  (flushes a still-open migration transaction; a committed one already fired).

## F8. Rollback-trial leaks that survive: transaction control the detector still misses poisons the probe

- **Severity: High for search integrity. Launch-blocking: NO** — `verifyFresh`
  fresh DBs contain the damage to `inconclusive`/false-negative outcomes; a
  leaked-row artifact cannot pass DB#2 because DB#2 re-executes exactly the
  emitted statements from a clean schema. It *can* waste the whole budget.
- **Where:** `src/engine/hints.ts:286-294` (`needsFreshDatabase`),
  `engine.ts:208` (freshMode computed from migration text only), fast trial
  `BEGIN`/`ROLLBACK` at `engine.ts:345-355`.
- **Residual misses (regex is `(^|;)\s*(begin|commit|end)\b` + `concurrently` +
  `start transaction`, on comment-stripped text with literals intact):**
  1. **`ROLLBACK;` / `ABORT;` in the migration.** Not in the regex. In a fast
     trial, `ROLLBACK` ends the engine's transaction (fixture inserts undone),
     and every following migration statement autocommits *into the probe DB* —
     persistent DDL drift (added constraints/columns) that the stale
     introspected `meta` knows nothing about. Later trials insert against a
     schema that no longer matches generation assumptions.
  2. **Transaction control reached through schema-defined routines.** The scan
     covers `migrationSql` only (`engine.ts:208`). A procedure/function defined
     in `schemaSql` whose body commits, invoked as
     `CALL p(); ALTER ...`, is invisible to the detector. Detection inside
     plpgsql bodies is also incidental, not semantic: the `;`-anchor happens
     to catch `COMMIT; END` (via `END`) but misses e.g. `$$BEGIN COMMIT; ...`
     forms where no `;` precedes the keyword.
  3. **False positives are safe but expensive:** `';commit'` inside a string
     literal forces fresh-per-trial (~0.6–0.8 s per DB creation, audit §5.1)
     → timeouts at budget 200. Soundness-safe, availability-hostile.
- **Fix:** add `rollback|abort` now; replace the regex with a statement-token
  scan (begin/commit/end/rollback/abort/prepare transaction) over both
  migration text *and* `pg_proc.prosrc` for routines the migration could call,
  and treat any hit (or any `CALL`) as freshMode. Belt-and-braces: after each
  fast trial, assert probe invariants (row counts per table unchanged,
  `pg_constraint` count unchanged) and rebuild the probe DB on violation —
  cheap insurance that turns silent poisoning into a visible rebuild.

## F9. Sequence reset: snapshot loses `is_called`, reset errors are swallowed, post-snapshot sequences are never reset

- **Severity: Medium. Launch-blocking: NO** (DB#2 sequences are pristine;
  mismatch churns search/minimization into `inconclusive`, never into a
  verified claim — except via F1/F2-style session coupling).
- **Where:** `src/engine/engine.ts:264-282` (snapshot selects `seqstart`,
  `last_value`; no `is_called`/`seqcache`), reset `:279-282`
  (`db.exec(all resets joined by ';')).catch(() => undefined)`), snapshot
  failure swallowed `:277-279`, yet the user-facing note unconditionally
  claims sequence state "restored" (`:290-293`).
- **Scenarios:**
  1. **Off-by-one for `setval(..., false)` schemas** (the standard post-COPY /
     seed idiom `SELECT setval('t_id_seq', 500, false)`): `pg_sequences.last_value`
     is 500 with `is_called=false`, code emits `setval(...,500,true)` → probe
     hands out 501 first, fresh replay hands out 500. Any id-boundary migration
     (`CHECK (id < 501)`) flips between probe and DB#2 → inconclusive churn.
  2. **Partial reset:** all resets run as one exec string; if one `setval`
     fails (sequence dropped by F8-style leaked DDL, temp sequence gone after
     rollback), the simple-query string stops there and the error is swallowed
     — earlier sequences reset, later ones silently not.
  3. **Post-snapshot sequences** (created by a leaked committed migration, or
     created inside triggers) are never in `sequenceResets`.
  4. `Number(r.last_value)` loses precision beyond 2^53 for bigserial-scale
     sequences.
- **Fix:** select `is_called` (and cache) and emit `setval(v, is_called)`
  faithfully; exec resets individually with errors surfaced into `notes`;
  re-derive the sequence list if a trial commits DDL (F8 invariant check);
  pass bigint values as strings. Drop the unconditional "restored" note when
  the snapshot query failed.

## F10. Remaining cross-trial session state on the probe connection (catalogue)

- **Severity: Medium in aggregate. Launch-blocking: NO individually** for the
  verified claim (fresh DBs), **except** where the same session coupling runs
  *inside* DB#2 between fixture and migration — that is F2. Cross-trial leaks
  poison search/minimization only.
- **Where:** fast trial lifecycle `engine.ts:345-355` — between trials the
  engine does exactly `ROLLBACK` + sequence reset. No `DISCARD`, no temp-table
  or lock cleanup, no prepared-statement cleanup.
- **Leaks, each with its concrete trigger:**
  - **Session advisory locks:** migration/trigger `pg_advisory_lock(k)` is not
    transactional; it survives every rollback on the probe session. A later
    trial's `pg_try_advisory_lock(k)` branch (or a blocking lock acquisition)
    behaves differently from trial #1 and from any fresh DB.
  - **`currval`/`lastval`:** session state; the F9 reset exec itself plants
    `currval = snapshot value` for every sequence after every trial, so a
    migration reading `currval('s')` sees the snapshot value even when the
    fixture never touched that table. Fresh replay would error
    (`currval of sequence "s" is not yet defined`, `55000`) unless a fixture
    insert defined it — caught at verify by DB#1 symmetry in most shapes, see F2.
  - **Prepared statements:** schema `PREPARE`d statements and migration
    `DEALLOCATE ALL` mutate probe-session statement state, never restored.
  - **Temp tables:** schema temp tables persist for the probe session by
    design; a migration `CREATE TEMP TABLE` committed via an F8 leak persists
    and makes later trials fail `42P07`. Temp sequences (`pg_temp_N` schemas
    are not excluded by the snapshot query) feed F9.2.
  - **Trigger/function side effects:** *transactional* side effects (writes to
    audit tables) roll back correctly; *non-transactional* ones do not —
    external calls via `dblink`/extensions, file/network effects, advisory
    locks taken by trigger functions. Search fires them up to budget +
    minimization trials despite "rollback". In the shipped PGlite there is no
    `dblink`, so this is a server-adapter hazard (`DbAdapter` is generic,
    `types.ts:104-115`), not a current-browser one. Trigger `RAISE`s simply
    discard candidates as `insertOk:false`, indistinguishable from constraint
    rejection (silent false negatives, audit §3.4 still applies).
  - **Plain `SET` inside a trial correctly reverts on rollback** (audit E3a) —
    not a leak; `SET LOCAL` divergence is F4, not cross-trial.
- **Fix:** token-scan schema+migration for
  `pg_advisory| currval|lastval|dblink|PREPARE|DEALLOCATE|CREATE TEMP|set_config`
  and force fresh-DB-per-trial when present (cost accepted, audit §5.1);
  otherwise the F8 invariant check + probe rebuild bounds the damage.

## F11. Displayed counterexample rows/tables are intended values and fixture tables, not stored values/error table

- **Severity: Low-Medium. Launch-blocking: NO** (narrative accuracy).
- **Where:** `affected` from fixture rows (`engine.ts:549`), summary
  "fails once these … record(s) exist in ${affected}" (`:577-580`), `rows`
  mapped from `candidate.rows` intended values (`:592-597`); engine never
  `SELECT`s stored rows back.
- **Scenario:** a `BEFORE INSERT` trigger rewrites `NEW.v` (upper-casing,
  defaulting, audit-column stamping). DB#2 stores the rewritten row and the
  failure is real, but the UI shows the pre-trigger values (and omits
  auto/identity columns entirely, since `baseline()` omits them,
  `candidates.ts:274-288`). Likewise a failure on table `dest` (migration
  DML) is summarised as records existing "in src" (the fixture table).
- **Fix:** in DB#2, `SELECT` back the fixture rows (by PK/`RETURNING`-equivalent
  re-query) and display stored values with a "modified by trigger/default"
  note; derive affected tables from `verifiedError.table` union fixture tables.

## F12. `baselineHasData` misses real seed data; empty-trial early exit still terminally masks data-dependent failures

- **Severity: High for outcome honesty. Launch-blocking: NO** for false-verified
  soundness — `baselineHasData` gates only labels/notes (`engine.ts:151-154`,
  `:303-305`), and DB#1 uses the actual schema (`:366`), so a missed seed
  cannot manufacture attribution to generated rows. It *can* mislabel a
  verified result "succeeds against the baseline (empty database)".
- **Where:** `src/engine/engine.ts:39-44` (three regexes over comment-stripped
  text, literals preserved); early exit `:398-412` (audit P1-3 still unfixed).
- **Misses (heuristic says "empty database", schema actually seeds rows):**

```sql
MERGE INTO t USING s ON t.id = s.id WHEN NOT MATCHED THEN INSERT VALUES (1, 'bad');  -- no INSERT INTO
DELETE t WHERE id = 1;                                                                 -- FROM is optional in PG
SELECT seed_t();                                                                       -- function inserts
CREATE TABLE t AS SELECT * FROM src;                                                   -- CTAS copies rows
-- DO $$BEGIN EXECUTE 'INS' || 'ERT INTO t VALUES (1)'; END$$;                        -- assembled dynamically
```

  False positives (says "contains data", schema applies no rows): `INSERT`
  inside a never-called function definition; a default literal
  `'delete from t'`.
- **Masking scenario (early exit):**

```sql
CREATE TABLE t (v TEXT);
-- migration:
DO $$BEGIN IF NOT EXISTS (SELECT 1 FROM t) THEN RAISE EXCEPTION 'need rows'; END IF; END$$;
ALTER TABLE t ADD CONSTRAINT ck CHECK (v <> 'bad');
```

  Empty trial fails at the guard → `migration-fails-empty`, candidates never
  run, although `v='bad'` is a genuine data-dependent counterexample. With a
  schema seed row `INSERT INTO t VALUES ('bad')` the same exit fires and the
  summary ("fails even without generated data … data-independent") is wrong
  twice over if F12's regex missed the seed (`MERGE` form above).
- **Fix:** replace the regex with ground truth — after applying the schema on
  the probe, `SELECT count(*)` per user table; `baselineHasData = any > 0`.
  Remove the terminal early exit: record the empty failure, still search, and
  let a `verifyFresh`-proven fixture outrank it (else report
  `migration-fails-empty` with candidates-tested count). This also fixes
  RT-12-style seed counterexamples.

## F13. Hint mis-parsing: soundness-safe, completeness-unsafe (wrong-table narrowing + budget burn)

- **Severity: Medium (false `no-counterexample` assurance). Launch-blocking: NO**
  for false-verified; the outcome text does hedge ("NOT proof", `engine.ts:484-497`).
- **Where:** `src/engine/hints.ts:88-230` (`parseHints`), `:286-294`
  (`needsFreshDatabase`, see F8); narrowing at `candidates.ts:355-357`
  (`tablesToProbe = targetedTables` when any hint exists) and generic loop
  `candidates.ts:513+`; name fallback `candidates.ts:222-232`
  (`table()` bare-name / `split('.').pop()` match).
- **Mis-parses (all wasted-but-safe for soundness — trial/verify are ground truth):**
  - `CREATE UNIQUE INDEX ... ON ONLY t (...)` — capture expects the table
    immediately after `ON`; `ONLY` breaks it → no hint.
  - Multi-action `ALTER TABLE t ADD COLUMN ..., ALTER COLUMN c SET NOT NULL`
    — the `alter table t alter …` adjacency pattern misses later actions.
  - `ADD COLUMN a ... NOT NULL, ADD COLUMN b ... DEFAULT ...` in one statement:
    the ADD-COLUMN regex spans `[^;]*` and sees the sibling `DEFAULT` → hint
    skipped (`hints.ts` add-column-not-null branch).
  - `ALTER COLUMN c TYPE double precision` — type capture grabs only `double`;
    type-change generator falls back to boundary pool (wasted, safe).
  - `seed-condition` splits WHERE on `AND` only: `a=1 OR b=2` yields a partial
    condition set → candidates may not satisfy the actual copy predicate.
  - `checkViolation` (`hints.ts:232-284`) on compound expressions
    (`a + b > 10`, `v <> 'lit'` non-empty) invents a single-column violating
    value that does not violate — wasted trials only.
- **The unsafe-for-completeness path:** one misparsed hint whose table name
  resolves to nothing (or resolves via bare-name fallback to the *wrong*
  same-named table in another schema) makes `tablesToProbe` contain only that
  name. Generic candidates for the real tables are then never generated
  (`candidates.ts:513` loop `continue`s on unresolved names), and hint
  candidates can burn the entire budget (attempts capped at `budget`,
  `engine.ts:430+`) → `no-counterexample`/`inconclusive` despite an easily
  findable generic counterexample. Provenance also leaks: `targetedHints`
  labels and `generatorAttempt` (`engine.ts:206`, `:583`) present the
  misparsed hint text as what was attempted.
- **Fix:** `tablesToProbe = (hint tables ∩ resolved tables) ∪ all tables`
  (generic coverage never narrowed away); drop unresolved hint tables from
  `targetedTables`; reserve a budget slice for generic candidates so hint
  spam cannot starve them.

## F14. Candidate-generation blind spots that remain wasted-but-safe

- **Severity: Low. Launch-blocking: NO.**
- **Where:** `candidates.ts:274-288` (`baseline`), `:294-312` (`parentsFor`),
  `:257-259` (`isIdentityAlways`).
- Overrides targeting generated columns are silently dropped (loop iterates
  only `settableCols`; a `SET NOT NULL` hint on a generated column produces a
  plain filler row mislabelled as targeted — audit RT-10 still open).
  `GENERATED ALWAYS` identity parents are now omitted rather than rejected
  (`:279`), but `parentsFor` still stamps the child's FK with the *intended*
  explicit parent id, so the auto-generated parent id mismatches and the
  candidate is FK-rejected — every such candidate wasted. Both are pure
  false-negative/budget-burn; `verifyFresh` is unaffected.
- **Fix:** translate generated-column targets into base-column constraints
  where possible or skip with a note; for `ALWAYS` parents use
  `OVERRIDING SYSTEM VALUE` (audit-verified) or capture the generated id.

---

## Severity summary

| # | Finding | Effect if unfixed | Soundness (false verified)? |
|---|---------|-------------------|------------------------------|
| F1 | Single-sample verify of nondeterministic migration/trigger | Coin-flip "verified" claims | **Yes** |
| F2 | Session-coupled causation (trigger GUC/lock/currval/temp) | Failure caused by insert side effects, claimed as row existence | **Yes** |
| F3 | SQLSTATE→story attribution (23502 ADD COLUMN vs SET NOT NULL, own-DML vs new constraint) | Wrong headline cause on true failures | **Yes (cause)** |
| F4 | Whole-string exec vs per-statement replay (`SET LOCAL` FP; CIC FN) | Verdict depends on unstated client contract | **Yes (`SET LOCAL`)** |
| F5 | Minimization same-SQLSTATE identity drift; verify accepts any code | "Minimized same failure" narrative false | No (existence fresh-proven) |
| F6 | verifyFresh uncaught schema/fixture exceptions → `worker-failed` | Wrong outcome taxonomy | No |
| F7 | Fresh-mode/DB#2 deferred flush is no-op; no post-migration flush | Deferred patterns mode-dependent; RT-13 missed in fast path | No (FN) |
| F8 | Undetected `ROLLBACK`/`ABORT`/routine-mediated txn control | Probe poisoning, budget burn | No (contained by verifyFresh) |
| F9 | Sequence snapshot `is_called` loss, swallowed partial resets | Search/verify mismatch churn → inconclusive | No |
| F10 | Cross-trial advisory locks/currval/prepared/temp/external trigger effects | Search poisoning; external side effects on server adapters | No (inside DB#2: see F2) |
| F11 | Displayed rows = intended values; affected tables = fixture tables | Misleading fixture presentation | No |
| F12 | `baselineHasData` regex misses; terminal empty-trial early exit | False "empty database" labels; masked counterexamples | No (DB#1 uses real schema) |
| F13 | Hint mis-parse + table narrowing | Starved search → false `no-counterexample` assurance | No |
| F14 | Generated-column overrides dropped; `ALWAYS` parents mismatch | Wasted budget | No |

## Launch-blocking list

Criterion: blocks shipping the **`counterexample-found` claim as "verified"**.

- **F1 nondeterministic single-sample verification — YES.** Repeat-verify or
  volatility-gate before claiming.
- **F2 session-coupled causation — YES.** Reset/isolate session state between
  fixture and migration in DB#2, or detect-and-downgrade; state the replay
  session contract.
- **F3 SQLSTATE-only attribution — YES.** Report the raw error; assert
  "new constraint" semantics only when positively identified.
- **F4 exec-granularity contract — YES.** Make `verifyFresh` execute exactly
  what `reproductionSql` prescribes, and print that prescription in the header.
- **F5 minimization identity — NO.** Fix soon (tuple identity, require code);
  existence of the reported failure is still fresh-proven.
- **F6 verifyFresh exception taxonomy — NO.** No claim is emitted today.
- **F7 deferred placement / post-migration flush — NO.** False negatives and
  path inconsistency, not false claims.
- **F8 residual txn-control detection — NO** for the verified claim (fresh DBs
  contain it); **YES** as a reliability follow-up — probe poisoning silently
  eats budgets.
- **F9 sequence snapshot fidelity — NO.** Contained by `verifyFresh`.
- **F10 cross-trial session leaks — NO** individually (F2 covers the DB#2
  instance). Server-adapter external side effects deserve their own gate.
- **F11 rows/affected-tables presentation — NO.**
- **F12 baseline heuristic + empty early exit — NO** for false-verified;
  **YES** for outcome honesty if `migration-fails-empty`/`no-counterexample`
  are presented as assurance (fix is cheap: row-count baseline + remove exit).
- **F13 hint narrowing — NO** for false-verified; fix the union-with-all-tables
  narrowing before trusting negative results.
- **F14 generated/identity generation gaps — NO.**

Bottom line: the post-audit `verifyFresh` design works — probe-side leaks no
longer mint false verified counterexamples. The remaining false-verified risk
has moved up a layer: **what DB#2 proves is "this fixture, executed this way,
on this connection, this time, failed for some reason"** — and F1–F4 are the
gaps between that sentence and "these existing records break this migration
for this reason", which is what the UI claims.
