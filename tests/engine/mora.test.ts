import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClusters, characterTimeline, clusterProgress, countMora, estimateMoraTimeline } from '../../web/src/engine/alignment';
import { parseLyrics } from '../../web/src/engine/parser';
import type { LyricLine, Token } from '../../web/src/engine/types';

const tokens: Token[] = [
  {surface_form: '今日', reading: 'キョウ'},
  {surface_form: 'は', reading: 'ハ', pos: '助詞'},
  {surface_form: '君', reading: 'キミ'},
  {surface_form: 'へ', reading: 'ヘ', pos: '助詞'}
];
const line: LyricLine = {index: 0, startMs: 1000, endMs: 7000, text: '今日は君へ'};

test('Mora counts yoon, small vowels, sokuon, nasal and long vowels without punctuation beats', () => {
  const cases: [string, number][] = [
    ['きょう', 2], ['キャット', 3], ['がっこう', 4], ['しんや', 3], ['コーヒー', 4],
    ['ファン', 2], ['スーパー', 4], ['しゅうりょう', 4], ['か\u3099', 1], ['ｷｬｯﾄ', 3],
    [' あ、い！ ', 2], ['っんー', 3], ['ゃ', 1], ['', 0], [' ！…', 0]
  ];
  for (const [input, expected] of cases) assert.equal(countMora(input), expected, input);
});

test('ordinary LRC assigns words duration by kana Mora, preserving source and ruby', () => {
  const document = parseLyrics('[00:01]今日は君へ\n[00:07]次');
  const before = structuredClone(document);
  const clusters = buildClusters(document.lines[0], tokens);
  assert.deepEqual(clusters.map(c => [c.surface, c.ruby]), [['今日', 'kyou'], ['は', 'wa'], ['君', 'kimi'], ['へ', 'e']]);
  assert.deepEqual(clusters.map(c => [c.startMs, c.endMs]), [[1000, 3000], [3000, 4000], [4000, 6000], [6000, 7000]]);
  assert.ok(clusters.every(c => c.timing === 'mora'));
  assert.equal(clusterProgress(clusters[0], 2000), .5);
  assert.equal(clusterProgress(clusters[1], 2000), 0);
  assert.equal(clusterProgress(clusters[2], 5000), .5);
  assert.deepEqual(document, before);
  assert.equal(document.lines[0].charSpans, undefined);
});

test('disabling estimation keeps each ruby and provides smooth whole-line progress', () => {
  const clusters = buildClusters(line, tokens, {syntheticSweep: false});
  assert.deepEqual(clusters.map(c => c.ruby), ['kyou', 'wa', 'kimi', 'e']);
  for (const cluster of clusters) {
    assert.equal(cluster.timing, 'line');
    assert.deepEqual(cluster.subSpans, []);
    assert.equal(clusterProgress(cluster, 999), 0);
    assert.equal(clusterProgress(cluster, 1000), 0);
    assert.equal(clusterProgress(cluster, 4000), .5);
    assert.equal(clusterProgress(cluster, 7000), 1);
  }
});

test('YRC, QRC and enhanced LRC always preserve real time spans with either switch position', () => {
  for (const raw of [
    '[1000,4000](1000,250,0)今日(3000,2000,0)は君へ',
    '[1000,4000]今日(1000,250)は君へ(3000,2000)',
    '[00:01]<00:01>今日<00:01.25>は君へ<00:05>'
  ]) {
    const source = parseLyrics(raw).lines[0];
    const before = structuredClone(source);
    assert.deepEqual(estimateMoraTimeline(source, tokens), []);
    const enabled = buildClusters(source, tokens, {syntheticSweep: true});
    const disabled = buildClusters(source, tokens, {syntheticSweep: false});
    assert.deepEqual(enabled, disabled);
    assert.ok(enabled.every(c => c.timing === 'word'));
    assert.deepEqual(enabled.flatMap(c => c.subSpans), characterTimeline(source));
    assert.deepEqual(source, before);
  }
});

test('true word timing gaps hold their real progress and never turn into estimated speech', () => {
  const source = parseLyrics('[1000,3000](1000,250,0)今(3000,1000,0)日').lines[0];
  const [cluster] = buildClusters(source, [{surface_form: '今日', reading: 'キョウ'}]);
  assert.equal(cluster.timing, 'word');
  assert.equal(clusterProgress(cluster, 1125), .25);
  assert.equal(clusterProgress(cluster, 2000), .5);
  assert.equal(clusterProgress(cluster, 3500), .75);
});

test('furigana anchors give kanji reading two beats and literal okurigana one beat', () => {
  const source = {...line, endMs: 4000, text: '願い'};
  const readings = [{surface_form: '願い', reading: 'ネガイ'}];
  const roman = buildClusters(source, readings);
  const furigana = buildClusters(source, readings, {mode: 'furigana_kanji'});
  const off = buildClusters(source, readings, {mode: 'off'});
  assert.deepEqual(furigana.map(c => [c.surface, c.ruby, c.startMs, c.endMs]), [['願', 'ねが', 1000, 3000], ['い', '', 3000, 4000]]);
  assert.deepEqual(roman.flatMap(c => c.subSpans), off[0].subSpans);
  assert.deepEqual(roman.map(c => [c.surface, c.ruby, c.startMs, c.endMs]), [['願', 'nega', 1000, 3000], ['い', 'i', 3000, 4000]]);
  assert.equal(off[0].ruby, '');
  assert.equal(clusterProgress(roman[0], 2000), clusterProgress(furigana[0], 2000));
  assert.equal(clusterProgress(roman[0], 2000), .5);
  assert.equal(clusterProgress(off[0], 2000), .25);
});

test('source line romanization retains the same Mora timeline as the original clusters', () => {
  const source = {...line, sourceRomaji: 'kyou wa kimi e'};
  const normal = buildClusters(source, tokens);
  const [sourceRuby] = buildClusters(source, tokens, {romajiSource: 'source_romaji'});
  assert.equal(sourceRuby.ruby, 'kyou wa kimi e');
  assert.equal(sourceRuby.timing, 'mora');
  assert.deepEqual(sourceRuby.subSpans, normal.flatMap(c => c.subSpans));
});

test('reading overrides drive Mora duration independently of tokenizer segmentation', () => {
  const source = {...line, text: '徒花へ', endMs: 6000};
  const clusters = buildClusters(source, [{surface_form: '徒', reading: 'ト'}, {surface_form: '花', reading: 'ハナ'}, {surface_form: 'へ', reading: 'ヘ', pos: '助詞'}], {overrides: {global: {'徒花': 'あだばな'}}});
  assert.equal(clusters[0].ruby, 'adabana');
  assert.deepEqual(clusters.map(c => [c.startMs, c.endMs]), [[1000, 5000], [5000, 6000]]);
});

test('UTF-16 ranges retain emoji, combining kana, kana digraphs, spaces and punctuation', () => {
  const source = {...line, text: '「きゃ 😀か\u3099！」'};
  const timeline = estimateMoraTimeline(source, []);
  assert.equal(timeline.map(s => source.text.slice(s.charStart, s.charEnd)).join(''), source.text);
  assert.ok(timeline.some(s => source.text.slice(s.charStart, s.charEnd) === 'きゃ'));
  assert.ok(timeline.some(s => source.text.slice(s.charStart, s.charEnd) === '😀'));
  assert.ok(timeline.some(s => source.text.slice(s.charStart, s.charEnd) === 'か\u3099'));
  assert.equal(timeline[0].startMs, source.startMs);
  assert.equal(timeline.at(-1)?.endMs, source.endMs);
  assert.ok(timeline.every(s => Number.isFinite(s.startMs) && s.endMs >= s.startMs));
  const [cluster] = buildClusters(source, [], {mode: 'off'});
  let previous = 0;
  for (let t = source.startMs - 1; t <= source.endMs + 1; t += 17) {
    const progress = clusterProgress(cluster, t);
    assert.ok(Number.isFinite(progress) && progress >= previous && progress <= 1);
    previous = progress;
  }
});

test('empty, punctuation-only, zero-duration and malformed original spans do not fabricate timing', () => {
  for (const source of [{...line, text: ''}, {...line, text: '…… ！'}, {...line, endMs: line.startMs}]) {
    assert.deepEqual(estimateMoraTimeline(source, []), []);
    assert.ok(buildClusters(source, []).every(c => c.timing === 'line'));
  }
  const original = {...line, charSpans: [{charStart: 9, charEnd: 10, startMs: 1200, endMs: 1400}]};
  assert.ok(buildClusters(original, tokens).every(c => c.timing === 'word'));
});
