import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Проверка, что каждый import в ES-модулях разрешается в существующий файл.
 *  Со сборкой (vite) содержимое бандла отличалось бы от исходников, поэтому
 *  проверка дисковая: браузер отдаёт собранный бандл, а тут важно, что
 *  разрешается каждый импорт исходников. */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

async function collect(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'data' || entry.name === 'dist') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collect(path)));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) files.push(path);
  }
  return files;
}

const files = [...(await collect(join(ROOT, 'v1', 'app'))), ...(await collect(join(ROOT, 'shared')))];
const seen = new Map();
let bad = 0;

for (const file of files) {
  const source = await readFile(file, 'utf8');
  for (const match of source.matchAll(/from\s+'([^']+)'|import\('([^']+)'\)/g)) {
    const spec = match[1] ?? match[2];
    let base;
    if (spec.startsWith('@shared/')) base = join(ROOT, 'shared', spec.slice(8));
    else if (spec.startsWith('@app/')) base = join(ROOT, 'v1', 'app', spec.slice(5));
    else if (spec.startsWith('.')) base = resolve(dirname(file), spec);
    else continue;

    // Безрасширентный импорт разрешается в .ts или .js (файл или index-модуль).
    const candidates = [base, `${base}.ts`, `${base}.js`, join(base, 'index.ts'), join(base, 'index.js')];
    let ok = false;
    for (const path of candidates) {
      try {
        const info = await stat(path);
        if (info.isFile()) {
          ok = true;
          seen.set(path, true);
          break;
        }
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      const shown = relative(ROOT, base);
      bad += 1;
      seen.set(base, false);
      console.log(`не найден ${shown}  ← ${relative(ROOT, file)}`);
    }
  }
}

console.log(`проверено импортов: ${seen.size}, недоступно: ${bad}`);

// Точки входа бандла: скрипты страниц должны указывать на существующие .ts-исходники.
let entryBad = 0;
for (const page of ['v1/index.html', 'v1/settings.html']) {
  const html = await readFile(join(ROOT, page), 'utf8');
  for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
    const entry = join(ROOT, page, '..', match[1]);
    try {
      const info = await stat(entry);
      if (!info.isFile()) throw new Error();
      console.log(`точка входа: ${relative(ROOT, entry)}  ← ${page}`);
    } catch {
      entryBad += 1;
      console.log(`точка входа не найдена: ${match[1]}  ← ${page}`);
    }
  }
}

if (bad > 0 || entryBad > 0) process.exitCode = 1;
