import { mkdirSync, copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
mkdirSync(root + 'public/dict', { recursive: true });
function copyIfChanged(source, destination) {
  if (existsSync(destination) && readFileSync(source).equals(readFileSync(destination))) return;
  copyFileSync(source, destination);
}
for (const name of readdirSync(root + 'node_modules/kuromoji/dict'))
  copyIfChanged(root + 'node_modules/kuromoji/dict/' + name, root + 'public/dict/' + name);
copyIfChanged(root + 'node_modules/kuromoji/build/kuromoji.js', root + 'public/kuromoji.js');
copyIfChanged(root + 'node_modules/kuromoji/LICENSE-2.0.txt', root + 'public/kuromoji-LICENSE.txt');
copyIfChanged(root + 'node_modules/kuromoji/NOTICE.md', root + 'public/kuromoji-IPADic-NOTICE.md');
console.log('已准备本地 kuromoji 引擎与词典');
