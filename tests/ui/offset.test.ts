import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLyrics } from '../../web/src/engine/parser';
import { applyHostOffset, applyUserOffset, userOffset } from '../../web/src/ui/offset';
test('歌词源 offset 与零用户偏移合并时保留源值', () => {
  const doc = applyHostOffset(parseLyrics('[offset:250]\n[00:01.00]今日は君へ'), 0, true);
  assert.equal(doc.baseOffsetMs, 250); assert.equal(doc.offsetMs, 250); assert.equal(userOffset(doc), 0);
});
test('用户偏移、缓存回读与重载只叠加一次', () => {
  const doc = applyHostOffset(parseLyrics('[offset:250]\n[00:01.00]今日は君へ'), -100, true);
  assert.equal(doc.offsetMs, 150); assert.equal(userOffset(doc), -100);
  const cached = JSON.parse(JSON.stringify(doc)); applyHostOffset(cached, -100, false);
  assert.equal(cached.offsetMs, 150); assert.equal(cached.baseOffsetMs, 250);
  applyHostOffset(cached, -100, false); assert.equal(cached.offsetMs, 150);
});
test('重置用户偏移回到源 offset，手工输入不覆盖源值', () => {
  const doc = applyHostOffset(parseLyrics('[offset:-500]\n[00:01.00]一輪の徒花'), 200, true);
  assert.equal(applyUserOffset(doc, 350), 350); assert.equal(doc.offsetMs, -150);
  applyUserOffset(doc, 0); assert.equal(doc.offsetMs, -500); assert.equal(userOffset(doc), 0);
});
