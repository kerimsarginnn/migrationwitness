import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { analyze } from './engine';
import type { DbFactory } from './types';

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

interface BenchCase {
  id: string;
  kind: string;
  title: string;
  schema: string;
  migration: string;
  expectedOutcome: string;
  expectedSqlstate: string | null;
}

const here = dirname(fileURLToPath(import.meta.url));
const suite = JSON.parse(
  readFileSync(join(here, '../../docs/benchmark-suite.json'), 'utf8'),
) as { cases: BenchCase[] };

/**
 * Machine-readable benchmark (docs/benchmark-suite.json) executed against
 * the real engine. Expectations are the engine-verified outcomes recorded
 * in the suite; every counterexample-found case must additionally pass
 * fresh-database final verification inside analyze().
 */
describe('benchmark suite (24 cases)', () => {
  for (const c of suite.cases) {
    it(`${c.id} — ${c.title}`, async () => {
      const r = await analyze(
        { schemaSql: c.schema, migrationSql: c.migration, budget: 64, seed: 42 },
        factory,
      );
      expect(r.outcome, `${c.id}: ${r.title} — ${r.summary}`).toBe(c.expectedOutcome);
      const actualCode = r.counterexample?.migrationError.code ?? r.emptyDb.error?.code;
      if (c.expectedSqlstate) {
        // Exact match required — an empty/undefined code never passes.
        expect(actualCode).toBe(c.expectedSqlstate);
      } else if (c.expectedOutcome === 'counterexample-found') {
        expect(actualCode).toBeTruthy();
      }
      if (c.expectedOutcome === 'counterexample-found') {
        expect(r.finalVerification.ok).toBe(true);
        expect(r.counterexample?.failureFingerprint).toBeTruthy();
      }
    }, 180_000);
  }
});
