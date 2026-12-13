# Round-3 release design — MigrationWitness 1.0

Status: implementable spec. No further design decisions should be needed.
Scope: entry composition, logomark/wordmark/favicon, evidence-first results
hierarchy, mobile sequential workflow, brand tokens. Engine, examples data,
and copy (other than the exact strings specified here) do not change.

Inputs inspected: `src/App.tsx` (hero, workspace, `WitnessMark`, journal),
`src/index.css` (tokens, hero, editor/run/results sizing, ≤1024/≤640 rules),
`src/components/Results.tsx` (done/running/idle render order, exports),
`src/examples.ts` (default example `lower-unique`), `public/favicon.svg`,
`index.html`, `docs/surface-brief.md`, and round-2 concepts
`docs/concepts/{catalog,workstation,editorial}-direction.webp`.

Round-3 concepts generated this round (viewed before writing this spec):

| File | Borrowed | Explicitly rejected |
| --- | --- | --- |
| `docs/concepts/round3-entry-desktop.webp` | Side-by-side strip: headline left, small read-only preview card right, workspace immediately below | Teal/green accent, RUN button styling, fake nav (Datasets/Runs/History), invented numbers (violation rate, row counts), BEFORE/AFTER editor labels (product language is schema/migration) |
| `docs/concepts/round3-mobile.webp` | Inputs/Results segmented nav under topbar; editor fills middle; sticky bottom run bar | Blue primary button (brand CTA is off-white), fake "Ln 12, Col 40" editor status bar, second Run button in topbar on mobile (one run action only, §4) |
| `docs/concepts/round3-logomark.webp` | The mark itself: two 3-row record stacks, transition arrow out of the middle row, middle-right record filled red = the contradiction | Chunky arrowhead proportions and stroke weights (redrawn on the grid in §2); hollow bars at favicon size (solid variant required, §2) |

Round-2 concepts remain rejected for the reasons in `surface-brief.md`
(catalogue/workstation/editorial carried fake sign-in, fake workspace
chrome, and invented counts). This round keeps round-2's thesis — the
interface is a catalogue of evidence records — and fixes its entry cost.

---

## 1. Entry composition: compact Discover strip

### 1.1 Problem (measured from current code)

Current vertical cost before the first editor at 1440×900:

- Topbar: `padding:10px` + 32px run button + 1px border ≈ **53px**.
- Hero: `28px` top padding + H1 (`clamp(26px,3vw,36px)`, ≈42px line) +
  `12px` + sub (3 lines × 24px at `max-width:720px`) + `18px` + `18px`
  bottom padding ≈ **190px of copy saying what the workspace then shows**.
- Then the (closed) example library summary (44px), the `example-teaches`
  paragraph (~2 lines), and pane-heads — so the first SQL editor starts
  ≈380px down and its box is only partially in the first viewport.

The hero is deleted, not shrunk. Its one job — say what this is, prove it
is real, offer one action — moves into a 2-column strip ≤168px tall whose
right column is a labelled, read-only preview of a real result shape.

### 1.2 Layout (desktop ≥1025px)

Replace `<section className="hero">` in `src/App.tsx` with:

```tsx
<section className="discover" aria-label="Introduction">
  <div className="discover-main">
    <h1>Find the data that breaks your migration{' '}
      <span className="hero-accent">before your customers do.</span>
    </h1>
    <p className="discover-sub">MigrationWitness generates records that pass
      your current schema, executes your migration against them in real
      PostgreSQL — in this tab — and re-verifies any break in a fresh
      database.</p>
    <div className="discover-actions">
      {/* state-dependent, §1.4 */}
      <a className="discover-own" href="#workspace">Use your own SQL ↓</a>
      <span className="discover-note mono">Live PostgreSQL in your browser ·
        SQL never leaves this tab · Ctrl+↵ to run</span>
    </div>
  </div>
  <aside className="discover-preview" aria-label="Illustrative example result — not your run">
    …
  </aside>
</section>
```

CSS contract (all values final):

```css
.discover {
  display: grid; grid-template-columns: minmax(0, 7fr) minmax(360px, 5fr);
  gap: 24px 40px; align-items: start;
  padding: 14px 0; border-bottom: 1px solid var(--border);
  margin-bottom: 14px;
}
.discover h1 {
  font-size: 25px; line-height: 30px; letter-spacing: -0.022em;
  font-weight: 700; margin: 0; max-width: 780px;
}
.discover-sub {
  font-size: 13.5px; line-height: 19px; color: var(--text-secondary);
  margin: 8px 0 0; max-width: 720px;
}
.discover-actions { display: flex; align-items: center; gap: 16px; margin-top: 12px; flex-wrap: wrap; }
.discover-note { font-size: 11px; color: var(--text-muted); }
```

No eyebrow, no chips row (`.hero-chips` CSS is unused by current JSX —
delete it and `.hero` rules when this lands; delete nothing else).

### 1.3 Pixel budget at 1440×900 (acceptance measurement)

`main` is `max-width:1440px; padding:0 20px`, so content width = 1400px.
Left column = (1400−40)·7/12 ≈ 793px; preview ≥360px.

| Band | Budget | Cumulative (from viewport top) |
| --- | --- | --- |
| Topbar (`height:52px`, border-box, see §5) | 52 | 52 |
| Discover strip: `14` pad + H1 `60` (2 lines max at 25/30) + `8` + sub `38` (2 lines at 13.5/19) + `12` + action row `32` + `14` pad + `1` border | 179 → **cap 168** by allowing the sub to sit at 2 lines and H1 at 2 lines: 14+60+8+38+12+32+14+1 = 179; trim top pad to `12px` and action margin to `10px` → **165** | ≤217 |
| Workspace `margin-top` (was 0; strip's `margin-bottom:14px` covers it) | 0 | ≤217 |
| Example library, closed: summary `44px` | 44 | ≤261 |
| `example-teaches`: 1–2 lines at 13/20 (`white-space` normal, no clamp) | ≤40 | ≤301 |
| Left-pane gap `14px` + editor pane-head `30px` (`min-height` via h2 line) | 44 | ≤345 |
| **First editor box top must be ≤ 380px** | | |
| Editor box height 178px (unchanged) → bottom | 178 | ≤558 |
| Gap 14 + pane-head 30 + second editor 178 → bottom | 222 | ≤780 |

Result: at 1440×900 both editors and the top of the run bar are in the
first viewport; previously the second editor was entirely below the fold.
Verification is a scripted `getBoundingClientRect()` check, not eyeballing:
workspace top ≤ 230, first `.editor-box` top ≤ 380, its bottom ≤ 570.

If the H1 wraps to 1 line (expected at ≥793px column), everything shifts
up 30px — budgets above are worst-case, so no re-check is needed either way.

### 1.4 The preview card (illustrative, never live)

Static markup, no state, no polling. Content is the default example
(`lower-unique` in `src/examples.ts`) rendered as a miniature result —
no invented counts, rates, or row ids (the round-3 desktop concept's
"0.18% / 1,102 rows" is exactly what this product must never print):

```tsx
<aside className="discover-preview" aria-label="Illustrative example result — not your run">
  <div className="dp-head mono">
    <span>Illustrative result</span>
    <span className="dp-notice">Example only — not your run</span>
  </div>
  <table className="dp-table mono">
    <thead><tr><th>users.email inserted</th><th>LOWER(email)</th><th>Old schema</th></tr></thead>
    <tbody>
      <tr><td>Ali@example.com</td><td>ali@example.com</td><td>accepted</td></tr>
      <tr><td>ali@example.com</td><td className="cell-null">ali@example.com</td><td className="cell-null">duplicate</td></tr>
    </tbody>
  </table>
  <p className="dp-foot">
    <span className="chip chip-fail">Breaks — verified (illustrative)</span>
    <span className="mono">SQLSTATE 23505 · unique_violation</span>
  </p>
</aside>
```

```css
.discover-preview {
  border: 1px solid var(--border); border-radius: var(--radius);
  background: var(--surface-1); padding: 10px 12px; margin: 0;
}
.dp-head { display:flex; justify-content:space-between; gap:12px;
  font-size:10.5px; letter-spacing:.07em; text-transform:uppercase;
  color: var(--text-secondary); margin-bottom:8px; }
.dp-notice { color: var(--text-muted); }
.dp-table { border-collapse:collapse; width:100%; font-size:12px; }
.dp-table th { text-align:left; color:var(--text-muted); font-weight:500;
  padding:4px 8px 4px 0; border-bottom:1px solid var(--border); white-space:nowrap; }
.dp-table td { padding:5px 8px 5px 0; color:var(--text-primary); white-space:nowrap; }
.dp-foot { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin:10px 0 0; }
.dp-foot .mono { font-size:11px; color:var(--text-muted); }
```

Only the duplicate cell gets `--fail` (existing `.cell-null`). The card is
`aria-label`led as not-your-run because its content duplicates result
vocabulary. It is **not** `aria-hidden`: a screen-reader user landing here
should hear that it is illustrative, once, from the label.

Height check: head 18 + table (header 24 + 2×25) + foot 24 + paddings 20 +
margins 18 ≈ **150px**, within the strip's left-column height (150px of
content + padding). The two columns therefore align; do not stretch the
aside (`align-items:start` on the grid).

Text wrapping guard: at exactly 360px preview width the three columns
(`Ali@example.com` etc., `nowrap`) need ≈340px — fits. Below that the
≤1024 layout (§1.5) takes over before overflow can occur.

### 1.5 Discover strip actions and responsive behaviour

Primary action mirrors the existing run state machine (one handler, three
surfaces: topbar button, workspace run-bar, strip button):

- `status !== 'running'`: `<button class="run-btn discover-run" onClick={run}>Run live demo<span class="kbd mono">Ctrl+↵</span></button>`
  (reuse `.run-btn` 40px styling; strip row height becomes 40, budget in
  §1.3 absorbs it via the 12px top-pad trim — worst-case cumulative 225,
  still satisfies every bound).
  Clicking scrolls `#workspace` into view **and** runs, in that order:
  `document.querySelector('#workspace')?.scrollIntoView()` then `run()`
  (the horizontal gap between strip button and editor is the point of the
  demo; running the pre-loaded default example on first click is the
  demo). If the user has already edited SQL, it runs *their* SQL — the
  button label stays "Run live demo" only before the first run; after any
  run (`status === 'done'` or journal non-empty) the label becomes
  "Run analysis" to avoid promising a demo of edited inputs.
- `status === 'running'`: `<button class="cancel-btn" onClick={cancel}>Cancel demo run</button>`.
- Secondary link "Use your own SQL ↓" → `#workspace`, never runs anything.
- `.discover-note` is the trust line; it replaces the deleted hero-chips.

Breakpoints:

- **≤1024px** (workspace single-column breakpoint): strip stacks —
  `grid-template-columns: 1fr`; preview below the main column, full width,
  `margin-top: 0`. H1 `clamp` restores: `font-size:24px; line-height:29px`.
- **≤640px**: strip padding `12px 0`; H1 22/26 (wraps to ≤3 lines, budget
  78); sub 13/18, ≤4 lines (72); action row: primary button full-width
  (`width:100%; justify-content:center; height:44px`), secondary link and
  note below it on their own wrapped line. Preview table keeps `nowrap`
  columns inside `.discover-preview { overflow-x: auto; }`. No height
  budget on mobile — the requirement is only that `#workspace` is one
  short scroll away and the bottom run bar (§4) is never hidden behind it.

---

## 2. Logomark, wordmark lockup, favicon

### 2.1 Concept: "the contradiction row"

Records / transition / contradiction, literally drawn:

- **Left stack** — three horizontal record bars: the dataset the current
  schema accepts.
- **Arrow** leaving the middle record: the migration as a transition.
- **Right stack** — the same three records after the migration; the
  middle record is filled `--fail` red: the one record that contradicts
  the migration. The red is the *only* brand-red anywhere in the identity.

This replaces the current eye-in-rounded-square (`WitnessMark`): an eye
says "surveillance" (wrong product, generic "witness" cliché), and at
16px it is a blob with a dot. The new mark has no container square, no
eye, no shield, no checkmark, no database cylinder.

### 2.2 Primary mark — precise geometry (display ≥24px)

Grid: `viewBox="0 0 32 32"`, unit-agnostic. All bars `height:4, rx:1.2`:

| Element | x | y | w | h | Style |
| --- | --- | --- | --- | --- | --- |
| Left records ×3 | 3 | 6, 14, 22 | 10 | 4 | fill none, stroke `currentColor`, width 2.2 |
| Right records (top, bottom) | 19 | 6, 22 | 10 | 4 | fill none, stroke `currentColor`, width 2.2 |
| Right middle record | 19 | 14 | 10 | 4 | fill `#FF6B5E`, stroke `#FF6B5E`, width 2.2 |
| Arrow shaft | M13.8,16 → H16.4 | — | — | — | stroke `currentColor`, width 2.2, `stroke-linecap="round"` |
| Arrow head | M15.9,13.9 L17.7,16 L15.9,18.1 | — | — | — | fill none, stroke `currentColor`, width 2.2, round caps/joins |

Optical notes that are part of the spec, not decoration: stroke 2.2
centred on each rect extends 1.1 out, so ink spans x 1.9–30.1, y 4.9–27.1
(≈4.9px clear margin inside the tile on every side — the mark's built-in
clearspace). Arrow axis y=16 is the centre of the middle row (14+2). The
arrow tip (17.7) stops 0.2px short of the right bar's ink edge (17.9) —
it points at the contradiction without touching it.

Verbatim inline SVG (replaces `WitnessMark` in `src/App.tsx`; 26×26 in the
topbar to match current header rhythm):

```tsx
<svg className="mark" width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
  <rect x="3" y="6" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2"/>
  <rect x="3" y="14" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2"/>
  <rect x="3" y="22" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2"/>
  <rect x="19" y="6" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2"/>
  <rect x="19" y="14" width="10" height="4" rx="1.2" fill="#FF6B5E" stroke="#FF6B5E" strokeWidth="2.2"/>
  <rect x="19" y="22" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2"/>
  <path d="M13.8 16H16.4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/>
  <path d="M15.9 13.9L17.7 16l-1.8 2.1" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
</svg>
```

Rendered at 26px the scale is 0.81, so effective stroke ≈1.8px against a
4px gap between bars — separable. At 32px+ (any future large use) it only
improves. Below 24px display size use the solid variant (§2.4), never this one.

Colours: `currentColor` inherits `--text-primary` from `.brand .mark`
(unchanged CSS). The red cell is hard-coded `#FF6B5E` (= `--fail`, §5) in
SVG because inline SVG in this codebase has no token channel; if `--fail`
ever changes, this hex changes with it — they are one token in two places.
The red cell must never take `currentColor`, and signature elements
(wordmark text, CTA) must never be red.

### 2.3 Wordmark lockup

Unchanged typography, new mark — the wordmark was already right:

- Lockup: mark (26px) + `gap:10px` + name, one flex row, baseline-aligned
  by the existing `.brand` rules (keep them).
- Name: Inter, 15px, `letter-spacing:-0.01em`, line-height 1.
  `Migration` at weight 500, `Witness` at weight 700 — existing markup
  `<span className="brand-name">Migration<strong>Witness</strong></span>`
  does not change.
- Colour: `--text-primary` throughout. No red, no serif, no tracking-out.
- Clearspace: minimum 8px on all four sides of the lockup (one bar-gap);
  the topbar's existing 20px padding satisfies this — do not add rules.
- Minimum lockup width ≈168px (26 + 10 + ~132 text). Below a 168px-wide
  slot, drop the wordmark and show the solid mark alone at 26px (applies
  to the ≤640 topbar only if a future element competes for the row;
  today the wordmark fits at 360px: 26+10+132+Run button ≈300px — keep it).
- Footer: no lockup repeat (current mono sentence stays). One brand
  surface in the header is enough.

### 2.4 Favicon and small-size variant (solid)

Hollow 2.2-stroke bars die at 16px (hole closes up, three rows merge).
Favicon is a **solid redraw**, same grid and proportions, bars filled:

- Bars: left x=2.5, right x=19.5, w=10.5, h=4.6, rx=1.4, y=5.2, 13.7, 22.2.
  (Slightly taller bars and 3.9px gaps: at 16px display, scale 0.5, bars
  render ≈2.3px tall with ≈2px gaps — still three separable rows.)
- All bars fill `#E6E9EC` except right-middle, fill `#FF6B5E`.
- Arrow: shaft `M13.6 16H16.2`, head `M15.8 13.7L18 16l-2.2 2.3`,
  stroke `#E6E9EC`, width 3, round caps/joins.
- Background: opaque `#0E1113` full-bleed rect (favicons sit on arbitrary
  browser chrome; transparency would let the red cell float on white tab
  strips). No rounding on the background — the OS/browser masks it.

Verbatim `public/favicon.svg` (replaces the eye file; `index.html` link
and `rel="icon" type="image/svg+xml"` unchanged):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" fill="#0E1113"/>
  <rect x="2.5" y="5.2" width="10.5" height="4.6" rx="1.4" fill="#E6E9EC"/>
  <rect x="2.5" y="13.7" width="10.5" height="4.6" rx="1.4" fill="#E6E9EC"/>
  <rect x="2.5" y="22.2" width="10.5" height="4.6" rx="1.4" fill="#E6E9EC"/>
  <rect x="19.5" y="5.2" width="10.5" height="4.6" rx="1.4" fill="#E6E9EC"/>
  <rect x="19.5" y="13.7" width="10.5" height="4.6" rx="1.4" fill="#FF6B5E"/>
  <rect x="19.5" y="22.2" width="10.5" height="4.6" rx="1.4" fill="#E6E9EC"/>
  <path d="M13.6 16H16.2" stroke="#E6E9EC" stroke-width="3" stroke-linecap="round"/>
  <path d="M15.8 13.7L18 16l-2.2 2.3" stroke="#E6E9EC" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
</svg>
```

Use the solid variant anywhere the mark renders <24px (favicon, 16px
inline uses). Acceptance: render at 16×16 and 32×32 — three rows and the
red cell must each be distinguishable; if the red cell is the only thing
visible at 16px, that is *passing*, not a failure (it is the brand at
favicon size).

Don'ts: do not recolor the middle-right cell to `--accent`/`--pass` for
"positive" contexts (the mark is a product mark, not a status indicator);
do not add a container tile behind the primary mark; do not stretch,
rotate, or drop the arrow; do not set the mark in serif.

---

## 3. Evidence-first results hierarchy

### 3.1 Rule

Order is fixed for the done state, most-decision-relevant first:

**verdict → sequence → records → error → export**, with everything
diagnostic demoted into a closed `<details>`.

"Sequence" = custody rail + baseline/generated pair: the steps that
*produced* the verdict, shown immediately under it as provenance.
"Records" = the counterexample rows. "Error" = the verbatim PostgreSQL
error. "Export" = the single export surface (reproduction SQL + downloads).

### 3.2 Done-state DOM order (`src/components/Results.tsx`)

1. **Stale banner** (`role="alert"`) — only when `isStale`. Stays first:
   a stale verdict must be disclaimed before it is read. (Only exception
   to the rule, and it is a banner, not content.)
2. **Verdict** — chip + Serif title + summary (existing `.verdict` block,
   unchanged). One addition to the existing `.verdict-snapshot` mono line:
   append fresh-DB verification state when performed:
   `· fresh-DB verification passed` / `· fresh-DB verification failed`.
   This fact is trust-bearing and must not be buried in diagnostics (§3.4).
3. **Sequence** — micro-label `Sequence — how this verdict was reached`,
   then `<CustodyRail>` (existing component/styling, unchanged), then the
   existing `.empty-vs` pair (baseline card / generated-data card)
   unchanged. For `counterexample-found` the generated card keeps its
   "independently re-verified in two fresh databases" note; for other
   outcomes the existing conditional notes stay.
4. **Records** (counterexample-found only) — `<h3>Counterexample rows
   …</h3>` + `.explanation` + grouped `.rows-*` tables + `.repro-note`,
   all unchanged, in current order.
5. **Error** — existing `ErrorBlock`, label and precedence unchanged
   (CE: `ce.migrationError` "fresh-database verification"; non-CE:
   `schemaError ?? emptyDb.error ?? firstRejection`). Immediately under
   it, for `no-counterexample` / `inconclusive`, the existing
   `.next-actions` block (it explains the error outcome, so it lives with
   the error, not in diagnostics).
6. **Export** — new single home, heading `<h3>Export — reproduce it
   yourself</h3>`:
   - CE only: the reproduction `<pre class="repro-sql">` (visible, not in
     `<details>` — for a developer this SQL *is* the deliverable, and
     order §3.1 puts exports after the error it reproduces) + the
     `.repro-note` under it.
   - One action row: `Copy SQL` + `Download .sql` (`.mini-btn.primary`)
     [CE only], then `Download JSON` + `Download Markdown` (always —
     both payloads already handle the no-CE case).
   - **Delete** the duplicate JSON/Markdown buttons currently in the
     repro-head (CE path has exports in two places today) and delete the
     bottom `.export-row` block; this section replaces both.
7. **Diagnostics** — `<details class="diagnostics">`, closed by default:
   - `<summary>Diagnostics — search ledger, hints & run metadata</summary>`
   - Inside, in this order: Search ledger `.stats-grid` (existing 8
     stats, unchanged); targeted hints list (existing, CE and non-CE);
     `.result-meta` footer line; `.result-note` paragraphs.
   - Native `<details>` only — no JS open-state, no `aria-expanded`
     bookkeeping (native semantics). Summary is a 44px-min-height flex
     row styled like `.example-library-summary` (hide the native marker,
     uppercase mono 11px label, `--text-muted` → `--text-primary` on
     `[open]`, focus-visible ring from the global rule).

Keyboard/screen-reader contract: section order in the DOM *is* the
reading order above (no CSS `order` reordering, no absolute positioning).
Headings: verdict `h2`, then `h3` Records → Error has no `h3` today (the
`ErrorBlock` carries its own micro-label — keep, do not invent a heading)
→ `h3` Export. Diagnostics summary is not a heading.

### 3.3 Running and idle states

- **Running**: unchanged order (rail → live steps → progress → meta).
  Add the same micro-label as §3.2.3? No — running state is already
  sequence-only; adding a label spends the space the steps need. Leave
  the running branch byte-identical except §4.3's scroll target.
- **Idle** (pre-first-run): keep rail (all pending) first, then the hint
  sentence, then move the verdict taxonomy into a closed
  `<details class="diagnostics">` with summary
  `What the verdicts mean — verdict taxonomy`. Idle panel shrinks, which
  matters because on mobile/tablet the idle panel is what pushes the
  editors down on first load. Taxonomy rows themselves unchanged.

### 3.4 What must never be demoted into diagnostics

Fresh-DB verification result (§3.2.2), the counterexample rows, and the
verbatim error. Everything else numeric (generated/attempted/rejected/
valid counts, minimization attempts, elapsed) is a ledger — exactly what
`<details>` is for. Test: with diagnostics closed, a reader who only
reads verdict + sequence + records + error + export must still be able to
answer "should I ship this migration, and can I reproduce the break?"

---

## 4. Mobile workflow (≤1024px single column, ≤640px sequential)

Current mobile already stacks (inputs → run bar → results, auto-scrolls
to results after a run at <1024px) but the run button scrolls away and
there is no way back up. Round 3 makes the sequence explicit and keeps
the primary action reachable at all times.

### 4.1 Order and anchors

DOM order does not change: examples → schema editor → migration editor →
run bar (incl. advanced settings) → results → journal. Add
`id="results"` to the results `<section>` in `Results.tsx` (all three
state branches) and `scroll-margin-top: 108px` on it (52 topbar + 44 tabs
+ 12 gap, §4.3). The existing post-run auto-scroll in `App.tsx`
(`window.innerWidth < 1024` → `.results-panel.scrollIntoView`) changes
its selector to `#results` and keeps `block:'start'` — the scroll-margin
now handles the sticky offset, so remove nothing else there.

### 4.2 Sticky bottom run bar (≤640px only)

New element in `App.tsx`, rendered always, displayed only ≤640px:

```tsx
<div className="mobile-runbar" aria-label="Run controls">
  <span className="mobile-run-status mono">{/* §4.2 status text */}</span>
  {status !== 'running'
    ? <button type="button" className="run-btn" onClick={() => void run()}>Run analysis</button>
    : <button type="button" className="cancel-btn" onClick={cancel}>Cancel</button>}
</div>
```

CSS contract:

```css
.mobile-runbar { display: none; }
@media (max-width: 640px) {
  .mobile-runbar {
    display: flex; align-items: center; gap: 12px; position: fixed;
    left: 0; right: 0; bottom: 0; z-index: 30;
    min-height: 64px; padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
    background: var(--surface-1); border-top: 1px solid var(--border-strong);
  }
  .mobile-runbar .run-btn, .mobile-runbar .cancel-btn { height:44px; margin-left:auto; flex:none; }
  body { padding-bottom: 84px; } /* bar height + clearance; footer/journal never hidden */
}
```

Deadlock/duplication rules: at ≤640px the in-flow run-bar's primary
button is hidden (`.run-bar .run-btn, .run-bar .cancel-btn { display:none }`
inside the same media query) — the bar, advanced-settings `<details>`,
and status line stay (settings and status are unique to that block).
Hidden ≠ removed from tab order by `display:none` — correct, they must
not be tabbable when invisible. The topbar Run button also hides at
≤640px (`.top-run-btn`/`.top-cancel-btn { display:none }`) — one run
action per viewport, always the sticky bar (this overrides the round-3
mobile concept's two Run buttons, flagged in the concept table).

Status text (mono, 11px, `--text-muted`, single line, ellipsis):

- idle / done, not stale: `Ready — PostgreSQL runs in this tab`
- running: `${progress?.message ?? 'Running…'} · ${elapsed}s` — reuse the
  existing run-status string logic; when too long it truncates, the full
  text remains in the run-bar status line.
- done + stale: `Inputs changed — run again` in `--warn`.

### 4.3 Inputs/Results nav (≤640px only)

Segmented nav sits directly under the topbar, sticky with it:

```tsx
<nav className="mobile-tabs" aria-label="Workspace sections">
  <a href="#workspace">Inputs</a>
  <a href="#results">Results</a>
</nav>
```

```css
.mobile-tabs { display:none; }
@media (max-width: 640px) {
  .mobile-tabs {
    display:flex; position:sticky; top:52px; z-index:19; height:44px;
    background: var(--bg); border-bottom: 1px solid var(--border);
  }
  .mobile-tabs a { flex:1; display:flex; align-items:center; justify-content:center;
    font-size:13px; font-weight:600; color:var(--text-secondary); text-decoration:none; }
  .mobile-tabs a:active { color: var(--text-primary); background: var(--surface-2); }
}
```

Deliberately *not* tabs: both sections exist in one scroll flow, so
`role="tablist"`/scrollspy/`aria-current` would lie. Plain anchors +
`scroll-margin-top` only. `#workspace` gets `scroll-margin-top:108px` too
(same media query). Table of sticky offsets: topbar 52 + tabs 44 = 96,
+12 breathing room = **108** — the single number both scroll-margins use.

### 4.4 ≤640px touch/layout details (final values)

- Editor boxes: `height:200px` (existing rule, keep). Pane heads wrap:
  `.pane-head { flex-wrap: wrap; }` so Import/Reset drop to a second row
  instead of squeezing the step title at 360px.
- Custody rail: existing ≤640 wrap rules stay (links hidden, stations
  wrap). Verify all four stations fit one row at 360px after the §3
  micro-label is added — label is panel-level text, wraps above the rail.
- `.rows-table-wrap` already provides horizontal scroll for record
  tables; do not add per-cell truncation on mobile (the expand/collapse
  cell behaviour is the truncation mechanism, unchanged).
- Journal entries remain full-width buttons (44px+ targets already).
- ≥641px and ≤1024px (tablet): no bottom bar, no tabs; topbar Run +
  in-flow run bar are the actions; post-run auto-scroll (existing) is
  the only navigation. Do not extend the mobile bar upward.

Reduced motion: existing global rule covers the new transitions (there
are none — sticky bars do not animate). `scroll-behavior:smooth` on
anchor jumps stays as-is.

---

## 5. Brand tokens: keep, with three ratified evolutions

### 5.1 Keep (values unchanged from `src/index.css`)

| Token | Value | Why keep |
| --- | --- | --- |
| `--bg` | `#0E1113` | Matte near-black; surface-brief's `#0B0D0E` was aspirational text — code value is ratified (see §5.2.1). |
| `--surface-1/2/code` | `#15181B` / `#1C2024` / `#101314` | Three-step elevation without shadows; editor code surface darkest = "specimen" feel. |
| `--border` / `--border-strong` | `#262B31` / `#343B42` | Hairline catalogue rules; the whole evidence-record look. |
| `--text-primary` | `#E6E9EC` | 15.55:1 on `--bg`. |
| `--text-secondary` | `#A7B0BA` | 8.63:1 on `--bg` — body copy, passes AA comfortably. |
| `--text-muted` | `#8A949E` | 6.15:1 on `--bg`, 5.78:1 on `--surface-1` — smallest text used is 11px mono labels; still AA. This is the floor: no new text colour dimmer than this. |
| `--accent` | `#6CB2F5` | 8.41:1. Links/active custody/progress only. **Never** a button fill (round-3 concepts' blue Run buttons rejected) and never the logomark red cell. |
| `--fail` (+ tint) | `#FF6B5E` / `#2A1715` | 6.78:1 on bg, 6.10:1 on its tint. Reserved for verified breaks — plus, by this spec, the logomark's contradiction cell and the headline's second clause. Nowhere else decorative. |
| `--pass` (+ tint) | `#5FD08A` / `#122019` | 8.73:1 on tint. Semantics restricted (round-2 contract, reaffirmed): only "the migration succeeded" facts (baseline card, `chip-pass` where the statement is literally a success). Never "safe", never custody-done, never a verdict of no-counterexample (that stays `--warn` = bounded, not proven). |
| `--warn` (+ tint) | `#F5B544` / `#241B0E` | 9.35:1 on tint. Caution/inconclusive/stale only. |
| `--focus` | `#8FC1F7` | Kept; 2px global `:focus-visible` unchanged. |
| `--radius` | `6px` | Chips stay pill (`999px`) — the one round shape, reserved for verdict/status tokens. |

Contrast figures computed from the hex values against their actual
backgrounds (WCAG relative luminance). All text pairings ≥4.5:1; the
tightest (`--text-muted` on `--surface-1`, 5.78:1) is a labelled floor,
not a target for new small text.

### 5.2 Evolutions (the only token changes)

1. **Ratify `--bg:#0E1113` and fix `theme-color`.** `index.html` currently
   declares `theme-color #0b0d0e` (the brief's value) while the app renders
   `#0E1113` — browser chrome mismatches the page by a visible step.
   Change `theme-color` to `#0E1113`; update the own-world hex in
   `docs/surface-brief.md` to `#0E1113` in the same commit. Zero visual
   change to the app itself.
2. **Add layout vars, change no colours:**
   `--topbar-h: 52px; --mobile-tabs-h: 44px;` on `:root`, used by the
   topbar height, both sticky offsets, and both scroll-margins (§4.3's
   108 = sum + 12). One place to change if the topbar ever grows.
3. **Type scale: H1 36px → 25px in the strip only** (§1.2). Everything
   else keeps its size: verdict title IBM Plex Serif 600/23px (the single
   serif surface — a finding headline, not branding), Inter UI, JetBrains
   Mono for evidence/labels/data. No new font families, no new weights;
   the existing `@fontsource` imports are sufficient, including for the
   wordmark (Inter), which stays sans because the serif is reserved for
   verdicts — setting the wordmark in serif would spend the verdict's
   distinctiveness on chrome.

### 5.3 Standing rules the tokens imply (do not relitigate per-release)

- Flat: no gradients anywhere; shadows only on overlays (none exist).
- Red means *verified break* (or, in the mark, *this record contradicts*).
  If red appears on screen, a fresh-DB-verified failure must be on screen.
- Green never means "safe". The strongest positive statement the product
  makes is "no break found within this budget/seed" (`--warn`).
- Dark only. No light theme in 1.0 scope; the logomark colours are
  specified for `--bg` and must not be used on light backgrounds without
  re-specification.

---

## 6. Implementation checklist & acceptance

Files touched (in dependency order):

1. `public/favicon.svg` — replace with §2.4 verbatim.
2. `index.html` — `theme-color` → `#0E1113` (§5.2.1). Nothing else.
3. `src/App.tsx` — `WitnessMark` → §2.2 SVG; hero → discover strip (§1.2,
   §1.4, §1.5 incl. label switch after first run); add `.mobile-tabs` nav
   and `.mobile-runbar` (§4.2–4.3); post-run scroll selector → `#results`.
4. `src/components/Results.tsx` — done-state reorder (§3.2): sequence
   micro-label + rail move, diagnostics `<details>` (§3.2.7), single
   export surface (delete repro-head JSON/MD + bottom `.export-row`),
   verdict-snapshot fresh-DB addition, `id="results"` on all branches,
   idle taxonomy into `<details>` (§3.3).
5. `src/index.css` — `:root` layout vars; discover/dp styles; diagnostics
   summary style; ≤640 sticky bar/tabs/hidden-button/pane-head rules;
   delete `.hero`, `.hero-chips`, `.export-row` rules only if unreferenced
   after the above (grep first).
6. `docs/surface-brief.md` — own-world hex `#0B0D0E` → `#0E1113` (§5.2.1).

Acceptance checks (all must pass before 1.0):

- [ ] 1440×900: `#workspace` top ≤230px, first `.editor-box` top ≤380px,
  bottom ≤570px (scripted rect measurement; worst-case DOM, §1.3).
- [ ] Preview card shows only the §1.4 rows; no counts/rates anywhere in
  the strip; card is labelled "not your run" to AT.
- [ ] "Run live demo" runs the loaded example and lands on the workspace;
  label reads "Run analysis" after first completion.
- [ ] Favicon legible at 16/32px (§2.4 test); header mark at 26px shows
  three separated rows + red middle-right cell, no container square.
- [ ] Done-state order in DOM: verdict → sequence → records → error →
  export → diagnostics(closed). Exactly one JSON and one Markdown button
  exist. Diagnostics contains ledger+hints+meta only; fresh-DB state is
  visible in the verdict block with diagnostics closed.
- [ ] Keyboard: diagnostics summaries reachable/operable (native);
  no duplicated visible-but-hidden run buttons at ≤640px; focus ring
  visible on summaries, tabs-nav links, mobile bar button.
- [ ] 390×844: bottom run bar visible in idle/running/done/stale states,
  never covering export buttons or the journal (body padding); Inputs/
  Results anchors land with section titles clear of the 96px sticky stack;
  post-run auto-scroll lands on `#results` with verdict visible.
- [ ] Contrast: no new pairing below 4.5:1 (§5.1 table is the baseline;
  `--text-muted` on `--surface-1` 5.78:1 is the floor).
- [ ] `prefers-reduced-motion`: unchanged behaviour (no new animation).
