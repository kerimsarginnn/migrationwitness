import { introspect, CandidateGenerator, type Candidate } from './candidates';
import { parseHints, needsFreshDatabase } from './hints';
import { quoteIdent, splitStatements, sqlLiteral, stripComments } from './sql';
import {
  ENGINE_VERSION,
  toPgError,
  type AnalysisRequest,
  type AnalysisResult,
  type DbAdapter,
  type DbFactory,
  type PgErrorInfo,
  type ProgressEvent,
  type SearchStats,
} from './types';

const MAX_INPUT_CHARS = 200_000;
const MAX_STRING_GEN = 100_000;

interface TrialOutcome {
  insertOk: boolean;
  insertError?: PgErrorInfo;
  migrationError?: PgErrorInfo;
}

/**
 * SQLSTATEs that mean "execution was interrupted / resource-limited", never
 * "the data violates a constraint". 57014 = query_canceled (statement_timeout
 * or admin cancel), 55P03 = lock_not_available, 53300 = too_many_connections,
 * 53400 = configuration_limit_exceeded, 57000-series operator intervention.
 */
export const RESOURCE_CODES = new Set(['57014', '55P03', '53300', '53400']);
export function isResourceFailure(err: PgErrorInfo | undefined): boolean {
  return !!err && err.code !== undefined && RESOURCE_CODES.has(err.code);
}

/**
 * Stable identity of a failure mechanism: SQLSTATE + structural fields +
 * which migration statement failed. Repeated verification must reproduce
 * the SAME fingerprint — merely failing twice is not enough.
 */
export function failureFingerprint(err: PgErrorInfo, statementIndex?: number): string {
  return [
    err.code ?? '',
    err.constraint ?? '',
    err.schema ?? '',
    err.table ?? '',
    err.column ?? '',
    statementIndex === undefined ? '' : String(statementIndex),
  ].join('|');
}

function freshStats(): SearchStats {
  return {
    generated: 0,
    attempted: 0,
    rejectedBySchema: 0,
    validDatasets: 0,
    migrationExecutions: 0,
    migrationFailures: 0,
    minimizationAttempts: 0,
    finalVerificationAttempts: 0,
  };
}

/** Detect data statements inside the schema input itself. */
export function schemaHasData(schemaSql: string): boolean {
  const sql = stripComments(schemaSql);
  return /\b(insert\s+into|copy\s+\S+\s+from|truncate\s+(table\s+)?\S)\b/i.test(sql) ||
    /\bupdate\s+\S+\s+set\b/i.test(sql) ||
    /\bdelete\s+from\b/i.test(sql);
}

/**
 * Derive the failure category from the actual PostgreSQL error.
 * This — not the generator hint — is what the UI presents as the cause.
 */
export function categorizeError(err: PgErrorInfo, failingStatement?: string): { category: string; title: string; cause: string } {
  const where = [err.schema, err.table].filter(Boolean).join('.');
  const col = err.column ? `column "${err.column}"` : undefined;
  const target = [where, col].filter(Boolean).join(' ') || 'the target table';
  switch (err.code) {
    case '23502': {
      // Two different mechanisms share 23502. Attribute only with evidence:
      // the failing statement text and/or the verbatim message shape.
      const stmt = failingStatement ?? '';
      const addsColumn = /\badd\s+column\b/i.test(stmt);
      const setsNotNull = /set\s+not\s+null/i.test(stmt);
      // Message shape wins for multi-action ALTERs (both clauses present):
      // SET NOT NULL reports a violated constraint; ADD COLUMN ... NOT NULL
      // without a default reports "contains null values".
      if (setsNotNull && /violates not-null constraint/i.test(err.message)) {
        return {
          category: 'not-null-violation',
          title: 'Existing NULLs break the new NOT NULL constraint',
          cause: `PostgreSQL rejected the migration because ${col ?? 'a column'} on ${where || 'the table'} contains NULL values (SQLSTATE 23502${err.constraint ? `, constraint "${err.constraint}"` : ''}).`,
        };
      }
      if (addsColumn) {
        return {
          category: 'not-null-violation',
          title: 'Existing rows break a new NOT NULL column without a default',
          cause: `PostgreSQL rejected the migration statement "${stmt.trim().slice(0, 120)}" because the table already has rows and the new NOT NULL column has no default value for them: ${err.message} (SQLSTATE 23502).`,
        };
      }
      if (setsNotNull || /violates not-null constraint/i.test(err.message)) {
        return {
          category: 'not-null-violation',
          title: 'Existing NULLs break the new NOT NULL constraint',
          cause: `PostgreSQL rejected the migration because ${col ?? 'a column'} on ${where || 'the table'} contains NULL values (SQLSTATE 23502${err.constraint ? `, constraint "${err.constraint}"` : ''}).`,
        };
      }
      return {
        category: 'not-null-violation',
        title: 'Existing data breaks a NOT NULL requirement',
        cause: `PostgreSQL rejected the migration with a NOT NULL violation against the generated data: ${err.message} (SQLSTATE 23502). The exact statement is shown in the reproduction SQL.`,
      };
    }
    case '23505':
      return {
        category: 'unique-violation',
        title: 'Duplicate values break the new UNIQUE constraint',
        cause: `PostgreSQL rejected the migration because values that are distinct under the current schema collide under the new uniqueness rule${err.detail ? `: ${err.detail}` : ''} (SQLSTATE 23505).`,
      };
    case '23514':
      return {
        category: 'check-violation',
        title: 'An existing value violates the new CHECK constraint',
        cause: `PostgreSQL rejected the migration because an existing row violates the new CHECK constraint${err.constraint ? ` "${err.constraint}"` : ''} on ${target} (SQLSTATE 23514).`,
      };
    case '23503':
      return {
        category: 'foreign-key-violation',
        title: 'Orphan references break the new foreign key',
        cause: `PostgreSQL rejected the migration because existing rows reference parent records that do not exist${err.constraint ? ` (constraint "${err.constraint}")` : ''} (SQLSTATE 23503${err.detail ? `: ${err.detail}` : ''}).`,
      };
    case '23502 ':
      break;
    case '22001':
      return {
        category: 'string-too-long',
        title: 'Values longer than the new length break the narrowed column',
        cause: `PostgreSQL rejected the migration because an existing value is too long for the new type of ${col ?? 'a column'} on ${where || 'the table'} (SQLSTATE 22001).`,
      };
    case '22003':
      return {
        category: 'numeric-out-of-range',
        title: 'A value is out of range for the new type',
        cause: `PostgreSQL rejected the migration because an existing value cannot be represented in the new type${col ? ` of ${col}` : ''} (SQLSTATE 22003).`,
      };
    case '22P02':
    case '22007':
    case '22008':
      return {
        category: 'type-conversion-failure',
        title: 'A value cannot be converted to the new type',
        cause: `PostgreSQL rejected the migration because an existing value cannot be converted to the new type${col ? ` of ${col}` : ''}: ${err.message} (SQLSTATE ${err.code}).`,
      };
    case '55000':
    case '57014':
      return {
        category: 'execution-failure',
        title: 'Existing data makes the migration fail',
        cause: `PostgreSQL rejected the migration against the generated data: ${err.message} (SQLSTATE ${err.code}).`,
      };
    default:
      return {
        category: 'data-dependent-failure',
        title: 'Existing data breaks this migration',
        cause: `PostgreSQL rejected the migration against the generated data: ${err.message}${err.code ? ` (SQLSTATE ${err.code})` : ''}.`,
      };
  }
  return {
    category: 'data-dependent-failure',
    title: 'Existing data breaks this migration',
    cause: err.message,
  };
}

/**
 * Core analysis.
 *
 * A counterexample is claimed only after ALL of these pass:
 *  1. Search trials (rolled-back transactions) find inserts accepted by the
 *     original schema — with deferred constraints forced via
 *     `SET CONSTRAINTS ALL IMMEDIATE` — after which the migration fails.
 *  2. The minimized fixture is re-verified end-to-end in a FRESH database
 *     (no search state): schema applies, migration passes on the baseline,
 *     fixture inserts pass with deferred constraints checked, migration
 *     then fails. Only the error from step 2 is reported.
 * Nothing here is hardcoded to specific examples.
 */
export async function analyze(
  req: AnalysisRequest,
  dbFactory: DbFactory,
  onProgress?: (p: ProgressEvent) => void,
  signal?: AbortSignal,
): Promise<AnalysisResult> {
  const started = Date.now();
  const deadlineMs =
    req.deadlineMs !== undefined && Number.isFinite(req.deadlineMs)
      ? Math.min(Math.max(req.deadlineMs, 5_000), 600_000)
      : 150_000;
  const budget = Number.isFinite(req.budget)
    ? Math.min(Math.max(req.budget as number, 1), 200)
    : 48;
  const seed = req.seed ?? 42;
  const stats = freshStats();
  let baselineHasData = schemaHasData(req.schemaSql ?? '');
  let baselineLabel = baselineHasData
    ? 'baseline from schema input (contains data statements)'
    : 'empty database';

  const progress = (phase: ProgressEvent['phase'], message: string, planned = budget) =>
    onProgress?.({ phase, tested: stats.attempted, planned, message });

  const finish = (
    outcome: AnalysisResult['outcome'],
    title: string,
    summary: string,
    extra: Partial<AnalysisResult> = {},
  ): AnalysisResult => {
    const result: AnalysisResult = {
      outcome,
      title,
      summary,
      emptyDb: extra.emptyDb ?? { status: 'not-executed', ok: false },
      baselineHasData,
      baselineLabel,
      candidatesTested: stats.validDatasets,
      stats,
      elapsedMs: Date.now() - started,
      seed,
      budget,
      engineVersion: ENGINE_VERSION,
      runId: req.runId,
      finalVerification: extra.finalVerification ?? { performed: false, ok: false },
      targetedHints: [],
      notes: [],
      ...extra,
    };
    progress('done', title, Math.max(stats.attempted, 1));
    return result;
  };

  const timedOut = () => Date.now() - started > deadlineMs;

  if (!req.schemaSql?.trim()) {
    return finish('missing-input', 'No schema provided', 'Paste the existing schema SQL, then run the analysis again.', {
      schemaError: { message: 'Schema SQL is empty.' },
    });
  }
  if (!req.migrationSql?.trim()) {
    return finish('missing-input', 'No migration provided', 'Paste the proposed migration SQL, then run the analysis again.');
  }
  if (req.schemaSql.length > MAX_INPUT_CHARS || req.migrationSql.length > MAX_INPUT_CHARS) {
    return finish(
      'unsupported',
      'Input too large',
      `Schema or migration exceeds the ${MAX_INPUT_CHARS.toLocaleString()}-character safety limit. Split the schema into the tables relevant to this migration and try again.`,
    );
  }

  const hints = parseHints(req.migrationSql);
  const targetedHints = hints.map((h) => h.label);
  const freshMode = needsFreshDatabase(req.migrationSql);

  // ---- Probe database ----
  let db: DbAdapter | undefined;
  let postgresVersion: string | undefined;
  const armStatementTimeout = async (adapter: DbAdapter) =>
    adapter.exec(`SET statement_timeout = '10000'`).catch(() => undefined);

  try {
    progress('init', 'Initializing PostgreSQL…');
    db = await dbFactory();
    await armStatementTimeout(db);
    progress('schema', 'Applying original schema…');
    await db.exec(req.schemaSql);
  } catch (err) {
    const e = toPgError(err);
    if (db) await db.close().catch(() => undefined);
    if (!db) {
      return finish('db-init-failed', 'PostgreSQL could not start', `The in-browser PostgreSQL engine failed to initialize (${e.message}). This is an infrastructure failure, not a problem with your SQL. Reload the page and try again.`, { schemaError: e, targetedHints });
    }
    return finish('invalid-schema', 'Original schema could not be applied', 'The existing-schema SQL failed in PostgreSQL. Fix the schema first; no migration analysis was run.', {
      schemaError: e,
      targetedHints,
    });
  }

  const closeDb = async () => {
    if (db) await db.close().catch(() => undefined);
    db = undefined;
  };

  try {
    const v = await db.query<{ server_version?: string }>('SHOW server_version').catch(() => []);
    postgresVersion = v[0]?.server_version;
  } catch {
    postgresVersion = undefined;
  }

  let meta;
  try {
    meta = await introspect(db);
  } catch (err) {
    await closeDb();
    return finish('worker-failed', 'Schema introspection failed', `Could not read schema metadata from PostgreSQL: ${toPgError(err).message}. This is an internal failure, not a verdict on your migration.`, { postgresVersion, targetedHints });
  }
  // Baseline truth from the database itself, not regex over the input:
  // count actual rows the schema script produced (covers CTAS, function
  // seeds, INSERTs). Falls back to the regex heuristic on any failure.
  try {
    const countSql = meta.tables
      .map((t) => {
        const q = `${quoteIdent(t.schema)}.${quoteIdent(t.name)}`;
        return `SELECT count(*)::int AS c FROM ${q}`;
      })
      .join(' UNION ALL ');
    if (countSql) {
      const rows = await db.query<{ c: number }>(countSql);
      const total = rows.reduce((acc, r) => acc + Number(r.c || 0), 0);
      baselineHasData = total > 0;
      baselineLabel = baselineHasData
        ? 'baseline from schema input (contains data)'
        : 'empty database';
    }
  } catch {
    // keep regex-derived label
  }

  if (meta.tables.length === 0) {
    await closeDb();
    return finish('invalid-schema', 'Schema defines no tables', 'No tables were found after applying the schema. MigrationWitness needs at least one table to generate data for.', {
      schemaError: { message: 'No tables found in user schemas after applying schema SQL.' },
      postgresVersion,
      targetedHints,
    });
  }

  // Snapshot sequence state after the schema ran, so rollback trials can
  // restore it: nextval/setval are NOT transactional in PostgreSQL.
  const sequenceResets: string[] = [];
  try {
    const seqRows = await db.query<Record<string, unknown>>(
      `SELECT n.nspname AS schemaname, c.relname AS sequencename,
              s.seqstart AS seqstart, ps.last_value AS last_value
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_sequence s ON s.seqrelid = c.oid
       LEFT JOIN pg_sequences ps
         ON ps.schemaname = n.nspname AND ps.sequencename = c.relname
       WHERE c.relkind = 'S'
         AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')`,
    );
    for (const r of seqRows) {
      const qualified = `${quoteIdent(String(r.schemaname))}.${quoteIdent(String(r.sequencename))}`;
      if (r.last_value === null || r.last_value === undefined) {
        sequenceResets.push(`SELECT setval(${sqlLiteral(qualified)}, ${Number(r.seqstart) || 1}, false)`);
      } else {
        sequenceResets.push(`SELECT setval(${sqlLiteral(qualified)}, ${Number(r.last_value)}, true)`);
      }
    }
  } catch {
    // Best-effort: fresh-database final verification still guards claims.
  }
  const resetSequences = async () => {
    if (sequenceResets.length === 0 || !db) return;
    await db.exec(sequenceResets.join(';')).catch(() => undefined);
  };

  const notes: string[] = [];
  if (freshMode) {
    notes.push('This migration uses transactions/CONCURRENTLY, so every trial runs in a freshly created database.');
  }
  notes.push(
    'Search trials run in rolled-back transactions with sequence state restored to its post-schema snapshot between trials (nextval itself is not transactional); every reported counterexample is additionally re-verified end-to-end in a fresh database before it is claimed.',
  );
  if (baselineHasData) {
    notes.push('Your schema input contains data statements, so the baseline is "schema input as-is", not an empty database. Generated rows are added on top of it.');
  }

  /**
   * One trial on the probe DB (rollback path) or a fresh DB (freshMode).
   * Deferred constraints are forced IMMEDIATE after inserts so a fixture
   * is only "valid" when ALL original constraints actually hold.
   */
  const trial = async (statements: string[]): Promise<TrialOutcome> => {
    const runOn = async (adapter: DbAdapter): Promise<TrialOutcome> => {
      // Bound every statement (inserts + migration) so pathological SQL
      // (generate_series, recursive CTEs, pg_sleep) aborts instead of
      // occupying the worker until the main-thread watchdog fires.
      await adapter.exec(`SET statement_timeout = '10000'`).catch(() => undefined);
      for (const s of statements) {
        try {
          await adapter.exec(s);
        } catch (err) {
          return { insertOk: false, insertError: toPgError(err) };
        }
      }
      try {
        await adapter.exec('SET CONSTRAINTS ALL IMMEDIATE');
      } catch (err) {
        return { insertOk: false, insertError: toPgError(err) };
      }
      try {
        await adapter.exec(req.migrationSql);
        return { insertOk: true };
      } catch (err) {
        return { insertOk: true, migrationError: toPgError(err) };
      }
    };

    if (freshMode) {
      const fresh = await dbFactory();
      try {
        await armStatementTimeout(fresh);
        await fresh.exec(req.schemaSql);
        return await runOn(fresh);
      } finally {
        await fresh.close().catch(() => undefined);
      }
    }
    await db!.exec('BEGIN');
    try {
      const r = await runOn(db!);
      await db!.exec('ROLLBACK').catch(() => undefined);
      await resetSequences();
      return r;
    } catch (err) {
      await db!.exec('ROLLBACK').catch(() => undefined);
      await resetSequences();
      throw err;
    }
  };

  /**
   * Fresh-database end-to-end verification of a minimized fixture.
   * Baseline and fixture checks each run TWICE in independent databases,
   * replaying schema and migration statement-by-statement (matching the
   * exported reproduction contract). The two fixture failures must share
   * the same failure fingerprint (SQLSTATE|constraint|schema|table|
   * column|statement-index) — merely failing twice is not accepted.
   * Resource-limit failures (57014 etc.) are never treated as verified.
   */
  interface VerifyOutcome {
    ok: boolean;
    baselineOk: boolean;
    error?: PgErrorInfo;
    fingerprint?: string;
    failingStatement?: string;
    fingerprintMismatch?: boolean;
    resourceError?: PgErrorInfo;
  }

  const execScriptTracked = async (
    adapter: DbAdapter,
    script: string,
  ): Promise<{ failedAt: number; error: PgErrorInfo }> => {
    const stmts = splitStatements(script);
    for (let i = 0; i < stmts.length; i++) {
      try {
        await adapter.exec(stmts[i]);
      } catch (err) {
        return { failedAt: i, error: toPgError(err) };
      }
    }
    return { failedAt: -1, error: undefined as unknown as PgErrorInfo };
  };

  const verifyFresh = async (statements: string[]): Promise<VerifyOutcome> => {
    const migrationStmts = splitStatements(req.migrationSql);
    const baselinePasses = async (): Promise<{ ok: boolean; resourceError?: PgErrorInfo }> => {
      stats.finalVerificationAttempts++;
      const base = await dbFactory();
      try {
        await armStatementTimeout(base);
        const r = await execScriptTracked(base, req.schemaSql);
        if (r.failedAt >= 0) return { ok: false };
        const m = await execScriptTracked(base, req.migrationSql);
        if (m.failedAt >= 0) {
          return { ok: false, resourceError: isResourceFailure(m.error) ? m.error : undefined };
        }
        return { ok: true };
      } catch {
        return { ok: false };
      } finally {
        await base.close().catch(() => undefined);
      }
    };
    const fixtureFails = async (): Promise<{ failed: boolean; error?: PgErrorInfo; fingerprint?: string; failingStatement?: string }> => {
      stats.finalVerificationAttempts++;
      const fresh = await dbFactory();
      try {
        await armStatementTimeout(fresh);
        const r = await execScriptTracked(fresh, req.schemaSql);
        if (r.failedAt >= 0) return { failed: false };
        try {
          for (const stmt of statements) await fresh.exec(stmt);
          await fresh.exec('SET CONSTRAINTS ALL IMMEDIATE');
        } catch {
          // Fixture not valid under replay semantics (e.g. deferred FK
          // enforced at autocommit) — not a verification infrastructure
          // failure; the fixture simply does not reproduce as verified.
          return { failed: false };
        }
        const m = await execScriptTracked(fresh, req.migrationSql);
        if (m.failedAt < 0) return { failed: false };
        return {
          failed: true,
          error: m.error,
          fingerprint: failureFingerprint(m.error, m.failedAt),
          failingStatement: migrationStmts[m.failedAt],
        };
      } finally {
        await fresh.close().catch(() => undefined);
      }
    };

    const b1 = await baselinePasses();
    if (b1.resourceError) return { ok: false, baselineOk: false, resourceError: b1.resourceError };
    if (!b1.ok) return { ok: false, baselineOk: false };
    const b2 = await baselinePasses();
    if (b2.resourceError) return { ok: false, baselineOk: false, resourceError: b2.resourceError };
    if (!b2.ok) return { ok: false, baselineOk: false };
    const first = await fixtureFails();
    if (!first.failed || !first.error) return { ok: false, baselineOk: true };
    if (isResourceFailure(first.error)) return { ok: false, baselineOk: true, resourceError: first.error };
    const second = await fixtureFails();
    if (!second.failed || !second.error) return { ok: false, baselineOk: true };
    if (isResourceFailure(second.error)) return { ok: false, baselineOk: true, resourceError: second.error };
    if (first.fingerprint !== second.fingerprint) {
      return { ok: false, baselineOk: true, fingerprintMismatch: true, error: first.error, fingerprint: first.fingerprint };
    }
    return { ok: true, baselineOk: true, error: first.error, fingerprint: first.fingerprint, failingStatement: first.failingStatement };
  };

  // ---- Baseline migration test ----
  progress('empty', `Running migration against the baseline (${baselineLabel})…`);
  let emptyDb: AnalysisResult['emptyDb'];
  try {
    const r = await trial([]);
    emptyDb = r.migrationError
      ? { status: isResourceFailure(r.migrationError) ? 'interrupted' : 'failed', ok: false, error: r.migrationError }
      : { status: 'passed', ok: true };
  } catch (err) {
    const e = toPgError(err);
    emptyDb = { status: isResourceFailure(e) ? 'interrupted' : 'failed', ok: false, error: e };
  }
  if (emptyDb.status === 'interrupted') {
    await closeDb();
    return finish(
      'timeout',
      'Baseline execution hit a resource limit',
      `The migration was interrupted by an execution limit (SQLSTATE ${emptyDb.error?.code}) against the baseline — for example the per-statement timeout. That is a performance observation, not a data-integrity verdict: no counterexample claim is made. Try a smaller migration or schema.`,
      { emptyDb, postgresVersion, targetedHints, notes },
    );
  }
  if (!emptyDb.ok) {
    await closeDb();
    return finish(
      'migration-fails-empty',
      'Migration fails even without generated data',
      `The migration does not succeed against the baseline (${baselineLabel}), so there is no data-dependent failure to hunt for. The PostgreSQL error from the baseline run is shown below — this usually means a syntax error, a missing object, or a data-independent constraint problem.`,
      { emptyDb, postgresVersion, targetedHints, notes },
    );
  }

  // ---- Generate + search ----
  progress('generating', hints.length ? `Targeting ${hints.length} migration hint(s)…` : 'No specific hints — probing boundaries…');
  const generator = new CandidateGenerator(meta, seed);
  let candidates;
  try {
    candidates = generator.generate(hints, budget);
  } catch (err) {
    await closeDb();
    return finish('worker-failed', 'Candidate generation failed', `Generating candidate records failed internally: ${toPgError(err).message}. No verdict was reached.`, {
      emptyDb, postgresVersion, targetedHints, notes,
    });
  }
  stats.generated = candidates.length;
  notes.push(
    `Generated ${candidates.length} candidate record set(s) from live schema metadata${hints.length ? `, prioritized by ${hints.length} migration hint(s)` : ''}. Search budget counts attempted datasets; only datasets accepted by the original schema execute the migration.`,
  );

  let found: { candidate: Candidate; error: PgErrorInfo } | undefined;
  let firstRejection: PgErrorInfo | undefined;

  for (const candidate of candidates) {
    if (stats.attempted >= budget) break;
    if (signal?.aborted) {
      await closeDb();
      return finish('interrupted', 'Analysis interrupted', 'The analysis was cancelled before it finished. No verdict was reached.', {
        emptyDb, postgresVersion, targetedHints, notes, firstRejection,
      });
    }
    if (timedOut()) {
      await closeDb();
      return finish('timeout', 'Analysis timed out', `The analysis exceeded its ${Math.round(deadlineMs / 1000)}s deadline after ${stats.attempted} attempted dataset(s). No verdict was reached; a smaller schema or a lower budget may finish sooner.`, {
        emptyDb, postgresVersion, targetedHints, notes, firstRejection,
      });
    }
    stats.attempted++;
    progress('testing', `Testing: ${candidate.label} (${stats.validDatasets} valid so far)`, Math.min(candidates.length, budget));
    let r: TrialOutcome;
    try {
      r = await trial(candidate.statements);
    } catch (err) {
      await closeDb();
      return finish('worker-failed', 'Analysis execution failed', `PostgreSQL execution failed mid-analysis: ${toPgError(err).message}. This is an internal failure, not a migration verdict.`, {
        emptyDb, postgresVersion, targetedHints, notes, firstRejection,
      });
    }
    if (!r.insertOk) {
      stats.rejectedBySchema++;
      if (!firstRejection && r.insertError) firstRejection = r.insertError;
      continue;
    }
    if (r.migrationError && isResourceFailure(r.migrationError)) {
      await closeDb();
      return finish(
        'timeout',
        'Execution limit reached during search',
        `A candidate trial was interrupted by an execution limit (SQLSTATE ${r.migrationError.code}: ${r.migrationError.message}) instead of failing on data integrity. Timeout is not a verified counterexample — no claim is made. The offending trial may indicate a performance problem worth investigating separately.`,
        { emptyDb, postgresVersion, targetedHints, notes, firstRejection },
      );
    }
    stats.validDatasets++;
    stats.migrationExecutions++;
    if (r.migrationError) {
      stats.migrationFailures++;
      found = { candidate, error: r.migrationError };
      break;
    }
  }

  if (!found) {
    await closeDb();
    const rejectionRate = stats.attempted > 0 ? stats.rejectedBySchema / stats.attempted : 0;
    if (stats.validDatasets === 0) {
      return finish(
        'inconclusive',
        'Inconclusive: no valid candidate datasets',
        `Generated ${stats.generated} candidate set(s) and attempted ${stats.attempted}, but the original schema rejected every one — so the migration was never actually tested against valid data. First rejection: ${firstRejection?.message ?? 'unknown'}. This usually means existing constraints (CHECK, foreign keys, short VARCHARs) defeat the generated filler values. No verdict is claimed.`,
        { emptyDb, postgresVersion, targetedHints, notes, firstRejection },
      );
    }
    const coverageNote =
      rejectionRate > 0.5
        ? ` Limited coverage: ${stats.rejectedBySchema}/${stats.attempted} candidates were rejected by the original schema before the migration ran.`
        : '';
    return finish(
      'no-counterexample',
      'No counterexample found within the search budget',
      `Executed the migration against ${stats.validDatasets} valid generated dataset(s) (${stats.attempted} attempted, ${stats.rejectedBySchema} rejected by the original schema) and none broke it.${coverageNote} This is NOT proof the migration is safe — a different dataset, a larger table, concurrent writes, or a construct outside the supported categories could still fail. Raise the budget, change the seed, or narrow the schema to search deeper.`,
      { emptyDb, postgresVersion, targetedHints, notes, firstRejection },
    );
  }

  // ---- Minimize (bounded, cancellation-aware, same-error preference) ----
  progress('reducing', 'Minimizing the reproducing record set…');
  let rows = found.candidate.rows;
  let statements = found.candidate.statements;
  let currentError = found.error;
  reduceLoop: for (let i = rows.length - 1; i >= 0; i--) {
    if (rows.length <= 1) break;
    if (signal?.aborted || timedOut()) break;
    const subsetRows = rows.filter((_, idx) => idx !== i);
    const subsetStatements = statements.filter((_, idx) => idx !== i);
    stats.minimizationAttempts++;
    try {
      const r = await trial(subsetStatements);
      // Accept the reduction only if it is still valid AND fails with the
      // same SQLSTATE as the original failure (same failure identity).
      if (r.insertOk && r.migrationError && ((r.migrationError.code !== undefined && r.migrationError.code === currentError.code) || (r.migrationError.code === undefined && r.migrationError.message === currentError.message))) {
        rows = subsetRows;
        statements = subsetStatements;
        currentError = r.migrationError;
      }
    } catch {
      break reduceLoop;
    }
  }
  await closeDb();

  // ---- Mandatory fresh-database final verification ----
  progress('verify', 'Independently verifying the fixture in a fresh database…');
  let verification: VerifyOutcome;
  try {
    verification = await verifyFresh(statements);
  } catch (err) {
    return finish('worker-failed', 'Final verification could not run', `The search found a candidate failure, but the mandatory fresh-database verification itself failed to execute (${toPgError(err).message}). No verified counterexample is claimed.`, {
      emptyDb, postgresVersion, targetedHints, notes, firstRejection,
      finalVerification: { performed: true, ok: false },
    });
  }
  if (verification.resourceError) {
    return finish(
      'timeout',
      'Verification hit an execution limit',
      `Fresh-database verification was interrupted by a resource limit (SQLSTATE ${verification.resourceError.code}: ${verification.resourceError.message}). An interrupted statement is not a verified data-dependent failure, so no counterexample is claimed.`,
      {
        emptyDb, postgresVersion, targetedHints, notes, firstRejection,
        finalVerification: { performed: true, ok: false },
      },
    );
  }
  if (verification.fingerprintMismatch) {
    return finish(
      'inconclusive',
      'Failure could not be reproduced consistently',
      `The fixture failed in two fresh databases, but with different failure fingerprints (${verification.fingerprint ?? 'mismatch'}), so the failures may be unrelated (nondeterministic migration, volatile functions, or session-coupled behaviour). No verified counterexample is claimed.`,
      {
        emptyDb, postgresVersion, targetedHints, notes, firstRejection,
        finalVerification: { performed: true, ok: false },
      },
    );
  }
  if (!verification.ok || !verification.error) {
    return finish(
      'inconclusive',
      'Candidate failure could not be independently reproduced',
      verification.baselineOk
        ? 'The search found data that appeared to break the migration, but in a fresh database the minimized fixture did not reproduce the failure (it may have depended on execution state that differs between search trials and independent replay: sequences, session settings, or statement semantics such as SET LOCAL). No verified counterexample is claimed — this is inconclusive, not a pass.'
        : 'In a fresh database the migration no longer succeeds on the baseline alone, so the failure cannot be attributed to generated data. No verified counterexample is claimed.',
      {
        emptyDb, postgresVersion, targetedHints, notes, firstRejection,
        finalVerification: { performed: true, ok: false },
      },
    );
  }

  // Volatile/nondeterministic constructs -- in the migration OR hidden in
  // schema-defined functions/triggers -- and session coupling
  // (set_config, advisory locks, temp tables) undermine any determinism
  // claim: even two matching fingerprints can coincide, and stored rows
  // may not be the cause.
  const combinedSql = stripComments(`${req.schemaSql}\n${req.migrationSql}`);
  const volatileMatch =
    combinedSql.match(
      /\b(random|setseed|clock_timestamp|timeofday|txid_current|nextval|setval|pg_sleep|set_config|pg_advisory_lock)\s*\(/i,
    ) ?? combinedSql.match(/\bcreate\s+(global\s+|local\s+)?temp\b/i);
  if (volatileMatch) {
    return finish(
      'inconclusive',
      'Volatile or session-coupled SQL — determinism not established',
      `The fixture failed twice in fresh databases, but the analyzed SQL uses ${volatileMatch[0]} (possibly inside a schema-defined function or trigger). Repeated execution cannot prove determinism for volatile constructs, and session-coupled side effects mean stored rows may not be the cause. No verified counterexample is claimed. Remove or pin the volatile/session construct, then re-run.`,
      {
        emptyDb, postgresVersion, targetedHints, notes, firstRejection,
        finalVerification: { performed: true, ok: true },
      },
    );
  }

  const verifiedError = verification.error;
  const { category, title, cause } = categorizeError(verifiedError, verification.failingStatement);
  const affected = [...new Set([...rows.map((r) => r.table), ...(verifiedError.table ? [verifiedError.table] : [])])];
  const reproductionSql = [
    '-- MigrationWitness reproduction fixture (independently verified in two fresh databases)',
    `-- Engine ${ENGINE_VERSION}${postgresVersion ? `, PostgreSQL ${postgresVersion}` : ''}, seed ${seed}.`,
    `-- Inserts are accepted by the original schema (deferred constraints checked);`,
    `-- the migration then fails with SQLSTATE ${verifiedError.code ?? '?'}: ${verifiedError.message}`,
    '-- Replay contract: execute statements sequentially in autocommit mode',
    '-- (e.g. psql -f WITHOUT wrapping everything in one transaction),',
    '-- top to bottom. Transaction-control migrations (BEGIN/COMMIT) keep',
    '-- their own semantics. Failure fingerprint must match the result.',
    '',
    '-- 1) Original schema',
    req.schemaSql.trim(),
    '',
    '-- 2) Existing data (valid under the original schema)',
    ...statements,
    '',
    '-- 3) Proposed migration (fails against the data above)',
    req.migrationSql.trim(),
    '',
  ].join('\n');

  const explanation = [
    cause,
    '',
    `What the generator attempted: ${found.candidate.label} (strategy "${found.candidate.kind}"). The cause above is derived from the actual PostgreSQL error, not from that strategy.`,
  ].join('\n');

  return finish(
    'counterexample-found',
    title,
    `The migration succeeds against the baseline (${baselineLabel}) but fails once these ${rows.length} valid record(s) exist in ${affected.join(', ')}. Reproduced independently in two fresh PostgreSQL databases${verifiedError.code ? ` (SQLSTATE ${verifiedError.code})` : ''}.`,
    {
      emptyDb,
      postgresVersion,
      targetedHints,
      notes,
      firstRejection,
      finalVerification: { performed: true, ok: true },
      generatorAttempt: found.candidate.label,
      counterexample: {
        category,
        strategy: found.candidate.kind,
        title,
        explanation,
        affectedTables: affected,
        statements,
        rows: rows.map((r) => ({
          table: r.table,
          values: Object.fromEntries(
            Object.entries(r.values).map(([k, v]) => [k, v === null ? null : String(v)]),
          ) as Record<string, string | null>,
        })),
        migrationError: verifiedError,
        failureFingerprint: verification.fingerprint,
        reproductionSql,
      },
    },
  );
}

export { MAX_STRING_GEN };
