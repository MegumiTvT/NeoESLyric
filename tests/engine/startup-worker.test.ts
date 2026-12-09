import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RomajiEngine } from '../../web/src/engine/worker-client';
import { parseLyrics } from '../../web/src/engine/parser';
import { buildClusters } from '../../web/src/engine/alignment';

const workers: FakeWorker[] = [];
class FakeWorker {
  requests: any[] = [];
  onmessage?: (event: any) => void;
  onerror?: (event: any) => void;
  terminated = false;
  constructor() { workers.push(this); }
  postMessage(request: any): void { this.requests.push(request); }
  respond(result: any): void { this.onmessage?.({ data: result }); }
  terminate(): void { this.terminated = true; }
}
Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker });

test('startup default panel renders exact off-mode timing without creating a Worker', async () => {
  const count = workers.length, engine = new RomajiEngine();
  assert.equal(engine.workerStarted, false);
  for (const raw of ['[00:01]雲の向こうへ\n[00:04]青い空', '[1000,900](1000,300,0)枯(1300,300,0)れ(1600,300,0)葉']) {
    const doc = parseLyrics(raw, 'cache', 8000);
    for (const syntheticSweep of [true, false]) {
      const actual = await engine.process(doc, { mode: 'off', syntheticSweep });
      const expected = doc.lines.map(line => ({ ...line, clusters: buildClusters(line, [], { mode: 'off', syntheticSweep: doc.format === 'line_synced' && syntheticSweep }) }));
      assert.deepEqual(actual.lines, expected);
    }
  }
  assert.equal(workers.length, count); assert.equal(engine.workerStarted, false); assert.equal(engine.dictionaryReady, false);
  engine.dispose();
});

test('explicit dictionary prewarm is lazy and idempotent, then shared with immediate reading', async () => {
  const count = workers.length, engine = new RomajiEngine();
  const warm = engine.prewarm(), duplicate = engine.prewarm();
  assert.equal(warm, duplicate); assert.equal(workers.length, count + 1); assert.equal(engine.workerStarted, true);
  const worker = workers.at(-1)!;
  assert.equal(worker.requests.length, 1); assert.equal(worker.requests[0].prewarm, true);
  const doc = parseLyrics('[00:01]雲の向こうへ', 'local_file', 8000);
  const reading = engine.process(doc, { mode: 'romaji_all' });
  assert.equal(workers.length, count + 1); assert.equal(worker.requests.length, 2);
  worker.respond({ id: worker.requests[0].id, lines: [], dictionaryReady: true });
  await warm; assert.equal(engine.dictionaryReady, true);
  worker.respond({ id: worker.requests[1].id, lines: doc.lines.map(line => ({ ...line, clusters: [] })), dictionaryReady: true });
  assert.equal((await reading).lines.length, 1);
  engine.dispose(); assert.equal(worker.terminated, true);
});

test('worker failures reject pending work and a disposed engine stays closed', async () => {
  const engine = new RomajiEngine();
  const result = engine.process(parseLyrics('雲の向こうへ'), { mode: 'romaji_all' });
  const rejection = assert.rejects(result, /test failure/);
  workers.at(-1)!.onerror?.({ message: 'test failure' }); await rejection;
  engine.dispose();
  await assert.rejects(engine.process(parseLyrics('次'), { mode: 'off' }), /已关闭/);
  await assert.rejects(engine.prewarm(), /已关闭/);
});
