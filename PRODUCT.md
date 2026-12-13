# MigrationWitness — product truth

**What it is:** A browser-local developer tool that discovers database
records which are valid under an existing PostgreSQL schema but cause a
proposed migration to fail — and proves it by executing the schema, the
generated records, and the migration in a real PostgreSQL engine (PGlite,
WASM) inside a Web Worker. Property-based testing for migrations.

**Audience:** Backend/PostgreSQL engineers, SaaS teams, self-hosted software
maintainers, developers using AI agents to draft migrations, teams without
representative production data. Professional developers, at a desk, ~10
seconds to understand.

**Core job (Operate):** Paste schema + migration → run analysis → see a
verified counterexample (or an honest bounded "no counterexample found")
with the exact records, the verbatim PostgreSQL error, and a runnable
reproduction fixture. Also: try a real example in one click, no account.

**Non-negotiable truths:**
- A counterexample is claimed only if the original schema accepts the
  records AND the migration then fails in actual PostgreSQL execution,
  independently re-verified in a fresh database.
- "No counterexample found" is never "safe" — bounded by budget/seed.
- SQL never leaves the browser; no backend, no account, no credentials.
- Errors shown verbatim (message, DETAIL, SQLSTATE); explanations never
  replace them and never guess causes.
- No fabricated metrics, testimonials, customers, or benchmark claims.
  Real-world examples are labeled minimal reconstructions.

**Identity commitments from the brief:** precise, quiet, evidence-oriented
instrument; identity built around schema → data → migration → verdict
state transitions and reproducible evidence. Avoid AI-slop patterns
(purple-blue gradients, glassmorphism, blobs, emoji UI, fake terminals,
generic SaaS cards). Restraint learned from Linear/Vercel/Raycast/Stripe
craft, not their layouts.

**Surface mode:** Operate (the workbench) with a Persuade entry: compact
pitch + the working tool on the first screen.

**Canonical domain:** mksargin.tech. Static deploy, no server.
