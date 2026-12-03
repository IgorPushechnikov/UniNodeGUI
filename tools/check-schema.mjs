import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './schema.mjs';

/**
 * Проверка схем: сначала сам валидатор, потом все файлы data/.
 * Схемы — часть проекта, поэтому проверка идёт без сети и зависимостей.
 */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const schemas = {};
for (const name of ['node', 'edges', 'level', 'project']) {
  schemas[name] = JSON.parse(await readFile(join(ROOT, 'shared', 'schema', `${name}.schema.json`), 'utf8'));
}

let total = 0;
let failed = 0;
function check(name, ok, detail = '') {
  total += 1;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const port = (id) => ({ id, name: id, type: 'any' });
const node = {
  id: 'n-1',
  title: 'Узел',
  preset: 'op',
  contract: { in: [port('n-1-i1')], out: [port('n-1-o1')] },
  params: [],
  content: {},
  behavior: { effect: 'pure', deterministic: true },
  view: { icon: '⚙', color: 'op' },
  childLevel: null,
  position: { x: 0, y: 0 }
};

check('валидный узел проходит', validate(schemas.node, node).length === 0);
check('лишнее поле ловится', validate(schemas.node, { ...node, лишнее: 1 }).length === 1);
check('строка вместо координаты', validate(schemas.node, { ...node, position: { x: 'сто', y: 0 } }).length === 1);
check('неизвестный тип порта', validate(schemas.node, { ...node, contract: { in: [{ ...port('p'), type: 'число' }], out: [] } }).length === 1);
check('пустой id порта', validate(schemas.node, { ...node, contract: { in: [{ ...port(''), name: 'x', type: 'any' }], out: [] } }).length === 1);
check('отсутствие обязательного поля', validate(schemas.node, { ...node, title: undefined }).length >= 1);
check('null допустим для childLevel', validate(schemas.node, { ...node, childLevel: null }).length === 0);
check('число для childLevel недопустимо', validate(schemas.node, { ...node, childLevel: 5 }).length === 1);
check('связь с неполным концом', validate(schemas.edges, { edges: [{ id: 'e-1', from: { node: 'a' }, to: { node: 'b', port: 'p' } }] }).length === 1);
check('камера с нулевым масштабом', validate(schemas.level, { id: 'l', name: 'L', nodes: [], camera: { x: 0, y: 0, k: 0 } }).length === 1);
check('формат проекта', validate(schemas.project, { format: 'uninode/2', id: 'p', name: 'P', rootLevel: 'l', levels: [{ id: 'l', name: 'L', parent: null }] }).length === 1);

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
let files = 0;
let bad = 0;
const report = (path, errors) => {
  files += 1;
  if (errors.length === 0) return;
  bad += 1;
  console.log(`FAIL ${relative(ROOT, path).replace(/\\/g, '/')} — ${errors.slice(0, 3).join('; ')}`);
};

const dataRoot = join(ROOT, 'data');
const projects = (await readdir(dataRoot, { withFileTypes: true }))
  .filter((item) => item.isDirectory() && !item.name.startsWith('tmp-'))
  .map((item) => item.name);

for (const project of projects) {
  const projectDir = join(dataRoot, project);
  const projectFile = join(projectDir, 'project.json');
  const manifest = await readJson(projectFile);
  report(projectFile, validate(schemas.project, manifest));

  const levelsDir = join(projectDir, 'levels');
  const levels = await readdir(levelsDir, { withFileTypes: true });
  for (const entry of levels.filter((item) => item.isDirectory())) {
    const levelDir = join(levelsDir, entry.name);
    const levelFile = join(levelDir, 'level.json');
    const level = await readJson(levelFile);
    report(levelFile, validate(schemas.level, level));

    const edgesFile = join(levelDir, 'edges.json');
    report(edgesFile, validate(schemas.edges, await readJson(edgesFile)));

    const nodesDir = join(levelDir, 'nodes');
    const nodes = await readdir(nodesDir, { withFileTypes: true });
    for (const nodeEntry of nodes.filter((item) => item.isDirectory())) {
      const nodeFile = join(nodesDir, nodeEntry.name, 'node.json');
      report(nodeFile, validate(schemas.node, await readJson(nodeFile)));
    }
  }
}

console.log(`\nсамопроверок: ${total}, провалено: ${failed}`);
console.log(`файлов проверено: ${files}, с ошибками: ${bad}`);
if (failed > 0 || bad > 0) process.exitCode = 1;
