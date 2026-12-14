import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CodeEditor from './components/CodeEditor';
import Results from './components/Results';
import { EXAMPLES, type Example } from './examples';
import { AnalysisClient } from './engine/client';
import { ENGINE_VERSION, type AnalysisResult, type ProgressEvent } from './engine/types';

type Status = 'idle' | 'running' | 'done';

const BUDGETS = [24, 48, 96, 160];
const DEADLINES = [
  { label: '60s', value: 60_000 },
  { label: '150s', value: 150_000 },
  { label: '300s', value: 300_000 },
];

interface Snapshot {
  schemaSql: string;
  migrationSql: string;
  seed: number;
  budget: number;
  deadlineMs: number;
  exampleName: string;
  exampleId: string | null;
}

interface JournalEntry {
  catalogNo: number;
  snapshot: Snapshot;
  result: AnalysisResult;
}

function WitnessMark() {
  return (
    <svg className="mark" width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="3" y="6" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2" />
      <rect x="3" y="14" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2" />
      <rect x="3" y="22" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2" />
      <rect x="19" y="6" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2" />
      <rect x="19" y="14" width="10" height="4" rx="1.2" fill="#FF6B5E" stroke="#FF6B5E" strokeWidth="2.2" />
      <rect x="19" y="22" width="10" height="4" rx="1.2" stroke="currentColor" strokeWidth="2.2" />
      <path d="M13.2 16H16.8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M15.9 13.8L18.1 16l-2.2 2.2" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function App() {
  const first = EXAMPLES[0];
  const [exampleId, setExampleId] = useState<string | null>(first.id);
  const [schema, setSchema] = useState(first.schema);
  const [migration, setMigration] = useState(first.migration);
  const [budget, setBudget] = useState(48);
  const [seedText, setSeedText] = useState('42');
  const [deadlineMs, setDeadlineMs] = useState(150_000);
  const [status, setStatus] = useState<Status>('idle');
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const clientRef = useRef<AnalysisClient | null>(null);
  const startedRef = useRef<number>(0);
  const runSeqRef = useRef(0);
  const catalogRef = useRef(0);
  const [catalogNo, setCatalogNo] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const schemaFileRef = useRef<HTMLInputElement>(null);
  const migrationFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    clientRef.current = new AnalysisClient();
    return () => clientRef.current?.dispose();
  }, []);

  useEffect(() => {
    if (status !== 'running') return;
    const t = setInterval(() => setElapsedMs(Date.now() - startedRef.current), 100);
    return () => clearInterval(t);
  }, [status]);

  const seed = Number.parseInt(seedText, 10);
  const seedValue = Number.isFinite(seed) ? seed : 42;

  const isStale = useMemo(() => {
    if (!result || !snapshot) return false;
    return (
      snapshot.schemaSql !== schema ||
      snapshot.migrationSql !== migration ||
      snapshot.seed !== seedValue ||
      snapshot.budget !== budget
    );
  }, [result, snapshot, schema, migration, seedValue, budget]);

  const selectExample = useCallback((ex: Example) => {
    setExampleId(ex.id);
    setSchema(ex.schema);
    setMigration(ex.migration);
  }, []);

  const run = useCallback(async (override?: { schemaSql: string; migrationSql: string; exampleId: string | null }) => {
    const client = clientRef.current;
    if (!client || status === 'running') return;
    const mySeq = ++runSeqRef.current;
    const cat = ++catalogRef.current;
    const snap: Snapshot = {
      schemaSql: override?.schemaSql ?? schema,
      migrationSql: override?.migrationSql ?? migration,
      seed: seedValue,
      budget,
      deadlineMs,
      exampleName: EXAMPLES.find((e) => e.id === (override?.exampleId ?? exampleId))?.name ?? 'Custom SQL',
      exampleId: override?.exampleId ?? exampleId,
    };
    setSnapshot(snap);
    setCatalogNo(cat);
    setStatus('running');
    setResult(null);
    setProgress({ phase: 'init', tested: 0, planned: budget, message: 'Starting PostgreSQL in a Web Worker…' });
    startedRef.current = Date.now();
    setElapsedMs(0);
    try {
      const r = await client.run(
        {
          schemaSql: snap.schemaSql,
          migrationSql: snap.migrationSql,
          budget: snap.budget,
          seed: snap.seed,
          deadlineMs: snap.deadlineMs,
          runId: `run-${mySeq}`,
        },
        (p) => {
          if (runSeqRef.current !== mySeq) return;
          setProgress(p);
        },
      );
      if (runSeqRef.current !== mySeq) return; // superseded by a newer run
      setResult(r);
      if (window.innerWidth < 1024) {
        requestAnimationFrame(() =>
          document.querySelector('.results-panel')?.scrollIntoView({ block: 'start' }),
        );
      }
      setJournal((prev) => [{ catalogNo: cat, snapshot: snap, result: r }, ...prev].slice(0, 8));
    } catch (err) {
      if (runSeqRef.current !== mySeq) return;
      const failed: AnalysisResult = {
        outcome: 'worker-failed',
        title: 'Analysis worker failed',
        summary: `The in-browser PostgreSQL worker reported an error: ${err instanceof Error ? err.message : String(err)}. No verdict was reached — try again, or reload the page if it persists.`,
        emptyDb: { status: 'not-executed', ok: false },
        baselineHasData: false,
        baselineLabel: 'empty database',
        candidatesTested: 0,
        stats: { generated: 0, attempted: 0, rejectedBySchema: 0, validDatasets: 0, migrationExecutions: 0, migrationFailures: 0, minimizationAttempts: 0, finalVerificationAttempts: 0 },
        elapsedMs: Date.now() - startedRef.current,
        seed: snap.seed,
        budget: snap.budget,
        engineVersion: ENGINE_VERSION,
        runId: `run-${mySeq}`,
        finalVerification: { performed: false, ok: false },
        targetedHints: [],
        notes: [],
      };
      setResult(failed);
      setJournal((prev) => [{ catalogNo: cat, snapshot: snap, result: failed }, ...prev].slice(0, 8));
    } finally {
      if (runSeqRef.current === mySeq) setStatus('done');
    }
  }, [schema, migration, budget, seedValue, deadlineMs, exampleId, status]);

  const cancel = useCallback(() => {
    clientRef.current?.cancel();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void run();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run]);

  const restoreEntry = useCallback((entry: JournalEntry) => {
    if (status === 'running') {
      setNotice('Finish or cancel the current analysis before restoring a journal run.');
      return;
    }
    setSchema(entry.snapshot.schemaSql);
    setMigration(entry.snapshot.migrationSql);
    setSeedText(String(entry.snapshot.seed));
    setBudget(entry.snapshot.budget);
    setDeadlineMs(entry.snapshot.deadlineMs);
    setExampleId(entry.snapshot.exampleId);
    setSnapshot(entry.snapshot);
    setResult(entry.result);
    setCatalogNo(entry.catalogNo);
    setStatus('done');
  }, [status]);

  const importSql = useCallback((setter: (v: string) => void) => {
    return (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      // Reject (never silently truncate): a sliced .sql file analyzes as
      // something the user did not write.
      if (file.size > 220_000) {
        setNotice(`"${file.name}" is ${Math.round(file.size / 1024)} KB — over the 200,000-character safety limit. Import rejected; paste a smaller schema instead.`);
        return;
      }
      void file
        .slice(0, 220_000)
        .text()
        .then((text) => {
          setter(text);
          setNotice(null);
        })
        .catch(() => setNotice(`Could not read "${file.name}". The editor contents were left unchanged.`));
    };
  }, []);

  const activeExample = EXAMPLES.find((e) => e.id === exampleId);
  const groups = useMemo(() => {
    const map = new Map<string, Example[]>();
    for (const ex of EXAMPLES) {
      const list = map.get(ex.group) ?? [];
      list.push(ex);
      map.set(ex.group, list);
    }
    return [...map.entries()];
  }, []);

  const editingSchema = (v: string) => {
    setSchema(v);
    if (activeExample && v !== activeExample.schema) setExampleId(null);
  };
  const editingMigration = (v: string) => {
    setMigration(v);
    if (activeExample && v !== activeExample.migration) setExampleId(null);
  };

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="MigrationWitness home">
          <WitnessMark />
          <span className="brand-name">
            Migration<strong>Witness</strong>
          </span>
        </a>
        <nav className="topnav" aria-label="Sections">
          <a href="#workspace">Workspace</a>
          <a href="#examples">Examples</a>
          <a href="#how">How it works</a>
          <a href="#limits">Limits &amp; privacy</a>
          <a href="https://github.com/kerimsarginnn/migrationwitness" target="_blank" rel="noreferrer">GitHub</a>
        </nav>
        {status !== 'running' ? (
          <button type="button" className="top-run-btn" onClick={() => void run()}>
            Run analysis
          </button>
        ) : (
          <button type="button" className="top-cancel-btn" onClick={cancel}>
            Cancel
          </button>
        )}
        <span className="topbar-note mono">engine {ENGINE_VERSION}</span>
      </header>

      <main id="top">
        <section className="entry">
          <div className="entry-copy">
            <h1>
              Find the data that breaks your migration{' '}
              <span className="hero-accent">before your customers do.</span>
            </h1>
            <p className="entry-sub">
              Records that are valid under your current schema — proven, by executing real
              PostgreSQL twice in fresh databases, to break your migration. All in this tab.
            </p>
            <div className="entry-actions">
              <button
                type="button"
                className="run-btn entry-run"
                disabled={status === 'running'}
                onClick={() => {
                  const ex = EXAMPLES[0];
                  const isDemoInputs = schema === ex.schema && migration === ex.migration;
                  const target = isDemoInputs ? { schemaSql: ex.schema, migrationSql: ex.migration, exampleId: ex.id } : undefined;
                  if (isDemoInputs && exampleId !== ex.id) selectExample(ex);
                  document.getElementById('workspace')?.scrollIntoView({ block: 'start' });
                  void run(target);
                }}
              >
                {schema === EXAMPLES[0].schema && migration === EXAMPLES[0].migration
                  ? 'Run the live demonstration'
                  : 'Run analysis on your SQL'}
              </button>
              <a className="entry-link" href="#how">How verification works</a>
            </div>
            <p className="entry-note mono">No account · No production data · Your SQL never leaves this tab</p>
          </div>
          <div className="entry-preview" aria-label="Illustrative preview of a verification run">
            <div className="entry-preview-head">
              <span className="mono">EXAMPLE — ILLUSTRATIVE PREVIEW</span>
              <span className="mono entry-preview-run">RUN IT LIVE BELOW ↓</span>
            </div>
            <ol className="entry-steps">
              <li>
                <span className="entry-step-no mono">01</span>
                <div>
                  <p className="entry-step-title">Migration on an empty table <span className="entry-ok">succeeds</span></p>
                  <code>CREATE UNIQUE INDEX … ON users (LOWER(email));</code>
                </div>
              </li>
              <li>
                <span className="entry-step-no mono">02</span>
                <div>
                  <p className="entry-step-title">Two records the current schema accepts <span className="entry-ok">valid</span></p>
                  <code>'Ali@example.com' · 'ali@example.com'</code>
                </div>
              </li>
              <li>
                <span className="entry-step-no mono">03</span>
                <div>
                  <p className="entry-step-title">Same migration, with those records <span className="entry-fail">fails</span></p>
                  <code className="entry-err">SQLSTATE 23505 — could not create unique index</code>
                </div>
              </li>
            </ol>
          </div>
        </section>

        <nav className="mobile-subnav" aria-label="Workspace sections">
          <a href="#workspace">Inputs</a>
          <a href="#results">Results</a>
          <a href="#examples">Examples</a>
        </nav>
        <div className="workspace" id="workspace">
          <div className="left-pane">
            <section aria-label="Examples" id="examples">
              <details className="example-library">
                <summary className="example-library-summary">
                  <span>Example library — <strong>{activeExample ? activeExample.name : 'Custom SQL'}</strong></span>
                  <span className="mono">{EXAMPLES.length} cases · browse</span>
                </summary>
              {groups.map(([group, items]) => (
                <div key={group} className="example-group">
                  <p className="example-group-title">{group}</p>
                  <div className="example-grid" role="listbox" aria-label={`${group} examples`}>
                    {items.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        role="option"
                        aria-selected={ex.id === exampleId}
                        className={`example-card${ex.id === exampleId ? ' active' : ''}`}
                        onClick={() => selectExample(ex)}
                      >
                        <span className="example-name">
                          {ex.name}
                          {ex.realWorld && <span className="rw-badge" title="Minimal reconstruction of a real public incident, reproduced by this engine in automated tests">real-world</span>}
                        </span>
                        <span className="example-cat">{ex.category}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              </details>
              {activeExample && (
                <p className="example-teaches">
                  {activeExample.teaches}{' '}
                  <span className="example-expected mono">{activeExample.expected}</span>
                  {activeExample.sourceUrl && (
                    <>
                      {' '}
                      <a href={activeExample.sourceUrl} target="_blank" rel="noreferrer">
                        {activeExample.sourceLabel} ↗
                      </a>{' '}
                      (minimal reconstruction — the engine generates its own data)
                    </>
                  )}
                </p>
              )}
              {!activeExample && (
                <p className="example-teaches">Custom SQL — paste your schema and migration below, then run the analysis.</p>
              )}
            </section>

            <section className="editor-pane" aria-label="Existing schema">
              <div className="pane-head">
                <h2>
                  <span className="step-num">1</span> Existing schema
                </h2>
                <span className="editor-actions">
                  <button type="button" className="mini-btn" onClick={() => schemaFileRef.current?.click()}>Import .sql</button>
                  <input ref={schemaFileRef} type="file" accept=".sql,text/plain" hidden onChange={importSql(editingSchema)} aria-label="Import schema from a .sql file" />
                  {activeExample && (
                    <button type="button" className="mini-btn" onClick={() => setSchema(activeExample.schema)}>Reset</button>
                  )}
                </span>
              </div>
              <div className="editor-box">
                <CodeEditor value={schema} onChange={editingSchema} ariaLabel="Existing schema SQL editor" />
              </div>
            </section>

            <section className="editor-pane" aria-label="Proposed migration">
              <div className="pane-head">
                <h2>
                  <span className="step-num">2</span> Proposed migration
                </h2>
                <span className="editor-actions">
                  <button type="button" className="mini-btn" onClick={() => migrationFileRef.current?.click()}>Import .sql</button>
                  <input ref={migrationFileRef} type="file" accept=".sql,text/plain" hidden onChange={importSql(editingMigration)} aria-label="Import migration from a .sql file" />
                  {activeExample && (
                    <button type="button" className="mini-btn" onClick={() => setMigration(activeExample.migration)}>Reset</button>
                  )}
                </span>
              </div>
              <div className="editor-box">
                <CodeEditor value={migration} onChange={editingMigration} ariaLabel="Proposed migration SQL editor" />
              </div>
            </section>

            <div className="run-bar">
              <div className="run-controls">
                {status !== 'running' ? (
                  <button type="button" className="run-btn" onClick={() => void run()}>
                    Run analysis
                    <span className="kbd mono">Ctrl+↵</span>
                  </button>
                ) : (
                  <button type="button" className="cancel-btn" onClick={cancel}>
                    Cancel analysis
                  </button>
                )}
                <details className="advanced-settings">
                  <summary>Search settings</summary>
                  <div className="advanced-grid">
                    <label className="control">
                      <span>Search budget</span>
                      <select value={budget} onChange={(e) => setBudget(Number(e.target.value))} aria-label="Search budget (maximum candidate datasets attempted)">
                        {BUDGETS.map((b) => (
                          <option key={b} value={b}>{b} candidates</option>
                        ))}
                      </select>
                    </label>
                    <label className="control">
                      <span>Seed</span>
                      <input className="seed-input mono" value={seedText} onChange={(e) => setSeedText(e.target.value)} inputMode="numeric" aria-label="Random seed for reproducible generation" />
                    </label>
                    <label className="control">
                      <span>Deadline</span>
                      <select value={deadlineMs} onChange={(e) => setDeadlineMs(Number(e.target.value))} aria-label="Overall analysis deadline">
                        {DEADLINES.map((d) => (
                          <option key={d.value} value={d.value}>{d.label}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className="advanced-note">Budget bounds attempted datasets. Only datasets the original schema accepts execute the migration. The deadline is enforced by a main-thread watchdog that terminates the worker.</p>
                </details>
              </div>
              {notice && <p className="import-notice" role="alert">{notice}</p>}
              <p className="run-status mono" role="status">
                {status === 'running'
                  ? `${progress?.message ?? 'Running…'} · ${(elapsedMs / 1000).toFixed(1)}s — editing is safe; results stay bound to their run snapshot.`
                  : isStale
                    ? 'Inputs changed since the displayed run — that result is marked stale. Run again to verify the current SQL.'
                    : 'PostgreSQL runs locally in a Web Worker. Cancel and the deadline terminate it.'}
              </p>
            </div>
          </div>

          <div className="right-pane" id="results">
            <Results
              status={status}
              result={result}
              progress={progress}
              elapsedMs={elapsedMs}
              snapshot={snapshot ? { schemaSql: snapshot.schemaSql, migrationSql: snapshot.migrationSql, seed: snapshot.seed, budget: snapshot.budget, exampleName: snapshot.exampleName } : null}
              isStale={isStale}
              catalogNo={catalogNo}
            />
            {journal.length > 0 && (
              <section className="journal" aria-label="Run journal">
                <div className="pane-head">
                  <h2>Run journal</h2>
                  <span className="pane-head-note mono">this session only · nothing persisted</span>
                </div>
                <ul className="journal-list">
                  {journal.map((entry) => (
                    <li key={entry.catalogNo}>
                      <button type="button" className="journal-entry" onClick={() => restoreEntry(entry)}>
                        <span className="mono journal-no">MW-{String(entry.catalogNo).padStart(4, '0')}</span>
                        <span className="journal-name">{entry.snapshot.exampleName}</span>
                        <span className={`chip chip-${entry.result.outcome === 'counterexample-found' ? 'fail' : 'warn'}`}>
                          {entry.result.outcome === 'counterexample-found' ? 'VERIFIED' : entry.result.outcome.toUpperCase().replace(/-/g, ' ')}
                        </span>
                        <span className="mono journal-time">{(entry.result.elapsedMs / 1000).toFixed(1)}s</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>

        <section className="docs" id="how">
          <h2>How the search works</h2>
          <ol className="how-steps">
            <li>
              <strong>Apply your schema</strong> to a fresh in-browser PostgreSQL (PGlite) and
              read its real metadata: tables, column types, nullability, defaults, foreign keys.
            </li>
            <li>
              <strong>Run the migration against the baseline</strong> (your schema input as-is).
              If it fails there, that is reported separately — generated data is not the cause.
            </li>
            <li>
              <strong>Generate targeted records.</strong> Migration hints (UNIQUE, NOT NULL, CHECK,
              VARCHAR narrowing, type changes, FKs…) plus a boundary pool: NULLs, duplicates,
              case/whitespace variants, over-length strings, numeric edges, orphans.
            </li>
            <li>
              <strong>Verify both directions</strong> — with deferred constraints forced, so a
              fixture only counts when every original constraint actually holds. Search trials
              run in rolled-back transactions; sequence state is restored between trials.
            </li>
            <li>
              <strong>Re-verify in a fresh database.</strong> The minimized fixture must, in a
              brand-new PostgreSQL, pass the original schema, pass the baseline migration, and
              then fail the migration. Only that fresh error is reported.
            </li>
          </ol>
          <p className="docs-note">
            The same engine is covered by automated tests, including sequence-contamination,
            deferred-constraint, composite-foreign-key, and inconclusive-search regressions,
            plus minimal reconstructions of real public incidents (Mastodon, LobeHub, GitLab).
          </p>
        </section>

        <section className="docs" id="limits">
          <div className="docs-cols">
            <div>
              <h2>Supported</h2>
              <ul className="docs-list">
                <li>SET NOT NULL over existing NULLs</li>
                <li>UNIQUE / PRIMARY KEY additions, composite keys</li>
                <li>Expression unique indexes (LOWER / UPPER / TRIM, COALESCE)</li>
                <li>VARCHAR / CHAR narrowing</li>
                <li>CHECK constraints (comparisons, IN lists, length, IS NOT NULL)</li>
                <li>Type conversions (TEXT → INTEGER, numeric precision, dates…)</li>
                <li>FOREIGN KEY additions over orphan rows</li>
                <li>ADD COLUMN … NOT NULL without DEFAULT</li>
                <li>Transactional migrations and CREATE INDEX CONCURRENTLY (fresh-database path)</li>
              </ul>
            </div>
            <div>
              <h2>Not supported — honestly</h2>
              <ul className="docs-list">
                <li>Concurrency, locking, and lock-timeout hazards (needs a live server)</li>
                <li>Production-scale performance or index-build duration</li>
                <li>Extensions beyond the bundled PGlite set; PL/pgSQL-heavy migrations</li>
                <li>Data migrations (bulk UPDATE/INSERT … SELECT) are executed, but candidate generation does not target their internal logic</li>
                <li>Nondeterministic migrations (random(), clock_timestamp()) and trigger/session-state side effects: fixtures must reproduce twice in fresh databases, and session-coupled behaviour remains outside the modelled subset</li>
                <li>“No counterexample found” never means “proven safe” — the search ledger shows exactly what was tested</li>
              </ul>
            </div>
            <div>
              <h2>Privacy by architecture</h2>
              <ul className="docs-list">
                <li>PostgreSQL (WASM) runs in a Web Worker on <em>this</em> device</li>
                <li>Your schema and migration SQL are never sent to a server, stored, or put in a URL</li>
                <li>No account, no API key, no analytics on your SQL</li>
                <li>The run journal lives only in memory; reloading the page erases it</li>
              </ul>
            </div>
          </div>
        </section>
      </main>

      <footer className="footer">
        <span className="mono">MigrationWitness — property-based testing for PostgreSQL migrations.</span>
        <span className="mono">mksargin.tech · PostgreSQL via PGlite · engine {ENGINE_VERSION}</span>
      </footer>
    </div>
  );
}
