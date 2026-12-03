import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLevel, validateProject } from '../shared/validation/index.js';

/** Проверка данных всех проектов теми же правилами, что и в интерфейсе. */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DATA = join(ROOT, 'data');

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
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

const entries = await readdir(DATA, { withFileTypes: true });
let errors = 0;

for (const entry of entries) {
  if (!entry.isDirectory()) continue;
  const dir = join(DATA, entry.name);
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
  console.log(`${entry.name}: уровней ${project.levels.length}, ошибок ${bad.length}, предупреждений ${issues.length - bad.length}`);
  for (const issue of issues) console.log(`  ${issue.severity}: ${issue.code}${issue.edge ? ` [${issue.edge}]` : ''} — ${issue.message}`);
  errors += bad.length;
}

if (errors > 0) process.exitCode = 1;
