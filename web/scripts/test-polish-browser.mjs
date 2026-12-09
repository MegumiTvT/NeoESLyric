import { chromium } from 'playwright-core';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = resolve(root, 'web/dist'), evidence = resolve(root, 'evidence/polish-frontend');
await mkdir(evidence, { recursive: true });
const outgoing = [], checks = [], errors = [], requests = [];
let delayDictionary = true;
const context = await chromium.launchPersistentContext(resolve(root, 'tests/ui/.edge-polish-profile'), {
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
  viewport: { width: 380, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block',
});
await context.route('**/*', async route => {
  const url = new URL(route.request().url()); requests.push(url.href);
  if (url.origin !== 'https://neoeslyric.local') return route.abort();
  const path = resolve(dist, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!path.startsWith(dist + sep)) return route.abort();
  if (delayDictionary && path.endsWith('.gz')) await new Promise(resolve => setTimeout(resolve, 2000));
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
const settings = async patch => host({ type: 'settings', value: { ...(await page.evaluate(() => neoDiagnostics().settings)), ...patch } });
const read = () => page.evaluate(() => neoDiagnostics());
const setControl = async (selector, value) => page.locator(selector).evaluate((e, value) => {
  e.value = String(value); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
}, value);
const jp = '枯れ葉舞う町角を 駆け抜けてく乾いた風', zh = '在落叶飞舞的街角，干爽的秋风吹拂而过';
const raw = `[00:00]作词：Aimer\n[00:04]作曲：釣俊輔\n[00:08]编曲：釣俊輔/玉井健二\n[00:12]${jp}\n[00:12]${zh}\n[00:30]今日は君へ想いを\n[00:30]今天也向你传达心意\n[00:50]静かな夜に\n[00:50]在安静的夜里`;
let failure, plainTextMs, geometry;
try {
  await page.goto('https://neoeslyric.local/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.neoDiagnostics?.().firstPaintReady);
  await checkpoint('fresh independent defaults and first-paint-ready bridge', async () => {
    const d = await read();
    assert.equal(d.settings.panelFontSize, 18); assert.equal(d.settings.fullscreenFontSize, 36);
    assert.equal(d.settings.panelReadingMode, 'off'); assert.equal(d.settings.fullscreenReadingMode, 'romaji_all');
    assert.equal(d.settings.showAlbumCover, false); assert.equal(d.settings.panelBackgroundMode, 'host_theme');
    assert.ok(outgoing.some(m => m.type === 'first_paint_ready'));
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(13, 17, 23)');
  });
  // Existing six-item polish checks deliberately exercise the legacy album mesh.
  await settings({ showAlbumCover: true, panelBackgroundMode: 'cover' });
  await host({ type: 'track', trackId: 'polish', title: '茜さす · 双语样例', artist: 'Aimer', album: '隔离测试' });
  await host({ type: 'lyrics', trackId: 'polish', raw, source: 'local_file', durationMs: 90000 });
  await host({ type: 'playback_sync', trackId: 'polish', isPlaying: false, isPaused: true, positionMs: 16000, durationMs: 90000 });
  await checkpoint('panel off renders merged bilingual originals without dictionary', async () => {
    await page.waitForFunction(() => neoDiagnostics().lineCount === 6);
    assert.equal(await page.locator('.lyric-line').count(), 6);
    assert.ok((await page.locator('.translation').allTextContents()).includes(zh));
    assert.equal((await page.locator('rt').allTextContents()).join(''), '');
    assert.equal(requests.filter(x => x.endsWith('.gz')).length, 0);
  });
  await checkpoint('slow dictionary never blocks immediate original text', async () => {
    const start = performance.now();
    await settings({ panelReadingMode: 'romaji_all' });
    await page.waitForFunction(jp => [...document.querySelectorAll('.original')].some(e => e.textContent === jp), jp, { timeout: 1000 });
    plainTextMs = performance.now() - start;
    assert.ok(plainTextMs < 1000, `original display took ${plainTextMs}ms`);
    await page.waitForFunction(() => [...document.querySelectorAll('rt')].some(e => e.textContent), null, { timeout: 25000 });
    delayDictionary = false;
  });
  await checkpoint('real worker reads Japanese but never producer or translation', async () => {
    const lines = await page.locator('.lyric-line').evaluateAll(rows => rows.map(row => ({
      original: [...row.querySelectorAll('rb')].map(x => x.textContent).join(''),
      ruby: [...row.querySelectorAll('rt')].map(x => x.textContent).join(''), translationRuby: row.querySelectorAll('.translation rt').length,
    })));
    assert.ok(lines.some(row => row.original === jp && /kare/.test(row.ruby) && /machikado/.test(row.ruby.replaceAll(' ', ''))));
    assert.ok(lines.filter(row => /^(作词|作曲|编曲)/.test(row.original)).every(row => row.ruby === ''));
    assert.ok(lines.every(row => row.translationRuby === 0));
  });
  await checkpoint('pre-Polish cached documents upgrade translation and retain offsets', async () => {
    const document = { format: 'line_synced', source: 'cache', offsetMs: 90, baseOffsetMs: 40, hasSourceRomaji: false,
      lines: [{ index: 0, startMs: 12000, endMs: 12050, text: jp },
        { index: 1, startMs: 12050, endMs: 30000, text: zh },
        { index: 2, startMs: 30000, endMs: 50000, text: '今日は君へ想いを' }] };
    await host({ type: 'lyrics', trackId: 'polish', document, source: 'cache', offsetMs: 50 });
    await page.waitForFunction(() => neoDiagnostics().lineCount === 2 && neoDiagnostics().workerReady);
    const upgraded = outgoing.filter(m => m.type === 'cache_document').at(-1).document;
    assert.equal(upgraded.lines[0].translation, zh); assert.equal(upgraded.lines[0].endMs, 30000);
    assert.equal(upgraded.offsetMs, 90); assert.equal(upgraded.baseOffsetMs, 40);
    assert.equal(await page.locator('.translation rt').count(), 0);
  });
  await page.locator('#viewport').click({ button: 'right', position: { x: 30, y: 40 } });
  await page.getByRole('menuitem', { name: /面板外观与设置/ }).click();
  await checkpoint('two independent sliders and exact number controls accept 12px', async () => {
    for (const key of ['panelFontSize', 'fullscreenFontSize']) {
      assert.equal(await page.locator(`[data-setting="${key}"]`).getAttribute('min'), '12');
      assert.equal(await page.locator(`[data-setting-number="${key}"]`).count(), 1);
    }
    await setControl('[data-setting-number="panelFontSize"]', 12);
    assert.equal((await read()).effectiveFontSize, 12);
    assert.equal(await page.locator('[data-setting="panelFontSize"]').inputValue(), '12');
    await setControl('[data-setting="fullscreenFontSize"]', 14);
    assert.equal(await page.locator('[data-setting-number="fullscreenFontSize"]').inputValue(), '14');
    assert.equal((await read()).effectiveFontSize, 12);
  });
  await checkpoint('installed-font filtering, free input, persistence message and reset', async () => {
    await host({ type: 'installed_fonts', fonts: ['Microsoft YaHei UI', 'Yu Gothic UI', 'Arial'] });
    assert.equal(await page.locator('#installed-fonts option').count(), 3);
    await setControl('#font-family-input', 'Microsoft YaHei UI');
    assert.equal((await read()).settings.fontFamily, 'Microsoft YaHei UI');
    assert.ok(outgoing.some(m => m.type === 'settings' && m.value.fontFamily === 'Microsoft YaHei UI'));
    await setControl('#font-family-input', 'Custom Local Typeface');
    assert.equal((await read()).settings.fontFamily, 'Custom Local Typeface');
    await page.locator('#font-family-reset').click();
    assert.match((await read()).settings.fontFamily, /Yu Gothic UI/);
  });
  // Close settings without relying on an implementation-specific close label.
  await page.keyboard.press('Escape');
  await host({ type: 'view_mode', viewMode: 'fullscreen' }); await page.setViewportSize({ width: 1600, height: 1000 });
  await checkpoint('fullscreen independent reading default and 12px minimum', async () => {
    await page.waitForFunction(() => neoDiagnostics().effectiveReadingMode === 'romaji_all');
    assert.equal((await read()).effectiveFontSize, 14);
    await settings({ fullscreenFontSize: 12, panelFontSize: 18, panelReadingMode: 'off' });
    assert.equal((await read()).effectiveFontSize, 12);
    assert.equal((await read()).effectiveReadingMode, 'romaji_all');
    await settings({ fullscreenFontSize: 36 });
  });
  await checkpoint('idle album centers with GPU transform then returns smoothly', async () => {
    const box = () => page.locator('#album-presentation').evaluate(e => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      return { y: r.y, height: r.height, center: r.y + r.height / 2, transform: s.transform, transition: s.transitionDuration, property: s.transitionProperty };
    });
    await page.mouse.move(900, 200); await page.waitForTimeout(650); const active = await box();
    await page.waitForFunction(() => neoDiagnostics().controlsHidden); await page.waitForTimeout(650); const idle = await box();
    assert.ok(idle.y > active.y + 5, JSON.stringify({ active, idle }));
    assert.ok(Math.abs(idle.center - 500) < 4, JSON.stringify(idle));
    assert.ok(idle.transition.includes('0.55s')); assert.ok(idle.property.includes('transform'));
    await page.mouse.move(910, 210); await page.waitForTimeout(650); const restored = await box();
    assert.ok(Math.abs(restored.y - active.y) < 2, JSON.stringify({ active, restored }));
    geometry = { active, idle, restored };
  });
  await checkpoint('view reopen clears closing transition and retains settings', async () => {
    await host({ type: 'view_hidden', viewMode: 'fullscreen' });
    await host({ type: 'view_opened', viewMode: 'fullscreen' });
    assert.equal(await page.locator('#app').evaluate(e => e.classList.contains('view-closing')), false);
    await host({ type: 'view_mode', viewMode: 'panel' });
    assert.equal((await read()).effectiveFontSize, 18); assert.equal((await read()).effectiveReadingMode, 'off');
  });
  assert.equal(errors.length, 0, errors.join('\n'));
} catch (error) { failure = String(error); await page.screenshot({ path: resolve(evidence, 'failure.png') }).catch(() => {}); }
const diagnostics = await read().catch(() => null);
await context.close();
const result = { date: new Date().toISOString(), passed: !failure && !errors.length, checks, errors, failure, plainTextMs, geometry, diagnostics,
  dictionaryRequests: requests.filter(x => x.endsWith('.gz')).length, bridgeEvents: outgoing.filter(x => ['first_paint_ready', 'request_fonts'].includes(x.type)) };
await writeFile(resolve(evidence, 'browser-results.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ passed: result.passed, checks: checks.length, failure, plainTextMs, errors }));
if (!result.passed) process.exitCode = 1;
