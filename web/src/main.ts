import './styles/main.css';
import { createTheme, extractPalette, pickAccentSource, createDesktopStroke, createDesktopTranslation, hexToRgb, rgbToHex, createHostTheme, DEFAULT_HOST_THEME, normalizeHostThemeColors, interpolateHostTheme, ensureContrast, interpolateColor, createSpectrumPalette, type HostThemeColors, type SpectrumPalette } from './ui/theme';
import { PlaybackClock } from './engine/clock';
import { parseLyrics, attachAuxiliary, normalizeBilingualDocument } from './engine/parser';
import { RomajiEngine } from './engine/worker-client';
import type { LyricDocument, LyricSource, PronunciationOverrides } from './engine/types';
import { onHostMessage, send, belongsToTrack, textInputFocused, shouldForwardPrintableKey, lyricSource } from './bridge/protocol';
import { defaults, fallbackText, normalizeSettings, readingModeForView, readingModeKey, fontSizeForView, fontFamilyCss, backgroundModeForView, panelSpectrumVisible, wordLiftVisible, type PanelSettings } from './ui/settings';
import { albumIdleOffset } from './ui/fullscreen-layout';
import { LyricRenderer, type RenderLine } from './ui/renderer';
import { applyHostOffset, applyUserOffset, userOffset } from './ui/offset';
import { getViewMode, setViewMode } from './bridge/protocol';
import { PlaybackControls } from './ui/playback-controls';
import { OverlayControls } from './ui/overlay-controls';
import { metadataCandidateVisible } from './ui/metadata-candidates';

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <div class="floating-glass" aria-hidden="true"></div>
  <div class="mesh-layer" id="cover-a"><i class="mesh-blob"></i><i class="mesh-blob"></i><i class="mesh-blob"></i><i class="mesh-blob"></i></div>
  <div class="mesh-layer" id="cover-b"><i class="mesh-blob"></i><i class="mesh-blob"></i><i class="mesh-blob"></i><i class="mesh-blob"></i></div>
  <div class="cover-blur-layer" id="cover-blur-a" aria-hidden="true"></div><div class="cover-blur-layer" id="cover-blur-b" aria-hidden="true"></div><div class="shade"></div>
  <header class="album-header" id="album-header"><div class="album-presentation" id="album-presentation"><div class="album-frame"><div class="album-placeholder" aria-hidden="true">♪</div><img id="album-cover" alt="当前专辑封面" hidden></div><div class="album-meta"><h1 id="track-title">尚未播放</h1><p id="track-artist"></p><p id="track-quality"></p></div></div><section id="playback-controls" class="player-controls" aria-label="播放控制" hidden></section></header>
  <main id="viewport" class="viewport" tabindex="-1" aria-label="歌词画布"><div id="lyrics" class="lyrics"></div><div id="empty" class="empty"><div class="empty-orbit">♪</div><h1>等待音乐响起</h1><p>播放一首歌，让歌词随旋律流动</p></div></main>
  <canvas id="panel-spectrum" class="panel-spectrum" height="48" role="img" aria-label="实时音频频谱（48 频段）" aria-hidden="true" hidden></canvas>
  <div id="notice" class="toast" role="status" hidden></div>
  <button id="fullscreen-exit" class="fullscreen-exit icon-button" type="button" aria-label="退出全屏" title="退出全屏（Esc）" hidden>↙</button>
  <button id="metadata-pending" class="metadata-pending" type="button" hidden>歌曲信息候选</button>
  <div id="menu" class="context-menu glass" role="menu" hidden></div>
  <div id="drawer-scrim" class="scrim" hidden></div><aside id="settings" class="drawer glass" aria-label="面板外观与设置" hidden><header><div><small>打造你的歌词空间</small><h2>面板外观与设置</h2></div><button class="close icon-button" aria-label="关闭设置">×</button></header><div id="settings-body"></div><footer>所有调整实时生效，自动保存</footer></aside>
  <dialog id="search-dialog" class="glass search-dialog"><header><div><small>找到更合拍的版本</small><h2>搜索歌词</h2></div><button class="close icon-button" aria-label="关闭搜词">×</button></header><form id="search-form"><input id="search-query" type="search" placeholder="歌名或歌手" aria-label="歌名或歌手" autocomplete="off"><button class="primary" type="submit">搜索</button></form><p id="candidate-status" class="muted">搜索结果会显示来源、时长与匹配度。</p><button id="search-save-tags" class="subtle metadata-undo" type="button">将当前歌词写入音频标签</button><div id="candidates"></div></dialog>
  <dialog id="metadata-dialog" class="glass search-dialog"><header><div><small>只补空白字段，低置信候选需确认</small><h2>新歌信息匹配</h2></div><button class="close icon-button" aria-label="关闭匹配预览">×</button></header><p id="metadata-status" class="muted">等待检查。</p><button id="metadata-undo" class="subtle metadata-undo" type="button" hidden>撤销最近一次补全</button><div id="metadata-candidates"></div></dialog>
`;
const $ = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
let settings = normalizeSettings(defaults);
let palette: string[] = [], albumTheme = createTheme(), coverGeneration = 0;
let hostColors = { ...DEFAULT_HOST_THEME }, hostTheme = createHostTheme();
let hostThemeTransition: { from: HostThemeColors; to: HostThemeColors; start: number } | undefined;
let hostThemeReceived = false;
let sourceLabel = '', lyricStatus = '就绪';
let track = { trackId: '', title: '', artist: '', album: '', quality: '', cover: '', overrides: {} as PronunciationOverrides };
let searchQueryTrackId = '';
function defaultSearchQuery(): string {
  return [track.title, track.artist].filter(Boolean).join(' ');
}
let lyricDocument: LyricDocument | null = null;
let originalSource: LyricSource | undefined;
let parsedLines: RenderLine[] = [];
let generation = 0, frameCount = 0, workerReady = false, lastActive = -1, lastFrame = 0;
let firstPaintReady = false, firstPaintFlushPending = false, firstPaintSentinelObserved = false, installedFonts: string[] = [], fontsRequested = false;
let firstPaintFlushTrigger: 'host_sentinel' | 'bounded_fallback' = 'bounded_fallback';
let hostOwnsFirstPaintFallback = false;
const pendingMetadata: Record<string, unknown>[] = [];
const spectrumCanvas = app.querySelector<HTMLCanvasElement>('#panel-spectrum')!;
const spectrumContext = spectrumCanvas.getContext('2d');
let spectrumTarget = new Uint8Array(48), spectrumLevels = new Float32Array(48);
let spectrumMessageCount = 0, spectrumDrawFrames = 0, spectrumLastDraw = 0, spectrumCanvasWidth = 0, spectrumCanvasHeight = 0;
let spectrumPalette: SpectrumPalette = createSpectrumPalette('#c6f4e6', '#101722');
let panelAccentSourceTarget = '', panelAccentSourceTransition: { from: string; to: string; start: number } | undefined;
const frameIntervals: number[] = [], frameCosts: number[] = [], errors: string[] = [];
const clock = new PlaybackClock(); const engine = new RomajiEngine();
let dictionaryWarmupTimer: ReturnType<typeof setTimeout> | undefined;
let dictionaryWarmup: Promise<void> | undefined;
function prewarmReading(reason: string): void {
  if (dictionaryWarmup) return;
  clearTimeout(dictionaryWarmupTimer);
  diagnostic('dictionary_warmup_started', { reason, firstPaintReady });
  dictionaryWarmup = engine.prewarm().then(() => diagnostic('dictionary_ready', { reason })).catch(error => {
    dictionaryWarmup = undefined; diagnostic('worker_error', { message: String(error), reason });
  });
}
const renderer = new LyricRenderer($('#viewport'), $('#lyrics'), positionMs => send('seek', { positionMs, trackId: track.trackId }));
document.fonts?.ready.then(() => renderer.invalidateDesktopFit());
const controls = new PlaybackControls($('#playback-controls'), send, () => track.trackId);
const overlays = new OverlayControls(app, send, () => {
  const modes = ['romaji_all', 'furigana_kanji', 'off'] as const;
  changeSettings({ [readingModeKey(getViewMode())]: modes[(modes.indexOf(readingModeForView(settings, getViewMode())) + 1) % modes.length] }, true);
});
let toastTimer: ReturnType<typeof setTimeout>;
function notice(message: string, withMetadataUndo = false): void {
  const toast = $('#notice'); toast.replaceChildren(document.createTextNode(message)); toast.hidden = false; clearTimeout(toastTimer);
  if (withMetadataUndo) {
    const undo = document.createElement('button'); undo.type = 'button'; undo.className = 'subtle toast-undo'; undo.textContent = '撤销';
    undo.onclick = () => { send('undo_metadata', {}); undo.disabled = true; }; toast.append(undo);
  }
  toastTimer = setTimeout(() => { toast.hidden = true; }, withMetadataUndo ? 9000 : 4300);
}
function syncMetadataUndo(available: boolean): void {
  ($('#metadata-undo') as HTMLButtonElement).hidden = !available;
}

function diagnostic(event: string, detail: Record<string, unknown> = {}): void { send('diagnostic', { event, ...detail }); }
window.addEventListener('error', e => { errors.push(e.message); diagnostic('error', { message: e.message }); });
window.addEventListener('unhandledrejection', e => { errors.push(String(e.reason)); diagnostic('error', { message: String(e.reason) }); });
window.neoDiagnostics = () => ({ origin: location.origin, viewMode: getViewMode(), settingsVisible: !$('#settings').hidden, drawerScrimVisible: !$('#drawer-scrim').hidden, windowState: overlays.state, playback: controls.state, controlsHidden: app.classList.contains('controls-idle'), seekDragging: controls.seek.dragging, volumeDragging: controls.volume.dragging, outputs: controls.devices, trackId: track.trackId, workerReady, workerStarted: engine.workerStarted, dictionaryReady: engine.dictionaryReady, firstPaintReady, fontsRequested, installedFontCount: installedFonts.length, effectiveFontSize: fontSizeForView(settings, getViewMode()), effectiveReadingMode: readingModeForView(settings, getViewMode()), albumIdleOffset: app.style.getPropertyValue('--album-idle-offset'), frameCount, lineCount: parsedLines.length, activeLine: lastActive, viewportScrollTop: $('#viewport').scrollTop, positionMs: clock.position(), offsetMs: lyricDocument?.offsetMs || 0, settings, spectrum: { visible: !spectrumCanvas.hidden, messages: spectrumMessageCount, drawFrames: spectrumDrawFrames, target: Array.from(spectrumTarget), levels: Array.from(spectrumLevels), canvas: [spectrumCanvas.width, spectrumCanvas.height], colors: spectrumPalette }, sourceLabel, lyricStatus, theme: albumTheme, hostTheme, hostThemeTransitioning: !!hostThemeTransition, effectiveHighlight: getComputedStyle(document.documentElement).getPropertyValue('--highlight').trim(), effectiveBackgroundMode: backgroundModeForView(settings, getViewMode()), timingModes: [...new Set(parsedLines.flatMap(l => l.clusters.map(c => c.timing)))], errors: [...errors], frameIntervals: frameIntervals.slice(-120), frameCosts: frameCosts.slice(-120), rubyCount: document.querySelectorAll('ruby').length, rtCount: document.querySelectorAll('rt').length });

function updateSpectrumVisibility(): void {
  const visible = panelSpectrumVisible(settings.panelSpectrumEnabled, getViewMode());
  spectrumCanvas.hidden = !visible; spectrumCanvas.setAttribute('aria-hidden', String(!visible));
  if (!visible) { spectrumTarget.fill(0); spectrumLevels.fill(0); if (spectrumContext) spectrumContext.clearRect(0, 0, spectrumCanvas.width, spectrumCanvas.height); }
}

function updateOffsetBadge(): void {
  // Offset is surfaced on demand in the context menu, keeping the canvas clean.
}
function showEmpty(): void {
  const empty = $('#empty'); empty.hidden = !!lyricDocument?.lines.length;
  empty.querySelector('h1')!.textContent = track.title ? '此刻，静听旋律' : '等待音乐响起';
  empty.querySelector('p')!.textContent = track.title ? fallbackText(settings.fallbackTemplate, track) : '播放一首歌，让歌词随旋律流动';
}
function applySettings(): void {
  const style = document.documentElement.style;
  const vars: Record<string, string> = {
    '--font-family': fontFamilyCss(settings.fontFamily), '--font-size': `${fontSizeForView(settings, getViewMode())}px`, '--ruby-size': `${settings.rubyRatio}em`,
    '--normal': settings.normalColor, '--played': settings.playedColor,
    '--desktop-highlight': settings.desktopAdaptiveHighlight ? albumTheme.accent : settings.desktopHighlightColor, '--desktop-normal': settings.desktopNormalColor,
    '--desktop-stroke': settings.desktopAdaptiveStroke ? createDesktopStroke(palette, settings.desktopStrokeColor) : settings.desktopStrokeColor, '--desktop-translation': settings.desktopAdaptiveTranslation ? createDesktopTranslation(palette, settings.desktopTranslationColor) : settings.desktopTranslationColor,
    '--fullscreen-translation': settings.adaptiveHighlight ? createDesktopTranslation(palette, '#d1dbe5') : '#d1dbe5',
    '--background': '#0b1019', '--line-height': String(settings.lineHeight), '--sentence-gap': `${settings.sentenceGap}px`,
    '--panel-padding': `${settings.padding}px`, '--fullscreen-anchor': `${settings.fullscreenAnchorY}vh`, '--active-scale': String(settings.activeScale), '--active-weight': String(settings.activeWeight), '--font-weight': String(settings.fontWeight),
    '--mix': String(settings.backgroundMix), '--blur': `${settings.backgroundBlur}px`, '--mesh-speed': `${settings.meshSpeed}s`,
  };
  for (const [k, v] of Object.entries(vars)) style.setProperty(k, v);
  app.classList.toggle('no-fade', !settings.fadeEdges); app.classList.toggle('solid-background', backgroundModeForView(settings, getViewMode()) === 'solid');
  app.classList.toggle('cover-blur-background', backgroundModeForView(settings, getViewMode()) === 'cover_blur');
  app.classList.toggle('host-theme', backgroundModeForView(settings, getViewMode()) === 'host_theme');
  app.classList.toggle('reading-off', readingModeForView(settings, getViewMode()) === 'off');
  app.classList.toggle('no-cover', getViewMode() === 'panel' && !settings.showAlbumCover); app.classList.toggle('no-depth', !settings.depthBlur);
  app.classList.toggle('word-lift-off', !wordLiftVisible(settings.wordLift, matchMedia('(prefers-reduced-motion: reduce)').matches));
  applyViewMode();
  updateSpectrumVisibility();
  renderer.scrollEffect = settings.scrollEffect; renderer.invalidateDesktopFit(); updateTheme(); showEmpty();
}
function applyViewMode(): void {
  const mode = getViewMode(), fullscreen = mode === 'fullscreen', overlay = mode === 'desktop' || mode === 'floating', settingsWindow = mode === 'settings';
  const wasSettingsWindow = document.documentElement.classList.contains('view-settings');
  const wasFullscreen = app.classList.contains('is-fullscreen');
  document.documentElement.classList.toggle('view-desktop', mode === 'desktop'); document.documentElement.classList.toggle('view-floating', mode === 'floating');
  document.documentElement.classList.toggle('view-settings', settingsWindow);
  app.classList.toggle('is-desktop', mode === 'desktop'); app.classList.toggle('is-floating', mode === 'floating');
  app.classList.toggle('is-fullscreen', fullscreen); app.classList.toggle('expanded-controls', settings.compactControls);
  app.classList.toggle('is-settings', settingsWindow);
  if (settingsWindow) { $('#settings').hidden = false; $('#drawer-scrim').hidden = true; }
  else if (wasSettingsWindow) { $('#settings').hidden = true; $('#drawer-scrim').hidden = true; controls.idle.lock('settings', false, performance.now()); }
  $('#playback-controls').hidden = overlay || (!fullscreen && !settings.compactControls); $('#fullscreen-exit').hidden = !fullscreen;
  $('#track-artist').textContent = fullscreen ? [track.artist, track.album].filter(Boolean).join(' · ') : track.artist;
  renderer.setDesktop(mode === 'desktop'); renderer.setFullscreen(fullscreen); renderer.setAnchorRatio(fullscreen ? settings.fullscreenAnchorY / 100 : .43); overlays.setMode(mode);
  updateSpectrumVisibility();
  if (fullscreen && !wasFullscreen) controls.idle.activity(performance.now());
}
function requestFullscreen(): void { send(getViewMode() === 'fullscreen' ? 'exit_fullscreen' : 'enter_fullscreen'); }
$('#fullscreen-exit').onclick = requestFullscreen;
function measureAlbumOffset(): void {
  const height = $('#playback-controls').getBoundingClientRect().height;
  const gap = parseFloat(getComputedStyle($('#album-header')).rowGap) || 0;
  app.style.setProperty('--album-idle-offset', `${albumIdleOffset(height, gap)}px`);
}
const albumObserver = new ResizeObserver(measureAlbumOffset);
albumObserver.observe($('#playback-controls')); albumObserver.observe($('#album-header'));
async function annotate(): Promise<void> {
  if (!lyricDocument) return;
  const id = ++generation; const doc = lyricDocument, mode = readingModeForView(settings, getViewMode()); workerReady = false; lyricStatus = mode === 'off' ? '歌词就绪' : '准备注音';
  if (mode !== 'off') prewarmReading('reading_requested');
  // Text remains visible while the dictionary is loading off the UI thread.
  parsedLines = doc.lines.map(line => ({ ...line, clusters: [{ surface: line.text, ruby: '', charStart: 0, charEnd: line.text.length, startMs: line.startMs, endMs: line.endMs, subSpans: line.charSpans || [] }] }));
  renderer.setLines(parsedLines, doc.format === 'unsynced', clock.position() + (doc.offsetMs || 0));
  try {
    const result = await engine.process(doc, { mode, romajiSource: settings.romajiSource, trackKey: `${track.artist.toLowerCase()}|${track.title}`, overrides: track.overrides, syntheticSweep: settings.syntheticSweep });
    if (id !== generation) return;
    if (result.error) throw new Error(result.error);
    parsedLines = result.lines; renderer.setLines(parsedLines, doc.format === 'unsynced', clock.position() + (doc.offsetMs || 0));
    workerReady = true; lyricStatus = doc.format === 'word_synced' ? '逐字同步' : doc.format === 'line_synced' ? '逐行同步' : '文本歌词';
    if (result.fallback && mode === 'romaji_all') notice('此版本未提供罗马音，已使用本地注音');
    diagnostic('worker_ready', { lineCount: result.lines.length, mode, trackId: track.trackId });
    if (getViewMode() === 'panel' && mode === 'off' && !firstPaintReady) firstPaint('local_lyrics');
  } catch (error) {
    if (id !== generation) return;
    lyricStatus = '注音暂不可用'; notice('本地注音加载失败，原文仍可正常显示');
    errors.push(String(error)); diagnostic('worker_error', { message: String(error) });
  }
}
function changeSettings(patch: Partial<PanelSettings>, reannotate = false): void {
  settings = normalizeSettings({ ...settings, ...patch }); applySettings(); send('settings', { value: settings });
  if (getViewMode() !== 'settings' && readingModeForView(settings, getViewMode()) !== 'off') prewarmReading('reading_enabled');
  if (reannotate) void annotate();
}
function setOffset(delta: number | null): void {
  if (!lyricDocument) { notice('当前没有可调整的歌词'); return; }
  setUserOffset(delta === null ? 0 : userOffset(lyricDocument) + delta);
}
function setUserOffset(value: number): void {
  if (!lyricDocument) return;
  const user = applyUserOffset(lyricDocument, value);
  renderer.setLines(parsedLines, lyricDocument.format === 'unsynced', clock.position() + lyricDocument.offsetMs);
  send('set_offset', { trackId: track.trackId, value: user }); updateOffsetBadge();
  const input = menu.querySelector<HTMLInputElement>('[data-offset]'); if (input) input.value = String(user);
}
let coverIndex = 0;
let coverBlurIndex = 0;
function desiredPanelAccentSource(): string {
  return (settings.adaptiveHighlight ? pickAccentSource(albumTheme.palette) : settings.highlightColor).toLowerCase();
}
function panelAccentSourceAt(now: number): string {
  if (!panelAccentSourceTarget) return desiredPanelAccentSource();
  if (!panelAccentSourceTransition) return panelAccentSourceTarget;
  const t = Math.max(0, Math.min(1, (now - panelAccentSourceTransition.start) / 260));
  const eased = t * t * (3 - 2 * t), source = interpolateColor(panelAccentSourceTransition.from, panelAccentSourceTransition.to, eased);
  if (t === 1) panelAccentSourceTransition = undefined;
  return source;
}
function syncPanelAccentSource(now: number): void {
  const next = desiredPanelAccentSource();
  if (!panelAccentSourceTarget) { panelAccentSourceTarget = next; return; }
  if (next === panelAccentSourceTarget) return;
  const from = panelAccentSourceAt(now);
  panelAccentSourceTarget = next;
  panelAccentSourceTransition = matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden
    ? undefined : { from, to: next, start: now };
}
function applyPanelAccent(mode: string, now: number): string {
  if (mode !== 'host_theme') {
    const style = document.documentElement.style;
    style.setProperty('--highlight', albumTheme.accent); style.setProperty('--glow', albumTheme.glow);
    return albumTheme.accent;
  }
  syncPanelAccentSource(now);
  const source = panelAccentSourceAt(now), style = document.documentElement.style;
  const target = createHostTheme({ background: hostTheme.background, text: hostTheme.text, highlight: source }).accent;
  const background = hostTheme.background;
  const readable = ensureContrast(target, background, 4.5);
  style.setProperty('--highlight', readable);
  const glow = hexToRgb(readable);
  style.setProperty('--glow', `rgba(${glow.join(', ')}, 0.14)`);
  return readable;
}
function paintHostTheme(now = performance.now()): void {
  const style = document.documentElement.style;
  style.setProperty('--background', hostTheme.background); style.setProperty('--host-text', hostTheme.text);
  style.setProperty('--normal', hostTheme.text); style.setProperty('--played', hostTheme.played);
  applyPanelAccent('host_theme', now);
  style.backgroundColor = hostTheme.background; document.body.style.backgroundColor = hostTheme.background;
}
function receiveHostTheme(message: unknown): void {
  const next = normalizeHostThemeColors(message, hostColors);
  const initial = !hostThemeReceived; hostThemeReceived = true;
  if (!initial && JSON.stringify(next) === JSON.stringify(hostColors)) return;
  hostColors = next;
  if (!initial && backgroundModeForView(settings, getViewMode()) === 'host_theme' && firstPaintReady && !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    hostThemeTransition = { from: hostTheme, to: next, start: performance.now() };
  } else {
    hostThemeTransition = undefined; hostTheme = createHostTheme(next);
    if (backgroundModeForView(settings, getViewMode()) === 'host_theme') paintHostTheme();
  }
}
function advanceHostTheme(now: number): void {
  const hadHostTransition = !!hostThemeTransition;
  if (hostThemeTransition) {
    const t = Math.max(0, Math.min(1, (now - hostThemeTransition.start) / 240));
    const eased = t * t * (3 - 2 * t);
    hostTheme = interpolateHostTheme(hostThemeTransition.from, hostThemeTransition.to, eased);
    if (t === 1) hostThemeTransition = undefined;
  }
  const mode = backgroundModeForView(settings, getViewMode());
  if (mode === 'host_theme' && (hadHostTransition || panelAccentSourceTransition)) paintHostTheme(now);
}
function updateTheme(): void {
  const now = performance.now();
  const mode = backgroundModeForView(settings, getViewMode());
  const colors = mode === 'solid' ? [settings.backgroundColor] : palette;
  albumTheme = createTheme(colors, settings.adaptiveHighlight ? undefined : settings.highlightColor,
    [...albumTheme.backgroundColors, albumTheme.backgroundPeak, '#0b1019']);
  const desktopAccent = settings.desktopAdaptiveHighlight
    ? (settings.adaptiveHighlight && mode !== 'solid' ? albumTheme.accent : createTheme(palette).accent)
    : settings.desktopHighlightColor;
  document.documentElement.style.setProperty('--desktop-highlight', desktopAccent);
  const desktopStroke = settings.desktopAdaptiveStroke ? createDesktopStroke(palette, settings.desktopStrokeColor) : settings.desktopStrokeColor;
  document.documentElement.style.setProperty('--desktop-stroke', desktopStroke);
  const desktopTranslation = settings.desktopAdaptiveTranslation ? createDesktopTranslation(palette, settings.desktopTranslationColor) : settings.desktopTranslationColor;
  document.documentElement.style.setProperty('--desktop-translation', desktopTranslation);
  document.documentElement.style.setProperty('--fullscreen-translation', settings.adaptiveHighlight ? createDesktopTranslation(palette, '#d1dbe5') : '#d1dbe5');
  if (mode === 'host_theme') syncPanelAccentSource(now);
  if (mode === 'host_theme') { paintHostTheme(now); return; }
  document.documentElement.style.backgroundColor = '#0d1117'; document.body.style.backgroundColor = '#0d1117';
  // Lowering the already-clamped RGB values preserves the conservative contrast bound.
  const scale = settings.backgroundClamp / .16;
  const style = document.documentElement.style;
  applyPanelAccent(mode, now);
  style.setProperty('--background', mode === 'solid' ? albumTheme.backgroundColors[0] : '#0b1019');
  coverIndex = 1 - coverIndex;
  const layers = [$('#cover-a'), $('#cover-b')];
  layers[coverIndex].querySelectorAll<HTMLElement>('.mesh-blob').forEach((blob, i) => {
    blob.style.backgroundColor = rgbToHex(hexToRgb(albumTheme.backgroundColors[i]).map(n => n * scale) as [number, number, number]);
  });
  layers[coverIndex].classList.add('visible'); layers[1 - coverIndex].classList.remove('visible');
}
function setCover(value: string): void {
  const version = ++coverGeneration;
  const safe = /^(data:image\/(png|jpeg|webp|gif);base64,|https:\/\/neoeslyric\.local\/)/.test(value) ? value : '';
  const image = $('#album-cover') as HTMLImageElement;
  const frame = image.closest<HTMLElement>('.album-frame');
  image.hidden = true; image.removeAttribute('src');
  frame?.style.removeProperty('--cover-aspect');
  const blurLayers = [$('#cover-blur-a'), $('#cover-blur-b')];
  if (!safe) blurLayers.forEach(layer => layer.classList.remove('visible'));
  if (!safe) { palette = []; updateTheme(); return; }
  const sample = new Image();
  sample.onload = () => {
    if (version !== coverGeneration) return;
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 48;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    try {
      if (context) { context.drawImage(sample, 0, 0, 48, 48); palette = extractPalette(context.getImageData(0, 0, 48, 48)); }
      if (frame && sample.naturalWidth > 0 && sample.naturalHeight > 0) {
        const ratio = Math.max(0.55, Math.min(2.0, sample.naturalWidth / sample.naturalHeight));
        frame.style.setProperty('--cover-aspect', ratio.toFixed(4));
      }
      image.src = safe; image.hidden = false;
      const next = 1 - coverBlurIndex;
      blurLayers[next].style.backgroundImage = `url("${safe}")`;
      blurLayers[next].classList.add('visible'); blurLayers[coverBlurIndex].classList.remove('visible'); coverBlurIndex = next;
      updateTheme();
    } catch { palette = []; updateTheme(); }
  };
  sample.onerror = () => { if (version === coverGeneration) { palette = []; blurLayers.forEach(layer => layer.classList.remove('visible')); updateTheme(); } };
  sample.src = safe;
}

onHostMessage(message => {
  if (message.type === 'view_mode') hostOwnsFirstPaintFallback = true;
  if (message.type === 'flush_first_paint') { flushFirstPaint(); return; }
  if (message.type === 'prepare_first_paint') {
    if (!firstPaintFlushPending || message.force === true) firstPaint('host_fallback');
    return;
  }
  if (message.type === 'view_closing') { app.classList.add('view-closing'); return; }
  if (message.type === 'view_hidden') { app.classList.remove('view-closing'); $('#settings').hidden = true; $('#drawer-scrim').hidden = true; return; }
  if (message.type === 'view_opened') {
    app.classList.remove('view-closing'); controls.idle.activity(performance.now()); app.classList.remove('controls-idle');
    if (getViewMode() === 'settings') { $('#settings').hidden = false; requestInstalledFonts(); }
    else if (readingModeForView(settings, getViewMode()) !== 'off') prewarmReading('view_opened');
    return;
  }
  if (message.type === 'installed_fonts') {
    installedFonts = [...new Set(Array.isArray(message.fonts) ? message.fonts.filter((name): name is string => typeof name === 'string' && !!name.trim() && name.length <= 200) : [])];
    const list = app.querySelector<HTMLElement>('#font-options'); if (list) populateFonts(list, app.querySelector<HTMLInputElement>('#font-search')?.value || '');
    return;
  }
  if (message.type === 'fonts_error') {
    fontsRequested = false;
    notice(String(message.message || '本机字体暂时加载失败，可重新打开字体列表重试'));
    return;
  }
  if (['fullscreen', 'panel', 'desktop', 'floating', 'settings'].includes(String(message.viewMode))) { if (getViewMode() !== message.viewMode) { controls.setOutputOpen(false); setViewMode(message.viewMode); applySettings(); if (message.viewMode === 'settings') buildSettings(); else if (readingModeForView(settings, getViewMode()) !== 'off') prewarmReading('view_changed'); if (lyricDocument) void annotate(); } }
  if (message.type === 'host_theme_colors') { receiveHostTheme(message); return; }
  if (message.type === 'window_state') { overlays.update(message); return; }
  if (message.type === 'view_mode' || message.type === 'init') return;
  if (message.type === 'track') {
    const nextTrackId = String(message.trackId || '');
    const trackChanged = nextTrackId !== track.trackId;
    if (trackChanged) {
      const metadataDialog = $('#metadata-dialog') as HTMLDialogElement; if (metadataDialog.open) metadataDialog.close();
      $('#metadata-candidates').replaceChildren(); $('#metadata-status').textContent = '等待检查。';
    }
    track = { trackId: nextTrackId, title: String(message.title || ''), artist: String(message.artist || ''), album: String(message.album || ''), quality: String(message.quality || ''), cover: String(message.cover || ''), overrides: (message.overrides || {}) as PronunciationOverrides };
    ++generation; controls.resetTrack(); lyricDocument = null; originalSource = undefined; parsedLines = []; renderer.setLines([]); $('#track-title').textContent = track.title || '尚未播放';
    $('#track-artist').textContent = getViewMode() === 'fullscreen' ? [track.artist, track.album].filter(Boolean).join(' · ') : track.artist; $('#track-quality').textContent = track.quality;
    const searchInput = $('#search-query') as HTMLInputElement;
    searchInput.setAttribute('placeholder', track.title || '歌名或歌手');
    if (trackChanged || searchQueryTrackId !== track.trackId || (!($('#search-dialog') as HTMLDialogElement).open && !searchInput.value.trim())) {
      searchInput.value = defaultSearchQuery();
      searchQueryTrackId = track.trackId;
    }
    lyricStatus = '寻找歌词';
    $('#candidates').replaceChildren(); $('#candidate-status').textContent = '搜索结果会显示来源、时长与匹配度。';
    setCover(track.cover); updateOffsetBadge(); showEmpty();
  } else if (message.type === 'cover' && belongsToTrack(message, track.trackId)) {
    track.cover = String(message.cover || ''); setCover(track.cover);
  } else if (message.type === 'playback_sync') {
    controls.sync(message);
    clock.sync({ trackId: String(message.trackId || track.trackId), isPlaying: Boolean(message.isPlaying), positionMs: Number(message.positionMs) || 0, durationMs: Number(message.durationMs) || 0, hostTickMs: Number(message.hostTickMs), reason: message.force ? 'seek' : String(message.reason || '') });
  } else if (message.type === 'spectrum_frame') {
    if (!panelSpectrumVisible(settings.panelSpectrumEnabled, getViewMode()) || !Array.isArray(message.values) || message.values.length !== spectrumTarget.length) return;
    for (let i = 0; i < spectrumTarget.length; i++) {
      const value = Number(message.values[i]); spectrumTarget[i] = Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
    }
    spectrumMessageCount++;
  } else if (message.type === 'audio_outputs') {
    controls.updateOutputs(message);
  } else if (message.type === 'command_result') {
    controls.commandResult(message);
    if (message.ok === false) notice(String(message.error || '操作暂未完成'));
  } else if (message.type === 'lyrics' && belongsToTrack(message, track.trackId)) {
    const doc = message.document as LyricDocument | undefined;
    lyricDocument = doc?.lines ? normalizeBilingualDocument(doc) : parseLyrics(String(message.raw || ''), String(message.source || 'local_file') as LyricSource, Number(message.durationMs) || undefined);
    if (!doc?.lines) lyricDocument = attachAuxiliary(lyricDocument, String(message.translation || ''), String(message.romaji || ''));
    applyHostOffset(lyricDocument, message.offsetMs, !doc?.lines);
    originalSource = lyricSource(message.originalSource) ?? (lyricDocument.source === 'cache' ? originalSource : lyricDocument.source);
    const source = lyricSource(message.source); if (source) lyricDocument.source = source;
    send('cache_document', { trackId: track.trackId, document: lyricDocument, ...(originalSource ? { originalSource } : {}) });
    const sourceNames: Record<string, string> = { embedded: '音频内嵌', local_file: '本地歌词', cache: '离线缓存', netease: '网易云音乐', qqmusic: 'QQ 音乐', kugou: '酷狗音乐', lrclib: 'LRCLIB' };
    sourceLabel = sourceNames[lyricDocument.source] || '歌词'; updateOffsetBadge(); showEmpty(); void annotate();
  } else if (message.type === 'candidates' && belongsToTrack(message, track.trackId)) {
    renderCandidates(Array.isArray(message.items) ? message.items : []);
  } else if (message.type === 'metadata_scan' && belongsToTrack(message, track.trackId)) {
    $('#metadata-status').textContent = String(message.message || '正在检查歌曲信息…');
  } else if (message.type === 'metadata_candidates') {
    if (message.manual === true && !belongsToTrack(message, track.trackId)) return;
    const items = Array.isArray(message.items) ? message.items.filter(metadataCandidateVisible).filter(item => !item.applied) : [];
    if (message.manual === true && belongsToTrack(message, track.trackId)) {
      renderMetadataCandidates(items, Array.isArray(message.missingFields) ? message.missingFields : [], String(message.status || 'complete'));
    } else if (items.some(item => item.requiresConfirmation === true || item.autoQueue !== true) && belongsToTrack(message, track.trackId) && (getViewMode() === 'panel' || getViewMode() === 'fullscreen')) {
      renderMetadataCandidates(items.filter(item => item.requiresConfirmation === true || item.autoQueue !== true), Array.isArray(message.missingFields) ? message.missingFields : [], String(message.status || 'ready'));
    } else if (items.length) {
      for (const item of items) pendingMetadata.push({ ...item, trackId: String(message.trackId || track.trackId), trackTitle: String(message.trackTitle || '') });
      while (pendingMetadata.length > 64) pendingMetadata.shift();
      const button = $('#metadata-pending') as HTMLButtonElement;
      button.textContent = `歌曲信息候选 · ${pendingMetadata.length}`; button.hidden = false;
    }
  } else if (message.type === 'settings') {
    const next = normalizeSettings(message.value);
    // The host echoes persisted settings to every view. Preserve the focused
    // slider/number/font input and its selection when it echoes our own edit.
    if (JSON.stringify(next) === JSON.stringify(settings)) return;
    settings = next; applySettings(); if (!$('#settings').hidden) buildSettings();
    if (getViewMode() !== 'settings' && readingModeForView(settings, getViewMode()) !== 'off') prewarmReading('settings_received');
    if (lyricDocument) void annotate();
  } else if (message.type === 'metadata_write_result' || message.type === 'metadata_undo_result') {
    const written = message.type === 'metadata_write_result' && message.status === 'written';
    const restored = message.type === 'metadata_undo_result' && message.status === 'restored';
    if (written) {
      syncMetadataUndo(true);
      const candidateId = String(message.candidateId || '');
      const card = Array.from($('#metadata-candidates').children).find(node => (node as HTMLElement).dataset.candidateId === candidateId);
      card?.remove();
      for (let index = pendingMetadata.length - 1; index >= 0; index--) {
        if (String(pendingMetadata[index].id || '') === candidateId && String(pendingMetadata[index].trackId || '') === String(message.trackId || '')) pendingMetadata.splice(index, 1);
      }
      const pending = $('#metadata-pending') as HTMLButtonElement;
      pending.hidden = pendingMetadata.length === 0; pending.textContent = `歌曲信息候选 · ${pendingMetadata.length}`;
    }
    if (restored) syncMetadataUndo(false);
    const failed = message.status === 'error' || message.ok === false;
    const fallback = failed ? '歌曲信息更新失败，请稍后重试' : restored ? '已恢复补全前的歌曲信息' : written ? '已补全歌曲信息' : '歌曲信息保持原样';
    const feedback = String(message.message || fallback);
    if (message.type === 'metadata_write_result' && !written) {
      for (const button of $('#metadata-candidates').querySelectorAll<HTMLButtonElement>('.metadata-confirm')) { button.disabled = false; button.textContent = '确认补全'; }
    }
    const metaDialog = $('#metadata-dialog') as HTMLDialogElement;
    if (metaDialog.open) $('#metadata-status').textContent = feedback;
    notice(feedback, written);
  } else if (message.type === 'notice') {
    const text = String(message.message || '');
    const metaDialog = $('#metadata-dialog') as HTMLDialogElement;
    if (metaDialog.open && text) {
      $('#metadata-status').textContent = text;
      for (const button of $('#metadata-candidates').querySelectorAll<HTMLButtonElement>('.metadata-confirm')) { button.disabled = false; button.textContent = '确认补全'; }
    }
    notice(text);
  }
});

function frame(now: number): void {
  advanceHostTheme(now);
  frameCount++; if (lastFrame) { frameIntervals.push(now - lastFrame); if (frameIntervals.length > 120) frameIntervals.shift(); } lastFrame = now;
  const start = performance.now(); lastActive = renderer.frame(clock.position(now) + (lyricDocument?.offsetMs || 0), now);
  drawSpectrum(now);
  controls.frame(clock.position(now), now);
  const idle = controls.idle.hidden(now, getViewMode() === 'fullscreen');
  app.classList.toggle('controls-idle', idle); $('#playback-controls').inert = idle; $('#fullscreen-exit').inert = idle;
  frameCosts.push(performance.now() - start); if (frameCosts.length > 120) frameCosts.shift(); requestAnimationFrame(frame);
}
function drawSpectrum(now: number): void {
  if (spectrumCanvas.hidden || !spectrumContext) return;
  const width = spectrumCanvas.clientWidth, height = spectrumCanvas.clientHeight;
  if (width <= 0 || height <= 0) return;
  const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
  if (spectrumCanvasWidth !== pixelWidth || spectrumCanvasHeight !== pixelHeight) {
    spectrumCanvas.width = pixelWidth; spectrumCanvas.height = pixelHeight;
    spectrumCanvasWidth = pixelWidth; spectrumCanvasHeight = pixelHeight;
  }
  const ctx = spectrumContext; ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width, height);
  const elapsed = spectrumLastDraw ? Math.max(1, Math.min(60, now - spectrumLastDraw)) : 16; spectrumLastDraw = now;
  let hasEnergy = false;
  for (let i = 0; i < spectrumLevels.length; i++) {
    const target = spectrumTarget[i], current = spectrumLevels[i];
    const blend = 1 - Math.exp(-elapsed / (target > current ? 42 : 250));
    spectrumLevels[i] = current + (target - current) * blend;
    if (spectrumLevels[i] > .25) hasEnergy = true;
  }
  spectrumDrawFrames++;
  const styles = getComputedStyle(document.documentElement);
  const accent = styles.getPropertyValue('--highlight').trim() || '#c6f4e6';
  const background = styles.getPropertyValue('--background').trim() || '#101722';
  spectrumPalette = createSpectrumPalette(accent, background);
  if (!hasEnergy) return;
  const gradient = ctx.createLinearGradient(0, height, 0, 0);
  gradient.addColorStop(0, spectrumPalette.start); gradient.addColorStop(1, spectrumPalette.end);
  const slot = width / spectrumLevels.length, gap = Math.max(1, slot * .22), barWidth = Math.max(1, slot - gap);
  ctx.fillStyle = gradient; ctx.globalAlpha = spectrumPalette.barAlpha;
  ctx.shadowColor = spectrumPalette.glow; ctx.shadowBlur = spectrumPalette.glowBlur;
  for (let i = 0; i < spectrumLevels.length; i++) {
    const level = spectrumLevels[i]; if (level <= .25) continue;
    const barHeight = Math.max(2, (height - 6) * level / 100);
    ctx.fillRect(i * slot + gap / 2, height - barHeight, barWidth, barHeight);
  }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0; ctx.shadowColor = 'transparent';
}
requestAnimationFrame(frame);
document.addEventListener('focusin', e => send('focus', { value: textInputFocused(e.target) }));
document.addEventListener('focusout', () => queueMicrotask(() => send('focus', { value: textInputFocused(document.activeElement) })));
document.addEventListener('keydown', event => {
  controls.idle.activity(performance.now());
  if (event.defaultPrevented) return;
  const editing = textInputFocused(event.target);
  const localKey = event.code === 'Semicolon' ? 0xba : event.code === 'Quote' ? 0xde : 0;
  if (localKey && !editing && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    if (!event.repeat) send('local_shortcut', { keyCode: localKey });
    return;
  }
  if (event.isComposing) return;
  if (getViewMode() === 'settings') {
    if (event.key === 'Escape') { event.preventDefault(); closeSettings(); }
    return;
  }
  const plainF11 = event.key === 'F11' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
  const altEnter = event.key === 'Enter' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  if (!textInputFocused(event.target) && (plainF11 || altEnter)) { event.preventDefault(); if (!event.repeat) requestFullscreen(); return; }
  if (event.key === 'Escape') {
    const dialog = $('#search-dialog') as HTMLDialogElement;
    if (dialog.open) { event.preventDefault(); dialog.close(); return; }
    if (!$('#settings').hidden) { event.preventDefault(); closeSettings(); return; }
    if (controls.outputOpen) { event.preventDefault(); controls.setOutputOpen(false); return; }
    if (!menu.hidden) { event.preventDefault(); closeMenu(); return; }
    if (getViewMode() === 'fullscreen') { event.preventDefault(); if (!event.repeat) requestFullscreen(); return; }
  }
  if (!event.defaultPrevented && shouldForwardPrintableKey(event, textInputFocused(event.target))) {
    event.preventDefault(); send('host_key', { keyCode: event.keyCode, repeat: event.repeat, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey });
  }
});
window.addEventListener('blur', () => send('focus', { value: false }));
window.addEventListener('focus', () => send('focus', { value: textInputFocused(document.activeElement) }));


const menu = $('#menu');
function closeMenu(): void { menu.hidden = true; controls.idle.lock('context-menu', false, performance.now()); overlays.setMenuOpen(false); }
app.addEventListener('pointermove', event => controls.idle.pointerMove(event.clientX, event.clientY, performance.now(), event.movementX, event.movementY, getViewMode() === 'fullscreen'), { passive: true });
app.addEventListener('pointerdown', () => controls.idle.activity(performance.now()), { passive: true });
app.addEventListener('dblclick', event => {
  if (getViewMode() === 'desktop' || getViewMode() === 'floating') return;
  if (!(event.target instanceof Element) || event.target.closest('.lyric-line,button,input,select,textarea,.drawer,.context-menu,.audio-outputs')) return;
  event.preventDefault(); requestFullscreen();
});
function menuItem(label: string, action: () => void, checked = false): void {
  const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem');
  const title = document.createElement('span'); title.textContent = label; b.append(title);
  if (checked) { const check = document.createElement('span'); check.textContent = '✓'; check.setAttribute('aria-hidden', 'true'); b.append(check); }
  b.onclick = () => { closeMenu(); action(); }; menu.append(b);
}
function group(label: string): void { const el = document.createElement('div'); el.className = 'menu-group'; el.textContent = label; menu.append(el); }
function openMenu(x: number, y: number): void {
  menu.replaceChildren(); menuItem('回到当前歌词', () => renderer.resumeFollow()); menuItem('搜索歌词…', openSearch); menuItem('切换候选歌词', openSearch);
  menuItem('写入音频标签', () => send('save_tags', { trackId: track.trackId }));
  menuItem('保存到本地目录', () => send('save_local', { trackId: track.trackId }));
  group('显示模式'); menuItem(getViewMode() === 'fullscreen' ? '退出全屏' : '全屏显示', requestFullscreen);
  if (getViewMode() === 'panel') menuItem('面板展开播控', () => changeSettings({ compactControls: !settings.compactControls }), settings.compactControls);
  if (getViewMode() === 'panel') {
    group('小面板背景');
    for (const [mode, label] of [['host_theme', '跟随宿主主题'], ['cover', '深色专辑流光'], ['cover_blur', '专辑封面模糊'], ['solid', '纯色']] as const)
      menuItem(label, () => changeSettings({ panelBackgroundMode: mode }), settings.panelBackgroundMode === mode);
  }
  menuItem('桌面歌词（开关）', () => overlays.command('toggle', 'desktop'), overlays.state.desktop.open);
  menuItem(overlays.state.desktop.locked ? '解锁桌面歌词' : '锁定桌面歌词', () => overlays.command(overlays.state.desktop.locked ? 'unlock' : 'lock', 'desktop'), overlays.state.desktop.locked);
  menuItem('悬浮歌词（开关）', () => overlays.command('toggle', 'floating'), overlays.state.floating.open);
  group('注音模式');
  for (const [key, label] of [['romaji_all', '全标罗马音'], ['furigana_kanji', '仅汉字标平假名'], ['off', '关闭注音']] as const)
    menuItem(label, () => changeSettings({ [readingModeKey(getViewMode())]: key }, true), readingModeForView(settings, getViewMode()) === key);
  group('罗马音来源');
  menuItem('本地引擎生成', () => changeSettings({ romajiSource: 'local_engine' }, true), settings.romajiSource === 'local_engine');
  menuItem('源自带罗马音', () => changeSettings({ romajiSource: 'source_romaji' }, true), settings.romajiSource === 'source_romaji');
  group(`歌词偏移 · ${((lyricDocument?.offsetMs || 0) / 1000).toFixed(1)} s`);
  const offsetRow = document.createElement('div'); offsetRow.className = 'offset-row';
  for (const [label, delta] of [['提前 0.5s', 500], ['提前 0.1s', 100], ['延后 0.1s', -100], ['延后 0.5s', -500]] as const) {
    const b = document.createElement('button'); b.textContent = label; b.onclick = () => setOffset(delta); offsetRow.append(b);
  } menu.append(offsetRow);
  const manual = document.createElement('label'); manual.className = 'offset-manual';
  const manualLabel = document.createElement('span'); manualLabel.textContent = '微调（毫秒）';
  const input = document.createElement('input'); input.type = 'number'; input.step = '50'; input.dataset.offset = 'true';
  input.value = String(lyricDocument ? userOffset(lyricDocument) : 0); input.setAttribute('aria-label', '用户偏移（毫秒）');
  input.onchange = () => setUserOffset(Number(input.value)); manual.append(manualLabel, input); menu.append(manual);
  menuItem('重置偏移', () => setOffset(null));
  group('歌词操作');
  menuItem('检查并预览歌曲信息', () => {
    $('#metadata-status').textContent = '正在检查本地字段与在线候选…';
    $('#metadata-candidates').replaceChildren();
    const dialog = $('#metadata-dialog') as HTMLDialogElement; if (!dialog.open) dialog.showModal();
    send('scan_missing_metadata', { trackId: track.trackId });
  });
  menuItem('撤销最近一次歌曲信息补全', () => send('undo_metadata', {}));
  menuItem('重载歌词', () => send('reload')); menuItem('复制歌词', () => void copyLyrics());
  menuItem('打开歌词目录', () => send('open_directory'));
  group([sourceLabel, lyricStatus].filter(Boolean).join(' · ')); menuItem('面板外观与设置…', openSettings);
  menu.hidden = false; menu.style.left = '0px'; menu.style.top = '0px';
  overlays.setMenuOpen(true);
  controls.idle.lock('context-menu', true, performance.now());
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
}
app.addEventListener('contextmenu', e => { if (textInputFocused(e.target)) return; e.preventDefault(); openMenu(e.clientX, e.clientY); });
document.addEventListener('pointerdown', e => { if (!menu.contains(e.target as Node)) closeMenu(); });
async function copyLyrics(): Promise<void> {
  if (!lyricDocument) return;
  const text = lyricDocument.lines.map(l => [l.sourceRomaji, l.text, l.translation].filter(Boolean).join('\n')).join('\n\n');
  try { await navigator.clipboard.writeText(text); notice('歌词已复制'); } catch { notice('复制失败，请重试'); }
}
function openSearch(): void {
  const dialog = $('#search-dialog') as HTMLDialogElement;
  if (!dialog.open) dialog.showModal(); const input = $('#search-query') as HTMLInputElement;
  controls.idle.lock('search', true, performance.now());
  if (searchQueryTrackId !== track.trackId || !input.value.trim()) {
    input.value = defaultSearchQuery();
    searchQueryTrackId = track.trackId;
  }
  input.focus(); input.select();
}

$('#search-dialog .close').onclick = () => ($('#search-dialog') as HTMLDialogElement).close();
$('#search-save-tags').onclick = () => {
  if (!lyricDocument) { notice('当前没有可写入的歌词'); return; }
  send('save_tags', { trackId: track.trackId });
  ($('#search-dialog') as HTMLDialogElement).close();
};
$('#search-dialog').addEventListener('close', () => controls.idle.lock('search', false, performance.now()));
$('#search-form').addEventListener('submit', e => {
  e.preventDefault(); const query = ($('#search-query') as HTMLInputElement).value.trim();
  if (!query) return;
  $('#candidate-status').textContent = '正在搜索，请稍候…'; send('search', { query, trackId: track.trackId });
});
function renderCandidates(items: unknown[]): void {
  const container = $('#candidates'); container.replaceChildren();
  $('#candidate-status').textContent = items.length ? `找到 ${items.length} 个版本，点击使用` : '未找到匹配歌词，可修改关键词重试。';
  for (const item of items) {
    if (!item || typeof item !== 'object') continue; const c = item as Record<string, unknown>;
    const b = document.createElement('button'); b.className = 'candidate';
    const title = document.createElement('strong'); title.textContent = String(c.title || '未命名歌词');
    const meta = document.createElement('small'); const duration = Number(c.durationMs) || 0;
    const names: Record<string, string> = { netease: '网易云音乐', qqmusic: 'QQ 音乐', kugou: '酷狗音乐', lrclib: 'LRCLIB' };
    const wordSynced = c.wordSynced === true || c.format === 'word_synced';
    meta.textContent = `${String(c.artist || '未知歌手')} · ${names[String(c.source)] || String(c.source)}${wordSynced ? ' · 真逐字' : ''} · ${Math.floor(duration / 60000)}:${String(Math.floor(duration / 1000) % 60).padStart(2, '0')} · 匹配 ${Math.round(Number(c.score) || 0)}`;
    b.append(title, meta); b.onclick = () => { send('select_candidate', { id: String(c.id), trackId: track.trackId }); ($('#search-dialog') as HTMLDialogElement).close(); }; container.append(b);
  }
}
function renderMetadataCandidates(items: unknown[], missingFields: unknown[], status: string, sourceTrackId = track.trackId): void {
  items = items.filter(metadataCandidateVisible);
  if (status === 'ready' && !items.length) status = 'no_candidates';
  const dialog = $('#metadata-dialog') as HTMLDialogElement;
  const container = $('#metadata-candidates'); container.replaceChildren();
  const names: Record<string, string> = { artist: '歌手', album: '专辑', cover: '高清封面', lyrics: '歌词' };
  const missing = missingFields.map(value => names[String(value)] || String(value));
  if (status === 'complete') $('#metadata-status').textContent = '这首歌的信息已完整，无需联网查询。';
  else if (status === 'disabled') $('#metadata-status').textContent = '自动补全总开关已关闭；可在设置中开启后重试。';
  else if (status === 'no_candidates') $('#metadata-status').textContent = `缺少${missing.join('、') || '歌曲信息'}，本次没有找到匹配候选。网络故障时可稍后重试。`;
  else $('#metadata-status').textContent = `待补字段：${missing.join('、') || '—'}。高置信候选可自动补全，中低置信候选需勾选确认。`;
  for (const value of items) {
    if (!value || typeof value !== 'object') continue;
    const item = value as Record<string, unknown>;
    const card = document.createElement('article'); card.className = 'candidate metadata-candidate'; card.dataset.candidateId = String(item.id || '');
    const title = document.createElement('strong');
    title.textContent = [item.trackTitle, item.title, item.artist].filter(Boolean).join(' · ') || '未命名候选';
    const detail = document.createElement('small');
    const album = String(item.album || ''); const score = Number(item.score) || 0;
    const needsConfirmation = item.requiresConfirmation === true || item.autoQueue !== true;
    detail.textContent = `${String(item.confidence || 'low')} · ${score.toFixed(0)} 分${album ? ` · ${album}` : ''}${needsConfirmation ? ' · 等待用户确认' : ' · 高置信，已排入自动补全'}`;
    const patch = item.patchPreview && typeof item.patchPreview === 'object' ? item.patchPreview as Record<string, unknown> : {};
    const previewNames: Record<string, string> = { artist: '歌手', album: '专辑', coverUrl: '高清封面', lyrics: '歌词' };
    const preview = document.createElement('small');
    preview.textContent = `仅补空白：${Object.keys(patch).map(key => previewNames[key] || key).join('、') || '没有可补字段'}`;
    card.append(title, detail, preview);
    if (needsConfirmation && Object.keys(patch).length) {
      const fields = document.createElement('div'); fields.className = 'metadata-fields';
      const selected: string[] = [];
      for (const key of Object.keys(patch)) {
        if (!['artist', 'album', 'coverUrl', 'lyrics'].includes(key)) continue;
        const label = document.createElement('label'); label.className = 'metadata-field';
        const input = document.createElement('input'); input.type = 'checkbox'; input.checked = true; input.value = key;
        input.setAttribute('aria-label', `确认补全${previewNames[key] || key}`);
        input.onchange = () => {
          if (input.checked) { if (!selected.includes(key)) selected.push(key); }
          else { const index = selected.indexOf(key); if (index >= 0) selected.splice(index, 1); }
          apply.disabled = selected.length === 0;
        };
        selected.push(key); label.append(input, document.createTextNode(previewNames[key] || key)); fields.append(label);
      }
      const apply = document.createElement('button'); apply.type = 'button'; apply.className = 'primary metadata-confirm'; apply.textContent = '确认补全';
      apply.disabled = selected.length === 0;
      apply.onclick = () => {
        const id = String(item.id || '');
        if (!id || !selected.length) return;
        apply.disabled = true; apply.textContent = '正在写入…';
        $('#metadata-status').textContent = '正在获取并安全写入已选字段…';
        send('apply_metadata', { trackId: String(item.trackId || sourceTrackId), candidateId: id, fields: selected.map(field => field === 'coverUrl' ? 'cover' : field) });
      };
      card.append(fields, apply);
    }
    container.append(card);
  }
  if (!dialog.open) dialog.showModal();
}
$('#metadata-dialog .close').addEventListener('click', () => ($('#metadata-dialog') as HTMLDialogElement).close());
$('#metadata-pending').addEventListener('click', () => {
  renderMetadataCandidates([...pendingMetadata], [], 'ready', String(pendingMetadata[0]?.trackId || track.trackId)); pendingMetadata.length = 0;
  ($('#metadata-pending') as HTMLButtonElement).hidden = true;
});
$('#metadata-undo').addEventListener('click', () => {
  send('undo_metadata', {});
});

function openSettings(): void {
  if (getViewMode() === 'panel') { send('open_settings_window'); return; }
  requestInstalledFonts();
  buildSettings(); $('#settings').hidden = false; $('#drawer-scrim').hidden = getViewMode() === 'settings'; controls.idle.lock('settings', true, performance.now());
}
function closeSettings(): void {
  if (getViewMode() === 'settings') { send('close_settings_window'); return; }
  $('#settings').hidden = true; $('#drawer-scrim').hidden = true; controls.idle.lock('settings', false, performance.now());
}
function requestInstalledFonts(): void {
  if (fontsRequested) return;
  fontsRequested = true; send('request_fonts');
}
$('#settings .close').onclick = closeSettings; $('#drawer-scrim').onclick = closeSettings;
$('#settings > header').addEventListener('pointerdown', event => {
  if (getViewMode() !== 'settings' || event.button !== 0) return;
  if (event.target instanceof Element && event.target.closest('button,input,select,textarea')) return;
  event.preventDefault();
  send('drag_settings_window');
});
function populateFonts(list: HTMLElement, query = ''): void {
  const filter = query.trim().toLocaleLowerCase();
  const names = installedFonts.filter(name => !filter || name.toLocaleLowerCase().includes(filter));
  list.replaceChildren();
  if (!names.length) { const empty = document.createElement('p'); empty.className = 'font-empty muted'; empty.textContent = installedFonts.length ? '没有匹配字体' : '等待宿主枚举本机字体'; list.append(empty); return; }
  for (const name of names) {
    const option = document.createElement('button'); option.type = 'button'; option.className = 'font-option'; option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(name === settings.fontFamily)); option.textContent = name;
    option.onclick = () => { changeSettings({ fontFamily: name }); const input = app.querySelector<HTMLInputElement>('#font-family-input'); if (input) input.value = name; closeFontPicker(); };
    list.append(option);
  }
}
function closeFontPicker(): void { const picker = app.querySelector<HTMLElement>('#font-picker'); const trigger = app.querySelector<HTMLButtonElement>('#font-picker-toggle'); if (picker) picker.hidden = true; trigger?.setAttribute('aria-expanded', 'false'); }
function buildSettings(): void {
  const body = $('#settings-body'); body.replaceChildren();
  function section(title: string): void { const h = document.createElement('h3'); h.textContent = title; body.append(h); }
  function field(key: keyof PanelSettings, label: string, type: string, options?: [string, string][], min?: number, max?: number, step?: number): void {
    const row = document.createElement('label'); row.className = 'setting-row';
    const caption = document.createElement('span'); caption.textContent = label; row.append(caption);
    let control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (type === 'select') { control = document.createElement('select'); for (const [value, text] of options || []) { const o = document.createElement('option'); o.value = value; o.textContent = text; control.append(o); } }
    else if (type === 'textarea') { control = document.createElement('textarea'); control.rows = 3; }
    else { control = document.createElement('input'); control.type = type; if (min !== undefined) control.min = String(min); if (max !== undefined) control.max = String(max); if (step !== undefined) control.step = String(step); }
    control.dataset.setting = key; control.setAttribute('aria-label', label);
    if (type === 'checkbox') (control as HTMLInputElement).checked = Boolean(settings[key]); else control.value = String(settings[key]);
    const sizeSetting = key === 'panelFontSize' || key === 'fullscreenFontSize';
    const output = document.createElement('output'); if (type === 'range') output.value = String(settings[key]);
    const precise = sizeSetting ? document.createElement('input') : null;
    if (precise) {
      precise.type = 'number'; precise.min = String(min); precise.max = String(max); precise.step = String(step); precise.value = String(settings[key]);
      precise.dataset.settingNumber = key; precise.setAttribute('aria-label', `${label}精确值`);
      precise.addEventListener('input', () => {
        if (precise.value === '' || !Number.isFinite(precise.valueAsNumber)) return;
        changeSettings({ [key]: precise.valueAsNumber }); control.value = String(settings[key]);
      });
      precise.addEventListener('change', () => { precise.value = String(settings[key]); control.value = String(settings[key]); });
    }
    control.addEventListener(type === 'range' || type === 'color' ? 'input' : 'change', () => {
      const value = type === 'checkbox' ? (control as HTMLInputElement).checked : type === 'range' || type === 'number' ? Number(control.value) : control.value;
      changeSettings({ [key]: value }, key.endsWith('ReadingMode') || key === 'romajiSource' || key === 'syntheticSweep');
      output.value = String(settings[key]); if (precise) precise.value = String(settings[key]);
    }); row.append(control); if (precise) row.append(precise); else if (type === 'range') row.append(output); body.append(row);
  }
  section('外观'); field('compactControls', '面板展开播控', 'checkbox'); field('showAlbumCover', '显示顶部专辑封面', 'checkbox'); field('adaptiveHighlight', '自适应专辑主题高亮色', 'checkbox'); field('panelSpectrumEnabled', '底部音频频谱（仅小面板）', 'checkbox');
  field('panelFontSize', '小面板字号（px）', 'range', undefined, 12, 48, 1); field('fullscreenFontSize', '全屏字号（px）', 'range', undefined, 12, 72, 1); field('fullscreenAnchorY', '全屏当前行位置（%）', 'range', undefined, 20, 70, 1);
  const fontRow = document.createElement('div'); fontRow.className = 'setting-row font-setting';
  const fontCaption = document.createElement('span'); fontCaption.textContent = '本机字体 / 自定义名称';
  const fontInput = document.createElement('input'); fontInput.type = 'text'; fontInput.id = 'font-family-input'; fontInput.dataset.setting = 'fontFamily';
  fontInput.value = settings.fontFamily; fontInput.maxLength = 200; fontInput.setAttribute('aria-label', '自定义字体名称');
  fontInput.placeholder = '输入筛选本机字体，或自由填写名称';
  fontInput.addEventListener('input', () => changeSettings({ fontFamily: fontInput.value }));
  const fontControls = document.createElement('div'); fontControls.className = 'font-controls';
  const fontToggle = document.createElement('button'); fontToggle.type = 'button'; fontToggle.id = 'font-picker-toggle'; fontToggle.className = 'subtle'; fontToggle.textContent = '浏览本机字体'; fontToggle.setAttribute('aria-haspopup', 'listbox'); fontToggle.setAttribute('aria-expanded', 'false');
  const picker = document.createElement('div'); picker.id = 'font-picker'; picker.className = 'font-picker'; picker.hidden = true;
  const fontSearch = document.createElement('input'); fontSearch.type = 'search'; fontSearch.id = 'font-search'; fontSearch.placeholder = '筛选本机字体'; fontSearch.setAttribute('aria-label', '筛选本机字体');
  const fontOptions = document.createElement('div'); fontOptions.id = 'font-options'; fontOptions.setAttribute('role', 'listbox'); fontOptions.setAttribute('aria-label', '已安装字体'); populateFonts(fontOptions);
  fontSearch.addEventListener('input', () => populateFonts(fontOptions, fontSearch.value));
  fontToggle.onclick = () => { const open = picker.hidden; picker.hidden = !open; fontToggle.setAttribute('aria-expanded', String(open)); if (open) { requestInstalledFonts(); fontSearch.value = ''; populateFonts(fontOptions); fontSearch.focus(); } };
  picker.append(fontSearch, fontOptions);
  const resetFont = document.createElement('button'); resetFont.type = 'button'; resetFont.id = 'font-family-reset'; resetFont.className = 'subtle'; resetFont.textContent = '恢复默认字体';
  resetFont.onclick = event => { event.preventDefault(); changeSettings({ fontFamily: defaults.fontFamily }); fontInput.value = defaults.fontFamily; };
  fontControls.append(fontToggle, resetFont); fontRow.append(fontCaption, fontControls, fontInput, picker); body.append(fontRow);
  const fontHint = document.createElement('p'); fontHint.className = 'muted'; fontHint.textContent = '点击“浏览本机字体”立即列出已安装字体；可独立筛选，或直接输入自定义名称。'; body.append(fontHint);
  field('rubyRatio', '注音字号比例', 'range', undefined, .2, .8, .01);
  field('highlightColor', '手动高亮颜色', 'color'); field('normalColor', '普通颜色', 'color'); field('playedColor', '已播放颜色', 'color'); field('backgroundColor', '背景颜色', 'color');
  section('桌面歌词配色');
  field('desktopAdaptiveHighlight', '桌面高亮跟随专辑封面吸色', 'checkbox');
  field('desktopAdaptiveStroke', '桌面描边与阴影跟随封面吸色', 'checkbox');
  field('desktopAdaptiveTranslation', '桌面翻译跟随封面吸色', 'checkbox');
  field('desktopHighlightColor', '桌面已唱高亮色', 'color');
  field('desktopNormalColor', '桌面未唱文字色', 'color');
  field('desktopStrokeColor', '桌面描边阴影色', 'color');
  field('desktopTranslationColor', '桌面翻译文字色', 'color');
  const resetDesktopColorsRow = document.createElement('div'); resetDesktopColorsRow.className = 'setting-row';
  const resetDesktopColorsBtn = document.createElement('button'); resetDesktopColorsBtn.type = 'button'; resetDesktopColorsBtn.className = 'subtle'; resetDesktopColorsBtn.textContent = '恢复桌面默认配色';
  resetDesktopColorsBtn.onclick = () => {
    changeSettings({
      desktopAdaptiveHighlight: defaults.desktopAdaptiveHighlight,
      desktopAdaptiveStroke: defaults.desktopAdaptiveStroke,
      desktopAdaptiveTranslation: defaults.desktopAdaptiveTranslation,
      desktopHighlightColor: defaults.desktopHighlightColor,
      desktopNormalColor: defaults.desktopNormalColor,
      desktopStrokeColor: defaults.desktopStrokeColor,
      desktopTranslationColor: defaults.desktopTranslationColor,
    });
    buildSettings();
  };
  resetDesktopColorsRow.append(resetDesktopColorsBtn); body.append(resetDesktopColorsRow);
  field('lineHeight', '行间距', 'range', undefined, 1.2, 2.8, .05); field('sentenceGap', '句间距', 'range', undefined, 8, 100, 1); field('padding', '面板边距', 'range', undefined, 8, 100, 1);
  field('fadeEdges', '上下边缘渐隐', 'checkbox'); field('depthBlur', '非当前行景深虚化', 'checkbox'); field('wordLift', '逐字上浮动画', 'checkbox'); field('activeScale', '高亮行放大', 'range', undefined, 1, 1.2, .005); field('activeWeight', '高亮行字重', 'range', undefined, 400, 900, 50); field('fontWeight', '歌词基础字重', 'range', undefined, 300, 900, 50);
  section('背景与专辑氛围'); field('panelBackgroundMode', '小面板背景模式', 'select', [['host_theme', '跟随 foobar2000 主题配色'], ['cover', '深色专辑流光'], ['cover_blur', '专辑封面模糊'], ['solid', '纯色']]);
  field('backgroundMode', '全屏背景模式', 'select', [['cover', '深色专辑流光'], ['cover_blur', '专辑封面模糊'], ['solid', '纯色']]);
  field('backgroundMix', '背景压暗浓度 / 亮度控制', 'range', undefined, 0, 1, .01); field('backgroundBlur', '封面背景模糊程度', 'range', undefined, 0, 100, 1);
  field('backgroundClamp', '背景明度上限', 'range', undefined, .06, .16, .01); field('meshSpeed', '流光周期（秒）', 'range', undefined, 16, 80, 1);
  section('注音与歌词'); field('syntheticSweep', '普通 LRC 自动拟真扫光', 'checkbox'); field('scrollEffect', '滚动动效', 'select', [['cubic', '舒缓阻尼'], ['spring', '柔和弹性']]);
  const modes: [string, string][] = [['romaji_all', '全标罗马音'], ['furigana_kanji', '仅汉字标平假名'], ['off', '关闭注音']];
  field('panelReadingMode', '小面板注音', 'select', modes); field('fullscreenReadingMode', '全屏注音', 'select', modes);
  field('desktopReadingMode', '桌面歌词注音', 'select', modes); field('floatingReadingMode', '悬浮歌词注音', 'select', modes);
  field('romajiSource', '罗马音来源', 'select', [['local_engine', '本地引擎生成'], ['source_romaji', '源自带罗马音']]);
  section('新歌信息检测与预览'); field('autoCompleteMissingInfo', '新歌自动检测缺失信息', 'checkbox');
  field('autoCompleteArtist', '补充缺失歌手', 'checkbox'); field('autoCompleteAlbum', '补充缺失专辑', 'checkbox');
  field('autoCompleteCover', '查找高清封面', 'checkbox'); field('autoCompleteLyrics', '查找缺失歌词', 'checkbox');
  const metadataHint = document.createElement('p'); metadataHint.className = 'muted';
  metadataHint.textContent = '高置信候选自动补全前会创建快照；中低置信候选需勾选字段确认，只补空白标签。'; body.append(metadataHint);
  const sourceNames: Record<string, string> = { netease: '网易云音乐', qqmusic: 'QQ 音乐', kugou: '酷狗音乐', lrclib: 'LRCLIB' };
  section('在线音源 · 从上到下优先');
  settings.sourcePriority.forEach((key, i) => {
    const row = document.createElement('div'); row.className = 'setting-row';
    const label = document.createElement('label'); label.textContent = sourceNames[key];
    const input = document.createElement('input'); input.type = 'checkbox'; input.checked = settings.sources[key as keyof typeof settings.sources];
    input.setAttribute('aria-label', `启用${sourceNames[key]}`); input.onchange = () => changeSettings({ sources: { ...settings.sources, [key]: input.checked } });
    const up = document.createElement('button'); up.textContent = '上移'; up.disabled = i === 0; up.className = 'subtle';
    up.onclick = () => { const p = [...settings.sourcePriority]; [p[i - 1], p[i]] = [p[i], p[i - 1]]; changeSettings({ sourcePriority: p }); buildSettings(); };
    label.prepend(input); row.append(label, up); body.append(row);
  });
  field('fallbackTemplate', '无歌词时显示', 'textarea'); const hint = document.createElement('p'); hint.className = 'muted'; hint.textContent = '可用占位符：{title} 歌名、{artist} 艺术家、{album} 专辑'; body.append(hint);
}
applySettings(); if (getViewMode() === 'settings') buildSettings();
else if (readingModeForView(settings, getViewMode()) !== 'off') prewarmReading('view_startup');
diagnostic('page_ready', { origin: location.origin }); send('ready');
// The host posts its sentinel after initial state hydration. One MessageChannel
// task lets that message batch settle without a throttled timer or rAF.
function flushFirstPaint(): void {
  if (!firstPaintSentinelObserved) {
    firstPaintSentinelObserved = true;
    diagnostic('first_paint_flush_received', { elapsedMs: performance.now(), documentHidden: document.hidden, firstPaintReady });
  }
  queueFirstPaint('host_sentinel');
}
function queueFirstPaint(trigger: 'host_sentinel' | 'bounded_fallback'): void {
  if (firstPaintReady) return;
  if (firstPaintFlushPending) {
    if (trigger === 'host_sentinel') firstPaintFlushTrigger = trigger;
    return;
  }
  firstPaintFlushTrigger = trigger;
  firstPaintFlushPending = true;
  const queuedAt = performance.now();
  diagnostic('first_paint_flush_queued', { elapsedMs: queuedAt, trigger, documentHidden: document.hidden, firstPaintReady });
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    diagnostic('first_paint_flush_dispatched', { elapsedMs: performance.now(), queueDelayMs: performance.now() - queuedAt,
      trigger: firstPaintFlushTrigger, documentHidden: document.hidden, firstPaintReady });
    channel.port1.close(); channel.port2.close(); firstPaintFlushPending = false;
    firstPaint(firstPaintFlushTrigger);
  };
  channel.port2.postMessage(null);
}
// Every entry point uses the same style/layout flush and single-shot gate.
// Native/JS timers and double-rAF remain recovery paths if no sentinel arrives.
function firstPaint(trigger: 'animation_frame' | 'bounded_fallback' | 'host_fallback' | 'local_lyrics' | 'host_sentinel'): void {
  if (firstPaintReady) return;
  void document.documentElement.getBoundingClientRect();
  void getComputedStyle(app).backgroundColor;
  const bounds = app.getBoundingClientRect();
  firstPaintReady = true;
  diagnostic('first_paint_ready', { trigger, workerStarted: engine.workerStarted, dictionaryReady: engine.dictionaryReady,
    fontsRequested, lineCount: parsedLines.length, layoutWidth: bounds.width, layoutHeight: bounds.height });
  send('first_paint_ready');
  if (getViewMode() === 'panel') dictionaryWarmupTimer = setTimeout(() => prewarmReading('after_first_paint'), 425);
}
requestAnimationFrame(() => requestAnimationFrame(() => { if (!firstPaintFlushPending) firstPaint('animation_frame'); }));
setTimeout(() => { if (!hostOwnsFirstPaintFallback) queueFirstPaint('bounded_fallback'); }, 120);
