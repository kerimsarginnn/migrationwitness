import { useCallback, useEffect, useRef, useState } from 'react';
import CodeEditor from './components/CodeEditor';
import Results from './components/Results';
import { EXAMPLES, type Example } from './examples';
import { AnalysisClient } from './engine/client';
import type { AnalysisResult, ProgressEvent } from './engine/types';

type Status = 'idle' | 'running' | 'done';

const BUDGETS = [24, 48, 96, 160];

function WitnessMark() {
  return (
    <svg className="mark" width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5" stroke="currentColor" strokeWidth="1.6" />
      <path d="M5.5 12s2.3-3.9 6.5-3.9S18.5 12 18.5 12s-2.3 3.9-6.5 3.9S5.5 12 5.5 12Z" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="12" cy="12" r="2.1" fill="currentColor" />
    </svg>
  );
}

export default function App() {
  const first = EXAMPLES[0];
  const [exampleId, setExampleId] = useState(first.id);
  const [schema, setSchema] = useState(first.schema);
  const [migration, setMigration] = useState(first.migration);
  const [budget, setBudget] = useState(48);
  const [seedText, setSeedText] = useState('42');
  const [status, setStatus] = useState<Status>('idle');
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const clientRef = useRef<AnalysisClient | null>(null);
  const startedRef = useRef<number>(0);

  useEffect(() => {
    clientRef.current = new AnalysisClient();
    return () => clientRef.current?.dispose();
  }, []);

  useEffect(() => {
    if (status !== 'running') return;
    const t = setInterval(() => setElapsedMs(Date.now() - startedRef.current), 100);
    return () => clearInterval(t);
  }, [status]);

  const selectExample = useCallback((ex: Example) => {
    setExampleId(ex.id);
    setSchema(ex.schema);
    setMigration(ex.migration);
    setResult(null);
    setStatus('idle');
    setProgress(null);
  }, []);

  const run = useCallback(async () => {
    const client = clientRef.current;
    if (!client || status === 'running') return;
    const seed = Number.parseInt(seedText, 10);
    setStatus('running');
    setResult(null);
    setProgress({ phase: 'schema', tested: 0, planned: budget, message: 'Starting PostgreSQL in a Web Worker…' });
    startedRef.current = Date.now();
    setElapsedMs(0);
    try {
      const r = await client.run(
        { schemaSql: schema, migrationSql: migration, budget, seed: Number.isFinite(seed) ? seed : 42 },
        (p) => setProgress(p),
      );
      setResult(r);
    } catch (err) {
      setResult({
        outcome: 'interrupted',
        title: 'Analysis worker failed',
        summary: `The in-browser PostgreSQL worker reported an error: ${err instanceof Error ? err.message : String(err)}. Nothing was analyzed — try again, or reload the page if it persists.`,
        emptyDb: { ok: false },
        candidatesTested: 0,
        elapsedMs: Date.now() - startedRef.current,
        seed: Number.isFinite(seed) ? seed : 42,
        budget,
        targetedHints: [],
        notes: [],
      });
    } finally {
      setStatus('done');
    }
  }, [schema, migration, budget, seedText, status]);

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

  const activeExample = EXAMPLES.find((e) => e.id === exampleId);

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
        </nav>
        <span className="topbar-note mono">mksargin.tech</span>
      </header>

      <main id="top">
        <section className="hero">
          <h1>
            Find the data that breaks your migration{' '}
            <span className="hero-accent">before your customers do.</span>
          </h1>
          <p className="hero-sub">
            Paste your PostgreSQL schema and a proposed migration. MigrationWitness generates
            candidate records, proves whether they are valid under your current schema, and runs
            the migration against them in a real PostgreSQL engine — in this browser tab.
          </p>
          <ul className="hero-chips mono" aria-label="Properties">
            <li>no account</li>
            <li>no production data</li>
            <li>verified counterexamples</li>
            <li>SQL never leaves your browser</li>
          </ul>
        </section>

        <div className="workspace" id="workspace">
          <div className="left-pane">
            <section aria-label="Examples" id="examples">
              <div className="pane-head">
                <h2>Examples</h2>
                <span className="pane-head-note mono">{EXAMPLES.length} executable cases</span>
              </div>
              <div className="example-grid" role="listbox" aria-label="Example selector">
                {EXAMPLES.map((ex) => (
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
                      {ex.realWorld && <span className="rw-badge" title="Reconstructed from a real public incident and verified by this engine in automated tests">real-world</span>}
                    </span>
                    <span className="example-cat">{ex.category}</span>
                  </button>
                ))}
              </div>
              {activeExample && (
                <p className="example-teaches">
                  {activeExample.teaches}
                  {activeExample.sourceUrl && (
                    <>
                      {' '}
                      <a href={activeExample.sourceUrl} target="_blank" rel="noreferrer">
                        {activeExample.sourceLabel} ↗
                      </a>{' '}
                      (minimal reconstruction — the engine generates its own data; see docs/research.md)
                    </>
                  )}
                </p>
              )}
            </section>

            <section className="editor-pane" aria-label="Existing schema">
              <div className="pane-head">
                <h2>
                  <span className="step-num">1</span> Existing schema
                </h2>
                <span className="pane-head-note mono">what production looks like today</span>
              </div>
              <div className="editor-box">
                <CodeEditor value={schema} onChange={setSchema} ariaLabel="Existing schema SQL editor" />
              </div>
            </section>

            <section className="editor-pane" aria-label="Proposed migration">
              <div className="pane-head">
                <h2>
                  <span className="step-num">2</span> Proposed migration
                </h2>
                <span className="pane-head-note mono">the change you want to ship</span>
              </div>
              <div className="editor-box">
                <CodeEditor value={migration} onChange={setMigration} ariaLabel="Proposed migration SQL editor" />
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
                <label className="control">
                  <span>Search budget</span>
                  <select value={budget} onChange={(e) => setBudget(Number(e.target.value))} aria-label="Search budget (maximum candidate sets)">
                    {BUDGETS.map((b) => (
                      <option key={b} value={b}>
                        {b} candidates
                      </option>
                    ))}
                  </select>
                </label>
                <label className="control">
                  <span>Seed</span>
                  <input
                    className="seed-input mono"
                    value={seedText}
                    onChange={(e) => setSeedText(e.target.value)}
                    inputMode="numeric"
                    aria-label="Random seed for reproducible generation"
                  />
                </label>
              </div>
              <p className="run-status mono" role="status">
                {status === 'running'
                  ? `${progress?.message ?? 'Running…'} · ${(elapsedMs / 1000).toFixed(1)}s`
                  : 'PostgreSQL runs locally in a Web Worker. Cancel terminates the worker.'}
              </p>
            </div>
          </div>

          <div className="right-pane">
            <Results status={status} result={result} progress={progress} elapsedMs={elapsedMs} />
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
              <strong>Run the migration on an empty database.</strong> If it fails there, that is
              reported separately — data is not the problem.
            </li>
            <li>
              <strong>Generate targeted records.</strong> Migration hints (UNIQUE, NOT NULL, CHECK,
              VARCHAR narrowing, type changes, FKs…) plus a generic boundary pool: NULLs, duplicates,
              case variants, over-length strings, numeric edges, orphans.
            </li>
            <li>
              <strong>Verify both directions.</strong> A record set only counts if the original
              schema accepts it <em>and</em> the migration then fails in actual PostgreSQL execution.
              Each test starts from the clean post-schema state (rolled-back transaction, or a fresh
              database when the migration manages its own transactions).
            </li>
            <li>
              <strong>Minimize and export.</strong> Rows that are not needed to reproduce the
              failure are dropped, and the schema + data + migration are emitted as one runnable
              reproduction script.
            </li>
          </ol>
          <p className="docs-note">
            The same engine is covered by automated tests: 10 synthetic migration-failure categories,
            3 minimal reconstructions of real public incidents (Mastodon, LobeHub, GitLab), plus the
            invalid-input and no-counterexample outcomes.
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
                <li>Transactional migrations and CREATE INDEX CONCURRENTLY (slower path)</li>
              </ul>
            </div>
            <div>
              <h2>Not supported — honestly</h2>
              <ul className="docs-list">
                <li>Concurrency, locking, and lock-timeout hazards (needs a live server)</li>
                <li>Production-scale performance or index-build duration</li>
                <li>Extensions beyond the bundled PGlite set; PL/pgSQL behaviour is limited</li>
                <li>Data migrations (bulk UPDATE/INSERT … SELECT) are executed, but candidate generation does not target their logic</li>
                <li>“No counterexample found” never means “proven safe” — it means nothing broke within the budget</li>
              </ul>
            </div>
            <div>
              <h2>Privacy by architecture</h2>
              <ul className="docs-list">
                <li>PostgreSQL (WASM) runs in a Web Worker on <em>this</em> device</li>
                <li>Your schema and migration SQL are never sent to a server</li>
                <li>No account, no API key, no analytics on your SQL</li>
                <li>Closing the tab destroys the database; nothing is persisted</li>
              </ul>
            </div>
          </div>
        </section>
      </main>

      <footer className="footer">
        <span className="mono">MigrationWitness — property-based testing for PostgreSQL migrations.</span>
        <span className="mono">Built for mksargin.tech · PostgreSQL execution via PGlite</span>
      </footer>
    </div>
  );
}
