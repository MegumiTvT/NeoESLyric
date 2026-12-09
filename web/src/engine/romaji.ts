import type { Token } from './types';

export function toHiragana(input: string): string {
  return input.normalize('NFKC').replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

const basic: Record<string, string> = {
  あ:'a',い:'i',う:'u',え:'e',お:'o',ぁ:'a',ぃ:'i',ぅ:'u',ぇ:'e',ぉ:'o',
  か:'ka',き:'ki',く:'ku',け:'ke',こ:'ko',が:'ga',ぎ:'gi',ぐ:'gu',げ:'ge',ご:'go',
  さ:'sa',し:'shi',す:'su',せ:'se',そ:'so',ざ:'za',じ:'ji',ず:'zu',ぜ:'ze',ぞ:'zo',
  た:'ta',ち:'chi',つ:'tsu',て:'te',と:'to',だ:'da',ぢ:'ji',づ:'zu',で:'de',ど:'do',
  な:'na',に:'ni',ぬ:'nu',ね:'ne',の:'no',は:'ha',ひ:'hi',ふ:'fu',へ:'he',ほ:'ho',
  ば:'ba',び:'bi',ぶ:'bu',べ:'be',ぼ:'bo',ぱ:'pa',ぴ:'pi',ぷ:'pu',ぺ:'pe',ぽ:'po',
  ま:'ma',み:'mi',む:'mu',め:'me',も:'mo',や:'ya',ゆ:'yu',よ:'yo',ゃ:'ya',ゅ:'yu',ょ:'yo',
  ら:'ra',り:'ri',る:'ru',れ:'re',ろ:'ro',わ:'wa',ゐ:'i',ゑ:'e',を:'o',ゎ:'wa',ゔ:'vu',
  ん:'n',ゕ:'ka',ゖ:'ke',っ:'',ー:''
};
const pairs: Record<string, string> = {
  きゃ:'kya',きゅ:'kyu',きょ:'kyo',ぎゃ:'gya',ぎゅ:'gyu',ぎょ:'gyo',
  しゃ:'sha',しゅ:'shu',しょ:'sho',じゃ:'ja',じゅ:'ju',じょ:'jo',
  ちゃ:'cha',ちゅ:'chu',ちょ:'cho',ぢゃ:'ja',ぢゅ:'ju',ぢょ:'jo',
  にゃ:'nya',にゅ:'nyu',にょ:'nyo',ひゃ:'hya',ひゅ:'hyu',ひょ:'hyo',
  びゃ:'bya',びゅ:'byu',びょ:'byo',ぴゃ:'pya',ぴゅ:'pyu',ぴょ:'pyo',
  みゃ:'mya',みゅ:'myu',みょ:'myo',りゃ:'rya',りゅ:'ryu',りょ:'ryo',
  いぇ:'ye',うぃ:'wi',うぇ:'we',うぉ:'wo',しぇ:'she',じぇ:'je',ちぇ:'che',
  てぃ:'ti',てゅ:'tyu',でぃ:'di',でゅ:'dyu',とぅ:'tu',どぅ:'du',つぁ:'tsa',つぃ:'tsi',つぇ:'tse',つぉ:'tso',
  ふぁ:'fa',ふぃ:'fi',ふぇ:'fe',ふぉ:'fo',ふゅ:'fyu',ゔぁ:'va',ゔぃ:'vi',ゔぇ:'ve',ゔぉ:'vo',ゔゅ:'vyu',
  くぁ:'kwa',くぃ:'kwi',くぇ:'kwe',くぉ:'kwo',ぐぁ:'gwa'
};

interface RomajiUnit { start: number; end: number; value: string }
/** Keep contextual sokuon/nasal/long-vowel output attached to its reading range. */
function romajiUnits(input: string): RomajiUnit[] {
  const kana = toHiragana(input), units: RomajiUnit[] = []; let output = '';
  const nextSyllable = (i: number) => pairs[kana.slice(i, i + 2)] ?? basic[kana[i]] ?? kana[i] ?? '';
  for (let i = 0; i < kana.length; i++) {
    const start = i, c = kana[i]; let value = '';
    if (c === 'っ') {
      const next = nextSyllable(i + 1);
      value = next.startsWith('ch') ? 't' : /^[bcdfghjklmpqrstvwxyz]/.test(next) ? next[0] : '';
    } else if (c === 'ん') {
      value = /^[aeiouy]/.test(nextSyllable(i + 1)) ? "n'" : 'n';
    } else if (c === 'ー') {
      value = output.match(/[aeiou](?!.*[aeiou])/i)?.[0] ?? '';
    } else if (pairs[kana.slice(i, i + 2)]) {
      value = pairs[kana.slice(i, i + 2)]; i++;
    } else value = basic[c] ?? c;
    output += value; units.push({start, end: i + 1, value});
  }
  return units;
}

function withMacrons(output: string): string {
  return output.replace(/aa/g, 'ā').replace(/ii/g, 'ī').replace(/uu/g, 'ū').replace(/(?:ee|ei)/g, 'ē').replace(/(?:oo|ou)/g, 'ō');
}

export function kanaToRomaji(input: string, macrons = false): string {
  const output = romajiUnits(input).map(unit => unit.value).join('');
  return macrons ? withMacrons(output) : output;
}

export function tokenRomaji(token: Token, reading?: string, macrons = false): string {
  if (!reading && token.pos === '助詞') {
    const particle = ({は:'wa',へ:'e',を:'o'} as Record<string, string>)[token.surface_form];
    if (particle) return particle;
  }
  return kanaToRomaji(reading ?? token.reading ?? token.surface_form, macrons);
}

export interface FuriganaPart { surface: string; reading: string; start: number; end: number }
/** Align literal kana anchors against a reading, retaining okurigana as unannotated text. */
export function splitFurigana(surface: string, reading: string): FuriganaPart[] {
  const runs = [...surface.matchAll(/[\p{Script=Han}々〆ヵヶ]+|[^\p{Script=Han}々〆ヵヶ]+/gu)];
  const kana = toHiragana(reading);
  const solve = (index: number, cursor: number): FuriganaPart[] | undefined => {
    if (index === runs.length) return cursor === kana.length ? [] : undefined;
    const run = runs[index], text = run[0], start = run.index!;
    if (!/[\p{Script=Han}々〆ヵヶ]/u.test(text)) {
      const literal = toHiragana(text);
      if (!kana.startsWith(literal, cursor)) return undefined;
      const rest = solve(index + 1, cursor + literal.length);
      return rest ? [{surface: text, reading: '', start, end: start + text.length}, ...rest] : undefined;
    }
    const next = runs[index + 1];
    const anchor = next ? toHiragana(next[0]) : '';
    for (let end = cursor + 1; end <= kana.length; end++) {
      if (anchor && !kana.startsWith(anchor, end)) continue;
      if (!anchor && end !== kana.length) continue;
      const rest = solve(index + 1, end);
      if (rest) return [{surface: text, reading: kana.slice(cursor, end), start, end: start + text.length}, ...rest];
    }
    return undefined;
  };
  // An uncertain reading is left unannotated rather than assigning kana to the wrong kanji.
  return solve(0, 0) ?? runs.map(run => ({surface: run[0], reading: /^[\p{Script=Han}々〆ヵヶ]+$/u.test(surface) ? kana : '', start: run.index!, end: run.index! + run[0].length}));
}

/**
 * Refine mixed kanji/kana words using the same literal anchors as furigana.
 * Pure kanji and uncertain readings stay together. Reading-context conversion
 * happens before splitting, so っ/ん/ー keep their full-word pronunciation.
 */
export function splitRomaji(surface: string, reading: string, macrons = false): FuriganaPart[] {
  const whole = () => [{surface, reading: kanaToRomaji(reading, macrons), start: 0, end: surface.length}];
  if (!/[\p{Script=Han}々〆ヵヶ]/u.test(surface) || !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(surface)) return whole();
  const kana = toHiragana(reading), anchors = splitFurigana(surface, kana);
  if (anchors.map(part => part.reading || toHiragana(part.surface)).join('') !== kana) return whole();
  const parts: (FuriganaPart & {readingStart: number; readingEnd: number})[] = [];
  const graphemes = new Intl.Segmenter('ja', {granularity: 'grapheme'});
  let cursor = 0;
  for (const anchor of anchors) {
    const pieces: {surface: string; start: number; end: number; kana: string}[] = [];
    if (anchor.reading) pieces.push({...anchor, kana: anchor.reading});
    else for (const item of graphemes.segment(anchor.surface)) {
      const normalized = toHiragana(item.segment), previous = pieces.at(-1);
      // Keep yoon/foreign-vowel digraphs on one source range and one Mora span.
      if (/^[ぁぃぅぇぉゃゅょゎ]$/u.test(normalized) && previous && /[\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(previous.surface)) {
        previous.surface += item.segment; previous.end += item.segment.length; previous.kana += normalized;
      } else pieces.push({surface: item.segment, start: anchor.start + item.index,
        end: anchor.start + item.index + item.segment.length, kana: normalized});
    }
    for (const piece of pieces) {
      parts.push({surface: piece.surface, reading: '', start: piece.start, end: piece.end,
        readingStart: cursor, readingEnd: cursor + piece.kana.length});
      cursor += piece.kana.length;
    }
  }
  const units = romajiUnits(kana);
  // A digraph crossing an anchor cannot be assigned to a single character.
  // Merge just that boundary rather than misplacing or dropping its reading.
  for (let i = 0; i + 1 < parts.length;) {
    const left = parts[i], right = parts[i + 1];
    if (units.some(unit => unit.start < left.readingEnd && unit.end > left.readingEnd)) {
      left.surface += right.surface; left.end = right.end; left.readingEnd = right.readingEnd; parts.splice(i + 1, 1);
    } else i++;
  }
  const result = parts.map(part => {
    const raw = units.filter(unit => unit.start >= part.readingStart && unit.end <= part.readingEnd).map(unit => unit.value).join('');
    return {surface: part.surface, reading: macrons ? withMacrons(raw) : raw, start: part.start, end: part.end};
  });
  // A contracted long vowel spanning two written characters has no honest
  // separate annotation. Preserve its whole-word ruby and existing spelling.
  return result.map(part => part.reading).join('') === kanaToRomaji(kana, macrons) ? result : whole();
}
