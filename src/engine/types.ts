export const ENGINE_VERSION = '2.0.0';

export interface PgErrorInfo {
  message: string;
  code?: string; // SQLSTATE, e.g. 23505
  detail?: string;
  hint?: string;
  severity?: string;
  table?: string;
  column?: string;
  constraint?: string;
  schema?: string;
}

export type Outcome =
  | 'counterexample-found'
  | 'no-counterexample'
  | 'inconclusive'
  | 'invalid-schema'
  | 'missing-input'
  | 'migration-fails-empty'
  | 'unsupported'
  | 'db-init-failed'
  | 'worker-failed'
  | 'timeout'
  | 'interrupted';

export interface SearchStats {
  generated: number;
  attempted: number;
  rejectedBySchema: number;
  validDatasets: number;
  migrationExecutions: number;
  migrationFailures: number;
  minimizationAttempts: number;
  finalVerificationAttempts: number;
}

export interface Counterexample {
  /** Derived from the actual PostgreSQL error (e.g. 'unique-violation'). */
  category: string;
  /** Generator strategy that produced the fixture (a hint, not a proven cause). */
  strategy: string;
  title: string;
  explanation: string;
  affectedTables: string[];
  /** INSERT statements, in execution order. Independently verified in a fresh DB. */
  statements: string[];
  /** Human-readable rows (column -> display value; NULL is a real null). */
  rows: { table: string; values: Record<string, string | null> }[];
  migrationError: PgErrorInfo;
  reproductionSql: string;
  /** Stable identity (SQLSTATE|constraint|schema|table|column|statement) repeated across fresh-DB verifications. */
  failureFingerprint?: string;
}

export interface AnalysisRequest {
  schemaSql: string;
  migrationSql: string;
  /** Hard bound on candidate datasets attempted. Default 48, max 200. */
  budget?: number;
  /** Deterministic seed. Default 42. */
  seed?: number;
  /** Correlates a result with the exact inputs the UI ran. */
  runId?: string;
  /** Overall deadline in ms. Default 150_000. */
  deadlineMs?: number;
}

export interface AnalysisResult {
  outcome: Outcome;
  title: string;
  summary: string;
  /**
   * Migration run against the baseline (schema input as-is, no generated rows).
   * `status` distinguishes a real PostgreSQL rejection ('failed') from a
   * run that never executed the migration ('not-executed'/'interrupted').
   */
  emptyDb: {
    status: 'passed' | 'failed' | 'not-executed' | 'interrupted' | 'unknown';
    ok: boolean;
    error?: PgErrorInfo;
  };
  /** True when the schema input itself contains data statements. */
  baselineHasData: boolean;
  baselineLabel: string;
  /** Actual migration executions against valid datasets (= validDatasets). */
  candidatesTested: number;
  stats: SearchStats;
  elapsedMs: number;
  seed: number;
  budget: number;
  engineVersion: string;
  runId?: string;
  postgresVersion?: string;
  finalVerification: { performed: boolean; ok: boolean };
  targetedHints: string[];
  /** What the generator attempted for the found fixture (provenance, not cause). */
  generatorAttempt?: string;
  counterexample?: Counterexample;
  schemaError?: PgErrorInfo;
  /** First insert-rejection error seen, for coverage diagnostics. */
  firstRejection?: PgErrorInfo;
  notes: string[];
}

export interface ProgressEvent {
  phase:
    | 'init'
    | 'schema'
    | 'empty'
    | 'generating'
    | 'testing'
    | 'reducing'
    | 'verify'
    | 'done';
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
    if (typeof e.table === 'string' && e.table) out.table = e.table;
    if (typeof e.column === 'string' && e.column) out.column = e.column;
    if (typeof e.constraint === 'string' && e.constraint) out.constraint = e.constraint;
    if (typeof e.schema === 'string' && e.schema) out.schema = e.schema;
  }
  return out;
}
