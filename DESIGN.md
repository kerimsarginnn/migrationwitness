# MigrationWitness — Design System

Source of truth for every value below: `src/index.css` (`:root` and component
rules), `src/components/CodeEditor.tsx` (CodeMirror theme), `src/App.tsx` /
`src/components/Results.tsx` (composition), and `index.html` /
`public/og-image.svg` / `public/favicon.svg` (social/icon assets). If this
document and the CSS disagree, the CSS wins and this file is stale.

## 1. Visual world thesis

**Evidence catalogue / laboratory, with a chain-of-custody rail.**

MigrationWitness is not a generic SaaS dashboard and not a fake terminal. It
is a quiet laboratory bench: a dark, flat instrument surface where the
*evidence* is the identity — generated rows, the verbatim PostgreSQL error,
search counts, and a verdict sentence. Colour is reserved for state, never
decoration. Borders, not shadows, separate things.

The composition carries the thesis in reading order:

1. **Custody rail** — `Schema → Specimens → Migration → Verdict`. Every run
   is a chain of custody; a station only lights up when that step really ran.
2. **Verdict block** — a sentence plus a text chip, never colour alone.
3. **Evidence groups** — baseline vs. generated-data comparison, the grouped
   counterexample rows, the verbatim PostgreSQL error, reproduction SQL.
4. **Search ledger** — the honest counts that bound every claim.

A "no break found" result is deliberately not dressed as success: it is a
bounded search report. Nothing on screen is permitted to claim more than the
run actually proved.

### Borrowed craft, original composition

Linear, Vercel, Raycast, and Stripe are references for **restraint only** —
one accent, hairline borders instead of shadows, small type done carefully,
nothing on screen that is not information. No layouts, branding, gradients,
iconography, or copy are borrowed from them (stated in
`docs/design-notes.md` §1 and `PRODUCT.md`). The identity — evidence
catalogue, custody rail, verdict language, `MW-NNNN` record numbers — is
original to this product.

## 2. Colour tokens

Exact values from `:root` in `src/index.css`. `color-scheme: dark`.

| Token | Hex | Role |
|---|---|---|
| `--bg` | `#0e1113` | Page background, topbar |
| `--surface-1` | `#15181b` | Panels: run bar, results, journal, example library, hero chips |
| `--surface-2` | `#1c2024` | Raised/hover surfaces, table heads, control inputs, progress track |
| `--surface-code` | `#101314` | Code, verdict (neutral), evidence cards, stats cells, repro SQL |
| `--border` | `#262b31` | Hairline borders, dividers, table rules, stats-grid gaps |
| `--border-strong` | `#343b42` | Emphasis borders, control borders, custody links/dots, scrollbars |
| `--text-primary` | `#e6e9ec` | Headings, body, primary buttons (background), active custody label |
| `--text-secondary` | `#a7b0ba` | Secondary text, labels, done custody label |
| `--text-muted` | `#8a949e` | Metadata, micro-labels, pending custody labels, notes |
| `--accent` | `#6cb2f5` | Links, active/selected states, progress fill, custody active/done dots |
| `--focus` | `#8fc1f7` | `:focus-visible` ring |
| `--radius` | `6px` | Panels, controls, cards, editor boxes |

### Semantic states (state only — never brand, buttons, or decoration)

| State | Foreground/border | Tint background | Meaning |
|---|---|---|---|
| fail | `--fail` `#ff6b5e` | `--fail-tint` `#2a1715` | `BREAKS — VERIFIED` |
| pass | `--pass` `#5fd08a` | `--pass-tint` `#122019` | Used by `chip-pass`, `verdict-pass`, migration-pass custody dot, `ev-card.ok` state text. **Not** used for the no-break verdict chip (that is `warn` — see §6.2) |
| warn | `--warn` `#f5b544` | `--warn-tint` `#241b0e` | `NO BREAK FOUND`, `FAILS WITHOUT DATA`, `NOT VERIFIED`, stale/import banners, real-world badge |

Hard-coded literals that also occur in `src/index.css` (not variables):
selection `rgba(108, 178, 245, 0.35)` on `#fff`; primary-button text
`#111417` on `--text-primary`, hover background `#fff`; error text `#ffd9d4`
on `--fail-tint`; stale/import banner text `#f8d9a0` on `--warn-tint`;
kbd border `rgba(0,0,0,0.35)`. CodeMirror literals are listed in §6.8.

## 3. Typography

Self-hosted via Fontsource imports at the top of `src/index.css`. No webfont
tracking requests; stacks degrade to system fonts.

| Role | Family (imported weights) | Where | Size / line-height / weight |
|---|---|---|---|
| UI | Inter 400/500/600/700 (`Inter, system-ui, -apple-system, 'Segoe UI', sans-serif`) | Body default: 14px / 1.5 | Hero `h1`: `clamp(26px, 3vw, 36px)` / 1.18 / 700 / −0.022em; hero sub 15px / 1.6; brand-name 15px / 500 (−0.01em, `strong` 700); docs `h2` 18px / 600; pane-head `h2` 14px / 600; section `h3` 14px / 600 |
| Verdict | IBM Plex Serif 500/600 (`'IBM Plex Serif', Georgia, serif`) | `.verdict-title` only | 23px (later rule overrides the earlier 20px) / 1.35 / 600 / −0.01em. Summary stays Inter 13.5px / 1.6 in `--text-secondary` |
| Evidence | JetBrains Mono 400/500/600 (`'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace`) | `.mono`, chips, custody labels, tables, error/repro code, stats | Chips 11px / 600 / 0.06em; micro-label is Inter 11px / 600 / 0.07em uppercase; custody label 11px / 0.06em uppercase (10px ≤640px); custody detail 10.5px; rows table 12.5px; error text 12.5px / 1.65; repro SQL 12px / 1.65; run steps 12.5px; stats `dt` 10px uppercase 0.05em, `dd` 15px / 600 with `tabular-nums`; `rw-badge` 10px / 600 uppercase |

Numbers that are evidence (counts, elapsed, seeds, budgets) use
`font-variant-numeric: tabular-nums` (`.run-meta`, `.result-meta`,
stats `dd`).

## 4. Spacing, radius, borders

There are **no spacing tokens** in the CSS — spacing is literal per component
(4/6/8/10/12/14/16/18/20/24/28/32/40/48px values). Binding layout rules:

- Page: `main` max-width `1440px`, margin auto, padding `0 20px 40px`
  (`0 14px 32px` ≤640px). Hero max-width `860px`, sub `720px`.
- Workspace grid: `minmax(0, 5fr) minmax(0, 7fr)`, gap `20px`
  (single column ≤1024px — results stay after inputs in DOM order; see §12).
- Panels: padding `14px 16px` (run bar/verdict), `18px` (results), `16px 18px`
  (journal). Results panel internal gap `18px`; left pane gap `14px`.
- Radius: `--radius` (`6px`) for panels/cards/controls/editor boxes;
  `999px` only for chips, step numbers, dots, progress track/fill, hero
  chips, scrollbar thumb; `4px` for `.mini-btn`, `.kbd`, and the
  `:focus-visible` outline rounding (`3px`).
- Borders: `1px solid var(--border)` everywhere; `1px solid
  var(--border-strong)` for emphasis (controls, verdict neutral, mini
  buttons, scrollbar). **No box-shadows anywhere in `src/index.css`.**
- Controls: primary actions 40px tall (`.run-btn`, `.cancel-btn`), topbar run
  32px (`.top-run-btn`/`.top-cancel-btn`), selects/inputs 36px, mini buttons
  28px. Seed input width `84px`.
- Scrollbars: thin, thumb `--border-strong`, track transparent; WebKit 8px,
  thumb radius `999px`.
- Editor box: height `178px`, `resize: vertical`, min `140px`, max `520px`
  (height `200px` ≤640px).
- Error block max-height `320px`, repro SQL `340px`, example library scroll
  `308px` (`356px` ≤640px) — long evidence scrolls *inside* its block.

## 5. Motion

Only three transitions exist in `src/index.css`:

| Element | Rule |
|---|---|
| `.example-card` | `border-color 120ms ease, background 120ms ease` |
| `.progress-fill` | `transform 160ms ease`, `transform-origin: left`, rendered at `scaleX(pct/100)` — the bar never animates `width` |
| `html` | `scroll-behavior: smooth` |

There is no spinner, pulse, or keyframe animation in the shipped UI (the
former header pulse trace is gone from the JSX — §6.1/§12).

**Reduced motion** (`@media (prefers-reduced-motion: reduce)`): all
transitions removed (`* { transition: none !important; }`) and smooth
scrolling disabled. Progress still updates textually via the step list.

## 6. Component inventory

### 6.1 Topbar (header trace removed)

Sticky (`top: 0`, `z-index: 20`), padding `10px 20px`, gap `24px`,
background `--bg`, bottom border `1px solid var(--border)`.

Contents, left to right: brand link (WitnessMark + `Migration**Witness**`,
15px), `topnav` (margin-left auto; 13px/500 `--text-secondary` links:
Workspace, Examples, How it works, Limits & privacy, GitHub), run/cancel
button (32px; `.top-run-btn` = `--text-primary` bg / `#111417` text, hover
`#fff`; `.top-cancel-btn` = fail tint/border/text), and the mono engine note
(`engine {ENGINE_VERSION}`, 12px `--text-muted`, `.topbar-note`).

**Removed:** the header pulse trace. `.pulse-trace` / `.pulse-trace.is-live`
rules still exist in the CSS (muted → `--accent` when live) and a
`max-width: 1100px` rule hides it, but **no JSX renders it** — it is dormant
CSS, not a live component (see §12).

### 6.2 Custody rail

Rendered at the top of every results-panel state (`idle`, `running`, result)
as `.custody-rail.custody-rail-inpanel` (margin `0 0 4px`, padding
`10px 12px`): an ordered list, `aria-label="Analysis custody chain"`, four
stations joined by 34px × 1px `--border-strong` links (dots/links
`aria-hidden="true"`).

Station states are derived from the real progress phase / result, never
decorative:

| Station | Pending | Active (phases) | Done when | Detail line (10.5px muted, under label) |
|---|---|---|---|---|
| Schema | dot transparent, label muted | `--accent` dot, label primary (`init`, `schema`) | done, or phases `empty`…`verify` | active `applying…`; done `applied` |
| Specimens | as above | `generating`, `testing`, `reducing` (`searching…`) | done, or `verify` | done + result: `{validDatasets} valid`; done without result: `searched` |
| Migration | as above | `empty` (`baseline…`), `testing` (`executing…`) | done, or `generating`/`reducing`/`verify` | done + result: `baseline passed` / `baseline failed` |
| Verdict | as above | `verify` (`verifying…`) | `done` with a result | done: outcome with hyphens → spaces (e.g. `counterexample found`) |

Dot colour, final cascade: pending = transparent fill + `--border-strong`
border; active = `--accent`; **done = `--accent`** (a later round-2 rule
overrides the earlier `--pass` green — completed stations are accent, not
"success green"). Two stations then take semantic colour when done:
Migration = `--pass` if the baseline passed, `--warn` if it failed
(`.custody-migration-pass/-bad`); Verdict = `--fail` for
`counterexample-found`, `--warn` for every other outcome
(`.custody-verdict-fail/-warn`). Labels are JetBrains Mono 11px uppercase
0.06em; active label `--text-primary`, done label `--text-secondary`.

At ≤640px inside the panel the links are hidden, stations get
`margin-right: 14px`, and the rail wraps (`flex-wrap: wrap; row-gap: 8px`).

### 6.3 Verdict block

`.verdict`: flex row, gap `14px`, padding `14px 16px`, radius `--radius`,
`1px solid var(--border-strong)` on `--surface-code`; tone classes swap
border/bg to the semantic pair (`verdict-fail/-pass/-warn`).
`role="status"`. Contents: chip (JetBrains Mono 11px/600/0.06em, pill,
`4px 11px`, text+border+tint per tone), then the serif title (23px) and a
13.5px/1.6 `--text-secondary` summary, plus an optional mono snapshot line
(11.5px muted: `run on: {example} · seed {seed} · budget {n} · {runId}`).

Outcome → chip mapping (`verdictFor` in `Results.tsx`):

| Outcome | Chip | Tone |
|---|---|---|
| `counterexample-found` | `BREAKS — VERIFIED` | fail |
| `no-counterexample` | `NO BREAK FOUND` | warn |
| `migration-fails-empty` | `FAILS WITHOUT DATA` | warn |
| `invalid-schema` | `NOT VERIFIED` (sentence replaced with "Original schema could not be applied") | warn |
| anything else | `NOT VERIFIED` | warn |

Idle state replaces the verdict with the **verdict taxonomy**: three
chip+sentence rows explaining exactly those meanings, including that
`NO BREAK FOUND` is *not* a safety proof. A stale result renders a
`role="alert"` banner above the verdict (`--warn` border/tint, text
`#f8d9a0`): the verdict describes its snapshot, not current editor contents.

### 6.4 Evidence groups

Fixed order inside the results panel, never reordered:

1. **Baseline comparison** (`.empty-vs`, 2-col grid, gap `12px`): two
   `.ev-card`s on `--surface-code`. Each: micro-label, 14px/600 state line,
   12.5px muted note. Ok/bad state text coloured `--pass`/`--fail`; the
   words ("Migration succeeds/fails", "No break found") carry the meaning.
2. **Counterexample rows**: explanation paragraph (13.5px, pre-wrap), then
   one `.rows-group` per table — mono group title in `--accent` with a muted
   `(N records)` suffix — wrapping a `.rows-table` (JetBrains Mono 12.5px,
   header row `--surface-2`, cells `8px 12px`, row index muted). NULL cells
   render the word `NULL` in `--fail` 600 (`.cell-null`); values >40 chars
   are truncated with `… (N chars)` and a `show all/show less` toggle
   (`.cell-expand`, `--accent`, 11px). A note states omitted columns take
   schema defaults — only explicitly supplied values are listed.
3. **PostgreSQL response**: `.error-block` — head strip on `--surface-2`
   with micro-label, SQLSTATE (mono `--text-secondary`, or "no SQLSTATE"),
   and a Copy error button; body is verbatim `ERROR/DETAIL/HINT` text in
   JetBrains Mono 12.5px/1.65 `#ffd9d4` on `--fail-tint`, max-height `320px`,
   focusable (`tabIndex=0`, `role="note"`).
4. **Reproduction SQL**: head row with Copy SQL / Download .sql / JSON /
   Markdown report actions; `pre` on `--surface-code` with `--border`,
   mono 12px/1.65 `white-space: pre`, max-height `340px`, focusable,
   followed by the "run it top to bottom against any PostgreSQL ≥ 14" note.
5. **Hints / next actions**: targeted migration hints as a mono list with
   `→` markers in `--accent` (labelled "prioritization only"); no-break and
   inconclusive outcomes get a "Next actions"/"Why inconclusive" list
   instead of evidence groups 2–4.

### 6.5 Search ledger grid

`.stats-grid` (`dl`, mono): `repeat(auto-fit, minmax(128px, 1fr))`, gap
`1px` over a `--border` background (hairline cell dividers), cells on
`--surface-code` padded `10px 12px`. Eight cells, in order: Generated,
Attempted, Rejected by schema, Valid datasets, Migration executions,
Minimization attempts, Fresh-DB verification (`passed`/`failed`/`—`),
Elapsed (`{s:.2}s`). Headed "Search ledger" (14px `h3`). Below it, a mono
meta footer (`engine`, PostgreSQL version, seed, budget, `MW-NNNN` record)
over a top border, then result notes at 12.5px muted.

### 6.6 Journal

`.journal` under the results panel (only when ≥1 run exists this session):
`--surface-1` panel, padding `16px 18px`, headed "Run journal" with the note
"This session only · nothing persisted". Each entry is a full-width button
row (13px, `9px 10px`, bottom `--border` except last, hover `--surface-2`):
mono `MW-{NNNN}` catalogue number in muted, bold example name (ellipsis on
overflow), outcome chip (`VERIFIED` in fail tone for a counterexample,
otherwise the upper-cased outcome in warn tone), and mono elapsed seconds
right-aligned. Clicking restores that run's snapshot and result.

### 6.7 Export actions

All exports are generated locally from the run snapshot/result:

- **Reproduction head**: `Copy SQL` (clipboard, "Copied" feedback 1600ms),
  `Download .sql` (primary `.mini-btn.primary`: `--text-primary` bg,
  `#111417` text, hover `#fff`), `JSON`, `Markdown report`.
- **Export row** at the panel foot (top border, `Export this result`
  micro-label): `Download JSON`, `Download Markdown`.
- **Error block**: `Copy error` copies the verbatim formatted error
  (same 1600ms feedback).
- Files: `migrationwitness-reproduction.sql` (`text/sql`),
  `migrationwitness-result.json` (`application/json`, includes tool,
  engine version, run/catalogue IDs, inputs, baseline, stats, verification,
  counterexample, hints, notes, `exportedAt`),
  `migrationwitness-report.md` (`text/markdown`, with fenced SQL whose fence
  length adapts to content).

### 6.8 Editor chrome & CodeMirror theme

Each editor pane: `.pane-head` (step number in a 20px circle on
`--surface-2`, 11px/600; 14px/600 heading; right-aligned actions —
`Import .sql` file label styled `.mini-btn.file-btn`, and `Reset` when an
example is active), then `.editor-box` (border `--border`, radius
`--radius`, bg `--surface-code`, `overflow: hidden`, height `178px`,
vertical resize `140px–520px`) hosting a full-height CodeMirror.

CodeMirror `witnessTheme` (`dark: true`) in `CodeEditor.tsx`, exact literals:
background `#101314`, text `#E6E9EC`, fontSize `13px`, content font JetBrains
Mono stack, caret `#8FC1F7`, line-height `1.65`, line padding
`0 12px 0 8px`, content padding `12px 0`; gutters `#101314` bg, `#5F6B74`
numbers, no border, min-width `40px`; active line `rgba(108,178,245,0.05)`,
active gutter number `#A7B0BA`; selection `rgba(108,178,245,0.28)`;
`&.cm-focused { outline: none }` (see §12).

Syntax highlighting is deliberately restrained (no rainbow):
keyword/operator `#9FB2C8` (keyword weight 600), string `#E8C98A`,
number/bool `#9ED6B5`, comment `#6E7B86` italic, type name `#A7B0BA`,
name `#E6E9EC`, all via `witnessHighlight`.

Run bar (`.run-bar`, `--surface-1`, `14px 16px`): 40px Run/Cancel button
(`Ctrl+↵` kbd hint at 11px/500, opacity 0.65, on the run button), then a
collapsed-by-default `Search settings` `<details>` (36px summary styled as a
control; open = primary text + `--accent` border) containing budget select
(24/48/96/160 candidates), seed input (`84px`, mono), deadline select
(60s/150s/300s), each 36px on `--surface-2` with `--border-strong` border,
plus a 12px muted explanation note. Below: import-notice alert (warn
tint/border, `#f8d9a0`) and a mono `role="status"` run-status line.

Example library: a `<details>` panel (`.example-library`) whose summary
shows the active example or "Custom SQL" and a mono `{N} cases · browse`
count; groups titled in 10.5px uppercase mono muted, cards in an
`auto-fill minmax(168px, 1fr)` grid inside a `308px` scroll area; active card
gets `--accent` border on `--surface-2`; `.rw-badge` (mono 10px uppercase,
`--warn`) marks minimal reconstructions; the teaches line appends the
expected outcome in `--accent` mono.

### 6.9 Supporting components

- **Hero**: `h1` with the second clause in `--fail` (`.hero-accent`);
  15px/1.6 sub capped at `720px`. (`.hero-chips` pill styles exist in CSS
  but no chip list is rendered — §12.)
- **Docs/footer**: top-bordered sections, 18px `h2`, 14px/1.6 steps capped
  `820px`, 3-column lists collapsing to 1; footer 12px muted, space-between.
- **Running state**: step list (`role="status"`, `aria-live="polite"`) in
  mono 12.5px — active step `--text-primary`, completed `--text-secondary`,
  upcoming muted — above the 4px progress track and a mono meta line
  (`{tested} attempted / {planned} budget · {s}s`, plus `MW-NNNN` when
  catalogued).
- **Banners**: stale-result and import notices share the warn treatment
  (border `--warn`, bg `--warn-tint`, text `#f8d9a0`), 13px/12.5px.

## 7. Responsive behaviour

| Breakpoint | Behaviour |
|---|---|
| ≤1100px | `.pulse-trace` hidden (dormant rule; nothing renders it) |
| ≤1024px | Workspace collapses to one column (`grid-template-columns: 1fr`); `.right-pane` becomes `position: static` (also the final cascade at all widths — §12); docs columns stack to 1 |
| ≤640px | `topnav`, `topbar-note`, `pane-head-note` hidden; topbar `space-between`; `main` padding `0 14px 32px`; `.empty-vs` stacks to 1 column; `.verdict` stacks vertically (gap 8px); editor height `200px`; custody rail wraps with row-gap 8px, panel variant hides links and adds `margin-right: 14px` per station, labels shrink to 10px, plain-rail links shrink to 14px wide; `.example-expected` wraps; example scroll max-height `356px` |

There is no results-first reordering on mobile — DOM order (inputs, then
results) is preserved; the sticky topbar run button keeps the primary action
reachable.

## 8. Accessibility mechanisms

- **Focus ring**: `:focus-visible { outline: 2px solid var(--focus)`
  (`#8fc1f7`), `outline-offset: 2px`, `border-radius: 3px` — global, all
  interactive elements. Exception: CodeMirror suppresses its own outline
  (`&.cm-focused { outline: none }`), relying on caret/selection §12.
- **Colour is never the sole carrier**: verdicts are chip text + serif
  sentence (`role="status"`); evidence cards state outcomes in words;
  NULL is the literal word `NULL`; custody stations carry text labels plus
  detail lines (dots/links are `aria-hidden`); the progress track is
  `aria-hidden` because the step list and meta line announce progress.
- **ARIA mapping used**: `aria-label` on regions/nav/buttons (results,
  custody chain, examples, editors, each control, file inputs); listbox/
  option + `aria-selected` for examples; `role="status"`/`aria-live="polite"`
  for run steps and run status; `role="alert"` for stale/import notices;
  `aria-expanded` + descriptive `aria-label` on cell toggles; CodeMirror
  `contentAttributes` set `aria-label` + `spellcheck: false`; error `pre`
  is `role="note"` with a verbatim-message label and `tabIndex=0` so it is
  keyboard-focusable/selectable. `.repro-sql` is likewise `tabIndex=0`.
- **Landmarks/headings**: header/main/sections with `aria-label`s; verdict
  is the panel's `h2`, evidence groups `h3` under micro-labels.
- **Reduced motion**: §5. **Selection**: `rgba(108,178,245,0.35)` bg, `#fff`
  text globally; CodeMirror selection `rgba(108,178,245,0.28)`.

## 9. Iconography

One mark only: **WitnessMark**, an inline SVG in the brand (26×26, viewBox
`0 0 24 24`, `fill="none"`, `aria-hidden="true"`, `stroke="currentColor"` so
it inherits `--text-primary`): a rounded square (`rx=5`, stroke-width 1.6)
containing an eye outline (stroke-width 1.5) with a filled pupil circle
(`r=2.1`). The favicon (`public/favicon.svg`, same geometry) bakes in
`#E6E9EC` strokes on a `#0E1113` fill with the pupil in `#FF6B5E` (fail).
No icon font, no emoji in UI; the only glyphs are typographic (`→` hint
markers and source-link `↗`).

## 10. OG / social asset

`index.html`: `theme-color #0b0d0e`; `og:type website`, `og:site_name
MigrationWitness`, title "MigrationWitness — find the data that breaks your
migration", description, canonical/OG URL `https://mksargin.tech/`,
`og:image` + `twitter:image` → `https://mksargin.tech/og-image.png`,
`twitter:card summary_large_image`. The page `<title>` is "MigrationWitness —
data that breaks your migration, found before deploy".

`public/og-image.svg` (1200×630; `public/og-image.png` is the raster export
served to social crawlers): bg `#0B0D0E` (note: differs from `--bg`
`#0e1113`), hairline frame `#262B31`, simplified mark, `MW-0001` catalogue
number, serif headline with "your migration." in `#FF6B5E`, sub in
`#A7B0BA`, and the custody chain as four dots (pass `#5FD08A` ×2, verdict
fail `#FF6B5E`) over a `BREAKS — VERIFIED` pill (`#2A1715` fill, `#FF6B5E`
border/text). SVG text uses generic families (`Georgia, serif`,
`system-ui, sans-serif`, `monospace`) — it does not embed Inter/IBM Plex
Serif/JetBrains Mono (§12).

## 11. Rules (non-negotiable)

Flat surfaces, hairline borders, no gradients/glass/blobs/glow, no shadows,
no emoji UI, no rainbow syntax highlighting, state colours never decorative,
errors verbatim (summaries supplement, never replace), and no overclaiming:
`NO BREAK FOUND` is always paired with the ledger counts that bound it.

## 12. Honest deviations

Where the shipped CSS/JSX differs from `docs/design-notes.md` §4 (the
original proposal) or is internally redundant — recorded so nobody
"fixes" these by accident:

1. **`--text-muted` is `#8a949e`**, not the lighter muted value proposed in
   `docs/design-notes.md` (that proposal itself earmarked the shipped value
   as the ≥4.5:1 fallback; it shipped). `--warn-tint` is `#241b0e` as proposed.
2. **No `--diff-add`/`--diff-del` tokens, no `+`/`−` cell glyphs, no 3px
   verdict left rule** were implemented; diff meaning is carried by the
   `NULL`/wording/grouping instead. **No spacing tokens** (`--space-*`)
   exist — values are literals (§4). **No overlay shadow token** exists.
3. **Verdict title is IBM Plex Serif 23px**, not Inter 20px: two later rules
   override the original `.verdict-title` (20px Inter → serif family →
   23px). The `NO BREAK FOUND` chip is `warn`, and `--pass`/`chip-pass` are
   only used for neutral-pass-capable states (migration-pass dot, `ev-card.ok`)
   — `verdict-pass` CSS exists but `verdictFor` never returns tone `pass`.
4. **`.right-pane` sticky is dead**: `top: 64px` sticky is overridden by a
   later `.right-pane { position: static; }`. The `@media ≤1024px` static
   rule is therefore redundant.
5. **`.pulse-trace` is dormant CSS** (no JSX) and **`.hero-chips` styles are
   unused** (no chip list rendered). `.example-grid`/`.example-card` carry
   two definitions each; the round-2 grid (`auto-fill, minmax(168px, 1fr)`)
   wins over the original horizontal flex strip. Earlier
   `.custody-station.is-done` `--pass` green is overridden to `--accent`.
6. **CodeMirror focus**: `&.cm-focused { outline: none }` removes the editor
   outline inside CodeMirror; focus visibility there rests on caret colour
   `#8FC1F7` + active-line/selection, and the global `:focus-visible`
   ring applies to surrounding controls. Editors' fontSize `13px` is a
   CodeMirror literal, not a token.
7. **Hard-coded literals** sit outside `:root`: `#111417`/`#fff` button
   pairs, `#ffd9d4` error text, `#f8d9a0` banner text, selection rgba values,
   kbd border rgba, and all CodeMirror hexes (§6.8) — same palette, not
   tokenised.
8. **OG asset drift**: `og-image.svg` bg `#0B0D0E` and `theme-color`
   `#0b0d0e` differ from `--bg #0e1113`; the SVG headline is Georgia, and
   the mark pupil is fail-red in the favicon but `currentColor` in the
   in-app WitnessMark.
9. **Mobile results-first was not shipped**: ≤1024px stacks inputs above
   results in DOM order (no `order` swap); the topbar run button compensates.
10. **Scrollbars** reuse `--border-strong` as the thumb colour against a
    transparent track — no dedicated scrollbar token exists.

## Round 3 addendum (1.0)

- **Logomark replaced**: the eye mark is gone. Current mark is the
  "contradiction row" (left record stack → transition arrow → right stack
  with the middle record filled `--fail`), geometry per
  `docs/release-design.md` §2 (display ≥24px stroked variant in
  `src/App.tsx`; solid variant in `public/favicon.svg` / OG art).
- **Entry**: hero replaced by a compact Discover strip: serif headline,
  honest live-demo CTA (never overwrites edited SQL), and a labelled
  illustrative preview of the default example's three-step sequence.
- **Evidence-first results**: verdict → evidence sequence
  (baseline → records → migration) → grouped records → verbatim error →
  explanation → exports; search ledger/hints/notes live in a closed
  `<details>` diagnostics area. Custody rail remains for idle/running.
- **Baseline state model**: `emptyDb.status`
  (passed/failed/not-executed/interrupted/unknown) — unexecuted baselines
  never render as PostgreSQL rejections.
- **Mobile**: sticky bottom run bar (single run action; topbar button
  hidden ≤1023px), Inputs/Results/Examples anchor subnav.
