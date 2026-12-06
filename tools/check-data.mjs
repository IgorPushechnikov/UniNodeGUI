import { readdir, readFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLevel, validateProject } from '../shared/validation/index.ts';
import { createDatabase, writeProject, readProject } from './sqlite-docs.mjs';

/** Проверка данных всех проектов теми же правилами, что и в интерфейсе. */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DATA = join(ROOT, 'data');

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

/** Всё дерево проекта в прежних JSON-формах. */
async function readTree(dir) {
  const project = await readJson(join(dir, 'project.json'));
  const index = await readJson(join(dir, 'index.json'));
  const levels = [];
  for (const levelEntry of project.levels) {
    const levelDir = join(dir, 'levels', levelEntry.id);
    const level = await readJson(join(levelDir, 'level.json'));
    const { edges } = await readJson(join(levelDir, 'edges.json'));
    const nodes = [];
    for (const id of level.nodes) {
      nodes.push(await readJson(join(levelDir, 'nodes', id, 'node.json')));
    }
    levels.push({ level, nodes, edges });
  }
  return { project, index, levels };
}

/** Равенство без учёта порядка ключей: документы писали разные руки. */
function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sortValue(item)]));
  }
  return value;
}
const deepEqual = (a, b) => JSON.stringify(sortValue(a)) === JSON.stringify(sortValue(b));

function indexOf(index) {
  return new Set(index.nodes.map((node) => JSON.stringify([node.id, node.level, node.title, node.preset, node.boundary ?? null])));
}

/**
 * Самопроверка правил: валидатор обязан ловить заведомо плохой уровень.
 * Без этого «0 ошибок» может означать, что правило просто не работает.
 */
function selfCheck() {
  const level = { id: 'probe', name: 'Проба', parent: 'p', nodes: ['a', 'b', 'out'] };
  const port = (node, id, type) => ({ id: `${node}-${id}`, name: id, type });
  const node = (id, inPorts, outPorts) => ({
    id,
    title: id,
    preset: 'op',
    contract: { in: inPorts, out: outPorts },
    position: { x: 0, y: 0 }
  });

  const nodes = [
    node('a', [], [port('a', 'o1', 'text')]),
    node('b', [], [port('b', 'o1', 'text')]),
    node('out', [port('out', 'i1', 'text')], [])
  ];
  const edges = [
    { id: 'e1', from: { node: 'a', port: 'a-o1' }, to: { node: 'out', port: 'out-i1' } },
    { id: 'e2', from: { node: 'b', port: 'b-o1' }, to: { node: 'out', port: 'out-i1' } }
  ];

  const caught = validateLevel(level, nodes, edges).some((issue) => issue.code === 'edge.fanIn');
  const clean = validateLevel(
    { ...level, nodes: ['a', 'b', 'm', 'out'] },
    [...nodes.slice(0, 2), node('m', [port('m', 'i1', 'text'), port('m', 'i2', 'text')], [port('m', 'o1', 'any')]), nodes[2]],
    [
      { id: 'e1', from: { node: 'a', port: 'a-o1' }, to: { node: 'm', port: 'm-i1' } },
      { id: 'e2', from: { node: 'b', port: 'b-o1' }, to: { node: 'm', port: 'm-i2' } },
      { id: 'e3', from: { node: 'm', port: 'm-o1' }, to: { node: 'out', port: 'out-i1' } }
    ]
  ).some((issue) => issue.code === 'edge.fanIn');

  // Типы: num → text запрещено, num → any разрешено.
  const typeCaught = validateLevel(
    { ...level, nodes: ['a', 'out'] },
    [node('a', [], [port('a', 'o1', 'num')]), node('out', [port('out', 'i1', 'text')], [])],
    [{ id: 'e1', from: { node: 'a', port: 'a-o1' }, to: { node: 'out', port: 'out-i1' } }]
  ).some((issue) => issue.code === 'edge.type');
  const typeAny = validateLevel(
    { ...level, nodes: ['a', 'out'] },
    [node('a', [], [port('a', 'o1', 'num')]), node('out', [port('out', 'i1', 'any')], [])],
    [{ id: 'e1', from: { node: 'a', port: 'a-o1' }, to: { node: 'out', port: 'out-i1' } }]
  ).some((issue) => issue.code === 'edge.type');

  console.log(
    `самопроверка правил: fan-in ${caught ? 'ловит' : 'НЕ ЛОВИТ'}, объединение ${clean ? 'НЕ ПРИНИМАЕТ' : 'принимает'}, ` +
      `типы ${typeCaught ? 'ловит' : 'НЕ ЛОВИТ'}/${typeAny ? 'НЕ ПРИНИМАЕТ any' : 'any пропускает'}`
  );
  if (!caught || clean || !typeCaught || typeAny) process.exitCode = 1;
}

selfCheck();

const entries = (await readdir(DATA, { withFileTypes: true })).filter((item) => item.isDirectory() && !item.name.startsWith('tmp-'));
let errors = 0;

/** Обычный режим: валидация JSON-дерева. */
async function validateTree(entryName) {
  const dir = join(DATA, entryName);
  const project = await readJson(join(dir, 'project.json'));
  const issues = validateProject(project);
  const levelIds = new Set(project.levels.map((level) => level.id));

  for (const levelEntry of project.levels) {
    const levelDir = join(dir, 'levels', levelEntry.id);
    const level = await readJson(join(levelDir, 'level.json'));
    const edges = (await readJson(join(levelDir, 'edges.json'))).edges;
    const nodes = [];
    for (const id of level.nodes) {
      nodes.push(await readJson(join(levelDir, 'nodes', id, 'node.json')));
    }
    issues.push(...validateLevel(level, nodes, edges, { levelIds }));
  }

  const bad = issues.filter((issue) => issue.severity === 'error');
  console.log(`${entryName}: уровней ${project.levels.length}, ошибок ${bad.length}, предупреждений ${issues.length - bad.length}`);
  for (const issue of issues) console.log(`  ${issue.severity}: ${issue.code}${issue.edge ? ` [${issue.edge}]` : ''} — ${issue.message}`);
  return bad.length;
}

/**
 * Режим --sqlite: эквивалентность миграции (шаг 7 плана v1.4).
 * Дерево -> БД -> документы; валидатор обязан дать тот же результат,
 * документы — совпасть (index сравнивается как множество: порядок
 * генераторов в БД не хранится).
 */
async function checkSqlite(entryName) {
  const dir = join(DATA, entryName);
  const tree = await readTree(dir);

  const dbPath = join(ROOT, '.cache', 'sqlite-check', `${entryName}.db`);
  await mkdir(join(dbPath, '..'), { recursive: true });
  const db = createDatabase(dbPath);
  writeProject(db, { project: tree.project, levels: tree.levels.map(({ level, nodes, edges }) => ({ level, nodes, edges, files: [] })) });
  const docs = readProject(db);
  db.close();

  const issues = [];
  const validate = (project, levels) => {
    const found = validateProject(project);
    const levelIds = new Set(project.levels.map((level) => level.id));
    for (const { level, nodes, edges } of levels) found.push(...validateLevel(level, nodes, edges, { levelIds }));
    return found.map((issue) => JSON.stringify([issue.code, issue.severity, issue.edge ?? null])).sort();
  };

  const treeIssues = validate(tree.project, tree.levels);
  const dbIssues = validate(docs.project, docs.levels);
  if (JSON.stringify(treeIssues) !== JSON.stringify(dbIssues)) {
    issues.push('результаты валидатора дерева и БД расходятся');
  }

  if (!deepEqual(tree.project, docs.project)) issues.push('project.json не совпадает');
  if (indexOf(tree.index).size !== indexOf(docs.index).size || tree.index.nodes.length !== docs.index.nodes.length) {
    issues.push('index.json расходится по составу');
  }

  let compared = 1;
  for (const source of tree.levels) {
    const restored = docs.levels.find((item) => item.level.id === source.level.id);
    if (!restored) {
      issues.push(`уровень ${source.level.id} потерян`);
      continue;
    }
    compared += 1;
    if (!deepEqual(source.level, restored.level)) issues.push(`level.json ${source.level.id} не совпадает`);
    if (!deepEqual(source.edges, restored.edges)) issues.push(`edges.json ${source.level.id} не совпадает`);
    for (const node of source.nodes) {
      compared += 1;
      const twin = restored.nodes.find((item) => item.id === node.id);
      if (!twin) issues.push(`узел ${node.id} потерян`);
      else if (!deepEqual(node, twin)) issues.push(`node.json ${node.id} не совпадает`);
    }
    compared += source.edges.length;
  }

  const bad = treeIssues.filter((line) => line.includes('"error"')).length;
  console.log(`${entryName}: документов ${compared}, эквивалентность ${issues.length === 0 ? 'ok' : 'FAIL'}, ошибок валидатора ${bad}`);
  for (const issue of issues) console.log(`  FAIL — ${issue}`);
  return issues.length === 0 ? bad : bad + 1;
}

const sqliteMode = process.argv.includes('--sqlite');
for (const entry of entries) {
  errors += sqliteMode ? await checkSqlite(entry.name) : await validateTree(entry.name);
}

if (errors > 0) process.exitCode = 1;
