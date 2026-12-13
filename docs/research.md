# Research: data-dependent migration failures

Date: 2026-12-13. Scope: (1) what existing tools do about migrations whose
success depends on existing data, (2) real public PostgreSQL failures of that
class, (3) positioning facts for this product.

Method note: every external claim below links to the source it came from.
No adoption, accuracy, speed, or market-size metrics are stated, because
none were verified in the sources read. Case reconstructions in §2 were
executed against PostgreSQL 16.16 (`postgres:16-alpine`, ephemeral local
container) on 2026-12-13; the exact error each produced is quoted.

---

## 1. Competitors: what they do about data-dependent failures

A failure is **data-dependent** when the same migration succeeds on an empty
or clean database and fails only because of rows already in the target
tables — duplicates blocking a unique index, a value too long for a narrowed
`varchar`, a `NULL` blocking `NOT NULL`, a row violating a new `CHECK`, or an
orphan blocking a foreign key.

### Atlas — static lint of migration files

- `atlas migrate lint` analyzes migration files for destructive changes,
  backward-incompatible changes, **data-dependent changes**, table locks,
  table rewrites, and full-table scans (e.g. `NOT NULL`/`CHECK`/`FK`
  validation), locally and in CI on pull requests:
  <https://atlasgo.io/versioned/lint>.
- Its own definition of the class: changes that "may succeed or fail,
  depending on the data that is stored in the database", with the canonical
  example being `ADD UNIQUE INDEX` on a column that contains duplicate
  values: <https://atlasgo.io/lint/analyzers#data-dependent-changes>.
- What it is: schema/migration analysis and policy checks. In the
  documentation reviewed, Atlas flags the *category* of change as
  data-dependent; it does not document a feature that synthesizes concrete
  rows, executes the migration against them, and returns a minimal
  executable reproduction.

### PostgresAI (Database Lab) — execute on a full-size clone

- DB Migration Checker "runs pending database migrations against an
  ephemeral full-size DBLab thin clone in CI/CD, detects long-held locks,
  collects `pg_stat_*` artifacts, and destroys the clone when the run
  finishes": <https://postgres.ai/docs/database-lab/db-migration-checker>.
- It fails migrations holding dangerous locks longer than
  `max_lock_duration` (10 seconds by default, per the same page) and works
  with any tool that connects to standard Postgres, including Flyway,
  Liquibase, Rails, Alembic, Prisma, and Django.
- What it is: the strongest execution-based approach in this set — real
  data-dependent failures *can* surface because the clone is full-size
  (or a masked copy). The cost is the infrastructure: a running DBLab
  Engine and a production-derived clone. It answers "does it run and lock
  acceptably on a copy of prod?", not "show me the smallest data that
  breaks this".

### SqlProof — property-based testing with shrinking counterexamples

- "SqlProof is a Python property-based testing library for PostgreSQL. It
  generates random valid datasets that respect your schema constraints,
  runs your properties against them, and reports the minimal
  counterexample when one fails": <https://sqlproof.com/getting-started>.
- Requires Python 3.11+ and PostgreSQL 13+ or Docker (testcontainers), or
  a connection string to an existing database (same page).
- What it is: the closest neighbour conceptually — generated data plus a
  *shrunk minimal counterexample*. The difference is the target: the
  counterexample falsifies a **property the user writes** about queries or
  functions. It is not aimed at "given this old schema and this migration,
  find rows that make the migration itself fail", and it does not run
  browser-locally.

### Bytebase — change governance and schema snapshots

- Bytebase records a changelog entry with a schema snapshot after every
  change it applies, and diffs snapshots between entries:
  <https://docs.bytebase.com/change-database/change-history>.
- Its dedicated Schema Drift Detection feature was **removed** in Bytebase
  3.14.0 (2026-01-15), including the `drifted` field and filter:
  <https://docs.bytebase.com/changelog/bytebase-3-14-0>.
- What it is: review/approval/rollout governance around a connected live
  database. Snapshot recording tracks schema state; it is not a
  pre-flight check that invents data to break a pending migration.

### Flyway — checksum validation and schema drift analysis

- `flyway validate` fails on migration name/type/checksum differences,
  applied-but-missing versions, and resolved-but-unapplied versions; it
  compares CRC32 checksums stored at execution time:
  <https://documentation.red-gate.com/flyway/reference/commands/validate>.
- Drift analysis checks that no unexpected changes were made to the target
  since Flyway last deployed, by comparing against stored snapshots:
  <https://documentation.red-gate.com/flyway/flyway-concepts/drift-analysis>.
  The same page notes that in migrations-based deployment, drift is
  naturally ignored because deployment just runs the versioned scripts.
- What it is: integrity of applied history and schema-state comparison.
  Neither command evaluates whether existing *rows* will let a pending
  migration succeed.

### Liquibase — changelog syntax validation

- `liquibase validate` checks changelog structure, referenced files, XSD
  conformance, duplicate `id`/`author`/`file` combinations, and checksums.
  It states explicitly: "It does not check SQL for correctness and does
  not anticipate database deployment errors resulting from malformed SQL":
  <https://docs.liquibase.com/secure/reference-guide-5-1/database-inspection-change-tracking-and-utility-commands/validate>.
- What it is: the documented boundary case — validation stops before the
  database, and by design cannot see data-dependent failures.

### Summary table

| Tool | Checks the migration against existing data? | What the user supplies / runs | Output on risk |
|---|---|---|---|
| Atlas | Flags data-dependent *classes* statically (<https://atlasgo.io/lint/analyzers#data-dependent-changes>) | Migration files (+ dev DB in CI) | Lint finding |
| PostgresAI | Yes — executes on full-size/masked clone (<https://postgres.ai/docs/database-lab/db-migration-checker>) | DBLab Engine, prod-derived clone, CI | Run failure + lock/stats artifacts |
| SqlProof | Generated rows vs. user-written properties (<https://sqlproof.com/getting-started>) | Python, Postgres/Docker, pytest properties | Shrunk counterexample to a property |
| Bytebase | No — records schema snapshots of applied changes (<https://docs.bytebase.com/change-database/change-history>) | Connected database, rollout pipeline | Change history; drift feature removed in 3.14.0 (<https://docs.bytebase.com/changelog/bytebase-3-14-0>) |
| Flyway | No — checksums and schema drift (<https://documentation.red-gate.com/flyway/reference/commands/validate>, <https://documentation.red-gate.com/flyway/flyway-concepts/drift-analysis>) | Applied DB + migration files | Validation/drift error |
| Liquibase | No — changelog syntax only, by its own docs (<https://docs.liquibase.com/secure/reference-guide-5-1/database-inspection-change-tracking-and-utility-commands/validate>) | Changelog files | Syntax/checksum error |

### Our honest distinction

The claim is narrow, and competitors above bound it:

- **Verified executable counterexample, not a warning category.** Atlas
  already names data-dependent changes as a class
  (<https://atlasgo.io/lint/analyzers#data-dependent-changes>). We do not
  claim to discover the class; we claim to *prove* one instance: minimal
  seed rows plus the migration, executed until PostgreSQL itself returns
  the error. "Fails" means reproduced by the engine, with the real
  SQLSTATE/message — the same failure the three verified cases in §2
  show.
- **Browser-local engine.** PGlite is a WASM build of PostgreSQL packaged
  as a TypeScript/JavaScript library that runs in the browser (or
  Node/Bun), in-memory or persisted to IndexedDB, with no other
  dependencies to install: <https://pglite.dev/docs/about>. The check
  therefore needs no server, no Docker, and no database credentials.
- **No production data.** PostgresAI's clone approach needs a
  production-derived (full-size or masked) copy
  (<https://postgres.ai/docs/database-lab/db-migration-checker>); ours
  needs only the old schema and the migration text. The counterexample
  rows are synthesized, minimal, and disposable — which is also the
  privacy story: nothing leaves the browser.
- **Migration-targeted, no property writing.** SqlProof shrinks
  counterexamples for invariants the user writes in Python
  (<https://sqlproof.com/getting-started>). Here the property under test
  is fixed: "this migration succeeds on this schema". The user pastes
  SQL; there is no test code to write.
- **What we do not do** (and will not claim): lock-duration or timing
  prediction on prod-size data (PostgresAI's `pg_stat_*`/lock checks,
  <https://postgres.ai/docs/database-lab/db-migration-checker>), drift
  detection against a live database (Flyway,
  <https://documentation.red-gate.com/flyway/flyway-concepts/drift-analysis>),
  approval/rollout governance (Bytebase), arbitrary query-property
  testing (SqlProof), and index-build behaviour that only appears at
  scale or under concurrency (`CREATE INDEX CONCURRENTLY` included).
  PGlite also does not cover every PostgreSQL extension
  (<https://pglite.dev/docs/about> lists supported extensions), so
  migrations depending on unsupported extensions are out of scope until
  proven otherwise.

---

## 2. Real documented failures in public OSS

Labels: **reconstructed & engine-verified** = the minimal schema+data+
migration below was executed on PostgreSQL 16.16 and produced the same
error class as the report. **Documented only, not reproduced** = the
report is real, but the minimal mechanism was not (or could not honestly
be) reproduced.

### Case 1 — Mastodon: case-insensitive unique index blocked by existing duplicates

**Status: reconstructed & engine-verified.**

- Report: <https://github.com/mastodon/mastodon/issues/14443> —
  migration `20200620164023_add_fixed_lowercase_index_to_accounts`
  failed with `could not create unique index
  "index_accounts_on_username_and_domain_lower"`, DETAIL key
  `(lower(username), COALESCE(lower(domain), '')) = (andy_p,
  mastodon.social) is duplicated`. Another user reported the same class
  for `(tj, altelectron.org.uk)` in the same thread, and contributors
  posted a duplicate-finder query grouping by
  `lower(username), COALESCE(lower(domain), '') HAVING count(*) > 1`.
- Why existing data broke it: the *old* index was
  `lower(username), lower(domain)`, under which `NULL` domain and `''`
  domain are distinct, and case variants were distinct rows. The new
  index adds `COALESCE(domain,'')` and lowercases everything, so rows
  that coexisted legally now collide.
- Minimal reconstruction (verified on PostgreSQL 16.16):

```sql
CREATE TABLE accounts (id int PRIMARY KEY, username text, domain text);
INSERT INTO accounts VALUES
  (1, 'Andy_P', 'mastodon.social'),
  (2, 'andy_p', 'Mastodon.Social');

CREATE UNIQUE INDEX index_accounts_on_username_and_domain_lower
  ON accounts (lower(username), COALESCE(lower(domain), ''));
-- ERROR: could not create unique index "index_accounts_on_username_and_domain_lower"
-- DETAIL: Key (lower(username), COALESCE(lower(domain), ''::text))=(andy_p, mastodon.social) is duplicated.
```

This is the assignment's "unique index on case-insensitive dupes" class,
and it is exactly the example Atlas uses for data-dependent changes
(<https://atlasgo.io/lint/analyzers#data-dependent-changes>) — except
here the failing row pair is concrete and replayable.

### Case 2 — LobeHub: `varchar` narrowing blocked by over-length values

**Status: reconstructed & engine-verified.**

- Report: <https://github.com/lobehub/lobehub/issues/9493> — upgrading
  to 1.133.2 failed on
  `ALTER TABLE "agents" ALTER COLUMN "title" SET DATA TYPE varchar(255);`
  with `value too long for type character varying(255)` (SQLSTATE
  `22001`, shown in the issue's log). The reporter's fix was to truncate
  first (`UPDATE agents SET title = LEFT(title, 255) WHERE
  LENGTH(title) > 255;`) and notes migration
  `0032_improve_agents_field.sql` was the failing one.
- Why existing data broke it: the source column permitted values longer
  than 255 characters; the migration narrowed the type without first
  checking the data. On an empty table the same migration succeeds.
- Minimal reconstruction (verified on PostgreSQL 16.16):

```sql
CREATE TABLE agents (title text);
INSERT INTO agents VALUES (repeat('x', 300));

ALTER TABLE agents ALTER COLUMN title SET DATA TYPE varchar(255);
-- ERROR: value too long for type character varying(255)
```

The counterexample is one row whose `length(title) > 255` — a condition
a checker can synthesize mechanically for any narrowing `ALTER`.

### Case 3 — GitLab: unique index on `lfs_objects_projects` required dedupe first

**Status: reconstructed & engine-verified (failure mechanism);
production dedupe itself documented in the MR, not reproduced.**

- Issue: <https://gitlab.com/gitlab-org/gitlab/-/issues/199909> —
  "We have an existing unique validation on `LfsObjectsProject` model
  for `lfs_object_id` scoped by `project_id` and `repository_type`. We
  don't have a unique index for this though and we should add one …
  In this issue, we need to remove duplicate records first before
  adding the unique index."
- MR: <https://gitlab.com/gitlab-org/gitlab/-/merge_requests/154323>
  (merged) — adds a batched background migration "to remove
  `lfs_objects_projects` duplicates by `lfs_project_id` [sic],
  `project_id` and `repository_type`. We need to add a unique index once
  the migration finishes … to ensure data consistency since the unique
  validation already exists at the model level." The MR's own
  screenshots show duplicate rows before `db:migrate`.
- Why existing data broke it: model-level uniqueness without a database
  unique index let duplicate triples accumulate; a unique index created
  over them fails immediately. GitLab's chosen remedy (dedupe in
  background, then index) is the correct one — and the need for it is
  precisely what a pre-flight data check would have surfaced.
- Minimal reconstruction (verified on PostgreSQL 16.16):

```sql
CREATE TABLE lfs_objects_projects (
  id int PRIMARY KEY, lfs_object_id int, project_id int, repository_type text);
INSERT INTO lfs_objects_projects VALUES
  (1, 10, 20, 'lfs'),
  (2, 10, 20, 'lfs');

CREATE UNIQUE INDEX index_lfs_objects_projects_unique
  ON lfs_objects_projects (lfs_object_id, project_id, repository_type);
-- ERROR: could not create unique index "index_lfs_objects_projects_unique"
-- DETAIL: Key (lfs_object_id, project_id, repository_type)=(10, 20, lfs) is duplicated.
```

### Case 4 — Immich: backfill `INSERT … SELECT` violates a new unique constraint

**Status: documented only, not reproduced — deliberately excluded from
the verified set.**

- Report: <https://github.com/immich-app/immich/issues/12245> —
  upgrading 1.112 → 1.113 failed in migration
  `AddAssetFilesTable1724101822106` with
  `duplicate key value violates unique constraint "UQ_assetId_type"`
  (23505) on `asset_files`, from the logged query
  `INSERT INTO "asset_files" ("assetId", "type", "path") SELECT "id",
  'preview', "previewPath" FROM "assets" WHERE "previewPath" IS NOT
  NULL AND "previewPath" != ''`.
- Why it is **not** claimed as verified: in the same thread a maintainer
  responds that a brand-new table should have no way to violate that
  constraint from that insert, suspects corruption, and suggests
  `VACUUM FULL`. With `assets.id` as a healthy primary key, that
  single `SELECT` cannot emit the same `(assetId, 'preview')` pair
  twice, so no honest minimal healthy-data reconstruction exists from
  the documented information. It is recorded here because the *shape*
  (backfill into a constrained table) is a real risk class — but
  presenting it as a proven data-dependent failure would overstate the
  evidence.

### Investigated and excluded

- Discourse upgrade failure on `idx_unique_rows`:
  <https://meta.discourse.org/t/upgrade-fails-while-migrating/121894> —
  the reporter found the colliding key returned **zero rows** and fixed
  it with `VACUUM (VERBOSE, ANALYZE, DISABLE_PAGE_SKIPPING)`, i.e.
  index/visibility corruption, not duplicate data. Excluded; likely
  the same caveat applies to some other "duplicate key" reports.
- n8n migration failures such as
  <https://github.com/n8n-io/n8n/issues/19364> (dropping a column a
  user-created view depends on) are schema-object dependency failures,
  not existing-rows failures, so they are out of this document's class.

---

## 3. Positioning facts

- Atlas already detects the data-dependent *class* statically — e.g.
  `ADD UNIQUE INDEX` over possibly-duplicated data — so "detects
  dangerous migrations" is not an available claim; the available claim
  is executable proof with concrete rows
  (<https://atlasgo.io/lint/analyzers#data-dependent-changes>).
- The only competitor in this set that executes migrations against
  realistic data, PostgresAI DBLab, needs a full-size or masked
  production clone and grades lock duration and statistics, not minimal
  failing data (<https://postgres.ai/docs/database-lab/db-migration-checker>).
- SqlProof proves minimal counterexamples exist as a technique, but for
  user-written Python properties over queries, requiring PostgreSQL or
  Docker — not for "paste a migration, get the rows that break it"
  (<https://sqlproof.com/getting-started>).
- Flyway and Liquibase validation are documented to stop at
  checksums/history and changelog syntax respectively; neither claims
  to anticipate row-dependent deployment failures
  (<https://documentation.red-gate.com/flyway/reference/commands/validate>,
  <https://docs.liquibase.com/secure/reference-guide-5-1/database-inspection-change-tracking-and-utility-commands/validate>).
- Bytebase's schema-drift detection was removed in 3.14.0, and its
  current changelog/snapshot recording tracks applied schema state
  rather than pre-flighting pending migrations against data
  (<https://docs.bytebase.com/changelog/bytebase-3-14-0>,
  <https://docs.bytebase.com/change-database/change-history>).
- All three verified OSS failures above (Mastodon, LobeHub, GitLab)
  are the same shape: migration/schema-model assumptions that were
  true for new data were violated by rows already stored —
  case-variant duplicates, over-length strings, and accumulated
  duplicate triples.
  <https://github.com/mastodon/mastodon/issues/14443>,
  <https://github.com/lobehub/lobehub/issues/9493>,
  <https://gitlab.com/gitlab-org/gitlab/-/merge_requests/154323>
- The engine for a browser-local check exists and is importable with
  no server install: PGlite runs PostgreSQL as WASM in the browser,
  in-memory or on IndexedDB (<https://pglite.dev/docs/about>) — which
  is what makes "no production data, no credentials, no clone"
  achievable rather than aspirational.
- Honest boundary: a synthesized counterexample proves a migration
  *can* fail on data of a modelled shape; it does not prove it *will*
  fail on a given production database, and it says nothing about lock
  time, index-build duration, or scale effects. Absence of a found
  counterexample is not a safety guarantee — it is bounded by the
  failure classes modelled (duplicates under expressions/collations,
  length narrowing, `NOT NULL` over `NULL`s, `CHECK` violations,
  orphan FKs).
