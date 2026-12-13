# Audit: candidate generation (`candidates.ts` / `hints.ts` / `engine.ts`)

Scope: candidate generation only — `introspect()`, `CandidateGenerator`
(`filler`, `baseline`, `parentsFor`, `boundaryPool`, hinted + generic
generation) and the hint parsing that feeds it. `engine.ts` is covered only
where it consumes candidates (budget, empty-DB gate, trial loop).

Method: every finding below was reproduced against real PostgreSQL
(PGlite in Node) by (a) running `introspect()` + `generate()` and trying
each candidate's INSERTs in a rolled-back transaction (census:
`insertOk` / error-code breakdown), and/or (b) running the full
`analyze()` end-to-end. Line numbers refer to the current sources.
A census number like "0/17 insertOk" means: of 17 generated candidates,
none was accepted by the *original* schema, so `engine.ts` can never
report them as counterexamples — they silently burn budget and produce
false `no-counterexample` verdicts.

Design fact that shapes everything: a candidate is only useful if its
INSERTs succeed under the original schema (`engine.ts` trial loop,
`insertOk && migrationError`). `CandidateGenerator` is pure/sync — it
never queries the DB — so every constraint it does not introspect
(lengths, CHECKs, identity generation, composite FK shape, schemas) is a
constraint it will eventually violate with filler values.

## Prioritized summary

| # | Finding | Severity | Where |
|---|---------|----------|-------|
| 1 | `checkViolation()` capture-group indices are off by one: wrong column, `NaN` values, and **throws** on `IN` / `<> ''` / `IS NOT NULL` CHECKs | **Critical** | `hints.ts:96,207-258` |
| 2 | Text filler ignores `charMaxLen` — `VARCHAR(3)`/`CHAR(3)`/`VARCHAR(10)` email columns reject every baseline row | **High** | `candidates.ts:139-147,436-441` |
| 3 | Existing CHECK constraints are not introspected; fixed filler (`42.5`, `TRUE`, `2024-06-15`, `valid-value-n`) violates them | **High** | `candidates.ts:37-106,139-160` |
| 4 | `GENERATED ALWAYS` identity columns: PG reports `is_generated='NEVER'` for identity, so explicit FK/unique values are inserted → SQLSTATE `428C9` | **High** | `candidates.ts:72-73,167-193,195-210` |
| 5 | Composite FK introspection cross-joins `ANY(conkey)` × `ANY(confkey)` — mispairs columns, never builds the matching parent tuple | **High** | `candidates.ts:79-86,195-210` |
| 6 | Columns with defaults are always overridden with filler; `hasDefault` is computed but never read | Medium | `candidates.ts:13-14,70-71,182-193` |
| 7 | Integer/numeric boundary pools ignore column width (`SMALLINT` gets `2147483648`; `NUMERIC(2,1)` gets `42.5`) | Medium | `candidates.ts:150-153,436-450` |
| 8 | Quoted/mixed-case identifiers: `normalizeIdent` lowercases everything, hint lookup never matches metadata | Medium | `sql.ts:42-44`, `hints.ts` (all), `candidates.ts:122-124,187` |
| 9 | Schema-qualified tables are invisible: introspection is `public`-only, hint schema prefix is discarded | Medium | `candidates.ts:41,49,85`, `hints.ts:107-109` (and siblings), `sql.ts:33-38` |
| 10 | Unbounded `'x'.repeat(n)` for huge lengths: ~50 MB of generated SQL at PG's max `VARCHAR(10485760)`; `RangeError` beyond ~2³⁰ | Medium | `candidates.ts:321-328,439`, `hints.ts:219` |
| 11 | Hint regex gaps: multi-word types truncated, `ONLY`, comma-actions, `IF NOT EXISTS`, inline `REFERENCES`, `NULLS NOT DISTINCT`, `USING` dropped | Medium | `hints.ts:114-200` |
| 12 | `columnsInExpr` denylist leaks fake columns (`::text` casts, `trim(trailing from …)`); `''` itself does **not** leak (verified) | Low–Med | `hints.ts:77-95` |
| 13 | Generic whitespace candidates are built and `void`-ed — dead code, never added | Low | `candidates.ts:411-417` |
| 14 | FK-orphan hint values are hardcoded ints (`999999001`) regardless of ref-column type (`uuid` → `42804`) | Low–Med | `candidates.ts:353-365` |

---

## 1. `checkViolation()` group indices are off by one — crashes whole analyses

**Severity: Critical** (uncaught exception aborts the analysis; the
commonest CHECK shapes are affected)

`IDENT` (`hints.ts:96`) is `"?([a-zA-Z_][a-zA-Z0-9_]*)"?` — exactly
**one** capture group. But most branches of `checkViolation`
(`hints.ts:207-258`) read `m[2]` as the column, `m[3]` as the operator
and `m[4]` as the number, i.e. they assume two groups. Verified
behaviour:

| Expression | Branch | Result |
|---|---|---|
| `length(name) >= 5` | length (`:213-219`) | `{column: '>=', value: ''}` — `parseInt(undefined)=NaN`, `repeat(NaN)=''` |
| `length(name) <= 5` | length | `{column: '<=', value: ''}` — empty string *satisfies* the CHECK; candidate is useless |
| `balance >= 0` | numeric (`:225-231`) | `{column: '>=', value: NaN}` |
| `balance < 100` | numeric | `{column: '<', value: NaN}` |
| `status <> ''` | `:233` | **throws** `TypeError` (`normalizeIdent(undefined)`) |
| `status IN ('a','b')` | `:237-242` | **throws** `TypeError: Cannot read properties of undefined (reading 'match')` |
| `x IS NOT NULL` | `:245` | **throws** `TypeError` |
| `0 < balance` | flipped (`:251-257`) | correct — the only branch whose indices match the pattern |

End-to-end confirmation: schema `t(status text, note text)` + migration
`ADD CONSTRAINT c CHECK (status IN ('a','b'))` makes `analyze()` throw
`TypeError` after ~0.8 s (empty-DB test passes, then `generate()` calls
`checkViolation` at `candidates.ts:304` with no `try/catch`, and
`engine.ts:179-182` does not guard `generate()` either). The user gets a
worker error instead of a verdict.

Why existing tests don't catch it: `CHECK (balance >= 0)` still yields a
counterexample — via the *generic* boundary pool (`-1`), not the hinted
path. Probe E2 found `balance=-1` at candidate #3 while the hinted
candidate carried column `'>'`. The hinted CHECK path has effectively
never worked for length/numeric/IN shapes; it only adds a baseline row
(override key `'>='` matches no column in `baseline()`,
`candidates.ts:187-190`, so the row is plain filler).

### Fix recipe

1. Correct the indices per branch (patterns have groups
   `1=ident, 2=op, 3=num` for length/numeric; `1=ident` for
   `<> ''` / `IN` / `IS NOT NULL`):
   - length branch (`:211-220`): `col=m[1]`, `op=m[2]`, `n=parseInt(m[3])`.
   - numeric branch (`:223-231`): same.
   - `<> ''` (`:233`), `IN` (`:237`), `IS NOT NULL` (`:245`): `col=m[1]`.
   - flipped branch (`:251`): already correct, leave as the reference.
   Safer long-term: switch `IDENT` uses in `checkViolation` to named
   groups (`(?<col>…)`, `(?<op>…)`, `(?<n>…)`) so indices can't drift.
2. Enforce the contract "returns `undefined`, never throws": wrap the
   body defensively and add a unit test per branch asserting
   `{column, value}` exactly (including `IN`, `<> ''`, `IS NOT NULL`,
   both length directions). Also guard the call site
   (`candidates.ts:303-308`) with `try/catch` → treat as `undefined`,
   so a future parser bug degrades to generic probing instead of
   killing the run.
3. While here: the length branches must respect the cap in finding 10
   (`'x'.repeat(n+1)` with `n` from user SQL).

---

## 2. Text filler ignores `VARCHAR(n)` / `CHAR(n)` length

**Severity: High** (any table with a short string column becomes
unprobeable; false `no-counterexample`)

`filler()` (`candidates.ts:139-147`) returns `valid-value-${n}` (13+
chars), `user${n}@example.com` (17+), `https://example.com/${n}` (20+)
without ever looking at `col.charMaxLen` — even though introspection
fetches it (`:47,:66`) and `boundaryPool` uses it (`:439`).

Reproduced:

- `t(code varchar(3) NOT NULL, note text)` +
  `ALTER … note SET NOT NULL` → **15/17 candidates fail** with `22001
  value too long for type character varying(3)`; the only 2 accepted are
  boundary rows that override `code` with `''`/`' '`. Full `analyze()`:
  `no-counterexample`, although `INSERT … ('ab', NULL)` is a valid
  original-schema row that breaks the migration.
- `email varchar(10)` → 15/17 fail (`user1@example.com` is 17 chars).
- `code char(3)` → same 15/17 (`22001`).

Related waste in `boundaryPool` (`:438-439`): for a bounded column the
pool *prepends* `'x'.repeat(charMaxLen+1)` — a value that is invalid
under the **original** schema by construction. It can only ever burn
budget in generic/check contexts (it is not the varchar-narrow path,
which is hinted separately at `:321-328`). The fixed `'x'.repeat(300)`
in the same pool is likewise always rejected for `VARCHAR(<300)`.

### Fix recipe

1. In `filler()` text branch, bound every generated string:
   ```ts
   const fit = (s: string) => col.charMaxLen ? s.slice(0, col.charMaxLen) : s;
   ```
   but slicing `user12@example.com` to 3 chars loses per-counter
   uniqueness. Better: build within budget —
   `const suffix = String(n); const body = 'x'.repeat(Math.max(0, max-len(suffix))) + suffix`
   for the plain case; for `email`/`url` shapes only use the fancy
   template when `charMaxLen` is null or ≥ template length, else fall
   back to the digit-suffixed token (baseline rows only need to be
   *valid*, not pretty — readability matters mainly for counterexamples,
   which keep the overridden column value verbatim).
2. Split `boundaryPool(col, mode)`:
   - mode `within-original` (generic, check-hint): `[maxLen-1, maxLen,
     '', ' ']` clamped to `charMaxLen`; never emit `charMaxLen+1` or
     `repeat(300)` above the limit.
   - mode `exceeds-original` (only legitimate when the *source* type is
     wider than the target — i.e. the type-change path where source
     `charMaxLen` is null): keep `repeat(300)` / `charMaxLen+1` there.
3. Apply the same bound in the case-variant generic pair
   (`:407-417`, `'Valid-Value-41'` is 14 chars) and in
   `unique-expr` variants (`:276-300`).

---

## 3. Existing CHECK constraints defeat the filler (not introspected)

**Severity: High** (whole classes of real schemas return false
"no counterexample")

`introspect()` (`candidates.ts:37-106`) reads tables, columns, FKs and
enums — never `pg_constraint contype='c'`. `filler()` therefore uses
one fixed value per type (`42.5`, `TRUE`, `2024-06-15`,
`valid-value-n`, `:150-157`). Repro census (migration
`SET NOT NULL` on an unrelated column; a valid row clearly exists):

| Existing CHECK | Filler | insertOk |
|---|---|---|
| `balance numeric CHECK (balance >= 1000)` | `42.5` | 1/15 (`23514`) |
| `status text CHECK (status IN ('active','paused'))` | `valid-value-1` | **0/17** (`23514`) |
| `flag boolean CHECK (flag = false)` | `TRUE` | 1/12 (`23514`) |
| `d date CHECK (d > DATE '2025-01-01')` | `2024-06-15` | 1/13 (`23514`) |

End-to-end: the IN-list schema returns `no-counterexample` (17 tested)
for `SET NOT NULL` on `note`, even though `(status='active', note=NULL)`
is a valid breaking row. The few accepted candidates are boundary rows
that happen to override the checked column (`''`, `-1`, …) — noise, not
the intended row.

Note the asymmetry: PG *enums* are handled (`enumValues`, `:94-105`),
but the far more common "CHECK as poor-man's enum" is not. Domain types
are likewise invisible (`data_type='USER-DEFINED'`, `udtName`=domain
name → falls through to `valid-value-n`).

### Fix recipe

1. Introspect CHECKs in `introspect()`:
   ```sql
   SELECT con.conrelid::regclass::text AS table_name, pg_get_constraintdef(con.oid) AS def
   FROM pg_constraint con WHERE con.contype='c' AND con.conrelid IN (…public tables…)
   ```
   Store `checks: Record<table, string[]>` on `SchemaMeta` /
   `TableMeta.checks`.
2. Derive *satisfying* filler per column from the simple shapes, in
   priority order (mirror of `checkViolation` but inverted):
   `col IN ('a',…)` → first literal; `col >= n` → `n + margin`;
   `col > n` → `n+1`; `col <= n` → `n-1` (clamped to type bounds);
   `length(col) >= n` → `'x'.repeat(n)` (then apply finding-2 bound);
   `col <> ''` → `'x'`; `col IS NOT NULL` → filler; boolean
   `CHECK(flag)` / `CHECK(NOT flag)` → `true`/`false`.
   Implementation point: a new `satisfyingValue(col, checks)` consulted
   by `filler()` before the type-default table. Reuse one small parser
   for both directions instead of two regex sets.
3. For uninterpretable CHECKs, fall back to finding 6 (omit defaulted
   columns — the default usually satisfies the check by construction)
   and, longer term, consider making `CandidateGenerator` optionally
   DB-aware: generate → trial-insert → on `23514`, read the constraint
   name and mutate. That is an architecture change; steps 1–2 cover the
   overwhelmingly common shapes.

---

## 4. `GENERATED ALWAYS` identity columns break every FK-parent synthesis

**Severity: High** (any `GENERATED ALWAYS AS IDENTITY` PK with FK
children is unprobeable)

Root cause is a metadata subtlety: for identity columns PostgreSQL
reports `is_identity='YES'` but **`is_generated='NEVER'`** in
`information_schema.columns` (verified directly against PGlite for both
`GENERATED ALWAYS` and `GENERATED BY DEFAULT`). So:

- `isGenerated` (`candidates.ts:73`) is `false` for identity columns —
  `settableCols()` (`:167-169`) correctly keeps *stored generated*
  columns out, but identity columns stay in.
- `baseline()` (`:186-190`): `isAutoValue(col)` is true, but the moment
  an override exists (`parentsFor` sets `{[refColumn]: v}`, `unique`
  hints set filler) the column is emitted explicitly.
- For `GENERATED ALWAYS`, PG rejects any non-`DEFAULT` value with
  **SQLSTATE 428C9** `cannot insert a non-DEFAULT value into column`.

Reproduced: `parent(id bigint GENERATED ALWAYS AS IDENTITY PK)`,
`child(parent_id → parent.id)`, migration `SET NOT NULL` on child →
**0/17 insertOk, 16× `428C9`**. First candidate literally inserts
`INSERT INTO "parent" ("id","name") VALUES (101,'valid-value-101')`.
Control with `GENERATED BY DEFAULT`: 16/17 insertOk. Full `analyze()`
on the ALWAYS schema: false `no-counterexample`.

The same defect hits hinted overrides directly on the identity column
(unique/not-null hints on an ALWAYS column are emitted explicitly and
rejected), and any FK whose referenced column is ALWAYS-generated —
i.e. the standard modern PK style.

### Fix recipe

1. Introspect the generation kind properly — add
   `identity_generation` (information_schema) or `a.attidentity`
   (`'a'`/`'d'`) from `pg_attribute` to `ColumnMeta`
   (`identityGeneration: 'ALWAYS' | 'BY DEFAULT' | null`).
2. `settableCols()`: exclude `identityGeneration==='ALWAYS'` exactly
   like stored-generated columns; in `baseline()`, drop/ignore
   overrides for such columns (logically they can never be set).
3. Parent synthesis must still *coordinate* child FK value ↔ parent id
   when the id is ALWAYS-generated. Options, in order of invasiveness:
   a. **Session `currval` expression**: parent row omits the id
      (`DEFAULT`); child FK value becomes the SQL expression
      `currval(pg_get_serial_sequence('parent','id'))` instead of a
      literal. Requires `insertStatement`/`sqlLiteral` to support a raw
      marker value type, and relies on trial execution being
      single-session sequential (true in both `engine.ts` paths).
   b. **`setval` pre-statement**: emit
      `SELECT setval(pg_get_serial_sequence('parent','id'), N, false)`
      before the parent insert (parent uses `DEFAULT`, child uses
      literal `N`). Keeps literal values, but adds a statement with no
      corresponding row — the minimizer in `engine.ts` (parallel
      rows/statements arrays) must be taught to keep it attached.
   c. Single CTE statement per parent+child
      (`WITH p AS (INSERT … RETURNING id) INSERT INTO child …
      SELECT … FROM p`) — cleanest execution semantics, biggest
      refactor of `Candidate` (statements ≠ rows 1:1).
   Recommend (a) as the minimal correct fix; (b) if literal-only
   statements must be preserved.

---

## 5. Composite FKs are mispaired by the `ANY` cross-join

**Severity: High** (composite-FK children can never be inserted)

The FK introspection query (`candidates.ts:79-86`) joins
`attnum = ANY(con.conkey)` and `attnum = ANY(con.confkey)`
independently — a cross product within the constraint. For
`FOREIGN KEY(x,y) REFERENCES parent(a,b)` it returns **4 rows**
(`x→a, x→b, y→a, y→b`). `FkMeta` (`:24-29`) is a flat single-column
pair with no constraint id or ordinal, so `parentsFor()`
(`:195-210`) dutifully manufactures one parent per bogus pair, each
setting only one referenced column, and never the matching tuple.

Reproduced (`x,y int`, `a,b int`): introspection shows the 4 cross
pairs; census **0/22 insertOk** (18× `23503` FK violation). First
candidate:

```sql
INSERT INTO "parent" ("a","b") VALUES (101, 201);
INSERT INTO "parent" ("a","b") VALUES (201, 101);
INSERT INTO "child" ("x","y","note") VALUES (101, 101, NULL);  -- needs parent (101,101), never created
```

(Child `x` and `y` collide at `101` because `filler` is counter-only
for ints — a side smell worth noting.) With mismatched types
`(x int, y text) → (a int, b text)` the wrong pairings actively corrupt
parents: census 0/20, 16× `22P02 invalid input syntax for type integer:
"valid-value-1"` from `INSERT INTO parent(a,b) VALUES (202, 101)`-style
rows.

### Fix recipe

1. Pair by ordinal with `unnest … WITH ORDINALITY`:
   ```sql
   JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY
     AS k(attnum, refattnum, ord) ON true
   JOIN pg_attribute a  ON a.attrelid  = cl.oid AND a.attnum  = k.attnum
   JOIN pg_attribute af ON af.attrelid = cf.oid AND af.attnum = k.refattnum
   ```
   and select `con.oid AS constraint_id, k.ord`.
2. Model it honestly: group by constraint into
   `CompositeFk { table, columns[], refTable, refColumns[], constraintId }`
   (keep the flat `FkMeta` only as a derived view if something needs it).
3. `parentsFor()`: for a composite FK, create **one** parent row whose
   overrides are the whole tuple
   `{[refColumns[i]]: row.values[columns[i]]}`, dedupe on the tuple
   string, recurse once. Single-column FKs are the `columns.length===1`
   case of the same code.

---

## 6. Defaulted columns are overridden — good defaults thrown away

**Severity: Medium** (turns valid schemas into filler failures;
compounds findings 2–3)

`baseline()` (`candidates.ts:186-191`) emits filler for every
non-auto column, whether or not it has a default. `hasDefault` /
`defaultExpr` are introspected (`:13-14,70-71`) but `hasDefault` is
**never read anywhere** (verified by grep; `defaultExpr` is read only
for the `nextval(` serial check in `isAutoValue`).

Reproduced: `t(status text NOT NULL DEFAULT 'active' CHECK(status IN
('active','paused')), code varchar(2) NOT NULL DEFAULT 'AB', note
text)` + `SET NOT NULL note` → **0/22 insertOk** (20× `22001` on
`code`, 2× `23514` on `status`). Omitting both defaulted columns would
insert `('active','AB',NULL)` — valid, and exactly the row needed.
Defaults are usually the schema author's own "known-good value", and
they satisfy CHECKs/lengths by construction.

### Fix recipe

In `baseline()`, skip a column when all hold: no explicit override for
it, `col.hasDefault`, and it is not needed as an explicit FK value.
Concretely:

```ts
if (!(col.name in overrides) && col.hasDefault && !fkColumnsOf(table).has(col.name)) continue;
```

Caveats to encode explicitly: (a) hinted targets (unique/FK/not-null
columns) always pass overrides, so they are unaffected; (b) FK columns
keep explicit filler + parent synthesis (an omitted FK column would
take its default, which may be `NULL` or a constant with no parent);
(c) `nextval` defaults are already omitted via `isAutoValue` — this
generalizes that idea to `now()`, `gen_random_uuid()`, constants, etc.
Side benefit: fixtures become more readable (finding-4-style noise
rows shrink).

---

## 7. Boundary pools ignore integer/numeric widths

**Severity: Medium** (budget waste; misleading "boundary" candidates)

`boundaryPool()` (`candidates.ts:440-441`) returns the same
`[-1, 0, 2147483647, 2147483648, 9999999999]` for every integer type.
For `SMALLINT` the last three all exceed `32767`. Census:
`t(n smallint …)` → 5/16 fail `22003 smallint out of range` (the two
overflow values appear via both the generic loop, which slices
`pool.slice(0,4)` at `:399`, and the duplicated-row paths). The
assignment's premise is confirmed — baseline filler `100+n` is fine for
smallint; only the *boundary/type-change* pools are wrong.

Same conflation in the type-change branch (`:337-347`): values meant
for a TEXT→INT conversion (`'2147483648'`, `'999999999999'`) are also
used when the source column is e.g. `SMALLINT`, where they can't even
be inserted under the original schema. And `NUMERIC(p,s)` bounds are
never applied: precision/scale are introspected (`:10-11,67-68`) but
unused, so filler `42.5` (`:151`) overflows `NUMERIC(2,1)` — census
12/15 fail `22003 numeric field overflow` (max is 9.9).

### Fix recipe

Make `boundaryPool(col, purpose)` width-aware using `udtName`
(`int2/int4/int8`) and `numPrecision/numScale`:

- `int2`: `[-1, 0, 32767]` (within-original) — drop values the original
  type cannot hold unless `purpose==='type-change'` *and* source is a
  wider type.
- `int4`: `[-1, 0, 2147483647]` within-original; `2147483648` only in
  the type-change pool for text/bigint sources.
- `numeric(p,s)`: filler = largest safely-fitting value, e.g.
  `10^(p-s) - 10^(-s)` scaled down, or simply `1` (with scale digits)
  when `p-s < 2`; boundary pool = `[0, -1, 10^(p-s+1)]` subject to the
  same purpose rule.
- Also fix the adjacent `time` filler while in there: the
  `includes('time')` test at `:156` sends timestamp strings to
  `TIME` columns — census 0/11, `22007 invalid input syntax for type
  time: "2024-06-15T12:00:00Z"`. Branch on `dataType` prefix
  (`timestamp…` vs `time…`) and emit `12:00:00` for bare `time`.

(`int[]` filler `'{}'` verified fine — 11/11 insertOk.)

---

## 8. Quoted / mixed-case identifiers never match hint metadata

**Severity: Medium** (total blindness for the affected table when the
migration uses quoted names; silent)

`normalizeIdent` (`sql.ts:42-44`) strips quotes **and lowercases
unconditionally**. PostgreSQL folds *unquoted* identifiers to lowercase
but preserves *quoted* ones. Metadata keeps the real case
(`"MyTable"`, `"MyCol"`), while every hint path lowercases
(`hints.ts:108-109,115,138,154,168-170,176-177,193-194` +
`columnsInExpr:90`), and lookups are exact-string
(`candidates.ts:122-124` `t.name === name`; override application
`col.name in overrides` at `:187`).

Reproduced: schema `CREATE TABLE "MyTable"("MyCol" int, "NoteCol"
text)`, migration `ALTER TABLE "MyTable" ALTER COLUMN "NoteCol" SET
NOT NULL` → hint `{table:'mytable', columns:['notecol']}` →
`generate()` returns **0 candidates** (hint loop skips, and
`tablesToProbe` is then just `['mytable']`, which also misses) →
`analyze()`: `no-counterexample` with `candidatesTested=0`. Control:
with a hint-less migration the generic path works fine
(`INSERT INTO "MyTable" ("MyCol",…)`, 14/15 insertOk) — which also
falsifies the reassuring comment at `engine.ts:104-106` ("candidates
were generated from live metadata, so they agree"); they agree only
when no hint is involved. Secondary mismatches: even if the table
matched, a lowercased column override silently becomes a plain
baseline row (the finding-1 failure shape).

Note also `IDENT` (`hints.ts:96`) cannot express quoted identifiers
with spaces, `$`, or a leading digit (`"order items"`), and `\w` in the
inline index regex (`:114`) has the same limits.

### Fix recipe

1. Give `normalizeIdent` PostgreSQL semantics: if the raw token starts
   with `"`, strip/unescape quotes and **preserve case**; otherwise
   lowercase. (Callers that already captured groups must pass the raw
   token incl. quotes — the current regexes keep them, since `IDENT`
   includes the optional quotes outside the capture group; adjust
   groups accordingly.)
2. Broaden the quoted branch of `IDENT`:
   `(?:"((?:[^"]|"")+)")|([a-zA-Z_][a-zA-Z0-9_$]*)` and teach the
   handful of regexes to accept either alternative.
3. Lookup hardening in `CandidateGenerator.table()` / column find:
   exact match first; fall back to a case-insensitive match **only if
   unique** (PG permits `"Foo"` and `foo` to coexist — an ambiguous
   fallback would be a wrong-table bug, so uniqueness is essential).
4. Regression tests: quoted mixed-case table+column for each hint kind;
   a `"Foo"`/`"foo"` collision pair asserting exact-match wins.

---

## 9. Schema-qualified tables: introspection is `public`-only

**Severity: Medium** (non-`public` schemas unsupported despite hint
regexes bothering to parse the schema prefix)

`introspect()` filters `table_schema='public'` (`candidates.ts:41,49`)
and `cl.relnamespace = 'public'::regnamespace` for FKs (`:85`); enums
are collected schema-blind (`:94-105`, keyed by bare `udt_name`).
Meanwhile the hint regexes *do* capture an optional schema
(`hints.ts:107` `(?:IDENT\.)?IDENT` puts it in `m[1]`) — and then throw
it away (`normalizeIdent(m[2])`).

Reproduced: `CREATE SCHEMA app; CREATE TABLE app.t(…)` alone →
`introspect()` finds no tables → `analyze()` returns
`invalid-schema` ("No tables in public schema…"). With a dummy public
table added, `app.t` is still invisible: hint resolves to `t`, lookup
fails, **0 candidates**. Worse mixed case: if a same-named public table
exists, the `app.`-migration's candidates are generated against the
public table — rows insert fine, the migration (on `app.t`) may then
"fail" for unrelated reasons and be reported against the wrong table.

`insertStatement` (`sql.ts:33-38`) also emits unqualified
`INSERT INTO "t"`, relying on `search_path`.

### Fix recipe

1. Introspect all non-system schemas: join `pg_namespace`, exclude
   `pg_catalog`, `information_schema`, `pg_toast*` (or use
   `current_schemas(false)` plus any schema named in the schema SQL —
   simplest robust default: everything except the system catalogs).
   Carry `schema` on `TableMeta` and both sides of `FkMeta`; key enums
   by `typnamespace`.
2. Plumb the already-captured schema through `MigrationHint.schema?`
   (optional captures `m[1]`/`m[4]` in `hints.ts:107,134,150,165,175,189`
   and the inline regex at `:114`); `CandidateGenerator.table()` keys
   on `schema.name`, defaulting to the first schema in `search_path`
   order when the hint is unqualified.
3. Qualify inserts: `quoteIdent(schema) + '.' + quoteIdent(table)` in
   `insertStatement` (add a schema parameter; keep a
   default-`public` overload for compatibility). This also removes the
   `search_path` ambiguity for finding 8's fallback.

---

## 10. Unbounded `repeat()` in generated strings (memory / crash)

**Severity: Medium** (PG-max widths already generate ~50 MB of SQL
strings per run; the post-fix-of-finding-1 length CHECK makes it a
request-triggerable crash)

Three uncapped sites materialize JS strings sized by user SQL:

- `candidates.ts:325-327` (varchar-narrow):
  `'x'.repeat(n+1)` and `'x'.repeat(Math.max(n*4, n+50))` where `n` is
  parsed straight from the migration's `VARCHAR(n)`.
- `candidates.ts:439`: `'x'.repeat(col.charMaxLen + 1)`.
- `hints.ts:219`: `'x'.repeat(n + 1)` from `CHECK(length(c) <= n)`
  (currently masked by finding 1's `NaN`, which yields `''`).

Measured: `TYPE VARCHAR(10000000)` on a `text` column → `generate()`
produces 13 candidates totalling **50,009,993 chars** of statements
(10 M + 40 M + joins), all retained in the `out` array, and `add()`'s
dedupe key (`candidates.ts:236-242`, `statements.join('\n')`) copies
each full string again. This happens *before* any trial runs, so even
an immediately-found counterexample pays it (verified end-to-end at
PG's max `VARCHAR(10485760)`: found at candidate #1, but all 13
candidates incl. the 41 MB one were already generated). Direct
`generate()` at `n=2147483647` throws `RangeError: Invalid string
length`.

Reachability through `analyze()` today is bounded: PG rejects
`VARCHAR(n>10485760)` (`22023`, verified), and the empty-DB gate
(`engine.ts:157-170`) returns before `generate()` for migrations that
fail on empty tables — so the `RangeError` is latent in the
`generate()` API itself. But at the PG-legal maximum the memory blowup
is real in a browser worker, and **fixing finding 1 without fixing
this** makes `CHECK (length(name) <= 2000000000)` a reachable
`RangeError` (empty table passes it trivially).

### Fix recipe

1. Centralize: `safeRepeat(ch, n, cap=1_000_000)` returning `null`
   (candidate skipped, with a note) when `n > cap`. Apply at all three
   sites and at `candidates.ts:342` (`'9'.repeat(p-s+1)` — `p` from
   user `NUMERIC(p,s)`).
2. Drop the redundant second narrowing row: `n+1` already violates
   `VARCHAR(n)`; `4n`/`n+50` adds overflow risk without new coverage
   (keep at most `min(2n, cap)` for the "much longer" flavour).
3. For legitimately huge `n` where a violation must exceed `n`, emit
   the SQL expression `repeat('x', n+1)` instead of a JS string
   (needs the raw-expression literal support from finding 4a) — PG
   allocates server-side; the worker never holds the string. Or skip
   with an explicit note when `n+1 > cap`: the practical loss is nil
   (narrowing to >1 M chars is a pathological migration).
4. Dedupe key: hash statements (`length + simple hash`) instead of
   retaining joined copies.

---

## 11. Hint regex coverage gaps (and one verified non-gap)

**Severity: Medium** (each gap silently demotes a targeted migration
to generic probing — or, for `ONLY`/comma cases, to probing the wrong
column set). `SET DATA TYPE` is **handled** (`hints.ts:176`,
`(?:set\s+data\s+)?type`) — verified for both `SET DATA TYPE int` and
`SET DATA TYPE VARCHAR(10)`. The real gaps, all reproduced via
`parseHints`:

| Migration fragment | Result today | Root cause |
|---|---|---|
| `ALTER TABLE t ALTER COLUMN c TYPE double precision` | `detail:'double'` → no branch in `candidates.ts:337-347` matches → falls back to boundary pool | type capture is one word (`hints.ts:176`) |
| `… TYPE character varying(10)` | `detail:'character'`, kind `type-change` (not `varchar-narrow!`) — works only accidentally via `/char/` test at `candidates.ts:346` | same; the `vn` regexes at `:179` never see `(10)` |
| `… TYPE bit varying(5)` | `detail:'bit'` | same |
| `… TYPE timestamp without time zone` | `detail:'timestamp'` (benign) | same |
| `ALTER TABLE ONLY t …` / `… ON ONLY t (…)` | **no hint** | `ONLY` not in the patterns (`:107,:114`) — `pg_dump` emits `ONLY` pervasively |
| `ALTER TABLE t ALTER COLUMN a SET NOT NULL, ALTER COLUMN b TYPE int` | only `a` hinted; `b` missed | patterns anchor on `alter table …` once |
| `ADD COLUMN IF NOT EXISTS c int NOT NULL` | hint column `'if'` | `IF NOT EXISTS` not consumed (`:189`) |
| `ADD COLUMN p int REFERENCES parent(id)` | **no FK hint** (generic orphans only cover pre-existing FKs, `candidates.ts:418-422`) | FK pattern (`:165`) requires the `FOREIGN KEY (…)` form |
| `ADD CONSTRAINT u UNIQUE NULLS NOT DISTINCT (email)` | **no hint** | `\s*\(` expected right after `unique` (`:134`) |
| `ALTER COLUMN c TYPE int USING (c::int)` | hint ok, `USING` expression silently dropped | capture stops before `USING`; `candidates.ts:331-351` assumes bare-cast semantics (e.g. `USING (left(c,3))` *truncates* — the `x.repeat(n+1)` candidate then succeeds through the migration and is wasted; conversely `USING` failures different from cast failures are never generated) |

### Fix recipe

1. Replace the one-word type capture with an ordered alternation of
   multi-word types (`character varying`, `double precision`,
   `timestamp (without|with time zone)?`, `time …`, `bit varying`,
   `national character varying`) followed by the simple-name fallback,
   or capture up to a terminator (`USING`, `,`, `;`, end) with balanced
   parens. Keep the `varchar-narrow` detection operating on the full
   captured text.
2. Add optional `ONLY\s+` after `TABLE` and after `ON` in the index
   pattern.
3. Split the migration into statements on top-level `;` first, then
   within `ALTER TABLE` split actions on top-level commas and run the
   per-action patterns (`SET NOT NULL`, `TYPE …`) per action. This one
   restructure fixes the comma case and reduces cross-statement
   false positives.
4. Consume `IF NOT EXISTS` / `IF EXISTS` in the add-column pattern;
   allow optional `NULLS NOT DISTINCT` before `(` in the unique
   pattern; add an inline-`REFERENCES` pattern for `ADD COLUMN`.
5. Capture a trailing `USING (…)` into `hint.detail` (new field
   `usingExpr?`); when present, deprioritize bare-cast candidate values
   and label candidates with the expression. Full USING-aware value
   synthesis is out of scope — at minimum the hint must not pretend the
   cast is bare.

---

## 12. `columnsInExpr`: fake columns leak; `''` does not

**Severity: Low–Med** (misclassified hint kind → wrong override set)

`columnsInExpr` (`hints.ts:85-95`) blanks string literals first
(`/'[^']*'/g → "''"`), then drops identifiers in the hand-grown
`NON_COLUMN` denylist (`:77-83`). Verified directly:

- `coalesce(lower(domain),'')` → columns `['domain']`, transform
  `LOWER` — **correct**; the empty-string literal does not leak an
  identifier (string blanking happens before identifier scan, and
  `coalesce` is denylisted). Residual gap only: NULL→`''` collision
  semantics are not modelled (candidates use non-NULL case variants;
  the exact-duplicate candidate usually saves the day).
- `(lower(email)::text)` → columns `['email','text']`, kind
  misclassified as `composite-unique` — the cast type leaks as a column.
- `trim(trailing from email)` → columns
  `['trailing','from','email']`, kind `composite-unique` — ANSI
  `TRIM` syntax leaks keywords (transform is still detected as `TRIM`).
- Any non-denylisted function (`sha256(email)`, `regexp_replace(…)`,
  `extract(year from created_at)`) leaks its name (and argument
  keywords) as fake columns; the resulting multi-column hint generates
  overrides only for real columns (`candidates.ts:238-243` skips
  unknowns) but with the wrong kind/label and extra wasted candidates.

### Fix recipe

In `columnsInExpr`, before the identifier scan: strip casts
(`::type-name` incl. parenthesized modifiers and array `[]`), and drop
any identifier immediately followed by `(` (function-call name) —
this subsumes most of the function denylist. Special-case
`TRIM([BOTH|LEADING|TRAILING] … FROM expr)` to extract only `expr`.
Add `from/trailing/leading/both` and common type names to `NON_COLUMN`
as belt-and-braces. Unit tests: the four expressions above must yield
exactly `['domain']`, `['email']`, `['email']`, `['created_at']`.

---

## 13. Generic whitespace candidates are dead code

**Severity: Low** (generic-probing blind spot only; hinted TRIM works)

`candidates.ts:411-417` builds `w1`/`w2` (space-padded variants) and
then `void w1; void w2;` — they are never `add()`ed. Census with a
hint-less migration confirms zero whitespace/trim-labelled candidates.
The hinted path does cover `TRIM()`/`BTRIM()` indexes
(`unique-expr`, `candidates.ts:276-300`; census: hinted trim index
works), so the loss is confined to cases the hint regexes miss
(finding 11) — precisely where the generic fallback is supposed to
help. Adjacent wart in the hinted path: for an `email`-named column
the case-variant pair (`Ali@Example.com`/`ali@example.com`) overrides
the TRIM variants regardless of `hint.transform` (`:288-292`), so the
first hinted candidate cannot collide under `trim()` (it is saved by
the exact-duplicate candidate that follows).

### Fix recipe

```ts
add(this.make('generic', `Whitespace-variant pair in ${tableName}.${col.name}`,
              this.withParentsMulti([w1, w2])));
```

Guard with finding 2's length bound (a leading space overflows
`VARCHAR(n)` at exactly `n` chars), and in the `unique-expr` branch
only use the email case-pair when `transform` is `LOWER`/`UPPER`/unset
— for `TRIM`/`BTRIM` use the space variants.

---

## 14. FK-orphan hint values ignore the referenced column's type

**Severity: Low–Med** (new-FK migrations on `uuid`/`text`-keyed parents
get zero valid orphan candidates from the targeted path)

The `fk` hint branch (`candidates.ts:353-365`) hardcodes orphan values
`[999999001, 999999002]` and even `void`s the parsed `refTable`
(`hint.detail`, `:363`) — the referenced column's type is never
consulted. Reproduced: `parent(id uuid PK)`, migration
`ADD FOREIGN KEY(pid) REFERENCES parent(id)` → both targeted
candidates fail `42804 column "pid" is of type uuid but expression is
of type integer`; only generic candidates remain. (For `text` ref
columns the bare integer happens to cast, masking the bug.)

### Fix recipe

Resolve `hint.detail` (ref table) + the FK's referenced column(s)
(finding 11.4's inline-references capture should record them too) in
`SchemaMeta`; derive the orphan from the ref column's type:
`uuid(n)` for uuid, `'__orphan__' + n` for text (length-bounded per
finding 2), `999999001` for ints. For composite FKs (finding 5),
orphan the whole tuple by perturbing one component.

---

## Cross-cutting recommendations (in order)

1. **Land finding 1 + the `generate()` guard first** — it is a crash,
   the fix is a handful of indices, and it unblocks every CHECK-shaped
   migration. Add per-branch unit tests for `checkViolation` in the
   same change; the flipped-comparison branch is the reference for
   index discipline (or switch to named groups).
2. **Make `filler()` constraint-aware as one project**: length bounds
   (2), satisfying-CHECK values (3), omit-defaulted columns (6),
   width-aware numerics (7). These four share one theme — `ColumnMeta`
   already carries most of the needed metadata (`charMaxLen`,
   `numPrecision/Scale`, `hasDefault` are fetched and ignored); the
   missing piece is CHECK introspection (3) plus `identityGeneration`
   (4). A good acceptance test: a schema combining `VARCHAR(3)`,
   `NUMERIC(2,1)`, an IN-list CHECK, a defaulted column and a
   `SMALLINT` must still produce ≥1 insertOk candidate that breaks a
   `SET NOT NULL` migration on a sibling column.
3. **Fix FK modelling once** (5 + 4 + 14): ordinal-paired composite
   FKs, ALWAYS-identity parent coordination via `currval` expressions,
   type-derived orphans. All three touch `parentsFor`/`FkMeta`.
4. **Identifier handling** (8 + 9): PG-faithful `normalizeIdent`,
   schema plumbing end-to-end (`MigrationHint.schema` →
   `TableMeta.schema` → qualified inserts), unique-only
   case-insensitive fallback.
5. **Safety caps** (10): `safeRepeat` everywhere user SQL sizes a
   string; do this *with* finding 1, not after it.
6. **Hint parser hardening** (11 + 12 + 13): multi-word types,
   `ONLY`, statement/action splitting, `USING` capture,
   `columnsInExpr` cast/function stripping, wire up the dead
   whitespace candidates.

## Method / reproducibility note

Probes were run as throwaway Node scripts against PGlite (the repo's
own adapter shape from `engine.test.ts`), compiling
`src/engine/{candidates,hints,engine}.ts` to a temp dir — no repo
files were modified for the audit. Census figures quoted above are
insert-acceptance counts per generated candidate set; end-to-end
`analyze()` outcomes were checked for findings 1–5, 8, 9 (false
`no-counterexample` / `invalid-schema` / thrown `TypeError` as noted).
Where a hypothesized defect turned out to be already handled
(`SET DATA TYPE`, `coalesce(lower(domain),'')` column extraction,
stored-generated columns, `GENERATED BY DEFAULT` identity, `int[]`
filler), the audit says so explicitly rather than listing it as a bug.
