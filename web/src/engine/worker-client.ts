import type { LyricDocument, ReadingOptions, WorkerResult } from './types';
import { buildClusters } from './alignment';

export class RomajiEngine {
  private worker?: Worker;
  private warmup?: Promise<void>;
  private dictionaryLoaded = false;
  private disposed = false;
  private nextId = 1;
  private pending = new Map<number, {resolve: (result: WorkerResult) => void; reject: (error: Error) => void}>();
  get workerStarted(): boolean { return !!this.worker; }
  get dictionaryReady(): boolean { return this.dictionaryLoaded; }
  private getWorker(): Worker {
    if (this.disposed) throw new Error('注音引擎已关闭');
    if (this.worker) return this.worker;
    const worker = this.worker = new Worker(new URL('./romaji.worker.ts', import.meta.url));
    worker.onmessage = (event: MessageEvent<WorkerResult>) => {
      if (event.data.dictionaryReady) this.dictionaryLoaded = true;
      const pending = this.pending.get(event.data.id);
      if (!pending) return;
      this.pending.delete(event.data.id);
      pending.resolve(event.data);
    };
    worker.onerror = event => {
      for (const pending of this.pending.values()) pending.reject(new Error(event.message || '注音引擎无法启动'));
      this.pending.clear();
    };
    return worker;
  }
  process(document: LyricDocument, options: ReadingOptions = {}): Promise<WorkerResult> {
    if (this.disposed) return Promise.reject(new Error('注音引擎已关闭'));
    // The default panel can render local/cached text and its timing without
    // creating a Worker or requesting any dictionary bytes on the first frame.
    if (options.mode === 'off') return Promise.resolve({ id: this.nextId++, lines: document.lines.map(line => ({
      ...line, clusters: buildClusters(line, [], { ...options, syntheticSweep: document.format === 'line_synced' && options.syntheticSweep !== false })
    })) });
    return this.request(document, options);
  }
  prewarm(): Promise<void> {
    if (!this.warmup) this.warmup = this.request({ format: 'unsynced', source: 'cache', offsetMs: 0, hasSourceRomaji: false, lines: [] }, {}, true)
      .then(result => { if (result.error) throw new Error(result.error); })
      .catch(error => { this.warmup = undefined; throw error; });
    return this.warmup;
  }
  private request(document: LyricDocument, options: ReadingOptions, prewarm = false): Promise<WorkerResult> {
    return new Promise((resolve, reject) => {
      const worker = this.getWorker();
      const id = this.nextId++;
      this.pending.set(id, {resolve, reject});
      worker.postMessage({id, document, ...options, prewarm});
    });
  }
  dispose(): void {
    this.disposed = true; this.worker?.terminate();
    for (const pending of this.pending.values()) pending.reject(new Error('注音引擎已关闭'));
    this.pending.clear();
  }
}
