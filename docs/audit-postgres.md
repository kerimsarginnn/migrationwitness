# Audit: PostgreSQL trial isolation in the engine

Date: 2026-12-13. Scope: `src/engine/engine.ts`, `src/engine/candidates.ts`,
`src/engine/hints.ts` (plus `sql.ts`/`worker.ts` only where they define what
`exec` means). Question: can a rolled-back trial on the probe database produce
a verdict that a fresh database — the thing `reproductionSql` asks the user to
run — would not produce?

**Answer: yes, in both directions.** Sequences are not transactional, deferred
constraints are never checked because trials never commit, transaction-control
statements the fresh-mode detector misses can commit candidate rows into the
probe database, and the empty-database early exit can mask real
counterexamples. Every claim below is backed by an executable experiment run
against PGlite (the same PostgreSQL the worker uses, `src/engine/worker.ts`),
replicating the fast-path `trial()` structure exactly:

```ts
BEGIN; <candidate statements>; <migrationSql>; ROLLBACK   // never COMMIT
```

Experiment scripts were throwaway (`/tmp/audit-pg-exp*.mjs`, imports of the
repo's `@electric-sql/pglite`), outputs pasted verbatim (trimmed only of
blank lines).

## How a trial works today

- `engine.ts:84` — schema applied **once** on a single probe `DbAdapter`;
  introspected at `engine.ts:96` (`candidates.ts:36ff` reads tables/columns/FKs/enums only).
- `engine.ts:72` — `freshMode = needsFreshDatabase(migrationSql)`. Fresh mode
  (`engine.ts:108-127`) creates a new DB, reapplies schema, runs inserts,
  runs migration, closes — no transaction, no commit check either.
- Fast path (`engine.ts:129-153`), under the comment at `engine.ts:129-130`
  *"so every trial starts from exactly the post-schema state"*: `BEGIN`,
  candidate inserts, `db.exec(req.migrationSql)` (`engine.ts:142`), `ROLLBACK`.
  A verdict requires `insertOk && migrationError` (`engine.ts:205`).
- Empty test first: `trial([])` (`engine.ts:160`); any failure returns
  `migration-fails-empty` immediately (`engine.ts:165-172`), candidates never run.
- Minimization re-runs `trial(subsetStatements)` repeatedly on the **same**
  probe DB (`engine.ts:222-237`).
- `reproductionSql` (`engine.ts:244-261`) is schema + inserts + migration with
  **no `BEGIN`** — i.e. autocommit, psql-style, in a fresh database. The audit
  criterion is therefore: *trial outcome ≡ fresh-DB autocommit replay outcome*.
  It is not, in the cases below.

`needsFreshDatabase` (`hints.ts:258-261`) is three regexes:
`concurrently`, `\bcommit\b`, `(^|;)\s*begin\b` (comments stripped by
`sql.ts:31-35`, string literals are *not* stripped — a literal `'commit'`
forces fresh mode, harmless but slower; the misses in §3.2 are not harmless).

---

## 1. Trial isolation: sequences are not rolled back

PostgreSQL sequences are explicitly non-transactional: `nextval`/`setval`
effects survive `ROLLBACK`. The fast path therefore does **not** start every
trial from the post-schema state for any schema with a sequence-backed
default — which, given `candidates.ts:171-179` (`isAutoValue`) deliberately
omits SERIAL/identity/`nextval` columns from candidate inserts, is most
schemas the tool sees.

### E1a — false positive on a repeated trial (minimization does exactly this)

```sql
-- schema
CREATE TABLE t (id SERIAL PRIMARY KEY, v TEXT NOT NULL);
-- candidate (serial omitted, as baseline() at candidates.ts:186-189 emits)
INSERT INTO t (v) VALUES ('x');
-- migration
ALTER TABLE t ADD CONSTRAINT t_id_lt2 CHECK (id < 2);
```

```
=== 1. E1a-retry sequence drift FALSE POSITIVE on REPEATED trial (minimization re-runs same candidate on probe db): CHECK(id<2) ===
  empty trial      : {"insertOk":true}
  candidate trial#1: {"insertOk":true} <- id=1, passes
  candidate trial#2: {"insertOk":true,"migrationError":"check constraint \"t_id_lt2\" of relation \"t\" is violated by some row [SQLSTATE 23514]"} <- id=2 (seq not rolled back), FAILS => engine claims counterexample
  candidate trial#3: {"insertOk":true,"migrationError":"check constraint \"t_id_lt2\" of relation \"t\" is violated by some row [SQLSTATE 23514]"} <- id=3, still fails (sticky)
  -- fresh-DB replay of emitted reproductionSql (schema; insert; migration) --
  OK    insert autocommit
    assigned id: 1
  OK    migration
  => verdict does NOT reproduce from reproductionSql: false positive
```

Trial #2/#3 is not hypothetical: minimization (`engine.ts:231`) re-runs the
found candidate's subsets on the probe DB, and any later candidate that
repeats an earlier statement shape re-runs it too. The emitted
`reproductionSql` contains no sequence state, so in a fresh DB the insert
gets `id=1` and the migration passes — the counterexample is an artifact of
probe-DB history.

Reachability, honestly: `CHECK (id < 2)` is the extreme form. The same drift
bites any migration whose outcome depends on the *value* a sequence hands out
during the trial — bounds on id/code columns, type narrowing of a serial
column, `ADD UNIQUE` on a `nextval`-defaulted column where filler collisions
depend on the counter. The targeted-hint generator often sets explicit values
(e.g. `checkViolation` in `hints.ts` would emit `id = 3` for `id < 2`), which
bypasses the sequence; the drift channel is the generic/omitted-value path
(`baseline` omission, `candidates.ts:187`) and multi-row candidates.

### E1b — false negative: the real counterexample is consumed by warm-up trials

```
=== 2. E1b sequence drift -> FALSE NEGATIVE: CHECK (id > 1), warm-up trials consume nextval ===
  FRESH db, candidate first: {"insertOk":true,"migrationError":"check constraint \"t_id_gt1\" of relation \"t\" is violated by some row [SQLSTATE 23514]"} <- real counterexample
  probe db after warm-up trials, same candidate: {"insertOk":true} <- MISSED
```

Engine order makes this the common case, not the edge case: the empty trial
runs first (`engine.ts:160`), then up to `budget` (default 48, max 200,
`engine.ts:38`) candidates, and only the candidate that happens to run while
the sequence still hands out the "interesting" value can fail. A candidate
tested first would be a counterexample; tested 30th it silently passes.

### E1c — false negative by collision: explicit id vs. drifted `nextval`

`parentsFor` (`candidates.ts:195-211`) inserts FK parents with an **explicit**
referenced-column value (`candidates.ts:204`,
`baseline(..., { [fk.refColumn]: v })`). If the same candidate later inserts
an auto-id row into the same table (self-FK schemas make this routine), a
drifted sequence can hand out exactly the explicit id:

```
=== 3. E1c sequence drift -> explicit-id candidate collides with nextval within same trial ===
  FRESH db: {"insertOk":true}
  after 1 warm-up trial: {"insertOk":false,"insertError":"duplicate key value violates unique constraint \"t_pkey\" [SQLSTATE 23505]"} <- candidate discarded (insertOk=false)
```

The candidate is discarded as "invalid under original schema" — no verdict,
no note. (Within one candidate this needs explicit-then-auto in the same
table; across trials only the sequence value, not the row, persists.)

### E1d — `setval` inside a trial also persists

```
=== 4. E1d setval inside a rolled-back trial also persists (non-transactional sequence state) ===
  in-txn setval(100) -> next auto id during trial: [ { nxt: 102 } ]
  first auto id AFTER rollback of setval trial : 103 (not 1 => setval/nextval were not rolled back)
```

A migration (or a default function) calling `setval` in trial *n* changes
every later trial. Verified separately that reset works from the same session
even with `CACHE 5`:

```
=== sequence CACHE>1: setval reset from SAME session — stale cached nextvals? ===
   next id after setval(1,false) same session: 1 (1 = reset took effect; 2 = stale cache)
   after setval + DISCARD SEQUENCES: 1
```

So a per-trial sequence reset (§5) is implementable on the same connection.

---

## 2. Deferred constraints: insert validity is never actually checked

`DEFERRABLE INITIALLY DEFERRED` foreign keys (and constraint triggers) are
checked at `COMMIT`. The engine never commits a fast-path trial
(`engine.ts:143` rolls back), and fresh mode never commits either
(`engine.ts:108-127` inserts, migrates, closes). The FK introspection query
(`candidates.ts:77-85`) selects only names — no `condeferrable`/`condeferred`
— so the generator cannot even know deferral exists; generically it emits
orphan rows against *original* FKs (`candidates.ts:422`, value `888888001`,
deliberately parentless).

### E2 — orphan under a deferred FK: "valid" in trial, `23503` on commit/replay

```sql
CREATE TABLE parent (id INT PRIMARY KEY);
CREATE TABLE child (id INT PRIMARY KEY,
  parent_id INT REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
INSERT INTO child (id, parent_id) VALUES (1, 888888001);
```

```
=== 5. E2 deferred FK (INITIALLY DEFERRED): orphan insert "valid" inside engine trial, invalid on COMMIT ===
  engine trial (BEGIN; insert; migration; ROLLBACK): {"insertOk":true,"migrationError":"cannot ALTER TABLE \"child\" because it has pending trigger events [SQLSTATE 55006]"}
  -- same insert, autocommit (what reproductionSql does in psql) --
  FAIL  INSERT orphan (autocommit) -> insert or update on table "child" violates foreign key constraint "child_parent_id_fkey" [SQLSTATE 23503]
  -- explicit COMMIT check --
  OK    INSERT orphan in txn
  FAIL  COMMIT (deferred FK check fires here) -> insert or update on table "child" violates foreign key constraint "child_parent_id_fkey" [SQLSTATE 23503]
  -- proposed fix: SET CONSTRAINTS ALL IMMEDIATE before migration --
  OK    INSERT orphan in txn
  FAIL  SET CONSTRAINTS ALL IMMEDIATE -> insert or update on table "child" violates foreign key constraint "child_parent_id_fkey" [SQLSTATE 23503]
  -- legit deferred pattern preserved: child before parent, then SET CONSTRAINTS ALL IMMEDIATE --
  OK    SET CONSTRAINTS ALL IMMEDIATE (parent now exists)
```

Two distinct false-positive shapes, both proven:

1. **Migration touches the child table** → `ALTER TABLE` refuses with
   `55006 cannot ALTER TABLE ... because it has pending trigger events`.
   The engine reports `counterexample-found` with that error, titled by
   candidate *kind* (`titleByKind`, `engine.ts:260`), while the real
   committed-schema story is "`23503` at insert" — the emitted
   `reproductionSql` dies at step 2 and never reaches the migration.
2. **Migration touches an unrelated table** → trial returns
   `{"insertOk":true}` cleanly (second run below): the orphan is labeled
   valid-under-original-schema and never checked. If the same candidate also
   carries a genuinely breaking row for the unrelated table, the engine
   claims a counterexample whose fixture is invalid; minimization
   (`engine.ts:222-237`) *often* rescues this by dropping the orphan, but
   not when the migration itself is shape 1, and not when the orphan row is
   load-bearing for a multi-row failure.

```
=== 1. E2-retry deferred FK orphan + DDL migration on child: 55006 artifact vs clean failure under SET CONSTRAINTS ALL IMMEDIATE ===
  engine trial, migration ALTER child ADD COLUMN: {"insertOk":true,"migrationError":"cannot ALTER TABLE \"child\" because it has pending trigger events [SQLSTATE 55006]"}
  engine trial, migration on UNRELATED table other: {"insertOk":true} <- insertOk:true, deferred FK never checked (rollback)
  -- proposed trial: BEGIN; inserts; SET CONSTRAINTS ALL IMMEDIATE; migration --
  FAIL  SET CONSTRAINTS ALL IMMEDIATE (orphan) -> insert or update on table "child" violates foreign key constraint "child_parent_id_fkey" [SQLSTATE 23503]
  -- and migration ALTER child after that point would not see 55006 --
  FAIL  replay: INSERT orphan autocommit -> insert or update on table "child" violates foreign key constraint "child_parent_id_fkey" [SQLSTATE 23503]
```

### E2b — deferred constraint triggers have the same hole, and `SET CONSTRAINTS` closes it

```
=== 6. E2b deferred constraint TRIGGER speck: RAISE only at COMMIT, invisible to rolled-back trial ===
  engine trial: {"insertOk":true,"migrationError":"cannot ALTER TABLE \"docs\" because it has pending trigger events [SQLSTATE 55006]"}
  FAIL  COMMIT (deferred trigger fires) -> guarded: body too short [SQLSTATE P0001]

=== SET CONSTRAINTS ALL IMMEDIATE flushes deferred CONSTRAINT TRIGGER? ===
  FAIL  SET CONSTRAINTS ALL IMMEDIATE -> guarded [SQLSTATE P0001]
```

`SET CONSTRAINTS ALL IMMEDIATE` after the candidate inserts (mapped to
`insertOk:false`, not `migrationError`) fixes both FK and constraint-trigger
deferral, and — per E2's last line — preserves the legitimate
child-before-parent-in-one-transaction pattern, which a plain `COMMIT` check
would also preserve but which per-statement autocommit replay would not.
Note the mirror hole on the migration side: a migration whose own DML inserts
an orphan under its *new* deferred FK passes the trial today; a second
`SET CONSTRAINTS ALL IMMEDIATE` after the migration catches it (verified:
`23503` on flush, third experiment run).

---

## 3. Other false-positive / false-negative paths

### 3.1 Multi-statement migrations and the empty-DB early exit

The whole migration is one `db.exec(req.migrationSql)` (`engine.ts:142`),
inside the trial transaction. Two consequences:

- **Masking (false negative).** If *any* statement fails on empty, the engine
  returns `migration-fails-empty` (`engine.ts:165-172`) and never runs a
  candidate — including migrations whose first statement legitimately
  requires data (guard/backfill assertions are a real migration idiom):

```
=== 5. E6 multi-statement migration whose FIRST stmt fails on empty but passes with data: early-exit masks counterexample ===
  empty trial (engine.ts early-exit: migration-fails-empty, candidates never run): {"insertOk":true,"migrationError":"expected existing rows [SQLSTATE P0001]"}
  candidate trial v='bad' (never reached by engine): {"insertOk":true,"migrationError":"check constraint \"ck_bad\" of relation \"t\" is violated by some row [SQLSTATE 23514]"} <- true data-dependent counterexample, masked
```

  The summary text at `engine.ts:170` ("syntax error, a missing object, or a
  data-independent constraint problem") is then simply wrong.
- **Atomicity divergence.** In-trial, the migration string runs inside the
  engine's transaction; `reproductionSql` runs statement-by-statement
  autocommit. Pass/fail of the migration itself usually agrees, but
  *which* error surfaces and what state a failure leaves behind differ
  whenever an early statement's effects feed a later statement's failure.

### 3.2 Transaction control the detector misses: `END` commits candidate rows into the probe DB

`needsFreshDatabase` (`hints.ts:258-261`) misses `END` (commit alias),
`START TRANSACTION` paired with `END`, and `BEGIN` not at a statement start
after `(`-style constructs. In fast mode, a migration containing `END;`
commits the candidate inserts mid-trial; the engine's `ROLLBACK` then no-ops
and the rows are **permanently in the probe DB** for every later trial:

```
=== 8. E3b migration ending transaction with END (undetected by needsFreshDatabase) commits candidate rows into probe db ===
  engine trial: {"insertOk":true,"migrationError":"division by zero [SQLSTATE 22012]"}
  rows in probe t AFTER trial+ROLLBACK: 1 (1 = candidate row LEAKED/committed, contaminates later trials)
  next trial insert of same v: {"insertOk":false,"insertError":"duplicate key value violates unique constraint \"t_v_key\" [SQLSTATE 23505]"}
```

From there, later trials fail inserts (unique collisions against leaked
rows), migrations fail against phantom data, and minimization can "succeed"
by minimizing against rows that were never in the candidate. This is the
worst isolation breach found: it is *persistent*, not per-trial.

### 3.3 Session state (`SET` / `SET LOCAL` / locks / `currval`)

Mixed news, verified:

```
=== 7. E3a plain SET inside rolled-back trial: reverts; SET LOCAL outside txn (reproduction) warns/no-ops ===
  inside txn work_mem: 256MB
  after ROLLBACK work_mem: 4MB (plain SET in aborted txn reverts)
  OK    SET LOCAL outside txn (reproductionSql has no BEGIN)
  after SET LOCAL outside txn: 4MB (no-op, warning only)
```

- Plain `SET` inside a rolled-back trial reverts — no leak. Good.
- `SET LOCAL` inside a trial *works* (scoped to the trial txn); in
  `reproductionSql` (no `BEGIN`) it warns and no-ops. A migration whose
  correctness depends on `SET LOCAL search_path = ...`, `lock_timeout`, or a
  GUC-backed default function therefore gets a different execution in trial
  vs. replay. Divergence is real, frequency low.
- Session-scoped state that *does* leak across rollback trials on the one
  probe connection: session advisory locks (`pg_advisory_lock` — a second
  trial re-locks reentrantly or blocks), `currval/lastval` (a migration using
  `currval('seq')` reads the *previous trial's* insert), prepared statements,
  and temp tables created by the schema (applied once at `engine.ts:84`).
  None are detected; all are rare in migrations, all are silent.

### 3.4 Triggers and functions in the schema

Introspection (`candidates.ts:36-96`) reads tables, columns, FKs, enums —
no triggers, no functions, no rule about defaults beyond the expression
string. Consequences:

- A `BEFORE INSERT` trigger that rewrites `NEW` makes the *stored* row differ
  from `candidate.rows` (the engine never `SELECT`s back; `rows[]` in the
  result is the intended values, `engine.ts:288-292`). Replay re-fires the
  trigger so the fixture still reproduces *if* the trigger is deterministic;
  volatile triggers (`random()`, `nextval`, `clock_timestamp()`) break that.
- A trigger that `RAISE`s on some candidate rows makes those candidates
  `insertOk:false` and silently discarded — indistinguishable in the result
  from "violates original constraints". False negatives, invisible.
- Deferred constraint triggers: §2/E2b.

### 3.5 Generated columns and `GENERATED ALWAYS` identity

`settableCols` (`candidates.ts:167-169`) correctly keeps generated columns
out of inserts. Two holes remain:

- **Overrides on generated columns are silently dropped.**
  `baseline()` (`candidates.ts:186-191`) only assigns override values inside
  the `settableCols` loop, so an override targeting a generated column (hint
  `SET NOT NULL` / `UNIQUE` on one, or the generic NULL/boundary loops at
  `candidates.ts:390,397` which iterate *all* columns) produces a plain
  filler row mislabeled as the targeted value. The violating value must be
  constructed through the *base* columns; the generator doesn't know that.
  False negative + wasted budget (dedup at `candidates.ts:237-240` caps the waste).
- **`GENERATED ALWAYS` identity rejects explicit inserts** — and
  `parentsFor` (`candidates.ts:204`) always inserts parents explicitly.
  Introspection never selects `identity_generation`
  (`candidates.ts:48-53` selects only `is_identity`, mapped at `:72`), so
  BY-DEFAULT and ALWAYS are indistinguishable to the generator:

```
=== 10. E4 GENERATED ALWAYS identity + generated column: explicit candidate inserts rejected ===
  FAIL  INSERT explicit identity id (FK-parent style, candidates.ts parentsFor) -> cannot insert a non-DEFAULT value into column "id" [SQLSTATE 428C9]
  FAIL  INSERT naming generated column (baseline override on generated col) -> cannot insert a non-DEFAULT value into column "slug" [SQLSTATE 428C9]
=== 4. E4-retry OVERRIDING SYSTEM VALUE correct position (GENERATED ALWAYS identity) ===
  OK    INSERT INTO t OVERRIDING SYSTEM VALUE VALUES (7,'a')
  row: [ { id: 7, v: 'a' } ]
```

  Every FK-parent candidate against an `ALWAYS` table is discarded today.

### 3.6 `now()` is transaction-constant in trials, statement-constant in replay

```
=== 3. E3c-retry now() transaction-constant vs statement-constant (pg_sleep between statements) ===
  one explicit txn (engine trial): [ 'a=2026-12-13 11:32:04.427+00', 'b=2026-12-13 11:32:04.427+00' ] equal: true
  autocommit stmts (reproduction): [ 'a=2026-12-13 11:32:05.002+00', 'b=2026-12-13 11:32:05.053+00' ] equal: false
```

A `DEFAULT now()` column omitted from inserts (only auto columns are omitted
today, `candidates.ts:187` — so generator reachability is low) gets identical
timestamps for all rows in a trial but distinct ones in replay: a
`UNIQUE(created_at)` migration can fail in trial and pass on replay (or the
reverse for `clock_timestamp()` defaults). Listed for completeness; the
filler currently sets timestamp columns explicitly, which masks it.

### 3.7 Seed rows in `schemaSql` are part of every trial's baseline

`db.exec(req.schemaSql)` (`engine.ts:84`) commits whatever the schema
contains — including `INSERT`s. Those rows are in the "empty" trial, in every
candidate trial, and in `reproductionSql` (faithful there), but:

```
=== 6. E7 schema seed rows (schemaSql with INSERT) persist into every rollback trial: 'empty' is not empty ===
  trial([]) baseline rows: 1 seed row present before any candidate
  candidate inserting same unique v: {"insertOk":false,"insertError":"duplicate key value violates unique constraint \"t_v_key\" [SQLSTATE 23505]"}
```

A seed row that itself violates the proposed migration makes the empty trial
fail → `migration-fails-empty`, though the failure is entirely
data-dependent. And candidate inserts colliding with seed rows are discarded
without explanation.

### 3.8 Minimization compounds all of the above

`engine.ts:222-237` re-runs trials on the drifted/leaky probe DB and only
updates `found.error` when a subset still fails. Under drift, a subset can
fail for the *wrong* statement of a multi-statement migration (error replaced,
title still derived from candidate kind), or pass purely because the sequence
moved — minimization then keeps rows the fresh-DB fixture doesn't need, or
stops early. Minimization is only as sound as trial isolation.

---

## 4. Regression tests to add (SQL pairs, expected outcome)

Level **T** = trial-level (needs `trial()` extracted or replicated in the
test harness — itself a recommended refactor, §5); level **E** = end-to-end
through `analyze()` with the existing PGlite factory (`engine.test.ts:7-23`).
Each pair is *schema → candidate statements → migration*.

| # | Level | Schema / candidate / migration | Expected outcome |
|---|-------|--------------------------------|------------------|
| RT-1 | T | `t(id SERIAL PK, v TEXT)`; cand `INSERT INTO t(v) VALUES('x')`; mig `CHECK (id < 2)`. Run trial twice on one DB. | Identical `TrialOutcome` both runs (currently run 2 flips to `23514`). After fix (§5 seq reset): both pass. |
| RT-2 | T | Same schema/cand; mig `CHECK (id > 1)`. Warm-up trial inserting any row first. | `migrationError 23514` found regardless of warm-up (currently missed). |
| RT-3 | T | `t(id SERIAL PK, v TEXT)`; cand `INSERT (id,v) VALUES(2,'e')`, `INSERT (v) VALUES('a')`; harmless mig `ADD COLUMN w TEXT`. One warm-up trial before. | `insertOk:true` (currently `23505` discard). |
| RT-4 | E | Deferred FK schema (§2); cand orphan child `parent_id=888888001` (generator's own shape, `candidates.ts:422`); mig `ALTER TABLE child ADD COLUMN note TEXT`. | **Not** `counterexample-found`; no `55006`. Orphan candidate must be `insertOk:false` internally. Harmless migration ⇒ `no-counterexample`. |
| RT-5 | T | Deferred FK schema; cand child-then-parent (`parent_id=1` before parent row exists); mig harmless. | `insertOk:true` after `SET CONSTRAINTS ALL IMMEDIATE` flush (legit deferred pattern preserved). |
| RT-6 | T | Constraint-trigger schema (E2b); cand violating row; mig on unrelated table. | `insertOk:false` via flush (currently silent pass; would FP if paired with a breaking row). |
| RT-7 | T | `t(id SERIAL PK, v TEXT UNIQUE)`; cand `INSERT v='leaked'`; mig `END; ALTER TABLE t ADD COLUMN x INT NOT NULL DEFAULT 1/0;` | Probe row count 0 after trial; next trial inserting `'leaked'` succeeds. (Requires `END` ⇒ fresh mode, or post-trial leak guard.) |
| RT-8 | E | Guard migration (E6): `DO $$…IF NOT EXISTS…RAISE…$$; ALTER … CHECK(v<>'bad')`. | Outcome is **not** terminal `migration-fails-empty` before candidates run; with a `v='bad'` candidate, `counterexample-found` `23514`. (Generator-side: `checkViolation` needs a `<> 'literal'` case to produce `'bad'` end-to-end — track separately.) |
| RT-9 | E | `parent(id INT GENERATED ALWAYS AS IDENTITY PK)`, `child(parent_id … REFERENCES parent)` deferred or not; mig `SET NOT NULL` on a nullable child col. | Parent candidates use `OVERRIDING SYSTEM VALUE`; `counterexample-found` `23502` reachable (currently parent inserts `428C9`-discarded). |
| RT-10 | E | `t(v TEXT, slug TEXT GENERATED ALWAYS AS (upper(v)) STORED)`; mig `ALTER TABLE t ALTER COLUMN slug SET NOT NULL`. | `counterexample-found` via `v=NULL` row (currently override-on-generated dropped ⇒ row has non-NULL slug, missed). |
| RT-11 | T | `t(ts TIMESTAMPTZ DEFAULT now(), …)`; two omitted-`ts` rows; mig `ADD UNIQUE(ts)`. | Trial outcome ≡ autocommit replay outcome (currently equal timestamps in txn only). Low priority: filler masks it today. |
| RT-12 | E | Schema with seed row `INSERT INTO t(v) VALUES('bad')`; mig `CHECK (v<>'bad')`. | Not `migration-fails-empty`: either `counterexample-found` naming the seed row (it *is* in `reproductionSql`), or an explicit "schema contains seed data" note + classification. |
| RT-13 | T | Deferred FK schema; mig inserts its own orphan under a *new* deferred FK as its DML step. | Trial reports migration failure at post-migration flush (`23503`), not a pass. |

RT-1/2/3/5/6/7/11/13 are the isolation core; extract `trial` so they can be
asserted directly instead of through generator luck.

---

## 5. Recommended isolation design

Ordered by (correctness gained ÷ cost). The guiding principle: **rollback
trials are a search heuristic; the verdict must be earned in a fresh
database**, because `reproductionSql` is the contract.

### P0-1. Fresh-DB final verification of every claimed counterexample (cheap, catches most FPs)

When `trial()` returns `insertOk && migrationError` (`engine.ts:205`), before
`break` and before minimization: replay in a fresh DB exactly as
`reproductionSql` will be read — schema, each statement autocommit, migration
autocommit, no `BEGIN`. If any insert fails **or** the migration passes,
discard and *continue the candidate loop* (restructure the `break` at
`engine.ts:206-208`). Re-verify again after minimization. Cost: one fresh DB
per *found* candidate, not per trial (measured creation ≈0.6–0.8 s, §5.1) —
negligible against a 48–200-trial search. This single change kills the
user-visible FPs from §1 (E1a), §2 shape 1 (55006), §3.2 (leak affects only
the probe DB, fresh replay is clean), and §3.6. It does not fix false
*negatives* (E1b, E1c, §3.4) — those need P1/P2.

### P0-2. Deferred-validation flush inside every trial (both paths)

Fast path becomes:

```sql
BEGIN;
<candidate statements>;            -- failure ⇒ insertOk:false (unchanged)
SET CONSTRAINTS ALL IMMEDIATE;     -- failure ⇒ insertOk:false  (NEW)
<migrationSql>;                    -- failure ⇒ migrationError (unchanged)
SET CONSTRAINTS ALL IMMEDIATE;     -- failure ⇒ migrationError  (NEW, RT-13)
ROLLBACK;
```

Apply the same two flushes in fresh mode (`engine.ts:108-127`): there the
db is disposable, so alternatively `COMMIT` after inserts and check — but
`SET CONSTRAINTS` works identically and keeps one code path. Verified
experiments: flush raises `23503` for orphans, `P0001` for deferred triggers,
passes for child-before-parent. Note: `SET CONSTRAINTS ALL IMMEDIATE` after a
failed insert is unreachable (loop returns on first error, `engine.ts:137`),
so no aborted-transaction handling is needed.

### P1-1. Reset sequences between rollback trials (kills E1b/E1c drift)

After applying the schema on the probe DB, snapshot every public sequence
(`pg_sequences`: name, start value — or simply record current `last_value`
post-schema, which already reflects any `setval` in the schema). Before each
trial's `BEGIN` (outside the transaction, so the reset itself is committed
autocommit state): `SELECT setval('<seq>', <snapshot>, false)` for each.
Verified above that same-session reset takes effect even with `CACHE > 1`
(and `DISCARD SEQUENCES` is available belt-and-braces). Sequences created
*by a migration* are not in the snapshot — they die with the trial's rollback
DDL… except their `nextval` effects, which only matter if a later trial's
migration creates the same sequence name again; acceptable, and P0-1 guards
the verdict. Cost per trial: one `setval` per sequence, microseconds.

### P1-2. Harden `needsFreshDatabase` (`hints.ts:258-261`)

Add `\bEND\s*;`, `START\s+TRANSACTION`, and strip string literals before
matching (kills the `'commit'` false-trigger). Anything transaction-shaped
→ fresh mode, where `END` commits only inside the disposable DB. Even with
P0-1, fresh mode prevents the §3.2 *persistent* leak from poisoning the
remaining search.

### P1-3. Don't early-exit on empty failure (`engine.ts:165-172`)

Record `emptyDb` and still search; if a fresh-verified counterexample is
found it outranks the empty failure, else report `migration-fails-empty`
with the candidates-tested count. Cost: trials that today are skipped —
bounded by budget, and only paid on already-broken migrations. Fixes §3.1
masking and RT-12's misclassification (seed-row failures become findable).

### P2. Introspect what the generator currently can't see

- `pg_constraint.condeferrable/condeferred` in the FK query
  (`candidates.ts:77-85`) — with P0-2 the orphan candidates become safe to
  keep, but deferral info lets the generator *label* them correctly.
- `information_schema.columns.identity_generation` alongside `is_identity`
  (`candidates.ts:48-53,72`): for `GENERATED ALWAYS`, emit
  `INSERT INTO p OVERRIDING SYSTEM VALUE …` in `insertStatement`
  (`sql.ts:25-29` needs a table-level option) or omit the id and capture
  `RETURNING` — `OVERRIDING` is simpler and was verified.
- Generated columns: when a hint/loop targets a generated column, translate
  the desired value into constraints on its base columns where possible
  (RT-10), or skip with an explicit note instead of a silently-wrong row.
- Triggers: at minimum, `SELECT` back inserted rows during final
  verification and compare with `candidate.rows`; divergence ⇒ note
  "trigger-modified stored values" on the result (§3.4).

### 5.1 Cost: fresh DB per trial vs. rollback + verification

Measured on this machine, PGlite in-memory (order-of-magnitude; browser
wasm is the same ballpark, and `engine.test.ts` already budgets 60–120 s
per case):

```
=== 11. E5 fresh-PGlite-per-trial cost vs rollback trial (order-of-magnitude, in-memory) ===
  fresh DB #1: create+ready+schema = 788ms  (x48 budget ≈ 37.8s, x200 ≈ 157.6s just for DB creation)
  fresh DB #2: create+ready+schema = 623ms  (x48 budget ≈ 29.9s, x200 ≈ 124.6s just for DB creation)
  fresh DB #3: create+ready+schema = 595ms  (x48 budget ≈ 28.6s, x200 ≈ 119.0s just for DB creation)
  20 rollback trials on one probe db: 5ms total (0.3ms avg/trial)
```

Fresh-per-trial is ~2000× a rollback trial and would add ~30–38 s at the
default budget (×200 ≈ 2–2.6 min) — viable only as the final check, which
is exactly how P0-1 uses it. (A server-PostgreSQL deployment could use
template databases / `CREATE DATABASE … TEMPLATE` to cut this, but PGlite
has no cheap clone, and the hybrid makes it unnecessary.)

### Summary of verdicts

| Claim audited | Verdict |
|---|---|
| Rollback trials start from post-schema state (§1) | **Disproved** for any sequence-backed column: drift causes FP (E1a), FN (E1b), and spurious discards (E1c); `setval` persists (E1d). |
| Candidate inserts are "valid under original schema" (§2) | **Disproved** for `INITIALLY DEFERRED` FKs/triggers: never checked; `55006` artifacts and silent passes proven. `SET CONSTRAINTS ALL IMMEDIATE` fixes it without breaking legit deferred patterns. |
| Empty-DB classification is terminal-safe (§3.1) | **Disproved**: first-statement data requirements mask real counterexamples (E6). |
| Fresh-mode detection covers txn control (§3.2) | **Disproved**: `END;` undetected; commits candidate rows into the probe DB permanently. |
| `SET` leaks across trials (§3.3) | **Not reproduced** for plain `SET` (reverts); `SET LOCAL`, session locks, `currval` still diverge trial-vs-replay. |
| Generated/identity columns handled (§3.5) | **Partially**: generated cols excluded from inserts correctly, but overrides on them are silently dropped and `GENERATED ALWAYS` parents always fail (`428C9`). |
