import { chromium } from 'playwright-core';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = process.env.NEO_WEB_DIST ? resolve(root, process.env.NEO_WEB_DIST) : resolve(root, 'web/dist');
const evidence = resolve(root, 'evidence/stage2d1-browser.json');
await mkdir(resolve(root, 'evidence'), { recursive: true });
const checks = [], outgoing = [], errors = [];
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
await context.exposeBinding('__recordHostMessage', async (_, message) => { outgoing.push(message); });
await context.addInitScript(() => {
  const listeners = [];
  window.__host = message => listeners.forEach(listener => listener({ data: message }));
  window.chrome = { ...window.chrome, webview: { addEventListener: (_, listener) => listeners.push(listener), postMessage: message => window.__recordHostMessage(message) } };
});
const page = await context.newPage(); page.on('pageerror', error => errors.push(String(error)));
const check = async (name, fn) => { await fn(); checks.push({ name, passed: true }); };
const waitFor = async predicate => {
  const until = Date.now() + 5000;
  while (Date.now() < until) { if (outgoing.some(predicate)) return; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error('Timed out waiting for host bridge message');
};
const host = message => page.evaluate(value => window.__host(value), message);
let failure;
try {
  await page.goto('https://neoeslyric.local/index.html?viewMode=panel', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.neoDiagnostics);
  await host({ type: 'track', trackId: 'metadata-track-current', title: '光の庭', artist: 'Aimer', album: '', overrides: {} });
  await check('manual menu starts metadata inspection and presents an independent preview dialog', async () => {
    await page.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 260, clientY: 180 });
    await page.getByRole('menuitem', { name: '检查并预览歌曲信息' }).click();
    await waitFor(message => message.type === 'scan_missing_metadata' && message.trackId === 'metadata-track-current');
    assert.equal(await page.locator('#metadata-dialog').evaluate(element => element.open), true);
  });
  await check('candidate preview lists only blank fields and never invokes audio-tag writes', async () => {
    await host({ type: 'metadata_candidates', trackId: 'metadata-track-current', manual: true, status: 'ready', missingFields: ['album', 'cover', 'lyrics'], items: [
      { title: '光の庭', artist: 'Aimer', album: 'Sun Dance', confidence: 'high', score: 97, autoQueue: true,
        patchPreview: { album: 'Sun Dance', coverUrl: 'https://example.invalid/large.jpg', lyrics: '候选歌词可用' } },
    ] });
    const content = await page.locator('#metadata-candidates').innerText();
    assert.match(content, /Sun Dance/); assert.match(content, /仅补空白：专辑、高清封面 URL、歌词/);
    assert.equal(outgoing.some(message => message.type === 'save_tags'), false);
  });
  await check('background library suggestions appear in a pending badge without stealing the current view', async () => {
    await page.locator('#metadata-dialog .close').click();
    await host({ type: 'metadata_candidates', trackId: 'library-added-track', trackTitle: '遠い空', manual: false, libraryScan: true,
      status: 'ready', missingFields: ['artist'], items: [{ title: '遠い空', artist: 'Aimer', confidence: 'medium', score: 74, autoQueue: false, patchPreview: { artist: 'Aimer' } }] });
    assert.equal(await page.locator('#metadata-pending').isVisible(), true);
    assert.equal(await page.locator('#metadata-dialog').evaluate(element => element.open), false);
    await page.locator('#metadata-pending').click();
    assert.match(await page.locator('#metadata-candidates').innerText(), /遠い空/);
    await page.locator('#metadata-dialog .close').click();
  });
  await check('settings expose secure defaults and persist the master switch independently', async () => {
    await host({ type: 'view_mode', viewMode: 'fullscreen' });
    await page.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 260, clientY: 180 });
    await page.getByRole('menuitem', { name: '面板外观与设置…' }).click();
    const defaults = await page.evaluate(() => Object.fromEntries(['autoCompleteMissingInfo','autoCompleteArtist','autoCompleteAlbum','autoCompleteCover','autoCompleteLyrics'].map(key => [key, neoDiagnostics().settings[key]])));
    assert.deepEqual(defaults, { autoCompleteMissingInfo: true, autoCompleteArtist: true, autoCompleteAlbum: true, autoCompleteCover: true, autoCompleteLyrics: true });
    await page.locator('[data-setting="autoCompleteMissingInfo"]').uncheck();
    await waitFor(message => message.type === 'settings' && message.value.autoCompleteMissingInfo === false);
    assert.equal(await page.evaluate(() => neoDiagnostics().settings.autoCompleteMissingInfo), false);
  });
  assert.deepEqual(errors, []);
} catch (error) { failure = `${error?.name || 'Error'}: ${error?.message || error}`; throw error; }
finally {
  const report = { passed: !failure && checks.length === 4, checksPassed: checks.length, checksTotal: 4, checks, failure, frontendErrors: errors };
  await writeFile(evidence, JSON.stringify(report, null, 2) + '\n', 'utf8');
  await context.close(); await browser.close();
  console.log(JSON.stringify({ passed: report.passed, checksPassed: report.checksPassed, checksTotal: report.checksTotal, evidence, failure }));
}
