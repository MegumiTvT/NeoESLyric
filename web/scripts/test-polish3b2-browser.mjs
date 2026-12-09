import { chromium } from 'playwright-core';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = process.env.NEO_WEB_DIST ? resolve(root, process.env.NEO_WEB_DIST) : resolve(root, 'web/dist');
const evidence = resolve(root, 'evidence/polish3b2-browser.json');
await mkdir(resolve(root, 'evidence'), { recursive: true });
const checks = [], outgoing = [], errors = [], pages = new Set();
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
let sharedSettings;
await context.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.origin !== 'https://neoeslyric.local') return route.abort();
  const path = resolve(dist, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!path.startsWith(dist + sep)) return route.abort();
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.gz': 'application/octet-stream' };
  try { await route.fulfill({ status: 200, body: await readFile(path), contentType: types[extname(path)] || 'application/octet-stream' }); }
  catch { await route.fulfill({ status: 404, body: 'not found' }); }
});
await context.exposeBinding('__recordHostMessage', async ({ page }, message) => {
  outgoing.push({ page, ...message });
  if (message.type === 'ready') {
    if (sharedSettings) void page.evaluate(value => window.__host({ type: 'settings', value }), structuredClone(sharedSettings));
    void page.evaluate(() => window.__host({ type: 'installed_fonts', fonts: ['Yu Gothic UI', 'Microsoft YaHei UI'] }));
  } else if (message.type === 'settings') {
    sharedSettings = structuredClone(message.value);
    for (const view of pages) void view.evaluate(value => window.__host({ type: 'settings', value }), structuredClone(sharedSettings));
  } else if (message.type === 'request_fonts') {
    void page.evaluate(() => window.__host({ type: 'installed_fonts', fonts: ['Yu Gothic UI', 'Microsoft YaHei UI'] }));
  }
});
await context.addInitScript(() => {
  const listeners = [];
  window.__host = message => listeners.forEach(listener => listener({ data: message }));
  window.chrome = { ...window.chrome, webview: { addEventListener: (_, listener) => listeners.push(listener), postMessage: message => window.__recordHostMessage(message) } };
});
const check = async (name, fn) => { await fn(); checks.push({ name, passed: true }); };
const waitForOutgoing = async predicate => {
  const until = Date.now() + 5000;
  while (Date.now() < until) { if (outgoing.some(predicate)) return; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error('Timed out waiting for the expected host message');
};
const openMenu = async page => {
  await page.locator('#lyrics').dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 220 });
};
const host = (page, message) => page.evaluate(value => window.__host(value), message);
let failure;
try {
  const panel = await context.newPage(); pages.add(panel); panel.on('pageerror', error => errors.push(String(error)));
  await panel.goto('https://neoeslyric.local/index.html?viewMode=panel', { waitUntil: 'domcontentloaded' });
  await panel.waitForFunction(() => !!window.neoDiagnostics);
  await check('small-panel settings action requests a host-owned window and leaves lyrics exposed', async () => {
    await openMenu(panel);
    await panel.getByRole('menuitem', { name: '面板外观与设置…' }).click();
    await waitForOutgoing(row => row.page === panel && row.type === 'open_settings_window');
    const state = await panel.evaluate(() => ({ drawer: neoDiagnostics().settingsVisible, scrim: neoDiagnostics().drawerScrimVisible,
      lyrics: getComputedStyle(document.querySelector('#viewport')).display !== 'none' }));
    assert.deepEqual(state, { drawer: false, scrim: false, lyrics: true });
  });

  const settings = await context.newPage(); pages.add(settings); settings.on('pageerror', error => errors.push(String(error)));
  await settings.goto('https://neoeslyric.local/index.html?viewMode=settings', { waitUntil: 'domcontentloaded' });
  await settings.waitForFunction(() => window.neoDiagnostics?.().settingsVisible === true);
  await check('settings view shows the controls alone in a dedicated layout without a scrim', async () => {
    const state = await settings.evaluate(() => ({ mode: neoDiagnostics().viewMode, settings: neoDiagnostics().settingsVisible,
      scrim: neoDiagnostics().drawerScrimVisible, lyricsDisplay: getComputedStyle(document.querySelector('#viewport')).display,
      appClass: document.querySelector('#app').classList.contains('is-settings'), rows: document.querySelectorAll('#settings-body [data-setting]').length }));
    assert.equal(state.mode, 'settings'); assert.equal(state.settings, true); assert.equal(state.scrim, false);
    assert.equal(state.lyricsDisplay, 'none'); assert.equal(state.appClass, true); assert.ok(state.rows >= 10);
  });

  await check('settings edits broadcast to the panel and stay live in the settings view', async () => {
    await settings.locator('[data-setting="panelBackgroundMode"]').selectOption('solid');
    await Promise.all([panel, settings].map(page => page.waitForFunction(() => neoDiagnostics().settings.panelBackgroundMode === 'solid')));
    assert.equal((await panel.evaluate(() => neoDiagnostics().settings.panelBackgroundMode)), 'solid');
  });

  await check('Escape and the native close button both request modeless-window close', async () => {
    await settings.keyboard.press('Escape');
    await waitForOutgoing(row => row.page === settings && row.type === 'close_settings_window');
    await settings.locator('#settings .close').click();
    await waitForOutgoing(row => row.page === settings && row.type === 'close_settings_window' && outgoing.filter(item => item.page === settings && item.type === 'close_settings_window').length >= 2);
    assert.ok(outgoing.filter(row => row.page === settings && row.type === 'close_settings_window').length >= 2);
  });

  await check('fullscreen continues to use its in-view right drawer', async () => {
    await host(panel, { type: 'view_mode', viewMode: 'fullscreen' });
    await openMenu(panel);
    await panel.getByRole('menuitem', { name: '面板外观与设置…' }).click();
    const state = await panel.evaluate(() => ({ mode: neoDiagnostics().viewMode, drawer: neoDiagnostics().settingsVisible,
      scrim: neoDiagnostics().drawerScrimVisible, lyricVisible: getComputedStyle(document.querySelector('#viewport')).display !== 'none' }));
    assert.equal(state.mode, 'fullscreen'); assert.equal(state.drawer, true); assert.equal(state.scrim, true); assert.equal(state.lyricVisible, true);
    assert.equal(outgoing.filter(row => row.page === panel && row.type === 'open_settings_window').length, 1);
  });
  assert.deepEqual(errors, []);
} catch (error) { failure = `${error?.name || 'Error'}: ${error?.message || error}`; throw error; }
finally {
  const report = { passed: !failure && checks.length === 5, checksPassed: checks.length, checksTotal: 5, checks, failure, frontendErrors: errors };
  await (await import('node:fs/promises')).writeFile(evidence, JSON.stringify(report, null, 2) + '\n', 'utf8');
  await context.close(); await browser.close();
  console.log(JSON.stringify({ passed: report.passed, checksPassed: report.checksPassed, checksTotal: report.checksTotal, evidence, failure }));
}
