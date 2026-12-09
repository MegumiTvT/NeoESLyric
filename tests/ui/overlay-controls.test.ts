import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWindowState } from '../../web/src/ui/overlay-controls';
import { viewMode, getViewMode, setViewMode } from '../../web/src/bridge/protocol';

test('五种viewMode均可初始化和同步，未知URL值回落panel', () => {
  for (const mode of ['panel', 'fullscreen', 'desktop', 'floating', 'settings'] as const) { assert.equal(viewMode(mode), mode); setViewMode(mode); assert.equal(getViewMode(), mode); }
  assert.equal(viewMode('other'), 'panel'); assert.equal(viewMode(undefined), 'panel');
  setViewMode('bad'); assert.equal(getViewMode(), 'settings'); setViewMode('panel');
});
test('锁定/窗口开关及透明度状态由native广播恢复', () => {
  const state = normalizeWindowState({ desktop: { open: true, locked: true }, floating: { open: true, opacity: .57 } });
  assert.deepEqual(state, { desktop: { open: true, locked: true }, floating: { open: true, opacity: .57 } });
  assert.equal(normalizeWindowState({ desktop: { locked: false } }, state).desktop.locked, false);
  assert.equal(normalizeWindowState({ desktop: { locked: false } }, state).desktop.open, true);
  assert.equal(normalizeWindowState({ desktop: { locked: false } }, state).floating.opacity, .57);
});
test('损坏窗口状态与非有限透明度安全回落，透明度限制.25..1', () => {
  assert.deepEqual(normalizeWindowState(null), { desktop: { open: false, locked: false }, floating: { open: false, opacity: .86 } });
  assert.equal(normalizeWindowState({ floating: { opacity: -4 } }).floating.opacity, .25);
  assert.equal(normalizeWindowState({ floating: { opacity: 8 } }).floating.opacity, 1);
  for (const opacity of [NaN, Infinity, '0.1', null]) assert.equal(normalizeWindowState({ floating: { opacity } }).floating.opacity, .86);
  assert.equal(normalizeWindowState({ desktop: { locked: 'false', open: 1 } }).desktop.locked, false);
});
