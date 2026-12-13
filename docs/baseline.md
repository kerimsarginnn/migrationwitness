# Baseline — round 2 (before changes)

Measured 2026-12-13 on this machine.

## Commands

- `npm run lint` (oxlint): passes with 1 warning
  (`CodeEditor.tsx` ref access during render — `onChangeRef.current = onChange`).
- `npx vitest run`: **17/17 passed**, 12.0s wall (PGlite instances dominate).
- Playwright baseline shots (production preview): 4/4 sizes in 10.8s total;
  each size ran the critical example to `BREAKS — VERIFIED` in ~2–3s warm.
  First-ever browser run earlier measured ~4.7s including WASM fetch/compile.
- Screenshots: `docs/baseline/{1920x1080,1440x900,1280x800,390x844}-{idle,result}.png`.

## Known defects confirmed by code inspection (to fix in P0)

1. **Trial isolation**: rollback-only trials; `nextval`/sequence state survives
   rollback → cross-trial contamination possible (`engine.ts` trial()).
2. **No final independent verification**: minimized fixture returned without
   fresh-database re-verification (`engine.ts`).
3. **Deferred constraints**: trials never COMMIT or `SET CONSTRAINTS ALL
   IMMEDIATE`, so INITIALLY DEFERRED violations can be mislabeled valid.
4. **Coverage counting**: `candidatesTested` increments before insert validity;
   rejected-by-schema candidates inflate the count (`engine.ts` loop).
5. **Attribution**: category/explanation come from the generator hint, not
   from the actual PG error (`CandidateGenerator.describe`).
6. **Composite FK mispairing**: ANY-join on conkey/confkey (`candidates.ts`
   introspect) — positional pairing required.
7. **Filler validity**: `valid-value-N` breaks VARCHAR(3), existing CHECKs,
   SMALLINT maxima in boundary pool; identity GENERATED ALWAYS not excluded
   from explicit inserts; defaults not preferred.
8. **Dead whitespace candidates**: constructed, never added (`candidates.ts`).
9. **Identifier case**: `normalizeIdent` lowercases quoted identifiers;
   introspection is public-schema only, names from metadata are exact-case.
10. **Worker lifecycle**: timeout only on PGlite startup (60s race in worker);
    no overall deadline, no input-size bound; DB leak path if factory creates
    DB then schema exec throws before close (check paths).
11. **Stale UI state**: App allows edits/example-switch during run; result is
    not bound to an input snapshot/run id.
12. **Record table**: headers from `rows[0]` only; multi-table fixtures can
    misalign (`Results.tsx`).
13. **No JSON/Markdown export**; no run journal; examples are a horizontal
    strip (8 of 12 hidden at rest).
14. **Empty-db wording**: schema input may contain INSERTs; "empty database"
    label can be wrong.

## What already works (preserve)

Engine categories (10) + 3 real-world reconstructions verified in tests;
worker-based execution with terminate-cancel; verbatim PG errors; honest
no-counterexample wording; production build with hashed WASM assets.
