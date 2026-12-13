# Surface brief — MigrationWitness workbench (round 2)

Mode: Operate (primary task surface), Persuade entry strip on first viewport.
Audience: PostgreSQL/backend developers at a desk, evaluating a migration.
Job: run one analysis and trust the verdict. Proof: live execution, not copy.

## Direction contract

THESIS: The interface is a catalogue of evidence records, not a dashboard.
Every run becomes a numbered record (MW-0001…) whose custody chain —
Schema → Specimens → Migration → Verdict — is visible while it happens.
Refuses: generic SaaS cards, fake terminals, green "safe" claims.

OWN-WORLD: Matte near-black (`#0B0D0E`) factory-catalogue: hairline rules,
off-white ink, one red reserved for verified failure, amber for caution,
green only for "migration succeeded" facts. IBM Plex Serif for the finding
headline, Inter for UI, JetBrains Mono for evidence. Flat, no gradients,
shadows only on overlays.

STORY: Visitor reads the one-line promise, picks an example (or pastes SQL),
presses Run, watches the custody rail advance, receives a verdict whose
every number comes from the search ledger — then exports the fixture.

FIRST VIEWPORT: Topbar (mark, live trace, nav, engine version) → headline +
subline → custody rail → workspace: grouped example library + two SQL
editors (left), evidence record (right). Primary action "Run analysis"
sits directly under the editors, never hidden behind marketing.

FORM: Assigned concept-seed direction #7 (factory records catalogue),
fused with the Evidence Laboratory custody rail (DesignLead C) and
workstation pane discipline. Generated concepts inspected:
`docs/concepts/{catalog,workstation,editorial}-direction.webp`.
Catalogue identity won on audience identification (operators keep records)
and clarity (record/ledger language lowers trust friction); editorial
rejected for fake-trust signals ("Sign in", customer claims) it carried.

Signature interaction: the custody rail + header trace animate from real
progress events; the run journal catalogues each finished run (session-only).

Unresolved: none for launch. DESIGN.md is written at finish from the built
world (impeccable documenter pass).
