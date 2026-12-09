import type { CharTimeSpan, LyricDocument, LyricLine, LyricSource } from './types';
import { hasKana, isBilingualTranslation, shouldSkipJapaneseReading } from './language-guard';

const stamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const inlineStamp = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const millis = (m: string, s: string, fraction = '') => Number(m) * 60000 + Number(s) * 1000 + Number(fraction.padEnd(3, '0'));
const decodeXml = (s: string) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|([a-z]+));/gi, (whole, hex, dec, named) => {
  const n = hex ? parseInt(hex, 16) : dec ? Number(dec) : undefined;
  if (n !== undefined) return n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  return ({quot: '"', apos: "'", amp: '&', lt: '<', gt: '>'} as Record<string, string>)[named] ?? whole;
});

function qrcContent(raw: string): string {
  const attr = raw.match(/LyricContent\s*=\s*"([\s\S]*?)"/i) ?? raw.match(/LyricContent\s*=\s*'([\s\S]*?)'/i);
  return attr ? decodeXml(attr[1]) : raw;
}

interface KrcLanguageRow { text: string; parts: string[] }
interface KrcLanguageData { translation: KrcLanguageRow[]; romaji: KrcLanguageRow[] }

function decodeKrcLanguage(payload: string): KrcLanguageData {
  try {
    const binary = atob(payload.trim());
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const json = JSON.parse(new TextDecoder().decode(bytes)) as {content?: unknown[]};
    const result: KrcLanguageData = {translation: [], romaji: []};
    for (const entry of json.content ?? []) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as {type?: number | string; lyricContent?: unknown; content?: unknown; lines?: unknown};
      const type = Number(item.type);
      if (type !== 0 && type !== 1) continue;
      const source = item.lyricContent ?? item.content ?? item.lines;
      if (!Array.isArray(source)) continue;
      const target = type === 1 ? result.translation : result.romaji;
      for (const rawRow of source) {
        const parts: string[] = [];
        const collect = (value: unknown): void => {
          if (typeof value === 'string') parts.push(value);
          else if (Array.isArray(value)) value.forEach(collect);
          else if (value && typeof value === 'object') {
            const row = value as {text?: unknown; content?: unknown; value?: unknown};
            collect(row.text ?? row.content ?? row.value);
          }
        };
        collect(rawRow);
        target.push({text: parts.join(''), parts});
      }
    }
    return result;
  } catch {
    // Language blocks are optional metadata. Malformed or unsupported payloads
    // must not make the actual timed lyric unusable.
    return {translation: [], romaji: []};
  }
}

function krcLanguage(raw: string): {input: string; data: KrcLanguageData} {
  const match = raw.match(/^\[language:([^\]\r\n]+)\]\s*$/m);
  return {
    input: match ? raw.replace(match[0], '') : raw,
    data: match ? decodeKrcLanguage(match[1]) : {translation: [], romaji: []}
  };
}

function krcTimedWords(body: string, lineStart: number): {text: string; spans: CharTimeSpan[]} {
  const marks = [...body.matchAll(/<(-?\d+),(\d+),-?\d+>/g)];
  if (!marks.length) return {text: body, spans: []};
  let text = ''; const spans: CharTimeSpan[] = [];
  const append = (part: string, startMs: number, duration: number) => {
    if (!part) return;
    const charStart = text.length; text += part;
    spans.push({charStart, charEnd: text.length, startMs, endMs: startMs + duration});
  };
  const leading = body.slice(0, marks[0].index);
  if (leading) append(leading, lineStart, 0);
  marks.forEach((mark, index) => {
    const part = body.slice(mark.index! + mark[0].length, marks[index + 1]?.index ?? body.length);
    // KRC word offsets are relative to the line start, unlike YRC/QRC stamps.
    append(part, lineStart + Number(mark[1]), Number(mark[2]));
  });
  return {text, spans};
}

function applyKrcLanguage(line: LyricLine, translation?: KrcLanguageRow, romaji?: KrcLanguageRow): void {
  if (translation?.text) line.translation = translation.text;
  if (!romaji?.text) return;
  line.sourceRomaji = romaji.text;
  const sourceSpans = line.charSpans ?? [];
  if (!romaji.parts.length || !sourceSpans.length) return;
  const spans = romaji.parts.map((part, index) => {
    const source = sourceSpans[Math.min(sourceSpans.length - 1, Math.floor(index * sourceSpans.length / romaji.parts.length))];
    const charStart = romaji.parts.slice(0, index).reduce((size, value) => size + value.length, 0);
    return {charStart, charEnd: charStart + part.length, startMs: source.startMs, endMs: source.endMs};
  }).filter(span => span.charEnd > span.charStart);
  if (spans.length) line.sourceRomajiSpans = spans;
}

function timedWords(body: string, startMs: number, duration: number): {text: string; spans: CharTimeSpan[]} {
  // YRC is prefix timed: (absoluteStart,duration,flag)text. QRC is suffix timed: text(absoluteStart,duration).
  const yrc = [...body.matchAll(/\((\d+),(\d+),(?:-?\d+)\)/g)];
  const bracket = [...body.matchAll(/\[(\d+),(\d+)\]/g)];
  const prefix = yrc.length ? yrc : bracket;
  let text = ''; const spans: CharTimeSpan[] = [];
  const append = (part: string, from: number, length: number) => {
    if (!part) return;
    const charStart = text.length; text += part;
    spans.push({charStart, charEnd: text.length, startMs: from, endMs: from + length});
  };
  if (prefix.length) {
    const relative = Number(prefix[0][1]) < startMs;
    const leading = body.slice(0, prefix[0].index!);
    if (leading) append(leading, startMs, Math.max(0, Number(prefix[0][1]) + (relative ? startMs : 0) - startMs));
    prefix.forEach((m, i) => append(body.slice(m.index! + m[0].length, prefix[i + 1]?.index ?? body.length), Number(m[1]) + (relative ? startMs : 0), Number(m[2])));
  } else {
    const suffix = [...body.matchAll(/\((\d+),(\d+)\)/g)];
    if (!suffix.length) return {text: body, spans: []};
    const relative = suffix.length > 0 && Number(suffix[0][1]) < startMs;
    let cursor = 0;
    suffix.forEach(m => {
      append(body.slice(cursor, m.index), Number(m[1]) + (relative ? startMs : 0), Number(m[2]));
      cursor = m.index! + m[0].length;
    });
    if (cursor < body.length) append(body.slice(cursor), spans.at(-1)?.endMs ?? startMs, Math.max(0, startMs + duration - (spans.at(-1)?.endMs ?? startMs)));
  }
  return {text, spans};
}

/** Share one conservative join policy between raw text and pre-Polish caches. */
function mergeBilingualRows(lines: LyricLine[], rows: LyricLine[][], repairEstimatedEnds = false): LyricLine[] {
  const japaneseDocument = lines.some(line => hasKana(line.text) && !shouldSkipJapaneseReading(line.text));
  const merged = new Set<LyricLine>(), replacements = new Map<LyricLine, LyricLine>();
  for (let i = 1; i < rows.length; i++) {
    for (const candidate of rows[i]) {
      // A line already carrying its own translation is a canonical main line.
      if (candidate.translation) continue;
      const original = rows[i - 1].filter(line => !merged.has(line)
        && (!line.translation || line.translation === candidate.text)
        && isBilingualTranslation(line.text, candidate.text, japaneseDocument))
        .sort((a, b) => Math.abs(a.startMs - candidate.startMs) - Math.abs(b.startMs - candidate.startMs))[0];
      if (!original || Math.abs(candidate.startMs - original.startMs) > 100) continue;
      // Old line-synced caches may end a main line at its translation's rounded
      // stamp. Recover that inferred duration; genuine word spans stay exact.
      const endMs = repairEstimatedEnds && !original.charSpans?.length ? Math.max(original.endMs, candidate.endMs) : original.endMs;
      replacements.set(original, {...original, endMs, translation: original.translation || candidate.text});
      merged.add(candidate);
    }
  }
  return lines.filter(line => !merged.has(line)).map((line, index) => ({...(replacements.get(line) ?? line), index}));
}

/** Upgrade cached decoded documents without mutating source offsets or timing. */
export function normalizeBilingualDocument(document: LyricDocument): LyricDocument {
  if (document.format === 'unsynced' || document.lines.length < 2) return document;
  const lines = mergeBilingualRows(document.lines, document.lines.map(line => [line]), document.format === 'line_synced');
  if (lines.length === document.lines.length) return document;
  return {...document, lines, hasSourceRomaji: lines.some(line => Boolean(line.sourceRomaji))};
}

/** Parse decoded text. Encrypted QQ transport must first be decoded by its provider. */
export function parseLyrics(raw: string, source: LyricSource = 'local_file', durationMs = 0): LyricDocument {
  const unwrapped = qrcContent(String(raw).replace(/^\uFEFF/, '')).replace(/\r\n?/g, '\n');
  const {input, data: krcData} = krcLanguage(unwrapped);
  const offset = input.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
  let lines: LyricLine[] = []; const plain: string[] = [];
  const rows: LyricLine[][] = [];
  let krcLineIndex = 0;
  const append = (line: LyricLine) => { lines.push(line); rows.at(-1)!.push(line); };
  for (const rawLine of input.split('\n')) {
    if (!rawLine.trim()) continue;
    rows.push([]);
    const wordHeader = rawLine.match(/^\s*\[(\d+),(\d+)\]/);
    if (wordHeader) {
      const startMs = Number(wordHeader[1]), duration = Number(wordHeader[2]);
      const body = rawLine.slice(wordHeader[0].length);
      const isKrc = /<[-\d]+,\d+,-?\d+>/.test(body);
      const {text, spans} = isKrc ? krcTimedWords(body, startMs) : timedWords(body, startMs, duration);
      if (text) {
        const line: LyricLine = {index: lines.length, startMs, endMs: startMs + duration, text, ...(spans.length ? {charSpans: spans} : {})};
        if (isKrc || krcData.translation.length || krcData.romaji.length) {
          applyKrcLanguage(line, krcData.translation[krcLineIndex], krcData.romaji[krcLineIndex]);
          krcLineIndex++;
        }
        append(line);
      }
      continue;
    }
    const times = [...rawLine.matchAll(stamp)];
    if (!times.length) {
      if (!/^\s*\[[a-z][a-z0-9_-]*\s*:/i.test(rawLine) && !/^\s*[{}<]/.test(rawLine)) plain.push(rawLine);
      continue;
    }
    const body = rawLine.slice(times.at(-1)!.index! + times.at(-1)![0].length);
    const marks = [...body.matchAll(inlineStamp)];
    for (const time of times) {
      const startMs = millis(time[1], time[2], time[3]);
      if (!marks.length) { append({index: lines.length, startMs, endMs: 0, text: body}); continue; }
      let text = ''; const spans: CharTimeSpan[] = [];
      const lead = body.slice(0, marks[0].index);
      if (lead) { text = lead; spans.push({charStart: 0, charEnd: text.length, startMs, endMs: millis(marks[0][1], marks[0][2], marks[0][3])}); }
      marks.forEach((m, i) => {
        const part = body.slice(m.index! + m[0].length, marks[i + 1]?.index ?? body.length);
        if (!part) return;
        const charStart = text.length; text += part;
        spans.push({charStart, charEnd: text.length, startMs: millis(m[1], m[2], m[3]), endMs: marks[i + 1] ? millis(marks[i + 1][1], marks[i + 1][2], marks[i + 1][3]) : 0});
      });
      append({index: lines.length, startMs, endMs: 0, text, charSpans: spans});
    }
  }
  // Bilingual LRC providers interleave a translation at the same (or rounded)
  // stamp. Match adjacent source rows before sorting: unrelated rows with equal
  // stamps must stay separate, and rounding can place a translation just earlier.
  lines = mergeBilingualRows(lines, rows);
  lines.sort((a, b) => a.startMs - b.startMs);
  lines.forEach((line, i) => {
    line.index = i;
    const next = lines.slice(i + 1).find(l => l.startMs > line.startMs)?.startMs;
    if (!line.endMs) line.endMs = Math.max(line.startMs, next ?? (durationMs > line.startMs ? durationMs : line.startMs + 5000));
    if (line.charSpans) {
      line.charSpans.forEach(s => { if (!s.endMs) s.endMs = Math.max(s.startMs, line.endMs); });
      line.endMs = Math.max(line.endMs, ...line.charSpans.map(s => s.endMs));
    }
  });
  const hasTimed = lines.length > 0;
  if (!hasTimed) plain.forEach(text => lines.push({index: lines.length, startMs: 0, endMs: Math.max(0, durationMs), text}));
  return {format: hasTimed ? lines.some(l => l.charSpans?.length) ? 'word_synced' : 'line_synced' : 'unsynced', source, offsetMs: offset ? Number(offset[1]) : 0, hasSourceRomaji: false, lines};
}

/** Nearest-timestamp join; unrelated lines are never paired by array index. */
export function attachAuxiliary(document: LyricDocument, translationRaw?: string, romajiRaw?: string): LyricDocument {
  const translations = translationRaw ? parseLyrics(translationRaw).lines : [];
  const romaji = romajiRaw ? parseLyrics(romajiRaw).lines : [];
  const nearest = (candidates: LyricLine[], line: LyricLine) => candidates.reduce<LyricLine | undefined>((best, c) => {
    const delta = Math.abs(c.startMs - line.startMs);
    return delta <= 250 && (!best || delta < Math.abs(best.startMs - line.startMs)) ? c : best;
  }, undefined);
  const lines = document.lines.map(line => {
    const t = nearest(translations, line), r = nearest(romaji, line);
    return {...line, ...(t ? {translation: t.text} : {}), ...(r ? {sourceRomaji: r.text, ...(r.charSpans ? {sourceRomajiSpans: r.charSpans} : {})} : {})};
  });
  return {...document, lines, hasSourceRomaji: lines.some(l => Boolean(l.sourceRomaji))};
}
