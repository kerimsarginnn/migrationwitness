/// <reference lib="webworker" />
import { PGlite } from '@electric-sql/pglite';
// Relative paths bypass the package "exports" map, which does not expose
// the .wasm/.data entry points. We fetch them as URLs and compile/fetch
// ourselves: Vite's `?init` streaming compile requires an
// application/wasm MIME type that static hosts (and `vite preview`) do
// not always send, and PGlite's default fsBundle lookup
// (`./pglite.data` next to its chunk) breaks under hashed asset names.
import pgliteWasmUrl from '../../node_modules/@electric-sql/pglite/dist/pglite.wasm?url';
import initdbWasmUrl from '../../node_modules/@electric-sql/pglite/dist/initdb.wasm?url';
import pgliteDataUrl from '../../node_modules/@electric-sql/pglite/dist/pglite.data?url';
import { analyze } from './engine';
import type { AnalysisRequest, AnalysisResult, DbAdapter, DbFactory, ProgressEvent } from './types';

interface PGliteAssets {
  pgliteWasmModule: WebAssembly.Module;
  initdbWasmModule: WebAssembly.Module;
  fsBundle: Blob;
}

let assetsPromise: Promise<PGliteAssets> | null = null;

function loadAssets(): Promise<PGliteAssets> {
  if (!assetsPromise) {
    assetsPromise = (async () => {
      const compile = async (url: string): Promise<WebAssembly.Module> => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Failed to fetch PostgreSQL wasm (${res.status})`);
        return WebAssembly.compile(await res.arrayBuffer());
      };
      const [pgliteWasmModule, initdbWasmModule, fsBundle] = await Promise.all([
        compile(pgliteWasmUrl),
        compile(initdbWasmUrl),
        fetch(pgliteDataUrl).then(async (r) => {
          if (!r.ok) throw new Error(`Failed to fetch PostgreSQL data bundle (${r.status})`);
          return r.blob();
        }),
      ]);
      return { pgliteWasmModule, initdbWasmModule, fsBundle };
    })();
    // Allow a retry if the one-time asset load fails.
    assetsPromise.catch(() => {
      assetsPromise = null;
    });
  }
  return assetsPromise;
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let rejectTimeout: (e: Error) => void = () => undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    rejectTimeout = reject;
  });
  const timer = setTimeout(() => rejectTimeout(new Error(`${label} timed out after ${ms}ms`)), ms);
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

const factory: DbFactory = async (): Promise<DbAdapter> => {
  const assets = await loadAssets();
  const db = new PGlite(assets);
  try {
    await withTimeout(db.waitReady, 60_000, 'PostgreSQL startup');
  } catch (err) {
    await db.close().catch(() => undefined);
    throw err;
  }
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

export interface WorkerRequest {
  id: number;
  type: 'analyze';
  req: AnalysisRequest;
}

export type WorkerResponse =
  | { id: number; type: 'progress'; event: ProgressEvent }
  | { id: number; type: 'done'; result: AnalysisResult }
  | { id: number; type: 'error'; message: string };

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type !== 'analyze') return;
  const post = (m: WorkerResponse) => (self as unknown as Worker).postMessage(m);
  try {
    const result = await analyze(msg.req, factory, (event) =>
      post({ id: msg.id, type: 'progress', event }),
    );
    post({ id: msg.id, type: 'done', result });
  } catch (err) {
    post({
      id: msg.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
