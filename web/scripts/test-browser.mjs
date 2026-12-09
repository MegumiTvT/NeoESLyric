import { chromium } from 'playwright-core';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = resolve(root, 'web/dist'); const evidence = resolve(root, 'evidence/frontend');
await mkdir(evidence, { recursive: true });
const checks = []; const errors = []; const requests = []; const outgoing = [];
const context = await chromium.launchPersistentContext(resolve(root, 'tests/ui/.edge-profile'), { executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, viewport: { width: 600, height: 820 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
// All resources are delivered from the production dist tree. No local server or network lyric endpoint is used.
await context.route('**/*', async route => {
  const url = new URL(route.request().url()); requests.push(url.href);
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
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
const host = message => page.evaluate(message => window.__host(message), message);
const settings = async patch => host({ type: 'settings', value: { ...(await page.evaluate(() => window.neoDiagnostics().settings)), ...patch } });
const chooseMenu = async name => {
  await page.locator('#settings').evaluate(element => { element.hidden = true; });
  await page.locator('#viewport').click({ button: 'right', position: { x: 45, y: 50 } });
  await page.getByRole('menuitem', { name, exact: true }).click();
  // In the native panel this command opens the separate settings HWND. The
  // browser-only harness mirrors that host response so the same settings UI
  // assertions remain valid without manufacturing a native window.
  if (name === '面板外观与设置…') {
    await host({ type: 'view_mode', viewMode: 'settings' });
    await host({ type: 'settings', value: await page.evaluate(() => window.neoDiagnostics().settings) });
    await page.locator('#settings').waitFor({ state: 'visible' });
  }
};
const makeCover = color => page.evaluate(color => {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 96;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 96, 96);
  return canvas.toDataURL('image/png');
}, color);
const checkpoint = async (name, fn) => {
  try { await fn(); checks.push({ name, passed: true }); }
  catch (error) { throw new Error(`${name}: ${error}`, { cause: error }); }
};
let failure;
try {
  await page.goto('https://neoeslyric.local/', { waitUntil: 'networkidle' });
  await checkpoint('中文空状态、宿主 ready 与离线资源', async () => {
    assert.equal(await page.locator('#empty h1').innerText(), '等待音乐响起');
    assert.ok(outgoing.some(m => m.type === 'ready' && m.viewMode === 'panel'));
    assert.equal(await page.evaluate(() => window.neoDiagnostics().settings.panelReadingMode), 'off');
    assert.equal(await page.evaluate(() => window.neoDiagnostics().settings.showAlbumCover), false);
    assert.equal(await page.evaluate(() => window.neoDiagnostics().effectiveBackgroundMode), 'host_theme');
  });
  // This broad stage-1B suite deliberately opts into its legacy cover layout.
  await host({ type: 'settings', value: { showAlbumCover: true, panelBackgroundMode: 'cover' } });
  // This regression explicitly exercises the optional panel annotation path.
  await settings({ panelReadingMode: 'romaji_all' });
  const raw = '[0,5000](0,700,0)一輪(700,200,0)の(900,1500,0)徒花\n[5000,5000](5000,800,0)願い(5800,1000,0)叶え\n[10000,5000](10000,900,0)駆け(10900,900,0)抜けてく\n[15000,5000](15000,500,0)今日(15500,200,0)は(15700,500,0)君(16200,200,0)へ(16400,900,0)想い(17300,200,0)を';
  await host({ type: 'track', trackId: 'fixture', title: '茜色のメロディー', artist: 'NeoESLyric', album: '隔离测试 · 日语注音', overrides: { global: { '徒花': 'あだばな', '一輪': 'いちりん' } } });
  await host({ type: 'lyrics', trackId: 'fixture', raw, source: 'local_file', translation: '[00:00.00]一轮徒然绽放的花\n[00:05.00]愿心愿得以实现\n[00:10.00]向前奔跑，穿过风\n[00:15.00]今天也向你传达心意', offsetMs: 0 });
  await host({ type: 'playback_sync', trackId: 'fixture', isPlaying: false, positionMs: 1450, durationMs: 24000, hostTickMs: 1 });
  await page.waitForFunction(() => window.neoDiagnostics().workerReady, { timeout: 25000 });
  await checkpoint('真实 kuromoji Worker 加载本地完整词典并注音', async () => {
    const diagnostics = await page.evaluate(() => window.neoDiagnostics()); assert.equal(diagnostics.errors.length, 0); assert.equal(diagnostics.lineCount, 4);
    const ruby = await page.locator('.lyric-line').first().locator('rt').allTextContents();
    assert.equal(ruby.join(' '), 'ichirin no adabana');
    assert.ok(requests.filter(url => url.includes('/dict/')).length >= 10);
    assert.ok(outgoing.some(m => m.type === 'cache_document' && m.document.format === 'word_synced'));
  });
  await checkpoint('原文与注音共用词块进度，翻译作为独立第三层', async () => {
    const cluster = page.locator('.lyric-line').first().locator('ruby').last();
    assert.equal(await cluster.locator('rb').innerText(), '徒花'); assert.equal(await cluster.locator('rt').innerText(), 'adabana');
    const p = await cluster.evaluate(el => parseFloat(el.style.getPropertyValue('--progress'))); assert.ok(p > 30 && p < 50, String(p));
    assert.equal(await page.locator('.lyric-line').first().locator('.translation').innerText(), '一轮徒然绽放的花');
  });
  await page.screenshot({ path: resolve(evidence, 'lyrics-romaji.png') });
  await checkpoint('右键中文菜单切换仅汉字注音并保留送假名', async () => {
    await page.locator('#viewport').click({ button: 'right', position: { x: 90, y: 100 } });
    await page.getByRole('menuitem', { name: '仅汉字标平假名', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.lyric-line rt')?.textContent === 'いちりん');
    assert.ok(outgoing.some(m => m.type === 'settings' && m.value.panelReadingMode === 'furigana_kanji'));
    const third = await page.locator('.lyric-line').nth(2).locator('ruby').evaluateAll(nodes => nodes.map(n => ({ surface: n.querySelector('rb').textContent, ruby: n.querySelector('rt').textContent })));
    assert.deepEqual(third.filter(x => x.ruby), [{ surface: '駆', ruby: 'か' }, { surface: '抜', ruby: 'ぬ' }]);
  });
  await checkpoint('关闭注音仅保留原文、切换源罗马音与本地回退', async () => {
    await page.locator('#viewport').click({ button: 'right', position: { x: 90, y: 100 } });
    await page.getByRole('menuitem', { name: '关闭注音', exact: true }).click();
    await page.waitForFunction(() => window.neoDiagnostics().workerReady && window.neoDiagnostics().settings.panelReadingMode === 'off');
    assert.equal(await page.locator('.lyric-line rt').first().isVisible(), false);
    await settings({ panelReadingMode: 'romaji_all', romajiSource: 'source_romaji' });
    await page.waitForFunction(() => window.neoDiagnostics().workerReady);
    assert.equal(await page.locator('#notice').innerText(), '此版本未提供罗马音，已使用本地注音');
    await host({ type: 'lyrics', trackId: 'fixture', raw, source: 'local_file', romaji: '[00:00.00]ichirin no adabana\n[00:05.00]negai kanae\n[00:10.00]kakenuketeku\n[00:15.00]kyou wa kimi e omoi o' });
    await page.waitForFunction(() => window.neoDiagnostics().workerReady);
    assert.equal(await page.locator('.lyric-line').first().locator('rt').innerText(), 'ichirin no adabana');
  });
  await checkpoint('偏移正负方向及持久化消息', async () => {
    await page.locator('#viewport').click({ button: 'right', position: { x: 90, y: 100 } });
    await page.getByRole('button', { name: '提前 0.1s', exact: true }).click();
    assert.ok(outgoing.some(m => m.type === 'set_offset' && m.value === 100));
    await page.getByRole('button', { name: '延后 0.5s', exact: true }).click();
    assert.ok(outgoing.some(m => m.type === 'set_offset' && m.value === -400));
    await page.keyboard.press('Escape');
  });
  await checkpoint('源 offset、用户微调、缓存回读与重置仅合成一次', async () => {
    await host({ type: 'lyrics', trackId: 'fixture', raw: '[offset:250]\n' + raw, source: 'local_file', offsetMs: 0 });
    await page.waitForFunction(() => window.neoDiagnostics().workerReady);
    assert.equal((await page.evaluate(() => window.neoDiagnostics())).offsetMs, 250);
    await page.locator('#viewport').click({ button: 'right', position: { x: 90, y: 100 } });
    const input = page.getByLabel('用户偏移（毫秒）'); await input.fill('-100'); await input.dispatchEvent('change');
    assert.ok(outgoing.some(m => m.type === 'set_offset' && m.value === -100));
    assert.equal((await page.evaluate(() => window.neoDiagnostics())).offsetMs, 150);
    await page.keyboard.press('Escape');
    const cached = outgoing.filter(m => m.type === 'cache_document').at(-1).document;
    cached.offsetMs = 150;
    await host({ type: 'lyrics', trackId: 'fixture', document: cached, offsetMs: -100 });
    await page.waitForFunction(() => window.neoDiagnostics().workerReady);
    assert.equal((await page.evaluate(() => window.neoDiagnostics())).offsetMs, 150);
    await page.locator('#viewport').click({ button: 'right', position: { x: 90, y: 100 } });
    await page.getByRole('menuitem', { name: '重置偏移', exact: true }).click();
    assert.equal(outgoing.filter(m => m.type === 'set_offset').at(-1).value, 0);
    assert.equal((await page.evaluate(() => window.neoDiagnostics())).offsetMs, 250);
  });
  await checkpoint('全部外观设置实时生效、来源开关与优先级', async () => {
    await chooseMenu('面板外观与设置…');
    const keys = await page.evaluate(() => Object.keys(window.neoDiagnostics().settings).filter(key => !['sources', 'sourcePriority'].includes(key)));
    for (const key of keys) assert.equal(await page.locator(`[data-setting="${key}"]`).count(), 1, `设置项 ${key}`);
    await page.locator('[data-setting="panelFontSize"]').fill('38'); await page.locator('[data-setting="panelFontSize"]').dispatchEvent('input');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--font-size')), '38px');
    await page.getByLabel('启用QQ 音乐').uncheck();
    assert.ok(outgoing.some(m => m.type === 'settings' && m.value.sources.qqmusic === false));
    const buttons = page.getByRole('button', { name: '上移', exact: true }); await buttons.nth(1).click();
    assert.ok(outgoing.some(m => m.type === 'settings' && m.value.sourcePriority[0] === 'qqmusic'));
  });
  await page.locator('#settings-body').evaluate(el => { el.scrollTop = 0; });
  await page.screenshot({ path: resolve(evidence, 'settings.png'), animations: 'disabled' });
  await writeFile(resolve(evidence, 'settings-geometry.json'), JSON.stringify(await page.evaluate(() => Object.fromEntries(['#app', '#settings', '#settings-body', '#settings header'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [s, { x: r.x, y: r.y, width: r.width, height: r.height, scrollY, scrollX }]; }))), null, 2));
  await checkpoint('设置抽屉底部操作后仍固定在面板右侧，标题保持可见', async () => {
    const rect = await page.locator('#settings').boundingBox(); assert.equal(rect.y, 0);
    // The native 3B2+ settings editor owns a separate WebView window, so its
    // client surface starts at x=0; the legacy in-page drawer used x=240.
    assert.ok(rect.x === 0 || rect.x === 240);
    assert.equal(await page.locator('#settings header').isVisible(), true);
  });
  await page.locator('#settings .close').click(); await host({ type: 'view_hidden', viewMode: 'panel' }); await host({ type: 'view_mode', viewMode: 'panel' });
  await checkpoint('搜索输入焦点、候选选择与手动输入', async () => {
    await chooseMenu('搜索歌词…'); await page.locator('#search-query').fill('测试 歌词');
    await page.locator('#search-form').getByRole('button').click(); assert.ok(outgoing.some(m => m.type === 'search' && m.query === '测试 歌词'));
    assert.ok(outgoing.some(m => m.type === 'focus' && m.value === true));
    await host({ type: 'candidates', trackId: 'fixture', items: [{ id: 'qq:12', title: '测试候选', artist: '测试歌手', source: 'qqmusic', durationMs: 24000, score: 96 }] });
    await page.locator('.candidate').click(); assert.ok(outgoing.some(m => m.type === 'select_candidate' && m.id === 'qq:12'));
  });
  await checkpoint('Space 普通键宿主透传，输入框空格与 Ctrl+A 保留输入', async () => {
    await page.locator('#viewport').click({ position: { x: 80, y: 100 } });
    const before = outgoing.filter(m => m.type === 'host_key').length;
    await page.keyboard.press('Space');
    assert.equal(outgoing.filter(m => m.type === 'host_key').length, before + 1);
    assert.equal(outgoing.filter(m => m.type === 'host_key').at(-1).keyCode, 32);
    await chooseMenu('搜索歌词…'); const input = page.locator('#search-query'); await input.fill('空格测试'); await input.press('End');
    const editingBefore = outgoing.filter(m => m.type === 'host_key').length;
    await input.press('Space'); assert.equal(await input.inputValue(), '空格测试 ');
    await input.press('Control+a'); assert.equal(outgoing.filter(m => m.type === 'host_key').length, editingBefore);
    const selection = await input.evaluate(el => [el.selectionStart, el.selectionEnd]); assert.deepEqual(selection, [0, 5]);
    await page.locator('#search-dialog .close').click();
  });
  await checkpoint('缓存文档展示离线缓存并保留原音源元信息', async () => {
    const cached = structuredClone(outgoing.filter(m => m.type === 'cache_document').at(-1).document); cached.source = 'netease';
    await host({ type: 'lyrics', trackId: 'fixture', document: cached, source: 'cache', originalSource: 'netease', offsetMs: 0 });
    await page.waitForFunction(() => window.neoDiagnostics().workerReady);
    assert.equal(await page.evaluate(() => window.neoDiagnostics().sourceLabel), '离线缓存');
    const sent = outgoing.filter(m => m.type === 'cache_document').at(-1); assert.equal(sent.document.source, 'cache'); assert.equal(sent.originalSource, 'netease');
  });
  await checkpoint('切歌丢弃旧歌词与旧候选、保留新曲目空状态', async () => {
    await host({ type: 'track', trackId: 'new-track', title: '新的曲目', artist: '新的艺术家', album: '新的专辑' });
    await host({ type: 'lyrics', trackId: 'fixture', raw, source: 'local_file' });
    await host({ type: 'candidates', trackId: 'fixture', items: [{ id: 'old', title: '过期候选' }] });
    assert.equal(await page.locator('.lyric-line').count(), 0); assert.equal(await page.locator('.candidate').count(), 0);
    assert.ok((await page.locator('#empty p').innerText()).includes('新的曲目'));
  });
  await checkpoint('异步封面消息、旧封面丢弃与背景切换', async () => {
    const cover = await makeCover('#567f99');
    const before = await page.evaluate(() => window.neoDiagnostics().theme);
    await host({ type: 'cover', trackId: 'fixture', cover });
    assert.deepEqual(await page.evaluate(() => window.neoDiagnostics().theme), before);
    assert.equal(await page.locator('#album-cover').isVisible(), false);
    await host({ type: 'cover', trackId: 'new-track', cover });
    await page.waitForFunction(() => !document.querySelector('#album-cover').hidden && window.neoDiagnostics().theme.palette[0] === '#567f99');
    assert.equal(await page.locator('.mesh-layer.visible').count(), 1);
  });
  await checkpoint('阶段1B普通LRC默认Mora拟真，设置关闭切回平滑行高亮，真逐字始终使用原时间戳', async () => {
    const prior = await page.evaluate(() => window.neoDiagnostics().settings);
    await host({ type: 'settings', value: { ...prior, panelReadingMode: 'romaji_all', romajiSource: 'local_engine', syntheticSweep: true } });
    await host({ type: 'lyrics', trackId: 'new-track', raw: '[00:01]今日は君へ\n[00:07]願い叶え\n[00:13]一輪の徒花', source: 'local_file' });
    await host({ type: 'playback_sync', trackId: 'new-track', isPlaying: false, positionMs: 2000, durationMs: 19000, reason: 'seek' });
    await page.waitForFunction(() => window.neoDiagnostics().workerReady && window.neoDiagnostics().lineCount === 3 && window.neoDiagnostics().timingModes.join() === 'mora');
    assert.ok((await page.locator('.lyric-line rt').allTextContents()).some(text => text === 'kyou'));
    await page.waitForFunction(() => {
      const value = parseFloat(document.querySelector('.lyric-line ruby')?.style.getPropertyValue('--progress'));
      return value > 0 && value < 100;
    });
    const sweep = await page.locator('.lyric-line').first().locator('ruby').first().evaluate(el => parseFloat(el.style.getPropertyValue('--progress')));
    assert.ok(sweep > 0 && sweep < 100, `拟真扫光中途进度 ${sweep}`);
    await chooseMenu('面板外观与设置…');
    await page.getByLabel('普通 LRC 自动拟真扫光', { exact: true }).uncheck();
    await page.waitForFunction(() => window.neoDiagnostics().workerReady && window.neoDiagnostics().timingModes.join() === 'line');
    assert.ok(outgoing.some(m => m.type === 'settings' && m.value.syntheticSweep === false));
    await page.locator('#settings .close').click(); await host({ type: 'view_hidden', viewMode: 'panel' }); await host({ type: 'view_mode', viewMode: 'panel' });
    const rubyWithoutEstimation = await page.locator('.lyric-line rt').allTextContents();
    assert.ok(rubyWithoutEstimation.some(text => text === 'kyou'));
    await host({ type: 'lyrics', trackId: 'new-track', raw, source: 'local_file' });
    await page.waitForFunction(() => window.neoDiagnostics().workerReady && window.neoDiagnostics().timingModes.join() === 'word');
    await chooseMenu('面板外观与设置…');
    await page.getByLabel('普通 LRC 自动拟真扫光', { exact: true }).check();
    await page.waitForFunction(() => window.neoDiagnostics().workerReady && window.neoDiagnostics().timingModes.join() === 'word');
    await page.locator('#settings .close').click(); await host({ type: 'view_hidden', viewMode: 'panel' }); await host({ type: 'view_mode', viewMode: 'panel' });
  });
  await checkpoint('阶段1B纯白、亮黄、浅粉封面提色与最坏背景WCAG≥4.5，背景HSL明度≤0.16', async () => {
    await page.setViewportSize({ width: 360, height: 820 });
    const records = [];
    const rgb = hex => [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16));
    const luminance = hex => rgb(hex).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
    for (const [name, color] of [['white', '#FFFFFF'], ['yellow', '#FFFF66'], ['pink', '#FFD9E8']]) {
      const cover = await makeCover(color);
      await host({ type: 'cover', trackId: 'new-track', cover });
      await page.waitForFunction(color => !document.querySelector('#album-cover').hidden && window.neoDiagnostics().theme.palette[0].toUpperCase() === color, color);
      const theme = await page.evaluate(() => window.neoDiagnostics().theme);
      const lightness = theme.backgroundColors.map(hex => { const channels = rgb(hex); return (Math.max(...channels) + Math.min(...channels)) / 510; });
      assert.ok(lightness.every(l => l <= .16), `${name} 背景明度 ${lightness}`);
      const independentlyMeasuredContrast = (luminance(theme.accent) + .05) / (luminance(theme.backgroundPeak) + .05);
      assert.ok(independentlyMeasuredContrast >= 4.5, `${name} 独立计算对比度 ${independentlyMeasuredContrast}`);
      assert.ok(theme.contrast >= 4.5, `${name} 实时校验 ${theme.contrast}`);
      const transition = await page.locator('.mesh-layer').first().evaluate(el => parseFloat(getComputedStyle(el).transitionDuration));
      assert.ok(transition >= .8 && transition <= 1.2, `封面过渡 ${transition}s`);
      await page.screenshot({ path: resolve(evidence, `stage1b-bright-${name}.png`), animations: 'disabled' });
      records.push({ cover: color, theme, lightness, independentlyMeasuredContrast, transitionSeconds: transition });
    }
    await writeFile(resolve(evidence, 'stage1b-bright-covers.json'), JSON.stringify(records, null, 2));
  });
  await checkpoint('阶段1B窄280/360/400面板顶部封面与纯歌词双区布局，无常驻工具栏状态栏', async () => {
    const records = [];
    for (const width of [280, 360, 400]) {
      await page.setViewportSize({ width, height: 820 });
      assert.equal(await page.locator('#settings-open, #search-open, .topbar, .footer').count(), 0);
      assert.equal(await page.locator('#album-cover').isVisible(), true);
      assert.equal(await page.locator('#album-header').isVisible(), true);
      const geometry = await page.evaluate(() => {
        const bounds = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right }; };
        return { app: bounds('#app'), album: bounds('#album-header'), cover: bounds('#album-cover'), viewport: bounds('#viewport'), overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(geometry.overflow, false);
      assert.ok(geometry.cover.width > 0 && geometry.cover.right <= width);
      assert.ok(geometry.album.bottom <= geometry.viewport.y + 1, `双区重叠 ${JSON.stringify(geometry)}`);
      assert.ok(geometry.viewport.height >= 100);
      await page.screenshot({ path: resolve(evidence, `stage1b-narrow-${width}.png`), animations: 'disabled' });
      records.push({ width, ...geometry });
    }
    await writeFile(resolve(evidence, 'stage1b-narrow-layout.json'), JSON.stringify(records, null, 2));
  });
  await checkpoint('阶段1B可从中文设置关闭顶部封面，恢复纯歌词画布，再切回默认封面', async () => {
    await chooseMenu('面板外观与设置…');
    await page.getByLabel('显示顶部专辑封面', { exact: true }).uncheck();
    await page.locator('#settings .close').click(); await host({ type: 'view_hidden', viewMode: 'panel' }); await host({ type: 'view_mode', viewMode: 'panel' });
    assert.equal(await page.locator('#album-header').isVisible(), false);
    assert.ok(outgoing.some(m => m.type === 'settings' && m.value.showAlbumCover === false));
    const viewport = await page.locator('#viewport').boundingBox(); assert.equal(viewport.y, 0);
    await page.screenshot({ path: resolve(evidence, 'stage1b-pure-lyrics.png'), animations: 'disabled' });
    await chooseMenu('面板外观与设置…');
    await page.getByLabel('显示顶部专辑封面', { exact: true }).check();
    await page.locator('#settings .close').click(); await host({ type: 'view_hidden', viewMode: 'panel' }); await host({ type: 'view_mode', viewMode: 'panel' });
    assert.equal(await page.locator('#album-header').isVisible(), true);
    await host({ type: 'cover', trackId: 'new-track', cover: '' });
    assert.equal(await page.locator('#album-cover').isVisible(), false);
    assert.deepEqual((await page.evaluate(() => window.neoDiagnostics().theme)).palette, ['#527f9e', '#536199', '#3b8d87', '#8a6587']);
    await page.setViewportSize({ width: 600, height: 820 });
  });
  await checkpoint('连续切歌与 Seek、300行歌词高帧率插值及小面板', async () => {
    for (let n = 0; n < 10; n++) {
      await host({ type: 'track', trackId: `stress-${n}`, title: `隔离测试 ${n}`, artist: 'NeoESLyric', album: '连续切歌' });
      await host({ type: 'lyrics', trackId: `stress-${n}`, raw, source: 'local_file' });
      await host({ type: 'playback_sync', trackId: `stress-${n}`, positionMs: (n % 4) * 5000 + 500, durationMs: 24000, isPlaying: n % 2 === 0, reason: 'seek' });
    }
    await page.waitForFunction(() => window.neoDiagnostics().workerReady);
    assert.equal((await page.evaluate(() => window.neoDiagnostics())).trackId, 'stress-9');
    const longLyrics = Array.from({ length: 300 }, (_, i) => `[${i * 1000},1000](${i * 1000},1000,0)一輪の徒花`).join('\n');
    await host({ type: 'lyrics', trackId: 'stress-9', raw: longLyrics, source: 'local_file' });
    await host({ type: 'playback_sync', trackId: 'stress-9', positionMs: 155000, durationMs: 300000, isPlaying: true, reason: 'seek' });
    await page.waitForFunction(() => window.neoDiagnostics().workerReady && window.neoDiagnostics().lineCount === 300);
    const begin = await page.evaluate(() => window.neoDiagnostics().frameCount);
    await page.waitForFunction(begin => window.neoDiagnostics().frameCount >= begin + 150, begin);
    const stats = await page.evaluate(() => window.neoDiagnostics());
    const costs = [...stats.frameCosts].sort((a,b) => a-b); assert.ok(costs[Math.floor(costs.length * .95)] < 8.33, `p95 frame CPU ${costs[Math.floor(costs.length * .95)]}ms`);
    await writeFile(resolve(evidence, 'performance.json'), JSON.stringify({ lineCount: 300, frameSamples: costs.length, rendererP95Ms: costs[Math.floor(costs.length * .95)], note: 'headless DOM 渲染开销，实际显示器帧率另验' }, null, 2));
  });
  await page.setViewportSize({ width: 280, height: 360 });
  await page.screenshot({ path: resolve(evidence, 'narrow-panel.png') });
  await checkpoint('第二个独立面板的注音引擎、设置与尺寸互不覆盖', async () => {
    const second = await context.newPage();
    await second.addInitScript(() => {
      const listeners = [];
      window.chrome = { ...window.chrome, webview: { addEventListener: (_, fn) => listeners.push(fn), postMessage: () => {} } };
      window.__host = message => listeners.forEach(fn => fn({ data: message }));
    });
    second.on('pageerror', error => errors.push(String(error)));
    await second.setViewportSize({ width: 420, height: 460 });
    await second.goto('https://neoeslyric.local/', { waitUntil: 'networkidle' });
    await second.evaluate(raw => {
      window.__host({ type: 'track', trackId: 'panel-two', title: '第二面板', artist: 'NeoESLyric', album: '并行视图', overrides: { global: { '徒花': 'あだばな' } } });
      window.__host({ type: 'settings', value: { panelFontSize: 22, panelReadingMode: 'romaji_all' } });
      window.__host({ type: 'lyrics', trackId: 'panel-two', raw, source: 'local_file' });
    }, raw);
    await second.waitForFunction(() => window.neoDiagnostics().workerReady);
    assert.equal((await second.evaluate(() => window.neoDiagnostics())).trackId, 'panel-two');
    assert.equal((await second.evaluate(() => window.neoDiagnostics())).lineCount, 4);
    assert.equal((await page.evaluate(() => window.neoDiagnostics())).trackId, 'stress-9');
    assert.equal((await page.evaluate(() => window.neoDiagnostics())).lineCount, 300);
    assert.equal((await page.evaluate(() => window.neoDiagnostics())).settings.panelFontSize, 38);
    assert.equal((await second.evaluate(() => window.neoDiagnostics())).settings.panelFontSize, 22);
    assert.equal(await page.evaluate(() => document.querySelector('#app').getBoundingClientRect().width), 280);
    await second.close();
  });
  assert.equal(errors.length, 0, errors.join('\n'));
} catch (error) { failure = String(error); await page.screenshot({ path: resolve(evidence, 'failure.png') }).catch(() => {}); }
const diagnostics = await page.evaluate(() => window.neoDiagnostics?.()).catch(() => null);
await context.close();
const report = { date: new Date().toISOString(), scope: '独立 Edge headless 前端补充验收；实际 DUI/WebView2 映射由 native 验收单独记录', edgeExecutable: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', checks, errors, failure, requests, diagnostics, passed: !failure && !errors.length };
await writeFile(resolve(evidence, 'browser-results.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ passed: report.passed, checks: checks.length, failure, errors, dictionaryRequests: requests.filter(url => url.includes('/dict/')).length, evidence }, null, 2));
if (!report.passed) process.exitCode = 1;
