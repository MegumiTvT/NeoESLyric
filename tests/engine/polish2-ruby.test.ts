import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { splitRomaji, kanaToRomaji } from '../../web/src/engine/romaji';
import { buildClusters, characterTimeline, clusterProgress, estimateMoraTimeline } from '../../web/src/engine/alignment';
import { parseLyrics } from '../../web/src/engine/parser';
import type { LyricLine, Token } from '../../web/src/engine/types';

const examples: [string, string, string[][]][] = [
  ['枯れ葉', 'カレハ', [['枯', 'ka'], ['れ', 're'], ['葉', 'ha']]],
  ['駆け抜け', 'カケヌケ', [['駆', 'ka'], ['け', 'ke'], ['抜', 'nu'], ['け', 'ke']]],
  ['乾いた', 'カワイタ', [['乾', 'kawa'], ['い', 'i'], ['た', 'ta']]],
  ['今日', 'キョウ', [['今日', 'kyou']]],
  ['町角', 'マチカド', [['町角', 'machikado']]]
];

test('Polish2 anchors centerable local ruby on mixed-word character ranges while kanji compounds stay whole', () => {
  for (const [text, reading, expected] of examples) {
    const source: LyricLine = {index: 0, text, startMs: 1000, endMs: 7000};
    const clusters = buildClusters(source, [{surface_form: text, reading}], {japaneseDocument: true});
    assert.deepEqual(clusters.map(c => [c.surface, c.ruby]), expected, text);
    assert.equal(clusters.map(c => c.surface).join(''), text);
    for (const c of clusters) assert.equal(text.slice(c.charStart, c.charEnd), c.surface);
  }
});

test('Polish2 reading-context conversion retains sokuon, nasal apostrophe, long vowels and kana digraphs', () => {
  for (const [text, reading] of [['立った', 'タッタ'], ['案い', 'アンイ'], ['語コーヒー', 'ゴコーヒー'], ['書きゃ', 'カキャ'], ['追う', 'オウ'], ['枯れ葉', 'カレハ']]) {
    for (const macrons of [false, true]) {
      const parts = splitRomaji(text, reading, macrons);
      assert.equal(parts.map(p => p.surface).join(''), text);
      assert.equal(parts.map(p => p.reading).join(''), kanaToRomaji(reading, macrons), `${text}: ${macrons}`);
    }
  }
  assert.deepEqual(splitRomaji('立った', 'タッタ').map(p => [p.surface, p.reading]), [['立', 'ta'], ['っ', 't'], ['た', 'ta']]);
  assert.deepEqual(splitRomaji('書きゃ', 'カキャ').map(p => [p.surface, p.reading]), [['書', 'ka'], ['きゃ', 'kya']]);
  assert.deepEqual(splitRomaji('枯れ葉', 'カバン').map(p => [p.surface, p.reading]), [['枯れ葉', 'kaban']]);
});

test('Polish2 YRC/QRC/enhanced spans survive subdivision with exact rb/rt progress through unequal durations and gaps', () => {
  const texts = [
    '[1000,2600](1000,300,0)枯(1700,800,0)れ(2900,700,0)葉',
    '[1000,2600]枯(1000,300)れ(1700,800)葉(2900,700)',
    '[00:01]<00:01>枯<00:01.30>れ<00:02.50>葉<00:03.60>'
  ];
  for (const raw of texts) {
    const source = parseLyrics(raw).lines[0], before = structuredClone(source);
    const tokens = [{surface_form: '枯れ葉', reading: 'カレハ'}];
    const timeline = characterTimeline(source);
    const enabled = buildClusters(source, tokens, {syntheticSweep: true});
    const disabled = buildClusters(source, tokens, {syntheticSweep: false});
    assert.deepEqual(enabled, disabled);
    assert.deepEqual(enabled.flatMap(c => c.subSpans), timeline);
    assert.deepEqual(source, before);
    for (const [i, c] of enabled.entries()) {
      const span = timeline[i];
      assert.equal(c.timing, 'word');
      assert.deepEqual([c.charStart, c.charEnd, c.startMs, c.endMs], [span.charStart, span.charEnd, span.startMs, span.endMs]);
      assert.equal(clusterProgress(c, span.startMs - 1), 0);
      assert.equal(clusterProgress(c, (span.startMs + span.endMs) / 2), .5);
      assert.equal(clusterProgress(c, span.endMs), 1);
    }
    for (let t = 999; t <= source.endMs + 1; t += 13) {
      for (const c of enabled) {
        const expected = Math.min(1, Math.max(0, (t - c.startMs) / (c.endMs - c.startMs)));
        assert.ok(Math.abs(clusterProgress(c, t) - expected) < 1e-12);
      }
    }
  }
});

test('Polish2 Mora subdivision preserves every original estimated boundary and override priority', () => {
  for (const [text, reading] of examples.slice(0, 3)) {
    const source: LyricLine = {index: 0, text, startMs: 1000, endMs: 7000};
    const tokens = [{surface_form: text, reading}];
    const timeline = estimateMoraTimeline(source, tokens), before = structuredClone(source);
    const clusters = buildClusters(source, tokens);
    assert.deepEqual(clusters.flatMap(c => c.subSpans), timeline);
    assert.deepEqual(source, before);
    for (const [i, c] of clusters.entries()) {
      assert.equal(c.timing, 'mora');
      assert.deepEqual([c.startMs, c.endMs], [timeline[i].startMs, timeline[i].endMs]);
      assert.equal(clusterProgress(c, (c.startMs + c.endMs) / 2), .5);
    }
  }
  const text = '駆け抜け', source = {index: 0, text, startMs: 0, endMs: 4000};
  const corrected = buildClusters(source, [{surface_form: '駆け', reading: 'ハケ'}, {surface_form: '抜け', reading: 'ヌケ'}], {
    trackKey: 'test', overrides: {global: {[text]: 'はけぬけ'}, tracks: {test: {[text]: 'かけぬけ'}}}
  });
  assert.deepEqual(corrected.map(c => c.ruby), ['ka', 'ke', 'nu', 'ke']);
  assert.deepEqual(corrected.map(c => [c.startMs, c.endMs]), [[0, 1000], [1000, 2000], [2000, 3000], [3000, 4000]]);
});

test('Polish2 mode/source switches preserve source romanization and the original timing contract', () => {
  const source = {...parseLyrics('[1000,900](1000,300,0)枯(1300,300,0)れ(1600,300,0)葉').lines[0], sourceRomaji: 'kareha'};
  const tokens = [{surface_form: '枯れ葉', reading: 'カレハ'}];
  const local = buildClusters(source, tokens);
  const off = buildClusters(source, tokens, {mode: 'off'});
  const sourceRuby = buildClusters(source, tokens, {romajiSource: 'source_romaji'});
  assert.deepEqual(local.flatMap(c => c.subSpans), off[0].subSpans);
  assert.deepEqual(sourceRuby.map(c => [c.surface, c.ruby]), [['枯れ葉', 'kareha']]);
  assert.deepEqual(sourceRuby[0].subSpans, off[0].subSpans);
  assert.deepEqual(buildClusters(source, tokens, {mode: 'furigana_kanji'}).map(c => [c.surface, c.ruby]), [['枯', 'か'], ['れ', ''], ['葉', 'は']]);
});

test('Polish2 real offline tokenizer subdivides 枯れ葉/駆け抜け/乾いた and retains kanji compound ruby', async () => {
  const require = createRequire(new URL('../../web/package.json', import.meta.url));
  const kuromoji = require('kuromoji');
  const dictionary = fileURLToPath(new URL('../../web/node_modules/kuromoji/dict/', import.meta.url));
  const tokenizer = await new Promise<{tokenize(text: string): Token[]}>((resolve, reject) => kuromoji.builder({dicPath: dictionary}).build((error: unknown, result: {tokenize(text: string): Token[]}) => error ? reject(error) : resolve(result)));
  for (const [text, , expected] of examples) {
    const source = {index: 0, text, startMs: 0, endMs: 5000};
    const clusters = buildClusters(source, tokenizer.tokenize(text), {japaneseDocument: true});
    assert.deepEqual(clusters.map(c => [c.surface, c.ruby]), expected, text);
  }
});
