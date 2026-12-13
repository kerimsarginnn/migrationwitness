# Design review — rendered MigrationWitness (round 2)

Sources viewed: `docs/round2-r2/1440-idle.png`, `1440-verdict.png`,
`1440-ledger.png`, `1440-nobreak.png`, `390-top.png`, `390-verdict.png`,
compared with `docs/baseline/1440x900-idle.png`; `src/App.tsx`,
`src/index.css`, `docs/surface-brief.md`, and
`docs/concepts/{catalog,workstation,editorial}-direction.webp`.

## Plain verdict

**This does not yet feel like a finished developer product.** The verdict
itself (verdict card → baseline/generated-data pair → counterexample rows →
error) reads clearly and proves the tool works. Everything around that
moment — first viewport, example library, custody rail, header trace,
journal, export — reads as a polished prototype assembled from generic
dark-dashboard parts. The chosen catalogue concept
(`catalog-direction.webp`: oversized verdict type, MW number as identity,
record fields as shared rules) was diluted into the same tinted-card SaaS
surface the brief says it refuses. Round 2 is **worse than baseline in one
concrete way**: the baseline library was a shallow horizontal strip
(`baseline/1440x900-idle.png`); round 2's grouped vertical scroll box
pushes the editors and the primary action further below the fold.

What works, briefly: the white Run button is unmistakable; `NULL` in red in
the rows table calls the eye correctly (`1440-verdict.png`); the
baseline-vs-generated pair is a genuinely clear proof structure; honest
labels ("NO BREAK FOUND", "this session only · nothing persisted") are the
right instinct. The defects below are mostly hierarchy and affordance
failures around those good parts.

Defects are ordered by impact. Screenshot references name the exact frame.

---

## P0 — blocks the primary job

### 1. The primary action is below the fold; the tool area starts with marketing + a library

`1440-idle.png` (900px viewport): hero + subline + custody rail + the full
308px example library consume the first viewport. Only the first four lines
of the schema editor are visible; "Run analysis" is off-screen.

The brief promises: *"'Run analysis' sits directly under the editors, never
hidden behind marketing"* and puts the workspace in the first viewport.
The render contradicts it. A first-time visitor on a laptop sees a headline
and a card picker, not a workbench.

Fix, in order of preference:
- Cut the hero to one line on desktop and move the custody rail into the
  results panel header (see #4). Reclaim ~120px.
- Make the example library collapsible or a single horizontal strip
  (baseline shape) instead of a 308px vertical box. Group labels can stay
  as strip headings.
- If neither is acceptable, put a second Run button in the hero that
  scrolls to the workspace. Two identical primary actions is better than
  a hidden one.

### 2. Nested scroll trap in the example library

`.example-library-scroll { max-height: 308px; overflow-y: auto }`
(356px under 640px). In `1440-idle.png` the last visible row
("Real-world reconstruction") is sliced mid-text at the container edge;
in `390-top.png` card fragments are clipped at the top and bottom edges.
Scrollbar is 8px `--border-strong` on transparent — effectively invisible,
and there is no fade, shadow, or "scroll" cue. On mobile this is scroll
inside page scroll: the gesture a phone user uses to read the page gets
captured by a 356px box listing example cards.

Fix: horizontal strip with a right-edge fade and peek of the next card
(the baseline pattern), or `max-height: none` with groups collapsed to
a `<details>` per group / a select. If vertical scroll stays: visible
scrollbar, bottom fade gradient, and a minimum of two fully visible rows
so the clipping reads as intentional.

### 3. The sticky right pane is taller than the viewport

`.right-pane { position: sticky; top: 64px }` has no `max-height` and no
internal scroll. A verdict + rows + ledger + journal is ~1,400px, so the
pane pins its top to the viewport while its lower half (ledger, export,
journal — `1440-ledger.png` is only reachable mid-page-scroll) is
unreachable until the page is scrolled near the left column's end. The
"sticky evidence" idea silently becomes "results travel past you".

Fix: cap the pane (`max-height: calc(100vh - 84px); overflow-y: auto`)
with a visible scrollbar and a bottom fade, or drop `position: sticky`
entirely. Decide which: a catalogue record you scroll inside is fine; one
that scrolls past you while stuck is not.

### 4. Custody rail is an empty bar that says nothing

`1440-idle.png`: a full-width bordered bar under the hero, ~430px of
content in 860px of box, the rest empty dark surface. Dots are 9px hollow
circles, labels 11px uppercase `--text-muted`, connectors 34px hairlines.
Idle, running, and done states are nearly indistinguishable at a glance;
there are no numbers, no descriptions, no record number. It reads as a
placeholder progress graphic, not a custody chain — the signature
interaction of the whole concept is the least legible element on the page.

Two semantic errors compound it (`1440-verdict.png`): all four dots turn
**green** on a *failed* (red) verdict. Green is spent on "station
completed" while the brief reserves green for "migration succeeded"
facts, so a red verdict wearing four green dots contradicts itself.
And at ≤640px `.custody-rail { flex-wrap: wrap }` breaks the chain
mid-connector — dangling 14px links at row ends.

Fix: rebuild as a numbered record header inside the results pane —
`MW-0002 · 1 Schema ✓ → 2 Specimens ✓ → 3 Migration ✗ → 4 Verdict` —
with the final station inheriting the verdict tone (red/amber), state
words next to dots ("done"/"running…"), and on mobile a 2×2 grid with no
connectors. Move it out of the hero; that also fixes #1.

### 5. Mobile: results arrive with no context and no way back

`390-verdict.png` opens on a sliver of editor trapped under the sticky
topbar, then the Run bar, then the verdict. The SQL that produced this
verdict is a long scroll up past two editors and the library; there is no
sticky mini-verdict, no "back to SQL" anchor, and no indication of which
example/run is on screen. Single-column order (library → schema →
migration → run → results) means every result costs a full-page scroll
to audit against its inputs.

Fix: on ≤1024px, add a compact sticky result strip under the topbar
(chip + MW number + "↑ SQL" anchor to `#workspace`), and make the
verdict card link the snapshot line to each editor. Also hide/replace
the `Ctrl+↵` kbd hint on coarse pointers — in `390-verdict.png` it is a
meaningless bordered glyph taking ~70px of the primary button.

### 6. Header pulse trace renders as a stray underline

In every 1440 frame the 220×18 `PulseTrace` is a flat horizontal line
sitting between brand and nav (`1440-idle.png`, `1440-verdict.png`).
Idle ticks are `[0,0]` → a line on the baseline; cumulative `tested`
counts are monotonic, so even live it can only ever draw a rising ramp
that saturates the 18px height. It has no label, axis, or caption, and
it vanishes below 1100px entirely. It reads as a rendering bug (a rule
that escaped its container), most strongly against the brief's EKG
ambition in `catalog-direction.webp`.

Fix: delete it, or plot something non-monotonic (candidates/sec per
tick) with a 10px mono caption ("tested/s"). An unlabeled sparkline in
the topbar is decoration spending credibility.

---

## P1 — hierarchy and interaction clarity

### 7. Verdict serif: the one distinctive idea, undersized and out-shouted

`1440-verdict.png` / `1440-nobreak.png`: IBM Plex Serif at 20px inside a
tinted card. The chip above it ("BREAKS — VERIFIED", red outline pill)
is louder than the headline it labels, and the 13.5px grey summary below
is a five-line wall in which the load-bearing numbers ("2 valid
generated dataset(s) (4 attempted, 2 rejected…)") are buried mid-sentence
with no emphasis. Result: three competing voices — pill, serif, prose —
at similar weights. Compare the concept: verdict type at ~64px, chip
demoted to a record field. The build kept the serif but lost the nerve.

Fix: title 28–32px serif; chip becomes a right-aligned record field or
is dropped (the title already says it); set the three key numbers in
the summary as `<strong>` mono. In `390-verdict.png` the same title
wraps well — the type scale is the problem, not the wrap.

### 8. Taxonomy panel spends prime real estate teaching vocabulary instead of running the tool

`1440-idle.png` right column: three chip+definition rows and a hint,
framed identically to a real results panel. Before any run, the most
prominent element in the workspace explains words the user has not yet
needed; it also duplicates the "How it works / Limits" prose below.
After a run it vanishes entirely — the legend disappears exactly when
the user might need to decode a "NO BREAK FOUND". Pre-run it should be
a quiet empty state ("No record yet — run an analysis"), and the
taxonomy belongs as a collapsible legend under the verdict.

Also note the naming drift: verdict chip says **NO BREAK FOUND**
(`1440-nobreak.png`), journal chip for the same outcome says
**NO COUNTEREXAMPLE** (`1440-ledger.png`, from
`outcome.toUpperCase()`), and normal found-verdicts shorten to
**VERIFIED** in the journal vs **BREAKS — VERIFIED** in the verdict.
Pick one label per outcome everywhere, via one shared map.

### 9. Journal reads as a static log, not a control

`1440-ledger.png`: rows are `MW-0002 ‹name› ‹chip› ‹time›` ending flush
against 16px panel padding. There is no hover affordance visible in the
still (no chevron, no "Restore"), no active-row state showing which
record is currently displayed, and rows are full-width `<button>`s whose
button-ness is invisible until hover. Chip widths vary
(VERIFIED vs NO COUNTEREXAMPLE), so the eye has to re-find the time
column per row. And the journal sits below ledger + export in the
(sticky, over-tall) right pane — the catalogue thesis object is the
last thing on the page. In `1440-verdict.png` it is below the fold
entirely.

Fix: `Restore ↗` label on hover + a persistent active marker
(left border + "showing" tag), fixed-width outcome column, and move
the journal above the ledger (records list first, then the selected
record's ledger) or into a tab: *Record / Journal*.

### 10. Everything is a card; nothing is a record

Hero custody bar, taxonomy, verdict, baseline pair, error block, rows
table, stats grid, journal — identical `--border`, 6px radius,
surfaces `#15181b/#101314/#1c2024`. Nested: verdict card inside results
panel inside sticky pane; ev-cards inside the panel under a tinted
verdict. The concept's identity was *shared hairline rules on one
sheet* (catalogue page); the build is boxes in boxes, which is the
generic AI-dashboard look: dark grey, hairlines, pill chips, mono
micro-labels ("VERDICT TAXONOMY", "SEARCH LEDGER", "BASELINE: …"),
rounded corners everywhere. Density is also flat — 12–18px padding
uniformly — so the verdict (which should dominate) has the same visual
temperature as the stats grid (which should recede).

Fix: one outer sheet per column (single border, internal hairline
dividers, no radius on inner blocks), reserve tinted fill for the
verdict only, and let the stats grid be borderless rows. Band the
density: verdict 20px padding, everything else 12px.

### 11. Search ledger duplicates the summary, then contradicts its order

`1440-nobreak.png`: summary sentence says "15 valid generated
dataset(s) (16 attempted, 1 rejected…)"; the stats grid immediately
below restates the same four numbers as GENERATED / ATTEMPTED /
REJECTED BY SCHEMA / MIGRATION FAILURES. Same facts, second telling,
different order, 10px uppercase labels. In `1440-ledger.png` the grid
is the *only* place FINAL VERIFICATION appears — a copy of the
verification claim deserves prose, not a stat cell. Either the summary
carries the numbers and the grid drops them (keep only
not-in-summary cells), or vice versa.

Fix: stats grid shows only delta facts (minimization attempts, final
verification, hints count); numbers in the verdict summary get
`<strong>` styling (see #7) and leave the grid.

### 12. Example cards: ragged heights, weak selection, buried punchline

`1440-idle.png`: card names wrap inconsistently ("ADD COLUMN … NOT
NULL" two lines, "SET NOT NULL" two lines, others one), so row
baselines drift and the grid looks hand-placed. Category text is 12px
`--text-muted` on `#15181b` — below comfortable contrast for the only
explanatory text on the card. The active card is a 1px `--accent`
border with no other change; at a glance it does not read as *selected*
(and `role="listbox"/"option"` semantics are invisible anyway).
Below the scroll box, the `example-teaches` line wraps the expected
outcome into a blue mono run-in ("Expected when run:
unique-violation (SQLSTATE 23505)") — this expectation is the best
reason to press Run and it is styled as fine print after a paragraph.

Fix: fixed card height / min-height with name clamped; active card
gets a filled left tick + `✓ loaded` tag; category bumped to
`--text-secondary`; expected outcome as its own line with a leading
`→ expects:` label, above-fold inside the library section, not after
the scroll box.

### 13. Editor chrome is unfinished-looking

`1440-idle.png` / `1440-verdict.png`: no filename tab, no dialect
label, no expand/copy affordances (the workstation concept had
`SQL (PostgreSQL)` + copy/expand icons). Pane heads carry the only
chrome: 28px-tall "Import .sql" label-buttons and a "Reset" that
*disappears* when SQL becomes custom — a control that vanishes and
shifts its sibling left is the kind of thing users notice as jank.
Step numbers "1 / 2" on editors with no number on the library (step 0)
or the results pane break the implied sequence the rail also tries to
tell.

Fix: label each editor `schema.sql — PostgreSQL` in a tab strip;
keep Reset always rendered (disabled when pristine); either number
all four stages (Examples 0 is fine to leave unnumbered only if
editors drop numbers too).

### 14. Export row: primary action indistinguishable from secondary

`1440-ledger.png`: "Export fixture" heading left, "Download .sql" and
"Copy SQL" as two identical dark outline mini-buttons right. The one
action that turns this demo into a fixture in someone's repo is styled
like a pane-head utility. No icons, no size distinction.

Fix: Download = filled (the white treatment currently reserved for
Run), Copy = outline. Both ≥36px tall for a primary-adjacent action.

---

## P2 — polish that still reads as prototype

### 15. Brand mark is generic; catalogue identity never arrives

The eye-in-rounded-square mark is the standard "show password" glyph;
`Migration**Witness**` at 15px does the rest. Nowhere in any frame does
an `MW-####` appear large — the catalogue number exists only as 11.5px
mono in the verdict snapshot line and inside journal rows. The concept
led with "MW-0042" at poster size. If the thesis is a catalogue of
records, the record number *is* the brand; promote it into the verdict
card header (`MW-0002` mono, right-aligned, 13px+) and drop the unused
`run-2` internal id from the snapshot line (visible in both verdict
frames: "· budget 48 · run-2").

### 16. Hero red second clause reads as an error state

`1440-idle.png`: "before your customers do." in `--fail` red at 36px
bold. Half the headline in alert-red makes the *landing* feel broken
and spends the one color the brief reserves for verified failure.
Fix: keep the red for verdicts only; set the second clause in primary
text with the brief's underline rule, or move red to a small
`23505`-style detail. (Baseline had the same treatment — carried
over, not introduced; still wrong.)

### 17. Topbar: three competing systems, nav vanishes without trace

Brand + unlabeled trace (#6) + five nav links + mono engine version.
At ≤1100px the trace disappears; at ≤640px nav and engine note both
disappear, leaving brand alone in `390-top.png` with no menu —
"How it works / Limits & privacy" content becomes unreachable except
by scrolling. Fix: keep at least "How it works" as a footer-anchored
link in the mobile bar, or accept a two-item overflow. And the engine
version (`engine 2.0.0`) sitting at the far right at 12px muted is
detail for nobody — move it to the footer.

### 18. Disclosure, inputs, and status text don't signal affordance

- "Search settings" (`<details>`): no chevron, summary styled as a
  peer button to Run; open state differs only by border color. On
  `390-verdict.png` it competes with Run at equal visual weight.
  Add `▸/▾` and demote it (text link style, not a button box).
- Seed input is 84px mono — fine — but budget/deadline selects only
  appear inside the closed disclosure; the run's reproducibility
  parameters are invisible at the moment of pressing Run. Surface
  "48 candidates · seed 42" as read-only mono text beside Run, with
  the disclosure to change them.
- Run status line (mono, `--text-muted`, 12px) carries safety-critical
  reassurance ("results stay bound to their run snapshot") at the
  lowest contrast tier on the page. It is the trust copy; it should
  not be the faintest text present.

### 19. Rows table on narrow screens

`1440-verdict.png` is readable, but `created_at` timestamps wrap
mid-value. Under 640px the table (idx, table, email, full_name,
created_at) scrolls horizontally with `white-space: nowrap` headers
and no cue; the `NULL` cell — the entire point — can be off-screen.
Fix: on mobile, drop `created_at` into the expandable detail (the
`cell-expand` pattern already exists) and keep table/email/FULL_NAME
visible; add a right-edge fade on the scroll container.

### 20. Docs/footer never make it into the round-2 frames

Below-workspace sections ("How the search works", limits) are
unphotographed in round 2, but the CSS (`docs-cols` 3→1 at 1024px,
`how-steps` 820px measure) suggests long grey prose walls directly
under the workspace. Given the taxonomy already teaches the vocabulary
in the right pane (#8), the docs should shrink to the honest-limits
list only. Worth one screenshot pass before calling this tier done.

---

## Against the brief, item by item

| Brief promise | Rendered reality |
|---|---|
| "Catalogue of evidence records, not a dashboard" | Dashboard: nested tinted cards, pill chips (#10) |
| "Primary action directly under editors, never hidden" | Below the 900px fold (#1) |
| "Custody chain visible while it happens" | Empty hero bar; indistinguishable states; green-on-failure (#4) |
| "Red reserved for verified failure" | Hero headline half red (#16); green spent on rail dots (#4) |
| "Serif for the finding headline" | Present but undersized and out-shouted by its chip (#7) |
| Concept: MW number as identity | 11.5px snapshot text; `run-2` leaks instead (#15) |
| "Flat, no gradients, hairline rules" | True — and the one promise fully kept |

**Bottom line:** the proof (verdict + rows + error) is finished-grade.
The frame around it is not: primary action placement, two scroll traps
(nested library, over-tall sticky pane), an illegible signature rail,
and a journal/export tier with no affordances. Fix P0 #1–#6 and this
reads as a developer product; as rendered, it reads as a strong demo
one redesign pass away from the catalogue the brief describes.
