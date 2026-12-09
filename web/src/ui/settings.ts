import type { ReadingMode, RomajiSource } from '../engine/types';
import type { ViewMode } from '../bridge/protocol';

export interface PanelSettings {
  fontFamily: string; panelFontSize: number; fullscreenFontSize: number; fullscreenAnchorY: number; rubyRatio: number;
  highlightColor: string; normalColor: string; playedColor: string; backgroundColor: string;
  desktopAdaptiveHighlight: boolean; desktopAdaptiveStroke: boolean; desktopAdaptiveTranslation: boolean;
  desktopHighlightColor: string; desktopNormalColor: string; desktopStrokeColor: string; desktopTranslationColor: string;
  lineHeight: number; sentenceGap: number; padding: number; fadeEdges: boolean;
  activeScale: number; activeWeight: number; fontWeight: number; backgroundMode: 'solid' | 'cover' | 'cover_blur';
  panelBackgroundMode: 'host_theme' | 'solid' | 'cover' | 'cover_blur';
  backgroundMix: number; backgroundBlur: number; scrollEffect: 'cubic' | 'spring';
  panelReadingMode: ReadingMode; fullscreenReadingMode: ReadingMode;
  desktopReadingMode: ReadingMode; floatingReadingMode: ReadingMode; romajiSource: RomajiSource;
  sources: { netease: boolean; qqmusic: boolean; kugou: boolean; lrclib: boolean };
  sourcePriority: string[]; fallbackTemplate: string;
  showAlbumCover: boolean; adaptiveHighlight: boolean; syntheticSweep: boolean; depthBlur: boolean; wordLift: boolean;
  meshSpeed: number; backgroundClamp: number;
  compactControls: boolean;
  panelSpectrumEnabled: boolean;
  autoCompleteMissingInfo: boolean;
  autoCompleteArtist: boolean; autoCompleteAlbum: boolean; autoCompleteCover: boolean; autoCompleteLyrics: boolean;
}
export const defaults: PanelSettings = {
  fontFamily: '"Yu Gothic UI", "Microsoft YaHei UI", sans-serif', panelFontSize: 18, fullscreenFontSize: 36, fullscreenAnchorY: 50, rubyRatio: .43,
  highlightColor: '#c6f4e6', normalColor: '#b1b9c7', playedColor: '#7b8598', backgroundColor: '#101722',
  desktopAdaptiveHighlight: true, desktopAdaptiveStroke: true, desktopAdaptiveTranslation: true,
  desktopHighlightColor: '#7cf7d4', desktopNormalColor: '#ffffff', desktopStrokeColor: '#102033', desktopTranslationColor: '#f1f6fc',
  lineHeight: 1.8, sentenceGap: 34, padding: 30, fadeEdges: true, activeScale: 1.055, activeWeight: 650, fontWeight: 400,
  backgroundMode: 'cover', panelBackgroundMode: 'host_theme', backgroundMix: .72, backgroundBlur: 44, scrollEffect: 'cubic',
  panelReadingMode: 'off', fullscreenReadingMode: 'romaji_all', desktopReadingMode: 'romaji_all', floatingReadingMode: 'romaji_all', romajiSource: 'local_engine', sources: { netease: true, qqmusic: true, kugou: true, lrclib: true },
  sourcePriority: ['netease', 'qqmusic', 'kugou', 'lrclib'], fallbackTemplate: '{title}\n{artist}\n{album}',
  showAlbumCover: false, adaptiveHighlight: true, syntheticSweep: true, depthBlur: true, wordLift: true,
  meshSpeed: 28, backgroundClamp: .16,
  compactControls: false,
  panelSpectrumEnabled: true,
  autoCompleteMissingInfo: true,
  autoCompleteArtist: true, autoCompleteAlbum: true, autoCompleteCover: true, autoCompleteLyrics: true,
};
const limits: Partial<Record<keyof PanelSettings, [number, number]>> = {
  panelFontSize: [12, 48], fullscreenFontSize: [12, 72], fullscreenAnchorY: [20, 70], rubyRatio: [.2, .8], lineHeight: [1.2, 2.8], sentenceGap: [8, 100], padding: [8, 100],
  activeScale: [1, 1.2], activeWeight: [400, 900], fontWeight: [300, 900], backgroundMix: [0, 1], backgroundBlur: [0, 100],
  meshSpeed: [16, 80], backgroundClamp: [.06, .16],
};
export function normalizeSettings(input: unknown): PanelSettings {
  const out = { ...defaults, sources: { ...defaults.sources }, sourcePriority: [...defaults.sourcePriority] };
  if (!input || typeof input !== 'object') return out;
  const obj = input as Record<string, unknown>;
  // Old cover was also the shipped default. Adopt the requested host-theme
  // default; keep an explicit legacy solid choice and all new per-panel choices.
  if (!('panelBackgroundMode' in obj) && obj.backgroundMode === 'solid') out.panelBackgroundMode = 'solid';
  // A previous shared font size belongs to the embedded panel only. The new
  // fullscreen setting gets its own default, including on existing installs.
  if (!('panelFontSize' in obj) && typeof obj.fontSize === 'number' && Number.isFinite(obj.fontSize) && obj.fontSize !== 30) out.panelFontSize = Math.max(12, Math.min(48, obj.fontSize));
  for (const [key, range] of Object.entries(limits)) {
    const n = obj[key];
    if (typeof n === 'number' && Number.isFinite(n)) (out as unknown as Record<string, unknown>)[key] = Math.max(range[0], Math.min(range[1], n));
  }
  for (const key of ['highlightColor', 'normalColor', 'playedColor', 'backgroundColor', 'desktopHighlightColor', 'desktopNormalColor', 'desktopStrokeColor', 'desktopTranslationColor'] as const)
    if (typeof obj[key] === 'string' && /^#[0-9a-f]{6}$/i.test(obj[key])) out[key] = obj[key];
  if (typeof obj.fontFamily === 'string' && obj.fontFamily.length <= 200) out.fontFamily = obj.fontFamily;
  if (typeof obj.fallbackTemplate === 'string') out.fallbackTemplate = obj.fallbackTemplate.slice(0, 1000);
  for (const key of ['fadeEdges', 'showAlbumCover', 'adaptiveHighlight', 'desktopAdaptiveHighlight', 'desktopAdaptiveStroke', 'desktopAdaptiveTranslation', 'syntheticSweep', 'depthBlur', 'wordLift', 'compactControls', 'panelSpectrumEnabled', 'autoCompleteMissingInfo', 'autoCompleteArtist', 'autoCompleteAlbum', 'autoCompleteCover', 'autoCompleteLyrics'] as const)
    if (typeof obj[key] === 'boolean') out[key] = obj[key];
  for (const [key, choices] of Object.entries({ backgroundMode: ['solid', 'cover', 'cover_blur'], panelBackgroundMode: ['host_theme', 'solid', 'cover', 'cover_blur'], scrollEffect: ['cubic', 'spring'], panelReadingMode: ['romaji_all', 'furigana_kanji', 'off'], fullscreenReadingMode: ['romaji_all', 'furigana_kanji', 'off'], desktopReadingMode: ['romaji_all', 'furigana_kanji', 'off'], floatingReadingMode: ['romaji_all', 'furigana_kanji', 'off'], romajiSource: ['local_engine', 'source_romaji'] }))
    if (choices.includes(String(obj[key]))) (out as unknown as Record<string, unknown>)[key] = obj[key];
  if (['romaji_all', 'furigana_kanji', 'off'].includes(String(obj.readingMode))) {
    if (!('desktopReadingMode' in obj)) out.desktopReadingMode = obj.readingMode as ReadingMode;
    if (!('floatingReadingMode' in obj)) out.floatingReadingMode = obj.readingMode as ReadingMode;
  }
  if (obj.sources && typeof obj.sources === 'object') for (const key of ['netease', 'qqmusic', 'kugou', 'lrclib'] as const) {
    const value = (obj.sources as Record<string, unknown>)[key]; if (typeof value === 'boolean') out.sources[key] = value;
  }
  if (Array.isArray(obj.sourcePriority)) {
    const p = [...new Set(obj.sourcePriority.filter((s): s is string => typeof s === 'string' && ['netease', 'qqmusic', 'kugou', 'lrclib'].includes(s)))];
    out.sourcePriority = [...p, ...defaults.sourcePriority.filter(s => !p.includes(s))];
  }
  return out;
}
export function readingModeKey(view: ViewMode): 'panelReadingMode' | 'fullscreenReadingMode' | 'desktopReadingMode' | 'floatingReadingMode' {
  return view === 'fullscreen' ? 'fullscreenReadingMode' : view === 'desktop' ? 'desktopReadingMode' : view === 'floating' ? 'floatingReadingMode' : 'panelReadingMode';
}
export function readingModeForView(settings: PanelSettings, view: ViewMode): ReadingMode { return settings[readingModeKey(view)]; }
export function fontSizeForView(settings: PanelSettings, view: ViewMode): number { return view === 'fullscreen' ? settings.fullscreenFontSize : settings.panelFontSize; }
export function backgroundModeForView(settings: PanelSettings, view: ViewMode): 'host_theme' | 'solid' | 'cover' | 'cover_blur' { return view === 'panel' ? settings.panelBackgroundMode : settings.backgroundMode; }
export function panelSpectrumVisible(enabled: boolean, view: ViewMode): boolean { return enabled && view === 'panel'; }
export function wordLiftVisible(enabled: boolean, reducedMotion: boolean): boolean { return enabled && !reducedMotion; }
/** Keep a manually entered family name a single CSS family, preserving Unicode. */
export function fontFamilyCss(value: string): string {
  if (value === defaults.fontFamily) return value;
  const name = value.trim();
  return name ? `${JSON.stringify(name)}, ${defaults.fontFamily}` : defaults.fontFamily;
}
export function fallbackText(template: string, track: { title: string; artist: string; album: string }): string {
  return template.replace(/\{(title|artist|album)\}/g, (_, key: keyof typeof track) => track[key]).trim();
}
