# UX Audit — First-Time Visitor (MigrationWitness)

Scope: `src/App.tsx`, `src/components/Results.tsx`, `src/examples.ts` (12 examples,
`src/examples.ts:15-196`), with `src/index.css` and `src/engine/*` consulted only
where a UI claim depends on them (example-strip scrolling, progress-event
semantics, worker cancel). Line references are to the audited files unless noted.

> **Snapshot note:** line references and counts (12 examples, horizontal
> example strip) describe the tree as audited at the start of this pass.
> Parallel fix work in the same working tree may since have changed these
> files — re-verify each `file:line` before acting on a finding.

## TL;DR

The core promise lands in 10 seconds (hero, preloaded example, verdict taxonomy).
The trust-destroying defects are not visual: **results are not bound to the inputs
that produced them**. There is no run identity, no dirty check, and nothing is
disabled while a run is in flight (`rg disabled|readOnly|dirty|runId|snapshot` over
`App.tsx`/`Results.tsx`/`CodeEditor.tsx` returns nothing). Editing, switching
examples, or changing seed/budget during or after a run can leave a verdict,
counterexample rows, and a downloadable reproduction script that describe SQL
other than what is on screen. Separately, the counterexample table is built from
`rows[0]`'s columns only (`Results.tsx:196,206`), so any multi-table
counterexample — including the shipped `fk-orphan` example
(`examples.ts:151-170`) — renders values under the wrong column names.

| # | Finding | Severity |
|---|---|---|
| 1 | Result persists unchanged after edits (`App.tsx:192,204` vs `Results.tsx:143-145`) | P0 |
| 2 | Example switch during a run does not cancel it; the stale run overwrites the new state (`App.tsx:47-54,65-86`) | P0 |
| 3 | Editors/controls stay enabled during a run; in-flight closure snapshot is invisible (`App.tsx:67,192,204,222,232-238`) | P0 |
| 4 | Record-table headers from `rows[0]` only; multi-table values misalign (`Results.tsx:196,206`) | P0 |
| 5 | Progress denominator changes meaning mid-run; bar hits 100% before minimization ends (`Results.tsx:122,133-138`; `src/engine/engine.ts:82,157,176,194,223`) | P0 |
| 6 | 8 of 12 examples hidden in a horizontal strip; the control case is last (`App.tsx:150-167`; `src/index.css:105-110`; `examples.ts:184-196`) | P1 |
| 7 | "Modified example" provenance never shown — `exampleId` survives edits (`App.tsx:192,204,168-181`) | P1 |
| 8 | Seed silently falls back to 42 on non-numeric input (`App.tsx:59,67,79`) | P1 |

---

## 1. The first 10 seconds

### What works

- **One-sentence promise + mechanism.** Hero headline and subhead
  (`App.tsx:125-141`) say exactly what the tool does: paste schema + migration,
  generated records are proven valid under the old schema, then the migration is
  run against them in a real engine, in-tab. The four chips (`no account`,
  `no production data`, `verified counterexamples`, `SQL never leaves your
  browser`, `App.tsx:135-140`) answer the top privacy objections before any click.
- **Something runnable is already on screen.** Initial state loads
  `EXAMPLES[0]` (`App.tsx:23-26`), so the first visitor sees concrete SQL
  (case-insensitive email, `examples.ts:16-27`) instead of an empty editor.
- **Pre-teaching the verdict vocabulary.** Before any run, the right pane lists
  all three outcome chips with definitions (`Results.tsx:95-116`), including the
  crucial "NO BREAK FOUND is **not** a safety proof" caveat at
  `Results.tsx:105-107`. First-timers meet the honest framing before they need it.
- **Numbered steps.** `1 Existing schema` / `2 Proposed migration`
  (`App.tsx:184-206`) with plain-language side notes ("what production looks like
  today") make the two-editor model self-evident.

### What confuses

- **No call to action from the hero.** The only Run button sits at the bottom of
  the left pane after both editors (`App.tsx:208-214`). A visitor who gets it
  instantly still has to scroll past hero + examples strip + two editors to find
  how to start. There is no "Run the preloaded example" button in the hero.
- **Is the preloaded SQL mine or an example's?** Nothing at the editor says
  "this is the *Case-insensitive email* example, preloaded". The only cue is the
  highlighted example card (`App.tsx:156-157`) and the `teaches` paragraph below
  the strip (`App.tsx:168-181`) — both above the editor, easy to miss, and (see
  §2) both keep claiming the pristine example after the user starts typing.
- **Unexplained jargon at the moment of first action.** The run bar
  (`App.tsx:208-246`) presents `Search budget` (24/48/96/160 "candidates",
  `App.tsx:10,220-229`) and `Seed` (`App.tsx:230-239`) with no inline gloss.
  A first-timer cannot know whether 48 is too small, what a "candidate" is
  (a candidate *set*, generated and tested as a unit — only learnable from
  engine output), or why a random seed is exposed at all. Default 48/42 are
  invisible choices presented as equally weighted controls next to Run.
- **Verdict taxonomy before context.** The three-row chip legend
  (`Results.tsx:99-112`) is good teaching, but on a narrow screen it occupies
  the entire right pane before the user has seen an example run — it reads as
  results-that-aren't, and its `results-hint` (`Results.tsx:113-116`) repeats
  instructions the hero already gave.
- **Where do results appear on mobile?** Single-column layout stacks the right
  pane after the whole left pane (`src/index.css:289-290`; DOM order
  `App.tsx:144-251`). On mobile the visitor presses Run at the bottom of a long
  column and the progress/verdict appear further down with no scroll or focus
  management (no `scrollIntoView`/focus anywhere in `App.tsx`). On desktop this
  is fine — the right pane is sticky (`src/index.css:93`).

### 10-second verdict

Comprehension of *what it is* is immediate; comprehension of *what to do and
what the knobs mean* takes a scroll and some guessing. The preloaded example is
the strongest onboarding device present — and its label is the weakest.

---

## 2. Stale-state bugs (exact traces in `App.tsx`)

State model: `schema`, `migration`, `budget`, `seedText`, `exampleId`, `status`,
`result`, `progress` (`App.tsx:24-32`). There is exactly one `result` slot and
no record of which inputs produced it. `run()` captures inputs by closure at
call time (`App.tsx:56-69`, deps at `:87`) and unconditionally writes the outcome
back (`:70`, `:85`).

### 2.1 Result persists after edit (post-run) — P0

1. Run completes: `setResult(r)` (`App.tsx:70`), `setStatus('done')` (`:84-86`).
2. User edits either editor: `onChange={setSchema}` / `onChange={setMigration}`
   (`App.tsx:192,204`) — bare setters. They do not clear `result`, do not reset
   `status`, do not clear `exampleId`.
3. `Results` renders purely from `status`/`result`
   (`Results.tsx:143-145`: `if (!result) return null`, else verdict from
   `result`). Nothing compares `result` against current `schema`/`migration`.

Result: the verdict chip, evidence rows, PostgreSQL error, hints, and
**reproduction SQL export** (`Results.tsx:222-245`, copy at `:229-237`, download
at `:238-240`) all describe the *previous* SQL while the user reads *new* SQL
in the editors. Copying/downloading from this state exports a repro for a
migration the user thinks they just changed. The footer does print the run's
`budget`/`seed`/`candidatesTested` (`Results.tsx:271-276`), but that only helps
if the user edited those two controls — schema/migration edits leave no trace.
Note the asymmetry: `selectExample` *does* clear result/progress/status
(`App.tsx:51-53`), proving the reset was intended — it was just never wired to
manual edits.

Same defect, smaller: changing budget/seed after a run (`App.tsx:222,232-238`)
diverges the controls from the `budget`/`seed` printed in the result footer
(`Results.tsx:273-274`) with no "differs from this run" indication.

### 2.2 Example switch during a run — P0

`selectExample` (`App.tsx:47-54`) sets the new example's SQL, then
`setResult(null); setStatus('idle'); setProgress(null)` — but never cancels the
in-flight client run (cancel exists only as the button handler, `App.tsx:89-91`).
Trace:

1. Run A in flight (status `running`). User clicks another example card
   (`App.tsx:158`, not disabled). Editors now show example B; status `idle`;
   A's `client.run(...)` promise (`App.tsx:66-69`) is still pending, and its
   progress callback `(p) => setProgress(p)` (`:68`) is still live.
2. A emits progress → `setProgress` repopulates state that B's selection just
   cleared. Invisible (idle branch ignores `progress`, `Results.tsx:95`), but
   state is now A's.
3. A resolves → `setResult(r)` (`App.tsx:70`) and `finally` → `setStatus('done')`
   (`:84-86`). **Example A's verdict now renders under example B's editors,**
   with B's card highlighted (`App.tsx:156`) and B's `teaches` text
   (`App.tsx:168-181`) describing it. The user has no affordance to cancel A
   anymore — the run bar flipped back to "Run analysis" (`App.tsx:210`).
4. Worse: with status back to `idle`, the user can press Run (or Ctrl+Enter,
   `App.tsx:93-102`) and start run B. `AnalysisClient.run` cancels the pending
   run first (`src/engine/client.ts:55-60`), which *resolves* A with an
   `interrupted` result (`src/engine/client.ts:65-83`). A's continuation then
   runs `setResult(interrupted)` + `setStatus('done')` — stomping B's running
   UI (verdict pane switches away from progress, `Results.tsx:121`) before B
   later overwrites it. Last finisher wins, not last starter. There is no
   generation/run-id check anywhere in `App.tsx` to prevent this.

### 2.3 Editing during a run — P0

Nothing is disabled while `status === 'running'`: both editors
(`App.tsx:192,204`), example cards (`:152-158`), budget select (`:222`), seed
input (`:232-238`). The in-flight run keeps its closure snapshot
(`App.tsx:67`), so the engine honestly tests the old SQL — but the user sees
new SQL next to progress text like `Testing: …` (`src/engine/engine.ts:194`)
and the run-status line (`App.tsx:241-245`) never mentions that edits don't
count. When the run lands, §2.1 applies: verdict for invisible old inputs,
displayed beside the edits. Changing budget mid-run is pure placebo: the
denominator in progress (`Results.tsx:137`) came from the run's captured
budget; the select now disagrees with it silently.

### 2.4 Provenance: `exampleId` never clears on edit

`selectExample` sets `exampleId` (`App.tsx:48`); manual edits don't clear it.
After typing one character, the originally selected card stays `active`
(`App.tsx:156-157`), `aria-selected` stays true (`:156`), and the `teaches`
paragraph (`:168-181`) still describes the pristine example — including its
source-link sentence. There is no "modified copy" / "custom" state. This also
feeds §2.2's misattribution: the UI actively asserts the wrong example.

### 2.5 Minor stale-state notes

- `Ctrl+↵` is bound globally (`App.tsx:93-102`) with no editor-focus exemption;
  combined with §2.2 it can start the racing second run from the keyboard.
- Seed parsing: `Number.parseInt(seedText, 10)` with silent fallback to 42
  (`App.tsx:59,67,79`). Typing `abc` runs seed 42 while the box shows `abc`;
  `42abc` parses as 42; negative seeds pass through. The footer then prints the
  *effective* seed (`Results.tsx:274`), which may not match the box.

---

## 3. Information architecture

### 3.1 Examples strip hides most of the catalogue

The strip is `display:flex; overflow-x:auto` with fixed `flex:none; width:176px`
cards (`src/index.css:105-110`) inside the 5fr left pane (`src/index.css:86-91`).
At desktop widths roughly 4 of 12 cards are visible; **8 of 12 require horizontal
scrolling**, with only a thin scrollbar (`scrollbar-width: thin`,
`src/index.css:107`) as affordance — no fade edge, chevrons, or peek cue in
`App.tsx:150-167`. What is hidden matters:

- Two of the three real-world reconstructions (`examples.ts:76` GitLab,
  `:107` LobeHub — `realWorld: true`, badge rendered at `App.tsx:162`) sit off
  the fold; only Mastodon (`examples.ts:29`) is near-visible.
- The **control case** `safe-index` ("Harmless index (control)",
  `examples.ts:184-196`) — the one example that teaches the no-counterexample
  framing — is **last**, hence invisible without scrolling the full strip.
- Cards show only `name` + `category` (`App.tsx:160-165`). The persuasive part
  (`teaches`, `examples.ts:9`) renders only for the *active* example
  (`App.tsx:168-181`), so scanning the catalogue to choose gives no hint of what
  each case demonstrates, and categories interleave real-world/synthetic/control
  in one flat sequence.

### 3.2 Seed/budget prominence for a first run

Budget and seed are co-equal, always-visible controls flanking the primary
action (`App.tsx:220-239`), presented **before** the user has run anything once.
For a first-timer these are expert knobs (reproducibility, search depth) that
compete with the one decision that matters ("press Run"). They also carry no
explanatory text: budget help exists only as an `aria-label`
(`App.tsx:222`), seed help only as an `aria-label` (`App.tsx:237`) — invisible
to sighted users. The defaults (48, 42) are sensible but unexplained, so a user
who inflates budget to 160 on run one gets a slower first impression for no
stated reason.

### 3.3 Docs placement

`How the search works` (`App.tsx:254-…`) and `Supported / Not supported /
Privacy` (`App.tsx:288-325`) live **below the entire workspace**, reachable via
top-nav anchors (`App.tsx:115-120`, hidden on mobile per `src/index.css:295`).
The moments a first-timer needs them — "will this detect my migration?",
"what does budget do?", "is NO BREAK FOUND safe?" — occur inside the workspace,
and the workspace offers no link out to them. The one piece of docs that *is*
inline (verdict taxonomy, `Results.tsx:95-116`) is duplicated in spirit by the
below-fold sections. Net effect: limits are discoverable only by leaving the
task or by scrolling past the tool.

---

## 4. Progress honesty and the no-counterexample framing

### 4.1 The progress bar's denominator changes meaning

`Results` computes `pct = tested / planned` and renders
`` `${tested} / ${planned} candidates` `` (`Results.tsx:122,133-138`). But
`planned` is not one quantity — it is redefined per phase upstream
(`src/engine/*`, corroborating the UI contract):

| Phase | `planned` emitted | UI consequence |
|---|---|---|
| schema / empty / generating | `budget` (`engine.ts:82,157,176`; also seeded in `App.tsx:62`) | Bar sits at `0 / 48` through PostgreSQL boot, schema apply, and empty-DB migration — often the longest wait — showing 0% with no indeterminate state. |
| testing | `min(candidates.length, budget)` (`engine.ts:194`) | Denominator **shrinks** the moment testing starts if generation produced fewer sets than budget (e.g. 9 generated, budget 48: `0/48` → `1/9`). The bar jumps; "X / Y candidates" meant one thing before, another after. |
| reducing | `planned = tested` (`engine.ts:223`) | Bar reads **100% while minimization is still running**. Early-exit finds also skip the untested remainder entirely (break at `engine.ts:205-208`), so the user never learns the search stopped at e.g. 3 of 48 by design. |

Two further dishonesties in `Results.tsx:126-132`: the step list derives
"done" from phase inequality rather than from completion — "Original schema
applied" renders when `progress?.phase !== 'schema'`, which is **true when
`progress` is still null** (`undefined !== 'schema'`, `:128`), i.e. before
anything has been applied; and "Migration passes on an empty database…" shows
for every phase after `empty` (`:129-131`), asserted by the UI rather than
reported. The live message is also duplicated in two places (run-steps
`:127` and run-status `App.tsx:242-243`).

### 4.2 "No counterexample" framing: text honest, chrome undermines it

Strengths: chip text is `NO BREAK FOUND`, never "SAFE" (`Results.tsx:14-15`);
idle taxonomy warns explicitly (`Results.tsx:105-107`); the engine summary says
"NOT proof the migration is safe" and suggests raising budget
(`engine.ts:217`); the control example's `teaches` repeats "never safe"
(`examples.ts:187-188`).

Weaknesses:

- `verdictFor` maps this outcome to tone `pass` (`Results.tsx:15`), and both
  evidence cards render in their `ok` state (`Results.tsx:169,174-178`) —
  two green "succeeded / no break" cards visually say *passed*, regardless of
  the summary paragraph.
- The caveat lives in body text while the durable, scannable artifacts — chip,
  card states, footer (`Results.tsx:271-276`) — carry no reminder. A screenshot
  of the verdict bar alone reads as a pass.
- `notes` (which include how many candidate sets were *generated*,
  `engine.ts:179`) render as small paragraphs **after** the footer
  (`Results.tsx:278-280`), below the fold of the verdict block; `targetedHints`
  render as a raw mono list (`Results.tsx:260-269`) with no grouping or gloss.
  The user cannot tell "no break because unsupported category" from "no break
  within budget" from the result chrome — only by reading the summary closely.

---

## 5. Record-table bug (`Results.tsx:190-215`)

```tsx
{Object.keys(ce.rows[0]?.values ?? {}).map((c) => <th key={c}>{c}</th>)}   // :196 headers
{ce.rows.map((r, i) => (
  <tr key={i}>
    <td>{i + 1}</td><td>{r.table}</td>
    {Object.entries(r.values).map(([col, val]) => <td key={col}>…</td>)}    // :206 body
  </tr>
))}
```

Headers come **only from `rows[0]`**; each body row renders its **own**
`Object.entries(r.values)` positionally. The type itself anticipates
heterogeneity — `rows: { table: string; values: Record<string,string> }[]`
(`src/engine/types.ts:25`) — and the UI even prints a `Table` column (`:195,205`)
and joins `affectedTables` in the summary card (`Results.tsx:178`), so
multi-table counterexamples are an expected case the table then mishandles:

- **Multi-table misalignment.** If row 1 is `users {id, email}` and row 2 is
  `orders {id, user_id, total}` (exactly the `fk-orphan` example shape,
  `examples.ts:151-170`), headers are `# | Table | id | email` while the orders
  row emits `user_id` under **email**, `total` under nothing, and a ragged
  extra cell. Values are attributed to the wrong columns — the core evidence
  of the tool is mislabeled.
- **Same-table reordering.** If two rows of one table carry the same keys in
  different insertion orders, body order follows each row, headers follow row 1:
  silent transposition with no visual signal.
- **Missing/extra keys** produce short/overflowing rows; browsers pad neither,
  so subsequent columns shift freely.

Secondary: cells longer than 40 chars truncate to 40 + "… (N chars)" with only
the count in `title` (`Results.tsx:207-208`) — the full value is recoverable
only from the repro SQL block below.

Correct rendering (specified in §6.4): group rows by `table` (first-appearance
order), one sub-table per group, headers = ordered union of that group's keys,
cells looked up **by column name** (`r.values[col] ?? '—'`), never positionally.

---

## 6. Redesign proposal (concrete)

### 6.1 Layout

```
┌────────────────────────────────────────────────────────────────┐
│ brand · nav (Workspace / Examples / How / Limits)              │
├────────────────────────────────────────────────────────────────┤
│ H1 Find the data that breaks…   [ ▶ Run the loaded example ]   │
│ subhead (one line) · chips · "Paste your own SQL ↓"            │
├────────────────────────────────────────────────────────────────┤
│ Workspace toolbar:                                             │
│  Example: [ Case-insensitive email ▾  (grouped select) ]       │
│  status: ● pristine example   ○ modified copy  ○ custom        │
│  How search works · Supported limits  (jump links, inline)     │
├──────────────────────────────┬─────────────────────────────────┤
│ 1 Existing schema            │ RESULTS                         │
│ 2 Proposed migration         │  verdict banner                 │
│                              │  run-snapshot strip (see 6.2)   │
│ [ ▶ Run analysis  Ctrl+↵ ]   │  stale-banner if dirty (6.2)    │
│  Search settings ▸ collapsed │  evidence (grouped tables)      │
│   Budget 48 · Seed 42        │  PG error                       │
│   "48 candidate sets max;    │  repro SQL + Export menu (6.5)  │
│    seed 42 = reproducible"   │  hints / notes (grouped)        │
│                              │  How it works accordion (6.3)   │
├──────────────────────────────┴─────────────────────────────────┤
│ How the search works · Supported · Privacy (below-fold, kept)  │
└────────────────────────────────────────────────────────────────┘
```

Changes vs today: hero gains the primary CTA (`App.tsx:125-141`); the example
strip is replaced by a grouped selector that always shows provenance (§6.3);
seed/budget collapse into a summary-labelled disclosure (§6.3); docs get an
inline presence in the results pane without removing the long-form sections
(`App.tsx:254-325` stay as the deep reference).

### 6.2 Run identity / snapshot UX (fixes §2 — the P0 core)

Introduce an explicit snapshot taken at run start and a monotonic run id:

```ts
interface RunSnapshot {
  runId: number;
  exampleId: string | null;        // null = custom / pasted
  exampleDirty: boolean;           // edited after loading that example
  schema: string; migration: string;
  budget: number; seed: number;
  startedAt: number;
}
```

Rules:

1. `run()` increments `runIdRef`, stores the snapshot, and captures the id in
   the progress/result closures. Progress and completion handlers **discard
   any event whose id is not current** — this kills the §2.2 overwrite and the
   §2.2/§2.4 race at the root, regardless of worker timing.
2. **Dirty computation, not auto-clear:** `isDirty = snapshot &&
   (schema !== snapshot.schema || migration !== snapshot.migration ||
   budget !== snapshot.budget || seed !== effectiveSeed)`. The result stays
   visible (it is still valid evidence *about the snapshot*) but the results
   pane gains a banner directly under the verdict:

   > ⚠ Inputs changed since run #7 (seed 42 · budget 48). This verdict and its
   > reproduction SQL describe the snapshot, not the editors above.
   > **[Re-run with current inputs]** [Dismiss]

   Copy/Download buttons are relabelled while dirty ("Copy repro SQL
   (snapshot)") so exports can never be mistaken for current-input artifacts.
3. **While running, lock the inputs that define the run:** editors
   `readOnly`, example selector, budget, seed disabled (`aria-disabled` +
   visible note "Running snapshot #7 — editing pauses until it finishes or is
   cancelled"). Cancel remains enabled. This removes §2.3 entirely and matches
   user expectation that a running analysis is a snapshot.
4. **Example switch during a run** opens a confirm: "Switching cancels run #7.
   Continue?" → on confirm: bump run id, `client.cancel()`, then switch
   (today's `selectExample` body, `App.tsx:47-54`). `Cancel` itself: bump id
   first so the interrupted resolution (`client.ts:72-83`) lands in a
   generation the UI has already left; render the interrupted verdict against
   its snapshot label, not as a generic failure.
5. Provenance: editing after loading an example sets `exampleDirty` (derived:
   current SQL !== that example's SQL) and the toolbar/badge shows
   "Modified copy of *Case-insensitive email*" with a "Reset to example"
   action; the card/select no longer claims the pristine case (§2.4).
6. Seed validation: numeric, `>= 0`, inline error under the field; no silent
   fallback to 42 (§2.5). Show the effective seed in the snapshot strip, not
   only the footer.

Run-snapshot strip in Results (replaces the lone footer, `Results.tsx:271-276`):

```
Run #7 · Case-insensitive email (pristine) · budget 48 · seed 42 ·
tested 23 candidate sets · 1.84s · PostgreSQL (PGlite, in-browser)
[inputs changed since this run — Re-run]
```

### 6.3 Information architecture fixes

- **Example picker:** replace the horizontal strip (`App.tsx:150-167`,
  `src/index.css:105-110`) with a grouped `<select>` mirroring `examples.ts`
  order: *Real-world reconstructions* (Mastodon, GitLab, LobeHub —
  `examples.ts:29,76,107`), *Constraint & type changes* (the 8 synthetic
  cases), *Control* (`safe-index`, `examples.ts:184` — listed first in its
  group with its "should report no counterexample" gloss). The `teaches` text
  renders under the select for the chosen case (as today, `App.tsx:168-181`),
  and real-world badges move into the option labels. A "Browse all 12" grid
  dialog can remain as a secondary view; the strip must not be the only path.
  Interim minimum if the strip stays: wrap allowed, scroll-shadow edge fades,
  prev/next buttons, and the control case reachable without end-scroll.
- **Seed/budget:** collapsed `<details>` "Search settings — Budget 48 · Seed 42
  (reproducible)" under the Run button, with one-line glosses: budget =
  "maximum candidate record sets tested; higher = deeper, slower search",
  seed = "same seed ⇒ same generated records; change it to re-roll the dice".
  Defaults unchanged (`App.tsx:10,27-28`), prominence removed.
- **Docs inline:** run-bar gains "What can this detect? →" linking to
  `#limits`; the results pane gains a collapsed "How to read this verdict"
  accordion containing the taxonomy text that today occupies the whole idle
  pane (`Results.tsx:95-116`) — shown pre-run as the pane's content, and
  retained post-run as reference. Below-fold sections unchanged.

### 6.4 Evidence grouping and the record table (fixes §5)

Restructure the counterexample section (`Results.tsx:183-247`) as:

1. **Explanation** (`ce.explanation`, `:189`) — unchanged, first.
2. **Rows grouped by table:** iterate `ce.rows` grouped by `r.table` in
   first-appearance order; per group render `<div>` subheading
   `` `orders` — 2 valid rows `` + its own table. Headers per group = ordered
   union of keys across that group's rows; body cells by lookup:
   `r.values[col] ?? '—'` (never `Object.entries` positionally). The common
   single-table case (`lower-unique`, `not-null`, …) looks identical to today;
   `fk-orphan` renders two correctly labelled tables. Add a `<caption>` per
   table. Long-cell truncation (`:207-208`) keeps its "N chars" suffix but the
   full value appears in `title` (not just the count).
3. **PostgreSQL error** (`ErrorBlock`, `:218-220`) — unchanged.
4. **Generation notes grouped** (fixes §4.2 burial): move `notes`
   (`Results.tsx:278-280`, incl. generated-count from `engine.ts:179`) and
   `targetedHints` (`:260-269`) into one "How these rows were chosen" section
   above the footer: generated N sets → tested M (budget B) → hints targeted
   (chips, glossed "migration features the generator aimed at"). For
   no-counterexample this section is where the bounded-search caveat repeats
   next to the numbers, not after them.

Progress honesty (fixes §4.1), in the same pass:

- **Phase stepper, not a bare bar:** Booting PostgreSQL → Schema → Empty-DB
  migration → Search → Minimizing, each with true states (pending/active/done)
  driven by `progress.phase`, fixing the null-progress false "done"
  (`Results.tsx:128`). All phases except Search are **indeterminate**
  (animated, no percentage).
- **Search becomes determinate with a frozen denominator:** capture
  `plannedSearch = min(generated, budget)` once, at the first `testing`
  event, and render "Testing candidate sets: X of Y planned (budget Z;
  generation produced N)". The denominator never changes afterwards.
- **Early find is stated, not hidden:** when testing stops early, the
  minimizing step reads "Break found at candidate 3 — minimizing (remaining
  budget not spent)" instead of a 100% bar (`engine.ts:223` semantics no
  longer leak into the UI).
- Progress text appears once (stepper), removing the duplicate run-status
  line (`Results.tsx:127` vs `App.tsx:242-243`).

No-counterexample chrome (fixes §4.2): keep chip text `NO BREAK FOUND`
(`Results.tsx:15`) but switch its tone from `pass` to a neutral/warn-adjacent
tone, render the "With generated data" card (`Results.tsx:174-178`) in
neutral (not `ok`) styling, and add a fixed subline under the verdict title:
"No break in N candidate sets at budget B, seed S — a bounded search, not a
safety proof. [Raise budget]". The two-card Empty-vs-Data comparison stays;
only its success colouring changes.

### 6.5 Export menu

Replace the two mini-buttons (`Results.tsx:225-240`) with one **Export ▾**
menu (snapshot-scoped, §6.2.2):

- Copy reproduction SQL · Download `.sql`
  (existing behaviour, `Results.tsx:147-156,229-240`)
- Copy verdict brief (Markdown: chip, title, summary, run #/seed/budget,
  error SQLSTATE)
- Copy run manifest (JSON: snapshot schema/migration/budget/seed + outcome +
  candidatesTested) — makes any shared artifact self-describing even with no
  server involved
- Copy PostgreSQL error (already per-`ErrorBlock`, `Results.tsx:58-72` — keep,
  it is correctly scoped)

When dirty, menu items remain enabled but are suffixed "(snapshot)" (§6.2.2).

### 6.6 Mobile flow

- Order at ≤900px: hero (with CTA) → example select (§6.3, full-width) →
  `teaches` → editor tabs (**Schema | Migration** segmented control instead of
  two stacked 200px editors, `src/index.css:300`) → **sticky bottom run bar**
  (Run/Cancel + compact progress line; Search settings disclosure inside it).
- On run start and on completion, `scrollIntoView` + focus the results heading
  (verdict `role="status"` already exists, `Results.tsx:160`) — today neither
  happens, and the pane sits below the fold (§1).
- Top nav is hidden ≤640px (`src/index.css:295`): keep brand + a single
  "How it works" link visible instead of dropping navigation entirely.
- Tables already scroll horizontally (`src/index.css:217`); grouped tables
  (§6.4) keep that, with the table name in the subheading so a horizontally
  scrolled table is still attributable.

---

## 7. Prioritized fix list

### P0 — correctness of what the UI claims

| # | Fix | Where | Done when |
|---|---|---|---|
| P0-1 | Run snapshot + run-id guard on progress/result callbacks; dirty banner; snapshot-labelled exports | `App.tsx:47-91,192,204`; `Results.tsx:143-166,222-245` | Edit-after-run shows banner; switch-during-run cannot land a stale verdict (manual QA §8.1–8.3) |
| P0-2 | Lock editors/example picker/budget/seed while running; confirm-and-cancel on example switch mid-run | `App.tsx:150-167,192,204,220-239` | No input that defines a run is mutable during it |
| P0-3 | Group counterexample rows by table; per-group headers; lookup-by-column cells | `Results.tsx:190-215` | `fk-orphan` counterexample renders `users` and `orders` under their own columns (§8.4) |
| P0-4 | Phase stepper; frozen search denominator; indeterminate non-search phases; explicit early-exit copy | `Results.tsx:121-141` (+ `engine.ts:194,223` contract) | Bar never shows 100% during minimizing; denominator constant within Search (§8.5) |

### P1 — comprehension and discoverability

| # | Fix | Where |
|---|---|---|
| P1-1 | Grouped example select; surface real-world (3) + control case; `teaches` travels with selection | `App.tsx:145-182`; `examples.ts:15-196` |
| P1-2 | Provenance badge: pristine / modified copy of X (+ reset) / custom | `App.tsx:48,156,168-181,192,204` |
| P1-3 | Collapse seed/budget into glossed "Search settings"; validate seed (no silent 42) | `App.tsx:10,27-28,59,67,220-239` |
| P1-4 | Export menu (repro SQL / verdict brief / run manifest); snapshot labelling | `Results.tsx:222-245` |
| P1-5 | No-break chrome: neutral tone, bounded-search subline, grouped hints/notes | `Results.tsx:15,168-181,260-280` |
| P1-6 | Hero CTA; mobile editor tabs + sticky run bar + scroll/focus to results; inline docs links | `App.tsx:125-141,208-246`; `src/index.css:289-302` |

## 8. Manual verification scenarios (acceptance for the fixes)

1. **Edit after run:** run `lower-unique` → change one character in migration →
   banner appears, verdict still visible labelled run #N; Download is labelled
   "(snapshot)"; Re-run clears dirty.
2. **Edit during run:** controls are locked; no edit is possible until
   Cancel/done (P0-2).
3. **Switch during run:** confirm dialog → cancel → switch; no verdict from the
   old example ever renders under the new one, including via Ctrl+Enter races.
4. **Multi-table rows:** run `fk-orphan` (`examples.ts:151-170`) → two grouped
   tables, `orders` values (`user_id`, `total`) under their own headers.
5. **Progress:** budget 48 on a schema generating <48 sets → denominator jumps
   once (0→testing) then is constant; counterexample found early → copy states
   remaining budget unspent; minimizing shows indeterminate, never 100%.
6. **No-break:** run `safe-index` (`examples.ts:184-196`) → neutral (not
   pass-green) chrome, bounded-search subline with N/budget/seed visible
   without scrolling into notes.
7. **Mobile (≤640px):** hero CTA reaches Run without hunting; results pane
   receives focus on completion; example select + control case reachable
   without horizontal scrolling.
