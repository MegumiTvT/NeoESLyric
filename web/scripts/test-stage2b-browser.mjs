import { chromium } from 'playwright-core';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';

// Inspect actual Chromium RGBA screenshots, reconstructing all five PNG row filters.
function pixelAlpha(png, x, y) {
  let width, height, data = [], color, depth;
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset), type = png.toString('ascii', offset + 4, offset + 8), body = png.subarray(offset + 8, offset + 8 + size);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]; color = body[9]; }
    if (type === 'IDAT') data.push(body);
    offset += 12 + size;
  }
  assert.equal(depth, 8); assert.equal(color, 6); assert.ok(x < width && y < height);
  const packed = inflateSync(Buffer.concat(data)), stride = width * 4, pixels = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let row = 0; row < height; row++) {
    const filter = packed[row * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const index = row * stride + i, a = i >= 4 ? pixels[index - 4] : 0, b = row ? pixels[index - stride] : 0, c = row && i >= 4 ? pixels[index - stride - 4] : 0;
      const prediction = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : paeth(a, b, c);
      pixels[index] = (packed[row * (stride + 1) + i + 1] + prediction) & 255;
    }
  }
  return pixels[(y * width + x) * 4 + 3];
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = resolve(root, 'web/dist'), evidence = resolve(root, 'evidence/stage2b-frontend');
await mkdir(evidence, { recursive: true });
const outgoing = [], checks = [], errors = [];
const context = await chromium.launchPersistentContext(resolve(root, 'tests/ui/.edge-stage2b-profile'), {
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
  viewport: { width: 1080, height: 230 }, deviceScaleFactor: 1, serviceWorkers: 'block',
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
const checkpoint = async (name, fn) => { await fn(); checks.push({ name, passed: true }); };
const overlayMessages = () => outgoing.filter(message => message.type === 'overlay_command');
const fixture = async () => {
  await host({ type: 'track', trackId: 'stage2b', title: '透明なメロディー', artist: 'NeoESLyric', album: '夜の窓', overrides: { global: { '一輪': 'いちりん', '徒花': 'あだばな' } } });
  await host({ type: 'lyrics', trackId: 'stage2b', raw: '[0,5000](0,1500,0)一輪(1500,500,0)の(2000,3000,0)徒花\n[5000,5000](5000,2000,0)願い(7000,3000,0)叶え\n[10000,5000](10000,2000,0)駆け(12000,3000,0)抜けてく\n[15000,5000](15000,1500,0)今日(16500,500,0)は(17000,1500,0)君(18500,500,0)へ', translation: '[00:00]一轮徒然绽放的花\n[00:05]愿心愿得以实现\n[00:10]向前奔跑，穿过风\n[00:15]今天也向你传达心意', source: 'local_file', durationMs: 20000 });
  await sync(2500); await page.waitForFunction(() => window.neoDiagnostics().workerReady);
};
const sync = positionMs => host({ type: 'playback_sync', trackId: 'stage2b', isPlaying: false, positionMs, durationMs: 20000, hostTickMs: 1, force: true });
const menuItem = async label => { await page.locator('#viewport').click({ button: 'right', position: { x: 30, y: 30 } }); await page.getByRole('menuitem', { name: label, exact: true }).click(); };
let failure;
try {
  await page.goto('https://neoeslyric.local/?viewMode=desktop', { waitUntil: 'networkidle' });
  await checkpoint('desktop URL/ready初始化，html/body/app及全部背景层透明', async () => {
    assert.equal(outgoing.filter(message => message.type === 'ready').at(-1).viewMode, 'desktop');
    const css = await page.evaluate(() => ({ backgrounds: ['html', 'body', '#app'].map(selector => getComputedStyle(document.querySelector(selector)).backgroundColor), paints: ['.mesh-layer', '.shade', '.album-header'].map(selector => getComputedStyle(document.querySelector(selector)).display) }));
    assert.ok(css.backgrounds.every(color => color === 'rgba(0, 0, 0, 0)'), JSON.stringify(css));
    assert.ok(css.paints.every(display => display === 'none'), JSON.stringify(css));
  });
  await fixture();
  await checkpoint('桌面仅当前句居中，注音/日文/中文完整；原文与ruby同步真逐字扫光和柔暗描边', async () => {
    assert.equal(await page.locator('.lyric-line:visible').count(), 1);
    assert.equal(await page.locator('.lyric-line.active .original').innerText().then(text => text.replaceAll('\n', '')), '一輪ichirinのno徒花adabana');
    assert.equal(await page.locator('.lyric-line.active .translation').innerText(), '一轮徒然绽放的花');
    const geometry = await page.evaluate(() => {
      const row = document.querySelector('.lyric-line.active'), box = row.getBoundingClientRect(), cluster = row.querySelector('ruby:last-child');
      return { center: box.x + box.width / 2, progress: cluster.style.getPropertyValue('--progress'), rb: getComputedStyle(cluster.querySelector('rb')).backgroundImage, rt: getComputedStyle(cluster.querySelector('rt')).backgroundImage, stroke: getComputedStyle(cluster.querySelector('rb')).webkitTextStrokeWidth, filter: getComputedStyle(cluster.querySelector('rb')).filter };
    });
    assert.ok(Math.abs(geometry.center - 540) <= 2); assert.equal(geometry.rb, geometry.rt);
    assert.ok(parseFloat(geometry.progress) > 0 && parseFloat(geometry.progress) < 100); assert.equal(geometry.stroke, '1px'); assert.match(geometry.filter, /drop-shadow/);
    const shot = await page.screenshot({ path: resolve(evidence, 'desktop.png'), omitBackground: true }); assert.equal(pixelAlpha(shot, 0, 0), 0);
    await sync(5500); await page.waitForFunction(() => window.neoDiagnostics().activeLine === 1);
    assert.equal(await page.locator('.lyric-line:visible').count(), 1); assert.match(await page.locator('.lyric-line.active').innerText(), /願い/);
  });
  await checkpoint('桌面hover控制条平滑浮现/出界淡隐，抓手、锁定、关闭和八边resize命令准确', async () => {
    await page.mouse.move(500, 90); await page.waitForTimeout(260);
    assert.equal(await page.locator('.overlay-toolbar').evaluate(element => getComputedStyle(element).opacity), '1');
    for (const [selector, action, extra] of [['.overlay-grip', 'drag', {}], ['#desktop-lock', 'toggle_lock', {}], ['#overlay-close', 'close', {}]]) {
      if (action === 'drag') await page.locator(selector).dispatchEvent('pointerdown', { button: 0 }); else await page.locator(selector).click();
      assert.deepEqual(overlayMessages().at(-1), { type: 'overlay_command', target: 'desktop', action, viewMode: 'desktop', ...extra });
    }
    for (const edge of ['left', 'right', 'top', 'bottom', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight']) {
      await page.locator(`[data-resize="${edge}"]`).dispatchEvent('pointerdown', { button: 0 }); assert.equal(overlayMessages().at(-1).edge, edge); assert.equal(overlayMessages().at(-1).action, 'resize');
    }
    await page.mouse.move(-5, -5); await page.waitForTimeout(850);
    assert.equal(await page.locator('.overlay-toolbar').evaluate(element => getComputedStyle(element).opacity), '0');
  });
  await checkpoint('宿主持久化锁定恢复隐藏操作条、解锁恢复；面板中文菜单随状态广播变化', async () => {
    await host({ type: 'window_state', desktop: { open: true, locked: true }, floating: { open: false, opacity: .62 } });
    assert.equal(await page.locator('#app').evaluate(element => element.classList.contains('desktop-locked')), true);
    assert.equal(await page.locator('.overlay-toolbar').evaluate(element => element.inert), true);
    await host({ type: 'view_mode', viewMode: 'panel' }); await page.setViewportSize({ width: 420, height: 900 });
    await menuItem('解锁桌面歌词'); assert.equal(overlayMessages().at(-1).action, 'unlock');
    await host({ type: 'window_state', desktop: { open: true, locked: false } });
    await menuItem('锁定桌面歌词'); assert.equal(overlayMessages().at(-1).action, 'lock');
    await menuItem('桌面歌词（开关）'); assert.equal(overlayMessages().at(-1).target, 'desktop'); assert.equal(overlayMessages().at(-1).action, 'toggle');
    await menuItem('悬浮歌词（开关）'); assert.equal(overlayMessages().at(-1).target, 'floating');
    assert.equal(await page.locator('.overlay-toolbar').isVisible(), false);
  });
  await checkpoint('floating URL/ready初始化，紧凑多行保留动态深色主题、中文菜单及共享歌词', async () => {
    await page.goto('https://neoeslyric.local/?viewMode=floating', { waitUntil: 'networkidle' }); await page.setViewportSize({ width: 460, height: 640 });
    assert.equal(outgoing.filter(message => message.type === 'ready').at(-1).viewMode, 'floating');
    await fixture(); await sync(5500); await host({ type: 'window_state', desktop: { open: true, locked: false }, floating: { open: true, opacity: .62 } });
    assert.equal(await page.locator('.album-header').isVisible(), false); assert.equal(await page.locator('#playback-controls').isVisible(), false);
    assert.equal(await page.locator('.lyric-line:visible').count(), 4); assert.equal(await page.locator('.overlay-toolbar').isVisible(), true);
    assert.ok(await page.locator('.lyric-line.active rt').count() > 0); assert.ok(await page.locator('.lyric-line.active .translation').isVisible());
    assert.ok(await page.evaluate(() => window.neoDiagnostics().theme.contrast) >= 7);
    assert.equal(await page.locator('#floating-opacity').inputValue(), '0.62');
    await page.screenshot({ path: resolve(evidence, 'floating.png'), animations: 'disabled' });
  });
  await checkpoint('浮窗背景透明度拖动只本地预览，松手持久化一次并按native确认恢复', async () => {
    const before = overlayMessages().length;
    await page.locator('#floating-opacity').evaluate(input => { input.value = '.45'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(overlayMessages().length, before);
    await host({ type: 'window_state', floating: { opacity: .8 } }); assert.equal(await page.locator('#floating-opacity').inputValue(), '0.45');
    await page.locator('#floating-opacity').dispatchEvent('change'); assert.equal(overlayMessages().at(-1).value, .45); assert.equal(overlayMessages().at(-1).action, 'opacity');
    await host({ type: 'window_state', floating: { opacity: .45 } });
    assert.equal(await page.locator('#app').evaluate(element => element.style.getPropertyValue('--floating-opacity')), '0.45');
    const titleColor = await page.locator('.lyric-line.active').evaluate(element => getComputedStyle(element).opacity); assert.equal(titleColor, '1');
  });
  await checkpoint('floating透明根画布，实际PNG背景alpha随滑杆改变且歌词保持不透明', async () => {
    const backgrounds = await page.evaluate(() => ['html', 'body', '#app'].map(selector => getComputedStyle(document.querySelector(selector)).backgroundColor));
    assert.ok(backgrounds.every(value => value === 'rgba(0, 0, 0, 0)'), JSON.stringify(backgrounds));
    const alphas = [];
    for (const value of [.25, 1]) {
      await page.locator('#floating-opacity').evaluate((input, value) => { input.value = String(value); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }, value);
      await host({ type: 'window_state', floating: { opacity: value } }); await page.waitForTimeout(1150);
      const png = await page.screenshot({ path: resolve(evidence, `floating-alpha-${value}.png`), omitBackground: true });
      alphas.push(pixelAlpha(png, 12, 70));
      assert.equal(await page.locator('.lyric-line.active').evaluate(element => getComputedStyle(element).opacity), '1');
    }
    assert.ok(alphas[0] < 180 && alphas[1] >= 254 && alphas[1] - alphas[0] >= 70, JSON.stringify(alphas));
    await writeFile(resolve(evidence, 'floating-alpha.json'), JSON.stringify({ low: alphas[0], high: alphas[1], difference: alphas[1] - alphas[0] }, null, 2));
  });
  await checkpoint('浮窗标题及空白拖动、边角调整，歌词保留双击Seek、空白双击不误开全屏', async () => {
    await page.locator('.overlay-grip').dispatchEvent('pointerdown', { button: 0 }); assert.equal(overlayMessages().at(-1).action, 'drag'); assert.equal(overlayMessages().at(-1).target, 'floating');
    await page.locator('#viewport').dispatchEvent('pointerdown', { button: 0 }); assert.equal(overlayMessages().at(-1).action, 'drag');
    await page.locator('[data-resize="bottomRight"]').dispatchEvent('pointerdown', { button: 0 }); assert.equal(overlayMessages().at(-1).edge, 'bottomRight');
    const before = outgoing.filter(message => message.type === 'enter_fullscreen').length;
    await page.locator('#viewport').dispatchEvent('dblclick'); assert.equal(outgoing.filter(message => message.type === 'enter_fullscreen').length, before);
    await page.locator('.lyric-line.active').dblclick(); assert.equal(outgoing.filter(message => message.type === 'seek').at(-1).positionMs, 5000);
  });
  await checkpoint('注音按钮三态循环广播设置、普通LRC保留Mora拟真扫光并可关闭翻译', async () => {
    await page.locator('#overlay-reading').click(); assert.equal(outgoing.filter(message => message.type === 'settings').at(-1).value.floatingReadingMode, 'furigana_kanji');
    await page.locator('#overlay-reading').click(); assert.equal(outgoing.filter(message => message.type === 'settings').at(-1).value.floatingReadingMode, 'off');
    await page.locator('#overlay-reading').click(); assert.equal(outgoing.filter(message => message.type === 'settings').at(-1).value.floatingReadingMode, 'romaji_all');
    await host({ type: 'lyrics', trackId: 'stage2b', raw: '[00:00]一輪の徒花\n[00:05]願い叶え', source: 'local_file', durationMs: 10000 });
    await sync(1200); await page.waitForFunction(() => window.neoDiagnostics().workerReady && window.neoDiagnostics().timingModes.includes('mora'));
    assert.equal(await page.locator('.translation').count(), 0);
    await host({ type: 'view_mode', viewMode: 'desktop' }); await page.setViewportSize({ width: 900, height: 210 });
    await page.waitForFunction(() => document.querySelectorAll('.lyric-line.active').length === 1);
    assert.equal(await page.locator('.lyric-line:visible').count(), 1); assert.ok(await page.locator('.lyric-line.active rt').count() > 0);
  });
  assert.equal(errors.length, 0, errors.join('\n'));
} catch (error) { failure = String(error); await page.screenshot({ path: resolve(evidence, 'failure.png') }).catch(() => {}); }
const diagnostics = await page.evaluate(() => window.neoDiagnostics?.()).catch(() => null);
await context.close();
const result = { date: new Date().toISOString(), passed: !failure && !errors.length, checks, errors, failure, diagnostics, commands: overlayMessages() };
await writeFile(resolve(evidence, 'browser-results.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ passed: result.passed, checks: checks.length, failure, errors, evidence }, null, 2));
if (!result.passed) process.exitCode = 1;
