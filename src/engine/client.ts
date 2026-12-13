import type { AnalysisRequest, AnalysisResult, ProgressEvent } from './types';
import type { WorkerResponse } from './worker';

/**
 * Main-thread client for the analysis Web Worker.
 * Cancel = terminate the worker (this also kills a stuck PostgreSQL
 * execution that cannot be interrupted cooperatively) and respawn a
 * fresh one for the next run.
 */
export class AnalysisClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending: {
    id: number;
    resolve: (r: AnalysisResult) => void;
    reject: (e: Error) => void;
    onProgress?: (p: ProgressEvent) => void;
    req: AnalysisRequest;
    startedAt: number;
  } | null = null;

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
        this.pending = null;
        p.resolve(msg.result);
      } else {
        this.pending = null;
        p.reject(new Error(msg.message));
      }
    };
    w.onerror = (ev) => {
      const p = this.pending;
      if (p) {
        this.pending = null;
        p.reject(new Error(ev.message || 'Analysis worker failed.'));
      }
    };
    return w;
  }

  private ensureWorker(): Worker {
    if (!this.worker) this.worker = this.spawn();
    return this.worker;
  }

  run(req: AnalysisRequest, onProgress?: (p: ProgressEvent) => void): Promise<AnalysisResult> {
    this.cancelPending(false);
    const worker = this.ensureWorker();
    const id = ++this.seq;
    const { promise, resolve, reject } = Promise.withResolvers<AnalysisResult>();
    this.pending = { id, resolve, reject, onProgress, req, startedAt: Date.now() };
    worker.postMessage({ id, type: 'analyze', req });
    return promise;
  }

  private cancelPending(restart: boolean): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.worker?.terminate();
    this.worker = null;
    if (restart) this.ensureWorker();
    p.resolve({
      outcome: 'interrupted',
      title: 'Analysis interrupted',
      summary: 'The analysis was cancelled. No verdict was reached — run it again when ready.',
      emptyDb: { ok: false },
      candidatesTested: 0,
      elapsedMs: Date.now() - p.startedAt,
      seed: p.req.seed ?? 42,
      budget: p.req.budget ?? 48,
      targetedHints: [],
      notes: ['Worker terminated by user; a fresh worker will be used for the next run.'],
    });
  }

  cancel(): void {
    this.cancelPending(true);
  }

  dispose(): void {
    this.cancelPending(false);
    this.worker?.terminate();
    this.worker = null;
  }
}
