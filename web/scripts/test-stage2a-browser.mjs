import { chromium } from 'playwright-core';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = resolve(root, 'web/dist'), evidence = resolve(root, 'evidence/stage2a-frontend');
await mkdir(evidence, { recursive: true });
const outgoing = [], checks = [], errors = [];
const context = await chromium.launchPersistentContext(resolve(root, 'tests/ui/.edge-stage2a-profile'), {
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
  viewport: { width: 360, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block',
});
await context.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.origin !== 'https://neoeslyric.local') return route.abort();
  const path = resolve(dist, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!path.startsWith(dist + sep)) return route.abort();
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.gz': 'application/octet-stream' };
  try { await route.fulfill({ status: 200, body: await readFile(path), contentType: types[extname(path)] || 'application/octet-stream' }); }
  catch { await route.fulfill({ status: 404, body: 'not found' }); }
});
const page = await context.newPage();
await page.exposeFunction('__recordHostMessage', message => outgoing.push(message));
await page.addInitScript(() => {
  const listeners = [];
  window.chrome = { ...window.chrome, webview: { addEventListener: (_, fn) => listeners.push(fn), postMessage: message => window.__recordHostMessage(message) } };
  window.__host = message => listeners.forEach(fn => fn({ data: message }));
});
page.on('pageerror', error => errors.push(String(error)));
const host = message => page.evaluate(message => window.__host(message), message);
const commandCount = command => outgoing.filter(message => message.type === command).length;
const checkpoint = async (name, fn) => { await fn(); checks.push({ name, passed: true }); };
const menuItem = async label => { await page.locator('#viewport').click({ button: 'right', position: { x: 30, y: 40 } }); await page.getByRole('menuitem', { name: label, exact: true }).click(); };
const changeRange = (selector, values, finish = false) => page.locator(selector).evaluate((input, { values, finish }) => {
  for (const value of values) { input.value = String(value); input.dispatchEvent(new Event('input', { bubbles: true })); }
  if (finish) input.dispatchEvent(new Event('change', { bubbles: true }));
}, { values, finish });
const sync = patch => host({ type: 'playback_sync', trackId: 'stage2a', durationMs: 180000, positionMs: 25000, isPlaying: false, isPaused: true, canSeek: true, volumeDb: -30, volumeNormalized: .7, muted: false, ...patch });
let failure;
try {
  await page.goto('https://neoeslyric.local/', { waitUntil: 'networkidle' });
  // Keep this playback-control regression on the layout it originally covered.
  await host({ type: 'settings', value: { showAlbumCover: true, panelBackgroundMode: 'cover' } });
  await checkpoint('默认嵌入面板延续阶段1B，右键开启紧凑播控并持久化', async () => {
    assert.equal(await page.locator('#playback-controls').isVisible(), false);
    assert.ok(outgoing.some(message => message.type === 'ready' && message.viewMode === 'panel'));
    await menuItem('面板展开播控');
    assert.equal(await page.locator('#playback-controls').isVisible(), true);
    assert.ok(outgoing.some(message => message.type === 'settings' && message.value.compactControls));
  });
  const cover = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 500;
    const ctx = canvas.getContext('2d'), gradient = ctx.createLinearGradient(0, 0, 500, 500);
    gradient.addColorStop(0, '#715f94'); gradient.addColorStop(.5, '#a68c77'); gradient.addColorStop(1, '#354b69');
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, 500, 500);
    ctx.fillStyle = '#f0e9d2'; ctx.font = '72px serif'; ctx.fillText('夜の花', 100, 270);
    return canvas.toDataURL('image/png');
  });
  await host({ type: 'track', trackId: 'stage2a', title: '夜の花', artist: 'NeoESLyric', album: '静かな夜', quality: 'PCM · 44.1 kHz · 16 bit', cover });
  await host({ type: 'lyrics', trackId: 'stage2a', raw: '[00:00]一輪の徒花\n[00:10]願い叶え\n[00:20]今日は君へ想いを\n[00:30]駆け抜けてく', source: 'local_file', durationMs: 180000 });
  await sync({}); await page.waitForFunction(() => window.neoDiagnostics().workerReady);
  await checkpoint('原生播放/暂停/上一首/下一首/静音消息各准确发一次，状态由宿主同步', async () => {
    for (const [selector, command] of [['#playback-toggle', 'play_pause'], ['#playback-previous', 'previous'], ['#playback-next', 'next'], ['#playback-mute', 'toggle_mute']]) {
      const before = commandCount(command); await page.locator(selector).click(); assert.equal(commandCount(command), before + 1);
    }
    await sync({ isPlaying: true, isPaused: false }); assert.equal(await page.locator('#playback-toggle').getAttribute('aria-label'), '暂停');
    await sync({}); assert.equal(await page.locator('#playback-toggle').getAttribute('aria-label'), '播放');
  });
  await checkpoint('Seek防抖合并、拖动不被sync抢值、松手精确落点、尾任务取消', async () => {
    const before = commandCount('seek'); await changeRange('#playback-seek', [30001, 40003, 54321]);
    await sync({ positionMs: 120000 }); assert.equal(await page.locator('#playback-seek').inputValue(), '54321');
    await page.waitForTimeout(120); assert.equal(commandCount('seek'), before + 1);
    await changeRange('#playback-seek', [67123], true); assert.equal(outgoing.filter(message => message.type === 'seek').at(-1).positionMs, 67123);
    const after = commandCount('seek'); await page.waitForTimeout(160); assert.equal(commandCount('seek'), after);
    await sync({ canSeek: false }); assert.equal(await page.locator('#playback-seek').isDisabled(), true); await sync({});
  });
  await checkpoint('音量dB归一化双向同步，拖动保持预览，静音与自定义音量保护', async () => {
    await sync({ volumeDb: -70, volumeNormalized: .3 }); assert.equal(await page.locator('#playback-volume').inputValue(), '0.3');
    await changeRange('#playback-volume', [.41, .527]); await sync({ volumeDb: -80, volumeNormalized: .2 });
    assert.equal(await page.locator('#playback-volume').inputValue(), '0.527');
    await changeRange('#playback-volume', [.63], true); assert.equal(outgoing.filter(message => message.type === 'set_volume').at(-1).volumeDb, -37);
    await sync({ volumeDb: -37, volumeNormalized: .63, muted: true });
    assert.equal(await page.locator('#playback-mute').getAttribute('aria-label'), '取消静音'); assert.equal(await page.locator('#playback-volume').inputValue(), '0');
    await sync({ customVolume: true }); assert.equal(await page.locator('#playback-volume').isDisabled(), true); assert.equal(await page.locator('#playback-mute').isEnabled(), true);
    await sync({ customVolume: false });
  });
  const devices = [{ id: 'default', name: '默认音频输出', outputType: '共享', selected: true }, { id: 'wasapi|2', name: '测试耳机', outputType: 'WASAPI 独占' }, { id: 'gone', name: '已断开设备', outputType: 'WASAPI', available: false }];
  await checkpoint('输出菜单安全渲染opaque ID，禁用断开设备，切换等宿主确认且错误即时解锁', async () => {
    await page.locator('#audio-outputs-open').click(); assert.ok(commandCount('list_audio_outputs') > 0);
    await host({ type: 'audio_outputs', devices, selectedId: 'default' });
    assert.equal(await page.locator('[data-output-id="gone"]').isDisabled(), true);
    await page.locator('[data-output-id="wasapi|2"]').click(); assert.equal(outgoing.filter(message => message.type === 'select_audio_output').at(-1).id, 'wasapi|2');
    assert.equal(await page.locator('[data-output-id="default"]').getAttribute('aria-checked'), 'true');
    await host({ type: 'command_result', command: 'select_audio_output', ok: false, error: '设备暂不可用' });
    assert.equal(await page.locator('[data-output-id="wasapi|2"]').isEnabled(), true); assert.equal(await page.locator('.audio-output-status').innerText(), '设备暂不可用');
    await page.locator('[data-output-id="wasapi|2"]').click(); await host({ type: 'audio_outputs', devices, selectedId: 'wasapi|2' });
    assert.equal(await page.locator('[data-output-id="wasapi|2"]').getAttribute('aria-checked'), 'true');
    await page.screenshot({ path: resolve(evidence, 'output-menu.png') }); await page.locator('#audio-outputs-open').click();
  });
  await checkpoint('全屏入口中文菜单、消息viewMode及左右分栏高清封面歌词布局', async () => {
    await menuItem('全屏显示'); assert.ok(commandCount('enter_fullscreen') > 0);
    await host({ type: 'view_mode', viewMode: 'fullscreen' }); await page.setViewportSize({ width: 1600, height: 1000 });
    const geometry = await page.evaluate(() => {
      const box = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
      return { album: box('#album-header'), lyrics: box('#viewport'), cover: box('#album-cover'), controls: box('#playback-controls'), theme: window.neoDiagnostics().theme };
    });
    assert.ok(geometry.album.right < geometry.lyrics.x); assert.ok(geometry.cover.width > 350); assert.ok(geometry.controls.bottom <= 1000);
    assert.ok(geometry.theme.contrast >= 7); assert.equal(await page.locator('#track-artist').innerText(), 'NeoESLyric · 静かな夜');
    await page.screenshot({ path: resolve(evidence, 'fullscreen.png'), animations: 'disabled' });
    await writeFile(resolve(evidence, 'layout.json'), JSON.stringify(geometry, null, 2));
  });
  await checkpoint('全屏3.5s静止后播控淡隐，鼠标移动恢复，设备菜单与拖动保持常显', async () => {
    await page.mouse.move(800, 200); await page.waitForTimeout(3800); assert.equal(await page.evaluate(() => window.neoDiagnostics().controlsHidden), true);
    await page.mouse.move(810, 205); await page.waitForFunction(() => !window.neoDiagnostics().controlsHidden);
    await page.locator('#audio-outputs-open').click(); await host({ type: 'audio_outputs', devices, selectedId: 'wasapi|2' });
    await page.waitForTimeout(3700); assert.equal(await page.evaluate(() => window.neoDiagnostics().controlsHidden), false);
    await page.locator('#audio-outputs-open').click();
    await changeRange('#playback-seek', [80000]); await page.waitForTimeout(3700); assert.equal(await page.evaluate(() => window.neoDiagnostics().controlsHidden), false);
    await changeRange('#playback-seek', [80123], true);
  });
  await checkpoint('ESC/F11/Alt+Enter和封面双击消息单次触发，歌词双击保留Seek', async () => {
    let before = commandCount('exit_fullscreen'); await page.keyboard.press('Escape'); assert.equal(commandCount('exit_fullscreen'), before + 1);
    before = commandCount('exit_fullscreen'); await page.keyboard.press('F11'); assert.equal(commandCount('exit_fullscreen'), before + 1);
    before = commandCount('exit_fullscreen'); await page.keyboard.press('Alt+Enter'); assert.equal(commandCount('exit_fullscreen'), before + 1);
    before = commandCount('exit_fullscreen');
    for (const shortcut of ['Control+F11', 'Shift+F11', 'Control+Alt+Enter', 'Alt+Shift+Enter']) await page.keyboard.press(shortcut);
    assert.equal(commandCount('exit_fullscreen'), before);
    before = commandCount('exit_fullscreen'); await page.locator('#album-cover').dblclick(); assert.equal(commandCount('exit_fullscreen'), before + 1);
    before = commandCount('exit_fullscreen'); await page.locator('.lyric-line.active').dblclick(); assert.equal(commandCount('exit_fullscreen'), before); assert.ok(commandCount('seek') > 0);
    assert.equal(outgoing.filter(message => message.type === 'exit_fullscreen').at(-1).viewMode, 'fullscreen');
  });
  await checkpoint('URL初始化全屏使ready自带fullscreen，面板模式回退保留默认极简布局', async () => {
    await page.goto('https://neoeslyric.local/?viewMode=fullscreen', { waitUntil: 'networkidle' });
    assert.equal(await page.evaluate(() => window.neoDiagnostics().viewMode), 'fullscreen');
    assert.equal(outgoing.filter(message => message.type === 'ready').at(-1).viewMode, 'fullscreen');
    await page.locator('#audio-outputs-open').click(); assert.equal(await page.locator('#audio-outputs').isVisible(), true);
    await host({ type: 'view_mode', viewMode: 'panel' }); assert.equal(await page.locator('#playback-controls').isVisible(), false);
    assert.equal(await page.locator('#audio-outputs').isVisible(), false);
    assert.equal(await page.evaluate(() => window.neoDiagnostics().viewMode), 'panel');
  });
  assert.equal(errors.length, 0, errors.join('\n'));
} catch (error) { failure = String(error); await page.screenshot({ path: resolve(evidence, 'failure.png') }).catch(() => {}); }
const diagnostics = await page.evaluate(() => window.neoDiagnostics?.()).catch(() => null);
await context.close();
const result = { date: new Date().toISOString(), passed: !failure && !errors.length, checks, errors, failure, diagnostics, commands: outgoing.filter(message => ['seek', 'play_pause', 'previous', 'next', 'set_volume', 'toggle_mute', 'list_audio_outputs', 'select_audio_output', 'enter_fullscreen', 'exit_fullscreen'].includes(message.type)) };
await writeFile(resolve(evidence, 'browser-results.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ passed: result.passed, checks: checks.length, failure, errors, evidence }, null, 2));
if (!result.passed) process.exitCode = 1;
