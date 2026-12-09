import { chromium } from 'playwright-core';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = resolve(root, 'web/dist'), evidence = resolve(root, 'evidence/fix-panel-bg-browser');
await mkdir(evidence, { recursive: true });
const checks = [], errors = [], outgoing = [];
const context = await chromium.launchPersistentContext(resolve(root, 'tests/ui/.edge-polish2-profile'), {
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
  viewport: { width: 400, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block',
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
  window.chrome = { ...window.chrome, webview: { addEventListener: (_, fn) => listeners.push(fn), postMessage: m => window.__recordHostMessage(m) } };
  window.__host = m => listeners.forEach(fn => fn({ data: m }));
});
page.on('pageerror', error => errors.push(String(error)));
const host = message => page.evaluate(m => window.__host(m), message);
const read = () => page.evaluate(() => neoDiagnostics());
const settings = async patch => host({ type: 'settings', value: { ...(await read()).settings, ...patch } });
const check = async (name, fn) => { await fn(); checks.push({ name, passed: true }); };
const light = { background: '#fafafa', text: '#202124', highlight: '#bbddff' };
const dark = { background: '#181818', text: '#eeeeee', highlight: '#193949' };
let failure, transitions;
try {
  await page.goto('https://neoeslyric.local/', { waitUntil: 'networkidle' });
  await check('fresh panel defaults hide cover and follow host; fullscreen keeps cover', async () => {
    const d = await read();
    assert.equal(d.settings.showAlbumCover, false); assert.equal(d.settings.panelBackgroundMode, 'host_theme');
    assert.equal(d.settings.backgroundMode, 'cover'); assert.equal(d.effectiveBackgroundMode, 'host_theme');
    assert.equal(d.settings.panelReadingMode, 'off'); assert.equal(d.settings.fullscreenReadingMode, 'romaji_all');
  });
  await check('panel context menu switches and persists each background mode', async () => {
    await page.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 });
    for (const [label, mode] of [['纯色', 'solid'], ['深色专辑流光', 'cover'], ['跟随宿主主题', 'host_theme']]) {
      const choice = page.getByRole('menuitem', { name: label });
      assert.equal(await choice.count(), 1);
      await choice.click();
      assert.equal((await read()).settings.panelBackgroundMode, mode);
      assert.ok(outgoing.some(m => m.type === 'settings' && m.value.panelBackgroundMode === mode), `missing persisted ${mode} message`);
      if (mode !== 'host_theme') await page.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 });
    }
    assert.equal((await read()).settings.backgroundMode, 'cover', 'fullscreen album stream remains independent');
  });
  await host({ type: 'track', trackId: 'polish2', title: 'Polish-2', artist: '隔离样例', album: '本地' });
  await host({ type: 'cover', trackId: 'polish2', cover: await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const x = c.getContext('2d'); x.fillStyle = '#be8574'; x.fillRect(0, 0, 32, 32); return c.toDataURL();
  }) });
  await check('received album art stays hidden by default and toggle remains usable', async () => {
    assert.equal(await page.locator('#album-cover').isVisible(), false);
    await settings({ showAlbumCover: true }); assert.equal(await page.locator('#album-cover').isVisible(), true);
    await settings({ showAlbumCover: false }); assert.equal(await page.locator('#album-cover').isVisible(), false);
  });
  await check('host light/dark and every rendered transition frame meet WCAG', async () => {
    await host({ type: 'host_theme_colors', ...light }); await page.waitForTimeout(350);
    assert.equal((await read()).hostTheme.background, light.background);
    assert.ok((await read()).hostTheme.contrast >= 4.5);
    assert.ok((await read()).hostTheme.textContrast >= 4.5);
    await page.evaluate(() => {
      window.__themeFrames = [];
      const start = performance.now();
      const sample = () => { const d = neoDiagnostics(); window.__themeFrames.push({ background: d.hostTheme.background, contrast: d.hostTheme.contrast });
        if (performance.now() - start < 650) requestAnimationFrame(sample); };
      requestAnimationFrame(sample);
    });
    await host({ type: 'host_theme_colors', ...dark }); await page.waitForTimeout(700);
    transitions = await page.evaluate(() => window.__themeFrames);
    assert.ok(transitions.length >= 5); assert.ok(transitions.every(x => x.contrast >= 4.5), JSON.stringify(transitions));
    const d = await read(); assert.equal(d.hostTheme.background, dark.background); assert.ok(d.hostTheme.contrast >= 4.5);
  });
  await settings({ panelReadingMode: 'romaji_all' });
  await host({ type: 'lyrics', trackId: 'polish2', source: 'local_file', raw: '[00:00]枯れ葉 駆け抜け 乾いた 今日 町角\n[00:10]静かな夜に', durationMs: 20000 });
  await page.waitForFunction(() => neoDiagnostics().workerReady && [...document.querySelectorAll('rt')].some(e => e.textContent), null, { timeout: 25000 });
  await host({ type: 'playback_sync', trackId: 'polish2', isPlaying: false, isPaused: true, positionMs: 1500, durationMs: 20000 });
  await check('real dictionary splits mixed kana anchors and keeps pure kanji whole', async () => {
    const pairs = await page.locator('.lyric-line').first().locator('ruby').evaluateAll(nodes => nodes.map(n => [n.querySelector('rb').textContent, n.querySelector('rt').textContent]));
    for (const pair of [['枯', 'ka'], ['れ', 're'], ['葉', 'ha'], ['駆', 'ka'], ['抜', 'nu'], ['今日', 'kyou'], ['町角', 'machikado']])
      assert.ok(pairs.some(p => p[0] === pair[0] && p[1] === pair[1]), JSON.stringify({ pair, pairs }));
  });
  await host({ type: 'view_mode', viewMode: 'fullscreen' }); await page.setViewportSize({ width: 1400, height: 900 });
  await check('left-aligned fullscreen ruby/rt explicitly center every word', async () => {
    const styles = await page.locator('ruby.cluster').evaluateAll(nodes => nodes.filter(n => n.querySelector('rt').textContent).map(n => {
      const rt = n.querySelector('rt'), rb = n.querySelector('rb'), a = rb.getBoundingClientRect(), b = rt.getBoundingClientRect();
      return { ruby: getComputedStyle(n).rubyAlign, align: getComputedStyle(n).textAlign, rt: getComputedStyle(rt).textAlign, delta: Math.abs((a.left + a.right - b.left - b.right) / 2) };
    }));
    assert.ok(styles.length > 5); assert.ok(styles.every(s => s.ruby === 'center' && s.align === 'center' && s.rt === 'center' && s.delta < 1), JSON.stringify(styles));
  });
  await check('fullscreen ignores panel host palette and retains album mesh', async () => {
    assert.equal((await read()).effectiveBackgroundMode, 'cover');
    const before = (await read()).theme;
    await host({ type: 'host_theme_colors', ...light }); await page.waitForTimeout(350);
    assert.deepEqual((await read()).theme, before); assert.equal((await read()).effectiveBackgroundMode, 'cover');
  });
  await host({ type: 'lyrics', trackId: 'polish2', source: 'local_file', raw: '[0,3000](0,900,0)枯(900,300,0)れ(1200,900,0)葉(2100,900,0)舞う\n[3000,3000](3000,3000,0)今日', durationMs: 6000 });
  await page.waitForFunction(() => neoDiagnostics().workerReady && neoDiagnostics().timingModes.includes('word'));
  await check('true per-character sweep survives split with exact half-step', async () => {
    await host({ type: 'playback_sync', trackId: 'polish2', isPlaying: false, isPaused: true, positionMs: 1050, durationMs: 6000 });
    await page.waitForTimeout(100);
    const p = await page.locator('.lyric-line').first().locator('ruby').evaluateAll(nodes => nodes.map(n => ({ text: n.querySelector('rb').textContent, progress: parseFloat(n.style.getPropertyValue('--progress')) })));
    assert.equal(p[0].text, '枯'); assert.equal(p[0].progress, 100); assert.equal(p[1].text, 'れ'); assert.equal(p[1].progress, 50); assert.equal(p[2].progress, 0);
  });
  await check('production page has no runtime errors', async () => { assert.deepEqual(errors, []); assert.deepEqual((await read()).errors, []); });
} catch (error) { failure = String(error.stack || error); }
finally {
  await writeFile(resolve(evidence, 'browser-results.json'), JSON.stringify({ passed: !failure, checks, errors, failure, transitions }, null, 2));
  await context.close();
}
console.log(JSON.stringify({ passed: !failure, checks: checks.length, failure, evidence }));
if (failure) process.exitCode = 1;
