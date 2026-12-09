import { chromium } from 'playwright-core';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = process.env.NEO_WEB_DIST ? resolve(root, process.env.NEO_WEB_DIST) : resolve(root, 'web/dist');
const evidence = resolve(root, 'evidence/stage2d2-browser.json');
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
  await check('low confidence automatic candidate opens confirmation without writing', async () => {
    await host({ type: 'metadata_candidates', trackId: 'metadata-track-current', manual: false, status: 'ready', missingFields: ['album','cover','lyrics'], items: [
      { id: 'low-confirm', title: '光の庭', artist: 'Aimer', album: 'Sun Dance', confidence: 'medium', score: 72, autoQueue: false, requiresConfirmation: true,
        patchPreview: { album: 'Sun Dance', coverUrl: 'https://example.invalid/large.jpg', lyrics: '候选歌词可用' } },
    ] });
    assert.equal(await page.locator('#metadata-dialog').evaluate(element => element.open), true);
    assert.equal(await page.locator('.metadata-fields input').count(), 3);
    assert.equal(outgoing.some(message => ['apply_metadata','save_tags'].includes(message.type)), false);
    const style = await page.locator('#metadata-dialog').evaluate(element => ({ filter: getComputedStyle(element).backdropFilter, border: getComputedStyle(element).borderTopStyle }));
    assert.match(style.filter, /blur\(28px\)/); assert.equal(style.border, 'solid');
  });
  await check('candidate confirmation sends only checked fields using the native field whitelist', async () => {
    await page.locator('.metadata-fields input[value="lyrics"]').uncheck();
    await page.locator('.metadata-confirm').click();
    await waitFor(message => message.type === 'apply_metadata');
    const request = outgoing.find(message => message.type === 'apply_metadata');
    assert.equal(request.trackId, 'metadata-track-current'); assert.equal(request.candidateId, 'low-confirm');
    assert.deepEqual(request.fields, ['album','cover']);
  });
  await check('successful completion offers direct toast undo and hides it only after confirmed restore', async () => {
    await host({ type: 'metadata_write_result', status: 'written', trackId: 'metadata-track-current', candidateId: 'low-confirm', operationId: 'test-operation', fields: ['album','cover'], message: '已补全专辑、高清封面' });
    await page.locator('#metadata-dialog .close').click();
    assert.equal(await page.locator('#notice .toast-undo').isVisible(), true);
    await page.locator('#notice .toast-undo').click(); await waitFor(message => message.type === 'undo_metadata');
    assert.equal(await page.locator('#metadata-undo').evaluate(element => element.hidden), false);
    await host({ type: 'metadata_undo_result', status: 'error', message: '仍可重试撤销' });
    assert.equal(await page.locator('#metadata-undo').evaluate(element => element.hidden), false);
    await host({ type: 'metadata_undo_result', status: 'restored', message: '已恢复原标签' });
    assert.equal(await page.locator('#metadata-undo').evaluate(element => element.hidden), true);
  });
  await check('deselecting all fields disables confirmation and background suggestions retain their track identity', async () => {
    await host({ type: 'metadata_candidates', trackId: 'library-added-track', trackTitle: '遠い空', manual: false, libraryScan: true,
      status: 'ready', missingFields: ['artist'], items: [{ id: 'library-candidate', title: '遠い空', artist: 'Aimer', confidence: 'medium', score: 74, autoQueue: false, patchPreview: { artist: 'Aimer' } }] });
    assert.equal(await page.locator('#metadata-dialog').evaluate(element => element.open), false);
    await page.locator('#metadata-pending').click();
    await page.locator('.metadata-fields input[value="artist"]').uncheck();
    assert.equal(await page.locator('.metadata-confirm').isDisabled(), true);
    await page.locator('.metadata-fields input[value="artist"]').check();
    await page.locator('.metadata-confirm').click();
    await waitFor(message => message.type === 'apply_metadata' && message.trackId === 'library-added-track');
    assert.equal(outgoing.filter(message => message.type === 'apply_metadata').length, 2);
  });
  await check('changing tracks closes the old confirmation while preserving the background badge', async () => {
    await host({ type: 'metadata_candidates', trackId: 'background-still-pending', trackTitle: '背景候选', manual: false,
      status: 'ready', items: [{ id: 'background-still-pending', title: '背景候选', confidence: 'low', score: 30, requiresConfirmation: true, patchPreview: { album: 'Background album' } }] });
    assert.equal(await page.locator('#metadata-pending').isVisible(), true);
    await host({ type: 'track', trackId: 'metadata-next-track', title: '下一首', overrides: {} });
    assert.equal(await page.locator('#metadata-dialog').evaluate(element => element.open), false);
    assert.equal(await page.locator('#metadata-candidates').textContent(), '');
    assert.equal(await page.locator('#metadata-pending').isVisible(), true);
  });
  await check('a stale manual scan cannot open a dialog or enter the background suggestion badge', async () => {
    const before = await page.locator('#metadata-pending').textContent();
    await host({ type: 'metadata_candidates', trackId: 'metadata-track-current', manual: true, status: 'ready',
      items: [{ id: 'stale-manual', title: '旧手动候选', confidence: 'low', score: 30, requiresConfirmation: true, patchPreview: { album: 'Stale album' } }] });
    assert.equal(await page.locator('#metadata-dialog').evaluate(element => element.open), false);
    assert.equal(await page.locator('#metadata-pending').textContent(), before);
    assert.equal(await page.locator('#metadata-candidates').textContent(), '');
  });
  await check('metadata preview hides empty quote titles and ten-point noise while retaining manual and medium/high matches', async () => {
    const item = (id, title, score, confidence = 'low') => ({ id, title, artist: 'Aimer', score, confidence,
      requiresConfirmation: true, autoQueue: false, patchPreview: { album: 'Sun Dance' } });
    await host({ type: 'metadata_candidates', trackId: 'metadata-next-track', manual: true, status: 'ready',
      missingFields: ['album'], items: [item('empty', '', 90), item('quotes', '「」', 90), item('spaces', '　 \t', 90),
        item('noise', 'Unrelated noise', 10), item('manual', '光の庭', 30), item('medium', '光の庭', 72, 'medium'),
        item('high', '光の庭', 96, 'high')] });
    assert.deepEqual(await page.locator('.metadata-candidate').evaluateAll(nodes => nodes.map(node => node.dataset.candidateId)),
      ['manual', 'medium', 'high']);
    assert.equal((await page.locator('#metadata-candidates').textContent()).includes('「」'), false);
    await host({ type: 'metadata_candidates', trackId: 'metadata-next-track', manual: true, status: 'ready',
      missingFields: ['album'], items: [item('empty-again', '「」', 90), item('noise-again', 'Noise', 10)] });
    assert.equal(await page.locator('.metadata-candidate').count(), 0);
    assert.match(await page.locator('#metadata-status').textContent(), /没有找到匹配候选/);
    const before = await page.locator('#metadata-pending').textContent();
    await host({ type: 'metadata_candidates', trackId: 'background-noise', manual: false, libraryScan: true, status: 'ready',
      items: [item('background-empty', '「」', 100), item('background-noise', 'Noise', 10)] });
    assert.equal(await page.locator('#metadata-pending').textContent(), before);
  });
  assert.deepEqual(errors, []);
} catch (error) { failure = `${error?.name || 'Error'}: ${error?.message || error}`; throw error; }
finally {
  const report = { passed: !failure && checks.length === 7, checksPassed: checks.length, checksTotal: 7, checks, failure, frontendErrors: errors };
  await writeFile(evidence, JSON.stringify(report, null, 2) + '\n', 'utf8');
  await context.close(); await browser.close();
  console.log(JSON.stringify({ passed: report.passed, checksPassed: report.checksPassed, checksTotal: report.checksTotal, evidence, failure }));
}
