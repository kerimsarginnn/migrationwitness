import { useState } from 'react';
import type { AnalysisResult, PgErrorInfo, ProgressEvent } from '../engine/types';

type Status = 'idle' | 'running' | 'done';

function verdictFor(result: AnalysisResult): { chip: string; tone: 'fail' | 'pass' | 'warn'; sentence: string } {
  switch (result.outcome) {
    case 'counterexample-found':
      return {
        chip: 'BREAKS — VERIFIED',
        tone: 'fail',
        sentence: result.title,
      };
    case 'no-counterexample':
      return { chip: 'NO BREAK FOUND', tone: 'pass', sentence: result.title };
    case 'invalid-schema':
      return { chip: 'NOT VERIFIED', tone: 'warn', sentence: 'Original schema could not be applied' };
    case 'migration-fails-empty':
      return { chip: 'FAILS WITHOUT DATA', tone: 'warn', sentence: result.title };
    case 'unsupported':
      return { chip: 'NOT VERIFIED', tone: 'warn', sentence: result.title };
    case 'interrupted':
      return { chip: 'NOT VERIFIED', tone: 'warn', sentence: 'Analysis interrupted' };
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

interface Props {
  status: Status;
  result: AnalysisResult | null;
  progress: ProgressEvent | null;
  elapsedMs: number;
}

export default function Results({ status, result, progress, elapsedMs }: Props) {
  const [copiedRepro, setCopiedRepro] = useState(false);

  if (status === 'idle' && !result) {
    return (
      <section className="results-panel" aria-label="Results">
        <p className="micro-label">Verdict</p>
        <div className="verdict-taxonomy">
          <div className="vt-row">
            <span className="chip chip-fail">BREAKS — VERIFIED</span>
            <span>Real PostgreSQL executed both steps: the generated rows are accepted by your schema, then the migration fails on them.</span>
          </div>
          <div className="vt-row">
            <span className="chip chip-pass">NO BREAK FOUND</span>
            <span>Generated candidates ran and none broke the migration. This is <strong>not</strong> a safety proof — it is bounded by the search budget and supported categories.</span>
          </div>
          <div className="vt-row">
            <span className="chip chip-warn">NOT VERIFIED</span>
            <span>The schema or migration could not run at all. The real PostgreSQL error is shown — nothing is guessed.</span>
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
        <p className="micro-label">Analysis running</p>
        <div className="run-steps" role="status" aria-live="polite">
          <p className="run-step active">{progress?.message ?? 'Starting PostgreSQL in a Web Worker…'}</p>
          {progress?.phase !== 'schema' && <p className="run-step done">Original schema applied</p>}
          {progress && progress.phase !== 'schema' && progress.phase !== 'empty' && (
            <p className="run-step done">Migration passes on an empty database — now probing with generated data</p>
          )}
        </div>
        <div className="progress-track" aria-hidden="true">
          <div className="progress-fill" style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
        <p className="run-meta mono">
          {progress ? `${progress.tested} / ${progress.planned} candidates` : 'starting…'} · {(elapsedMs / 1000).toFixed(1)}s
        </p>
      </section>
    );
  }

  if (!result) return null;
  const v = verdictFor(result);
  const ce = result.counterexample;

  const downloadRepro = () => {
    if (!ce) return;
    const blob = new Blob([ce.reproductionSql], { type: 'text/sql' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'migrationwitness-reproduction.sql';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="results-panel" aria-label="Results">
      <div className={`verdict verdict-${v.tone}`} role="status">
        <span className={`chip chip-${v.tone}`}>{v.chip}</span>
        <div>
          <h2 className="verdict-title">{v.sentence}</h2>
          <p className="verdict-summary">{result.summary}</p>
        </div>
      </div>

      <div className="empty-vs">
        <div className={`ev-card ${result.emptyDb.ok ? 'ok' : 'bad'}`}>
          <p className="micro-label">Empty database</p>
          <p className="ev-state">{result.emptyDb.ok ? 'Migration succeeds' : 'Migration fails'}</p>
          <p className="ev-note">{result.emptyDb.ok ? 'No rows exist yet.' : 'Fails before any data is involved.'}</p>
        </div>
        <div className={`ev-card ${ce ? 'bad' : result.outcome === 'no-counterexample' ? 'ok' : 'neutral'}`}>
          <p className="micro-label">With generated data</p>
          <p className="ev-state">{ce ? 'Migration fails' : result.outcome === 'no-counterexample' ? 'No break found' : '—'}</p>
          <p className="ev-note">
            {ce ? `${ce.rows.length} valid record(s) in ${ce.affectedTables.join(', ')}.` : result.outcome === 'no-counterexample' ? `${result.candidatesTested} candidate set(s) tested.` : 'See error below.'}
          </p>
        </div>
      </div>

      {ce && (
        <>
          <div className="result-section">
            <h3>
              Counterexample rows <span className="section-note">accepted by the original schema · minimized</span>
            </h3>
            <p className="explanation">{ce.explanation}</p>
            <div className="rows-table-wrap">
              <table className="rows-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Table</th>
                    {Object.keys(ce.rows[0]?.values ?? {}).map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ce.rows.map((r, i) => (
                    <tr key={i}>
                      <td className="row-idx">{i + 1}</td>
                      <td className="row-table">{r.table}</td>
                      {Object.entries(r.values).map(([col, val]) => (
                        <td key={col} className={val === 'NULL' ? 'cell-null' : val.length > 40 ? 'cell-long' : undefined} title={val.length > 40 ? `${val.length} chars` : undefined}>
                          {val === 'NULL' ? 'NULL' : val.length > 40 ? `${val.slice(0, 40)}… (${val.length} chars)` : val}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="result-section">
            <ErrorBlock error={ce.migrationError} label="PostgreSQL response — with the generated data" />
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
                <button type="button" className="mini-btn" onClick={downloadRepro}>
                  Download .sql
                </button>
              </span>
            </div>
            <pre className="repro-sql" tabIndex={0}>{ce.reproductionSql}</pre>
            <p className="repro-note">Run it top to bottom against any PostgreSQL ≥ 14: the inserts succeed, the migration fails with the error above.</p>
          </div>
        </>
      )}

      {result.outcome === 'invalid-schema' && result.schemaError && (
        <div className="result-section">
          <ErrorBlock error={result.schemaError} label="PostgreSQL response — original schema" />
        </div>
      )}
      {result.outcome === 'migration-fails-empty' && result.emptyDb.error && (
        <div className="result-section">
          <ErrorBlock error={result.emptyDb.error} label="PostgreSQL response — empty database" />
        </div>
      )}

      {result.targetedHints.length > 0 && (
        <div className="result-section">
          <h3>Migration hints targeted</h3>
          <ul className="hint-list mono">
            {result.targetedHints.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        </div>
      )}

      <footer className="result-meta mono">
        <span>{result.candidatesTested} candidates tested</span>
        <span>budget {result.budget}</span>
        <span>seed {result.seed}</span>
        <span>{(result.elapsedMs / 1000).toFixed(2)}s</span>
        <span>PostgreSQL (PGlite, in-browser)</span>
      </footer>
      {result.notes.map((n) => (
        <p className="result-note" key={n}>{n}</p>
      ))}
    </section>
  );
}
