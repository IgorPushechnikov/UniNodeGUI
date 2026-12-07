import { cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, getNodeDoc } from './sqlite-docs.mjs';

/**
 * Дымовой тест конструктора БД: применение DDL карточки к живой базе.
 * Работает по API запущенного сервера на копии проекта (data/tmp-dbapply.db),
 * демо-данные не трогаются — временные файлы удаляются в конце.
 */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASE = process.argv[2] ?? 'http://localhost:8080';
const PROJECT = 'tmp-dbapply';
const TARGET = 'tmp-dbapply-live';

const source = join(ROOT, 'data', 'warehouse.db');
if (!existsSync(source)) throw new Error('нет data/warehouse.db — сначала node tools/migrate-sqlite.mjs');

let passed = 0;
let failed = 0;
const ok = (name, condition, extra = '') => {
  if (condition) {
    passed += 1;
    console.log(`ok   ${name}`);
  } else {
    failed += 1;
    console.error(`fail ${name}${extra ? `: ${extra}` : ''}`);
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Чтение схемы на свежем соединении: держащееся соединение node:sqlite
 * после чужой перестройки таблиц (DROP+RENAME) отдаёт пустой
 * foreign_key_list для таблиц, созданных позже. Продукт этим не затронут —
 * сервер читает схему на собственном соединении сразу после exec.
 */
async function freshRead(reader) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(ROOT, 'data', `${TARGET}.db`));
  try {
    return reader(db);
  } finally {
    db.close();
  }
}

async function call(path, body) {
  const response = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

// Подготовка: чистые временные базы, копия проекта, узел-карточка.
for (const name of [PROJECT, TARGET]) {
  await fetch(`${BASE}/api/projects/${name}`, { method: 'DELETE' }).catch(() => {});
  await sleep(300);
}
await cp(source, join(ROOT, 'data', `${PROJECT}.db`));
const projectDb = openDatabase(join(ROOT, 'data', `${PROJECT}.db`));
projectDb.prepare("UPDATE metadata SET value = ? WHERE key = 'project_id'").run(PROJECT);
projectDb
  .prepare(
    "INSERT INTO nodes (node_id, level_id, title, preset, pos_x, pos_y, role) VALUES ('data-live--orders','l-accept','Заказы','source',100,100,'data')"
  )
  .run();

const levelDb = openDatabase(join(ROOT, 'data', `${TARGET}.db`));
const liveColumns = () =>
  levelDb.prepare('PRAGMA table_info(orders)').all().map((column) => ({ name: column.name, type: column.type, pk: column.pk > 0 }));

const APPLY = `/api/projects/${PROJECT}/db/apply`;
const FIELDS_BASE = [
  { name: 'id', type: 'INTEGER', pk: true },
  { name: 'item', type: 'TEXT' },
  { name: 'qty', type: 'INTEGER' }
];

// 1. Негатив: узел не карточка таблицы.
const wrongNode = await call(APPLY, { node: 'l-accept-1-n1', db: TARGET, table: 'orders', fields: FIELDS_BASE });
ok('негатив: не карточка таблицы -> 400', wrongNode.status === 400, `status ${wrongNode.status}`);

// 2. Негатив: поле без типа.
const badField = await call(APPLY, { node: 'data-live--orders', db: TARGET, table: 'orders', fields: [{ name: 'id' }] });
ok('негатив: поле без типа -> 400', badField.status === 400, `status ${badField.status}`);

// 3. Создание таблицы.
const create = await call(APPLY, { node: 'data-live--orders', db: TARGET, table: 'orders', fields: FIELDS_BASE });
ok('create: ok', create.status === 200 && create.body.kind === 'create', JSON.stringify(create.body));
ok('create: колонки на живой базе', JSON.stringify(liveColumns()) === JSON.stringify([
  { name: 'id', type: 'INTEGER', pk: true },
  { name: 'item', type: 'TEXT', pk: false },
  { name: 'qty', type: 'INTEGER', pk: false }
]), JSON.stringify(liveColumns()));

// 4. ALTER: добавление колонки.
const alter = await call(APPLY, {
  node: 'data-live--orders',
  db: TARGET,
  table: 'orders',
  fields: [...FIELDS_BASE, { name: 'price', type: 'REAL' }]
});
ok('alter: добавление price', alter.body.kind === 'alter' && liveColumns().some((column) => column.name === 'price'), JSON.stringify(alter.body));

// 5. ALTER: распознанное переименование (price сохраняется — иначе это честный rebuild).
const rename = await call(APPLY, {
  node: 'data-live--orders',
  db: TARGET,
  table: 'orders',
  fields: FIELDS_BASE.map((field) => (field.name === 'qty' ? { name: 'amount', type: 'INTEGER' } : field)).concat({ name: 'price', type: 'REAL' })
});
ok('alter: qty → amount', rename.body.kind === 'alter' && !liveColumns().some((column) => column.name === 'qty'), JSON.stringify(rename.body));

// 6. REBUILD: смена типа существующей колонки.
const rebuild = await call(APPLY, {
  node: 'data-live--orders',
  db: TARGET,
  table: 'orders',
  fields: FIELDS_BASE.map((field) => (field.name === 'item' ? { name: 'item', type: 'INTEGER' } : field))
});
ok('rebuild: item TEXT → INTEGER', rebuild.body.kind === 'rebuild' && liveColumns().find((column) => column.name === 'item')?.type === 'INTEGER', JSON.stringify(rebuild.body));

// 7. Синхронизация карточки: поля по фактической схеме, порт PK наружу, DDL-файл.
const card = getNodeDoc(projectDb, 'data-live--orders');
const cardFields = card?.fields ?? [];
ok('карточка: поля по фактической схеме', cardFields.length === 3 && cardFields.find((field) => field.name === 'item')?.type === 'INTEGER', JSON.stringify(cardFields));
const ports = projectDb
  .prepare("SELECT side, name FROM ports WHERE node_id = 'data-live--orders' ORDER BY side, port_ord")
  .all();
ok('карточка: порт PK наружу', ports.some((port) => port.side === 'out' && port.name === 'id'), JSON.stringify(ports));
const ddl = projectDb.prepare("SELECT content FROM node_files WHERE node_id = 'data-live--orders' AND name = 'orders.sql'").get();
ok('карточка: DDL в node_files', typeof ddl?.content === 'string' && ddl.content.includes('CREATE TABLE'), String(ddl?.content).slice(0, 40));

// 8. FK: вторая таблица со ссылкой; порт order_id появляется на карточке-родителе.
const fk = await call(APPLY, {
  node: 'data-live--orders',
  db: TARGET,
  table: 'order_items',
  fields: [
    { name: 'id', type: 'INTEGER', pk: true },
    { name: 'order_id', type: 'INTEGER', fk: 'orders' }
  ]
});
const liveFks = await freshRead((db) =>
  db.prepare('PRAGMA foreign_key_list(order_items)').all().map((row) => [row.from, row.table])
);
ok('fk: REFERENCES на живой базе', fk.status === 200 && JSON.stringify(liveFks) === JSON.stringify([['order_id', 'orders']]), `${fk.status} ${JSON.stringify(fk.body)} / live: ${JSON.stringify(liveFks)}`);

// 9. Уборка: свои дескрипторы закрываются, временные базы снимаются через API
// (сервер держит свои открытыми — DELETE у него закрывает и удаляет файл).
levelDb.close();
projectDb.close();
await fetch(`${BASE}/api/projects/${PROJECT}`, { method: 'DELETE' });
await fetch(`${BASE}/api/projects/${TARGET}`, { method: 'DELETE' });
await sleep(300);
ok('уборка: временные базы удалены', !existsSync(join(ROOT, 'data', `${PROJECT}.db`)) && !existsSync(join(ROOT, 'data', `${TARGET}.db`)));

console.log(`\nпроверок: ${passed + failed}, провалено: ${failed}`);
process.exit(failed ? 1 : 0);
