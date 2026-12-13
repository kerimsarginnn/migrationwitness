# MigrationWitness — Design Round 2: Operate-Mode Directions

**Product:** paste a PostgreSQL schema + proposed migration; the tool generates
candidate rows, proves they are accepted by the original schema, runs the
migration in a real in-browser PostgreSQL, and shows a *verified*
counterexample with the verbatim PostgreSQL error. It never claims "safe" —
only `BREAKS — VERIFIED`, `NO BREAK FOUND` (bounded by budget), or
`NOT VERIFIED`.

**Status:** Round-2 exploration + one recommendation, for lead review.
No code changes in this round; §6 tokens are implementation-ready, not applied.

**Decision (up front): Direction C — Database Evidence Laboratory** (§5).
A is the safe evolution of the current UI; B is the most ownable on paper
but the weakest as a daily operate tool. C keeps A's density and editor
native feel while giving the product an identity that is literally its
workflow: **schema → data → migration → verdict**.

---

## 0. Concept images — not generated in this session

This session's toolset exposes **no image-generation tool** (checked: the
tool registry available to the authoring agent contains read/write/search/
shell only, no image model). So this round generated no concept images;
whatever else sits under `docs/concepts/` predates or is unrelated to
this document. Precise generation prompts for the lead are in Appendix A — one per
direction, same seed scenario, same negative constraints, so the three
images are comparable. Save as `docs/concepts/a-workstation.png`,
`docs/concepts/b-editorial.png`, `docs/concepts/c-laboratory.png`
(1440×900, drawn UI screenshot, not a photograph of a screen).

---

## 1. Audit of the current UI

Sources read: `src/App.tsx`, `src/index.css` (`:root` tokens + layout),
`src/components/Results.tsx`, `src/components/CodeEditor.tsx`, plus
`docs/design-notes.md` (round 1) and `package.json`.

### 1.1 What exists today

| Area | Current state |
|---|---|
| Tokens | Dark, flat, hairline borders: `--bg #0E1113`, surfaces `#15181B/#1C2024`, code `#101314`, text `#E6E9EC/#A7B0BA/#8A949E`, blue accent `#6CB2F5`, state colours pass `#5FD08A` / fail `#FF6B5E` / warn `#F5B544` with dark tints. 6px radius, almost no shadows. This is round-1 "Terminal Verdict", faithfully implemented. |
| Type | **Inter** 400–700 for everything UI including the 36px hero headline; JetBrains Mono for code, tables, chips, metadata (`@fontsource/inter`, `@fontsource/jetbrains-mono`). |
| Layout | Sticky topbar → hero block (h1 26–36px + sub + 4 property chips) → workspace grid `5fr / 7fr`: left column stacks Examples strip, Schema editor (178px), Migration editor (178px), Run bar; right column is a sticky Results panel. Docs ("How it works", "Limits & privacy") below. |
| Results | Verdict = chip + 20px sentence + summary, tinted by state, `role="status"`. Below it an "Empty database vs With generated data" two-card transition view (a good instinct — see §1.3), then counterexample mono table, then verbatim PG error block with SQLSTATE + Copy, then reproduction SQL with Copy/Download, then targeted hints and a result-meta footer (real counts only). Idle state shows the three-verdict taxonomy; running state shows a mono step list + progress bar + `tested/planned · elapsed`. |
| Editor | CodeMirror SQL, restrained two-tone highlight (grey-blue keywords, warm strings, muted green numbers), line numbers, active-line tint in the blue accent. Resizable height 140–520px. |
| Accessibility baseline | 2px `:focus-visible` ring, `prefers-reduced-motion` kills transitions, verdict chips carry text labels (not colour-only), error blocks are focusable (`tabIndex=0`, `role="note"`), full keyboard path incl. Ctrl/Cmd+Enter to run. |

### 1.2 Strengths to keep in any direction

- **Evidence order is right:** verdict → empty-vs transition → rows →
  verbatim error → reproduction SQL. The error is never paraphrased.
- **Honest language:** `NO BREAK FOUND` is always paired with what was
  actually probed; no fake metrics, no success theatre anywhere.
- **Flat discipline:** hairlines instead of shadows, no gradients, no
  glass, no blobs, no emoji. This already matches the non-negotiables.
- **Mono for evidence, sans for chrome** — code and errors look like what
  developers already read in their own editors.

### 1.3 Problems round 2 must fix

1. **The hero eats the operate loop.** Headline + sub + chips sit above the
   workspace, so on a laptop the editors and the Run button start below or
   near the fold. This is a landing-page hierarchy on a tool whose repeat
   use is: paste → run → read verdict, many times a day. (Operate mode =
   the tool chrome must be first, the pitch must compress to one line.)
2. **Inter-as-display is the generic default.** The 36px/700 Inter headline
   could belong to any SaaS tool; nothing in the type system says
   "evidence". Round 1 chose Inter for legibility; round 2 must give the
   display/verdict face a point of view (each direction below does).
3. **The state transition is implied, not shown.** The empty-vs cards in
   Results hint at the real story — *same migration, empty OK / with data
   FAIL* — but nothing connects schema editor → generated specimens →
   migration editor → verdict as one visible chain. The left column is a
   long vertical stack while Results sticks on the right; eye travel
   between "my migration" (left, mid-page) and "the verdict" (right, top)
   is long, and during a run the progress steps live only in the Results
   pane, detached from the inputs that drive them.
4. **Examples take prime real estate.** A horizontally scrolling card strip
   + "teaches" paragraph sits between the hero and the first editor —
   the single most valuable pixels for a returning user.
5. **Blue accent is doing too many jobs.** `#6CB2F5` is links, focus ring,
   progress fill, active example border, table headers, hint arrows,
   editor selection/cursor. It reads "generic devtool" and slightly
   dilutes the state colours, which are supposed to be the only loud
   thing on screen.
6. **Small targets / quiet text:** `.mini-btn` is 28px tall (below a 36px
   operate-mode target); `--text-muted #8A949E` at 12–13px carries some
   essential hints (run status, results hint) — acceptable today, must be
   rechecked in any new palette.

### 1.4 Non-negotiables carried into round 2 (all directions)

- No purple-blue (or any) gradients, no glassmorphism/blur, no blobs,
  no emoji, no fake metrics (every count rendered from the actual run:
  `candidatesTested`, budget, seed, elapsed, SQLSTATE, row counts).
- Verdict is always chip **+ sentence + text label**; state colour is
  duplication, never the sole carrier.
- PG error verbatim, never replaced by a summary; summary sits above it.
- `NO BREAK FOUND` never rendered as "Safe". No confetti/mascot.
- Identity must come from the evidence workflow
  (schema → data → migration → verdict), not from copying Linear/Vercel/
  Raycast/Stripe chrome.

---

## 2. Direction A — Engineering Workstation

*The current UI, taken seriously as a machine. No hero, no pitch — a bench
instrument you operate all day.*

### Composition sketch

```
┌────────────────────────────────────────────────────────────────┐
│ ▣ MigrationWitness        [budget▾] [seed] (▶ Run ⌃↵)   links  │ 48px command bar
├──────────┬──────────────────────────────┬──────────────────────┤
│ INSPECTOR│  1 SCHEMA        │ 2 MIGRATION │ RESULTS (sticky)   │
│ examples │  split editors,  │           │ verdict readout      │
│ list     │  synced scroll,  │           │ empty→data strip     │
│ (320px)  │  shared gutter   │           │ rows · error · repro │
├──────────┴──────────────────────────────┴──────────────────────┤
│ status bar: phase · tested/planned · seed · elapsed (mono)     │ 28px
└────────────────────────────────────────────────────────────────┘
```

Full-height app shell (`100vh`, internal pane scroll). The two editors sit
**side by side** so schema and migration are compared, not stacked. The Run
control lives in the top command bar, always visible. Examples collapse to
a narrow inspector list on the far left. Below 1024px: single column,
results first (verdict outranks input), editors stacked.

### Palette (steel + one signal colour)

| Token | Hex | Use |
|---|---|---|
| `--bg` | `#0C0E10` | app background |
| `--surface-1` / `--surface-2` | `#14171A` / `#1B1F23` | panes / raised rows |
| `--surface-code` | `#0F1214` | editors, error blocks |
| `--border` / `--border-strong` | `#262C31` / `#3A4249` | hairlines / emphasis |
| `--text-1` / `--text-2` / `--text-muted` | `#E8EBED` / `#A8B0B8` / `#8B95A0` | text ramp |
| `--accent` (signal cyan, solid only) | `#5FB4C9` | selection, focus, progress, active pane |
| `--pass` / `--fail` / `--warn` | `#5FD08A` / `#FF6B5E` / `#F5B544` | state only, as today |

### Type pairing

- **Display/UI: Archivo** (600–700, tight tracking, uppercase micro-labels
  in mono). Engineered grotesque with a machined feel; at headline sizes it
  reads like equipment labelling, not a SaaS template.
- **Evidence: JetBrains Mono** (retained from today — continuity costs
  nothing and CodeMirror already tuned to it).
- Verdict sentence: Archivo 20px/600. Mono chip 11px uppercase tracked.

### Signature interaction

**Keyboard-first command bar + stage readout.** Everything reachable
without the pointer (Ctrl/Cmd+Enter runs; purely textual progress in the
status bar mirrors Results). Clicking a status-bar stage scrolls/focuses
the owning pane. The workstation's personality is *operability*: dense,
predictable, zero learning curve for anyone who lives in an IDE.

### Verdict presentation

Instrument readout at the top of the Results pane: mono chip
(`BREAKS — VERIFIED`), Archivo sentence, 3px left rule in the state
colour, then the empty→with-data strip compressed to one row with real
counts. Error block directly beneath, unchanged from today.

### Risks

- **Identity is the weakest axis.** Steel-dark + cyan is the most crowded
  costume in devtools; memorability would rest entirely on verdict
  wording. A is round 1 with the hero removed — correct, but not ownable.
- Removing the hero entirely loses the 10-second story for first-time
  visitors arriving from a link; needs the one-line strip (§5 keeps it).
- Side-by-side editors squeeze long migration lines; needs horizontal
  scroll discipline and a stacked fallback under ~1200px.

---

## 3. Direction B — Editorial Developer Product (light / warm)

*A well-set broadsheet for database evidence. The migration is an exhibit
under glass; the verdict is the headline finding.*

### Composition sketch

```
        MigrationWitness — masthead (serif, rules top/bottom)
  ┌────────────────────────────────────────────────────────┐
  │ Find the data that breaks your migration…  (Fraunces)  │
  │ short standfirst · mono property tags inline           │
  ├────────────────────────────────────────────────────────┤
  │  Exhibit A — migration (dark inset slab, numbered)  │← marginal note
  │  Exhibit B — schema                                   │← marginal note
  │  [ Run analysis ]  budget · seed                      │
  ├────────────────────────────────────────────────────────┤
  │  FINDING — BREAKS, VERIFIED                           │
  │  Serif verdict sentence, red rule, standfirst summary │
  │  specimen table · dark error slab · repro SQL         │
  └────────────────────────────────────────────────────────┘
   single column ≤880px; limits/privacy as colophon below
```

One centred column on warm paper. Inputs are "exhibits": the migration set
on a dark slab inset into the light page (the one dark element, so code
keeps editor contrast), with marginal annotations in the gutter. Results
read as the article's finding. Exports/prints beautifully — this is the
direction you forward to a teammate or attach to an incident thread.

### Palette (warm paper + brick)

| Token | Hex | Use |
|---|---|---|
| `--bg` (paper) | `#FAF6EF` | page |
| `--paper` / `--panel` | `#FFFDF8` / `#F3EDE2` | cards / exhibit surround |
| `--code` (dark slab) | `#1C1A17` | editors, error slab |
| `--border` / `--border-strong` | `#E2D8C8` / `#CBBFA9` | rules |
| `--ink` / `--ink-2` / `--ink-muted` | `#211D18` / `#5C554B` / `#7A7264` | text |
| `--accent` (brick) | `#B3402A` | links, Run, focus |
| `--pass` / `--fail` / `--warn` | `#2E7D4F` on `#E3EFE6` / `#B42318` on `#F9E8E4` / `#975A12` on `#F7EBD3` | state tints |

### Type pairing

- **Display/verdict: Fraunces** (opsz, 500–600). A warm old-style serif with
  "wonky" axis — editorial POV, unmistakably not a devtool default; it
  makes the verdict sentence feel like a published finding.
- **UI/body: Libre Franklin** (400/500/600). Newspaper grotesque; pairs
  with Fraunces the way a broadsheet pairs headline serif with text sans.
- **Evidence: JetBrains Mono** on the dark slab + tables (kept; the slab
  means no light editor theme to tune).

### Signature interaction

**Exhibit ↔ evidence cross-highlight.** Hovering/focusing a breaking cell
in the specimen table highlights the corresponding migration statement and
shows its marginal note ("this `SET NOT NULL` meets the NULL in row 2").
Reading order is the interaction; the page behaves like an annotated
document. Print stylesheet renders a clean one-document report.

### Verdict presentation

Typographic finding block: mono kicker `FINDING — BREAKS · VERIFIED`,
Fraunces sentence at 24–28px, brick-red rule (state colour as a printer's
rule, not a badge), standfirst summary, then evidence. The PG error is a
dark pull-quote slab — verbatim, SQLSTATE in the slab's head. Most
forwardable verdict of the three.

### Risks

- **Operate-mode fit is the problem.** Light, low-density, single-column
  reading is slower for the 20th run of the day; long sessions on paper
  white are fatiguing for many developers, and a serif-led hierarchy makes
  scanning (verdict → rows → error in <10s) depend on the reader slowly
  reading prose.
- Dark-slab-in-light-page is a strong look that is easy to get precious;
  marginalia alignment across two resizable CodeMirror editors is real
  layout work.
- Lowest density of the three; first viewport shows headline + exhibits,
  so the *verdict* (the thing that must land in 10s) is below the fold
  until a run completes — fine on rerun, weak on first load after Run.

---

## 4. Direction C — Database Evidence Laboratory ★

*Not beakers and clip-art: a chain-of-custody bench. Every run is a
specimen that travels four stations — schema, specimens, migration,
verdict — and the UI is that chain, made visible.*

### Composition sketch

```
┌──────────────────────────────────────────────────────────────────┐
│ ▣ MigrationWitness        runs in this tab · PG worker    nav    │ 48 bench bar
├──────────────────────────────────────────────────────────────────┤
│ Ⓐ SCHEMA ──→ Ⓑ SPECIMENS ──→ Ⓒ MIGRATION ──→ Ⓓ VERDICT   [Run] │ 56 custody rail
│   applied      n generated     empty ✓ / data ✕        finding    │
├───────────────────────────────┬──────────────────────────────────┤
│ EXAMPLES ▸ select (1 row)     │ FINDING slip (verdict/taxonomy)  │
│ ┌─ STATION A · SCHEMA ──────┐ │ transition: EMPTY → WITH DATA    │
│ │ editor 190px              │ │ SPECIMEN TRAY (rows table)       │
│ └───────────────────────────┘ │ OBSERVATION LOG (verbatim error) │
│ ┌─ STATION C · MIGRATION ───┐ │ repro SQL · hints · run footer   │
│ │ editor 190px              │ │                                  │
│ └───────────────────────────┘ │                                  │
└───────────────────────────────┴──────────────────────────────────┘
```

Operate shell like A (chrome first, Run always visible), but the organising
idea is the **custody rail**: four stations named after the actual engine
stages. Inputs are labelled specimens (Station A = the schema under test,
Station C = the proposed change under test); generated rows are the
specimen tray; the PG response is the observation log. Below the fold:
today's "How it works" / "Limits & privacy" docs, unchanged in content.

### Palette (blackened steel + specimen paper + indicator lamps)

Warm-neutral dark — deliberately *not* the blue-grey of A and not a
gradient anywhere. Colour budget: brass for custody/labels, state colours
only for state, one warm focus ring.

| Token | Hex | Use |
|---|---|---|
| `--bg` | `#0F1211` | bench background |
| `--surface-1` | `#171B1A` | panes |
| `--surface-2` | `#1F2422` | raised rows, hover, active station |
| `--surface-code` | `#111413` | editors, log, repro |
| `--border` / `--border-strong` | `#2A322E` / `#3B4741` | hairlines / emphasis |
| `--text-1` | `#ECE9DF` | specimen-paper white: headings, verdict, body |
| `--text-2` | `#B4BBAF` | secondary text |
| `--text-muted` | `#98A198` | metadata only (≥4.5:1 on `--bg`; verify, §5.4) |
| `--brass` | `#C8A15C` | custody rail marks, station tags, example-active edge — labels only, never body text at small sizes |
| `--link` | `#9DB8AD` | links (quiet, green-grey; accent role retired) |
| `--pass` / `--pass-tint` | `#69B57F` / `#14231A` | no-break state |
| `--fail` / `--fail-tint` | `#E26A5C` / `#2A1714` | verified-break state |
| `--warn` / `--warn-tint` | `#DDA93C` / `#251B0D` | not-verified state |
| `--focus` | `#E3B341` | 2px ring + 2px offset (shape + colour, never colour alone) |

Chip text sits one step lighter than its rule colour for AA on tint
(e.g. fail chip `#FF8A7A` on `--fail-tint`; pass chip `#7FD49A` on
`--pass-tint`) — same pattern as today's chips, re-tinted warm.

### Type pairing (one superfamily, three registers)

**IBM Plex** — chosen for POV, not fashion: it is the typeface of a lab/
instrument culture (tabular figures, engineered sans, a serif that reads
like a report), and one family means the chain-of-custody metaphor is
carried by register shifts, not font-hopping.

| Register | Face | Use |
|---|---|---|
| Finding | **IBM Plex Serif** 600 | verdict sentence only (22px) + the one-line intro statement. Serif = "the finding is on the record". |
| Operation | **IBM Plex Sans** 400/500/600 | all UI/body at 13–14px; station titles 12px uppercase mono (below) |
| Evidence | **IBM Plex Mono** 400/500 | SQL tables, error log, rail counts, chips, custody footer. Tabular by default. |

Self-host via Fontsource (`@fontsource/ibm-plex-sans`,
`@fontsource/ibm-plex-serif`, `@fontsource/ibm-plex-mono`) replacing
Inter; JetBrains Mono is retired in this direction. Fallback stacks must
keep the tool fully usable if webfonts fail:
`IBM Plex Sans, system-ui, -apple-system, "Segoe UI", sans-serif` /
`IBM Plex Mono, ui-monospace, "SF Mono", Menlo, Consolas, monospace`.

### Signature interaction

**The custody rail is a live, clickable state machine.** It is driven by
the run's real progress events (the engine already emits phases —
schema / empty / probing … — see `ProgressEvent` in `src/engine/types.ts`):

- *Idle:* four neutral numbered stations; no checkmarks (nothing has
  happened — never fake state).
- *Running:* the active station gets the brass tag + the mono count when
  known (`SPECIMENS 37/48`); completed stations take a `✓` + text label.
- *Done:* stations show their true outcome (`MIGRATION empty ✓ · data ✕`),
  and clicking a station scrolls/focuses its panel (Station A/C → the
  editor; B → specimen tray; D → finding slip). Keyboard-operable buttons,
  `aria-current="step"` on the active station.
- **Transition toggle:** the empty→with-data strip becomes a segmented
  control (`EMPTY DB | WITH SPECIMENS`) that swaps the tray/log context;
  with `prefers-reduced-motion` it swaps instantly with text only (no
  animation to honour — motion is never the carrier).

Second-order (phase 2, only if the engine exposes it): hovering a
breaking specimen cell highlights the migration panel/station. Do **not**
fake line-level highlighting the engine cannot support.

### Verdict presentation

A **finding slip** pinned at the top of the evidence bench:

```text
[ FINDING — BREAKS · VERIFIED ]   ← brass tag + state chip, mono 11px
This migration fails on 3 existing rows.          ← Plex Serif 22px
users.email is NULL on the generated specimens — the new NOT NULL
rejects them. PostgreSQL error 23502 reproduced below, verbatim.  ← Plex Sans 13.5px
custody: schema ✓ applied · empty ✓ passed · specimens ✕ 3 rows · seed 42 · budget 48
```

3px left rule in the state colour **and** the text label: identifiable in
greyscale. The custody footer line is rendered only from real result
fields (phase outcomes, `candidatesTested`, seed, budget) — it is the
laboratory's chain-of-custody and doubles as the honesty footer that
keeps `NO BREAK FOUND` from overclaiming. Screen-reader: `role="status"`
with the full sentence; rail stations are buttons with text labels.

### Risks

- **Metaphor drift:** "laboratory/specimen" must stay typographic
  (tags, rules, mono labels). The moment it needs illustrations, icons of
  flasks, or stamps, it has tipped into kitsch — the tokens above buy the
  identity with type and one rail, no imagery.
- **Differentiation from A is structural, not chromatic.** C and A are both
  dark operate shells; if the rail is built half-heartedly (static labels),
  C collapses into A with warmer paint. The rail must be wired to real
  progress/result state (§5.3) or not shipped.
- **Mapping risk:** rail stations must map onto the engine's actual
  `ProgressEvent` phases and `AnalysisResult` outcomes (incl.
  `migration-fails-empty`, `invalid-schema`, `unsupported`,
  `interrupted`). Unknown phase ⇒ neutral station, never a guessed ✓.
- Serif verdict at 22px is a deliberate single-purpose use; if it creeps
  into body copy it will slow scanning. Discipline: serif appears in
  exactly two places (intro line, verdict sentence).

---

## 5. Comparison

Scores 1 (poor) – 5 (excellent), judged for *this* product: an operate-mode
dev tool whose first-run question is "did it break, is that proven, which
rows, what did PostgreSQL say?"

| Direction | Identity | 10s comprehension | Density | Accessibility | Implementation cost |
|---|---|---|---|---|---|
| **A — Engineering Workstation** | **2** — steel dark + cyan is the generic devtool costume; nothing says "evidence". | **5** — verdict readout is pane one; editors side-by-side; Run always visible. | **5** — highest; full-height shell, internal scroll, keyboard-first. | **4** — inherits today's dark-token discipline; muted text needs recheck; small targets fixable. | **4** — mostly layout surgery on existing components; no new theme, no new fonts beyond Archivo; editor theme tweak only. |
| **B — Editorial (light/warm)** | **5** — Fraunces + warm paper + brick is the most ownable and the most forwardable (prints as a report). | **3** — verdict is well-set prose but the reader must *read*; on first load it sits below the exhibits, and scanning a long PG error in a document flow is slower. | **2** — single-column reading pace; long scroll; fatigue over a day of runs. | **4** — ink-on-paper is forgiving and the dark code slab keeps SQL contrast; warm muted tones (`#7A7264`) and brick-on-paper need AA verification; large serif helps low-vision scanning. | **2** — new light system, dark-slab editor theme, marginalia layout across resizable editors, print stylesheet. Highest art-direction cost. |
| **C — Evidence Laboratory ★** | **4** — custody rail + specimen/finding vocabulary is ownable *and* is the workflow itself; one point below B because dark shells are a busy neighbourhood — identity comes from the rail, which must be built properly. | **5** — rail end + finding slip answer "broke? proven?" before any scrolling; specimens and verbatim log follow in fixed order. | **4** — operate density like A, minus a little vertical room for the rail/intro strip; editors remain stacked (compare-by-scroll) rather than split. | **4** — same dark discipline as A plus text-labelled stations (redundant with colour); Plex at 13px is legible; brass restricted to labels; contrast pairs to verify (§5.4). | **3** — token swap + 3 font families + rail component wired to existing progress/result types + Results restructure; no engine changes; reuses today's verdict/table/error/repro components. |

**Reading:** B wins identity outright and loses the operate loop — for a
tool developers run repeatedly during migration work, density and 10-second
comprehension are the product. A wins density/comprehension and has no
identity worth the name. C is the only direction that is both an operate
shell *and* a story: the schema → data → migration → verdict chain stops
being copy in the hero and becomes the furniture. Its cost is one notch
above A (the rail), bought back by reusing every existing Results
component. **Recommend C;** if the rail cannot be wired to real engine
state in the available time, ship A instead of a decorative C (§4 risk).

### 5.1 Recommendation — concrete tokens (Direction C)

Paste-ready `:root` delta for `src/index.css` (replaces today's `:root`;
component class names unchanged, colours re-pointed):

```css
:root {
  color-scheme: dark;
  --bg: #0F1211;
  --surface-1: #171B1A;
  --surface-2: #1F2422;
  --surface-code: #111413;
  --border: #2A322E;
  --border-strong: #3B4741;
  --text-1: #ECE9DF;
  --text-2: #B4BBAF;
  --text-muted: #98A198;
  --brass: #C8A15C;
  --link: #9DB8AD;
  --pass: #69B57F;  --pass-tint: #14231A;  --pass-chip: #7FD49A;
  --fail: #E26A5C;  --fail-tint: #2A1714;  --fail-chip: #FF8A7A;
  --warn: #DDA93C;  --warn-tint: #251B0D;  --warn-chip: #EBCB7E;
  --focus: #E3B341;
  --serif: 'IBM Plex Serif', Georgia, 'Times New Roman', serif;
  --sans: 'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
  --mono: 'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
  --radius: 6px;          /* panels/controls; chips 999px; code blocks 4px */
  --space-1: 4px; --space-2: 8px; --space-3: 12px;
  --space-4: 16px; --space-6: 24px; --space-8: 32px;
}
```

Rules that ship with the tokens:

- `--pass/--fail/--warn` are **state colours, never brand/interactive**
  colours. `--brass` is for station tags/rail marks/example-active edge
  only — never body text below 12px bold, never a button fill.
- No gradients, shadows only on overlays (`0 8px 24px rgba(0,0,0,.35)`),
  hairline borders do the separation.
- CodeMirror (`src/components/CodeEditor.tsx`): keywords `#B8C4BC` 600,
  strings `#D9B877`, numbers/bools `#9ABF9E`, type names `#B4BBAF`,
  names `--text-1`, comments `#7E8A82` italic, active line
  `rgba(200,161,92,.06)`, cursor/selection in brass/warm tints. No blue
  anywhere in the editor.
- Targets: primary Run 44px in the rail; `.mini-btn` raised 28px → 36px;
  example options ≥40px tall.

### 5.2 Typography scale

| Role | Face | Size / LH / weight |
|---|---|---|
| Intro line + verdict sentence | IBM Plex Serif | 21px / 1.3 · 600 (intro line 19px) |
| UI / body | IBM Plex Sans | 14px / 1.55 · 400; secondary 13px |
| Pane/station titles | IBM Plex Mono | 11px / 1.4 · 600, uppercase, ls .07em, `--brass` or `--text-2` |
| Code, tables, error log, custody footer | IBM Plex Mono | 12.5–13px / 1.65 · 400; `tabular-nums` |
| Chips | IBM Plex Mono | 11px uppercase, ls .06em |

### 5.3 First-viewport layout (1440×900, operate mode)

This is the layout to build. The pitch collapses to one serif line; the
tool is operable without scrolling.

```
48px  bench bar   ▣ MigrationWitness        local PG worker · SQL never leaves tab   Workspace How Limits
56px  custody rail  A SCHEMA ─ B SPECIMENS ─ C MIGRATION ─ D VERDICT     [budget▾][seed 42][▶ Run analysis ⌃↵]
──    intro line    Find the data that breaks your migration — before your customers do.   (Plex Serif 19px, one line)
      main grid     left 38% │ right 62% (finding slip sticky under rail)
        examples    one-row select strip: [SET NOT NULL▸] … (compact options, ≥40px)
        station A   SCHEMA — what production looks like today          editor 188px
        station C   MIGRATION — the change you want to ship            editor 188px
        right       FINDING slip (idle: 3-row verdict taxonomy, compact)
                    EMPTY → WITH DATA transition strip
                    specimen tray (idle: muted mono placeholder, no fake rows)
                    observation log (idle: hidden until a run produces an error)
below fold          How it works · Supported/Not supported · Privacy · footer (existing copy)
```

Fitting check at 900px viewport height: 48 + 56 + ~36 intro + examples
~48 + heads/editors (2 × ~224) ≈ 640px — both editors, the full rail, and
the finding slip are visible with zero scroll; Run is in the rail (the
hero Run bar in today's left column is deleted, its budget/seed controls
move into the rail). At ≤1024px: single column, order = rail (compact,
stations wrap to 2×2) → finding slip → station A → station C → tray → log;
96–1024px editors 200px. At ≤640px: bench-bar nav links hide (anchors
still reachable by scroll), rail stations become a horizontal 4-segment
bar with text labels ≥11px.

Implementation order (no engine changes):

1. `src/index.css` — token swap (§5.1), font imports
   (`@fontsource/ibm-plex-*` in place of `@fontsource/inter`;
   drop `@fontsource/jetbrains-mono`), `.mini-btn` → 36px.
2. `src/App.tsx` — delete hero block → one-line intro; move Run bar
   controls into the rail; Examples strip → compact one-row options;
   station labels become `STATION A — SCHEMA` mono titles.
3. New `CustodyRail` (in `App.tsx` or `src/components/`): pure render of
   stations from `(status, progress, result)`; map `ProgressEvent.phase`
   to stations defensively (unknown ⇒ neutral). Buttons scroll/focus
   panels by id; `aria-current="step"` while running.
4. `src/components/Results.tsx` — verdict block → finding slip (serif
   sentence, custody footer from real fields); empty-vs cards → rail-fed
   transition strip + toggle; specimen table labelled "Specimen tray";
   error block labelled "Observation log". All copy buttons/verbatim
   behaviour unchanged.
5. `src/components/CodeEditor.tsx` — re-tint highlight per §5.1.

### 5.4 Accessibility checklist for C (verify before ship)

- [ ] Contrast ≥4.5:1 for `--text-1/--text-2/--text-muted` on `--bg` and on
      `--surface-1/2`; chip text (`--*-chip` on `--*-tint`) ≥4.5:1;
      `--brass` used only ≥12px/600 or decorative-with-text-label.
      (Tokens above are chosen to pass; run a checker — don't trust this doc.)
- [ ] State never colour-only: stations and verdict carry text glyphs
      (`✓ ✕ !`) + words; specimen breaking cells keep today's `NULL`
      treatment plus the explanation sentence.
- [ ] Rail stations are real `<button>`s: focus ring `--focus` 2px/2px,
      visible on dark *and* tinted surfaces; `prefers-reduced-motion`
      ⇒ rail/toggle change text instantly, no transitions.
- [ ] Zoom 200% / 320px width: single-column order keeps finding first;
      error log remains focusable and selectable by keyboard.
- [ ] Screen reader: verdict `role="status"` (full sentence); running
      steps `aria-live="polite"` (as today); rail updates announced via
      station text, not colour change alone.

---

## Appendix A — Concept-image prompts (for the lead)

Generate all three from the **same scenario** so only the direction varies:
*select example "SET NOT NULL over existing NULLs" already run; verdict
BREAKS — VERIFIED; 3 counterexample rows in `users` with NULL email;
PostgreSQL error SQLSTATE 23502 in the log; viewport 1440×900 desktop web
app UI screenshot.* Common negatives for every prompt: *no purple or blue
gradients, no glassmorphism, no blur, no blobs, no emoji, no fake metrics
or invented numbers, no stock photos, no hands/keyboards, no device
frames, no watermark, no lorem ipsum.*

**A — `docs/concepts/a-workstation.png`**
> Desktop UI screenshot, dark engineering workstation for a PostgreSQL
> migration checker, 1440x900. Near-black steel surfaces (#0C0E10, #14171A),
> hairline grey borders, Archivo headings, JetBrains Mono code. Layout:
> thin top command bar with wordmark left and a white "Run analysis"
> button right; below, three columns — narrow examples inspector list,
> centre two side-by-side SQL editors labelled "1 SCHEMA" and
> "2 MIGRATION" with line numbers, right results pane with a red-outlined
> verdict readout "BREAKS — VERIFIED", a two-cell strip "empty database:
> migration succeeds / with generated data: migration fails", a compact
> mono table of 3 user rows with a NULL email highlighted, and a dark
> error block with SQLSTATE 23502. Bottom mono status bar. Flat, dense,
> keyboard-first IDE feel, one cyan accent (#5FB4C9) used sparingly for
> selection and focus only.

**B — `docs/concepts/b-editorial.png`**
> Desktop UI screenshot, light warm editorial web page for a PostgreSQL
> migration checker, 1440x900. Cream paper background (#FAF6EF), ink-black
> text (#211D18), brick-red accent (#B3402A), hairline tan rules. Fraunces
> serif masthead headline "Find the data that breaks your migration",
> Libre Franklin body text, single centred column max-width 880px. The
> schema and migration SQL appear as exhibits on dark charcoal slabs
> (#1C1A17) inset into the paper with small marginal notes in the right
> gutter. Below, a typographic finding: small mono kicker "FINDING —
> BREAKS · VERIFIED", large serif verdict sentence, thin red rule, a
> clean table of 3 counterexample rows, then a dark pull-quote block with
> a verbatim PostgreSQL error and SQLSTATE 23502. Looks like a beautifully
> set broadsheet article crossed with a developer tool; generous leading,
> print-ready.

**C — `docs/concepts/c-laboratory.png` ★ recommended direction**
> Desktop UI screenshot, dark "evidence laboratory" web app for checking
> PostgreSQL migrations, 1440x900. Warm black-green bench (#0F1211),
> panels #171B1A, hairline borders #2A322E, specimen-paper white text
> (#ECE9DF), brass (#C8A15C) used only for small tags. IBM Plex type
> system: serif verdict sentence, sans UI labels, mono evidence. Layout:
> slim top bar with wordmark; directly under it a horizontal chain-of-
> custody rail of four stations — "A SCHEMA ✓ applied → B SPECIMENS 3 rows
> → C MIGRATION empty ✓ data ✕ → D VERDICT" — with a brass "Run analysis"
> button at the rail's right end. Left column: compact example selector,
> then two bordered editor panels titled "STATION A — SCHEMA" and
> "STATION C — MIGRATION" with mono SQL and line numbers. Right column:
> a finding slip with brass-and-red tag "FINDING — BREAKS · VERIFIED",
> large serif sentence, a one-line custody footer in mono; below it a
> specimen tray table of 3 rows with NULL cells marked, then an
> observation log panel with a verbatim PostgreSQL error, SQLSTATE 23502.
> Flat, instrument-like, typographic only — no lab imagery, no flasks,
> no decoration beyond labels and rules.

## Appendix B — What round 2 deliberately does not change

- Engine, worker, budget/seed semantics, verdict taxonomy and wording,
  reproduction-SQL export, below-the-fold docs copy.
- The flat/no-gradient/no-glass/no-emoji/no-fake-metrics discipline.
- Round-1 `docs/design-notes.md` stays as the record of why the current
  dark UI exists; this document supersedes its *recommendation* only.
