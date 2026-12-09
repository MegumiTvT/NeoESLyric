import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildClusters, clusterProgress } from '../../web/src/engine/alignment';
import { parseLyrics } from '../../web/src/engine/parser';
import type { Token } from '../../web/src/engine/types';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const kuromoji = require('kuromoji');
const dictionary = fileURLToPath(new URL('../../web/node_modules/kuromoji/dict/', import.meta.url));
const tokenizer = new Promise<{tokenize(text:string):Token[]}>((resolve,reject) => kuromoji.builder({dicPath:dictionary}).build((error:unknown,value:{tokenize(text:string):Token[]}) => error ? reject(error) : resolve(value)));

test('real offline IPADic covers all required Japanese readings, furigana and timing', async () => {
  const engine = await tokenizer;
  const cases = [['一輪の徒花','ichirinnoadabana'],['願い叶え','negaikanae'],['駆け抜けてく','kakenuketeku'],['今日は君へ想いを','kyouwakimieomoio']];
  for (const [text,expected] of cases) {
    const doc = parseLyrics(`[1000,${text.length*200}]${[...text].map((c,i)=>`(${1000+i*200},200,0)${c}`).join('')}`);
    const line = doc.lines[0], tokens=engine.tokenize(text);
    const clusters=buildClusters(line,tokens,{japaneseDocument:true});
    assert.equal(clusters.map(c=>c.surface).join(''),text);
    assert.equal(clusters.map(c=>c.ruby).join(''),expected,text);
    assert.ok(clusters.every(c=>c.startMs>=1000&&c.endMs<=1000+text.length*200));
    const kana=buildClusters(line,tokens,{japaneseDocument:true,mode:'furigana_kanji'});
    assert.equal(kana.map(c=>c.surface).join(''),text);
    assert.ok(kana.filter(c=>c.ruby).every(c=>/^[\p{Script=Han}々〆ヵヶ]+$/u.test(c.surface)));
    if(text==='駆け抜けてく')assert.deepEqual(kana.filter(c=>c.ruby).map(c=>[c.surface,c.ruby]),[['駆','か'],['抜','ぬ']]);
    if(text==='一輪の徒花') {
      const adabana=clusters.find(c=>c.surface==='徒花')!;
      assert.equal(adabana.ruby,'adabana');
      assert.equal(clusterProgress(adabana,adabana.startMs+200),0.5);
    }
  }
});

test('real tokenizer particles distinguish nominal 花 and directional へ', async () => {
  const engine=await tokenizer;
  const line=parseLyrics('[00:00]花は君へ').lines[0];
  const clusters=buildClusters(line,engine.tokenize(line.text));
  assert.equal(clusters.map(c=>c.ruby).join(''),'hanawakimie');
});
