# MigrationWitness — Visual Design Directions

**Product in one line:** MigrationWitness finds data that breaks a PostgreSQL
migration, and proves it with a *verified counterexample* — real rows plus the
real PostgreSQL error they produce. It never claims "safe" on a guess.

**Status:** Proposal for review, before any implementation. No code depends on
this document yet.

**Decision:** **Direction B — Terminal Verdict** (see §4 for tokens). A and C
are documented fully because the trade-offs are real, not strawmen.

---

## 1. What the interface must do in 30 seconds

Every direction is judged against the same first-run script. A developer who
has never seen the tool opens a result and, within 30 seconds, must be able to
answer, in this order:

| Time | Question the user must be able to answer unaided |
|---|---|
| 0–5 s | **Did it break, and is that proven or just suspected?** |
| 5–15 s | **Which data breaks it?** (the counterexample rows) |
| 15–30 s | **What exactly did PostgreSQL say?** (verbatim error, SQLSTATE, statement) |

If the verdict is not the first thing read, the direction fails regardless of
how good it looks. Corollary rule for all directions: the PG error is shown
**verbatim** and is never paraphrased, truncated behind a tooltip, or replaced
by a friendly summary. A paraphrase can sit *above* it, never instead of it.

### Verdict language (shared by all directions)

Three verdicts only. Wording is deliberately non-overclaiming:

| Verdict | Meaning | Short label |
|---|---|---|
| Verified break | A concrete row set was run against real PG and failed | `BREAKS — VERIFIED` |
| No break found | Probes ran, no counterexample found — *not* a safety guarantee | `NO BREAK FOUND` |
| Not verified | The run could not complete (connection, timeout, unsupported construct) | `NOT VERIFIED` |

Never "Safe", "All good", or a green check alone: `NO BREAK FOUND` must always
be paired with what was actually probed (row counts, PG version, probe set).

### Reference point, stated once

Linear, Vercel, Raycast, and Stripe are references for **restraint** — one
accent colour, hairline borders instead of shadows, small type done carefully,
nothing on screen that is not information. We borrow that discipline only.
No copied layouts, branding, gradients, iconography, or copy.
MigrationWitness's identity must come from its evidence (rows + error text),
not from imitating any of them.

## 2. The three directions

### Direction A — Evidence Ledger

*A forensic document. The result reads like a signed lab report.*

- **Identity:** Witness/audit language made visual: paper-white page, ink
  text, one deep red used like a stamp/seal. Serif display type for headings
  ("the finding"), sans for body, mono only for SQL and errors.
- **Layout:** Single centred column (~760 px), generous margins, numbered
  sections (`1. Finding`, `2. Counterexample`, `3. PostgreSQL response`).
  The migration is an exhibit, quoted in a ruled block.
- **Density:** Low. Reading-first, like a report you forward to a teammate.
- **Strengths:** Most ownable and memorable of the three; verdict + evidence
  in prose reads well in exported/shared form; light theme prints perfectly.
- **Weaknesses:** Developers live in editors — a light serif "report" can read
  as documentation rather than a tool, and can feel slow/old-fashioned for
  repeated daily use. Code exhibits in a light column lose the editor feel.
  Highest art-direction cost to get right (serif + ruled exhibits + stamp
  treatment all need care).

### Direction B — Terminal Verdict  ★ recommended

*An operator instrument. A dark, mono-forward console built around the verdict.*

- **Identity:** psql/terminal lineage, restrained like a good ops tool:
  near-black surfaces, one cool grey text ramp, colour reserved almost
  entirely for verdict state. The "brand" moments are the monospace evidence
  blocks and the verdict sentence — not decoration.
- **Layout:** Two panes — migration editor left, results right
  (verdict → counterexample → PG error, stacked). Results come first in
  reading order; the editor is context, not the hero.
- **Density:** Medium-high. Compact rows, 13–14 px type, tabular numbers.
  Built for scanning during a migration workflow, repeated many times a day.
- **Strengths:** Fastest comprehension for developers (code and errors look
  like what they already read in editors/terminals); dark surface suits
  long sessions and copy-paste of SQL/error text; cheapest to build well
  (CSS variables, no illustration, no print stylesheet needed day one);
  verdict colour discipline is easiest to keep honest on dark.
- **Weaknesses:** Dark developer tools are a crowded category — memorability
  must come from verdict language and evidence layout, not novelty. Light-mode
  users get a second theme later, not at launch.

### Direction C — Calm Workspace

*Neutral light SaaS. Friendly, content-first, deliberately unremarkable.*

- **Identity:** White/grey workspace, sans throughout, one standard blue
  accent used sparingly for interactive elements only. Close in spirit to
  Stripe/Linear restraint, without copying either.
- **Layout:** Top bar + content column; editor and results as stacked cards
  with soft borders. Verdict is a card header with a status pill.
- **Density:** Low-medium. Larger targets, more whitespace, cards.
- **Strengths:** Most approachable for first-time and non-terminal-native
  users; easiest light-mode accessibility; familiar patterns need no learning.
- **Weaknesses:** Least memorable — visually interchangeable with hundreds of
  SaaS tools; card-per-section layout pushes the error text *down* the page,
  which fights the 30-second script; soft/light treatment of a long PG error
  block is the least comfortable to read and copy.

## 3. Evaluation

Scores 1 (poor) – 5 (excellent), judged for *this* product and audience
(developers running PG migrations), not in the abstract.

| Criterion | A — Evidence Ledger | B — Terminal Verdict ★ | C — Calm Workspace |
|---|---|---|---|
| **Identity** | 5 — distinctive, ownable "witness report" | 3 — familiar dark-tool category; identity carried by verdict/evidence language | 2 — generic SaaS, easily mistaken for another product |
| **Density** | 2 — low; elegant but slow for repeated runs | 5 — medium-high, scan-optimised for daily migration work | 3 — low-medium; cards add vertical travel |
| **Typography** | 4 — serif/sans/mono contrast is expressive, harder to tune | 5 — Inter + JetBrains Mono: UI legible at 13–14 px, code/error text native | 4 — clean sans, but code/error text gets no native mono pairing unless added |
| **Accessibility** | 4 — light ink-on-paper is forgiving; red stamp needs care | 4 — strong if tokens held (see §4.3); red/green verdicts must never be colour-only | 5 — easiest light-theme contrast and large targets |
| **Comprehension ≤ 30 s** | 3 — verdict in prose is clear but buried under report framing | 5 — verdict sentence is the first element; error verbatim at fixed position | 3 — pill + cards delay the error; "friendly" hierarchy flattens severity |
| **Memorability** | 5 — the one people describe afterwards ("the red-stamped report") | 3 — remembered for the verdict wording and evidence blocks, not the theme | 2 — competent and forgettable |
| **Implementation cost** | 2 — custom print/export, serif tuning, light code theme (highest) | 5 — token variables + two panes; no illustration, no second theme (lowest) | 4 — standard components, but card/layout system still to build |
| **Total** | 25 | **30** | 26 |

**Reading of the table:** A wins identity/memorability but loses where it
matters daily — density, 30-second comprehension, and cost. C is safe and
scores last on the two things a new tool needs most (being understood
instantly, being remembered). B wins on comprehension, density, typography,
and cost, and its weak axis (memorability) can be bought back cheaply with
verdict language and a fixed evidence layout — both specified below — rather
than with decoration.

## 4. Recommendation — Direction B: Terminal Verdict

### 4.1 Tokens

Implementation-ready. Colour contrasts are against the page surface
(`--bg`, `#0E1113`); UI text pairs are held to WCAG AA (≥ 4.5:1 body,
≥ 3:1 large/UI).

#### Colour palette

| Token | Hex | Use |
|---|---|---|
| `--bg` | `#0E1113` | Page background |
| `--surface-1` | `#15181B` | Panels (editor, results) |
| `--surface-2` | `#1C2024` | Raised rows, hover, active tab |
| `--surface-code` | `#101314` | SQL / PG error blocks |
| `--border` | `#262B31` | Hairline dividers, panel borders |
| `--border-strong` | `#343B42` | Focus-adjacent emphasis, selected row |
| `--text-primary` | `#E6E9EC` | Headings, verdict sentence, body |
| `--text-secondary` | `#A7B0BA` | Labels, secondary text (≈ 7:1) |
| `--text-muted` | `#7D8791` | Metadata only, never essential text (≈ 5:1) |
| `--accent` | `#6CB2F5` | Links, focus ring, interactive emphasis only |
| `--pass` | `#5FD08A` | `NO BREAK FOUND` state only |
| `--fail` | `#FF6B5E` | `BREAKS — VERIFIED` state, destructive emphasis |
| `--warn` | `#F5B544` | `NOT VERIFIED` state |
| `--fail-tint` | `#2A1715` | Background tint behind the verified-break error |
| `--pass-tint` | `#122019` | Background tint behind no-break summary |
| `--diff-add` | `#5FD08A` on `#122019` | Inserted/changed counterexample cells |
| `--diff-del` | `#FF6B5E` on `#2A1715` | Removed/breaking counterexample cells |
| `--focus` | `#8FC1F7` | 2 px focus ring, 2 px offset |

Rules: `--pass`/`--fail`/`--warn` are **state colours, not brand colours** —
never used for buttons, logos, links, or decoration. One accent, used
sparingly. No gradients anywhere (see §5).

#### Typography

Free Google Fonts, self-hosted at build time (no tracking requests):

| Role | Font | Size / line-height / weight |
|---|---|---|
| UI / body | **Inter** | 14 px / 1.5 · 400; labels 12 px / 1.4 · 500 uppercase, letter-spacing 0.04em |
| Verdict sentence | Inter | 20 px / 1.35 · 600 |
| Page / panel titles | Inter | 16 px / 1.4 · 600 |
| Code, SQL, PG errors, tables | **JetBrains Mono** | 13 px / 1.6 · 400; emphasis 500 |
| Metadata (SQLSTATE, versions, counts) | JetBrains Mono | 12 px / 1.5 · 400, `tabular-nums` |

Fallback stacks: `Inter, system-ui, -apple-system, "Segoe UI", sans-serif` and
`JetBrains Mono, ui-monospace, "SF Mono", Menlo, Consolas, monospace` — the
tool must remain fully usable if webfonts fail.

Syntax highlighting is deliberately restrained: keywords in
`--text-secondary` at 500 weight, strings/numbers in `--text-primary`.
No rainbow palette. Colour in code means *diff or verdict*, nothing else.

#### Spacing, radius, elevation

4 pt scale only: `--space-1: 4px; --space-2: 8px; --space-3: 12px;
--space-4: 16px; --space-6: 24px; --space-8: 32px;`

- Panel padding: 16 px. Section gaps: 24 px. Row padding: 8 px vertical.
- Radius: 6 px panels/controls, 4 px code blocks, 999 px status chips only.
- Borders do the separation work (`1px solid var(--border)`). Shadows are
  reserved for overlays/menus only: `0 8px 24px rgba(0,0,0,0.35)`.
- Hit targets ≥ 36 px tall; primary actions 40 px.

### 4.2 Editor and results treatment

- **Layout:** Two panes, `grid-template-columns: minmax(0, 5fr) minmax(0, 7fr)`,
  1 px divider, results weighted larger. Below 900 px: single column with
  **results first, editor second** (the answer outranks the input on mobile).
- **Editor (left):** Line-number gutter in `--text-muted`; current-line/rule
  hints never recolour the SQL. A slim header strip: filename/tab, PG version
  target, and the primary **Run check** button (40 px, `--text-primary` on
  `--surface-2`, accent reserved for focus). Editor chrome stays quiet so the
  migration reads like the user's own editor.
- **Results (right), fixed order, never reordered:**
  1. **Verdict block** (see §4.3) — first thing in the pane.
  2. **Counterexample** — mono table of the exact rows; breaking cells get
     `--diff-del`, changed cells `--diff-add`, each also marked with a
     leading `−`/`+` glyph so meaning survives greyscale/colour-vision loss.
     Header states row count and how the rows were derived (probe/handcrafted).
  3. **PostgreSQL response** — verbatim error in a `--surface-code` block,
     `white-space: pre-wrap`, with a one-line metadata strip above it:
     SQLSTATE, PG version, statement number. A **Copy error** button copies
     the verbatim text (not a summary). Long errors scroll inside the block
     (max-height ~320 px) rather than stretching the page.
  4. **Probe summary** — small mono footer: rows probed, constraints exercised,
     duration. This is what makes `NO BREAK FOUND` honest.
- **Empty/running states:** Before a run, results pane shows the verdict
  taxonomy explainer (three rows, §4.4) — not an illustration. While running:
  determinate step list in mono (`applying migration…`, `probing rows…`),
  never a spinner alone with no text.

### 4.3 Verdict presentation

The verdict is a **sentence plus a chip**, never a chip alone:

```text
[ BREAKS — VERIFIED ]  This migration fails on 3 existing rows.

Secondary line (text-secondary, 13 px):
users.email is NULL on rows 12, 47, 203 — the new NOT NULL constraint
rejects them. PostgreSQL error 23502 below is reproduced exactly.
```

- Chip: `--fail` text on `#2A1715`, 1 px `--fail` border at 40% opacity
  equivalent (`#FF6B5E` border token), uppercase 11 px mono, letter-spacing
  0.06em. `NO BREAK FOUND` uses `--pass`/`--pass-tint`; `NOT VERIFIED` uses
  `--warn` on `#241B0E`.
- The block carries a 3 px left rule in the state colour **and** the textual
  label, so the verdict is identifiable without colour.
- The verified-break error block directly under the counterexample uses
  `--fail-tint` so eye movement verdict → rows → error never loses the thread.
- Screen-reader: verdict block is `role="status"` with the full sentence as
  its text; state colour is decorative duplication, not the carrier.

Other verdicts, same skeleton:

- No break: `NO BREAK FOUND — 1,204 rows probed, no counterexample produced.`
  (counts always rendered from the actual run, never hardcoded copy.)
- Not verified: `NOT VERIFIED — the check could not finish: <reason>.`
  The reason is the real failure (connection refused, unsupported DDL),
  shown, not hidden behind a generic message.

### 4.4 Accessibility checklist for B

- Body/secondary text ≥ 4.5:1 on `--bg`; muted metadata ≥ 4.5:1 or demoted
  to non-essential only (verify `#7D8791` on `#0E1113` at audit; if it fails,
  raise to `#8A949E` — token exists for this).
- Colour never sole carrier: verdicts have text labels + left rule;
  diffs have `+`/`−` glyphs; status icons, if any, are text glyphs (`✓`, `✕`,
  `!`) paired with words.
- Focus: 2 px `--focus` ring, 2 px offset, visible on every interactive
  element including inside code blocks' copy buttons.
- `prefers-reduced-motion`: no transitions except opacity ≤ 120 ms; step list
  still updates textually.
- Keyboard: full run path operable without pointer; panes not trapped;
  error block focusable so its text can be selected/copied by keyboard.
- Zoom/reflow: layout holds at 200% zoom; single-column results-first below
  900 px doubles as the reflow mode.

## 5. What to avoid (all directions, non-negotiable)

- **Purple-blue gradients** (and gradients generally): no gradient buttons,
  text, backgrounds, or "aurora" washes. Flat surfaces, hairline borders.
- **Glassmorphism:** no frosted/blurred panels, translucency-as-depth, or
  backdrop blur over content.
- **Blobs and decorative shapes:** no organic blobs, mesh gradients, glow/
  neon effects, floating orbs, or background illustration.
- **Emoji:** none in UI, verdicts, results, empty states, or errors. Status
  is carried by text labels and (optionally) typographic glyphs `✓ ✕ !`.
- **Rainbow syntax highlighting** and colour-as-decoration in code.
- **Colour-only verdicts** — a red/green dot with no words (see §4.3).
- **Paraphrased errors:** never replace the verbatim PG message with a
  friendly rewrite; summaries supplement, never substitute.
- **Overclaiming copy:** no "Safe", "All clear", or "100% verified" for
  `NO BREAK FOUND`; no success theatre (confetti, mascot, celebratory
  illustration) on a probe that merely found nothing.
- **Copying Linear/Vercel/Raycast/Stripe:** no borrowed brand colours,
  logos, layout signatures, or copy. Restraint is the lesson; identity is
  the evidence layout and verdict language.

## 6. Validation before build

1. **30-second test:** 5 developers, cold open on a `BREAKS — VERIFIED`
   result. Pass if ≥ 4/5 state the verdict, the breaking rows, and where the
   exact PG error is — unaided, timed.
2. **Contrast audit:** every token pair in §4.1 at AA; fix tokens, not
   exemptions.
3. **Colour-vision check:** verdict and diff comprehension with the palette
   simulated under deuteranopia/protanopia, and in greyscale (glyphs + labels
   must carry it).
4. **Keyboard-only run:** execute a check, read the verdict, copy the error —
   pointer untouched.
5. **Token discipline review:** after first build, grep the stylesheet for
   raw hex outside the token block and for any `gradient`, `backdrop-filter`,
   or emoji in UI strings. All three should return nothing.

## 7. Open questions (do not block the tokens)

- Light theme timing: B launches dark-only; a light theme reuses the same
  token names with inverted values — decide after the 30-second test, not now.
- Result sharing/export (link vs. pasted report): A (Evidence Ledger) remains
  the documented fallback if sharing becomes the primary surface.
- Multi-migration batch results: extend the verdict block per migration;
  keep the per-migration order in §4.2 unchanged.
