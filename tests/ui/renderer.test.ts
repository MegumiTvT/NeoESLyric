import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterProgress } from '../../web/src/engine/alignment';
import type { RubyCluster } from '../../web/src/engine/types';
import { splitUnannotatedCluster } from '../../web/src/ui/renderer';

test('无注音歌词按英文词和CJK字素拆分并依次逐字弹起', () => {
  const cluster: RubyCluster = {
    surface: 'AB你好', ruby: '', charStart: 0, charEnd: 4, startMs: 0, endMs: 400,
    subSpans: [
      {charStart: 0, charEnd: 1, startMs: 0, endMs: 100},
      {charStart: 1, charEnd: 2, startMs: 100, endMs: 200},
      {charStart: 2, charEnd: 3, startMs: 200, endMs: 300},
      {charStart: 3, charEnd: 4, startMs: 300, endMs: 400}
    ]
  };
  const split = splitUnannotatedCluster(cluster);
  assert.deepEqual(split.map(part => part.surface), ['AB', '你', '好']);
  assert.deepEqual(split.map(part => [part.charStart, part.charEnd]), [[0, 2], [2, 3], [3, 4]]);
  assert.deepEqual(split.map(part => clusterProgress(part, 250)), [1, .5, 0]);
  const proportional = splitUnannotatedCluster({...cluster, subSpans: []});
  assert.deepEqual(proportional.map(part => [part.startMs, part.endMs]), [[0, 200], [200, 300], [300, 400]]);
  assert.equal(splitUnannotatedCluster({...cluster, ruby: 'aibi'}).length, 1);
});
