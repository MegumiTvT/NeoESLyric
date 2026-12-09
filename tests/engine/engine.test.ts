import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLyrics, attachAuxiliary } from '../../web/src/engine/parser';
import { PlaybackClock } from '../../web/src/engine/clock';
import { kanaToRomaji, tokenRomaji, splitFurigana } from '../../web/src/engine/romaji';
import { buildClusters, characterTimeline, clusterProgress } from '../../web/src/engine/alignment';
import type { LyricLine, RubyCluster, Token } from '../../web/src/engine/types';

test('YRC prefix words preserve absolute times and UTF-16 ranges', () => {
  const doc = parseLyrics('[1550,550](1550,250,0)徒(1800,300,0)花', 'netease');
  assert.equal(doc.format, 'word_synced');
  assert.equal(doc.lines[0].text, '徒花');
  assert.deepEqual(doc.lines[0].charSpans, [
    {charStart: 0, charEnd: 1, startMs: 1550, endMs: 1800},
    {charStart: 1, charEnd: 2, startMs: 1800, endMs: 2100}
  ]);
});
test('QRC suffix words, XML entity decoding and CRLF are parsed without DOM', () => {
  const doc = parseLyrics('<QrcInfos><LyricInfo LyricContent="[1000,900]願い(1000,400)叶え(1400,500)&#10;[3000,500]君(3000,500)"/></QrcInfos>', 'qqmusic');
  assert.equal(doc.lines.length, 2);
  assert.equal(doc.lines[0].text, '願い叶え');
  assert.equal(doc.lines[0].charSpans?.[1].endMs, 1900);
  assert.equal(doc.lines[1].text, '君');
});
test('relative timing chunks are anchored to the line boundary', () => {
  const doc = parseLyrics('[4000,900](0,400,0)願い(400,500,0)叶え');
  assert.equal(doc.lines[0].charSpans?.[0].startMs, 4000);
  assert.equal(doc.lines[0].charSpans?.[1].endMs, 4900);
});
test('enhanced LRC has exact word boundaries including terminal tag', () => {
  const doc = parseLyrics('[00:01.20]<00:01.20>一輪<00:01.80>の<00:02.00>徒花<00:02.90>\n[00:04.00]次の行');
  assert.equal(doc.lines[0].text, '一輪の徒花');
  assert.equal(doc.lines[0].startMs, 1200);
  assert.deepEqual(doc.lines[0].charSpans?.map(s => [s.startMs, s.endMs]), [[1200,1800],[1800,2000],[2000,2900]]);
});
test('LRC repeated timestamps, offsets, ordering, BOM and duration', () => {
  const doc = parseLyrics('\uFEFF[ar:Artist]\r\n[offset:-250]\r\n[00:10.2][00:30.25]repeat\r\n[00:00.125]start', 'embedded', 32000);
  assert.equal(doc.offsetMs, -250); assert.equal(doc.format, 'line_synced');
  assert.deepEqual(doc.lines.map(l => [l.index,l.startMs,l.endMs]), [[0,125,10200],[1,10200,30250],[2,30250,32000]]);
});
test('plain text remains unsynced and metadata is omitted', () => {
  const doc = parseLyrics('[ti:Title]\n第一行\n第二行', 'local_file', 12000);
  assert.equal(doc.format, 'unsynced'); assert.equal(doc.lines.length, 2);
  assert.equal(doc.lines[1].text, '第二行');
  assert.deepEqual(parseLyrics('').lines, []);
  assert.equal(parseLyrics('[1000,500]plain timed line').format, 'line_synced');
});
test('translations and source romanization join by timestamp; distant lines stay separate', () => {
  const doc = attachAuxiliary(parseLyrics('[00:01]君へ\n[00:05]ありがとう'), '[00:01]致你\n[00:10]无关', '[00:01]kimi e');
  assert.equal(doc.lines[0].translation, '致你');
  assert.equal(doc.lines[0].sourceRomaji, 'kimi e');
  assert.equal(doc.lines[1].translation, undefined); assert.equal(doc.hasSourceRomaji, true);
});

test('Modified Hepburn basic, digraphs, gemination, n apostrophe and long vowels', () => {
  const cases = [['しちつふじぢ','shichitsufujiji'], ['しゃちゃじゃ','shachaja'], ['マッチ','matchi'], ['きっと','kitto'], ["しんや","shin'ya"], ['かんい',"kan'i"], ['コーヒー','koohii'], ['とうきょう','toukyou'], ['せんせい','sensei']];
  for (const [kana, expected] of cases) assert.equal(kanaToRomaji(kana), expected, kana);
  assert.equal(kanaToRomaji('とうきょう', true), 'tōkyō');
});
test('particles depend on part of speech; 花 keeps hana', () => {
  assert.equal(tokenRomaji({surface_form:'は',reading:'ハ',pos:'助詞'}), 'wa');
  assert.equal(tokenRomaji({surface_form:'へ',reading:'ヘ',pos:'助詞'}), 'e');
  assert.equal(tokenRomaji({surface_form:'を',reading:'ヲ',pos:'助詞'}), 'o');
  assert.equal(tokenRomaji({surface_form:'花',reading:'ハナ',pos:'名詞'}), 'hana');
  assert.equal(tokenRomaji({surface_form:'は',reading:'ハ',pos:'名詞'}), 'ha');
});
test('kanji furigana strips internal and terminal okurigana', () => {
  assert.deepEqual(splitFurigana('駆け抜けてく','カケヌケテク').map(p => [p.surface,p.reading]), [['駆','か'],['け',''],['抜','ぬ'],['けてく','']]);
  assert.deepEqual(splitFurigana('願い','ネガイ').map(p => [p.surface,p.reading]), [['願','ねが'],['い','']]);
  assert.deepEqual(splitFurigana('叶え','カナエ').map(p => [p.surface,p.reading]), [['叶','かな'],['え','']]);
  assert.deepEqual(splitFurigana('一輪','イチリン').map(p => [p.surface,p.reading]), [['一輪','いちりん']]);
});

const sampleTokens: Record<string,Token[]> = {
  '一輪の徒花': [{surface_form:'一輪',reading:'イチリン',pos:'名詞'},{surface_form:'の',reading:'ノ',pos:'助詞'},{surface_form:'徒花',reading:'アダバナ',pos:'名詞'}],
  '願い叶え': [{surface_form:'願い',reading:'ネガイ',pos:'名詞'},{surface_form:'叶え',reading:'カナエ',pos:'動詞'}],
  '駆け抜けてく': [{surface_form:'駆け抜け',reading:'カケヌケ',pos:'動詞'},{surface_form:'て',reading:'テ',pos:'助詞'},{surface_form:'く',reading:'ク',pos:'動詞'}],
  '今日は君へ想いを': [{surface_form:'今日',reading:'キョウ',pos:'名詞'},{surface_form:'は',reading:'ハ',pos:'助詞'},{surface_form:'君',reading:'キミ',pos:'名詞'},{surface_form:'へ',reading:'ヘ',pos:'助詞'},{surface_form:'想い',reading:'オモイ',pos:'名詞'},{surface_form:'を',reading:'ヲ',pos:'助詞'}]
};
test('all required Japanese sentences produce expected local readings', () => {
  const expected: Record<string,string> = {'一輪の徒花':'ichirin no adabana','願い叶え':'nega i kana e','駆け抜けてく':'ka ke nu ke te ku','今日は君へ想いを':'kyou wa kimi e omo i o'};
  for (const [text,tokens] of Object.entries(sampleTokens)) {
    const line: LyricLine = {index:0,startMs:0,endMs:1000,text};
    const clusters = buildClusters(line,tokens,{japaneseDocument:true});
    assert.equal(clusters.map(c=>c.surface).join(''),text);
    assert.equal(clusters.map(c=>c.ruby).join(' '),expected[text]);
  }
});
test('non-Japanese lines do not gain Chinese kana readings', () => {
  const line = {index:0,startMs:0,endMs:1000,text:'今天晴天'};
  assert.equal(buildClusters(line,[{surface_form:'今天',reading:'キンテン'}])[0].ruby,'');
});
test('word blocks share one segmented progress across unequal character durations and gaps', () => {
  const line = parseLyrics('[1550,650](1550,250,0)徒(1900,300,0)花').lines[0];
  const [cluster] = buildClusters(line,[{surface_form:'徒花',reading:'アダバナ'}],{japaneseDocument:true});
  assert.equal(cluster.ruby,'adabana');
  assert.deepEqual([cluster.startMs,cluster.endMs],[1550,2200]);
  assert.equal(clusterProgress(cluster,1550),0);
  assert.equal(clusterProgress(cluster,1675),0.25);
  assert.equal(clusterProgress(cluster,1800),0.5);
  assert.equal(clusterProgress(cluster,1850),0.5);
  assert.equal(clusterProgress(cluster,2050),0.75);
  assert.equal(clusterProgress(cluster,2200),1);
});
test('multi-character chunks are divided evenly while emoji and combining kana remain intact', () => {
  const line: LyricLine = {index:0,startMs:0,endMs:600,text:'徒花😀か\u3099',charSpans:[{charStart:0,charEnd:7,startMs:0,endMs:600}]};
  const spans = characterTimeline(line);
  assert.equal(spans.length,4);
  assert.deepEqual(spans.map(s=>line.text.slice(s.charStart,s.charEnd)), ['徒','花','😀','か\u3099']);
  assert.deepEqual(spans.map(s=>[s.startMs,s.endMs]),[[0,150],[150,300],[300,450],[450,600]]);
});
test('token gaps retain original whitespace, punctuation and text exactly', () => {
  const line: LyricLine = {index:0,startMs:0,endMs:3000,text:'君へ  想いを！'};
  const clusters = buildClusters(line,[{surface_form:'君',reading:'キミ'},{surface_form:'へ',reading:'ヘ',pos:'助詞'},{surface_form:'想い',reading:'オモイ'},{surface_form:'を',reading:'ヲ',pos:'助詞'}]);
  assert.equal(clusters.map(c=>c.surface).join(''),line.text);
  assert.equal(clusters.find(c=>c.surface==='  ')?.ruby,'');
});
test('track overrides outrank global defaults and merge multiple tokenizer pieces', () => {
  const line: LyricLine = {index:0,startMs:0,endMs:1000,text:'一輪の徒花'};
  const clusters = buildClusters(line,[{surface_form:'一',reading:'イチ'},{surface_form:'輪',reading:'ワ'},{surface_form:'の',reading:'ノ'},{surface_form:'徒花',reading:'トカ'}], {japaneseDocument:true,trackKey:'aimer|茜さす',overrides:{global:{一輪:'いちりん',徒花:'とか'},tracks:{'aimer|茜さす':{徒花:'あだばな'}}}});
  assert.deepEqual(clusters.map(c=>c.ruby),['ichirin','no','adabana']);
  assert.equal(clusters.map(c=>c.surface).join(''),line.text);
});
test('source line romanization and mode off preserve word timing', () => {
  const line = {...parseLyrics('[1550,550](1550,250,0)徒(1800,300,0)花').lines[0],sourceRomaji:'ada bana'};
  const [source] = buildClusters(line,[],{japaneseDocument:true,romajiSource:'source_romaji'});
  assert.equal(source.ruby,'ada bana'); assert.equal(source.subSpans.length,2);
  const off = buildClusters(line,[],{mode:'off'});
  assert.equal(off[0].ruby,''); assert.equal(clusterProgress(off[0],1800),0.5);
});
test('source word romanization is aligned using timing overlap', () => {
  const line = {...parseLyrics('[1000,1000](1000,400,0)君(1400,600,0)へ').lines[0],sourceRomaji:'kimi e',sourceRomajiSpans:[{charStart:0,charEnd:5,startMs:1000,endMs:1400},{charStart:5,charEnd:6,startMs:1400,endMs:2000}]};
  const result=buildClusters(line,[],{romajiSource:'source_romaji'});
  assert.deepEqual(result.map(c=>[c.surface,c.ruby]),[['君','kimi '],['へ','e']]);
});
test('explicit source and correction readings work for a kana-free Japanese title', () => {
  const line={index:0,startMs:0,endMs:1000,text:'徒花',sourceRomaji:'adabana'};
  assert.equal(buildClusters(line,[],{romajiSource:'source_romaji'})[0].ruby,'adabana');
  assert.equal(buildClusters(line,[],{overrides:{global:{徒花:'あだばな'}}})[0].ruby,'adabana');
});
test('line-synced lyrics retain ruby and default to estimated Mora timing', () => {
  const line=parseLyrics('[00:01]願い叶え\n[00:05]次').lines[0];
  const result=buildClusters(line,sampleTokens[line.text]);
  assert.ok(result.every(c=>c.timing==='mora' && c.subSpans.length > 0));
  assert.equal(clusterProgress(result[0],999),0); assert.equal(clusterProgress(result[0],1000),0);
  assert.deepEqual(result.slice(0, 2).map(c => [c.surface, c.ruby]), [['願', 'nega'], ['い', 'i']]);
  assert.ok(Math.abs(clusterProgress(result[0],2000)-.75)<1e-9);
  // The old whole-word aggregate still has precisely its original .375 progress.
  const word = {...result[0], charEnd: 2, endMs: result[1].endMs, subSpans: result.slice(0, 2).flatMap(c => c.subSpans)};
  assert.ok(Math.abs(clusterProgress(word,2000)-.375)<1e-9);
});

const sync = (positionMs:number, isPlaying=true, trackId='a') => ({trackId,isPlaying,positionMs,durationMs:60000,hostTickMs:0});
test('clock accepts <=15ms jitter, smooths 15..80ms over 200ms and hard-syncs >80ms', () => {
  const clock=new PlaybackClock();
  assert.equal(clock.sync(sync(1000),0),'hard');
  assert.equal(clock.sync(sync(2015),1000),'hold'); assert.equal(clock.position(1000),2000);
  assert.equal(clock.sync(sync(2050),1000),'smooth');
  assert.equal(clock.position(1100),2125); assert.equal(clock.position(1200),2250);
  assert.equal(clock.sync(sync(2400),1200),'hard'); assert.equal(clock.position(1200),2400);
});
test('clock smooth negative corrections remain monotonic at 60 and 120fps', () => {
  for(const hz of [60,120]) {
    const clock=new PlaybackClock(); clock.sync(sync(1000),0); clock.sync(sync(1920),1000);
    let previous=clock.position(1000);
    for(let frame=1;frame<=hz;frame++) {const current=clock.position(1000+frame*1000/hz); assert.ok(current>=previous);previous=current;}
    assert.equal(clock.position(2000),2920);
  }
});
test('pause/resume, seek, track switch and duration clamp are immediate', () => {
  const clock=new PlaybackClock(); clock.sync(sync(1000),0);
  clock.sync(sync(1500,false),500); assert.equal(clock.position(5000),1500);
  clock.sync(sync(1500),5000); assert.equal(clock.position(5100),1600);
  clock.sync({...sync(1200),reason:'seek'},5100);assert.equal(clock.position(5100),1200);
  clock.sync(sync(0,true,'b'),5200); assert.equal(clock.position(5200),0); assert.equal(clock.position(100000),60000);
});
