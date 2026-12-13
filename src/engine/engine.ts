import { introspect, CandidateGenerator, type Candidate } from './candidates';
import { parseHints, needsFreshDatabase } from './hints';
import {
  toPgError,
  type AnalysisRequest,
  type AnalysisResult,
  type DbAdapter,
  type DbFactory,
  type PgErrorInfo,
  type ProgressEvent,
} from './types';

interface TrialOutcome {
  insertOk: boolean;
  insertError?: PgErrorInfo;
  migrationError?: PgErrorInfo;
}

/**
 * Core analysis. A counterexample is only claimed when:
 *  1. the candidate INSERTs are accepted by the ORIGINAL schema, and
 *  2. the proposed migration then fails in a real PostgreSQL execution.
 * Nothing here is hardcoded to specific examples.
 */
export async function analyze(
  req: AnalysisRequest,
  dbFactory: DbFactory,
  onProgress?: (p: ProgressEvent) => void,
  signal?: AbortSignal,
): Promise<AnalysisResult> {
  const started = Date.now();
  const budget = Math.min(Math.max(req.budget ?? 48, 1), 200);
  const seed = req.seed ?? 42;
  const base: Pick<AnalysisResult, 'candidatesTested' | 'seed' | 'budget' | 'targetedHints' | 'notes'> = {
    candidatesTested: 0,
    seed,
    budget,
    targetedHints: [],
    notes: [],
  };
  const done = (r: AnalysisResult): AnalysisResult => {
    onProgress?.({ phase: 'done', tested: r.candidatesTested, planned: budget, message: r.title });
    return r;
  };
  const finish = (
    outcome: AnalysisResult['outcome'],
    title: string,
    summary: string,
    extra: Partial<AnalysisResult> = {},
  ): AnalysisResult =>
    done({
      outcome,
      title,
      summary,
      emptyDb: extra.emptyDb ?? { ok: false },
      elapsedMs: Date.now() - started,
      ...base,
      ...extra,
    } as AnalysisResult);

  if (!req.schemaSql.trim()) {
    return finish('invalid-schema', 'No schema provided', 'Paste the existing schema SQL, then run the analysis again.', {
      schemaError: { message: 'Schema SQL is empty.' },
    });
  }
  if (!req.migrationSql.trim()) {
    return finish('migration-fails-empty', 'No migration provided', 'Paste the proposed migration SQL, then run the analysis again.');
  }

  const hints = parseHints(req.migrationSql);
  base.targetedHints = hints.map((h) => h.label);
  const freshMode = needsFreshDatabase(req.migrationSql);
  if (freshMode) {
    base.notes.push(
      'This migration uses transactions/CONCURRENTLY, so each trial runs in a freshly created database instead of a rolled-back transaction.',
    );
  }

  // ---- Probe database: validate schema, introspect, test empty migration ----
  let db: DbAdapter;
  try {
    onProgress?.({ phase: 'schema', tested: 0, planned: budget, message: 'Applying original schema…' });
    db = await dbFactory();
    await db.exec(req.schemaSql);
  } catch (err) {
    return finish('invalid-schema', 'Original schema could not be applied', 'The existing-schema SQL failed in PostgreSQL. Fix the schema first; no migration analysis was run.', {
      schemaError: toPgError(err),
    });
  }

  // Captured tables include quoted/mixed-case names; candidates were generated
  // from live metadata, so they agree with the database.
  let meta;
  try {
    meta = await introspect(db);
  } catch (err) {
    await db.close().catch(() => undefined);
    return finish('interrupted', 'Schema introspection failed', `Could not read schema metadata: ${toPgError(err).message}`);
  }
  if (meta.tables.length === 0) {
    await db.close().catch(() => undefined);
    return finish('invalid-schema', 'Schema defines no tables', 'No tables were found after applying the schema. MigrationWitness needs at least one table to generate data for.', {
      schemaError: { message: 'No tables in public schema after applying schema SQL.' },
    });
  }

  const trial = async (statements: string[]): Promise<TrialOutcome> => {
    if (freshMode) {
      const fresh = await dbFactory();
      try {
        await fresh.exec(req.schemaSql);
        for (const s of statements) {
          try {
            await fresh.exec(s);
          } catch (err) {
            return { insertOk: false, insertError: toPgError(err) };
          }
        }
        try {
          await fresh.exec(req.migrationSql);
          return { insertOk: true };
        } catch (err) {
          return { insertOk: true, migrationError: toPgError(err) };
        }
      } finally {
        await fresh.close().catch(() => undefined);
      }
    }
    // Fast path: everything inside one transaction that we roll back,
    // so every trial starts from exactly the post-schema state.
    await db.exec('BEGIN');
    try {
      for (const s of statements) {
        try {
          await db.exec(s);
        } catch (err) {
          await db.exec('ROLLBACK').catch(() => undefined);
          return { insertOk: false, insertError: toPgError(err) };
        }
      }
      try {
        await db.exec(req.migrationSql);
        await db.exec('ROLLBACK');
        return { insertOk: true };
      } catch (err) {
        const migrationError = toPgError(err);
        await db.exec('ROLLBACK').catch(() => undefined);
        return { insertOk: true, migrationError };
      }
    } catch (err) {
      await db.exec('ROLLBACK').catch(() => undefined);
      throw err;
    }
  };

  // ---- Empty-database migration test ----
  onProgress?.({ phase: 'empty', tested: 0, planned: budget, message: 'Running migration against an empty database…' });
  let emptyDb: AnalysisResult['emptyDb'];
  try {
    const r = await trial([]);
    emptyDb = r.migrationError ? { ok: false, error: r.migrationError } : { ok: true };
  } catch (err) {
    emptyDb = { ok: false, error: toPgError(err) };
  }
  if (!emptyDb.ok) {
    await db.close().catch(() => undefined);
    return finish(
      'migration-fails-empty',
      'Migration fails even with no data',
      'The migration does not succeed against an empty database, so there is no data-dependent failure to hunt for. The PostgreSQL error from the empty run is shown below — this usually means a syntax error, a missing object, or a data-independent constraint problem.',
      { emptyDb },
    );
  }

  // ---- Generate + test candidates ----
  onProgress?.({ phase: 'generating', tested: 0, planned: budget, message: hints.length ? `Targeting ${hints.length} migration hint(s)…` : 'No specific hints — probing boundaries…' });
  const generator = new CandidateGenerator(meta, seed);
  const candidates = generator.generate(hints);
  base.notes.push(`Generated ${candidates.length} candidate record set(s) from live schema metadata${hints.length ? `, prioritized by ${hints.length} migration hint(s)` : ''}.`);

  let tested = 0;
  let found: { candidate: Candidate; error: PgErrorInfo } | undefined;

  for (const candidate of candidates) {
    if (tested >= budget) break;
    if (signal?.aborted) {
      await db.close().catch(() => undefined);
      return finish('interrupted', 'Analysis interrupted', 'The analysis was cancelled before it finished. No verdict was reached.', {
        emptyDb,
        candidatesTested: tested,
      });
    }
    tested++;
    onProgress?.({ phase: 'testing', tested, planned: Math.min(candidates.length, budget), message: `Testing: ${candidate.label}` });
    let r: TrialOutcome;
    try {
      r = await trial(candidate.statements);
    } catch (err) {
      await db.close().catch(() => undefined);
      return finish('interrupted', 'Analysis interrupted', `Execution failed mid-analysis: ${toPgError(err).message}`, {
        emptyDb,
        candidatesTested: tested,
      });
    }
    if (r.insertOk && r.migrationError) {
      found = { candidate, error: r.migrationError };
      break;
    }
  }
  base.candidatesTested = tested;

  if (!found) {
    await db.close().catch(() => undefined);
    return finish(
      'no-counterexample',
      'No counterexample found within the search budget',
      `Tested ${tested} generated record set(s) against the migration in PostgreSQL and none broke it. This is NOT proof the migration is safe — a different dataset, a larger table, concurrent writes, or a construct outside the supported categories could still fail. Raise the budget or narrow the schema to targeted tables to search deeper.`,
      { emptyDb },
    );
  }

  // ---- Minimize: drop rows that are not needed to reproduce the failure ----
  onProgress?.({ phase: 'reducing', tested, planned: tested, message: 'Minimizing the reproducing record set…' });
  let rows = found.candidate.rows;
  let statements = found.candidate.statements;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows.length <= 1) break;
    const subsetRows = rows.filter((_, idx) => idx !== i);
    const subsetStatements = statements.filter((_, idx) => idx !== i);
    try {
      const r = await trial(subsetStatements);
      if (r.insertOk && r.migrationError) {
        rows = subsetRows;
        statements = subsetStatements;
        found.error = r.migrationError;
      }
    } catch {
      break;
    }
  }
  await db.close().catch(() => undefined);

  const affected = [...new Set(rows.map((r) => r.table))];
  const reproductionSql = [
    '-- MigrationWitness reproduction fixture',
    `-- Verified: inserts are accepted by the original schema;`,
    `-- the migration then fails with SQLSTATE ${found.error.code ?? '?'}.`,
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

  const titleByKind: Record<string, string> = {
    'not-null': 'Existing NULLs break the new NOT NULL constraint',
    unique: 'Duplicate values break the new UNIQUE constraint',
    'unique-expr': 'Values that differ only in case/whitespace collide under the new expression index',
    'composite-unique': 'Repeated combinations break the new composite UNIQUE constraint',
    'primary-key': 'Repeated/NULL combinations break the new PRIMARY KEY',
    check: 'An existing value violates the new CHECK constraint',
    'varchar-narrow': 'Values longer than the new length break the narrowed column',
    'type-change': 'A value in the old type cannot convert to the new type',
    fk: 'Orphan references break the new foreign key',
    'add-column-not-null': 'Existing rows break ADD COLUMN ... NOT NULL without DEFAULT',
    generic: 'Existing data breaks this migration',
  };
  const kind = found.candidate.kind;

  return finish(
    'counterexample-found',
    titleByKind[kind] ?? titleByKind.generic,
    `The migration succeeds on an empty database but fails once these ${rows.length} valid record(s) exist in ${affected.join(', ')}. Verified by executing both steps in PostgreSQL${found.error.code ? ` (SQLSTATE ${found.error.code})` : ''}.`,
    {
      emptyDb,
      counterexample: {
        category: kind,
        title: titleByKind[kind] ?? titleByKind.generic,
        explanation: CandidateGenerator.describe(kind, found.candidate.label),
        affectedTables: affected,
        statements,
        rows: rows.map((r) => ({
          table: r.table,
          values: Object.fromEntries(
            Object.entries(r.values).map(([k, v]) => [k, v === null ? 'NULL' : String(v)]),
          ),
        })),
        migrationError: found.error,
        reproductionSql,
      },
    },
  );
}
