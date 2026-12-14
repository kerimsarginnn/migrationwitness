# Design review — round 3 (entry + evidence-first)

Scope: `docs/round3-r1/{1440-entry,1440-verdict,1440-diagnostics,1920-entry,390-top}.png`
compared against round-2 `docs/round2-r3/1440-idle.png`, `src/App.tsx` (entry
section), `src/index.css` (round-3 rules, lines 470–568),
`src/components/Results.tsx` (done-state order), and the acceptance budgets in
`docs/release-design.md` §1.3 / §3 / §4 / §6.

Evidence limits: the verdict and diagnostics captures are scrolled crops, so
"visible without scroll" is judged from the 1440-entry done-state frame plus
DOM order, not from those two crops alone. Mobile evidence is the `390-top`
frame only — no mobile done-state capture was provided, so mobile results
claims below are code-based and marked as such. The favicon is not visible in
any capture and is not judged. Pixel figures estimated from the captures
should be re-confirmed with the scripted `getBoundingClientRect()` check that
§6 requires.

## Verdict in one paragraph

Round 3 fixes the round-2 comprehension problem: a first-time visitor now
understands the product in 10 seconds (headline + one concrete 01→02→03
preview instead of an abstract taxonomy panel). It does **not** fix the
round-2 entry-cost problem — the entry strip is taller than the hero it
replaced, both §6 pixel budgets for the workspace fail at 1440×900, and the
workspace run bar is below the fold. The evidence hierarchy
(verdict → sequence → records → error) is present in the DOM and mostly
visible, but it is preceded by a duplicated custody rail and followed by two
prose blocks that push the actual deliverable (reproduction SQL + export)
below the fold. Three defects should block a public beta: the entry CTA
silently discards the user's SQL (D2), the §6 entry budgets fail (D1), and
non-counterexample exports are buried inside closed diagnostics (D7).

## What improved over round 2

- **Idle panel**: round 2 showed a "VERDICT TAXONOMY" explainer for verdicts
  the user had not earned yet. Round 3 replaces that screen time (in the
  entry capture) with a labelled illustrative preview — the right trade.
- **Sequence readability**: the 3-card evidence sequence
  (Baseline → Generated records → Migration with data) is clearer than
  round 2's two-card empty-vs pair; each card carries its own state word.
- **Logomark**: the eye-in-a-square (surveillance cliché, blob at 16px) is
  gone. The two record stacks + red middle-right cell are at least drawn
  from the product's own story (§2.1).
- **Diagnostics demotion exists**: ledger/hints/meta sit in a closed
  `<details>` in the done state, as §3.2.7 requires.

## Measurements vs §1.3 / §6 budgets (1440×900, from capture)

| Measurement | §6 budget | Round 3 (approx.) | Round 2 (approx.) |
| --- | --- | --- | --- |
| `#workspace` top | ≤ 230px | ~340px | ~335px |
| First `.editor-box` top | ≤ 380px | ~520px | ~475px |
| First editor bottom | ≤ 570px | ~680px | ~585px |
| Second editor bottom | in first viewport (≤ ~780px for run-bar top) | ~915px — below fold | ~755px |
| Workspace run bar | top visible in first viewport | **not visible** | not visible |

The entry strip itself measures ~270px against the §1.3 cap of 168px. Root
causes in code, all deviations from the §1.2 contract: `.entry` uses
`padding:24px 0 20px` (spec: 12px top), the H1 is `clamp(26px,2.6vw,32px)`
serif at line-height 1.15 (spec: 25/30 sans), the sub is 15px/1.55 capped at
520px wide so it wraps to 3 lines (spec: 13.5/19 capped 720px, 2 lines), the
CTA row is 44px, and the illustrative preview is a full 3-step card instead
of the §1.4 miniature (~150px). At 1920×1080 nothing improves in absolute
terms — `main` caps at 1440px, so the same ~340px top offset and the same
editor positions recur, with ~240px of dead margin on each side.

## Defects

Severity: **Blocker** = must fix before public beta · **Major** = fix before
1.0, beta only with explicit waiver · **Minor** = fast follow ·
**Polish** = cosmetic.

### D1 — Entry cost: budgets fail, run bar below the fold — Blocker

- **What the user sees**: at 1440×900 the first editor starts halfway down
  the viewport; the second editor and the workspace "Run analysis" button
  (plus Search settings) are entirely below the fold. To return a verdict
  the user must use the topbar pill or the hero button — the actual
  workspace controls are off-screen. This is a regression against round 2,
  not an improvement: the preview card replaced the taxonomy panel but the
  strip grew taller than the hero it replaced.
- **Fix**: implement §1.2 as written — H1 25/30 sans, sub 13.5/19 at
  `max-width:720px` (2 lines), strip padding 12px, CTA row 32–40px, preview
  as the §1.4 compact card. Then verify with the §6 scripted rect check
  (workspace top ≤230, first editor top ≤380/bottom ≤570) at 1440×900 before
  calling round 3 done. If the 01–03 preview is kept, cap its height and
  let the left column set the strip height.

### D2 — Entry CTA silently resets the user's SQL to the demo example — Blocker

- **What the user sees**: "Run the live demonstration" always calls
  `selectExample(EXAMPLES[0])` and runs that, discarding any schema/migration
  the user has already edited or imported — no confirmation, no undo. The
  label also never switches to "Run analysis" after the first run, so the
  button keeps promising a demo of inputs it is about to overwrite. Three
  different labels for one action compete at the top of the page: topbar
  "Run analysis", hero "Run the live demonstration", preview teaser
  "RUN IT LIVE BELOW ↓" (which points down, away from the hero button it
  sits beside).
- **Fix**: before the first run only, run the loaded example without
  touching editor state; after any edit or run, the button runs the current
  editors and reads "Run analysis" (§1.5). If a true demo reset is wanted,
  confirm it ("Replace your SQL with the demo?"). Pick one label per state
  and delete the preview teaser or repoint it at the workspace.

### D3 — Brand distinction: logomark story is illegible at 26px; headline spends the brand red — Major

- **What the user sees**: at header size the new mark reads as "≡ ≡" — two
  identical hamburger stacks with one red cell, like a notification badge.
  The transition arrow that carries the whole concept (§2.1) is a ~2px gap
  between the stacks and is not discernible in any capture; without it, the
  mark says "list", not "record → contradiction". Separately, the H1's
  second clause "before your customers do." is set in `--fail` red, so red
  appears on screen before any verified break exists — diluting the
  §5.3 rule that red means verified break, and the mark's red cell now
  competes with the headline's.
- **Fix**: redraw the arrowhead larger (or drop the arrow and own the
  two-stacks-plus-red-cell read), and test at 26px and on the favicon sizes
  per §2.4. Set the H1 accent in `--text-primary` (or keep red only in the
  preview's step 03 / verdict chip, where a failure is actually claimed).

### D4 — Evidence hierarchy: custody rail duplicates the sequence and precedes the verdict — Major

- **What the user sees**: the done panel opens with the custody rail
  (SCHEMA · SPECIMENS · MIGRATION · VERDICT), then the verdict, then the
  evidence sequence saying the same three steps again in different
  vocabulary (Baseline · Generated records · Migration with data). Two
  progress metaphors stacked before the records cost ~70px and make the
  error block land at the very bottom edge of a 900px viewport — in the
  1440-entry frame the ERROR block is visible but its explanation is not.
  §3.2 order (verdict first, sequence as its provenance) is violated: the
  rail is rendered before the verdict in `Results.tsx`.
- **Fix**: remove the custody rail from the done state (keep it for
  idle/running), or remove the evidence-seq cards and keep the rail as the
  single sequence. One sequence, after the verdict, per §3.2.3.

### D5 — Explanation prose repeats the error and pushes export below the fold — Major

- **What the user sees**: after the error block, two paragraphs restate it
  ("…Key (lower(email))=(ali@example.com) is duplicated" appears in the
  DETAIL line, again in the explanation, and again in "What the generator
  attempted…"). Only then does the export surface appear. The deliverable a
  developer came for — reproduction SQL and its download — requires scroll
  past redundant prose, and the SQL `<pre>` itself is height-clipped with a
  half-cut line visible at its bottom edge and no visible scrollbar
  (diagnostics capture): it reads as broken/unfinished.
- **Fix**: one explanation paragraph maximum, without repeating the DETAIL
  line verbatim; move "what the generator attempted" into diagnostics.
  Put the single export row (§3.2.6) immediately after the error. Give the
  repro `<pre>` either full height for the fixture (~30 lines is fine) or
  an explicit expand control + visible scroll affordance.

### D6 — Diagnostics summary has no disclosure affordance — Minor

- **What the user sees**: "SEARCH LEDGER & DIAGNOSTICS" is a bordered strip
  with the native marker hidden by CSS and no chevron/+/hint replacing it.
  It looks like a section heading over an empty box, not a control. (The
  example library summary avoids this trap with its "· browse" hint; the
  diagnostics summary has none.) Click target also looks under 44px,
  against §3.2.7.
- **Fix**: add a `+`/`›` indicator that rotates on `[open]`, a trailing
  muted hint ("counts, hints, metadata"), and `min-height:44px` on the
  summary row.

### D7 — Export surface is duplicated for CE and buried for non-CE — Blocker

- **What the user sees**: on a counterexample run, JSON/Markdown buttons sit
  in the repro head labelled "JSON" / "Markdown report", ahead of the SQL
  they export. On a no-break/inconclusive run there is no visible export at
  all in the capture-level layout — the only JSON/Markdown buttons are
  inside the closed diagnostics `<details>` (`.export-row` rendered within
  it for `!ce`). A user who got "no break found" must open a control that
  doesn't look clickable (D6) to export the result that proves the search
  happened. §6 requires exactly one JSON and one Markdown button, always
  visible after the error.
- **Fix**: one export row component, rendered for every done outcome,
  placed per §3.2.6 (after error, before diagnostics), consistently
  labelled "Download JSON" / "Download Markdown". Delete the repro-head
  copies and the in-details `.export-row`.

### D8 — Fresh-DB verification state is buried in diagnostics — Major

- **What the user sees**: the formal `Fresh-DB verification: passed` field
  is a stat inside the closed diagnostics grid. The verdict block does say
  "Reproduced independently in two fresh PostgreSQL databases" in prose, so
  the fact is not wholly hidden — but §3.2.2/§3.4 require it in the verdict
  snapshot line, precisely so a reader with diagnostics closed can trust
  the chip. In the capture the snapshot line ends at "run-1" with no
  verification state.
- **Fix**: append `· fresh-DB verification passed/failed` to
  `.verdict-snapshot` whenever performed; keep the stat in diagnostics as
  the ledger copy.

### D9 — Mobile workflow: subnav is static, no sticky run bar per §4 — Major

- **What the user sees** (390-top): hero and preview stack correctly and the
  preview code wraps well — that part works. But the Inputs/Results/Examples
  subnav sits *below* the preview card as three large buttons; it is not
  sticky under the topbar (§4.3), so after scrolling to the editors there is
  no section nav. There is no §4.2 fixed bottom run bar; the run action
  while editing relies on the ≤1023px sticky in-flow `.run-bar`
  (index.css) plus the hero button at the top — acceptable, but it is not
  the specified ≤640 behaviour, and at ≤640 the in-flow run button is not
  hidden/deduplicated as §4.2 requires. `#results` exists (on `.right-pane`
  in App.tsx) but has no `scroll-margin-top`, so anchored jumps land with
  the panel top under the sticky topbar. (Code-based; no mobile done-state
  capture supplied — the stacked `.evidence-seq` ≤640 rule and its rotated
  arrow could not be visually verified.)
- **Fix**: make `.mobile-subnav` sticky (`top:52px`, 44px, per §4.3) or
  move it directly under the topbar; add the §4.2 fixed `.mobile-runbar`
  ≤640 with status text and hide the duplicate in-flow/topbar buttons
  there; add `scroll-margin-top` (108px per §4.3, or 64px if the subnav
  stays static) to `#workspace` and `#results`. Capture a mobile done-state
  frame for the next round.

### D10 — Typography: serif is spent twice, micro-labels at the legibility floor — Minor

- **What the user sees**: the H1 is IBM Plex Serif (the §5.2.3 plan reserved
  serif for the verdict title, keeping the wordmark and headline sans). With
  serif in both places the verdict title loses its "finding headline"
  distinction, and the page reads editorial-newspaper rather than
  evidence-catalogue — round 2's idle panel had the same tension, round 3
  widens it. Meanwhile the catalogue layer runs on 10.5–11px uppercase
  muted labels (custody details, evidence micro-labels, "14 cases · browse",
  journal meta); colours pass §5.1 contrast on paper, but at 10.5px in the
  captures several labels are effectively unreadable at arm's length.
- **Fix**: H1 back to Inter per §1.2/§5.2.3 (serif stays verdict-only).
  Raise micro-labels to ≥11.5px or drop the separate custody-detail line
  (see D4); don't add labels dimmer or smaller than `--text-muted` 11px.

### D11 — AI-slop tells and unfinished-looking components — Minor (cluster)

- **Illustrative preview duplicates the real result on the same screen**:
  in the 1440-entry frame the preview's 01–03 story and the actual verdict
  + sequence + records + error tell the identical story twice (same SQL,
  same emails, same SQLSTATE). The preview earns its place only before the
  first run; after a run it is pure repetition. *Fix*: collapse or replace
  the preview with the run journal/summary once `status==='done'`, or keep
  the preview but shorten the done panel's repeated framing (D4/D5).
- **Editor boxes are 75% empty black**: 2–4 lines of SQL in a 178px box
  (200px mobile) reads as unfinished on desktop. *Fix*: shrink editors to
  content height with a sane cap, or accept per spec — but then the empty
  area should not also be where the run bar falls off-screen (D1).
- **Error head wraps awkwardly**: "Copy error" breaks onto two lines and
  SQLSTATE 23505 wraps under its label in the 1440 verdict frame. *Fix*:
  `flex-wrap` already exists on the head; give `.error-meta` `flex:none` +
  `white-space:nowrap` (partly done in round-3 CSS) and stop the mini-btn
  text wrapping.
- **Journal rows look like static text**: MW-0001 · Case-insensitive email ·
  VERIFIED · 3.1s has no clickable affordance (hover-only background).
  *Fix*: trailing `↩ restore` hint or chevron, consistent with D6.
- **Green inflation**: "2 valid records" is green in the sequence, adding a
  second green beside the baseline's — two greens before the red verdict
  weaken the one-red-finding read (§5.3). *Fix*: middle sequence card in
  neutral `--text-secondary`; green stays reserved for "migration passed"
  facts.
- **Code line bands**: every editor line carries a full-width band behind
  it, making the SQL look permanently selected/striped. If this is the
  active-line decoration it is too strong at rest. *Fix*: soften to
  active-line-only or remove.

### D12 — Density and hierarchy, overall — Minor

The done-state right column is well-ordered at the top (verdict → sequence
→ records → error all touch the first viewport at 1440×900 in the entry
frame) but achieves this by accident of alignment: the column starts at
~340px and the error block ends at ~880px. Any addition above it (stale
banner, D4's rail) or a shorter viewport (1440×800 laptops) pushes the
error — a §3.4 never-demote item — below the fold. Density inside the
records table and error block is fine; density in the entry strip is not
(§ D1): ~270px to say what §1.2 budgets at 165px, while the workspace it
introduces is starved. Fix the strip first; the evidence column then has
~110px more headroom and D5's prose cut frees the rest.

## §6 acceptance audit

| §6 check | Result |
| --- | --- |
| 1440×900 rect budgets (workspace ≤230, editor ≤380/≤570) | **Fail** — D1 (~340 / ~520 / ~680 measured) |
| Preview shows only real rows, no invented counts, labelled not-your-run | Pass in substance (01–03, no counts, "EXAMPLE — ILLUSTRATIVE PREVIEW" visible text); height exceeds §1.3 |
| "Run live demo" runs loaded example, lands on workspace; label switches after first run | **Fail** — D2 (always resets to EXAMPLES[0], label never switches) |
| Favicon legible 16/32px; header mark 26px, no container square | Mark: no container square ✓, arrow illegible at 26px (D3). Favicon: not in evidence |
| Done order verdict→sequence→records→error→export→diagnostics(closed); exactly one JSON/MD | **Fail** — rail precedes verdict (D4); CE export in repro head, non-CE export inside diagnostics (D7); diagnostics closed ✓ |
| Fresh-DB state visible with diagnostics closed | Partial — prose in summary ✓, snapshot/stat buried (D8) |
| Keyboard: native summaries operable; no duplicated visible run buttons ≤640px; focus rings | Native details ✓; ≤640 dedup not implemented (D9); affordance missing (D6) |
| 390×844: bottom run bar, anchors clear of sticky stack, post-run scroll to `#results` | **Fail/partial** — no §4.2 bar, subnav static, no scroll-margin (D9) |
| Contrast ≥4.5:1, no dimmer than floor | Pass on token values (§5.1); size floor issue is D10, not contrast |
| Reduced motion unchanged | No new animation observed in code — pass |

Also unimplemented from §3.3: the idle verdict taxonomy is still rendered
inline (not moved into a closed diagnostics details), so the round-2 idle
panel height survives unchanged in the idle state.

## Would the strongest defects block a public beta?

Yes — three of them:

1. **D2 — entry CTA silently overwrites the user's SQL.** A beta whose
   primary button can destroy pasted/imported input without warning breaks
   trust in the one promise on the page ("your SQL never leaves this tab"
   says nothing about it being replaced). Fix before beta.
2. **D1 — §6 entry budgets fail; workspace run bar below the fold at
   1440×900.** The round's stated purpose was entry cost; shipping it
   taller than round 2, with the second editor off-screen, means the beta
   ships the regression the round existed to remove. The §1.2 values are
   already specified — this is an implementation gap, not a design
   question. Fix before beta.
3. **D7 — non-counterexample exports hidden inside closed diagnostics**
   (with D6 making that control undiscoverable). Half the verdict outcomes
   produce a result the user cannot export without guessing at an
   unlabelled strip. Fix before beta.

D4, D5, D8, D9 are 1.0 blockers (wrong hierarchy/duplication, deliverable
below the fold, trust fact buried, mobile run action not per spec) but a
public beta could run with them if D1/D2/D7 land and the waivers are
explicit. D3, D10, D11, D12 are fast-follow.
