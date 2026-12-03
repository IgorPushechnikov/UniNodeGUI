import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Догфудинг: паспорта module.json по всем папкам собираются
 * в проект UniNode «Карта интерфейса v1» и открываются тем же интерфейсом.
 */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(ROOT, 'data', 'uninode-gui');
const SKIP = new Set(['data', 'node_modules', '.git', 'Docs', 'My_Node_Instance']);

const GROUP_ORDER = ['Корень', 'Общие', 'Ядро', 'Сцена', 'Правка', 'Оболочка', 'Инструменты'];
const GROUP_COLOR = {
  'Корень': 'note',
  'Общие': 'lua',
  'Ядро': 'op',
  'Сцена': 'group',
  'Правка': 'merge',
  'Оболочка': 'const',
  'Инструменты': 'ai'
};

async function findManifests(dir) {
  const found = [];

  try {
    const raw = await readFile(join(dir, 'module.json'), 'utf8');
    found.push({ path: dir, module: JSON.parse(raw) });
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`${dir}/module.json: ${error.message}`);
  }

  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP.has(entry.name)) continue;
    found.push(...(await findManifests(join(dir, entry.name))));
  }

  return found;
}

async function writeJson(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

const manifests = await findManifests(ROOT);
const byId = new Map();
for (const item of manifests) {
  const id = item.module.id;
  if (byId.has(id)) throw new Error(`Повторный id модуля: ${id}`);
  byId.set(id, item);
}

const groups = new Map();
for (const item of manifests) {
  const group = item.module.group ?? item.module.id.split('.')[0];
  if (!groups.has(group)) groups.set(group, []);
  groups.get(group).push(item);
}

const orderedGroups = [...groups.keys()].sort((a, b) => {
  const left = GROUP_ORDER.indexOf(a);
  const right = GROUP_ORDER.indexOf(b);
  return (left === -1 ? 99 : left) - (right === -1 ? 99 : right) || a.localeCompare(b, 'ru');
});

const positions = new Map();
orderedGroups.forEach((group, column) => {
  const items = groups.get(group).slice().sort((a, b) => a.module.id.localeCompare(b.module.id));
  items.forEach((item, row) => {
    positions.set(item.module.id, {
      x: 360 + column * 340,
      y: Math.round((row - (items.length - 1) / 2) * 118)
    });
  });
});

const nodes = [];
const edges = [];
const unknown = [];
let sequence = 0;

for (const item of manifests) {
  const module = item.module;
  const deps = (module.depends ?? []).filter((dep) => {
    if (byId.has(dep)) return true;
    unknown.push(`${module.id} → ${dep}`);
    return false;
  });
  const group = module.group ?? module.id.split('.')[0];

  nodes.push({
    id: module.id,
    title: module.name,
    preset: 'op',
    contract: {
      in: deps.map((dep, index) => ({ id: `${module.id}-i${index + 1}`, name: dep, type: 'any' })),
      out: [{ id: `${module.id}-o1`, name: 'экспорт', type: 'any' }]
    },
    params: [],
    content: { note: module.role },
    behavior: { effect: 'pure', deterministic: true },
    view: { icon: '◆', color: GROUP_COLOR[group] ?? 'op' },
    childLevel: null,
    position: positions.get(module.id)
  });

  deps.forEach((dep, index) => {
    edges.push({
      id: `e-modules-${++sequence}`,
      from: { node: dep, port: `${dep}-o1` },
      to: { node: module.id, port: `${module.id}-i${index + 1}` }
    });
  });
}

const level = {
  id: 'l-modules',
  name: 'Карта интерфейса v1',
  parent: null,
  ownerNode: null,
  nodes: nodes.map((node) => node.id),
  camera: { x: 0, y: 0, k: 0.9 }
};

const project = {
  format: 'uninode/1.0',
  id: 'uninode-gui',
  name: 'Карта интерфейса v1',
  rootLevel: level.id,
  levels: [{ id: level.id, name: level.name, parent: null, ownerNode: null, atoms: nodes.length }]
};

const index = {
  nodes: nodes.map((node) => ({ id: node.id, level: level.id, title: node.title, preset: node.preset }))
};

await rm(OUT, { recursive: true, force: true });
await writeJson(join(OUT, 'project.json'), project);
await writeJson(join(OUT, 'index.json'), index);

const levelDir = join(OUT, 'levels', level.id);
await writeJson(join(levelDir, 'level.json'), level);
await writeJson(join(levelDir, 'edges.json'), { edges });

for (const node of nodes) {
  await writeJson(join(levelDir, 'nodes', node.id, 'node.json'), node);
}

console.log(`модулей: ${nodes.length}, групп: ${orderedGroups.length}, связей: ${edges.length}`);
if (unknown.length > 0) console.warn(`не найдены зависимости:\n${unknown.join('\n')}`);
console.log(`записано: ${OUT}`);
