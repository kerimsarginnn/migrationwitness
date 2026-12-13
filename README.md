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
- a copy/download-ready reproduction script: schema → data → migration.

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

Three examples are minimal reconstructions of real public incidents,
reproduced by this engine:

- Mastodon #14443 — case-insensitive unique index over accounts
  (<https://github.com/mastodon/mastodon/issues/14443>)
- LobeHub #9493 — `varchar(255)` narrowing over longer titles
  (<https://github.com/lobehub/lobehub/issues/9493>)
- GitLab #199909 — unique index over accumulated duplicate triples
  (<https://gitlab.com/gitlab-org/gitlab/-/issues/199909>)

## Architecture

```
src/engine/
  engine.ts      orchestration: schema → empty-db migration → candidates → minimize
  candidates.ts  live schema introspection (information_schema / pg_catalog)
                 + baseline/boundary candidate generation
  hints.ts       targeted migration parsing (prioritizes generation only;
                 nothing is ever claimed from parsing alone)
  worker.ts      PGlite in a dedicated Web Worker (wasm modules via ?init)
  client.ts      main-thread client; cancel = terminate + respawn worker
  types.ts       result taxonomy (counterexample / no-counterexample /
                 invalid-schema / migration-fails-empty / unsupported / interrupted)
src/components/  CodeMirror SQL editors, results panel (verdict → rows → error → repro)
src/examples.ts  executable example library
tests/e2e.spec.ts  Playwright: critical example, categories, invalid input, cancel
docs/            research.md (competitors + real incidents), design-notes.md
```

Correctness rules enforced by the engine:

1. A counterexample is claimed only if the generated records are **accepted
   by the original schema** and the migration **then fails** in PostgreSQL.
2. Every trial starts from the clean post-schema state (rolled-back
   transaction, or a fresh database for transactional/CONCURRENTLY migrations).
3. “No counterexample found” is never presented as “safe” — it is bounded by
   the search budget (default 48 candidates, up to 160) and seed.
4. SQLSTATEs and error text come from PostgreSQL itself, never synthesized.

## Tests

```bash
npm test                          # Vitest engine tests (real PGlite in Node)
PLAYWRIGHT_CHROMIUM_PATH=$(which chromium) npx playwright test   # browser E2E
```

## Known limitations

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
are emitted automatically). Serve `dist/` from any static host at
`mksargin.tech`; no environment variables or backend are required.
If your host supports custom headers, none are required — PGlite runs
without cross-origin isolation.
