import { chromium } from 'playwright-core';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = process.env.NEO_WEB_DIST ? resolve(root, process.env.NEO_WEB_DIST) : resolve(root, 'web/dist');
const evidence = resolve(root, 'evidence/polish3a-browser');
await mkdir(evidence, { recursive: true });
const checks = [], errors = [], outgoing = [];
const context = await chromium.launchPersistentContext(resolve(root, 'tests/ui/.edge-polish3a-profile'), {
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true,
  viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block',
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
const settingsViews = new Set();
let echoSettings = false, persistedSettings, settingsEchoTail = Promise.resolve();
await context.exposeBinding('__recordHostMessage', ({ page: sender }, message) => {
  outgoing.push(message);
  if (!echoSettings || !settingsViews.has(sender)) return;
  const deliver = (view, value) => view.evaluate(value => {
    window.__host({ type: 'settings', value });
    window.__settingsEchoCount = (window.__settingsEchoCount || 0) + 1;
  }, value);
  if (message.type === 'ready' && persistedSettings) return deliver(sender, structuredClone(persistedSettings));
  if (message.type !== 'settings') return;
  persistedSettings = { ...persistedSettings, ...structuredClone(message.value) };
  const saved = structuredClone(persistedSettings);
  settingsEchoTail = settingsEchoTail.then(() => Promise.all([...settingsViews].map(view => deliver(view, saved))));
  return settingsEchoTail;
});
await context.addInitScript(() => {
  const listeners = [];
  window.chrome = { ...window.chrome, webview: { addEventListener: (_, fn) => listeners.push(fn), postMessage: m => window.__recordHostMessage(m) } };
  window.__host = m => listeners.forEach(fn => fn({ data: m }));
});
const page = await context.newPage();
page.on('pageerror', error => errors.push(String(error)));
const host = message => page.evaluate(m => window.__host(m), message);
const read = () => page.evaluate(() => neoDiagnostics());
const settings = async patch => host({ type: 'settings', value: { ...(await read()).settings, ...patch } });
const check = async (name, fn) => { await fn(); checks.push({ name, passed: true }); };
const canvasArt = color => page.evaluate(color => {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 64, 64); return canvas.toDataURL();
}, color);
const settingsEditors = new Map();
const openSettings = async (target = page) => {
  if (!await target.locator('#settings').isVisible()) {
    const requestsBefore = outgoing.filter(message => message.type === 'open_settings_window').length;
    await target.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 240 });
    await target.getByRole('menuitem', { name: '面板外观与设置…' }).click();
    if (await target.evaluate(() => neoDiagnostics().viewMode === 'panel')) {
      // The panel delegates settings to a host-owned view. Reproduce that
      // routing instead of editing a hidden settings form in the lyric panel.
      await page.waitForFunction(() => !!window.neoDiagnostics);
      const until = Date.now() + 5000;
      while (outgoing.filter(message => message.type === 'open_settings_window').length <= requestsBefore) {
        if (Date.now() >= until) throw new Error('Panel did not request its host-owned settings window');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      let editor = settingsEditors.get(target);
      if (!editor) {
        editor = await context.newPage(); settingsEditors.set(target, editor); settingsViews.add(editor);
        editor.on('pageerror', error => errors.push(String(error)));
        await editor.goto('https://neoeslyric.local/?viewMode=settings', { waitUntil: 'networkidle' });
      }
      await editor.evaluate(() => window.__host({ type: 'view_opened' }));
      await editor.locator('[data-setting="panelBackgroundMode"]').waitFor({ state: 'visible' });
      assert.equal(await target.evaluate(() => neoDiagnostics().settingsVisible), false, 'panel lyrics remain exposed');
      return editor;
    }
  }
  return target;
};
const setRange = async (key, value, target = page) => target.locator(`[data-setting="${key}"]`).evaluate((el, next) => {
  el.value = String(next); el.dispatchEvent(new Event('input', { bubbles: true }));
}, value);
let failure;
try {
  await page.goto('https://neoeslyric.local/', { waitUntil: 'networkidle' });
  await host({ type: 'installed_fonts', fonts: ['Arial', 'Noto Sans CJK JP', 'Yu Gothic UI', 'Microsoft YaHei UI'] });
  await host({ type: 'track', trackId: 'polish3a', title: '精修 3A', artist: '隔离样例', album: '本地合成封面', quality: 'FLAC · 16 bit · 44.1 kHz', cover: await canvasArt('#ffffff') });
  await page.waitForFunction(() => document.querySelector('#album-cover')?.src.startsWith('data:image/'));

  await check('小面板右键菜单列出专辑封面模糊并持久化选择', async () => {
    await page.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 240 });
    const choice = page.getByRole('menuitem', { name: '专辑封面模糊' }); assert.equal(await choice.count(), 1);
    await choice.click(); assert.equal((await read()).settings.panelBackgroundMode, 'cover_blur');
  });

  await check('全屏专辑信息居中并保留控制淡隐位移过渡', async () => {
    await host({ type: 'view_mode', viewMode: 'fullscreen' });
    const result = await page.evaluate(() => {
      const frame = document.querySelector('.album-frame').getBoundingClientRect();
      const presentation = document.querySelector('.album-presentation').getBoundingClientRect();
      return { title: getComputedStyle(document.querySelector('#track-title')).textAlign,
        artist: getComputedStyle(document.querySelector('#track-artist')).textAlign,
        quality: getComputedStyle(document.querySelector('#track-quality')).textAlign,
        centerDelta: Math.abs((frame.left + frame.right - presentation.left - presentation.right) / 2),
        transition: getComputedStyle(document.querySelector('.album-presentation')).transition };
    });
    assert.deepEqual([result.title, result.artist, result.quality], ['center', 'center', 'center']);
    assert.ok(result.centerDelta < 1, JSON.stringify(result)); assert.match(result.transition, /transform 0\.55s/);
  });

  await check('专辑封面模糊模式使用真实图像、深色遮罩并对切歌交叉淡变', async () => {
    await openSettings();
    await page.locator('[data-setting="backgroundMode"]').selectOption('cover_blur');
    await setRange('backgroundBlur', 52); await setRange('backgroundMix', .72);
    await page.locator('#settings .close').click();
    await page.waitForTimeout(800);
    const first = await page.locator('#cover-blur-a, #cover-blur-b').evaluateAll(nodes => nodes.map(n => ({ id: n.id, image: getComputedStyle(n).backgroundImage,
      opacity: getComputedStyle(n).opacity, filter: getComputedStyle(n).filter, visible: n.classList.contains('visible') })));
    assert.equal((await read()).effectiveBackgroundMode, 'cover_blur');
    assert.equal(first.filter(x => x.visible).length, 1); assert.ok(first.some(x => x.visible && x.image.includes('data:image/')));
    assert.match(first.find(x => x.visible).filter, /blur\(52px\).*brightness\(0\.82\)/);
    const firstImage = first.find(x => x.visible).image;
    const shade = await page.locator('.shade').evaluate(el => getComputedStyle(el, '::after').opacity);
    assert.equal(Number(shade), .72, 'the default white-art dimmer leaves at most 28% before the additional dark gradient');
    await host({ type: 'cover', trackId: 'polish3a', cover: await canvasArt('#2674cc') });
    await page.waitForFunction(previous => [...document.querySelectorAll('.cover-blur-layer.visible')].some(n => n.style.backgroundImage !== previous), firstImage, { timeout: 3000 });
    const swapped = await page.locator('.cover-blur-layer').evaluateAll(nodes => nodes.map(n => ({ image: n.style.backgroundImage, visible: n.classList.contains('visible') })));
    assert.equal(swapped.filter(x => x.visible).length, 1);
    assert.ok(swapped.some(x => x.visible && x.image.includes('data:image/')));
  });

  await check('宿主设置回显、面板修改与视图重载持续保留全屏模糊封面选择', async () => {
    persistedSettings = structuredClone((await read()).settings);
    settingsViews.add(page); echoSettings = true;
    const peer = await context.newPage();
    settingsViews.add(peer); peer.on('pageerror', error => errors.push(String(error)));
    const echoed = async action => {
      const before = await page.evaluate(() => window.__settingsEchoCount || 0);
      await action();
      await page.waitForFunction(before => (window.__settingsEchoCount || 0) > before, before);
      await settingsEchoTail;
    };
    try {
      await peer.goto('https://neoeslyric.local/?viewMode=panel', { waitUntil: 'networkidle' });
      await peer.waitForFunction(() => window.neoDiagnostics?.().settings.backgroundMode === 'cover_blur');
      await openSettings();
      const mode = page.locator('[data-setting="backgroundMode"]');
      await mode.evaluate(el => { window.__backgroundModeControl = el; });
      await echoed(() => mode.selectOption('solid'));
      assert.equal(await mode.evaluate(el => el === window.__backgroundModeControl), true, 'own persisted echo preserves the focused select');
      await echoed(() => mode.selectOption('cover_blur'));
      assert.equal((await read()).effectiveBackgroundMode, 'cover_blur');
      assert.equal(await mode.inputValue(), 'cover_blur');
      assert.equal(await peer.evaluate(() => neoDiagnostics().settings.backgroundMode), 'cover_blur');
      const peerSettings = await openSettings(peer);
      assert.equal(await peerSettings.evaluate(() => neoDiagnostics().viewMode), 'settings');
      await echoed(() => peerSettings.locator('[data-setting="panelBackgroundMode"]').selectOption('solid'));
      assert.equal(await peer.evaluate(() => neoDiagnostics().effectiveBackgroundMode), 'solid');
      assert.equal((await read()).effectiveBackgroundMode, 'cover_blur');
      await echoed(() => peerSettings.locator('[data-setting="panelBackgroundMode"]').selectOption('cover_blur'));
      await echoed(() => setRange('backgroundMix', .63, peerSettings));
      assert.equal((await read()).settings.backgroundMix, .63);
      assert.equal((await read()).settings.backgroundMode, 'cover_blur');
      await echoed(() => setRange('backgroundMix', .72, peerSettings));
      await peer.reload({ waitUntil: 'networkidle' });
      await peer.waitForFunction(() => window.neoDiagnostics?.().settings.backgroundMode === 'cover_blur');
      const restored = await peer.evaluate(() => neoDiagnostics());
      assert.equal(restored.viewMode, 'panel');
      assert.equal(restored.effectiveBackgroundMode, 'cover_blur');
      assert.equal(restored.settings.backgroundBlur, 52);
      assert.equal(restored.settings.backgroundMix, .72);
      assert.equal((await read()).effectiveBackgroundMode, 'cover_blur');
      await page.locator('#settings .close').click();
    } finally {
      await settingsEchoTail; echoSettings = false; settingsViews.clear();
      for (const editor of settingsEditors.values()) await editor.close();
      settingsEditors.clear(); await peer.close();
    }
  });

  await check('全屏排版滑块、上下渐隐、景深与抽屉遮罩即时生效', async () => {
    await host({ type: 'lyrics', trackId: 'polish3a', source: 'local_file', raw: '[00:00]第一句排版检查\n[00:05]第二句排版检查', translation: '[00:00]第一句翻译\n[00:05]第二句翻译', durationMs: 10000 });
    await page.waitForFunction(() => document.querySelector('.lyric-line .translation'));
    await openSettings();
    await setRange('lineHeight', 2.4); await setRange('sentenceGap', 57); await setRange('padding', 64);
    await settings({ depthBlur: true, fadeEdges: true });
    const styles = await page.evaluate(() => ({
      padding: getComputedStyle(document.querySelector('#lyrics')).paddingLeft,
      lineHeight: getComputedStyle(document.documentElement).getPropertyValue('--line-height').trim(),
      gap: getComputedStyle(document.querySelector('.lyric-line') || document.querySelector('#lyrics')).marginBottom,
      mask: getComputedStyle(document.querySelector('#viewport')).maskImage,
      scrimBlur: getComputedStyle(document.querySelector('.scrim')).backdropFilter,
      scrimBg: getComputedStyle(document.querySelector('.scrim')).backgroundColor,
    }));
    assert.equal(styles.padding, '64px'); assert.equal(styles.gap, '57px'); assert.equal(styles.lineHeight, '2.4');
    assert.match(styles.mask, /linear-gradient/); assert.equal(styles.scrimBlur, 'none'); assert.equal(styles.scrimBg, 'rgba(0, 0, 0, 0)');
    await settings({ fadeEdges: false, depthBlur: false });
    assert.equal(await page.locator('#viewport').evaluate(el => getComputedStyle(el).maskImage), 'none');
    await settings({ fadeEdges: true, depthBlur: true });
  });

  await check('默认字体栈下点开即显示完整本机字体列表并支持选择和恢复', async () => {
    assert.match((await read()).settings.fontFamily, /Yu Gothic UI/);
    await page.locator('#font-picker-toggle').click();
    const count = await page.locator('#font-options [role="option"]').count();
    assert.equal(count, 4); assert.equal(await page.locator('#font-picker').isVisible(), true);
    await page.locator('#font-options [role="option"]', { hasText: 'Noto Sans CJK JP' }).click();
    assert.equal((await read()).settings.fontFamily, 'Noto Sans CJK JP');
    assert.equal(await page.locator('#font-picker').isHidden(), true);
    await page.locator('#font-family-reset').click(); assert.match((await read()).settings.fontFamily, /Yu Gothic UI/);
  });

  await check('全屏首个日语词块注音居中且左边缘与中文翻译起点一致', async () => {
    await settings({ fullscreenReadingMode: 'romaji_all', wordLift: true });
    await host({ type: 'lyrics', trackId: 'polish3a', source: 'local_file', raw: '[00:00]風を忘れない\n[00:05]今日も歌う', translation: '[00:00]迎着风不要忘记\n[00:05]今天也歌唱', durationMs: 10000 });
    await page.waitForFunction(() => neoDiagnostics().workerReady && document.querySelector('.translation') && document.querySelector('.cluster rt')?.textContent, null, { timeout: 25000 });
    const alignment = await page.locator('.lyric-line').first().evaluate(row => {
      const cluster = row.querySelector('.original > .cluster'), rb = cluster.querySelector('rb'), rt = cluster.querySelector('rt'), trans = row.querySelector('.translation');
      return { cluster: cluster.getBoundingClientRect().left, base: rb.getBoundingClientRect().left,
        translation: trans.getBoundingClientRect().left, ruby: rt.textContent, rubyAlign: getComputedStyle(cluster).rubyAlign,
        baseAlign: getComputedStyle(rb).textAlign, readingAlign: getComputedStyle(rt).textAlign,
        centerDelta: Math.abs((rb.getBoundingClientRect().left + rb.getBoundingClientRect().right - rt.getBoundingClientRect().left - rt.getBoundingClientRect().right) / 2),
        firstMargin: getComputedStyle(cluster).marginInlineStart };
    });
    assert.ok(alignment.ruby, JSON.stringify(alignment)); assert.equal(alignment.rubyAlign, 'center'); assert.equal(alignment.baseAlign, 'center');
    assert.equal(alignment.readingAlign, 'center'); assert.ok(alignment.centerDelta < 1, JSON.stringify(alignment));
    assert.equal(alignment.firstMargin, '0px'); assert.ok(Math.abs(alignment.base - alignment.translation) < 1, JSON.stringify(alignment));
  });

  await check('切换候选歌词和调整偏移会立即取消手动跟随延迟并定位播放行', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => {
      const minutes = String(Math.floor(i * 5 / 60)).padStart(2, '0'), seconds = String(i * 5 % 60).padStart(2, '0');
      return `[${minutes}:${seconds}.00]候选歌词第${i + 1}句`;
    }).join('\n');
    await host({ type: 'playback_sync', trackId: 'polish3a', isPlaying: false, isPaused: true, positionMs: 45000, durationMs: 100000 });
    await host({ type: 'lyrics', trackId: 'polish3a', source: 'local_file', raw: rows, durationMs: 100000 });
    await page.waitForFunction(() => neoDiagnostics().lineCount === 20 && neoDiagnostics().workerReady, null, { timeout: 25000 });
    await page.locator('#viewport').dispatchEvent('pointerdown', { bubbles: true, button: 2 });
    const candidateRows = rows.replaceAll('候选歌词', '切换歌词');
    await page.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 240 });
    await page.getByRole('menuitem', { name: '搜索歌词…' }).click();
    await host({ type: 'candidates', trackId: 'polish3a', items: [{ id: 'candidate-1', title: '切换歌词版本', artist: '隔离样例', source: 'netease', durationMs: 100000, score: 99 }] });
    await page.locator('.candidate').click();
    assert.ok(outgoing.some(message => message.type === 'select_candidate' && message.id === 'candidate-1'));
    await host({ type: 'lyrics', trackId: 'polish3a', source: 'netease', raw: candidateRows, durationMs: 100000 });
    await page.waitForFunction(() => document.querySelector('.lyric-line.active')?.textContent.includes('切换歌词第10句'), null, { timeout: 25000 });
    const candidate = await read(); assert.ok(candidate.viewportScrollTop > 0, JSON.stringify(candidate));
    await page.locator('#settings .close').click();
    await page.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 240 });
    const offset = page.locator('#menu input[data-offset]');
    await offset.evaluate(el => { el.value = '5000'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForFunction(() => document.querySelector('.lyric-line.active')?.textContent.includes('切换歌词第11句'), null, { timeout: 25000 });
    assert.ok((await read()).viewportScrollTop > 0);
  });

  await check('逐词上浮独立于翻译、开关即时生效且尊重减少动态设置', async () => {
    await host({ type: 'playback_sync', trackId: 'polish3a', isPlaying: false, isPaused: true, positionMs: 1500, durationMs: 10000 });
    await host({ type: 'lyrics', trackId: 'polish3a', source: 'local_file', raw: '[0,5000](0,1000,0)枯(1000,1000,0)れ(2000,3000,0)葉\n[5000,5000](5000,5000,0)今日', translation: '[00:00]秋叶\n[00:05]今天', durationMs: 10000 });
    await page.waitForFunction(() => neoDiagnostics().workerReady && neoDiagnostics().timingModes.includes('word'), null, { timeout: 25000 });
    await host({ type: 'playback_sync', trackId: 'polish3a', isPlaying: false, isPaused: true, positionMs: 1500, durationMs: 10000 });
    await page.waitForTimeout(180);
    const before = await page.locator('.lyric-line.active').evaluate(row => ({ transform: getComputedStyle(row.querySelectorAll('.cluster')[1]).transform, translationTop: row.querySelector('.translation').offsetTop }));
    const matrix = before.transform.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,[^,]+,([^)]+)\)/);
    assert.ok(matrix && Number(matrix[1]) < -1 && Number(matrix[1]) > -2.1, JSON.stringify(before));
    await host({ type: 'playback_sync', trackId: 'polish3a', isPlaying: false, isPaused: true, positionMs: 3500, durationMs: 10000 });
    await page.waitForTimeout(180);
    const afterTop = await page.locator('.lyric-line.active .translation').evaluate(el => el.offsetTop);
    assert.equal(afterTop, before.translationTop, 'translation stays at its layout position while clusters lift');
    await settings({ wordLift: false });
    assert.equal(await page.locator('.lyric-line.active .cluster').nth(2).evaluate(el => getComputedStyle(el).transform), 'none');
    await settings({ wordLift: true }); await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.lyric-line.active .cluster').nth(2).evaluate(el => getComputedStyle(el).transform), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  });

  await check('所有生产页面无未处理运行时错误', async () => { assert.deepEqual(errors, []); assert.deepEqual((await read()).errors, []); });
} catch (error) { failure = String(error.stack || error); }
finally {
  await writeFile(resolve(evidence, 'browser-results.json'), JSON.stringify({ passed: !failure, checks, errors, failure, final: await page.evaluate(() => window.neoDiagnostics?.()).catch(() => null) }, null, 2));
  await context.close();
}
console.log(JSON.stringify({ passed: !failure, checks: checks.length, failure, evidence }));
if (failure) process.exitCode = 1;
