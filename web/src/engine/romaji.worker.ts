import { buildClusters } from './alignment';
import { hasKana, shouldSkipJapaneseReading } from './language-guard';
import type { Token, WorkerRequest, WorkerResult } from './types';

interface Tokenizer { tokenize(text: string): Token[] }
interface WorkerScope {
  importScripts(...urls: string[]): void;
  kuromoji: {builder(options: {dicPath: string}): {build(callback: (error: unknown, tokenizer: Tokenizer) => void): void}};
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResult): void;
  location: Location;
}
const scope = globalThis as unknown as WorkerScope;
let tokenizerPromise: Promise<Tokenizer> | undefined;
let dictionaryReady = false;
function tokenizer(): Promise<Tokenizer> {
  if (!tokenizerPromise) tokenizerPromise = new Promise((resolve, reject) => {
    try {
      scope.importScripts('/kuromoji.js');
      // kuromoji uses path.join internally, which collapses the double slash in absolute URLs.
      // An origin-relative folder remains on the mapped virtual host from the classic Worker.
      scope.kuromoji.builder({dicPath: '/dict/'}).build((error, value) => { if (error) reject(error); else { dictionaryReady = true; resolve(value); } });
    } catch (error) { reject(error); }
  });
  return tokenizerPromise;
}
scope.onmessage = async event => {
  const request = event.data;
  try {
    if (request.prewarm) { await tokenizer(); scope.postMessage({ id: request.id, lines: [], dictionaryReady }); return; }
    const japaneseDocument = request.document.lines.some(l => !shouldSkipJapaneseReading(l.text) && hasKana(l.text));
    const syntheticSweep = request.document.format === 'line_synced' && request.syntheticSweep !== false;
    const engine = japaneseDocument && request.mode !== 'off' ? await tokenizer() : undefined;
    const lines = request.document.lines.map(line => {
      // Never send Chinese translations/credits through the Japanese tokenizer,
      // even when another line makes the document Japanese.
      const skip = shouldSkipJapaneseReading(line.text);
      return {...line, clusters: buildClusters(line, skip ? [] : engine?.tokenize(line.text) ?? [], {...request, japaneseDocument: !skip && japaneseDocument, syntheticSweep, ...(skip ? {mode: 'off'} : {})})};
    });
    scope.postMessage({id: request.id, lines, dictionaryReady, fallback: request.romajiSource === 'source_romaji' && !request.document.hasSourceRomaji});
  } catch (error) {
    scope.postMessage({id: request.id, error: error instanceof Error ? error.message : String(error), lines: request.document.lines.map(line => ({...line, clusters: buildClusters(line, [], {mode: 'off', syntheticSweep: request.document.format === 'line_synced' && request.syntheticSweep !== false})}))});
  }
};
