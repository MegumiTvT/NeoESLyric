import { chromium } from 'playwright-core';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = process.env.NEO_WEB_DIST ? resolve(root, process.env.NEO_WEB_DIST) : resolve(root, 'web/dist');
const evidence = resolve(root, 'evidence/polish-startup-browser.json');
await mkdir(resolve(root, 'evidence'), { recursive: true });
const checks = [], errors = [], observations = {};
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
await context.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.origin !== 'https://neoeslyric.local') return route.abort();
  const path = resolve(dist, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!path.startsWith(dist + sep)) return route.abort();
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.gz': 'application/octet-stream' };
  try { await route.fulfill({ status: 200, body: await readFile(path), contentType: types[extname(path)] || 'application/octet-stream' }); }
  catch { await route.fulfill({ status: 404, body: 'not found' }); }
});
const check = async (name, fn) => { await fn(); checks.push({ name, passed: true }); };
async function open(view, earlyReading = false, options = {}) {
  const page = await context.newPage(); page.on('pageerror', error => errors.push(String(error)));
  await page.addInitScript(({ earlyReading, options }) => {
    window.__outgoing = []; window.__workerStarts = [];
    if (options.suspendAnimationFrames) window.requestAnimationFrame = () => 1;
    if (options.throttleTimers) {
      const schedule = window.setTimeout.bind(window);
      window.setTimeout = (callback, delay, ...args) => schedule(callback, Math.max(1000, Number(delay) || 0), ...args);
    }
    if (options.freezeSchedulers) {
      const timers = [];
      window.__runTimer = delay => { const timer = timers.find(timer => timer.delay === delay); if (!timer) throw Error('Timer not registered: ' + delay); timer.callback(); };
      window.requestAnimationFrame = () => 1;
      window.setTimeout = (callback, delay, ...args) => { timers.push({ delay, callback: () => callback(...args) }); return timers.length; };
      window.setInterval = () => 1;
    }
    if (options.freezeMessageChannels) {
      const channels = [];
      window.MessageChannel = class {
        constructor() { this.port1 = { onmessage: null, close() {} }; this.port2 = { postMessage() {}, close() {} }; channels.push(this); }
      };
      window.__releaseChannels = () => channels.forEach(channel => channel.port1.onmessage?.({ data: null }));
    }
    let fontRequests = 0;
    const OriginalWorker = Worker;
    window.Worker = class extends OriginalWorker {
      constructor(...args) { window.__workerStarts.push(performance.now()); super(...args); }
    };
    const listeners = [];
    window.__host = message => listeners.forEach(listener => listener({ data: message }));
    window.chrome = { ...window.chrome, webview: {
      addEventListener: (_, listener) => listeners.push(listener),
      postMessage: message => {
        window.__outgoing.push({ ...message, at: performance.now() });
        if (message.type === 'first_paint_ready') {
          const app = document.querySelector('#app'), bounds = app.getBoundingClientRect(), style = getComputedStyle(app);
          window.__firstPaintSurface = { hidden: document.hidden, width: bounds.width, height: bounds.height,
            background: style.backgroundColor, position: style.position, firstLine: document.querySelector('.original')?.textContent,
            fontSize: getComputedStyle(document.querySelector('.lyrics')).fontSize,
            emptyHeading: document.querySelector('#empty h1').textContent, emptyVisible: !document.querySelector('#empty').hidden,
            diagnostics: neoDiagnostics() };
        }
        if (message.type === 'ready') {
          if (earlyReading) window.__host({ type: 'settings', value: { panelReadingMode: 'romaji_all' } });
          window.__host({ type: 'track', trackId: 'startup-browser', title: '雲の向こうへ', artist: '隔离样例', album: '本地' });
          const deliverLyrics = () => window.__host({ type: 'lyrics', trackId: 'startup-browser', source: 'cache', durationMs: 10000,
            raw: '[00:00]  雲の向こうへ\n[00:05]青い空', translation: '[00:00]云的彼端\n[00:05]蓝天' });
          window.__deliverLyrics = deliverLyrics;
          if (!options.manualLyrics) { if (options.delayLyrics) setTimeout(deliverLyrics, options.delayLyrics); else deliverLyrics(); }
          window.__host({ type: 'playback_sync', trackId: 'startup-browser', isPlaying: false, positionMs: 0, durationMs: 10000 });
        }
        if (message.type === 'request_fonts') {
          if (options.failFontsOnce && ++fontRequests === 1) window.__host({ type: 'fonts_error', message: 'isolated font enumeration failure' });
          else window.__host({ type: 'installed_fonts', fonts: ['Yu Gothic UI', 'Microsoft YaHei UI', 'Noto Sans CJK JP', '思源宋体 CN'] });
        }
      }
    } };
  }, { earlyReading, options });
  await page.goto('https://neoeslyric.local/index.html?viewMode=' + view, { waitUntil: 'domcontentloaded' });
  if (options.hostDriven) await page.evaluate(() => window.__host({ type: 'prepare_first_paint' }));
  if (!options.manualLyrics) await page.waitForFunction(() => neoDiagnostics().firstPaintReady && neoDiagnostics().lineCount === 2, null, { polling: 25 });
  return page;
}
const host = (page, message) => page.evaluate(value => window.__host(value), message);
let failure;
try {
  const panel = await open('panel');
  await check('default panel paints cached lyrics with no Worker/font request on its first frame', async () => {
    await panel.waitForFunction(() => neoDiagnostics().dictionaryReady, null, { timeout: 25000 });
    const state = await panel.evaluate(() => {
      const first = __outgoing.find(row => row.type === 'first_paint_ready');
      const warm = __outgoing.find(row => row.type === 'diagnostic' && row.event === 'dictionary_warmup_started');
      return { first, warm, workers: __workerStarts, fonts: __outgoing.filter(row => row.type === 'request_fonts'),
        d: neoDiagnostics(), text: document.querySelector('.original').textContent };
    });
    observations.panel = state;
    assert.equal(state.d.effectiveReadingMode, 'off'); assert.equal(state.d.lineCount, 2); assert.equal(state.d.workerReady, true);
    assert.equal(state.fonts.length, 0); assert.equal(state.workers.length, 1);
    assert.ok(state.workers[0] >= state.first.at + 350, JSON.stringify(state));
    assert.equal(state.warm.reason, 'after_first_paint'); assert.equal(state.warm.firstPaintReady, true);
    assert.ok(state.warm.at - state.first.at >= 350 && state.warm.at - state.first.at < 1500, JSON.stringify(state));
    assert.match(state.text, /^雲の向こうへ/); assert.equal(state.d.errors.length, 0);
  });
  const settings = await open('settings');
  await check('hidden settings warmup postpones fonts until first actual open and retains the full picker', async () => {
    assert.equal(await settings.evaluate(() => __outgoing.filter(row => row.type === 'request_fonts').length), 0);
    await host(settings, { type: 'view_opened' });
    await settings.waitForFunction(() => neoDiagnostics().installedFontCount === 4);
    await settings.locator('#font-picker-toggle').click(); assert.equal(await settings.locator('#font-options [role="option"]').count(), 4);
    await settings.locator('#font-search').fill('思源'); assert.equal(await settings.locator('#font-options [role="option"]').count(), 1);
    await settings.locator('#font-options [role="option"]').click();
    assert.equal(await settings.evaluate(() => neoDiagnostics().settings.fontFamily), '思源宋体 CN');
    await host(settings, { type: 'view_hidden' }); await host(settings, { type: 'view_opened' });
    assert.equal(await settings.evaluate(() => __outgoing.filter(row => row.type === 'request_fonts').length), 1);
    observations.settings = await settings.evaluate(() => neoDiagnostics());
  });
  const early = await open('panel', true);
  await check('enabling reading before the deferred warmup starts the dictionary immediately', async () => {
    await early.waitForFunction(() => neoDiagnostics().workerReady && neoDiagnostics().dictionaryReady, null, { timeout: 25000 });
    const state = await early.evaluate(() => ({ d: neoDiagnostics(), messages: __outgoing, workers: __workerStarts }));
    observations.earlyReading = state;
    const warm = state.messages.find(row => row.event === 'dictionary_warmup_started');
    const first = state.messages.find(row => row.type === 'first_paint_ready');
    assert.equal(warm.reason, 'settings_received'); assert.equal(warm.firstPaintReady, false);
    assert.equal(state.workers.length, 1); assert.ok(state.workers[0] <= first.at); assert.ok(state.d.rubyCount > 2);
  });
  const fullscreen = await open('fullscreen');
  await check('direct fullscreen eagerly loads readings and centers the first word without a leading gap', async () => {
    await fullscreen.waitForFunction(() => neoDiagnostics().workerReady && document.querySelector('.cluster rt')?.textContent, null, { timeout: 25000 });
    const state = await fullscreen.locator('.lyric-line').first().evaluate(row => {
      const cluster = row.querySelector('.original > .cluster'), rb = cluster.querySelector('rb'), rt = cluster.querySelector('rt');
      const range = element => { const value = document.createRange(); value.selectNodeContents(element); return value.getBoundingClientRect(); };
      const base = range(rb), annotation = range(rt);
      return { text: rb.textContent, reading: rt.textContent, rubyAlign: getComputedStyle(cluster).rubyAlign,
        baseAlign: getComputedStyle(rb).textAlign, readingAlign: getComputedStyle(rt).textAlign,
        firstMargin: getComputedStyle(cluster).marginInlineStart,
        centerDelta: Math.abs((base.left + base.right - annotation.left - annotation.right) / 2),
        leftDelta: Math.abs(cluster.getBoundingClientRect().left - row.querySelector('.translation').getBoundingClientRect().left) };
    });
    observations.fullscreen = state;
    assert.equal(state.text, '雲'); assert.equal(state.reading, 'kumo');
    assert.equal(state.rubyAlign, 'center'); assert.equal(state.baseAlign, 'center'); assert.equal(state.readingAlign, 'center');
    assert.equal(state.firstMargin, '0px'); assert.ok(state.centerDelta < 1 && state.leftDelta < 1, JSON.stringify(state));
    const warm = await fullscreen.evaluate(() => __outgoing.find(row => row.event === 'dictionary_warmup_started'));
    assert.equal(warm.reason, 'view_startup'); assert.equal(warm.firstPaintReady, false);
  });
  await check('presentation-gated panel flushes completed local lyrics immediately despite a stalled rAF', async () => {
    const gated = await open('panel', false, { suspendAnimationFrames: true });
    const state = await gated.evaluate(() => ({ messages: __outgoing, surface: __firstPaintSurface }));
    observations.localLyricsFirstPaint = state;
    const ready = state.messages.find(row => row.event === 'page_ready'), paint = state.messages.find(row => row.event === 'first_paint_ready');
    const nativePaints = state.messages.filter(row => row.type === 'first_paint_ready');
    assert.equal(state.surface.hidden, false); assert.equal(paint.trigger, 'local_lyrics');
    assert.equal(nativePaints.length, 1); assert.ok(paint.at - ready.at < 120, JSON.stringify(state));
    assert.equal(paint.workerStarted, false); assert.equal(paint.dictionaryReady, false); assert.equal(paint.fontsRequested, false);
    assert.equal(paint.lineCount, 2); assert.ok(paint.layoutWidth > 0 && paint.layoutHeight > 0);
    assert.equal(state.surface.position, 'relative'); assert.equal(state.surface.background, 'rgb(13, 17, 23)');
    assert.equal(state.surface.fontSize, '18px'); assert.equal(state.surface.firstLine, '雲の向こうへ');
    assert.equal(state.surface.diagnostics.firstPaintReady, true); assert.equal(state.surface.diagnostics.workerStarted, false);
    await gated.close();
  });
  await check('bounded first-paint gate flushes the styled empty state when no local lyrics have arrived', async () => {
    const gated = await open('panel', false, { suspendAnimationFrames: true, delayLyrics: 300 });
    const state = await gated.evaluate(() => ({ messages: __outgoing, surface: __firstPaintSurface }));
    observations.boundedFirstPaint = state;
    const ready = state.messages.find(row => row.event === 'page_ready'), paint = state.messages.find(row => row.event === 'first_paint_ready');
    assert.equal(state.surface.hidden, false); assert.equal(paint.trigger, 'bounded_fallback');
    assert.equal(state.messages.filter(row => row.type === 'first_paint_ready').length, 1);
    assert.ok(paint.at - ready.at >= 100 && paint.at - ready.at < 400, JSON.stringify(state));
    assert.equal(paint.workerStarted, false); assert.equal(paint.dictionaryReady, false); assert.equal(paint.fontsRequested, false);
    assert.equal(paint.lineCount, 0); assert.ok(paint.layoutWidth > 0 && paint.layoutHeight > 0);
    assert.equal(state.surface.background, 'rgb(13, 17, 23)'); assert.equal(state.surface.position, 'relative');
    assert.equal(state.surface.fontSize, '18px'); assert.equal(state.surface.firstLine, undefined);
    assert.equal(state.surface.emptyVisible, true); assert.equal(state.surface.emptyHeading, '此刻，静听旋律');
    assert.equal(await gated.evaluate(() => neoDiagnostics().lineCount), 2);
    await gated.close();
  });
  await check('font enumeration failure clears the pending request and lets the picker retry successfully', async () => {
    const retry = await open('settings', false, { failFontsOnce: true });
    await host(retry, { type: 'view_opened' });
    assert.equal(await retry.evaluate(() => neoDiagnostics().fontsRequested), false);
    assert.equal(await retry.evaluate(() => neoDiagnostics().installedFontCount), 0);
    await retry.locator('#font-picker-toggle').click();
    await retry.waitForFunction(() => neoDiagnostics().installedFontCount === 4);
    assert.equal(await retry.evaluate(() => __outgoing.filter(row => row.type === 'request_fonts').length), 2);
    assert.equal(await retry.locator('#font-options [role="option"]').count(), 4);
    observations.fontRetry = await retry.evaluate(() => neoDiagnostics());
    await retry.close();
  });
  await check('host first-paint preparation bypasses throttled JS timers and stalled rAF while preserving the styled single-shot gate', async () => {
    const gated = await open('panel', false, { suspendAnimationFrames: true, throttleTimers: true, hostDriven: true, delayLyrics: 300 });
    await host(gated, { type: 'prepare_first_paint' });
    const state = await gated.evaluate(() => ({ messages: __outgoing, surface: __firstPaintSurface }));
    observations.hostFirstPaint = state;
    const ready = state.messages.find(row => row.event === 'page_ready'), paint = state.messages.find(row => row.event === 'first_paint_ready');
    assert.equal(state.surface.hidden, false); assert.equal(paint.trigger, 'host_fallback');
    assert.equal(state.messages.filter(row => row.type === 'first_paint_ready').length, 1);
    assert.ok(paint.at - ready.at < 1000, JSON.stringify(state));
    assert.equal(paint.workerStarted, false); assert.equal(paint.dictionaryReady, false); assert.equal(paint.fontsRequested, false);
    assert.equal(paint.lineCount, 0); assert.ok(paint.layoutWidth > 0 && paint.layoutHeight > 0);
    assert.equal(state.surface.position, 'relative'); assert.equal(state.surface.background, 'rgb(13, 17, 23)');
    assert.equal(state.surface.fontSize, '18px'); assert.equal(state.surface.firstLine, undefined);
    assert.equal(state.surface.emptyVisible, true); assert.equal(state.surface.emptyHeading, '此刻，静听旋律');
    await gated.waitForTimeout(1150);
    assert.equal(await gated.evaluate(() => __outgoing.filter(row => row.type === 'first_paint_ready').length), 1);
    await gated.close();
  });
  await check('host sentinel settles one message task and presents a styled layout with all timers and rAF completely frozen', async () => {
    const gated = await open('panel', false, { freezeSchedulers: true, manualLyrics: true });
    assert.equal(await gated.evaluate(() => neoDiagnostics().firstPaintReady), false);
    const queued = await gated.evaluate(() => {
      window.__sentinelAt = performance.now();
      __runTimer(120);
      window.__host({ type: 'flush_first_paint' }); window.__host({ type: 'flush_first_paint' });
      window.__host({ type: 'prepare_first_paint' }); __runTimer(120);
      window.__host({ type: 'track', trackId: 'startup-browser', title: '哨兵后的首屏状态', artist: '隔离样例', album: '本地' });
      return { firstPaintReady: neoDiagnostics().firstPaintReady, messages: __outgoing.filter(row => row.type === 'first_paint_ready').length };
    });
    assert.deepEqual(queued, { firstPaintReady: false, messages: 0 });
    // Playwright's interval polling itself uses page timers. Poll over CDP from
    // Node to prove the application works while those page timers are frozen.
    const deadline = Date.now() + 3000;
    while (!await gated.evaluate(() => neoDiagnostics().firstPaintReady)) {
      if (Date.now() > deadline) throw Error('MessageChannel sentinel did not complete with schedulers frozen');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const state = await gated.evaluate(() => ({ messages: __outgoing, surface: __firstPaintSurface, sentinelAt: __sentinelAt,
      title: document.querySelector('#track-title').textContent, root: { width: document.documentElement.getBoundingClientRect().width,
        height: document.documentElement.getBoundingClientRect().height } }));
    observations.sentinelFirstPaint = state;
    const paint = state.messages.find(row => row.event === 'first_paint_ready');
    assert.equal(paint.trigger, 'host_sentinel'); assert.ok(paint.at >= state.sentinelAt && paint.at - state.sentinelAt < 120, JSON.stringify(state));
    assert.equal(state.messages.filter(row => row.type === 'first_paint_ready').length, 1);
    assert.equal(state.messages.filter(row => row.event === 'first_paint_flush_queued').length, 1);
    assert.equal(state.messages.find(row => row.event === 'first_paint_flush_queued').trigger, 'bounded_fallback');
    assert.equal(state.messages.find(row => row.event === 'first_paint_flush_dispatched').trigger, 'host_sentinel');
    assert.equal(state.title, '哨兵后的首屏状态');
    assert.equal(paint.workerStarted, false); assert.equal(paint.dictionaryReady, false); assert.equal(paint.fontsRequested, false);
    assert.equal(paint.lineCount, 0); assert.ok(paint.layoutWidth > 0 && paint.layoutHeight > 0 && state.root.width > 0 && state.root.height > 0);
    assert.equal(state.surface.position, 'relative'); assert.equal(state.surface.background, 'rgb(13, 17, 23)');
    assert.equal(state.surface.fontSize, '18px'); assert.equal(state.surface.firstLine, undefined);
    assert.equal(state.surface.emptyVisible, true); assert.equal(state.surface.emptyHeading, '此刻，静听旋律');
    await gated.evaluate(() => {
      __deliverLyrics(); window.__host({ type: 'flush_first_paint' }); window.__host({ type: 'prepare_first_paint' });
    });
    assert.equal(await gated.evaluate(() => neoDiagnostics().lineCount), 2);
    assert.equal(await gated.evaluate(() => __outgoing.filter(row => row.type === 'first_paint_ready').length), 1);
    await gated.close();
  });
  await check('native view-mode handshake owns the fallback while initial hydration is incomplete', async () => {
    const gated = await open('panel', false, { freezeSchedulers: true, manualLyrics: true });
    const before = await gated.evaluate(() => {
      window.__host({ type: 'view_mode', viewMode: 'panel' }); __runTimer(120);
      return { ready: neoDiagnostics().firstPaintReady, queued: __outgoing.filter(row => row.event === 'first_paint_flush_queued').length };
    });
    assert.deepEqual(before, { ready: false, queued: 0 });
    await host(gated, { type: 'prepare_first_paint', force: false });
    const state = await gated.evaluate(() => ({ messages: __outgoing, surface: __firstPaintSurface }));
    observations.nativeFallbackOwnership = state;
    const paint = state.messages.find(row => row.event === 'first_paint_ready');
    assert.equal(paint.trigger, 'host_fallback'); assert.equal(paint.lineCount, 0);
    assert.equal(state.surface.position, 'relative'); assert.equal(state.surface.background, 'rgb(13, 17, 23)');
    assert.equal(state.surface.fontSize, '18px'); assert.equal(state.surface.emptyVisible, true);
    assert.ok(paint.layoutWidth > 0 && paint.layoutHeight > 0);
    assert.equal(state.messages.filter(row => row.type === 'first_paint_ready').length, 1);
    await gated.close();
  });
  await check('forced native watchdog escapes a stalled MessageChannel without duplicate first-paint acknowledgements', async () => {
    const gated = await open('panel', false, { freezeSchedulers: true, freezeMessageChannels: true, manualLyrics: true });
    const queued = await gated.evaluate(() => {
      window.__host({ type: 'view_mode', viewMode: 'panel' }); window.__host({ type: 'flush_first_paint' });
      window.__host({ type: 'prepare_first_paint', force: false }); __runTimer(120);
      return neoDiagnostics().firstPaintReady;
    });
    assert.equal(queued, false);
    await host(gated, { type: 'prepare_first_paint', force: true });
    const state = await gated.evaluate(() => ({ messages: __outgoing, surface: __firstPaintSurface }));
    observations.forcedWatchdog = state;
    const paint = state.messages.find(row => row.event === 'first_paint_ready');
    assert.equal(paint.trigger, 'host_fallback'); assert.equal(paint.lineCount, 0);
    assert.equal(state.surface.background, 'rgb(13, 17, 23)'); assert.equal(state.surface.position, 'relative');
    assert.equal(state.surface.fontSize, '18px'); assert.equal(state.surface.emptyVisible, true);
    assert.ok(paint.layoutWidth > 0 && paint.layoutHeight > 0);
    await gated.evaluate(() => { __releaseChannels(); __deliverLyrics(); window.__host({ type: 'flush_first_paint' }); });
    assert.equal(await gated.evaluate(() => __outgoing.filter(row => row.type === 'first_paint_ready').length), 1);
    assert.equal(await gated.evaluate(() => neoDiagnostics().lineCount), 2);
    await gated.close();
  });
  assert.deepEqual(errors, []);
} catch (error) { failure = `${error?.name || 'Error'}: ${error?.message || error}`; throw error; }
finally {
  const report = { passed: !failure && checks.length === 11, checksPassed: checks.length, checksTotal: 11, checks, observations, failure, frontendErrors: errors };
  await writeFile(evidence, JSON.stringify(report, null, 2) + '\n');
  await context.close(); await browser.close();
  console.log(JSON.stringify({ passed: report.passed, checksPassed: report.checksPassed, checksTotal: report.checksTotal, evidence, failure }));
}
