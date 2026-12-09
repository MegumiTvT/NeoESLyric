import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseLyrics} from '../../web/src/engine/parser';
import {buildClusters} from '../../web/src/engine/alignment';

const language = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

test('KRC word offsets are relative to the line start and preserve sweep timing', () => {
  const doc = parseLyrics('[1200,900]<0,300,0>君<300,600,0>へ');
  assert.equal(doc.format, 'word_synced');
  assert.equal(doc.lines[0].text, '君へ');
  assert.deepEqual(doc.lines[0].charSpans, [
    {charStart: 0, charEnd: 1, startMs: 1200, endMs: 1500},
    {charStart: 1, charEnd: 2, startMs: 1500, endMs: 2100}
  ]);
});

test('KRC language metadata attaches aligned translation and source romanization', () => {
  const payload = language({content: [
    {type: 0, lyricContent: [['kimi', ' e']]},
    {type: 1, lyricContent: [['致你']]}
  ]});
  const line = parseLyrics(`[1000,800]<0,300,0>君<300,500,0>へ\n[language:${payload}]`).lines[0];
  assert.equal(line.translation, '致你');
  assert.equal(line.sourceRomaji, 'kimi e');
  assert.deepEqual(line.sourceRomajiSpans, [
    {charStart: 0, charEnd: 4, startMs: 1000, endMs: 1300},
    {charStart: 4, charEnd: 6, startMs: 1300, endMs: 1800}
  ]);
  const clusters = buildClusters(line, [], {romajiSource: 'source_romaji'});
  assert.equal(clusters.map(cluster => cluster.ruby).join(''), 'kimi e');
  assert.deepEqual(clusters.map(cluster => [cluster.startMs, cluster.endMs]), [[1000, 1300], [1300, 1800]]);
});

test('malformed KRC language data is ignored without discarding lyric text', () => {
  const doc = parseLyrics('[500,300]<0,300,0>歌\n[language:%%%]');
  assert.equal(doc.lines[0].text, '歌');
  assert.equal(doc.lines[0].translation, undefined);
  assert.equal(doc.lines[0].sourceRomaji, undefined);
});

test('QRC wrapper entity decoding accepts named and numeric XML entities', () => {
  const doc = parseLyrics('<QrcInfos><LyricInfo LyricContent="[1000,800]君(1000,400)へ(1400,400) &quot;x&quot;&apos;&lt;&gt;&amp;&#33;&#x1F600;"/></QrcInfos>', 'qqmusic');
  assert.equal(doc.lines[0].text, '君へ "x"\'<>&!😀');
  assert.deepEqual(doc.lines[0].charSpans?.slice(0, 2).map(span => [span.startMs, span.endMs]), [[1000, 1400], [1400, 1800]]);
});

test('plain QRC word suffixes remain timed without XML wrapping', () => {
  const doc = parseLyrics('[2000,700]言(2000,250)葉(2250,450)');
  assert.equal(doc.lines[0].text, '言葉');
  assert.deepEqual(doc.lines[0].charSpans?.map(span => [span.startMs, span.endMs]), [[2000, 2250], [2250, 2700]]);
});
