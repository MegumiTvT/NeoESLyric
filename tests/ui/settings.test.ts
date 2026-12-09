import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaults, normalizeSettings, fallbackText, readingModeForView, readingModeKey, fontSizeForView, fontFamilyCss, backgroundModeForView, panelSpectrumVisible, wordLiftVisible } from '../../web/src/ui/settings';
import { albumIdleOffset } from '../../web/src/ui/fullscreen-layout';
import { belongsToTrack, shouldForwardPrintableKey, lyricSource } from '../../web/src/bridge/protocol';
test('持久化设置读取时保留完整默认值并约束损坏输入', () => {
  const s = normalizeSettings({ panelFontSize: 999, backgroundBlur: NaN, rubyRatio: -.4, backgroundMix: 5, highlightColor: 'url(https://invalid)', panelReadingMode: 'bad', sources: { netease: false }, sourcePriority: ['qqmusic', 'qqmusic', 'invalid'] });
  assert.equal(s.panelFontSize, 48); assert.equal(s.backgroundBlur, defaults.backgroundBlur); assert.equal(s.rubyRatio, .2);
  assert.equal(s.backgroundMix, 1); assert.equal(s.highlightColor, defaults.highlightColor); assert.equal(s.panelReadingMode, 'off');
  assert.deepEqual(s.sources, { netease: false, qqmusic: true, kugou: true, lrclib: true });
  assert.deepEqual(s.sourcePriority, ['qqmusic', 'netease', 'kugou', 'lrclib']);
});
test('每份设置与默认值独立，不污染其它面板', () => {
  const a = normalizeSettings(null); a.sources.netease = false; a.sourcePriority.reverse();
  assert.equal(normalizeSettings(null).sources.netease, true);
  assert.deepEqual(normalizeSettings(null).sourcePriority, ['netease', 'qqmusic', 'kugou', 'lrclib']);
});
test('旧版设置平滑补齐酷狗来源与优先级，保留已有开关和顺序', () => {
  const migrated = normalizeSettings({ sources: { netease: false, qqmusic: true, lrclib: false }, sourcePriority: ['lrclib', 'netease'] });
  assert.deepEqual(migrated.sources, { netease: false, qqmusic: true, kugou: true, lrclib: false });
  assert.deepEqual(migrated.sourcePriority, ['lrclib', 'netease', 'qqmusic', 'kugou']);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(migrated))), migrated);
});
test('Polish-2默认隐藏面板封面，保留自适应高亮、Mora扫光和景深及已有开关', () => {
  const initial = normalizeSettings({ fontSize: 24 });
  assert.equal(initial.showAlbumCover, false);
  assert.equal(normalizeSettings({ showAlbumCover: true }).showAlbumCover, true);
  for (const key of ['adaptiveHighlight', 'syntheticSweep', 'depthBlur'] as const) assert.equal(initial[key], true, key);
  assert.equal(initial.meshSpeed, 28);
  assert.equal(initial.backgroundClamp, .16);
  const saved = normalizeSettings({ showAlbumCover: false, adaptiveHighlight: false, syntheticSweep: false, depthBlur: false, meshSpeed: 37, backgroundClamp: .09 });
  for (const key of ['showAlbumCover', 'adaptiveHighlight', 'syntheticSweep', 'depthBlur'] as const) assert.equal(saved[key], false, key);
  assert.equal(saved.meshSpeed, 37);
  assert.equal(saved.backgroundClamp, .09);
});
test('阶段1B损坏开关与非有限流光参数回落，背景明度硬上限与速度范围保持有效', () => {
  const invalid = normalizeSettings({ showAlbumCover: 'false', adaptiveHighlight: 0, syntheticSweep: null, depthBlur: {}, meshSpeed: Infinity, backgroundClamp: NaN });
  assert.equal(invalid.showAlbumCover, false);
  for (const key of ['adaptiveHighlight', 'syntheticSweep', 'depthBlur'] as const) assert.equal(invalid[key], true, key);
  assert.equal(invalid.meshSpeed, 28); assert.equal(invalid.backgroundClamp, .16);
  assert.equal(normalizeSettings({ backgroundClamp: 1, meshSpeed: 999 }).backgroundClamp, .16);
  assert.equal(normalizeSettings({ backgroundClamp: -.1, meshSpeed: -1 }).backgroundClamp, .06);
  assert.equal(normalizeSettings({ meshSpeed: 999 }).meshSpeed, 80);
  assert.equal(normalizeSettings({ meshSpeed: -1 }).meshSpeed, 16);
});
test('后备模板以单次替换保留曲目中的字面占位文本', () => {
  assert.equal(fallbackText('{title}\n{artist}\n{album}', { title: '歌名 {artist}', artist: '作者', album: '' }), '歌名 {artist}\n作者');
});
test('切歌后丢弃旧异步歌词和搜词结果', () => {
  assert.equal(belongsToTrack({ type: 'lyrics', trackId: 'previous' }, 'current'), false);
  assert.equal(belongsToTrack({ type: 'candidates', trackId: 'current' }, 'current'), true);
  assert.equal(belongsToTrack({ type: 'settings' }, 'current'), true);
});
test('普通可打印键透传，编辑状态与修饰键及特殊按键交由原路径处理', () => {
  const event = { key: ' ', ctrlKey: false, altKey: false, metaKey: false, isComposing: false };
  assert.equal(shouldForwardPrintableKey(event, false), true);
  assert.equal(shouldForwardPrintableKey({ ...event, key: 'a' }, false), true);
  assert.equal(shouldForwardPrintableKey(event, true), false);
  assert.equal(shouldForwardPrintableKey({ ...event, key: 'a', ctrlKey: true }, false), false);
  assert.equal(shouldForwardPrintableKey({ ...event, altKey: true }, false), false);
  assert.equal(shouldForwardPrintableKey({ ...event, metaKey: true }, false), false);
  assert.equal(shouldForwardPrintableKey({ ...event, isComposing: true }, false), false);
  for (const key of ['Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'Enter', 'F1']) assert.equal(shouldForwardPrintableKey({ ...event, key }, false), false);
});
test('仅接受已知歌词来源，缓存来源可覆盖文档内旧来源', () => {
  assert.equal(lyricSource('cache'), 'cache'); assert.equal(lyricSource('netease'), 'netease'); assert.equal(lyricSource('kugou'), 'kugou');
  assert.equal(lyricSource('unexpected'), undefined); assert.equal(lyricSource(null), undefined);
});
test('Polish面板与全屏默认独立字号和注音，overlay保持开启', () => {
  const s = normalizeSettings({});
  assert.equal(fontSizeForView(s, 'panel'), 18); assert.equal(fontSizeForView(s, 'fullscreen'), 36);
  assert.equal(readingModeForView(s, 'panel'), 'off'); assert.equal(readingModeForView(s, 'fullscreen'), 'romaji_all');
  assert.equal(readingModeForView(s, 'desktop'), 'romaji_all'); assert.equal(readingModeForView(s, 'floating'), 'romaji_all');
  assert.equal(readingModeKey('fullscreen'), 'fullscreenReadingMode');
});
test('Polish 3C歌词基础字重默认值、边界约束、持久化与CSS变量', () => {
  assert.equal(defaults.fontWeight, 400);
  assert.equal(normalizeSettings({ fontWeight: 300 }).fontWeight, 300);
  assert.equal(normalizeSettings({ fontWeight: 900 }).fontWeight, 900);
  assert.equal(normalizeSettings({ fontWeight: 100 }).fontWeight, 300);
  assert.equal(normalizeSettings({ fontWeight: 1200 }).fontWeight, 900);
  assert.equal(normalizeSettings({ fontWeight: '650' }).fontWeight, 400);
  const persisted = normalizeSettings(JSON.parse(JSON.stringify({ ...defaults, fontWeight: 550 })));
  assert.equal(persisted.fontWeight, 550);
  const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');
  const main = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
  assert.match(css, /\.lyrics\{[^}]*font-weight:var\(--font-weight\)/);
  assert.match(css, /\.lyric-line\{[^}]*font-weight:inherit/);
  assert.match(css, /\.lyric-line\.active\{[^}]*font-weight:var\(--active-weight\)/);
  assert.match(main, /field\('fontWeight', '歌词基础字重', 'range', undefined, 300, 900, 50\)/);
});
test('Polish 3C菜单、搜词、设备浮层和提示共用液态玻璃表面', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');
  assert.match(css, /\.context-menu\.glass,\.search-dialog\.glass,\.audio-outputs\.glass,\.toast\s*\{[^}]*linear-gradient\([^}]*rgba\([^)]*\.72/);
  assert.match(css, /\.context-menu\.glass,\.search-dialog\.glass,\.audio-outputs\.glass,\.toast\s*\{[^}]*border:1px solid rgba\(255,255,255,\.22\)/);
  assert.match(css, /backdrop-filter:blur\(28px\) saturate\(180%\)/);
  assert.match(css, /inset 0 1px 0 rgba\(255,255,255,\.32\)/);
  assert.match(css, /\.context-menu>button:hover\{background:#ffffff0d\}/);
  assert.match(css, /#app\.is-settings>#settings>header:active\{cursor:default\}/);
});
test('Polish两个字号均允许12px且独立持久化并应用各自上限', () => {
  const small = normalizeSettings({ panelFontSize: 12, fullscreenFontSize: 12, panelReadingMode: 'furigana_kanji', fullscreenReadingMode: 'off', desktopReadingMode: 'off' });
  assert.equal(small.panelFontSize, 12); assert.equal(small.fullscreenFontSize, 12);
  assert.equal(small.panelReadingMode, 'furigana_kanji'); assert.equal(small.fullscreenReadingMode, 'off'); assert.equal(small.floatingReadingMode, 'romaji_all');
  const large = normalizeSettings({ panelFontSize: 90, fullscreenFontSize: 90 });
  assert.equal(large.panelFontSize, 48); assert.equal(large.fullscreenFontSize, 72);
  const invalid = normalizeSettings({ panelFontSize: -1, fullscreenFontSize: Infinity });
  assert.equal(invalid.panelFontSize, 12); assert.equal(invalid.fullscreenFontSize, 36);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(small))), small);
});
test('Polish旧共享配置迁移保留小面板字号，注音仍采用新视图独立默认', () => {
  const migrated = normalizeSettings({ fontSize: 30, readingMode: 'romaji_all' });
  assert.equal(migrated.panelFontSize, 18); assert.equal(migrated.fullscreenFontSize, 36);
  assert.equal(migrated.panelReadingMode, 'off'); assert.equal(migrated.fullscreenReadingMode, 'romaji_all');
  assert.equal(normalizeSettings({ fontSize: 40, panelFontSize: 14 }).panelFontSize, 14);
  assert.equal(normalizeSettings({ fontSize: 24 }).panelFontSize, 24);
});
test('Polish本机字体持久化、安全引用与一键默认值', () => {
  assert.equal(normalizeSettings({ fontFamily: '思源宋体 CN' }).fontFamily, '思源宋体 CN');
  assert.equal(fontFamilyCss('思源宋体 CN'), `"思源宋体 CN", ${defaults.fontFamily}`);
  assert.equal(fontFamilyCss(''), defaults.fontFamily); assert.equal(fontFamilyCss(defaults.fontFamily), defaults.fontFamily);
  assert.equal(fontFamilyCss('a";color:red'), `"a\\";color:red", ${defaults.fontFamily}`);
});
test('Polish淡隐位移等于播控高度与间隔的一半，使封面信息组居中且无布局改写', () => {
  assert.equal(albumIdleOffset(180, 20), 100);
  assert.equal(albumIdleOffset(0, 0), 0); assert.equal(albumIdleOffset(-10, -5), 0);
  const viewportCenter = 500, presentationHeight = 500, controlsHeight = 180, gap = 20;
  const initialTop = viewportCenter - (presentationHeight + controlsHeight + gap) / 2;
  assert.equal(initialTop + albumIdleOffset(controlsHeight, gap) + presentationHeight / 2, viewportCenter);
});
test('Polish-2面板默认跟随宿主，全屏保留独立深色流光，旧solid及手动选择可往返持久化', () => {
  const initial = normalizeSettings({});
  assert.equal(initial.panelBackgroundMode, 'host_theme');
  assert.equal(backgroundModeForView(initial, 'panel'), 'host_theme');
  assert.equal(backgroundModeForView(initial, 'fullscreen'), 'cover');
  assert.equal(normalizeSettings({ backgroundMode: 'cover' }).panelBackgroundMode, 'host_theme');
  assert.equal(normalizeSettings({ backgroundMode: 'solid' }).panelBackgroundMode, 'solid');
  assert.equal(normalizeSettings({ panelBackgroundMode: 'invalid' }).panelBackgroundMode, 'host_theme');
  for (const panelBackgroundMode of ['host_theme', 'cover', 'solid'] as const) {
    const saved = normalizeSettings({ panelBackgroundMode, backgroundMode: 'cover' });
    assert.equal(backgroundModeForView(saved, 'panel'), panelBackgroundMode);
    assert.equal(backgroundModeForView(saved, 'fullscreen'), 'cover');
    assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(saved))), saved);
  }
});
test('Polish-2所有ruby词块和rt显式居中，覆盖全屏行级左对齐继承', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');
  assert.match(css, /\.cluster,\.cluster rt\s*\{[^}]*ruby-align:\s*center;[^}]*text-align:\s*center/);
});
test('频谱开关默认开启、严格读取布尔值并随设置 JSON 往返持久化', () => {
  assert.equal(defaults.panelSpectrumEnabled, true);
  assert.equal(normalizeSettings({ panelSpectrumEnabled: false }).panelSpectrumEnabled, false);
  assert.equal(normalizeSettings({ panelSpectrumEnabled: 'false' }).panelSpectrumEnabled, true);
  const persisted = normalizeSettings(JSON.parse(JSON.stringify({ ...defaults, panelSpectrumEnabled: false })));
  assert.equal(persisted.panelSpectrumEnabled, false);
});
test('底部频谱仅在启用的小面板视图显示', () => {
  assert.equal(panelSpectrumVisible(true, 'panel'), true);
  for (const mode of ['fullscreen', 'desktop', 'floating'] as const) assert.equal(panelSpectrumVisible(true, mode), false, mode);
  assert.equal(panelSpectrumVisible(false, 'panel'), false);
});
test('Polish 3A模糊封面模式在小面板与全屏各自持久化，压暗与模糊参数安全约束', () => {
  const initial = normalizeSettings({});
  assert.equal(initial.backgroundMix, .72);
  assert.equal(backgroundModeForView(initial, 'fullscreen'), 'cover');
  assert.equal(backgroundModeForView(initial, 'panel'), 'host_theme');
  const selected = normalizeSettings({ backgroundMode: 'cover_blur', panelBackgroundMode: 'cover_blur', backgroundMix: 1, backgroundBlur: 100 });
  assert.equal(backgroundModeForView(selected, 'fullscreen'), 'cover_blur');
  assert.equal(backgroundModeForView(selected, 'panel'), 'cover_blur');
  assert.equal(selected.backgroundMix, 1); assert.equal(selected.backgroundBlur, 100);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(selected))), selected);
  assert.equal(normalizeSettings({ backgroundMode: 'unknown' }).backgroundMode, defaults.backgroundMode);
  assert.equal(normalizeSettings({ panelBackgroundMode: 'unknown' }).panelBackgroundMode, defaults.panelBackgroundMode);
});
test('Polish 3A逐字上浮默认开启、严格布尔持久化并服从减少动态效果', () => {
  assert.equal(defaults.wordLift, true);
  assert.equal(normalizeSettings({ wordLift: false }).wordLift, false);
  assert.equal(normalizeSettings({ wordLift: 'false' }).wordLift, true);
  assert.equal(wordLiftVisible(true, false), true);
  assert.equal(wordLiftVisible(false, false), false);
  assert.equal(wordLiftVisible(true, true), false);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify({ ...defaults, wordLift: false }))).wordLift, false);
});
test('Polish 3A全屏排版与景深/淡隐/罗马音行首样式消费设置值', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');
  assert.match(css, /#app\.is-fullscreen \.lyrics\{padding-inline:var\(--panel-padding\)/);
  assert.doesNotMatch(css, /\.is-fullscreen \.lyrics\{[^}]*--sentence-gap:/);
  assert.match(css, /\.is-fullscreen \.translation\{[^}]*line-height:var\(--line-height\)/);
  assert.match(css, /\.cluster:first-child\{margin-inline-start:0\}/);
  assert.match(css, /\.is-fullscreen \.original>\.cluster:first-child\{ruby-align:center;text-align:center;align-items:stretch;margin-inline-start:0\}/);
  assert.match(css, /\.lyric-line\{filter:blur\(1\.8px\)\}/);
  assert.match(css, /\.is-fullscreen \.scrim\{background:transparent;backdrop-filter:none/);
  assert.match(css, /\.no-fade \.viewport\{mask-image:none\}/);
  assert.match(css, /prefers-reduced-motion:reduce\).*\.active \.cluster\{transform:none!important/);
});
test('新歌缺失信息检测默认开启总开关与分项策略，严格布尔验证并支持持久化往返', () => {
  const initial = normalizeSettings({});
  assert.equal(initial.autoCompleteMissingInfo, true);
  for (const key of ['autoCompleteArtist', 'autoCompleteAlbum', 'autoCompleteCover', 'autoCompleteLyrics'] as const)
    assert.equal(initial[key], true, key);

  const chosen = normalizeSettings({ autoCompleteMissingInfo: false, autoCompleteArtist: false,
    autoCompleteAlbum: true, autoCompleteCover: false, autoCompleteLyrics: true });
  assert.equal(chosen.autoCompleteMissingInfo, false);
  assert.equal(chosen.autoCompleteArtist, false); assert.equal(chosen.autoCompleteAlbum, true);
  assert.equal(chosen.autoCompleteCover, false); assert.equal(chosen.autoCompleteLyrics, true);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(chosen))), chosen);

  const malformed = normalizeSettings({ autoCompleteMissingInfo: 'false', autoCompleteArtist: 0,
    autoCompleteAlbum: null, autoCompleteCover: {}, autoCompleteLyrics: 'true' });
  assert.equal(malformed.autoCompleteMissingInfo, true);
  for (const key of ['autoCompleteArtist', 'autoCompleteAlbum', 'autoCompleteCover', 'autoCompleteLyrics'] as const)
    assert.equal(malformed[key], true, key);
});
