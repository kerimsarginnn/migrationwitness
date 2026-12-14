import {
  ENGINE_VERSION,
  type AnalysisRequest,
  type AnalysisResult,
  type Outcome,
  type ProgressEvent,
  type SearchStats,
} from './types';
import type { WorkerResponse } from './worker';

export function zeroStats(): SearchStats {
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

export function syntheticResult(
  outcome: Outcome,
  title: string,
  summary: string,
  req: AnalysisRequest,
  startedAt: number,
  notes: string[] = [],
): AnalysisResult {
  return {
    outcome,
    title,
    summary,
    emptyDb: { status: 'not-executed', ok: false },
    baselineHasData: false,
    baselineLabel: 'empty database',
    candidatesTested: 0,
    stats: zeroStats(),
    elapsedMs: Date.now() - startedAt,
    seed: req.seed ?? 42,
    budget: req.budget ?? 48,
    engineVersion: ENGINE_VERSION,
    runId: req.runId,
    finalVerification: { performed: false, ok: false },
    targetedHints: [],
    notes,
  };
}

interface Pending {
  id: number;
  resolve: (r: AnalysisResult) => void;
  reject: (e: Error) => void;
  onProgress?: (p: ProgressEvent) => void;
  req: AnalysisRequest;
  startedAt: number;
  watchdog: ReturnType<typeof setTimeout>;
}

/**
 * Main-thread client for the analysis Web Worker.
 *
 * Safety model:
 * - Cancel and the hard watchdog both TERMINATE the worker. Termination
 *   also kills synchronous WebAssembly execution that cannot process
 *   messages, so a hung `generate_series()` cannot freeze the UI forever.
 * - Every run has a monotonically increasing id; progress/results from a
 *   terminated or superseded worker can never overwrite newer state.
 * - The watchdog fires at the request deadline plus a grace period for
 *   the worker to report its own structured `timeout` outcome.
 */
export class AnalysisClient {
  private worker: Worker | null = null;
  private disposed = false;
  private seq = 0;
  private pending: Pending | null = null;

  private spawn(): Worker {
    const w = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      const p = this.pending;
      if (!p || p.id !== msg.id) return;
      if (msg.type === 'progress') {
        p.onProgress?.(msg.event);
      } else if (msg.type === 'done') {
        this.settle();
        p.resolve(msg.result);
      } else {
        this.settle();
        p.reject(new Error(msg.message));
      }
    };
    w.onmessageerror = () => {
      // Always drop a broken worker, even idle — never reuse a zombie.
      this.worker?.terminate();
      this.worker = null;
      const p = this.pending;
      if (p) {
        this.settle();
        p.reject(new Error('Analysis worker message error.'));
      }
    };
    w.onerror = (ev) => {
      this.worker?.terminate();
      this.worker = null;
      const p = this.pending;
      if (p) {
        this.settle();
        p.reject(new Error(ev.message || 'Analysis worker failed.'));
      }
    };
    return w;
  }

  private ensureWorker(): Worker {
    if (!this.worker) this.worker = this.spawn();
    return this.worker;
  }

  private settle(): void {
    if (this.pending) clearTimeout(this.pending.watchdog);
    this.pending = null;
  }

  run(req: AnalysisRequest, onProgress?: (p: ProgressEvent) => void): Promise<AnalysisResult> {
    if (this.disposed) {
      return Promise.reject(new Error('Analysis client has been disposed.'));
    }
    this.cancelPending(false);
    const worker = this.ensureWorker();
    const id = ++this.seq;
    const { promise, resolve, reject } =
      typeof Promise.withResolvers === 'function'
        ? Promise.withResolvers<AnalysisResult>()
        : (() => {
            let resolveFn!: (r: AnalysisResult) => void;
            let rejectFn!: (e: Error) => void;
            const promise = new Promise<AnalysisResult>((res, rej) => {
              resolveFn = res;
              rejectFn = rej;
            });
            return { promise, resolve: resolveFn, reject: rejectFn };
          })();
    const startedAt = Date.now();
    const deadlineMs =
      req.deadlineMs !== undefined && Number.isFinite(req.deadlineMs)
        ? Math.min(Math.max(req.deadlineMs, 5_000), 600_000)
        : 150_000;
    const watchdog = setTimeout(() => {
      const p = this.pending;
      if (!p || p.id !== id) return;
      this.worker?.terminate();
      this.worker = null;
      this.pending = null;
      this.ensureWorker();
      p.resolve(
        syntheticResult(
          'timeout',
          'Analysis timed out',
          `No result arrived within ${Math.round((deadlineMs + 20_000) / 1000)}s, so the analysis worker was terminated. The SQL may contain a long-running or recursive operation. No verdict was reached — a fresh worker is ready for the next run.`,
          req,
          startedAt,
          ['Main-thread watchdog terminated an unresponsive worker.'],
        ),
      );
    }, deadlineMs + 20_000);
    this.pending = { id, resolve, reject, onProgress, req, startedAt, watchdog };
    worker.postMessage({ id, type: 'analyze', req });
    return promise;
  }

  private cancelPending(restart: boolean): void {
    const p = this.pending;
    if (!p) return;
    this.settle();
    this.worker?.terminate();
    this.worker = null;
    if (restart) this.ensureWorker();
    p.resolve(
      syntheticResult(
        'interrupted',
        'Analysis interrupted',
        'The analysis was cancelled. No verdict was reached — run it again when ready.',
        p.req,
        p.startedAt,
        ['Worker terminated by user; a fresh worker will be used for the next run.'],
      ),
    );
  }

  cancel(): void {
    this.cancelPending(true);
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPending(false);
    this.worker?.terminate();
    this.worker = null;
  }
}
