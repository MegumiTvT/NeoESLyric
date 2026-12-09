import { kanaToRomaji, splitFurigana, splitRomaji, tokenRomaji, toHiragana } from './romaji';
import { shouldSkipJapaneseReading } from './language-guard';
import type { CharTimeSpan, LyricLine, ReadingOptions, RubyCluster, Token } from './types';

const segmenter = new Intl.Segmenter('ja', {granularity: 'grapheme'});
const hasJapanese = (text: string) => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
// IPADic splits this common compound into 町 + 角 (カク). Keep its lexical
// reading together for both ruby and Mora timing; explicit user readings win.
const lexicalReadings: Record<string, string> = {'町角': 'まちかど'};
const readingsFor = (options: ReadingOptions): Record<string, string> => ({...lexicalReadings, ...options.overrides?.global, ...options.overrides?.tracks?.[options.trackKey ?? '']});

/** Split original multi-character timing chunks at Unicode grapheme boundaries. */
export function characterTimeline(line: LyricLine): CharTimeSpan[] {
  const result: CharTimeSpan[] = [];
  for (const span of line.charSpans ?? []) {
    const from = Math.max(0, span.charStart), to = Math.min(line.text.length, span.charEnd);
    if (to <= from) continue;
    const chars = [...segmenter.segment(line.text.slice(from, to))];
    chars.forEach((part, i) => result.push({
      charStart: from + part.index, charEnd: from + part.index + part.segment.length,
      startMs: span.startMs + Math.max(0, span.endMs - span.startMs) * i / chars.length,
      endMs: span.startMs + Math.max(0, span.endMs - span.startMs) * (i + 1) / chars.length
    }));
  }
  return result.sort((a, b) => a.charStart - b.charStart);
}

/** Shared progress for rt and rb. Gaps hold the completed character fraction. */
export function clusterProgress(cluster: RubyCluster, timeMs: number): number {
  const spans = cluster.subSpans;
  if (!Number.isFinite(timeMs)) return 0;
  if (!spans.length) {
    if (timeMs < cluster.startMs) return 0;
    if (timeMs >= cluster.endMs) return 1;
    return Math.min(1, Math.max(0, (timeMs - cluster.startMs) / Math.max(1, cluster.endMs - cluster.startMs)));
  }
  let done = 0;
  for (const span of spans) {
    if (timeMs >= span.endMs) { done++; continue; }
    if (timeMs <= span.startMs) break;
    done += Math.min(1, Math.max(0, (timeMs - span.startMs) / Math.max(1, span.endMs - span.startMs))); break;
  }
  return Math.min(1, Math.max(0, done / spans.length));
}

interface Piece { start: number; end: number; token: Token; reading?: string }
function reconcile(text: string, tokens: Token[], overrides: Record<string, string>): Piece[] {
  const aligned: Piece[] = []; let cursor = 0;
  for (const token of tokens) {
    if (!token.surface_form) continue;
    const start = text.indexOf(token.surface_form, cursor);
    if (start < 0) continue;
    if (start > cursor) aligned.push({start: cursor, end: start, token: {surface_form: text.slice(cursor, start)}});
    aligned.push({start, end: start + token.surface_form.length, token}); cursor = start + token.surface_form.length;
  }
  if (cursor < text.length) aligned.push({start: cursor, end: text.length, token: {surface_form: text.slice(cursor)}});
  const keys = Object.keys(overrides).filter(k => k.length && overrides[k]).sort((a, b) => b.length - a.length);
  const result: Piece[] = []; cursor = 0;
  while (cursor < text.length) {
    const key = keys.find(k => text.startsWith(k, cursor));
    if (key) {
      result.push({start: cursor, end: cursor + key.length, token: {surface_form: key}, reading: overrides[key]}); cursor += key.length; continue;
    }
    const piece = aligned.find(p => p.start <= cursor && p.end > cursor);
    let end = piece?.end ?? text.length;
    for (let i = cursor + 1; i < end; i++) if (keys.some(k => text.startsWith(k, i))) { end = i; break; }
    result.push(piece && piece.start === cursor && piece.end === end ? piece : {start: cursor, end, token: {surface_form: text.slice(cursor, end)}});
    cursor = end;
  }
  return result;
}

function buildReadingClusters(line: LyricLine, tokens: Token[], options: ReadingOptions): RubyCluster[] {
  const timeline = characterTimeline(line), mode = options.mode ?? 'romaji_all';
  const make = (start: number, end: number, ruby = ''): RubyCluster => {
    const subSpans = timeline.filter(s => s.charStart >= start && s.charEnd <= end);
    return {surface: line.text.slice(start, end), ruby, charStart: start, charEnd: end, startMs: subSpans[0]?.startMs ?? line.startMs, endMs: subSpans.at(-1)?.endMs ?? line.endMs, subSpans};
  };
  if (mode === 'off') return [make(0, line.text.length)];
  if (options.romajiSource === 'source_romaji' && line.sourceRomaji && mode === 'romaji_all') {
    const source = line.sourceRomajiSpans;
    if (source?.length && timeline.length) {
      let cursor = 0; const mapped: RubyCluster[] = [];
      for (const span of source) {
        const covered = timeline.filter(s => s.charStart >= cursor && s.endMs > span.startMs && s.startMs < span.endMs);
        if (!covered.length) continue;
        const start = covered[0].charStart, end = covered.at(-1)!.charEnd;
        if (start > cursor) mapped.push(make(cursor, start));
        mapped.push(make(start, end, line.sourceRomaji.slice(span.charStart, span.charEnd))); cursor = end;
      }
      if (cursor < line.text.length) mapped.push(make(cursor, line.text.length));
      if (mapped.some(c => c.ruby)) return mapped;
    }
    return [make(0, line.text.length, line.sourceRomaji)];
  }
  const overrides = readingsFor(options);
  if (!hasJapanese(line.text) && !options.japaneseDocument && !Object.keys(overrides).some(key => key.length > 0 && line.text.includes(key))) return [make(0, line.text.length)];
  return reconcile(line.text, tokens, overrides).flatMap(piece => {
    const surface = line.text.slice(piece.start, piece.end);
    const reading = piece.reading ?? piece.token.reading ?? (hasJapanese(surface) ? surface : '');
    const meaningful = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(surface);
    if (!meaningful || !reading) return [make(piece.start, piece.end)];
    if (mode === 'furigana_kanji') return splitFurigana(surface, toHiragana(reading)).map(part => make(piece.start + part.start, piece.start + part.end, part.reading));
    if (/[\p{Script=Han}々〆ヵヶ]/u.test(surface) && hasJapanese(surface)) {
      return splitRomaji(surface, reading, options.macrons).map(part => make(piece.start + part.start, piece.start + part.end, part.reading));
    }
    return [make(piece.start, piece.end, piece.reading ? kanaToRomaji(piece.reading, options.macrons) : tokenRomaji(piece.token, undefined, options.macrons))];
  });
}

const smallKana = /^[ぁぃぅぇぉゃゅょゎ]$/u;
const kanaBase = /^[\p{Script=Hiragana}\p{Script=Katakana}]$/u;
interface WeightedUnit { charStart: number; charEnd: number; weight: number }

/** Yoon/foreign small-kana combinations are one Mora; っ, ん and ー each add one. */
function moraUnits(text: string): WeightedUnit[] {
  const result: WeightedUnit[] = [];
  let previousKana = false;
  for (const part of segmenter.segment(text)) {
    const normalized = toHiragana(part.segment).normalize('NFC');
    const previous = result.at(-1);
    if (smallKana.test(normalized) && previousKana && previous && previous.weight > 0) {
      previous.charEnd = part.index + part.segment.length;
      previousKana = false;
      continue;
    }
    const meaningful = /[\p{L}\p{N}ー]/u.test(normalized);
    result.push({charStart: part.index, charEnd: part.index + part.segment.length, weight: meaningful ? 1 : 0});
    previousKana = kanaBase.test(normalized) && !/^[っん]$/u.test(normalized) && !smallKana.test(normalized);
  }
  return result;
}

export function countMora(reading: string): number {
  return moraUnits(reading).reduce((total, part) => total + part.weight, 0);
}

/**
 * Estimate only a line without original timestamps. The source document is never
 * mutated: estimated spans live on rendering clusters, separate from charSpans.
 * Kana anchors keep furigana parts on the same Mora timeline as romanization.
 */
export function estimateMoraTimeline(line: LyricLine, tokens: Token[], options: ReadingOptions = {}): CharTimeSpan[] {
  if (line.charSpans?.length || !Number.isFinite(line.startMs) || !Number.isFinite(line.endMs) || line.endMs <= line.startMs) return [];
  const overrides = readingsFor(options);
  const units: WeightedUnit[] = [];
  for (const piece of reconcile(line.text, tokens, overrides)) {
    const surface = line.text.slice(piece.start, piece.end);
    const reading = piece.reading ?? piece.token.reading ?? piece.token.pronunciation;
    const parts = reading ? splitFurigana(surface, reading) : [{surface, reading: '', start: 0, end: surface.length}];
    for (const part of parts) {
      const local = moraUnits(part.surface);
      const originalWeight = local.reduce((total, unit) => total + unit.weight, 0);
      const readingWeight = part.reading ? countMora(part.reading) : originalWeight;
      const scale = originalWeight > 0 && readingWeight > 0 ? readingWeight / originalWeight : 1;
      for (const unit of local) units.push({
        charStart: piece.start + part.start + unit.charStart,
        charEnd: piece.start + part.start + unit.charEnd,
        weight: unit.weight * scale
      });
    }
  }
  const total = units.reduce((sum, unit) => sum + unit.weight, 0);
  if (!total) return [];
  let elapsed = 0;
  return units.map(unit => {
    const startMs = line.startMs + (line.endMs - line.startMs) * elapsed / total;
    elapsed += unit.weight;
    return {charStart: unit.charStart, charEnd: unit.charEnd, startMs,
      endMs: line.startMs + (line.endMs - line.startMs) * elapsed / total};
  });
}

export function buildClusters(line: LyricLine, tokens: Token[], options: ReadingOptions = {}): RubyCluster[] {
  if (shouldSkipJapaneseReading(line.text)) {
    tokens = [];
    options = {...options, mode: 'off', overrides: undefined, japaneseDocument: false};
  }
  const clusters = buildReadingClusters(line, tokens, options);
  // Presence of real timestamps is authoritative, even if an invalid source span
  // was filtered out: never replace a word-synced source with guessed timing.
  if (line.charSpans?.length) return clusters.map(cluster => ({...cluster, timing: 'word'}));
  if (options.syntheticSweep === false) return clusters.map(cluster => ({...cluster, timing: 'line'}));
  const timeline = estimateMoraTimeline(line, tokens, options);
  if (!timeline.length) return clusters.map(cluster => ({...cluster, timing: 'line'}));
  return clusters.map(cluster => {
    const subSpans = timeline.filter(span => span.charStart >= cluster.charStart && span.charEnd <= cluster.charEnd);
    return {...cluster, startMs: subSpans[0]?.startMs ?? line.startMs,
      endMs: subSpans.at(-1)?.endMs ?? line.endMs, subSpans, timing: 'mora'};
  });
}
