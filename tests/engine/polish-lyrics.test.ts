import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseLyrics, normalizeBilingualDocument } from '../../web/src/engine/parser';
import { buildClusters } from '../../web/src/engine/alignment';
import { isMetadataLine, shouldSkipJapaneseReading } from '../../web/src/engine/language-guard';
import type { LyricDocument, Token, WorkerRequest, WorkerResult } from '../../web/src/engine/types';

const japanese = '枯れ葉舞う町角を 駆け抜けてく乾いた風';
const chinese = '在落叶飞舞的街角，干爽的秋风吹拂而过';
const credits = ['作词：Aimer', '作曲：釣俊輔', '编曲：釣俊輔/玉井健二'];

test('茜さす bilingual LRC keeps credits, joins translation, and derives full verse duration', () => {
  const document = parseLyrics([...credits.map((text, i) => `[00:0${i}]${text}`), `[00:10]${japanese}`, `[00:10]${chinese}`, '[00:16]次の歌詞'].join('\n'));
  assert.equal(document.lines.length, 5);
  assert.deepEqual(document.lines.slice(0, 3).map(line => line.text), credits);
  assert.equal(document.lines[3].text, japanese);
  assert.equal(document.lines[3].translation, chinese);
  assert.equal(document.lines[3].endMs, 16000);
  assert.deepEqual(document.lines.map(line => line.index), [0, 1, 2, 3, 4]);
});

test('repeated LRC stamps merge each occurrence without changing source timestamps', () => {
  const document = parseLyrics(`[00:10][00:30]${japanese}\n[00:10][00:30]${chinese}`, 'local_file', 40000);
  assert.deepEqual(document.lines.map(line => [line.startMs, line.endMs, line.translation]), [[10000, 30000, chinese], [30000, 40000, chinese]]);
});

test('enhanced bilingual LRC retains original Japanese word timing and drops translation timing', () => {
  const original = `[00:10]<00:10>枯れ葉舞う町角を<00:12> 駆け抜けてく乾いた風<00:16>`;
  const expected = parseLyrics(`${original}\n[00:18]次の歌詞`).lines[0];
  const document = parseLyrics(`${original}\n[00:10]<00:10>在落叶飞舞的街角<00:12>，干爽的秋风吹拂而过<00:16>\n[00:18]次の歌詞`);
  assert.equal(document.format, 'word_synced');
  assert.equal(document.lines.length, 2);
  assert.deepEqual(document.lines[0], {...expected, translation: chinese});
});

test('only tightly paired Han translations merge; Japanese duets and credits remain separate', () => {
  assert.equal(parseLyrics(`[00:10]${japanese}\n[00:10.080]${chinese}`).lines.length, 1);
  assert.equal(parseLyrics(`[00:10.080]${japanese}\n[00:10]${chinese}`).lines.length, 1);
  assert.equal(parseLyrics(`[00:10]${japanese}\n[00:10.101]${chinese}`).lines.length, 2);
  for (const second of ['次の歌詞', '作曲：釣俊輔', 'English translation']) {
    const document = parseLyrics(`[00:10]${japanese}\n[00:10]${second}`);
    assert.equal(document.lines.length, 2, second);
  }
  assert.equal(parseLyrics('[00:10]作曲：釣俊輔\n[00:10]编曲：釣俊輔').lines.length, 2);
});

test('sorting never merges unrelated source rows or reclassifies a Chinese-only document', () => {
  assert.equal(parseLyrics(`[00:10]${japanese}\n[00:30]次の歌詞\n[00:10]${chinese}`).lines.length, 3);
  assert.equal(parseLyrics('[00:10]天空\n[00:10]大地').lines.length, 2);
  assert.equal(parseLyrics('[00:10]天空\n[00:10]无边的大地').lines.length, 2);
  const document = parseLyrics('[00:01]君へ\n[00:10]徒花\n[00:10]无果的花');
  assert.equal(document.lines.length, 2);
  assert.equal(document.lines[1].translation, '无果的花');
});

test('pre-Polish cache documents merge bilingual rows without changing offsets, source or real timing', () => {
  const sourceRomaji = 'karehamau machikado o kakenuketeku kawaita kaze';
  const cached: LyricDocument = {
    format: 'word_synced', source: 'netease', offsetMs: 150, baseOffsetMs: 250, hasSourceRomaji: true,
    lines: [
      ...credits.map((text, index) => ({index, text, startMs: index * 1000, endMs: (index + 1) * 1000})),
      {index: 3, text: japanese, startMs: 10000, endMs: 16000, sourceRomaji,
        charSpans: [{charStart: 0, charEnd: 9, startMs: 10000, endMs: 12000}, {charStart: 9, charEnd: japanese.length, startMs: 12000, endMs: 16000}],
        sourceRomajiSpans: [{charStart: 0, charEnd: sourceRomaji.length, startMs: 10000, endMs: 16000}]},
      {index: 4, text: chinese, startMs: 10000, endMs: 16000},
      {index: 5, text: '次の歌詞', startMs: 16000, endMs: 20000}
    ]
  };
  const before = structuredClone(cached), normalized = normalizeBilingualDocument(cached);
  assert.deepEqual(cached, before, 'normalization must not mutate a shared/cached source document');
  assert.equal(normalized.lines.length, 5);
  assert.deepEqual(normalized.lines.slice(0, 3), cached.lines.slice(0, 3));
  assert.deepEqual(normalized.lines[3], {...cached.lines[3], translation: chinese});
  assert.deepEqual(normalized.lines[4], {...cached.lines[5], index: 4});
  assert.deepEqual({...normalized, lines: []}, {...cached, lines: []});
  assert.equal(normalizeBilingualDocument(normalized), normalized, 'already merged cache is idempotent');
});

test('cached canonical translations retain priority and never absorb another translated main line', () => {
  const line = {index: 0, text: japanese, startMs: 10000, endMs: 16000, translation: chinese};
  const canonical: LyricDocument = {format: 'line_synced', source: 'cache', offsetMs: 0, hasSourceRomaji: false,
    lines: [line, {index: 1, text: '天空', startMs: 10000, endMs: 16000, translation: '另一主句的译文'}]};
  assert.equal(normalizeBilingualDocument(canonical), canonical);
  const duplicate = {...canonical, lines: [line, {index: 1, text: chinese, startMs: 10000, endMs: 16000}]};
  assert.equal(normalizeBilingualDocument(duplicate).lines[0].translation, chinese);
  assert.equal(normalizeBilingualDocument(duplicate).lines.length, 1);
  const selected = {...duplicate, lines: [{...line, translation: '用户已选译文'}, duplicate.lines[1]]};
  assert.equal(normalizeBilingualDocument(selected), selected, 'existing different auxiliary translation stays exact');
  const plain = {...duplicate, format: 'unsynced' as const};
  assert.equal(normalizeBilingualDocument(plain), plain, 'untimed documents are never inferred from their shared zero stamps');
});

test('near-stamp cache translations restore inferred line duration while exact word timings stay authoritative', () => {
  const cached: LyricDocument = {format: 'line_synced', source: 'cache', offsetMs: -100, hasSourceRomaji: false,
    lines: [
      {index: 0, text: japanese, startMs: 10000, endMs: 10050},
      {index: 1, text: chinese, startMs: 10050, endMs: 16000},
      {index: 2, text: '次の歌詞', startMs: 16000, endMs: 20000}
    ]};
  const normalized = normalizeBilingualDocument(cached);
  assert.equal(normalized.lines.length, 2);
  assert.equal(normalized.lines[0].startMs, 10000);
  assert.equal(normalized.lines[0].endMs, 16000);
  assert.equal(normalized.lines[0].translation, chinese);
  assert.equal(cached.lines[0].endMs, 10050);
  assert.equal(normalized.lines[1].startMs, 16000);
  const spans = [{charStart: 0, charEnd: japanese.length, startMs: 10000, endMs: 10050}];
  for (const format of ['word_synced', 'line_synced'] as const) {
    const wordDocument = {...cached, format, lines: [{...cached.lines[0], charSpans: spans}, ...cached.lines.slice(1)]};
    const word = normalizeBilingualDocument(wordDocument);
    assert.equal(word.lines[0].endMs, 10050);
    assert.deepEqual(word.lines[0].charSpans, spans);
  }
});

test('per-line hard guards cover required Chinese evidence and Chinese/Japanese/English credits', () => {
  for (const char of [...'的这们过着风叶街爽拂词编监制唱，。！？；：“”']) assert.equal(shouldSkipJapaneseReading(`天空${char}`), true, char);
  for (const text of [...credits, '演唱：Aimer', '词：Aimer', '曲：釣俊輔', '作詞：あいみょん', '編曲：たなか', 'Lyricist: Aimer', 'Composer 釣俊輔', 'Arranger：玉井健二', '本曲 作曲：釣俊輔']) {
    assert.equal(isMetadataLine(text), true, text);
    assert.equal(shouldSkipJapaneseReading(text), true, text);
  }
  assert.equal(shouldSkipJapaneseReading(japanese), false);
  assert.equal(shouldSkipJapaneseReading('風が吹く。'), false);
  assert.equal(shouldSkipJapaneseReading('爱你'), true);
  assert.equal(isMetadataLine('作曲家の夢'), false);
});

test('guarded lines reject document inheritance, supplied source romaji and overrides in every mode', () => {
  for (const text of [...credits, chinese, '天空。']) {
    const line = {...parseLyrics(`[00:01]${text}`).lines[0], sourceRomaji: 'polluted source'};
    for (const mode of ['romaji_all', 'furigana_kanji', 'off'] as const) {
      const clusters = buildClusters(line, [{surface_form: text, reading: 'カケヌケテク'}], {mode, japaneseDocument: true, romajiSource: 'source_romaji', overrides: {global: {[text]: 'かけぬけてく'}}});
      assert.equal(clusters.map(cluster => cluster.surface).join(''), text);
      assert.equal(clusters.some(cluster => cluster.ruby), false, `${mode}: ${text}`);
    }
  }
});

test('Japanese Han-only lines still accept explicit readings when no Chinese/credit evidence exists', () => {
  const line = parseLyrics('[00:01]徒花').lines[0];
  assert.equal(buildClusters(line, [], {overrides: {global: {'徒花': 'あだばな'}}})[0].ruby, 'adabana');
  const compound = parseLyrics('[00:01]町角で').lines[0];
  assert.equal(buildClusters(compound, [])[0].ruby, 'machikado');
  assert.equal(buildClusters(compound, [], {overrides: {global: {'町角': 'まちかく'}}})[0].ruby, 'machikaku');
});

test('actual worker uses real offline dictionary for 茜さす and never tokenizes Chinese or credits', async () => {
  const require = createRequire(new URL('../../web/package.json', import.meta.url));
  const kuromoji = require('kuromoji');
  const dicPath = fileURLToPath(new URL('../../web/node_modules/kuromoji/dict/', import.meta.url));
  const engine = await new Promise<{tokenize(text: string): Token[]}>((resolve, reject) => kuromoji.builder({dicPath}).build((error: unknown, value: {tokenize(text: string): Token[]}) => error ? reject(error) : resolve(value)));
  const tokenized: string[] = [];
  let dictionaryBuilds = 0;
  const globals = globalThis as unknown as {importScripts: () => void; kuromoji: unknown; postMessage: (result: WorkerResult) => void; onmessage: (event: {data: WorkerRequest}) => Promise<void>};
  globals.importScripts = () => {};
  globals.kuromoji = {builder: () => ({build: (callback: (error: null, tokenizer: {tokenize(text: string): Token[]}) => void) => {dictionaryBuilds++; callback(null, {tokenize: text => {tokenized.push(text); return engine.tokenize(text);}});}})};
  let result: WorkerResult | undefined;
  globals.postMessage = value => {result = value;};
  await import('../../web/src/engine/romaji.worker');
  const document = parseLyrics([...credits.map((text, i) => `[00:0${i}]${text}`), `[00:10]${japanese}`, `[00:10]${chinese}`, `[00:20]${chinese}`].join('\n'));
  await globals.onmessage({data: {id: 0, document, mode: 'off'}});
  assert.equal(dictionaryBuilds, 0, 'panel off mode must return without starting/awaiting the dictionary');
  assert.deepEqual(tokenized, []);
  assert.ok(result!.lines.every(line => line.clusters.every(cluster => cluster.ruby === '')));
  await globals.onmessage({data: {id: 1, document, mode: 'romaji_all'}});
  assert.equal(result?.error, undefined);
  assert.equal(dictionaryBuilds, 1);
  assert.deepEqual(tokenized, [japanese]);
  const lyric = result!.lines.find(line => line.text === japanese)!;
  assert.equal(lyric.clusters.map(cluster => cluster.ruby).join(''), 'karehamaumachikadookakenuketekukawaitakaze');
  assert.equal(lyric.translation, chinese);
  assert.ok(result!.lines.filter(line => line.text !== japanese).every(line => line.clusters.every(cluster => cluster.ruby === '')));
});
