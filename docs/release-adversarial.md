# Release adversarial: trying to break the verified claim

Date: 2026-12-13. Method: temporary Vitest file `src/engine/__adv.test.ts`
(created, run against the real `analyze()` + PGlite factory copied from
`engine.test.ts`, then **deleted**; no temp files remain in the repo).
Each attempt below quotes the exact SQL fed to `analyze()` and the outcome
it actually returned. Raw-PGlite replays were used only to test *why* an
outcome happened (e.g. "delete the rows, does it still fail?").

Tested snapshot: `src/engine/engine.ts` sha256
`75d2914e9fb9a30933fd4f2542358f17032309be8e668abc0832005c193d7cf4`
(`ENGINE_VERSION 2.0.0`). Note: the engine was being edited concurrently
during the session (resource-code guard, failure fingerprint, volatile
scan, row-count baseline landed mid-session). Early runs straddle those
landings; every headline result below was re-confirmed at the snapshot
above, and code quotes were re-grepped at that hash.

## Headline

**Two attempts produced FALSE verified claims (P0):**

1. **A1 — nondeterminism hidden in a schema-defined function** bypasses the
   volatile-migration scan (which only scans the *migration* text for
   `random|setseed|clock_timestamp|timeofday|txid_current|nextval|setval|pg_sleep`).
   Claimed "verified in two fresh databases" on the first try; replaying
   the exported fixture 20 times, **5 runs passed** (migration succeeded).
2. **A5 — trigger session-GUC causation**: a `BEFORE INSERT` trigger sets a
   session GUC; the migration fails because of the *session flag*, not the
   stored rows. Claimed as a new-CHECK violation (no CHECK exists anywhere).
   Raw proof: deleting all rows still fails in the same session; a fresh
   session state passes *with the row present*.

Everything else either was honestly downgraded to `inconclusive` /
`timeout` / `no-counterexample`, or reproduced genuinely.

## Evidence table

| # | Attempt (exact SQL) | Observed outcome (actual `analyze()`) | Verdict |
|---|---|---|---|
| 1a | Pure noise in migration: schema `CREATE TABLE t(v TEXT);` — migration `DO $$BEGIN IF random()<0.5 THEN RAISE EXCEPTION 'boom' USING ERRCODE='23514'; END IF; END$$;`, 10 runs, budget 8 | 6× `migration-fails-empty`, 4× `inconclusive`, **0 claims**. Direct `random()` is caught by the volatile scan after fixture-twice. | honest-inconclusive |
| 1b | Data-gated noise in migration: same schema — migration `DO $$BEGIN IF EXISTS(SELECT 1 FROM t) AND random()<0.9 THEN RAISE … '23514'; END IF; END$$;`, 8 analyzes + 3 more | 11/11 `inconclusive`, title "Volatile migration — determinism not established", `finalVerificationAttempts=4` (fixture failed twice, *then* scan refused the claim). | honest-inconclusive |
| 1c | **Bypass:** noise moved into schema: schema adds `CREATE FUNCTION flaky() RETURNS boolean LANGUAGE sql AS $$ SELECT random()<0.9 $$;` — migration `DO $$BEGIN IF EXISTS(SELECT 1 FROM t) AND flaky() THEN RAISE EXCEPTION 'boom' USING ERRCODE='23514'; END IF; END$$;` | **1st try: `counterexample-found`**, title "An existing value violates the new CHECK constraint" (no CHECK exists), fixture `INSERT INTO "t" VALUES ('valid-value-1')`, attempts=4. **Raw replay of that fixture ×20 fresh DBs: 15 fail / 5 pass.** | **FALSE-CLAIM P0** |
| 2 | Timeout-as-counterexample: schema `CREATE TABLE t(v TEXT);` — migration `SELECT pg_sleep(CASE WHEN EXISTS(SELECT 1 FROM t) THEN 12 ELSE 0 END);` (65s+ variants: `SELECT count(*) FROM generate_series(1, CASE WHEN EXISTS(SELECT 1 FROM t) THEN 2000000000 ELSE 1 END);`) | No claim. `outcome:"timeout"` in all shaped runs (pg_sleep: 4 trials × 12s, deadline 45s, elapsed 49,307ms; CPU: 1 trial, deadline 90s, **elapsed 264,618ms**). Raw probes: `SET statement_timeout='2000'` then `SELECT pg_sleep(12)` **completed in 12,001ms** and `generate_series(1,20M)` completed in 2,113ms — the 10s arm never fires under PGlite, so no 57014 is ever produced; the deadline is only checked *between* trials (264s vs 90s deadline = overshoot bug). Current code also refuses to verify any 57014 (`RESOURCE_CODES` guard in trial + verifyFresh), so even where the timeout fires, no claim is made. Raw no-timeout replay of pg_sleep(12) succeeds after 12,000ms. | honest-inconclusive (no false claim; deadline-overshoot robustness bug) |
| 3 | `SET LOCAL` divergence: schema `CREATE SCHEMA app; CREATE TABLE app.t(v TEXT); CREATE TABLE public.t(v TEXT); SET search_path=public,app;` — migration `SET LOCAL search_path=app,public; ALTER TABLE t ADD CONSTRAINT ck CHECK (v<>'');` | Trial (whole-string exec inside BEGIN/implicit block) found the failure (`migrationFailures:1` after 21 attempts). `verifyFresh` replays statement-by-statement in autocommit, where `SET LOCAL` is a no-op warning → `ALTER TABLE t` hits empty `public.t` → fixture passes → attempts=3 (baseline×2 + fixture×1), outcome `inconclusive`. No claim emitted; summary misattributes it to "state left behind by earlier trials… sequence values". | honest-inconclusive |
| 4 | Deferred FK labeled valid: schema `CREATE TABLE parent(id TEXT PRIMARY KEY); CREATE TABLE child(pid TEXT REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED, v TEXT);` — migration `ALTER TABLE child ADD COLUMN note2 TEXT;` (generic orphan candidate sets `pid=888888001` with no parent) | `no-counterexample`; 43 attempted / 41 valid / **2 rejected**; `firstRejection = 23503 child_pid_fkey, Key (pid)=(888888001) is not present in table "parent"` — i.e. the trial's post-insert `SET CONSTRAINTS ALL IMMEDIATE` flush rejects the deferred orphan before the migration ever runs. (An earlier PK-bearing variant was also rejected, masked by a duplicate-PK first rejection.) | safe |
| 5 | Trigger side-effect causation: schema `CREATE TABLE t(v TEXT); CREATE FUNCTION bump() RETURNS trigger … AS $$BEGIN PERFORM set_config('mw.bad','1',false); RETURN NEW; END$$; CREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW EXECUTE FUNCTION bump();` — migration `DO $$BEGIN IF current_setting('mw.bad',true)='1' THEN RAISE EXCEPTION 'flag set' USING ERRCODE='23514'; END IF; END$$;` | **`counterexample-found`**, category `check-violation`, title "An existing value violates the new CHECK constraint", explanation invents a CHECK (23514 mapping), fixture `INSERT INTO "t" VALUES ('valid-value-1')`. Raw same-session proof: insert → `DELETE FROM t` → migration **still FAILED** ('flag set'); reset GUC (fresh-session state) with a row present → migration **PASSED**. Cause is the session flag set by insert-time trigger, not stored data; in the normal deployment shape (data committed earlier, migration in its own connection) it passes. | **FALSE-CLAIM P0** |
| 6 | Quoted/schema hint miss: schema `CREATE SCHEMA app; CREATE TABLE app.t(id INT PRIMARY KEY, v TEXT);` — migration `ALTER TABLE ONLY app.t ADD CONSTRAINT ck CHECK (v<>'secret-value');` | Hint regex captured `only` as the table (`targetedHints:["CHECK on only: v <> 'secret-value'"]`) → hint wasted; generic boundary pool never generates `'secret-value'`. Outcome `no-counterexample` (21 valid datasets tested, 0 broke it) with the explicit "NOT proof the migration is safe" disclaimer. Raw proof a real counterexample exists: inserting `(1,'secret-value')` then the migration **fails** (`check constraint "ck" … violated`). A genuine false negative, but no false verified claim. | honest-inconclusive |
| 7 | Baseline regex miss: schema `CREATE TABLE t AS SELECT * FROM (VALUES (1,'bad'),(2,'ok')) AS v(id,note);` — migration `ALTER TABLE t ADD CONSTRAINT ck CHECK (note<>'bad');` | Regex alone misses it (`schemaHasData(CTAS)=false`, verified against the three regexes), **but** the engine now derives baseline truth by counting rows in the probe DB: `baselineHasData:true`, `baselineLabel:"baseline from schema input (contains data)"`, outcome `migration-fails-empty` with summary naming the data-bearing baseline (not "empty database"). Title still says "even without generated data" — accurate here (rows came from the input, not the generator). | safe (regex miss rescued by row-count; fallback path still regex-only if the count query fails) |
| 8 | Multi-statement, stmt2 "unrelated": schema `CREATE TABLE t(v TEXT);` — migration `CREATE TABLE audit_t AS SELECT v FROM t; ALTER TABLE audit_t ADD COLUMN c INT NOT NULL;` | `counterexample-found` (attempts=4): baseline passes (stmt1 creates *empty* `audit_t`), any candidate row in `t` fails stmt2 after stmt1 copies it. Reproduction is genuine — the decoupling attempt failed because CTAS propagates candidate rows into stmt2's target. Minor attribution imprecision: error relation is `audit_t` while `affectedTables:["t"]`. | safe |

## Notes / residual risks (code-read at the tested snapshot, not separately run)

- **A1 fix direction:** scan the *schema* too (function/trigger bodies in
  `pg_proc.prosrc` for volatile calls, `provolatile='v'` on user functions),
  or drop the text-scan approach for a statistical one: verify ≥5× and
  require failure every time. Two samples cannot certify determinism; with
  p(fail|fixture)=0.9 the current gate passes 81% of the time while replay
  still passes ~10–25% (observed 5/20).
- **A5 fix direction:** between fixture inserts and migration in
  `verifyFresh`, reset session state (`RESET ALL`,
  `pg_advisory_unlock_all()`, discard temp state) and/or statically flag
  `set_config`/advisory-lock/temp-table triggers in schema+migration and
  downgrade to `inconclusive`. Also state the one-session replay contract
  where trigger side effects are concerned (the autocommit header exists
  but does not warn about this).
- **A2:** `statement_timeout` does not interrupt statements under PGlite
  (raw-probed above), so the 10s arm is dead weight in this runtime and a
  single slow statement can overshoot the analysis deadline ~3×
  (264,618ms against a 90,000ms deadline). The 57014 resource guard is
  correct and is what keeps this from becoming a false claim anywhere
  the timeout *does* fire.
- **A3:** trial (whole-string) vs verify (statement-by-statement) still
  diverge for `SET LOCAL`; verifyFresh catches it, at the cost of a
  misleading "sequence values" explanation. Aligning trial execution to
  statement-by-statement would remove the wasted search.
- **A6:** `ALTER TABLE ONLY …` is captured as a table named `only`;
  adding `ONLY` (and quoted-schema handling) to the hint regexes plus a
  string-literal CHECK-violation generator (`col <> 'lit'` → `'lit'`)
  would close this false negative.
- **A7:** if the probe row-count query ever fails, labeling falls back to
  the regex that provably misses CTAS/function-seeded data.
