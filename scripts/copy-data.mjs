import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve('src/server/data');
const dstDir = path.resolve('dist/server/data');
fs.mkdirSync(dstDir, { recursive: true });
for (const file of fs.readdirSync(srcDir)) {
  if (file.endsWith('.json')) {
    fs.copyFileSync(path.join(srcDir, file), path.join(dstDir, file));
  }
}
console.log('Copied static pricing data to dist/server/data');
