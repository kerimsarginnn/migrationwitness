import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { analyze, failureFingerprint } from './engine';
import { splitStatements } from './sql';
import { toPgError, type DbFactory, type PgErrorInfo } from './types';

const factory: DbFactory = async () => {
  const db = new PGlite();
  await db.waitReady;
  return {
    exec: async (sql: string) => {
      await db.exec(sql);
    },
    query: async <T,>(sql: string): Promise<T[]> => {
      const res = await db.query(sql);
      return res.rows as unknown as T[];
    },
    close: async () => {
      await db.close();
    },
  };
};

/**
 * Replay the EXACT exported reproduction SQL in a brand-new database,
 * statement-by-statement in autocommit mode (the documented contract).
 * Returns the error of the first failing statement, if any.
 */
async function replay(reproductionSql: string): Promise<{ error?: PgErrorInfo; failedStatement?: string }> {
  const db = await factory();
  try {
    for (const stmt of splitStatements(reproductionSql)) {
      try {
        await db.exec(stmt);
      } catch (err) {
        return { error: toPgError(err), failedStatement: stmt };
      }
    }
    return {};
  } finally {
    await db.close();
  }
}

interface BenchCase {
  id: string;
  schema: string;
  migration: string;
  expectedOutcome: string;
  expectedSqlstate: string | null;
}

const here = dirname(fileURLToPath(import.meta.url));
const suite = JSON.parse(
  readFileSync(join(here, '../../docs/benchmark-suite.json'), 'utf8'),
) as { cases: BenchCase[] };

const counterexampleCases = suite.cases.filter((c) => c.expectedOutcome === 'counterexample-found');

describe(`exported fixture replay (${counterexampleCases.length} benchmark counterexamples)`, () => {
  for (const c of counterexampleCases) {
    it(`${c.id}: exported SQL reproduces the reported failure in a fresh DB`, async () => {
      const r = await analyze(
        { schemaSql: c.schema, migrationSql: c.migration, budget: 64, seed: 42 },
        factory,
      );
      expect(r.outcome).toBe('counterexample-found');
      const ce = r.counterexample!;
      expect(ce.reproductionSql).toContain('Replay contract');
      const { error, failedStatement } = await replay(ce.reproductionSql);
      expect(error, `replay of ${c.id} should fail`).toBeTruthy();
      expect(error!.code).toBe(ce.migrationError.code);
      // The failing statement in replay must be a migration statement.
      const migrationStmts = splitStatements(c.migration);
      const stmtIdx = migrationStmts.findIndex(
        (ms) => failedStatement && (ms.trim() === failedStatement.trim() || failedStatement.includes(ms.trim().slice(0, 40))),
      );
      expect(stmtIdx).toBeGreaterThanOrEqual(0);
      const replayFingerprint = failureFingerprint(error!, stmtIdx);
      expect(replayFingerprint).toBe(ce.failureFingerprint);
    }, 300_000);
  }

  it('tamper sensitivity: removing a required record breaks the replay', async () => {
    const c = suite.cases.find((x) => x.id === 'syn-001-case-insensitive-unique')!;
    const r = await analyze(
      { schemaSql: c.schema, migrationSql: c.migration, budget: 64, seed: 42 },
      factory,
    );
    expect(r.outcome).toBe('counterexample-found');
    const lines = r.counterexample!.reproductionSql.split('\n');
    // Remove the second generated INSERT line (the case-variant partner).
    const insertIdxs = lines.map((l, i) => [l, i] as const).filter(([l]) => l.startsWith('INSERT')).map(([, i]) => i);
    expect(insertIdxs.length).toBeGreaterThanOrEqual(2);
    lines.splice(insertIdxs[1], 1);
    const { error } = await replay(lines.join('\n'));
    // Without the partner row the migration must NOT fail with 23505.
    expect(error?.code).not.toBe('23505');
  }, 300_000);
});
