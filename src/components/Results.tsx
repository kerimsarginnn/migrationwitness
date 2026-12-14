import { useMemo, useState } from 'react';
import type { AnalysisResult, PgErrorInfo, ProgressEvent } from '../engine/types';

type Status = 'idle' | 'running' | 'done';
type Tone = 'fail' | 'pass' | 'warn';

function verdictFor(result: AnalysisResult): { chip: string; tone: Tone; sentence: string } {
  switch (result.outcome) {
    case 'counterexample-found':
      return { chip: 'BREAKS — VERIFIED', tone: 'fail', sentence: result.title };
    case 'no-counterexample':
      return { chip: 'NO BREAK FOUND', tone: 'warn', sentence: result.title };
    case 'migration-fails-empty':
      return { chip: 'FAILS WITHOUT DATA', tone: 'warn', sentence: result.title };
    case 'invalid-schema':
      return { chip: 'NOT VERIFIED', tone: 'warn', sentence: 'Original schema could not be applied' };
    default:
      return { chip: 'NOT VERIFIED', tone: 'warn', sentence: result.title };
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function download(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function ErrorBlock({ error, label }: { error: PgErrorInfo; label: string }) {
  const [copied, setCopied] = useState(false);
  const full = [
    `ERROR  ${error.code ? `${error.code} (${error.message})` : error.message}`,
    error.detail ? `DETAIL:  ${error.detail}` : '',
    error.hint ? `HINT:  ${error.hint}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <div className="error-block">
      <div className="error-block-head">
        <span className="micro-label">{label}</span>
        <span className="error-meta">
          {error.code ? <span className="sqlstate">SQLSTATE {error.code}</span> : <span>no SQLSTATE</span>}
          <button
            type="button"
            className="mini-btn"
            onClick={async () => {
              if (await copyText(full)) {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }
            }}
          >
            {copied ? 'Copied' : 'Copy error'}
          </button>
        </span>
      </div>
      <pre className="error-text" tabIndex={0} role="note" aria-label={`PostgreSQL error, verbatim: ${error.message}`}>
        {full}
      </pre>
    </div>
  );
}

interface RunSnapshot {
  schemaSql: string;
  migrationSql: string;
  seed: number;
  budget: number;
  exampleName: string;
}

interface Props {
  status: Status;
  result: AnalysisResult | null;
  progress: ProgressEvent | null;
  elapsedMs: number;
  snapshot: RunSnapshot | null;
  isStale: boolean;
  catalogNo: number | null;
}

export default function Results({ status, result, progress, elapsedMs, snapshot, isStale, catalogNo }: Props) {
  const [copiedRepro, setCopiedRepro] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const groupedRows = useMemo(() => {
    if (!result?.counterexample) return [];
    const groups = new Map<string, { table: string; columns: string[]; rows: Record<string, string | null>[] }>();
    for (const row of result.counterexample.rows) {
      let g = groups.get(row.table);
      if (!g) {
        g = { table: row.table, columns: [], rows: [] };
        groups.set(row.table, g);
      }
      for (const col of Object.keys(row.values)) {
        if (!g.columns.includes(col)) g.columns.push(col);
      }
      g.rows.push(row.values);
    }
    return [...groups.values()];
  }, [result]);

  if (status === 'idle' && !result) {
    return (
      <section className="results-panel" aria-label="Results">
        <CustodyRail status={status} progress={progress} result={result} />
        <p className="micro-label">Verdict taxonomy</p>
        <div className="verdict-taxonomy">
          <div className="vt-row">
            <span className="chip chip-fail">BREAKS — VERIFIED</span>
            <span>Real PostgreSQL executed both steps in a fresh database: the generated rows satisfy your schema, then the migration fails on them.</span>
          </div>
          <div className="vt-row">
            <span className="chip chip-warn">NO BREAK FOUND</span>
            <span>Valid generated datasets executed the migration and none broke it. This is <strong>not</strong> a safety proof — it is bounded by the search budget, seed, and supported categories.</span>
          </div>
          <div className="vt-row">
            <span className="chip chip-warn">NOT VERIFIED</span>
            <span>Inconclusive, invalid input, timeout, or interrupted — each is labeled separately, with the real error or the actual search counts. Nothing is guessed.</span>
          </div>
        </div>
        <p className="results-hint">
          Pick an example or paste your own SQL, then run the analysis. Everything executes in a
          PostgreSQL instance inside a Web Worker in this tab — your SQL never leaves the browser.
        </p>
      </section>
    );
  }

  if (status === 'running') {
    const pct = progress && progress.planned > 0 ? Math.min(100, Math.round((progress.tested / progress.planned) * 100)) : 0;
    return (
      <section className="results-panel" aria-label="Analysis in progress">
        <CustodyRail status={status} progress={progress} result={result} />
        <p className="micro-label">Analysis running{catalogNo ? ` · record MW-${String(catalogNo).padStart(4, '0')}` : ''}</p>
        <div className="run-steps" role="status" aria-live="polite">
          <p className="run-step active">{progress?.message ?? 'Starting PostgreSQL in a Web Worker…'}</p>
          {progress && progress.phase !== 'init' && progress.phase !== 'schema' && <p className="run-step done">PostgreSQL initialized · original schema applied</p>}
          {progress && ['empty', 'generating', 'testing', 'reducing', 'verify'].includes(progress.phase) && (
            <p className="run-step done">Migration passes against the baseline under test — probing with generated data</p>
          )}
          {progress?.phase === 'verify' && <p className="run-step done">Candidate found — minimized fixture is being re-verified in a fresh database</p>}
        </div>
        <div className="progress-track" aria-hidden="true">
          <div className="progress-fill" style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
        <p className="run-meta mono">
          {progress ? `${progress.tested} attempted / ${progress.planned} budget` : 'starting…'} · {(elapsedMs / 1000).toFixed(1)}s
        </p>
      </section>
    );
  }

  if (!result) return null;
  const v = verdictFor(result);
  const ce = result.counterexample;
  const stats = result.stats;

  const exportJson = () => {
    const payload = {
      tool: 'MigrationWitness',
      engineVersion: result.engineVersion,
      runId: result.runId ?? null,
      catalogNo: catalogNo ? `MW-${String(catalogNo).padStart(4, '0')}` : null,
      outcome: result.outcome,
      title: result.title,
      summary: result.summary,
      inputs: snapshot
        ? { schemaSql: snapshot.schemaSql, migrationSql: snapshot.migrationSql, seed: snapshot.seed, budget: snapshot.budget, example: snapshot.exampleName }
        : null,
      baseline: { label: result.baselineLabel, ok: result.emptyDb.ok, error: result.emptyDb.error ?? null },
      stats,
      postgresVersion: result.postgresVersion ?? null,
      finalVerification: result.finalVerification,
      counterexample: ce
        ? {
            category: ce.category,
            strategy: ce.strategy,
            affectedTables: ce.affectedTables,
            statements: ce.statements,
            rows: ce.rows,
            migrationError: ce.migrationError,
          }
        : null,
      targetedHints: result.targetedHints,
      notes: result.notes,
      exportedAt: new Date().toISOString(),
    };
    download('migrationwitness-result.json', JSON.stringify(payload, null, 2), 'application/json');
  };

  const fenceFor = (content: string): string => {
    let longest = 0;
    for (const m of content.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
    return '`'.repeat(Math.max(3, longest + 1));
  };

  const exportMarkdown = () => {
    const err = ce?.migrationError ?? result.emptyDb.error ?? result.schemaError;
    const lines = [
      `# MigrationWitness evidence report — ${result.title}`,
      '',
      `- Verdict: ${v.chip}`,
      `- Engine: ${result.engineVersion}${result.postgresVersion ? ` · PostgreSQL ${result.postgresVersion}` : ''}`,
      `- Seed / budget: ${result.seed} / ${result.budget}`,
      `- Baseline (${result.baselineLabel}): ${result.emptyDb.ok ? 'migration succeeds' : 'migration fails'}`,
      `- Final fresh-database verification: ${result.finalVerification.performed ? (result.finalVerification.ok ? 'passed' : 'failed') : 'not performed'}`,
      '',
      '## Search coverage',
      '',
      `- Generated: ${stats.generated}`,
      `- Attempted: ${stats.attempted}`,
      `- Rejected by original schema: ${stats.rejectedBySchema}`,
      `- Valid datasets (migration executed): ${stats.validDatasets}`,
      `- Minimization attempts: ${stats.minimizationAttempts}`,
      '',
      '## Summary',
      '',
      result.summary,
      '',
    ];
    if (ce) {
      lines.push('## Counterexample rows', '');
      for (const g of groupedRows) {
        lines.push(`### ${g.table}`, '', `| ${g.columns.join(' | ')} |`, `| ${g.columns.map(() => '---').join(' | ')} |`);
        for (const r of g.rows) {
          lines.push(`| ${g.columns.map((c) => (r[c] === null || r[c] === undefined ? 'NULL' : String(r[c]).replace(/\|/g, '\\|'))).join(' | ')} |`);
        }
        lines.push('');
      }
    }
    if (err) {
      const fence = fenceFor([err.message, err.detail ?? '', err.hint ?? ''].join('\n'));
      lines.push('## PostgreSQL error (verbatim)', '', fence, `ERROR ${err.code ?? ''} (${err.message})`.trim(), err.detail ? `DETAIL: ${err.detail}` : '', err.hint ? `HINT: ${err.hint}` : '', fence, '');
    }
    if (ce) {
      const fence = fenceFor(ce.reproductionSql);
      lines.push('## Reproduction SQL', '', `${fence}sql`, ce.reproductionSql, fence, '');
    }
    if (snapshot) {
      const f1 = fenceFor(snapshot.schemaSql);
      const f2 = fenceFor(snapshot.migrationSql);
      lines.push('## Analyzed inputs', '', '### Schema', '', `${f1}sql`, snapshot.schemaSql, f1, '', '### Migration', '', `${f2}sql`, snapshot.migrationSql, f2, '');
    }
    lines.push('## Limitations', '', 'A bounded search finding nothing is not proof of safety. Concurrency, locking, production-scale performance, and extensions beyond the bundled engine are out of scope. Reproduction verified against the PostgreSQL version above; behavior can differ across versions.', '');
    download('migrationwitness-report.md', lines.filter((l) => l !== '').join('\n'), 'text/markdown');
  };

  const toggleCell = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <section className="results-panel" aria-label="Results">
      {isStale && (
        <p className="stale-banner" role="alert">
          Stale result — the inputs have changed since this run. This verdict describes the SQL snapshot it was run on, not the current editor contents. Run again to verify the current SQL.
        </p>
      )}
      <div className={`verdict verdict-${v.tone}`} role="status">
        <span className={`chip chip-${v.tone}`}>{v.chip}</span>
        <div>
          <h2 className="verdict-title">{v.sentence}</h2>
          <p className="verdict-summary">{result.summary}</p>
          {snapshot && (
            <p className="verdict-snapshot mono">
              run on: {snapshot.exampleName} · seed {snapshot.seed} · budget {snapshot.budget}
              {result.runId ? ` · ${result.runId}` : ''}
            </p>
          )}
        </div>
      </div>

      <div className="evidence-seq" aria-label="Evidence sequence">
        <div className="evidence-step">
          <span className="micro-label">Baseline · {result.baselineLabel}</span>
          <span className={`evidence-state ${result.emptyDb.status === 'passed' ? 'ok' : result.emptyDb.status === 'failed' ? 'bad' : 'neutral'}`}>
            {result.emptyDb.status === 'passed' && 'Migration passes'}
            {result.emptyDb.status === 'failed' && 'Migration fails'}
            {result.emptyDb.status === 'not-executed' && 'Not executed'}
            {result.emptyDb.status === 'interrupted' && 'Interrupted'}
            {result.emptyDb.status === 'unknown' && 'Unknown'}
          </span>
        </div>
        <span className="evidence-arrow" aria-hidden="true">→</span>
        <div className="evidence-step">
          <span className="micro-label">Generated records</span>
          <span className={`evidence-state ${ce ? 'ok' : 'neutral'}`}>
            {ce ? `${ce.rows.length} valid record${ce.rows.length === 1 ? '' : 's'}` : `${stats.validDatasets} valid dataset${stats.validDatasets === 1 ? '' : 's'}`}
          </span>
        </div>
        <span className="evidence-arrow" aria-hidden="true">→</span>
        <div className="evidence-step">
          <span className="micro-label">Migration with data</span>
          <span className={`evidence-state ${ce ? 'bad' : 'neutral'}`}>
            {ce ? `Fails${ce.migrationError.code ? ` · ${ce.migrationError.code}` : ''}` : result.outcome === 'no-counterexample' ? 'No break found' : '—'}
          </span>
        </div>
      </div>

      {ce && (
        <>
          <div className="result-section">
            <h3>
              Counterexample rows <span className="section-note">explicitly inserted values · locally minimized · grouped by table</span>
            </h3>
            {groupedRows.map((g) => (
              <div key={g.table} className="rows-group">
                <p className="rows-group-title mono">{g.table} <span>({g.rows.length} record{g.rows.length === 1 ? '' : 's'})</span></p>
                <div className="rows-table-wrap">
                  <table className="rows-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        {g.columns.map((c) => (
                          <th key={c}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {g.rows.map((values, ri) => (
                        <tr key={ri}>
                          <td className="row-idx">{ri + 1}</td>
                          {g.columns.map((col) => {
                            const val = values[col];
                            const key = `${g.table}-${ri}-${col}`;
                            const isOpen = expanded.has(key);
                            const display =
                              val === null || val === undefined
                                ? 'NULL'
                                : !isOpen && val.length > 40
                                  ? `${val.slice(0, 40)}… (${val.length} chars)`
                                  : val;
                            return (
                              <td key={col} className={val === null || val === undefined ? 'cell-null' : undefined}>
                                {display}
                                {val !== null && val !== undefined && val.length > 40 && (
                                  <button type="button" className="cell-expand" onClick={() => toggleCell(key)} aria-expanded={isOpen} aria-label={`Toggle full value of ${col} row ${ri + 1}`}>
                                    {isOpen ? 'show less' : 'show all'}
                                  </button>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            <p className="repro-note">Columns the fixture omits take their schema defaults in PostgreSQL; only explicitly supplied values are listed here.</p>
          </div>

          <div className="result-section">
            <ErrorBlock error={ce.migrationError} label="PostgreSQL response — with the generated data (fresh-database verification)" />
            <p className="explanation explanation-below">{ce.explanation}</p>
          </div>

          <div className="result-section">
            <div className="repro-head">
              <h3>Reproduction SQL</h3>
              <span className="repro-actions">
                <button
                  type="button"
                  className="mini-btn"
                  onClick={async () => {
                    if (await copyText(ce.reproductionSql)) {
                      setCopiedRepro(true);
                      setTimeout(() => setCopiedRepro(false), 1600);
                    }
                  }}
                >
                  {copiedRepro ? 'Copied' : 'Copy SQL'}
                </button>
                <button type="button" className="mini-btn primary" onClick={() => download('migrationwitness-reproduction.sql', ce.reproductionSql, 'text/sql')}>
                  Download .sql
                </button>
                <button type="button" className="mini-btn" onClick={exportJson}>JSON</button>
                <button type="button" className="mini-btn" onClick={exportMarkdown}>Markdown report</button>
              </span>
            </div>
            <pre className="repro-sql" tabIndex={0}>{ce.reproductionSql}</pre>
            <p className="repro-note">Run it top to bottom against any PostgreSQL ≥ 14: the inserts succeed under the original schema, the migration then fails with the error above. Verified by MigrationWitness in two fresh databases{result.postgresVersion ? ` (PostgreSQL ${result.postgresVersion})` : ''}.</p>
          </div>
        </>
      )}

      {!ce && (
        <div className="export-row export-row-visible">
          <span className="micro-label">Export this result</span>
          <span className="repro-actions">
            <button type="button" className="mini-btn" onClick={exportJson}>Download JSON</button>
            <button type="button" className="mini-btn" onClick={exportMarkdown}>Download Markdown</button>
          </span>
        </div>
      )}
      {result.outcome !== 'counterexample-found' && (
        <div className="result-section">
          {(result.schemaError || result.emptyDb.error || result.firstRejection) && (
            <ErrorBlock
              error={result.schemaError ?? result.emptyDb.error ?? result.firstRejection!}
              label={
                result.outcome === 'invalid-schema'
                  ? 'PostgreSQL response — original schema'
                  : result.outcome === 'migration-fails-empty'
                    ? 'PostgreSQL response — baseline'
                    : 'First candidate rejection by the original schema'
              }
            />
          )}
          {result.outcome === 'no-counterexample' && (
            <div className="next-actions">
              <p className="micro-label">Next actions</p>
              <ul>
                <li>Increase the search budget or change the seed, then run again.</li>
                <li>Re-read the limitations below — locking, scale, and unsupported constructs are not covered.</li>
              </ul>
            </div>
          )}
          {result.outcome === 'inconclusive' && (
            <div className="next-actions">
              <p className="micro-label">Why inconclusive</p>
              <ul>
                <li>Every generated dataset was rejected by existing constraints, so the migration was never tested against valid data.</li>
                <li>Try a schema variant without the blocking CHECK, or accept that this search cannot reach a verdict here.</li>
              </ul>
            </div>
          )}
        </div>
      )}

      <details className="diagnostics">
        <summary>Search ledger &amp; diagnostics</summary>
      <div className="result-section">
        <h3>Search ledger</h3>
        <dl className="stats-grid mono">
          <div><dt>Generated</dt><dd>{stats.generated}</dd></div>
          <div><dt>Attempted</dt><dd>{stats.attempted}</dd></div>
          <div><dt>Rejected by schema</dt><dd>{stats.rejectedBySchema}</dd></div>
          <div><dt>Valid datasets</dt><dd>{stats.validDatasets}</dd></div>
          <div><dt>Migration executions</dt><dd>{stats.migrationExecutions}</dd></div>
          <div><dt>Minimization attempts</dt><dd>{stats.minimizationAttempts}</dd></div>
          <div><dt>Fresh-DB verification</dt><dd>{result.finalVerification.performed ? (result.finalVerification.ok ? 'passed' : 'failed') : '—'}</dd></div>
          <div><dt>Elapsed</dt><dd>{(result.elapsedMs / 1000).toFixed(2)}s</dd></div>
        </dl>
      </div>

      {result.targetedHints.length > 0 && (
        <div className="result-section">
          <h3>Migration hints targeted <span className="section-note">(prioritization only — causes above come from PostgreSQL errors)</span></h3>
          <ul className="hint-list mono">
            {result.targetedHints.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        </div>
      )}

      <footer className="result-meta mono">
        <span>engine {result.engineVersion}</span>
        {result.postgresVersion && <span>PostgreSQL {result.postgresVersion}</span>}
        <span>seed {result.seed}</span>
        <span>budget {result.budget}</span>
        {catalogNo ? <span>record MW-{String(catalogNo).padStart(4, '0')}</span> : null}
      </footer>
      {result.notes.map((n) => (
        <p className="result-note" key={n}>{n}</p>
      ))}
      </details>
    </section>
  );
}

type StationState = 'pending' | 'active' | 'done';

/**
 * Custody rail: schema → specimens → migration → verdict, driven by real
 * progress/result state. Completed stations use the accent (not "success
 * green"); only the verdict station takes the verdict's semantic colour,
 * and the migration station reflects the actual baseline outcome.
 */
function CustodyRail({ status, progress, result }: { status: Status; progress: ProgressEvent | null; result: AnalysisResult | null }) {
  const phase = progress?.phase;
  const inPhase = (...ps: string[]) => phase !== undefined && ps.includes(phase);
  const schemaState: StationState =
    status === 'running' && (phase === 'init' || phase === 'schema') ? 'active'
    : status === 'done' || inPhase('empty', 'generating', 'testing', 'reducing', 'verify') ? 'done' : 'pending';
  const specimenState: StationState =
    status === 'running' && inPhase('generating', 'testing', 'reducing') ? 'active'
    : status === 'done' || phase === 'verify' ? 'done' : 'pending';
  const migrationState: StationState =
    status === 'running' && inPhase('empty', 'testing') ? 'active'
    : status === 'done' || inPhase('generating', 'reducing', 'verify') ? 'done' : 'pending';
  const verdictState: StationState =
    status === 'running' && phase === 'verify' ? 'active' : status === 'done' && result ? 'done' : 'pending';

  const detail: Record<string, string> = {
    Schema: schemaState === 'done' ? 'applied' : schemaState === 'active' ? 'applying…' : '',
    Specimens:
      specimenState === 'active' ? 'searching…'
      : specimenState === 'done' && result ? `${result.stats.validDatasets} valid`
      : specimenState === 'done' ? 'searched' : '',
    Migration:
      migrationState === 'active' ? (phase === 'empty' ? 'baseline…' : 'executing…')
      : migrationState === 'done' && result ? ((result.emptyDb.status ?? (result.emptyDb.ok ? 'passed' : 'failed')) === 'passed' ? 'baseline passed' : (result.emptyDb.status ?? '') === 'failed' ? 'baseline failed' : `baseline ${result.emptyDb.status ?? 'unknown'}`)
      : '',
    Verdict:
      verdictState === 'active' ? 'verifying…'
      : verdictState === 'done' && result ? result.outcome.replace(/-/g, ' ')
      : '',
  };
  const verdictTone = result?.outcome === 'counterexample-found' ? 'fail' : result?.outcome === 'no-counterexample' ? 'warn' : 'warn';
  const stations: { label: string; state: StationState }[] = [
    { label: 'Schema', state: schemaState },
    { label: 'Specimens', state: specimenState },
    { label: 'Migration', state: migrationState },
    { label: 'Verdict', state: verdictState },
  ];
  return (
    <ol className="custody-rail custody-rail-inpanel" aria-label="Analysis custody chain">
      {stations.map((st, i) => (
        <li key={st.label} className={`custody-station is-${st.state}${st.label === 'Verdict' && st.state === 'done' ? ` custody-verdict-${verdictTone}` : ''}${st.label === 'Migration' && st.state === 'done' && result ? ` custody-migration-${result.emptyDb.ok ? 'pass' : 'bad'}` : ''}`}>
          <span className="custody-dot" aria-hidden="true" />
          <span className="custody-text">
            <span className="custody-label">{st.label}</span>
            {detail[st.label] && <span className="custody-detail">{detail[st.label]}</span>}
          </span>
          {i < stations.length - 1 && <span className="custody-link" aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );
}
