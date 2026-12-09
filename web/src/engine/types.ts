export type LyricSource = 'embedded' | 'local_file' | 'cache' | 'netease' | 'qqmusic' | 'kugou' | 'lrclib';
export type ReadingMode = 'romaji_all' | 'furigana_kanji' | 'off';
export type RomajiSource = 'local_engine' | 'source_romaji';
/** Character ranges use UTF-16 offsets, just like String.slice and DOM text ranges. */
export interface CharTimeSpan { charStart: number; charEnd: number; startMs: number; endMs: number }
export interface LyricLine {
  index: number; startMs: number; endMs: number; text: string;
  translation?: string; sourceRomaji?: string; sourceRomajiSpans?: CharTimeSpan[];
  charSpans?: CharTimeSpan[];
}
export interface LyricDocument {
  format: 'word_synced' | 'line_synced' | 'unsynced'; source: LyricSource;
  offsetMs: number; hasSourceRomaji: boolean; lines: LyricLine[];
  /** Offset from the lyric source itself; offsetMs is baseOffsetMs + the persisted user adjustment. */
  baseOffsetMs?: number;
}
export interface RubyCluster {
  surface: string; ruby: string; charStart: number; charEnd: number;
  startMs: number; endMs: number; subSpans: CharTimeSpan[];
  /** Original word timing, estimated Mora timing, or a smooth whole-line fallback. */
  timing?: 'word' | 'mora' | 'line';
}
export interface RenderLine extends LyricLine { clusters: RubyCluster[] }
export interface Token { surface_form: string; reading?: string; pronunciation?: string; pos?: string; word_position?: number }
export interface PronunciationOverrides { global?: Record<string, string>; tracks?: Record<string, Record<string, string>> }
export interface ReadingOptions {
  mode?: ReadingMode; romajiSource?: RomajiSource; trackKey?: string;
  overrides?: PronunciationOverrides; japaneseDocument?: boolean; macrons?: boolean;
  syntheticSweep?: boolean;
}
export interface WorkerRequest extends ReadingOptions { id: number; document: LyricDocument; prewarm?: boolean }
export interface WorkerResult { id: number; lines: RenderLine[]; fallback?: boolean; error?: string; dictionaryReady?: boolean }
