import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Проверка, что каждый import в ES-модулях отдаётся сервером. */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASE = process.argv[2] ?? 'http://localhost:8080';

async function collect(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'data') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collect(path)));
    else if (entry.name.endsWith('.js')) files.push(path);
  }
  return files;
}

const files = [...(await collect(join(ROOT, 'v1'))), ...(await collect(join(ROOT, 'shared')))];
const seen = new Map();
let bad = 0;

for (const file of files) {
  const source = await readFile(file, 'utf8');
  for (const match of source.matchAll(/from\s+'([^']+)'|import\('([^']+)'\)/g)) {
    const spec = match[1] ?? match[2];
    let url;
    if (spec.startsWith('@shared/')) url = `${BASE}/shared/${spec.slice(8)}`;
    else if (spec.startsWith('.')) url = `${BASE}/${relative(ROOT, resolve(dirname(file), spec)).replace(/\\/g, '/')}`;
    else continue;

    if (seen.has(url)) continue;
    const response = await fetch(url);
    seen.set(url, response.status);
    if (!response.ok) {
      bad += 1;
      console.log(`${response.status} ${url}  ← ${relative(ROOT, file)}`);
    }
  }
}

console.log(`проверено адресов: ${seen.size}, недоступно: ${bad}`);
if (bad > 0) process.exitCode = 1;
