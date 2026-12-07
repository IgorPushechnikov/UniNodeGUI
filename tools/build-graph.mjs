import { readdir, readFile, stat, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, writeProject, readProject } from './sqlite-docs.mjs';

/**
 * Догфудинг: паспорта module.json по всем папкам собираются в проект
 * UniNode «Карта интерфейса v1» и открываются тем же интерфейсом.
 * Модуль — групповой узел с фасадом (входы — зависимости, выходы — экспорт),
 * внутри уровня модуля — по узлу на каждый файл папки: текст файла лежит
 * в node_files (пресет «файл»), связи строятся из реальных импортов кода.
 * Пишется сразу в БД.
 */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DB_PATH = join(ROOT, 'data', 'uninode-gui.db');
const SKIP_DIRS = new Set(['data', 'node_modules', '.git', 'Docs', 'My_Node_Instance', '.cache', 'dist']);
const SKIP_FILES = new Set(['module.json', 'package-lock.json']);  // lock-файл — шум сборки
// Документация в схему не входит: README, KODA и подобные — текстовые документы,
// а не участники алгоритма; заметке с отсылом место в паспорте модуля.
const TEXT_EXTS = new Set(['.ts', '.js', '.mjs', '.css', '.html', '.json', '.sql', '.lua']);

/** Роль файлового узла: код / конфигурация / данные. */
function fileRole(name) {
  if (name === 'settings.json') return 'data';           // пользовательские данные приложения
  if (name === 'vite.config.ts') return 'conf';          // конфигурация сборки
  const ext = name.slice(name.lastIndexOf('.'));
  if (ext === '.json' || ext === '.sql') return 'conf';  // схемы формата, манифесты
  return 'code';
}

/** Ссылки html-файла: подключаемые скрипты и стили. Внешние и data-URI — мимо. */
function parseHtmlRefs(text) {
  const refs = [];
  for (const match of text.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/g)) {
    refs.push({ spec: match[1], kind: 'script' });
  }
  for (const match of text.matchAll(/<link\b[^>]*>/g)) {
    if (!/\brel=["']stylesheet["']/.test(match[0])) continue;
    const href = match[0].match(/\bhref=["']([^"']+)["']/);
    if (href) refs.push({ spec: href[1], kind: 'style' });
  }
  return refs
    .filter((ref) => !/^(data:|https?:|\/\/)/.test(ref.spec))
    .map((ref) => ({ ...ref, spec: ref.spec.startsWith('.') || ref.spec.startsWith('@') ? ref.spec : `./${ref.spec}` }));
}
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
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    found.push(...(await findManifests(join(dir, entry.name))));
  }

  return found;
}

/** Файлы папки модуля: имя, текст, строки, размер. Только текстовые расширения. */
async function moduleFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || SKIP_FILES.has(entry.name)) continue;
    if (!TEXT_EXTS.has(entry.name.slice(entry.name.lastIndexOf('.')))) continue;
    const path = join(dir, entry.name);
    const text = await readFile(path, 'utf8');
    files.push({ name: entry.name, path, text, lines: text.split('\n').length, bytes: (await stat(path)).size });
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

/** Импорты исходника: статические с символами, побочные и динамические. */
function parseImports(text) {
  const bySpec = new Map();
  const push = (spec, symbols) => {
    if (!bySpec.has(spec)) bySpec.set(spec, new Set());
    for (const symbol of symbols) bySpec.get(spec).add(symbol);
  };

  const named = /import\s+(?:type\s+)?([\w$*\s,{}]+?)\s*from\s*['"]([^'"]+)['"]/g;
  for (const [, clause, spec] of text.matchAll(named)) {
    const symbols = [];
    const braces = clause.match(/\{([^}]*)\}/);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '').trim();
        if (name) symbols.push(name);
      }
    } else {
      const def = clause.replace(/type\s+/g, '').trim().split(',')[0].trim();
      if (def && /[\w$]/.test(def)) symbols.push(def);
    }
    push(spec, symbols);
  }
  for (const [, spec] of text.matchAll(/import\s*['"]([^'"]+)['"]/g)) push(spec, []);
  for (const [, spec] of text.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) push(spec, []);
  // Реэкспорт — тоже зависимость: индексные файлы связывают модуль через export ... from.
  for (const [, clause, spec] of text.matchAll(/export\s+(?:type\s+)?(\*|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g)) {
    const symbols = [];
    const braces = clause.match(/\{([^}]*)\}/);
    if (braces) {
      for (const part of braces[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '').trim();
        if (name) symbols.push(name);
      }
    }
    push(spec, symbols);
  }

  return [...bySpec.entries()].map(([spec, symbols]) => ({ spec, symbols: [...symbols] }));
}

/** Экспортируемые имена файла: объявления, export { ... }, export * as. */
function parseExports(text) {
  const names = new Set();
  for (const [, name] of text.matchAll(/export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|type|interface|enum)\s+([\w$]+)/g)) names.add(name);
  for (const [, braces] of text.matchAll(/export\s*\{([^}]*)\}(?!\s*from)/g)) {
    for (const part of braces.split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '').trim();
      if (name) names.add(name);
    }
  }
  for (const [, name] of text.matchAll(/export\s*\*\s+as\s+([\w$]+)/g)) names.add(name);
  return [...names];
}

/** Спецификатор импорта в путь файла репозитория: относительные пути и алиасы Vite. */
function resolveImport(spec, fromFile, fileSet) {
  let base = null;
  if (spec.startsWith('@shared/')) base = resolve(ROOT, 'shared', spec.slice('@shared/'.length));
  else if (spec.startsWith('@app/')) base = resolve(ROOT, 'v1/app', spec.slice('@app/'.length));
  else if (spec.startsWith('.')) base = resolve(dirname(fromFile), spec);
  else return null;

  const stem = base.replace(/\.(js|mjs)$/, '');
  const candidates = [
    base, `${base}.ts`, `${stem}.ts`, `${base}.js`, `${base}.mjs`,
    `${base}.json`, `${base}.css`, `${base}.html`,
    join(base, 'index.ts'), join(base, 'index.js')
  ];
  return candidates.find((candidate) => fileSet.has(candidate)) ?? null;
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
      x: 360 + column * 360,
      y: Math.round((row - (items.length - 1) / 2) * 130)
    });
  });
});

const levelIdOf = (moduleId) => `l-mod-${moduleId.replace(/\./g, '-')}`;

// Проход 1: файлы всех модулей и множество путей для разрешения импортов.
const ownerOfDir = new Map(manifests.map((item) => [item.path, item.module.id]));
const filesByModule = new Map();
const fileSet = new Set();
for (const item of manifests) {
  const files = await moduleFiles(item.path);
  filesByModule.set(item.module.id, files);
  for (const file of files) fileSet.add(file.path);
}

const ownerOfFile = (path) => {
  let dir = dirname(path);
  while (true) {
    if (ownerOfDir.has(dir)) return ownerOfDir.get(dir);
    if (dir === ROOT) return null;
    dir = dirname(dir);
  }
};

// Проход 2: импорты каждого файла -> связи файл-файл и агрегат модуль-модуль.
const crossMap = new Map(); // `${dep}\u0000${importer}` -> Set имён символов
let intraEdgeCount = 0;
const importsByFile = new Map();
for (const [moduleId, files] of filesByModule) {
  for (const file of files) {
    const resolved = [];
    for (const { spec, symbols } of parseImports(file.text)) {
      const target = resolveImport(spec, file.path, fileSet);
      if (!target || target === file.path) continue;
      const owner = ownerOfFile(target);
      if (!owner) continue;
      resolved.push({ target, owner, symbols });
      if (owner === moduleId) continue;
      const key = `${owner}\u0000${moduleId}`;
      if (!crossMap.has(key)) crossMap.set(key, new Set());
      for (const symbol of symbols) crossMap.get(key).add(symbol);
    }
    importsByFile.set(file.path, resolved);
    intraEdgeCount += resolved.filter((item) => item.owner === moduleId).length;
  }
}

const exportsByFile = new Map();
for (const files of filesByModule.values()) {
  for (const file of files) exportsByFile.set(file.path, parseExports(file.text));
}

const aggDepsOf = (moduleId) => {
  const deps = new Map(); // dep -> Set символов
  for (const [key, symbols] of crossMap) {
    const [dep, importer] = key.split('\u0000');
    if (importer === moduleId) deps.set(dep, symbols);
  }
  return deps;
};

const unknown = [];
const rootNodes = [];
const rootEdges = [];
const levels = [];
const filesPayload = []; // node_files по уровням: [{ nodeId, name, mime, content }]
let fileCount = 0;

const mimeOf = (name) => {
  if (name.endsWith('.html')) return 'text/html';
  if (name.endsWith('.css')) return 'text/css';
  if (name.endsWith('.json')) return 'application/json';
  if (name.endsWith('.md')) return 'text/markdown';
  return 'text/plain';
};

for (const item of manifests) {
  const module = item.module;
  const moduleDeps = (module.depends ?? []).filter((dep) => {
    if (byId.has(dep)) return true;
    unknown.push(`${module.id} → ${dep}`);
    return false;
  });
  const exportsList = module.exports ?? [];
  const group = module.group ?? module.id.split('.')[0];
  const color = GROUP_COLOR[group] ?? 'op';
  const childId = levelIdOf(module.id);

  // Фасад: входы — заявленные зависимости плюс реально найденные импортами,
  // выходы — экспорты (или один обобщённый «экспорт»).
  const aggDeps = aggDepsOf(module.id);
  const depList = [...moduleDeps];
  for (const dep of [...aggDeps.keys()].sort()) {
    if (!depList.includes(dep)) depList.push(dep);
  }
  const inPorts = depList.map((dep, index) => ({ id: `${module.id}-i${index + 1}`, name: dep, type: 'any' }));
  const outPorts = exportsList.length > 0
    ? exportsList.map((name, index) => ({ id: `${module.id}-o${index + 1}`, name, type: 'any' }))
    : [{ id: `${module.id}-o1`, name: 'экспорт', type: 'any' }];

  rootNodes.push({
    id: module.id,
    title: module.name,
    preset: 'group',
    contract: { in: inPorts, out: outPorts },
    content: { note: module.role ?? '' },
    behavior: { effect: 'pure', deterministic: true },
    view: { icon: '◆', color },
    childLevel: childId,
    position: positions.get(module.id)
  });

  // Связи на корне: зависимость -> модуль. Исходящий порт — экспорт, символ
  // которого реально импортируется, иначе первый выходной порт.
  depList.forEach((dep, index) => {
    const depModule = byId.get(dep);
    const symbols = aggDeps.get(dep);
    let outPortId = `${dep}-o1`;
    if (symbols) {
      const match = exportsList.findIndex((name) => symbols.has(name));
      if (match !== -1) outPortId = `${dep}-o${match + 1}`;
    }
    rootEdges.push({
      id: `e-${dep}-${module.id}`,
      from: { node: dep, port: outPortId },
      to: { node: module.id, port: `${module.id}-i${index + 1}` }
    });
  });

  // Функциональные связи из паспорта (kind='ref'): код — данные, точка входа,
  // генерация. Не импорты — семантику утверждает человек в module.json.
  const refTargets = new Set();
  for (const link of module.links ?? []) {
    if (!byId.has(link.to)) {
      unknown.push(`${module.id} → ${link.to} (функциональная связь)`);
      continue;
    }
    if (link.to === module.id || refTargets.has(link.to)) continue;
    refTargets.add(link.to);
    rootEdges.push({
      id: `r-${module.id}-${link.to}`,
      from: { node: module.id },
      to: { node: link.to },
      kind: 'ref',
      label: link.label
    });
  }

  // Внутри модуля: границы фасада (входы = зависимости, выходы = экспорты)
  // и по узлу на каждый файл папки: текст в node_files, связи из импортов.
  const files = filesByModule.get(module.id);
  fileCount += files.length;

  // Парсимые ссылки html (kind='ref'): скрипты и стили. Декларативное поле
  // links в паспорте остаётся только для непарсимого — код—данные, генерация.
  for (const file of files) {
    if (!file.name.endsWith('.html')) continue;
    for (const ref of parseHtmlRefs(file.text)) {
      const target = resolveImport(ref.spec, file.path, fileSet);
      if (!target) {
        unknown.push(`${module.id}: ${file.name} → ${ref.spec} (ссылка не найдена)`);
        continue;
      }
      const owner = ownerOfFile(target);
      if (!owner || owner === module.id || refTargets.has(owner)) continue;
      refTargets.add(owner);
      rootEdges.push({
        id: `r-${module.id}-${owner}`,
        from: { node: module.id },
        to: { node: owner },
        kind: 'ref',
        label: ref.kind === 'style' ? 'подключает стили' : 'точка входа'
      });
    }
  }


  const nameOfPath = new Map(files.map((file) => [file.path, file.name]));
  const nodeIdOfPath = new Map(files.map((file) => [file.path, `${module.id}--${file.name}`]));
  const boundaryInId = `${module.id}-in`;
  const boundaryOutId = `${module.id}-out`;

  // Входные порты файла: по одному на каждый импорт — файл своего модуля
  // или зависимость (порт называется id модуля, как на фасаде).
  const portKeyOfFile = new Map(); // `${файл}\u0000${цель|dep:<модуль>}` -> id порта
  const fileNodes = files.map((file, index) => {
    const id = `${module.id}--${file.name}`;
    const imports = importsByFile.get(file.path) ?? [];
    const sameModule = imports.filter((item) => item.owner === module.id);
    const depOwners = [...new Set(imports.filter((item) => item.owner !== module.id).map((item) => item.owner))];
    const slots = [
      ...sameModule.map((item) => ({ key: item.target, name: nameOfPath.get(item.target) ?? item.target })),
      ...depOwners.map((owner) => ({ key: `dep:${owner}`, name: owner }))
    ];
    const inPortsFile = slots.length > 0
      ? slots.map((slot, portIndex) => {
          portKeyOfFile.set(`${file.path}\u0000${slot.key}`, `${id}-i${portIndex + 1}`);
          return { id: `${id}-i${portIndex + 1}`, name: slot.name, type: 'any' };
        })
      : [{ id: `${id}-i1`, name: 'контекст', type: 'any' }];

    filesPayload.push({
      nodeId: id,
      name: file.name,
      mime: mimeOf(file.name),
      content: file.text
    });

    return {
      id,
      title: file.name,
      preset: 'source',
      role: fileRole(file.name),
      contract: {
        in: inPortsFile,
        out: [{ id: `${id}-o1`, name: 'результат', type: 'any' }]
      },
      content: { entry: `content/${file.name}`, note: `строк: ${file.lines}` },
      behavior: { effect: 'pure', deterministic: true },
      view: { icon: '▪', color },
      position: { x: 120 + (index % 4) * 190, y: 300 + Math.floor(index / 4) * 110 }
    };
  });

  const innerEdges = [];
  let edgeNumber = 0;
  const addEdge = (from, to) => {
    edgeNumber += 1;
    innerEdges.push({ id: `x-${module.id}-${edgeNumber}`, from, to });
  };

  for (const file of files) {
    // Импорт своего модуля: файл-источник кормит импортёра.
    const depFed = new Set(); // одна связь от границы на пару «файл + модуль-зависимость»
    for (const item of importsByFile.get(file.path) ?? []) {
      if (item.owner === module.id) {
        addEdge(
          { node: nodeIdOfPath.get(item.target), port: `${nodeIdOfPath.get(item.target)}-o1` },
          { node: nodeIdOfPath.get(file.path), port: portKeyOfFile.get(`${file.path}\u0000${item.target}`) }
        );
        continue;
      }
      // Импорт чужого модуля: зависимость входит через границу «вход».
      if (depFed.has(item.owner)) continue;
      const depIndex = depList.indexOf(item.owner);
      if (depIndex === -1) continue;
      depFed.add(item.owner);
      addEdge(
        { node: boundaryInId, port: `${module.id}-i${depIndex + 1}` },
        { node: nodeIdOfPath.get(file.path), port: portKeyOfFile.get(`${file.path}\u0000dep:${item.owner}`) }
      );
    }
  }

  // Экспорт наружу: у каждого выходного порта фасада — файл, объявляющий
  // символ (или реэкспортирующий его через индекс). Без списка экспортов
  // наружу идёт индексный файл модуля, если он есть.
  const declared = new Map();
  const reexported = new Map();
  for (const file of files) {
    for (const name of exportsByFile.get(file.path) ?? []) {
      if (!declared.has(name)) declared.set(name, file);
    }
  }
  for (const file of files) {
    for (const item of importsByFile.get(file.path) ?? []) {
      if (item.owner === module.id) continue;
      for (const name of item.symbols) {
        if (!declared.has(name) && !reexported.has(name)) reexported.set(name, file);
      }
    }
  }
  if (exportsList.length > 0) {
    exportsList.forEach((name, index) => {
      const source = declared.get(name) ?? reexported.get(name);
      if (!source) return;
      addEdge(
        { node: nodeIdOfPath.get(source.path), port: `${nodeIdOfPath.get(source.path)}-o1` },
        { node: boundaryOutId, port: `${module.id}-o${index + 1}` }
      );
    });
  } else {
    const indexFile = files.find((file) => file.name === 'index.ts' || file.name === 'index.mjs');
    if (indexFile) {
      addEdge(
        { node: nodeIdOfPath.get(indexFile.path), port: `${nodeIdOfPath.get(indexFile.path)}-o1` },
        { node: boundaryOutId, port: `${module.id}-o1` }
      );
    }
  }

  const innerNodes = [
    {
      id: `${module.id}-in`,
      title: 'вход',
      preset: 'boundary',
      boundary: 'in',
      contract: { in: [], out: inPorts },
      behavior: { effect: 'pure', deterministic: true },
      view: { icon: '→', color },
      position: { x: 120, y: 120 }
    },
    {
      id: `${module.id}-out`,
      title: 'выход',
      preset: 'boundary',
      boundary: 'out',
      contract: { in: outPorts, out: [] },
      behavior: { effect: 'pure', deterministic: true },
      view: { icon: '←', color },
      position: { x: 480, y: 120 }
    },
    ...fileNodes
  ];

  levels.push({
    level: {
      id: childId,
      name: module.name,
      parent: 'l-modules',
      ownerNode: module.id,
      nodes: innerNodes.map((node) => node.id),
      camera: { x: 0, y: 0, k: 0.85 }
    },
    nodes: innerNodes,
    edges: innerEdges,
    files: filesPayload.splice(0, filesPayload.length)
  });
}

// ------------------------------------------------------------
// Узлы данных: файл SQLite = база данных. Схема читается из живого файла
// (обратный инжиниринг, как pgAdmin ERD) — до пересоздания uninode-gui.db:
// у пересозданного файла та же схема шаблона, но читать до rm надёжнее.
// ------------------------------------------------------------

const dataDbs = [];
{
  let entries = [];
  try {
    entries = await readdir(join(ROOT, 'data'));
  } catch {}
  for (const name of entries.filter((item) => item.endsWith('.db') && !item.startsWith('tmp-')).sort()) {
    const reader = new DatabaseSync(join(ROOT, 'data', name), { readOnly: true });
    const tables = reader.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map((row) => ({
        name: row.name,
        sql: row.sql,
        columns: reader.prepare(`PRAGMA table_info(${JSON.stringify(row.name)})`).all()
          .map((col) => ({ name: col.name, type: col.type, pk: col.pk > 0 })),
        fks: reader.prepare(`PRAGMA foreign_key_list(${JSON.stringify(row.name)})`).all()
          .map((fk) => ({ from: fk.from, to: fk.to, table: fk.table }))
      }));
    const views = reader.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name").all();
    reader.close();
    dataDbs.push({ name, tables, views });
  }
}

const dbNodeId = (file) => `data-${file.name.replace(/\.db$/, '')}`;
const dbLevelId = (file) => `l-data-${file.name.replace(/\.db$/, '')}`;

// Раскрытие узла БД: уровень с таблицами-карточками (DDL в node_files,
// как в окне схемы данных Access) и FK-связями от родителя к потомку.
for (const file of dataDbs) {
  const nodeId = dbNodeId(file);
  const childId = dbLevelId(file);
  const tableNodes = [];
  const tableEdges = [];
  const portByTable = new Map();

  for (const [index, table] of file.tables.entries()) {
    const id = `${nodeId}--${table.name}`;
    const pkColumns = table.columns.filter((col) => col.pk);
    const outPorts = pkColumns.length > 0
      ? pkColumns.map((col, i) => ({ id: `${id}-o${i + 1}`, name: col.name, type: 'any' }))
      : [{ id: `${id}-o1`, name: 'строки', type: 'any' }];
    const fkColumns = [...new Set(table.fks.map((fk) => fk.from))];
    const inPorts = fkColumns.map((col, i) => ({ id: `${id}-i${i + 1}`, name: col, type: 'any' }));
    portByTable.set(table.name, { id, outPorts, inPorts, pkColumns, fkColumns });
    const fkTargets = new Map(table.fks.map((fk) => [fk.from, fk.table]));

    tableNodes.push({
      id,
      title: table.name,
      preset: 'source',
      role: 'data',
      fields: table.columns.map((col) => ({
        name: col.name,
        type: col.type || '—',
        ...(col.pk ? { pk: true } : {}),
        ...(fkTargets.has(col.name) ? { fk: fkTargets.get(col.name) } : {})
      })),
      contract: { in: inPorts, out: outPorts },
      content: {
        entry: `content/${table.name}.sql`,
        note: `таблица; полей: ${table.columns.length}${table.fks.length ? `, ссылок: ${table.fks.length}` : ''}`
      },
      behavior: { effect: 'pure', deterministic: true },
      view: { icon: '▦', color: 'const' },
      position: { x: 120 + (index % 4) * 230, y: 160 + Math.floor(index / 4) * 150 }
    });
    filesPayload.push({ nodeId: id, name: `${table.name}.sql`, mime: 'text/plain', content: `${table.sql};` });
  }

  // FK: от родителя (колонка PK) к потомку (колонка FK) — поток «строки родителя
  // питают ссылку потомка». Порт потомка ищется по колонке FK.
  for (const table of file.tables) {
    const child = portByTable.get(table.name);
    for (const fk of table.fks) {
      const parent = portByTable.get(fk.table);
      // Самоссылка (levels.parent_id → levels) не рисуется: связь узла с собой.
      if (!parent || !child || parent.id === child.id) continue;
      const inPort = child.inPorts.find((port) => port.name === fk.from);
      const outPort = parent.outPorts.find((port) => port.name === fk.to) ?? parent.outPorts[0];
      if (!inPort || !outPort) continue;
      tableEdges.push({
        id: `e-${parent.id}-${child.id}-${fk.from}`,
        from: { node: parent.id, port: outPort.id },
        to: { node: child.id, port: inPort.id }
      });
    }
  }

  // Представления — узлы без связей: SQL в node_files, читается в инспекторе.
  const viewNodes = file.views.map((view, index) => ({
    id: `${nodeId}--${view.name}`,
    title: view.name,
    preset: 'source',
    role: 'data',
    contract: { in: [], out: [] },
    content: { entry: `content/${view.name}.sql`, note: 'представление' },
    behavior: { effect: 'read', deterministic: true },
    view: { icon: '▥', color: 'note' },
    position: { x: 120 + index * 230, y: 620 }
  }));
  for (const view of file.views) {
    filesPayload.push({ nodeId: `${nodeId}--${view.name}`, name: `${view.name}.sql`, mime: 'text/plain', content: `${view.sql};` });
  }

  levels.push({
    level: { id: childId, name: `БД ${file.name}`, parent: 'l-modules', ownerNode: nodeId, nodes: [...tableNodes, ...viewNodes].map((node) => node.id), camera: { x: 0, y: 0, k: 0.85 } },
    nodes: [...tableNodes, ...viewNodes],
    edges: tableEdges,
    files: filesPayload.splice(0, filesPayload.length)
  });
}

// Узлы БД на корне, правым столбцом от модулей; ref-связи — из модулей,
// чей код реально упоминает файл хранилища.
const dataX = 360 + orderedGroups.length * 360;
dataDbs.forEach((file, index) => {
  const nodeId = dbNodeId(file);
  rootNodes.push({
    id: nodeId,
    title: file.name,
    preset: 'source',
    role: 'data',
    contract: { in: [], out: [{ id: `${nodeId}-o1`, name: 'база', type: 'any' }] },
    content: { note: `SQLite-хранилище: таблиц ${file.tables.length}, представлений ${file.views.length}` },
    behavior: { effect: 'pure', deterministic: true },
    view: { icon: '▤', color: 'const' },
    childLevel: dbLevelId(file),
    position: { x: dataX, y: index % 2 === 0 ? -65 : 65 }
  });
  for (const [moduleId, files] of filesByModule) {
    if (!files.some((f) => f.text.includes(file.name))) continue;
    rootEdges.push({
      id: `r-${moduleId}-${nodeId}`,
      from: { node: moduleId },
      to: { node: nodeId },
      kind: 'ref',
      label: 'работает с хранилищем'
    });
  }
});

const rootLevel = {
  id: 'l-modules',
  name: 'Карта интерфейса v1',
  parent: null,
  ownerNode: null,
  nodes: rootNodes.map((node) => node.id),
  camera: { x: 0, y: 0, k: 0.9 }
};

const project = {
  format: 'uninode/1.0',
  id: 'uninode-gui',
  name: 'Карта интерфейса v1',
  rootLevel: rootLevel.id,
  levels: [
    { id: rootLevel.id, name: rootLevel.name, parent: null, ownerNode: null, atoms: rootNodes.length },
    ...levels.map(({ level }) => ({
      id: level.id,
      name: level.name,
      parent: level.parent,
      ownerNode: level.ownerNode,
      atoms: level.nodes.length
    }))
  ]
};

await rm(DB_PATH, { force: true });
const db = createDatabase(DB_PATH);
writeProject(db, {
  project,
  levels: [{ level: rootLevel, nodes: rootNodes, edges: rootEdges, files: [] }, ...levels]
});
const built = readProject(db);
db.close();

const crossCount = [...crossMap.keys()].length;
console.log(
  `модулей: ${rootNodes.length}, групп: ${orderedGroups.length}, файлов на схеме: ${fileCount}, ` +
  `связей: ${intraEdgeCount} между файлами, ${crossCount} между модулями (плюс depends без импортов), уровней: ${built.levels.length}`
);
if (unknown.length > 0) console.warn(`не найдены зависимости:\n${unknown.join('\n')}`);
console.log(`записано: ${DB_PATH}`);
