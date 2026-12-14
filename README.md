# MigrationWitness

**Find the data that breaks your database migration before your customers do.**

MigrationWitness is a browser-local developer tool that discovers database
records which are **valid under your existing PostgreSQL schema** but cause a
**proposed migration to fail** — and proves it by executing both steps in a
real PostgreSQL engine (PGlite, WASM) inside a Web Worker in your browser tab.

No account. No production data. No server: your SQL never leaves the device.

## Quick start

```bash
npm install
npm run dev        # development server
npm run build      # production build into dist/
npm run preview    # serve the production build
```

Open the app, pick an example (or paste your own schema + migration), and
press **Run analysis** (or `Ctrl+↵`). You get:

- a verdict: `BREAKS — VERIFIED`, `NO BREAK FOUND` (within budget — never
  claimed as “safe”), or `NOT VERIFIED` with the real PostgreSQL error;
- the exact minimized record set that breaks the migration;
- the verbatim PostgreSQL error (message, DETAIL, SQLSTATE);
- a copy/download-ready reproduction script: schema → data → migration;
- a search ledger (generated / attempted / rejected-by-schema / valid /
  minimization / final-verification counts) so coverage is never overstated;
- JSON and Markdown evidence exports, and a session-only run journal.

## Supported migration failure categories

Verified against real PostgreSQL execution in the test suite
(`src/engine/engine.test.ts`):

| Category | Example failure |
|---|---|
| Case-insensitive unique index | `CREATE UNIQUE INDEX … (LOWER(email))` vs `Ali@Example.com` + `ali@example.com` |
| `SET NOT NULL` | existing NULLs |
| Plain / composite `UNIQUE`, `PRIMARY KEY` | duplicate values / combinations |
| `VARCHAR` narrowing | values longer than the new length |
| `CHECK` constraints | comparisons, `IN` lists, `length()`, `IS NOT NULL` |
| Type conversions | TEXT → INTEGER, numeric precision/range, dates |
| `FOREIGN KEY` addition | orphan references |
| `ADD COLUMN … NOT NULL` (no DEFAULT) | any existing row |
| Generic boundary pool | empty strings, whitespace, numeric edges, case variants |

The benchmark suite (`docs/benchmark-suite.json`, executed by the tests)
contains 24 cases: synthetic positives, negative controls, inconclusive
demonstrations, and seven minimal real-world reconstructions. Three of
them are also in the in-app example library:

- Mastodon #14443 — case-insensitive unique index over accounts
  (<https://github.com/mastodon/mastodon/issues/14443>)
- LobeHub #9493 — `varchar(255)` narrowing over longer titles
  (<https://github.com/lobehub/lobehub/issues/9493>)
- GitLab #199909 — unique index over accumulated duplicate triples
  (<https://gitlab.com/gitlab-org/gitlab/-/issues/199909>)

## Architecture

```
src/engine/
  engine.ts      orchestration: schema → baseline migration → search →
                 minimize → fresh-database final verification
  candidates.ts  live schema introspection (all user schemas, positional
                 composite FKs, identity/generated handling) + schema-aware
                 baseline/boundary candidate generation
  hints.ts       targeted migration parsing (prioritizes generation only;
                 nothing is ever claimed from parsing alone)
  worker.ts      PGlite in a dedicated Web Worker (wasm via ?url + fetch)
  client.ts      main-thread client with watchdog; cancel/timeout =
                 terminate + respawn worker, run-id guarded messages
  types.ts       result taxonomy (counterexample / no-counterexample /
                 inconclusive / invalid-schema / missing-input /
                 migration-fails-empty / unsupported / db-init-failed /
                 worker-failed / timeout / interrupted) + search stats
src/components/  CodeMirror SQL editors, results panel (verdict → rows → error → repro)
src/examples.ts  executable example library
tests/e2e.spec.ts  Playwright: critical example, categories, invalid input, cancel
docs/            research.md + benchmark-round2.md + benchmark-suite.json
                 (24 rerun-able cases), audit-*.md (round-2 specialist
                 audits), baseline/ + round2-r1/ + round2-r2/ screenshots,
                 concepts/ (generated visual explorations)
```

Correctness rules enforced by the engine:

1. A counterexample is claimed only if the generated records are **accepted
   by the original schema** — with deferred constraints forced via
   `SET CONSTRAINTS ALL IMMEDIATE` — and the migration **then fails**.
2. Every claimed counterexample is **re-verified end-to-end in a fresh
   database** (schema → baseline migration passes → fixture inserts pass →
   migration fails). Search trials use rolled-back transactions with
   sequence state restored between trials; the fresh-database step is what
   makes the claim independent of that fast path.
3. The failure category and explanation are derived from the actual
   PostgreSQL error (SQLSTATE, table, column, constraint), never from the
   generator hint that produced the fixture.
4. “No counterexample found” is never presented as “safe”, and a search
   where the original schema rejected every candidate is reported as
   **inconclusive**, not as a pass. Budget (default 48, up to 160) bounds
   attempted datasets; only schema-valid datasets execute the migration.
5. SQLSTATEs and error text come from PostgreSQL itself, never synthesized.
6. Safety bounds: 200k-char input cap, per-statement `statement_timeout`,
   an overall engine deadline, and a main-thread watchdog that terminates
   the worker (the only reliable way to stop a blocked WASM execution).

## Tests

```bash
npm test                          # 58 Vitest tests: engine + regressions + the
                                  # 24-case benchmark suite in docs/benchmark-suite.json
PLAYWRIGHT_CHROMIUM_PATH=$(which chromium) npx playwright test   # 9 browser E2E tests
npm run lint                      # oxlint
```

## Known limitations

- Volatile or session-coupled SQL (random(), set_config triggers, temp tables, advisory locks — including inside schema-defined functions/triggers) is downgraded to inconclusive: determinism cannot be established.
- Concurrency, locking, lock timeouts, and production-scale performance are
  out of scope (they need a live server and real data volume).
- Extensions beyond the bundled PGlite set are unavailable; PL/pgSQL-heavy
  migrations are executed but not deeply understood.
- Candidate generation targets constraint/type/structure changes. Pure data
  migrations (bulk `UPDATE`/`INSERT … SELECT`) are executed, but their logic
  is not targeted.
- Results can differ subtly across PostgreSQL versions; the engine reports
  the version it ran against only implicitly via errors — treat findings as
  “breaks on a standards-conforming PostgreSQL”, not a version guarantee.

## Deployment

Static site. `npm run build` produces `dist/` (the PGlite wasm/data assets
are emitted automatically). Serve `dist/` from any static host **at the
origin root** of `mksargin.tech` (asset URLs are absolute; a subpath deploy
needs a rebuild with `base` set). No environment variables or backend.

Required/verified hosting settings (see `docs/release-qa.md` §4):

- `.wasm` → `application/wasm`; `.data` → `application/octet-stream`
  (vite preview sends an empty Content-Type for `.data` — fix at the host).
- Cache: hashed `/assets/*` → `public, max-age=31536000, immutable`;
  `index.html` → `no-cache`; favicon/OG → short-lived public cache.
- Compress (brotli preferred): WASM 9.47 MB → 2.67 MB, JS 598 KB → 161 KB.
- **No COOP/COEP headers** — verified unnecessary for this build; do not add.
- No SPA fallback needed (single page, anchor navigation only).
