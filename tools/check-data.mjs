import { readdir, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLevel, validateProject } from '../shared/validation/index.ts';
import { createDatabase, writeProject, readProject, openDatabase } from './sqlite-docs.mjs';

/**
 * Проверка данных всех проектов. Источник правды — БД data/<проект>.db;
 * JSON в data/ больше не хранится. Для каждой БД:
 * 1) валидация документов теми же правилами, что и в интерфейсе;
 * 2) круговорот БД -> документы -> чистая БД -> документы: всё должно
 *    совпасть (гарантия, что запись не теряет и не портит данные).
 */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DATA = join(ROOT, 'data');

/** Равенство без учёта порядка ключей: документы писали разные руки. */
function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sortValue(item)]));
  }
  return value;
}
const deepEqual = (a, b) => JSON.stringify(sortValue(a)) === JSON.stringify(sortValue(b));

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

const dbFiles = (await readdir(DATA, { withFileTypes: true }))
  .filter((item) => item.isFile() && item.name.endsWith('.db') && !item.name.startsWith('tmp-'))
  .map((item) => item.name.replace(/\.db$/, ''));

let errors = 0;

for (const project of dbFiles) {
  const db = openDatabase(join(DATA, `${project}.db`));
  const docs = readProject(db);

  const validate = (docs) => {
    const found = validateProject(docs.project);
    const levelIds = new Set(docs.project.levels.map((level) => level.id));
    for (const { level, nodes, edges } of docs.levels) found.push(...validateLevel(level, nodes, edges, { levelIds }));
    return found;
  };
  const issues = validate(docs);

  // Круговорот: те же документы в чистую БД — прочтённое должно совпасть.
  const roundtripPath = join(ROOT, '.cache', 'data-check', `${project}.db`);
  await mkdir(join(roundtripPath, '..'), { recursive: true });
  const twin = createDatabase(roundtripPath);
  writeProject(twin, docs);
  const back = readProject(twin);
  twin.close();

  let compared = 1;
  if (!deepEqual(docs.project, back.project)) issues.push({ code: 'roundtrip.project', severity: 'error', message: 'project.doc не совпадает' });
  if (!deepEqual(docs.index, back.index)) issues.push({ code: 'roundtrip.index', severity: 'error', message: 'index расходится' });
  for (const source of docs.levels) {
    compared += 1;
    const restored = back.levels.find((item) => item.level.id === source.level.id);
    if (!restored) {
      issues.push({ code: 'roundtrip.level', severity: 'error', message: `уровень ${source.level.id} потерян` });
      continue;
    }
    if (!deepEqual(source, restored)) issues.push({ code: 'roundtrip.level', severity: 'error', message: `уровень ${source.level.id} не совпадает` });
  }

  const bad = issues.filter((issue) => issue.severity === 'error');
  const nodes = docs.levels.reduce((sum, level) => sum + level.nodes.length, 0);
  const files = docs.levels.reduce((sum, level) => sum + level.files.length, 0);
  console.log(
    `${project}: уровней ${docs.levels.length}, узлов ${nodes}, файлов ${files}, документов ${compared}, ` +
      `круговорот ${bad.some((issue) => issue.code.startsWith('roundtrip')) ? 'FAIL' : 'ok'}, ошибок валидатора ${bad.filter((issue) => !issue.code.startsWith('roundtrip')).length}`
  );
  for (const issue of issues) console.log(`  ${issue.severity}: ${issue.code} — ${issue.message}`);
  errors += bad.length;
  db.close();
}

if (errors > 0) process.exitCode = 1;
