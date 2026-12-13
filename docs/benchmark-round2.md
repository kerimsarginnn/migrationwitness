# Benchmark round 2: link re-verification, new real cases, suite design

Date: 2026-12-13. Companion files: `docs/research.md` (round 1),
`docs/benchmark-suite.json` (machine-readable suite, this round),
`src/engine/engine.test.ts` (engine tests the synthetic cases mirror).

Method: every external link below was re-fetched this round (`web_search`
+ direct `read` of the URL). A reconstruction is labelled
**reconstructed & verified** only if its minimal schema + seed + migration
was actually executed this round under PGlite
(`@electric-sql/pglite` 0.6.3, PostgreSQL 19.0 WASM, per `package.json`)
and returned the documented SQLSTATE. Otherwise it is labelled
**documented only**. No engine outcome (counterexample search, budget,
seed) is claimed here — those are lead-verified per the assignment.

---

## 1. Re-verification of the three round-1 reconstruction links (+ Immich)

| Case | URL | Exists? | Supports the round-1 claim? | Rot / caveats |
|---|---|---|---|---|
| Mastodon case-insensitive unique index | https://github.com/mastodon/mastodon/issues/14443 | Yes, closed, 85 comments | **Yes, with one nuance.** The thread contains the exact `could not create unique index "index_accounts_on_username_and_domain_lower"` / `Key (lower(username), COALESCE(lower(domain), ''))=(andy_p, mastodon.social) is duplicated` error, plus a second reporter's `(tj, altelectron.org.uk)` duplicate and a contributor-posted duplicate-finder query. | Nuance round 1 glossed over: the *first* error in the thread is "index already exists" from a half-applied migration; the duplicate-key error appears only after a maintainer suggests editing the migration. The data-dependent claim itself is fully supported. No link rot. |
| LobeHub `varchar(255)` narrowing | https://github.com/lobehub/lobehub/issues/9493 | Yes, closed (label `unconfirm`) | **Yes.** Log shows `ALTER TABLE "agents" ALTER COLUMN "title" SET DATA TYPE varchar(255)` failing with `value too long for type character varying(255)`, code `22001`, on PostgreSQL 16; reporter's fix was truncating over-length titles first; migration `0032_improve_agents_field.sql` named as the failing one. | No link rot. The `unconfirm` label means maintainers never formally confirmed, but the pasted migration log is primary evidence. |
| GitLab LFS unique index | https://gitlab.com/gitlab-org/gitlab/-/issues/199909 and merged MR https://gitlab.com/gitlab-org/gitlab/-/merge_requests/154323 | Yes, issue closed; MR merged | **Yes.** Issue states verbatim that a model-level unique validation exists without a database unique index and that duplicates must be removed before adding one. MR adds a batched background migration to deduplicate `lfs_objects_projects` precisely so the unique index can be added afterwards; its description embeds before/after duplicate screenshots. | Minor naming inconsistency in the sources themselves: the issue says `lfs_object_id`, the MR description says `lfs_project_id` [sic]. Round 1's reconstruction follows the issue. No link rot. |
| Immich #12245 re-check | https://github.com/immich-app/immich/issues/12245 | Yes, closed | **Report exists; round-1 exclusion confirmed.** The `23505` on `UQ_assetId_type` during `INSERT INTO asset_files ... SELECT ... FROM assets` is in the log. | Re-reading the thread this round reinforces the exclusion: maintainer `@mertalev` states a brand-new table should have no way to violate that constraint from that insert, suspects corruption, and suggests `VACUUM FULL`; the failure recurring after `VACUUM FULL` still does not yield an honest healthy-data reconstruction. **Documented only; not a verified data-dependent failure.** A similar anomaly in the Metabase issue https://github.com/metabase/metabase/issues/46833 (existing unique constraint violated by an UPDATE that does not touch the key columns; maintainers: "no repro yet") was investigated this round and excluded for the same reason. |

Verdict: no link rot in the round-1 set; all three claims stand, with the
Mastodon "index already exists first" nuance now recorded above.

---

## 2. Four additional real OSS failures (all PGlite-reconstructed this round)

Labels: **reconstructed & verified** = minimal sketch below ran under
PGlite this round and produced the stated SQLSTATE on the seeded data
while succeeding on an empty database. The production incident itself is
documented at the linked source; only the minimal mechanism was
reproduced.

### 2.1 Dagster — unique index over duplicate `run_tags` rows (unique index)

**Status: reconstructed & verified (mechanism).**

- Report: https://github.com/dagster-io/dagster/issues/28726 —
  `dagster instance migrate` failed at
  `CREATE UNIQUE INDEX CONCURRENTLY idx_run_tags_run_id ON run_tags (key, value, run_id)`
  with `Key (key, value, run_id)=(dagster/will_retry, false, c3ac2282-...) is duplicated`.
- Caveat from the same thread: the reporter says a second run succeeded,
  and the issue later closed as stale with no maintainer root-cause. How
  the duplicate rows arose (and why the retry passed) is *not* established;
  the duplicate-key mechanism is documented in the pasted traceback.
- Minimal sketch (suite case `rw-004-dagster-run-tags-unique-index`):

```sql
CREATE TABLE run_tags (id SERIAL PRIMARY KEY, key TEXT, value TEXT, run_id TEXT);
-- seed: two rows with identical (key, value, run_id)
CREATE UNIQUE INDEX CONCURRENTLY idx_run_tags_run_id ON run_tags (key, value, run_id);
-- PGlite result: 23505 could not create unique index "idx_run_tags_run_id"
```

### 2.2 Apache Airflow — `SET NOT NULL` over existing NULLs (NOT NULL)

**Status: reconstructed & verified.**

- Report: https://github.com/apache/airflow/issues/24566 — upgrade from
  1.x failed in migration
  https://github.com/apache/airflow/blob/05c542dfa8eee9b4cdca4e9370f459ce807354b2/airflow/migrations/versions/0080_2_0_2_change_default_pool_slots_to_1.py
  with `psycopg2.errors.NotNullViolation: column "pool_slots" contains null values`
  on `ALTER TABLE task_instance ALTER COLUMN pool_slots SET NOT NULL`;
  the reporter gives exact repro steps (pre-2.0.2 nullable column, one
  `task_instance` row with `pool_slots = NULL`).
- Minimal sketch (suite case `rw-005-airflow-set-not-null`):

```sql
CREATE TABLE task_instance (id SERIAL PRIMARY KEY, pool_slots INT);
INSERT INTO task_instance VALUES (1, NULL);
ALTER TABLE task_instance ALTER COLUMN pool_slots SET NOT NULL;
-- PGlite result: 23502 column "pool_slots" of relation "task_instance" contains null values
```

### 2.3 Ory Hydra — FK over rows whose parents were cleaned up (foreign key)

**Status: reconstructed & verified (mechanism); root cause as closed by maintainers.**

- Report: https://github.com/ory/hydra/issues/3417 — upgrading
  v1.11.10 → v2.0.1 on Aurora PostgreSQL failed with
  `insert or update on table "hydra_oauth2_access" violates foreign key constraint "hydra_oauth2_access_challenge_id_fk" (SQLSTATE 23503)`
  while the migration retargeted the FK to
  `hydra_oauth2_flow(consent_challenge_id)`. The closing maintainer
  comment attributes it to token rows that outlived the flow rows they
  reference (custom cleanup jobs deleting parents).
- Minimal sketch (suite case `rw-006-hydra-fk-orphan`; the real target
  column carries a unique index, modelled here as the parent PK):

```sql
CREATE TABLE hydra_oauth2_flow (consent_challenge_id TEXT PRIMARY KEY, client_id TEXT);
CREATE TABLE hydra_oauth2_access (id SERIAL PRIMARY KEY, challenge_id TEXT);
-- seed: flow 'flow-1' exists; access row references 'deleted-flow'
ALTER TABLE hydra_oauth2_access
  ADD CONSTRAINT hydra_oauth2_access_challenge_id_fk
  FOREIGN KEY (challenge_id) REFERENCES hydra_oauth2_flow(consent_challenge_id) ON DELETE CASCADE;
-- PGlite result: 23503 violates foreign key constraint "hydra_oauth2_access_challenge_id_fk"
```

### 2.4 Hindsight — backfill into a narrower column (narrowing)

**Status: reconstructed & verified.**

- Report: https://github.com/vectorize-io/hindsight/issues/2106 —
  PostgreSQL 17.10; migration `a7b8c9d0e1f2_split_history_into_own_tables`
  creates `observation_history.bank_id VARCHAR(64)` while the source
  `memory_units.bank_id` is unbounded `TEXT`; a 78-character existing
  value aborts the backfill `INSERT ... SELECT` with
  `StringDataRightTruncation: value too long for type character varying(64)`.
  The reporter includes a minimal repro (insert a 70-char `bank_id`,
  start the container) and a confirmed workaround.
- Minimal sketch (suite case `rw-007-hindsight-backfill-narrowing`):

```sql
CREATE TABLE memory_units (id SERIAL PRIMARY KEY, bank_id TEXT NOT NULL, fact_type TEXT NOT NULL);
-- seed: (1, repeat('x',78), 'observation')
CREATE TABLE observation_history (observation_id INT NOT NULL, bank_id VARCHAR(64) NOT NULL);
INSERT INTO observation_history (observation_id, bank_id)
  SELECT id, bank_id FROM memory_units WHERE fact_type = 'observation';
-- PGlite result: 22001 value too long for type character varying(64)
```

Investigated and excluded this round: Metabase
https://github.com/metabase/metabase/issues/46833 and Immich
https://github.com/immich-app/immich/issues/12245 (both look like
index/data corruption rather than legitimate rows breaking a migration —
see §1); HumHub PR https://github.com/humhub/humhub/pull/8327 (orphan-row
FK cleanup is real, but the quoted error `1452` is MySQL's, so it is not
evidence of a PostgreSQL failure).

---

## 3. Benchmark suite format (`docs/benchmark-suite.json`)

### 3.1 Case schema

Top level: `suite`, `version`, `generated`, `engineOutcomeVocabulary`,
`description`, `cases[]`. Each case:

| Field | Meaning |
|---|---|
| `id` | Stable slug, prefixed `syn-` / `rw-` / `inc-` |
| `kind` | `synthetic` or `real-world-reconstruction` |
| `category` | Optional: `negative-control`, `inconclusive`, `unsupported` |
| `title` | Human-readable one-liner |
| `riskClass` | Real-world only: `unique-index` / `not-null` / `foreign-key` / `narrowing` |
| `sourceUrls` | Real-world only: verifiable URLs for the incident |
| `schema` | SQL applied to a fresh empty database |
| `migration` | SQL under test, applied right after `schema` |
| `expectedOutcome` | One of the engine's outcome strings (`src/engine/types.ts`): `counterexample-found`, `no-counterexample`, `inconclusive`, `unsupported`, `invalid-schema`, `migration-fails-empty` |
| `expectedSqlstate` | SQLSTATE expected when breaking data is present, or `null` for `no-counterexample` / `inconclusive` / `unsupported` |

Contract per case: `schema` applies cleanly to an empty database and
`migration` succeeds on that empty database. A `counterexample-found`
case must additionally be breakable by data that is legal under
`schema`. Negative controls must stay breakable by *no* legal data.
`inconclusive`/`unsupported` cases are ones where a static
schema+migration snapshot cannot decide the outcome (see §3.3).

### 3.2 Coverage (24 cases)

- **14 `syn-*` synthetic cases** (`syn-001`…`syn-014`): the 10 counterexample classes
  already exercised in `src/engine/engine.test.ts` (case-insensitive
  unique, `SET NOT NULL`, plain/composite unique, varchar narrowing,
  two CHECKs, TEXT→INTEGER, FK orphan, `ADD COLUMN NOT NULL` without
  default), plus TEXT→DATE conversion (`syn-011`, `22008`), plus
  **3 negative controls**: harmless non-unique index (`syn-012`), unique
  index whose duplicates are **already prevented by an existing UNIQUE
  constraint** (`syn-013`), and `SET NOT NULL` on an already-`NOT NULL`
  column (`syn-014`). All three expect `no-counterexample` — never "safe".
- **7 real-world reconstructions** (`rw-001`…`rw-007`): Mastodon,
  LobeHub, GitLab LFS (round 1) + Dagster, Airflow, Hydra, Hindsight
  (§2),   each with `sourceUrls` and `riskClass` covering unique-index ×3
  (Mastodon/GitLab/Dagster), narrowing ×2 (LobeHub/Hindsight),
  not-null ×1 (Airflow), foreign-key ×1 (Hydra).
- **3 inconclusive/unsupported** (`inc-001`…`inc-003`): `CREATE INDEX
  CONCURRENTLY` (outcome depends on writes during the build and the
  INVALID index a failed build leaves behind — `inconclusive`); a
  backfill `INSERT ... SELECT` with division (row-wise DML semantics
  outside the modelled DDL classes — `unsupported`); a migration calling
  a user-defined function (opaque behaviour — `unsupported`).

### 3.3 Probe validation actually performed (2026-12-13)

A throwaway Node script (not committed) drove PGlite directly:

1. **Empty-DB probe, all 24 cases:** fresh `PGlite`, apply `schema`, then
   `migration`. Result: **24/24 PASS** — every case's schema+migration
   executes successfully on an empty database, including the three
   negative controls and the three inconclusive/unsupported cases.
2. **Seeded reconstruction probe, 7 real-world cases:** apply `schema`,
   insert the minimal breaking rows from §2 / round-1 sketches, apply
   `migration`. Result: **7/7 PASS**, each returning exactly its
   `expectedSqlstate`:

   | Case | Expected | Got |
   |---|---|---|
   | `rw-001-mastodon-...` | 23505 | 23505 |
   | `rw-002-lobehub-...` | 22001 | 22001 |
   | `rw-003-gitlab-lfs-...` | 23505 | 23505 |
   | `rw-004-dagster-...` | 23505 | 23505 |
   | `rw-005-airflow-...` | 23502 | 23502 |
   | `rw-006-hydra-...` | 23503 | 23503 |
   | `rw-007-hindsight-...` | 22001 | 22001 |

Spot-checks also run this round: PGlite accepts `CREATE INDEX
CONCURRENTLY` on an empty table and returns `23505` on seeded duplicates;
TEXT→DATE over `'2026-13-45'` returns `22008`; `ADD COLUMN ... NOT NULL`
over a seeded row returns `23502`.

Boundary, stated plainly: the probe validates suite *mechanics*
(empty-DB execution, seeded SQLSTATEs for real-world cases). It does
**not** validate full engine outcomes — whether the search finds a
counterexample within budget for `syn-*`/`rw-*`, or abstains correctly
on negative controls, is lead-verified against `src/engine/engine.test.ts`
and the engine itself.

---

## 4. Competitor limits refresh (re-read 2026-12-13)

- **Atlas** — still frames the class statically: its analyzers page
  defines data-dependent changes as changes that "may succeed or fail,
  depending on the data that is stored in the database" (canonical
  example: `ADD UNIQUE INDEX` over duplicates):
  https://atlasgo.io/lint/analyzers — reached via migration linting at
  https://atlasgo.io/versioned/lint. *Change since round 1:* Atlas now
  also documents a testing/profiling offering ("Test logic, measure locks
  and space", profile-expectation failures on index builds):
  https://atlasgo.io/testing. Reviewed this round: neither page documents
  synthesizing minimal rows that make a given migration fail with the
  real SQLSTATE; the data-dependent analyzer remains a category flag.
  Limit stands, claim narrowed accordingly.
- **PostgresAI (Database Lab)** — DB Migration Checker unchanged in
  substance: runs migrations on an ephemeral full-size (or masked) thin
  clone in CI, fails runs holding dangerous locks longer than
  `max_lock_duration` (10s default), collects `pg_stat_*` artifacts:
  https://postgres.ai/docs/database-lab/db-migration-checker.
  *Change since round 1:* a DBLab 5 beta verification loop (savepoint →
  verify with lock/&#8203;rewrite policy verdicts → diff → rewind) is
  documented, but the page itself states it is pre-release and the CLI
  commands fail until a `pgai` build ships:
  https://postgres.ai/docs/database-lab/how-to-verify-migrations.
  Limit stands: execution against a production-derived clone, graded on
  locks/rewrites — not minimal synthesized counterexamples, and still
  needs the clone infrastructure.
- **SqlProof** — unchanged: Python property-based testing library for
  PostgreSQL; generates datasets respecting schema constraints, runs
  user-written properties, reports the shrunk minimal counterexample;
  requires Python 3.11+ and PostgreSQL 13+ or Docker (testcontainers),
  or a connection string:
  https://sqlproof.com/getting-started. Limit stands: counterexample
  falsifies a user-written property over queries/functions, not "this
  migration fails on this schema"; not browser-local.
- **Bytebase** — round-1 claim re-verified against the primary source:
  3.14.0 (2026-01-15) removed the Schema Drift Detection feature,
  including the `drifted` field and the `drifted == true` list filter:
  https://docs.bytebase.com/changelog/bytebase-3-14-0. Changelog/snapshot
  recording remains the documented mechanism:
  https://docs.bytebase.com/change-database/change-history.
  *Rot flagged this round:* the older drift-detection URL under
  `bytebase.com/docs/change-database/drift-detection` now returns 404
  (stale search-index entries still point to it) — consistent with the
  removal. Limit stands: governance/snapshot recording around a
  connected database, not a pre-flight synthesized-data check.
