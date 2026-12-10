import InlineWorker from '../engine/worker?worker&inline';
import FileWorker from '../engine/worker?worker';

// Offline edition (single file, may run from file://) inlines the worker as a blob;
// the web edition loads it from its own file so a strict CSP (no blob:) still works.
const EngineWorker = import.meta.env.MODE === 'offline' ? InlineWorker : FileWorker;
import type { WorkerRequest } from '../engine/worker';

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; onProgress?: (p: any) => void };
type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;

export class EngineClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();

  private spawn(): Worker {
    const w = new EngineWorker();
    this.worker = w;
    w.onmessage = (e) => {
      const { id, result, error, progress } = e.data;
      const p = this.pending.get(id);
      if (!p) return;
      if (progress !== undefined) { p.onProgress?.(progress); return; }
      this.pending.delete(id);
      if (error) p.reject(new Error(error)); else p.resolve(result);
    };
    // A crash (usually out-of-memory) kills the worker: fail pending calls; respawn lazily on next request.
    w.onerror = (e) => {
      e.preventDefault();
      const err = new Error(e.message || 'Engine crashed (likely out of memory)');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      w.terminate();
      if (this.worker === w) this.worker = null;
    };
    return w;
  }

  /** Kills the worker (frees its memory); the next request starts a fresh one. */
  terminate() {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    const err = new Error('Engine stopped');
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  request<T = any>(msg: DistributiveOmit<WorkerRequest, 'id'>, onProgress?: (p: any) => void): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      (this.worker ?? this.spawn()).postMessage({ ...msg, id });
    });
  }
}

export const solverClient = new EngineClient();
export const equityClient = new EngineClient();
/** Background solves (issue #22): its own worker, so it never blocks the solver or equity calls. */
export const backgroundClient = new EngineClient();
