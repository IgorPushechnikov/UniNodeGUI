import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './schema.mjs';

/**
 * Проверка схем: сначала сам валидатор, потом все файлы data/.
 * Схемы — часть проекта, поэтому проверка идёт без сети и зависимостей.
 */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const schemas = {};
for (const name of ['node', 'edges', 'level', 'project', 'presets', 'settings', 'db-templates']) {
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
// Роль файлового узла: набор закрыт; «только у preset=source» проверяет БД
// (CHECK в project.sql), ручной валидатор if/then не поддерживает.
check('роль проходит', validate(schemas.node, { ...node, role: 'data' }).length === 0);
check('неверная роль ловится', validate(schemas.node, { ...node, role: 'справка' }).length >= 1);
// Порт на конце схемы не требует: у ref-связи концов без порта. Требование
// порта для port-связей проверяет рантайм-валидатор (shared/validation/level.ts).
check('связь с концами без портов проходит', validate(schemas.edges, { edges: [{ id: 'e-1', from: { node: 'a' }, to: { node: 'b', port: 'p' } }] }).length === 0);
check('камера с нулевым масштабом', validate(schemas.level, { id: 'l', name: 'L', nodes: [], camera: { x: 0, y: 0, k: 0 } }).length === 1);
check('формат проекта', validate(schemas.project, { format: 'uninode/2', id: 'p', name: 'P', rootLevel: 'l', levels: [{ id: 'l', name: 'L', parent: null }] }).length === 1);

// Задание узла (ADR-0009): статус обязателен, набор значений закрыт.
check('узел с заданием проходит', validate(schemas.node, { ...node, task: { status: 'active' } }).length === 0);
check('задание с заметкой проходит', validate(schemas.node, { ...node, task: { status: 'todo', note: 'ждёт курс' } }).length === 0);
check('задание без статуса ловится', validate(schemas.node, { ...node, task: { note: 'без статуса' } }).length >= 1);
check('неверный статус ловится', validate(schemas.node, { ...node, task: { status: 'пауза' } }).length >= 1);
check('число вместо заметки ловится', validate(schemas.node, { ...node, task: { status: 'done', note: 5 } }).length >= 1);

// Каталог пресетов: схема ловит форму, уникальность id — отдельная самопроверка.
const presetRecord = {
  id: 'op',
  title: 'Операция',
  description: 'Чистое преобразование.',
  icon: '⚙',
  color: 'op',
  effect: 'pure',
  ports: { in: 1, out: 1 }
};
const presetCatalog = { format: 'uninode-presets/1.0', presets: [presetRecord] };
check('каталог пресетов проходит', validate(schemas.presets, presetCatalog).length === 0);
check('пресет без описания ловится', validate(schemas.presets, { ...presetCatalog, presets: [{ ...presetRecord, description: undefined }] }).length === 1);
check('неизвестное поведение пресета ловится', validate(schemas.presets, { ...presetCatalog, presets: [{ ...presetRecord, effect: 'магия' }] }).length === 1);
check('отрицательное число портов ловится', validate(schemas.presets, { ...presetCatalog, presets: [{ ...presetRecord, ports: { in: -1, out: 1 } }] }).length === 1);
check('пустой каталог ловится', validate(schemas.presets, { format: 'uninode-presets/1.0', presets: [] }).length === 1);

/** Схема не выражает уникальность id — проверяется отдельно. */
function duplicateIds(presets) {
  const seen = new Set();
  const dupes = [];
  for (const preset of presets) {
    if (seen.has(preset.id)) dupes.push(preset.id);
    seen.add(preset.id);
  }
  return dupes;
}
check('уникальные id проходят проверку дубликатов', duplicateIds(presetCatalog.presets).length === 0);
check('повторный id в каталоге ловится', duplicateIds([...presetCatalog.presets, presetRecord]).length === 1);

// Настройки вида: settings.json (ADR-0008) — форма и границы размеров панелей.
const settings = {
  preferences: { grid: true, minimap: true, hints: true, protocol: false, railWidth: 262, inspectorWidth: 330, protocolHeight: 132 },
  bookmarks: ['l-1'],
  openTabs: { warehouse: ['l-1', 'l-2'] }
};
check('валидные настройки проходят', validate(schemas.settings, settings).length === 0);
check('узкая панель ловится', validate(schemas.settings, { ...settings, preferences: { ...settings.preferences, railWidth: 100 } }).length === 1);
check('лишнее поле настроек ловится', validate(schemas.settings, { ...settings, theme: 'dark' }).length === 1);
check('строка в закладках ловится', validate(schemas.settings, { ...settings, bookmarks: [42] }).length === 1);
check('вкладки не-массивом ловятся', validate(schemas.settings, { ...settings, openTabs: { warehouse: 'l-1' } }).length === 1);

// Типы домена не должны расходиться со схемами (генератор — tools/gen-types.mjs).
const regenCheck = spawnSync(process.execPath, [join(ROOT, 'tools', 'gen-types.mjs'), '--check'], { encoding: 'utf8' });
check('domain.ts соответствует схемам', regenCheck.status === 0);

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
let files = 0;
let bad = 0;
const report = (path, errors) => {
  files += 1;
  if (errors.length === 0) return;
  bad += 1;
  console.log(`FAIL ${relative(ROOT, path).replace(/\\/g, '/')} — ${errors.slice(0, 3).join('; ')}`);
};

const presetsFile = join(ROOT, 'shared', 'presets', 'presets.json');
report(presetsFile, validate(schemas.presets, await readJson(presetsFile)));

// Каталог шаблонов БД: схема плюс живая связка «у шаблона есть payload».
const dbTemplates = await readJson(join(ROOT, 'shared', 'presets', 'db-templates.json'));
report(join(ROOT, 'shared', 'presets', 'db-templates.json'), validate(schemas['db-templates'], dbTemplates));
check(
  'у каждого шаблона БД есть поле, поля или sql',
  dbTemplates.categories.every((category) =>
    category.items.every((item) => item.field || item.fields || item.sql)
  )
);
check(
  'у шаблонов полей и таблиц нет sql, у индексов и триггеров нет полей',
  dbTemplates.categories.every((category) =>
    category.items.every((item) =>
      (category.id === 'field' || category.id === 'table')
        ? !item.sql
        : !item.field && !item.fields
    )
  )
);

const settingsFile = join(ROOT, 'settings.json');
if (existsSync(settingsFile)) report(settingsFile, validate(schemas.settings, await readJson(settingsFile)));

// Проекты в data/ лежат в SQLite: их документы проверяет check-data
// валидатором интерфейса, схемы применяются при записи через API.

console.log(`\nсамопроверок: ${total}, провалено: ${failed}`);
console.log(`файлов проверено: ${files}, с ошибками: ${bad}`);
if (failed > 0 || bad > 0) process.exitCode = 1;
