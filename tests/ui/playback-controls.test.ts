import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioOutputs, CONTROL_IDLE_MS, dbToNormalized, DebouncedControl, formatTime, IdleControls,
  normalizedToDb, playbackState, type TimerScheduler } from '../../web/src/ui/playback-controls';

function timers() {
  const jobs = new Map<number, () => void>(); let id = 0;
  return { scheduler: { schedule: fn => { jobs.set(++id, fn); return id; }, cancel: id => { jobs.delete(id); } } as unknown as TimerScheduler,
    run: () => { const callbacks = [...jobs.values()]; jobs.clear(); callbacks.forEach(fn => fn()); }, size: () => jobs.size };
}
test('Seek 防抖合并输入，拖拽阻止宿主抢值，松手发送精确终点且清除尾任务', () => {
  const sent: number[] = [], t = timers(), drag = new DebouncedControl(value => sent.push(value), 90, t.scheduler);
  drag.begin(1000); drag.input(1500); drag.input(2301); drag.input(5432);
  assert.equal(t.size(), 1); assert.deepEqual(sent, []); assert.equal(drag.display(17000), 5432);
  t.run(); assert.deepEqual(sent, [5432]);
  drag.input(7937); drag.finish(7937); assert.deepEqual(sent, [5432, 7937]); assert.equal(t.size(), 0);
  drag.finish(7937); t.run(); assert.deepEqual(sent, [5432, 7937]); assert.equal(drag.display(8000), 8000);
});
test('切歌/取消拖拽清理尚未发送的Seek，非有限数值保持安全', () => {
  const sent: number[] = [], t = timers(), drag = new DebouncedControl(value => sent.push(value), 90, t.scheduler);
  drag.input(2345); drag.reset(); t.run(); assert.deepEqual(sent, []);
  drag.input(NaN); drag.finish(Infinity); assert.deepEqual(sent, []); assert.equal(drag.dragging, false);
});
test('音量遵守SDK线性dB归一化，宿主静音和自定义音量双向同步', () => {
  for (const db of [-100, -75, -33.5, -10, 0]) assert.equal(normalizedToDb(dbToNormalized(db)), db);
  assert.equal(dbToNormalized(-200), 0); assert.equal(normalizedToDb(2), 0); assert.equal(dbToNormalized(-10, true), 0);
  const state = playbackState({ type: 'playback_sync', volumeDb: -37, muted: true, isPlaying: false, isPaused: true, customVolume: true, canSeek: false });
  assert.equal(state.volumeNormalized, 0); assert.equal(state.volumeDb, -37); assert.equal(state.customVolume, true); assert.equal(state.playbackState, 'paused');
  assert.equal(state.canSeek, false); assert.equal(playbackState({ type: 'playback_sync', canSeek: true }, state).canSeek, true);
  const updated = playbackState({ type: 'playback_sync', volumeDb: -25, muted: false, customVolume: false }, state);
  assert.equal(updated.volumeNormalized, .75); assert.equal(updated.customVolume, false);
});
test('全屏3.5秒闲置淡隐，鼠标活动恢复，菜单与拖动独立锁定且面板常显', () => {
  const idle = new IdleControls(); idle.activity(100);
  assert.equal(idle.hidden(100 + CONTROL_IDLE_MS - 1, true), false);
  assert.equal(idle.hidden(100 + CONTROL_IDLE_MS, true), true); assert.equal(idle.hidden(99999, false), false);
  idle.activity(4000); assert.equal(idle.hidden(4001, true), false);
  idle.lock('seek', true, 4001); idle.lock('menu', true, 4001); assert.equal(idle.hidden(20000, true), false);
  idle.lock('seek', false, 20000); assert.equal(idle.hidden(30000, true), false);
  idle.lock('menu', false, 30000); assert.equal(idle.hidden(33499, true), false); assert.equal(idle.hidden(33500, true), true);
  // 未持有的锁在切歌等场景释放时，不应把已闲置隐藏的全屏播控重新唤醒
  idle.lock('seek', false, 34000); assert.equal(idle.hidden(34001, true), true);
  // 浏览器滚动/重排派发的零位移合成 pointermove 以及 1px 微抖不应唤醒播控
  assert.equal(idle.pointerMove(500, 300, 34500, 0, 0, true), false);
  assert.equal(idle.hidden(34501, true), true);
  assert.equal(idle.pointerMove(500, 300, 35000, 0, 0, true), false);
  assert.equal(idle.pointerMove(501, 300, 35100, 1, 0, true), false);
  assert.equal(idle.hidden(35101, true), true);
  // 真实移动鼠标（>= 2px）立刻唤醒播控
  assert.equal(idle.pointerMove(505, 300, 35200, 4, 0, true), true);
  assert.equal(idle.hidden(35201, true), false);
});
test('设备以opaque ID传递，选中以宿主为准，过滤无效及重复ID', () => {
  const result = audioOutputs({ type: 'audio_outputs', selectedId: 'opaque|wasapi:2', devices: [
    { id: 'default', name: '默认输出', outputType: '共享', selected: true },
    { id: 'opaque|wasapi:2', name: '耳机', outputType: 'WASAPI 独占', selected: false, available: false },
    { id: 'default', name: 'duplicate' }, { name: 'invalid' }, null,
  ] });
  assert.equal(result.length, 2); assert.equal(result[0].selected, false); assert.equal(result[1].selected, true);
  assert.equal(result[1].id, 'opaque|wasapi:2');
  assert.equal(result[1].available, false); assert.equal(result[0].available, true);
});
test('时间标签支持剩余时长和超过一小时的曲目', () => {
  assert.equal(formatTime(125999), '2:05'); assert.equal(formatTime(3601000), '1:00:01');
  assert.equal(formatTime(-100), '0:00'); assert.equal(formatTime(NaN), '0:00');
});
