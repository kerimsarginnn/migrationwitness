export interface PgErrorInfo {
  message: string;
  code?: string; // SQLSTATE, e.g. 23505
  detail?: string;
  hint?: string;
  severity?: string;
}

export type Outcome =
  | 'counterexample-found'
  | 'no-counterexample'
  | 'invalid-schema'
  | 'migration-fails-empty'
  | 'unsupported'
  | 'interrupted';

export interface Counterexample {
  category: string;
  title: string;
  explanation: string;
  affectedTables: string[];
  /** INSERT statements, in execution order. Verified: accepted by original schema. */
  statements: string[];
  /** Human-readable rows (column -> SQL literal display value). */
  rows: { table: string; values: Record<string, string> }[];
  migrationError: PgErrorInfo;
  reproductionSql: string;
}

export interface AnalysisRequest {
  schemaSql: string;
  migrationSql: string;
  /** Max candidate sets to test. Default 48. */
  budget?: number;
  /** Deterministic seed for randomized filler values. Default 42. */
  seed?: number;
}

export interface AnalysisResult {
  outcome: Outcome;
  title: string;
  summary: string;
  emptyDb: { ok: boolean; error?: PgErrorInfo };
  candidatesTested: number;
  elapsedMs: number;
  seed: number;
  budget: number;
  targetedHints: string[];
  counterexample?: Counterexample;
  schemaError?: PgErrorInfo;
  notes: string[];
}

export interface ProgressEvent {
  phase: 'schema' | 'empty' | 'generating' | 'testing' | 'reducing' | 'done';
  tested: number;
  planned: number;
  message: string;
}

/** Minimal DB surface the engine needs. Implemented by PGlite in worker/node. */
export interface DbAdapter {
  exec(sql: string): Promise<void>;
  query<T = Record<string, unknown>>(sql: string): Promise<T[]>;
  close(): Promise<void>;
}

export type DbFactory = () => Promise<DbAdapter>;

export function toPgError(err: unknown): PgErrorInfo {
  const e = err as Record<string, unknown> | null;
  const message =
    e && typeof e.message === 'string' && e.message
      ? e.message
      : String(err ?? 'Unknown error');
  const out: PgErrorInfo = { message };
  if (e) {
    if (typeof e.code === 'string' && e.code) out.code = e.code;
    if (typeof e.detail === 'string' && e.detail) out.detail = e.detail;
    if (typeof e.hint === 'string' && e.hint) out.hint = e.hint;
    if (typeof e.severity === 'string' && e.severity) out.severity = e.severity;
  }
  return out;
}
