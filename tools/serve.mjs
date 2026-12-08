import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, rm, readFile, readdir, stat, writeFile, rename } from 'node:fs/promises';
import { existsSync, watch as fsWatch } from 'node:fs';
import { join, normalize, relative, resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './schema.mjs';
import { backup, DatabaseSync } from 'node:sqlite';
import { planTableOps, createTableSql } from '../shared/db/index.ts';
import {
  openDatabase, createProjectDatabase, inTransaction,
  getProjectDoc, getIndexDoc, getLevelDoc, getEdgesDoc, getNodeDoc, getContentFile,
  putNode, deleteNode, putEdges, putLevel, deleteLevel, putProject, renameProject, projectStats,
  putContentFile, syncTableCard, putRun, listRuns
} from './sqlite-docs.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dataRoot = join(root, 'data');
const settingsFile = join(root, 'settings.json');
const args = process.argv.slice(2);
const shouldOpen = args.includes('--open');
const portArg = args.find((item) => /^\d+$/.test(item));
const port = Number(portArg ?? process.env.PORT ?? 8080);
const PORT_TRIES = 10;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.lua': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const NAME = /^[a-z0-9][a-z0-9-]*$/;
// Уровни и узлы — ключи в БД, а не имена файлов: точка в id узла допустима (uninode.gui).
const NAME_SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_BODY = 4 * 1024 * 1024;

/** Схемы читаются один раз: они часть проекта, а не данных. */
const schemas = {};
for (const name of ['node', 'edges', 'level', 'project', 'settings']) {
  schemas[name] = JSON.parse(await readFile(join(root, 'shared', 'schema', `${name}.schema.json`), 'utf8'));
}

/** Тело проверяется по схеме до записи: битое в БД не попадёт. */
function schemaErrors(name, body) {
  return validate(schemas[name], body);
}

function checkSchema(response, name, body) {
  const errors = schemaErrors(name, body);
  if (errors.length === 0) return true;
  const shown = errors.slice(0, 5).join('; ');
  const rest = errors.length > 5 ? ` и ещё ${errors.length - 5}` : '';
  fail(response, 400, `схема ${name}: ${shown}${rest}`);
  return false;
}

function sendJson(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`${JSON.stringify(payload)}\n`);
}

/** Документ данных: прежняя форма, прежний no-cache. */
function sendDoc(response, doc) {
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
  response.end(`${JSON.stringify(doc, null, 2)}\n`);
}

function fail(response, status, message) {
  sendJson(response, status, { ok: false, error: message });
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('тело запроса больше 4 МБ');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) throw new Error('пустое тело запроса');
  return JSON.parse(text);
}

function report(response, target, extra = {}) {
  sendJson(response, 200, { ok: true, path: target.replace(/\\/g, '/'), ...extra });
}

const NODE_ROUTE = /^\/api\/projects\/([^/]+)\/levels\/([^/]+)\/nodes\/([^/]+)$/;
const DB_APPLY_ROUTE = /^\/api\/projects\/([^/]+)\/db\/apply$/;
const EDGES_ROUTE = /^\/api\/projects\/([^/]+)\/levels\/([^/]+)\/edges$/;
const LEVEL_ROUTE = /^\/api\/projects\/([^/]+)\/levels\/([^/]+)$/;
const LEVELS_ROUTE = /^\/api\/projects\/([^/]+)\/levels$/;
const TRANSACTION_ROUTE = /^\/api\/projects\/([^/]+)\/transaction$/;
const BACKUP_ROUTE = /^\/api\/projects\/([^/]+)\/backup$/;
const RUN_ROUTE = /^\/api\/run$/;
const RUNS_ROUTE = /^\/api\/projects\/([^/]+)\/nodes\/([^/]+)\/runs$/;
const BUNDLE_ROUTE = /^\/api\/projects\/([^/]+)\/levels\/([^/]+)\/bundle$/;
const INDEX_ROUTE = /^\/api\/projects\/([^/]+)\/index$/;
const PROJECT_ROUTE = /^\/api\/projects\/([^/]+)$/;

const DATA_DOC = /^\/data\/([^/]+)\/(project\.json|index\.json|levels\/([^/]+)\/(level\.json|edges\.json)|levels\/([^/]+)\/nodes\/([^/]+)\/(node\.json|content\/(.+)))$/;

/**
 * Файлы БД открыты один раз и живут до конца работы сервера.
 * Чтение и запись идут через один и тот же дескриптор.
 */
const databases = new Map();

function dbPath(project) {
  if (!NAME.test(project)) throw new Error(`недопустимый проект: ${project}`);
  return join(dataRoot, `${project}.db`);
}

function getDb(project) {
  let db = databases.get(project);
  if (!db) {
    // node:sqlite создаёт файл при открытии — несуществующий проект не должен рождать пустую БД.
    const target = dbPath(project);
    if (!existsSync(target)) throw new Error(`файла БД нет: ${project}`);
    db = openDatabase(target);
    databases.set(project, db);
  }
  return db;
}

function hasDb(project) {
  if (databases.has(project)) return true;
  try {
    getDb(project);
    return true;
  } catch {
    return false;
  }
}

/**
 * POST /api/projects/<проект>/db/apply: применить поля карточки таблицы
 * к живой базе. Тело { node, db, table, fields }. DDL исполняется на
 * целевой базе (data/<db>.db), карточка и её DDL-файл синхронизируются
 * в базе проекта. Возвращает фактические поля из живой таблицы.
 */
function handleDbApply(response, project, body) {
  if (!hasDb(project)) return fail(response, 404, `проекта ${project} нет`);
  const node = String(body?.node ?? '');
  const dbName = String(body?.db ?? '');
  const table = String(body?.table ?? '');
  const fields = Array.isArray(body?.fields) ? body.fields : null;
  if (!NAME_SAFE.test(node) || !NAME_SAFE.test(dbName) || !NAME_SAFE.test(table)) {
    return fail(response, 400, 'недопустимые узел, база или таблица');
  }
  if (!fields || fields.some((field) => !field || typeof field.name !== 'string' || typeof field.type !== 'string')) {
    return fail(response, 400, 'ожидался список полей { name, type, pk?, fk? }');
  }
  const normalized = fields.map((field) => ({
    name: field.name,
    type: field.type,
    ...(field.pk ? { pk: true } : {}),
    ...(field.fk ? { fk: String(field.fk) } : {})
  }));

  const projectDb = getDb(project);
  if (!getNodeDoc(projectDb, node)) return fail(response, 404, `узла ${node} нет`);
  const nodeCard = getNodeDoc(projectDb, node);
  if (nodeCard.role !== 'data' || nodeCard.preset !== 'source') {
    return fail(response, 400, 'применять можно только к карточке таблицы (узел данных)');
  }

  // Целевая база: для собственного хранилища проекта — уже открытый файл,
  // для чужого (warehouse.db) — открываем на запись.
  let target;
  let closeAfter = false;
  try {
    if (dbName === project) {
      target = projectDb;
    } else {
      const file = join(dataRoot, `${dbName}.db`);
      // Файла может не быть — конструктор базы начинается с пустого файла.
      target = new DatabaseSync(file);
      closeAfter = true;
    }

    const live = target.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all();
    const liveColumns = live.map((column) => ({ name: column.name, type: column.type, pk: column.pk > 0 }));
    const liveFks = target.prepare(`PRAGMA foreign_key_list(${JSON.stringify(table)})`).all()
      .map((fk) => ({ from: fk.from, table: fk.table }));

    const plan = planTableOps(table, liveColumns, liveFks, normalized);
    for (const statement of plan.statements) target.exec(statement);

    // Фактическая схема после применения — источник для карточки.
    const after = target.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all();
    const afterFks = target.prepare(`PRAGMA foreign_key_list(${JSON.stringify(table)})`).all()
      .filter((fk) => fk.table !== table) // самоссылка в карточку не попадает
      .map((fk) => [fk.from, fk.table]);
    const fkByColumn = new Map(afterFks);
    const actual = after.map((column) => ({
      name: column.name,
      type: column.type || '—',
      ...(column.pk > 0 ? { pk: true } : {}),
      ...(fkByColumn.has(column.name) ? { fk: fkByColumn.get(column.name) } : {})
    }));

    const sql = createTableSql(table, actual);
    syncTableCard(projectDb, node, table, actual, sql);
    return sendJson(response, 200, { ok: true, kind: plan.kind, summary: plan.summary, fields: actual, sql });
  } catch (error) {
    return fail(response, 400, `DDL не применён: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (closeAfter) target?.close();
  }
}

/** PUT содержимого узла: правка файла в node_files (скрипты lua, DDL, html). */async function putDataContent(request, response, pathname) {
  const match = pathname.match(/^\/data\/([^/]+)\/levels\/([^/]+)\/nodes\/([^/]+)\/content\/(.+)$/);
  if (!match) {
    fail(response, 404, 'не найдено');
    return;
  }
  const [, project, level, nodeId, rawFile] = match;
  if (!hasDb(project)) {
    fail(response, 404, `проекта ${project} нет`);
    return;
  }
  if (!NAME_SAFE.test(level) || !NAME_SAFE.test(nodeId)) {
    fail(response, 400, 'недопустимый уровень или узел');
    return;
  }
  // Имя файла — плоское, без пути: node_files не каталог.
  const file = rawFile.split('/').pop() ?? '';
  if (!NAME_SAFE.test(file)) {
    fail(response, 400, 'недопустимое имя файла');
    return;
  }
  const db = getDb(project);
  const node = getNodeDoc(db, nodeId);
  if (!node) {
    fail(response, 404, `узла ${nodeId} нет`);
    return;
  }
  const owner = db.prepare('SELECT level_id FROM level_nodes WHERE node_id = ? AND level_id = ?').get(nodeId, level);
  if (!owner) {
    fail(response, 404, `узла ${nodeId} нет на уровне ${level}`);
    return;
  }
  const body = await readBody(request);
  const content = typeof body?.content === 'string' ? body.content : null;
  if (content === null) {
    fail(response, 400, 'ожидался объект { content: "…" }');
    return;
  }
  const saved = putContentFile(db, nodeId, file, content);
  report(response, `data/${project}/levels/${level}/nodes/${nodeId}/content/${file}`, saved);
}

/** Чтение данных по старым адресам: документы собираются из БД на лету. */
async function serveData(response, pathname) {
  const match = pathname.match(DATA_DOC);
  if (!match) {
    fail(response, 404, 'не найдено');
    return;
  }
  const [, project, doc, level1, kindLevel, level2, nodeId, kindNode, contentFile] = match;
  // kindLevel — 'level.json' | 'edges.json', kindNode — 'node.json' | 'content/...'.
  const kind = kindLevel ?? kindNode ?? doc;
  if (!NAME.test(project)) {
    fail(response, 400, `недопустимый проект: ${project}`);
    return;
  }
  if (!hasDb(project)) {
    fail(response, 404, `проекта ${project} нет`);
    return;
  }
  const db = getDb(project);
  const level = level1 ?? level2;

  if (kind === 'project.json') return sendDoc(response, getProjectDoc(db));
  if (kind === 'index.json') return sendDoc(response, getIndexDoc(db));

  if (!NAME_SAFE.test(level) || !NAME_SAFE.test(nodeId)) {
    fail(response, 400, 'недопустимый уровень или узел');
    return;
  }
  if (kind === 'level.json') {
    const doc = getLevelDoc(db, level);
    if (!doc) return fail(response, 404, 'не найдено');
    return sendDoc(response, doc);
  }
  if (kind === 'edges.json') {
    const doc = getEdgesDoc(db, level);
    if (!doc) return fail(response, 404, 'не найдено');
    return sendDoc(response, doc);
  }
  if (kind === 'node.json') {
    const doc = getNodeDoc(db, nodeId);
    if (!doc) return fail(response, 404, 'не найдено');
    return sendDoc(response, doc);
  }

  // Содержимое узла: entry вида content/<файл>.
  const file = getContentFile(db, nodeId, contentFile);
  if (!file) return fail(response, 404, 'не найдено');
  const ext = `.${contentFile.split('.').pop() ?? ''}`;
  response.writeHead(200, { 'content-type': MIME[ext] ?? 'text/plain; charset=utf-8', 'cache-control': 'no-cache' });
  response.end(file.content);
}

/** Список проектов: файлы .db в data/. */
async function listProjects() {
  const entries = await readdir(dataRoot, { withFileTypes: true }).catch(() => []);
  const projects = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
    const project = entry.name.slice(0, -'.db'.length);
    if (!NAME.test(project)) continue;
    try {
      const info = await stat(join(dataRoot, entry.name));
      projects.push({ ...projectStats(getDb(project)), modified: Math.round(info.mtimeMs) });
    } catch {
      // битый файл — не проект
    }
  }
  projects.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  return projects;
}

/** Пустой проект: один корневой уровень без узлов и связей. */
async function createProject(response, body) {
  const id = String(body.id ?? '').trim();
  const name = String(body.name ?? '').trim();
  if (!NAME.test(id)) return fail(response, 400, 'id проекта: строчные латинские буквы, цифры и дефис');
  if (!name) return fail(response, 400, 'у проекта должно быть название');

  const target = dbPath(id);
  try {
    await stat(target);
    return fail(response, 409, `проект ${id} уже есть`);
  } catch {
    // файла нет — создаём
  }

  const levelId = 'l-root';
  const levelName = 'Уровень 1';
  const project = {
    format: 'uninode/1.0',
    id,
    name,
    rootLevel: levelId,
    levels: [{ id: levelId, name: levelName, parent: null, ownerNode: null, atoms: 0 }]
  };
  const level = { id: levelId, name: levelName, parent: null, ownerNode: null, nodes: [], camera: { x: 0, y: 0, k: 1 } };
  if (!checkSchema(response, 'project', project)) return;
  if (!checkSchema(response, 'level', level)) return;

  // Дескриптор закрывается: файл откроется заново при первом обращении через getDb.
  createProjectDatabase(target, project).close();
  return sendJson(response, 201, { ok: true, project, path: relative(root, target).replace(/\\/g, '/') });
}

// ------------------------------------------------------------
// Сторонний проект из файла (Docs/07-API «Сторонний проект из файла»).
// Семантика — импорт-копия: валидация, имя из project_id (коллизия —
// суффикс), project_id копии приводится к имени файла.
// ------------------------------------------------------------

const MAX_IMPORT = 128 * 1024 * 1024;
const IMPORT_TABLES = ['metadata', 'levels', 'level_nodes', 'nodes', 'edges', 'ports', 'params', 'node_files'];

/** Сырое тело без разбора JSON — для загрузки файла проекта из окна браузера. */
async function readRawBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('тело запроса больше лимита');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Имя файла-кандидата: project_id, иначе из имени источника, иначе «imported». */
function importBaseName(metaProjectId, fallbackName) {
  if (NAME.test(String(metaProjectId ?? ''))) return String(metaProjectId);
  const fromName = String(fallbackName ?? '')
    .toLowerCase()
    .replace(/\.db$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return NAME.test(fromName) ? fromName : 'imported';
}

/** Валидация копии проекта и выбор итогового имени. Возвращает id, ошибка — текст для 400. */
function validateImportedCopy(tmp, fallbackName) {
  const db = new DatabaseSync(tmp);
  try {
    let meta;
    try {
      meta = Object.fromEntries(db.prepare('SELECT key, value FROM metadata').all().map((row) => [row.key, row.value]));
    } catch {
      throw new Error('это не проект ПОТОКа: нет таблицы metadata');
    }
    if (!String(meta.format ?? '').startsWith('uninode/') || !meta.project_id || !meta.root_level) {
      throw new Error('это не проект ПОТОКа: в metadata нет format/project_id/root_level');
    }
    const present = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all().map((row) => row.name)
    );
    const missing = IMPORT_TABLES.filter((table) => !present.has(table));
    if (missing.length > 0) throw new Error(`это не проект ПОТОКа: нет таблиц ${missing.join(', ')}`);

    const base = importBaseName(meta.project_id, fallbackName);
    let n = 1;
    let candidate = base;
    while (existsSync(join(dataRoot, `${candidate}.db`))) {
      n += 1;
      candidate = `${base}-${n}`;
    }
    // Инвариант «id = имя файла»: копия, вставленная с суффиксом, меняет project_id.
    if (candidate !== String(meta.project_id)) {
      db.prepare('UPDATE metadata SET value = ? WHERE key = ?').run(candidate, 'project_id');
    }
    return candidate;
  } finally {
    db.close();
  }
}

/** Общая развязка: валидация tmp-копии, установка в data/, ответ со статистикой. */
async function installImportedCopy(response, tmp, fallbackName) {
  try {
    const id = validateImportedCopy(tmp, fallbackName);
    const target = join(dataRoot, `${id}.db`);
    await rm(target, { force: true });
    await rename(tmp, target);
    const stats = projectStats(getDb(id));
    return sendJson(response, 200, { ok: true, path: `data/${id}.db`, project: stats });
  } catch (error) {
    return fail(response, 400, `проект не открыт: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

/** POST /api/projects/import-path {path} — файл на диске: снимок через backup,
 *  чтобы живой файл источника не пострадал и копия была консистентной. */
async function importFromPath(response, body) {
  const raw = String(body?.path ?? '').trim();
  if (!raw) return fail(response, 400, 'укажите path — путь к файлу проекта');
  const source = resolve(raw);
  let info;
  try {
    info = await stat(source);
  } catch {
    return fail(response, 404, `файла нет: ${raw}`);
  }
  if (!info.isFile()) return fail(response, 400, 'это не файл');

  let sourceDb;
  try {
    sourceDb = new DatabaseSync(source, { readOnly: true });
  } catch (error) {
    return fail(response, 400, `файл не открывается как SQLite: ${error instanceof Error ? error.message : String(error)}`);
  }
  const tmp = join(dataRoot, `tmp-import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.db`);
  try {
    await backup(sourceDb, tmp);
  } catch (error) {
    return fail(response, 400, `снимок не сделан: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    sourceDb.close();
  }
  return installImportedCopy(response, tmp, source.split(/[\\/]/).pop());
}

/** POST /api/projects/import — байты файла из окна браузера (x-filename — подсказка имени). */
async function importFromUpload(response, buffer, fallbackName) {
  const tmp = join(dataRoot, `tmp-import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.db`);
  await writeFile(tmp, buffer);
  return installImportedCopy(response, tmp, fallbackName);
}

/** Одна операция транзакции. Все проверки схем сделаны до вызова. */
function applyOperation(db, op) {
  switch (op.op) {
    case 'node':
      return putNode(db, op.level, op.node);
    case 'removeNode':
      return deleteNode(db, op.level, op.node);
    case 'edges':
      return putEdges(db, op.level, op.edges);
    case 'level':
      return putLevel(db, op.level);
    case 'removeLevel':
      return deleteLevel(db, op.level);
    case 'project':
      return putProject(db, op.project);
    default:
      throw new Error(`неизвестная операция: ${op.op}`);
  }
}

/** Набор операций одной транзакцией: свёртка и разворот группы. */
async function handleTransaction(response, project, body) {
  if (!Array.isArray(body.operations)) return fail(response, 400, 'ожидался объект { operations: [...] }');
  if (body.operations.length === 0) return fail(response, 400, 'пустой список операций');

  for (const op of body.operations) {
    if (!op || typeof op !== 'object') return fail(response, 400, 'операция должна быть объектом');
    if (op.op === 'node' && !checkSchema(response, 'node', op.node)) return;
    if (op.op === 'level' && !checkSchema(response, 'level', op.level)) return;
    if (op.op === 'edges') {
      if (!Array.isArray(op.edges)) return fail(response, 400, 'edges: ожидался массив');
      if (!checkSchema(response, 'edges', { edges: op.edges })) return;
    }
    if (op.op === 'project' && !checkSchema(response, 'project', op.project)) return;
  }

  try {
    const db = getDb(project);
    inTransaction(db, () => {
      for (const op of body.operations) applyOperation(db, op);
    });
  } catch (error) {
    return fail(response, 400, `транзакция отклонена: ${error.message}`);
  }
  return sendJson(response, 200, { ok: true, applied: body.operations.length });
}

/** Резервная копия работающего проекта: снимок файла БД. */
async function handleBackup(response, project) {
  if (!hasDb(project)) return fail(response, 404, `проекта ${project} нет`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = join(root, 'backups', project);
  const target = join(dir, `${stamp}.db`);
  await mkdir(dir, { recursive: true });
  const { backup } = await import('node:sqlite');
  await backup(getDb(project), target);
  return report(response, relative(root, target), { project });
}

async function handleApi(request, response, pathname) {
  if (pathname === '/api/dev-events') {
    handleDevEvents(response);
    return;
  }

  if (pathname === '/api/ping') {
    sendJson(response, 200, { ok: true, writable: true, root: relative(root, dataRoot).replace(/\\/g, '/') });
    return;
  }

  if (pathname === '/api/projects') {
    if (request.method === 'GET') return sendJson(response, 200, { ok: true, projects: await listProjects() });
    if (request.method !== 'POST') return fail(response, 405, 'проекты: поддерживаются GET и POST');
    return createProject(response, await readBody(request));
  }

  // Точные маршруты импорта — до PROJECT_ROUTE: иначе «import-path» сойдёт за id проекта.
  if (pathname === '/api/projects/import-path') {
    if (request.method !== 'POST') return fail(response, 405, 'открытие из файла: поддерживается POST');
    return importFromPath(response, await readBody(request));
  }
  if (pathname === '/api/projects/import') {
    if (request.method !== 'POST') return fail(response, 405, 'загрузка проекта: поддерживается POST');
    const buffer = await readRawBody(request, MAX_IMPORT);
    if (buffer.length === 0) return fail(response, 400, 'пустое тело запроса');
    const name = decodeURIComponent(String(request.headers['x-filename'] ?? ''));
    return importFromUpload(response, buffer, name);
  }

  if (pathname === '/api/settings') {
    if (request.method === 'GET') return sendSettings(response);
    if (request.method !== 'PUT') return fail(response, 405, 'настройки: поддерживаются GET и PUT');
    return putSettings(response, await readBody(request));
  }

/** Настройки вида: машинно-локальный settings.json (ADR-0008). Файла нет —
 *  клиент считает настройки свежими и переносит их из старых localStorage-ключей. */
async function sendSettings(response) {
  try {
    const raw = await readFile(settingsFile, 'utf8');
    sendJson(response, 200, { ok: true, settings: JSON.parse(raw) });
  } catch {
    sendJson(response, 200, { ok: true, settings: null });
  }
}

/** Запись атомарная: временный файл свой у каждой записи, затем переименование. */
async function putSettings(response, body) {
  if (!checkSchema(response, 'settings', body)) return;
  // Параллельные PUT не должны делить один tmp: иначе rename второго падает.
  const tmp = `${settingsFile}.${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  try {
    await rename(tmp, settingsFile);
  } catch (error) {
    // Windows: читатель мог держать файл — короткая пауза и повтор.
    if (error.code !== 'EPERM' && error.code !== 'ENOENT') throw error;
    await new Promise((resolve) => setTimeout(resolve, 50));
    await rename(tmp, settingsFile);
  }
  sendJson(response, 200, { ok: true });
}

// ------------------------------------------------------------
// Запуск узла-файла (ADR-0009): preset=lua, код из node_files.
// Обвязка подаёт inbox, собирает outbox и печатает его JSON-ом
// после маркера; всё до маркера — собственный вывод скрипта.
// ------------------------------------------------------------

const RUN_TIMEOUT_MS = 10_000;
const RUN_MARKER = '---POTOK-RESULT---';

function findLua() {
  const candidates = [];
  if (process.env.LUA_BIN) candidates.push(process.env.LUA_BIN);
  if (process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, 'Programs', 'Lua', 'bin', 'lua.exe'));
  candidates.push('lua');
  for (const candidate of candidates) {
    if (candidate === 'lua' || existsSync(candidate)) return candidate;
  }
  return null;
}

function luaQuote(text) {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;
}

/** Значение JSON в литерал таблицы Lua — для передачи inbox без внешних библиотек. */
function luaLiteral(value) {
  if (value === null || value === undefined) return 'nil';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'nil';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return luaQuote(value);
  if (Array.isArray(value)) return `{${value.map(luaLiteral).join(',')}}`;
  if (typeof value === 'object') {
    const parts = Object.entries(value).map(([key, item]) => `[${luaQuote(String(key))}] = ${luaLiteral(item)}`);
    return `{${parts.join(',')}}`;
  }
  return 'nil';
}

const LUA_OUTBOX_SER = `local __ser
__ser = function(v)
  local t = type(v)
  if t == 'nil' then return 'null' end
  if t == 'boolean' then return tostring(v) end
  if t == 'number' then
    if v ~= v or v == math.huge or v == -math.huge then return 'null' end
    return string.format('%.14g', v)
  end
  if t == 'string' then
    return '"' .. v:gsub('[\\\\"%c]', { ['\\\\'] = '\\\\\\\\', ['"'] = '\\\\"', ['\\n'] = '\\\\n', ['\\r'] = '\\\\r', ['\\t'] = '\\\\t' }) .. '"'
  end
  if t == 'table' then
    local n = 0
    for _ in pairs(v) do n = n + 1 end
    if n == 0 then return '[]' end
    local isArr = true
    for k in pairs(v) do
      if type(k) ~= 'number' or k < 1 or k > n or k % 1 ~= 0 then isArr = false break end
    end
    local parts = {}
    if isArr then
      for i = 1, n do parts[i] = __ser(v[i]) end
      return '[' .. table.concat(parts, ',') .. ']'
    end
    for k, val in pairs(v) do parts[#parts + 1] = __ser(tostring(k)) .. ':' .. __ser(val) end
    return '{' .. table.concat(parts, ',') .. '}'
  end
  return '"<' .. t .. '>"'
end`;

function buildHarness(code, inputs) {
  return [
    '-- обвязка ПОТОКа: генерируется на каждый запуск, не часть кода узла',
    LUA_OUTBOX_SER,
    `local __print = print`,
    `inbox = ${luaLiteral(Array.isArray(inputs) ? inputs : [])}`,
    `outbox = {}`,
    `local __ok, __err = pcall(function()`,
    code,
    `end)`,
    `__print('${RUN_MARKER}')`,
    `if __ok then`,
    `  __print(__ser(outbox))`,
    `else`,
    `  __print('ERROR: ' .. tostring(__err))`,
    `  os.exit(1)`,
    `end`
  ].join('\n');
}

function runProcess(exe, args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(exe, args, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message, stdout, stderr });
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve({ ok: !timedOut && exitCode === 0, timedOut, exitCode, stdout, stderr });
    });
  });
}

/** POST /api/run { project, nodeId, inputs? } — исполнить узел-файл и записать результат. */
/** Входы запуска по связям: inbox выравнен по порядку входных портов,
 *  значение берётся у узла-источника (как у константы), нет связи или
 *  значения — nil. Ручной body.inputs имеет приоритет (проверки, отладка). */
function resolveInputs(db, nodeId, levelId) {
  const ports = db.prepare("SELECT port_id FROM ports WHERE node_id = ? AND side = 'in' ORDER BY port_ord").all(nodeId);
  return ports.map((port) => {
    const edge = db
      .prepare('SELECT from_node FROM edges WHERE level_id = ? AND to_node = ? AND to_port = ? LIMIT 1')
      .get(levelId, nodeId, port.port_id);
    if (!edge) return null;
    const row = db.prepare('SELECT value FROM nodes WHERE node_id = ?').get(edge.from_node);
    return row?.value ? JSON.parse(row.value) : null;
  });
}

async function handleRun(response, body) {
  const project = String(body.project ?? '');
  const nodeId = String(body.nodeId ?? '');
  if (!NAME.test(project)) return fail(response, 400, `недопустимый проект: ${project}`);
  if (!hasDb(project)) return fail(response, 404, `проекта ${project} нет`);
  const db = getDb(project);

  const node = getNodeDoc(db, nodeId);
  if (!node) return fail(response, 404, `узла ${nodeId} нет`);
  if (node.preset === 'ai') return fail(response, 400, 'внешний вызов (ai) не запускается из приложения — только из своей среды');
  if (node.preset !== 'lua') return fail(response, 400, `запуск поддерживает только узлы-файлы (preset=lua), получен «${node.preset}»`);
  const entry = node.content?.entry;
  if (!entry) return fail(response, 400, 'у узла не указан файл запуска (content.entry)');
  const file = getContentFile(db, nodeId, entry.replace(/^content\//, ''));
  if (!file) return fail(response, 404, `файла ${entry} нет в узле`);

  let inputs = Array.isArray(body.inputs) ? body.inputs : null;
  let wired = false;
  const levelId =
    typeof body.level === 'string' && body.level
      ? body.level
      : (db.prepare('SELECT level_id FROM nodes WHERE node_id = ?').get(nodeId)?.level_id ?? null);
  if (!inputs) {
    if (!levelId) return fail(response, 400, `узел ${nodeId} не привязан к уровню`);
    inputs = resolveInputs(db, nodeId, levelId);
    wired = true;
  }
  const fed = inputs.filter((item) => item !== null && item !== undefined).length;

  const lua = findLua();
  if (!lua) return fail(response, 500, 'не найден интерпретатор Lua — задайте переменную окружения LUA_BIN');

  const runDir = join(root, '.cache', 'run');
  await mkdir(runDir, { recursive: true });
  const safe = `${project}--${nodeId}`.replace(/[^A-Za-z0-9_-]/g, '_');
  const harnessFile = join(runDir, `${safe}.lua`);
  await writeFile(harnessFile, buildHarness(String(file.content), inputs), 'utf8');

  const started = Date.now();
  const result = await runProcess(lua, [harnessFile], runDir, RUN_TIMEOUT_MS);
  const durationMs = Date.now() - started;

  const markerAt = result.stdout.indexOf(RUN_MARKER);
  const log = (markerAt >= 0 ? result.stdout.slice(0, markerAt) : result.stdout).trim();
  const tail = markerAt >= 0 ? result.stdout.slice(markerAt + RUN_MARKER.length).trim() : '';

  // Каждая попытка исполнения попадает в журнал узла (ADR-0009).
  const recordRun = (status, errorText, outbox) =>
    putRun(db, { nodeId, levelId, durationMs, status, error: errorText, log, inbox: inputs, outbox, wired, fed });

  if (result.timedOut) {
    const message = `превышено время исполнения (${RUN_TIMEOUT_MS / 1000} с)`;
    recordRun('timeout', message, null);
    return fail(response, 504, message);
  }
  if (result.error) {
    const message = `Lua не запустился: ${result.error}`;
    recordRun('error', message, null);
    return sendJson(response, 500, { ok: false, error: message, log });
  }
  if (result.exitCode !== 0) {
    const message = `ошибка исполнения: ${tail.replace(/^ERROR: /, '') || result.stderr.trim() || `код выхода ${result.exitCode}`}`;
    recordRun('error', message, null);
    return sendJson(response, 500, { ok: false, error: message, log });
  }

  let value = null;
  try {
    value = tail ? JSON.parse(tail) : null;
  } catch {
    const message = `результат не разобран: ${tail.slice(0, 200)}`;
    recordRun('error', message, null);
    return sendJson(response, 500, { ok: false, error: message, log });
  }

  let saved = false;
  if (value !== null) {
    // Точечная правка значения: putNode пересоздаёт порты, параметры и
    // node_files, а при запуске менять нужно только результат (value).
    const link = db.prepare('SELECT level_id FROM nodes WHERE node_id = ?').get(nodeId);
    if (link) {
      db.prepare('UPDATE nodes SET value = ? WHERE node_id = ?').run(JSON.stringify(value), nodeId);
      saved = true;
    }
  }

  recordRun('ok', null, value);
  sendJson(response, 200, { ok: true, log, value, saved, durationMs, lua, wired, fed });
}

  if (pathname === '/api/run') {
    if (request.method !== 'POST') return fail(response, 405, 'запуск: поддерживается POST');
    return handleRun(response, await readBody(request));
  }

  const runsMatch = pathname.match(RUNS_ROUTE);
  if (runsMatch) {
    const [, project, nodeId] = runsMatch;
    if (request.method !== 'GET') return fail(response, 405, 'журнал прогона: поддерживается GET');
    if (!NAME.test(project)) return fail(response, 400, `недопустимый проект: ${project}`);
    if (!hasDb(project)) return fail(response, 404, `проекта ${project} нет`);
    const db = getDb(project);
    if (!getNodeDoc(db, nodeId)) return fail(response, 404, `узла ${nodeId} нет`);
    return sendJson(response, 200, { ok: true, runs: listRuns(db, nodeId) });
  }

  // Уровень одним запросом: производные статусы групп читают БД на сервере,
  // поэтому исчезнувший уровень (отмена свёртки) не даёт 404 в консоли браузера.
  const bundleMatch = pathname.match(BUNDLE_ROUTE);
  if (bundleMatch) {
    const [, project, level] = bundleMatch;
    if (request.method !== 'GET') return fail(response, 405, 'уровень целиком: поддерживается GET');
    if (!NAME.test(project) || !NAME_SAFE.test(level)) return fail(response, 400, 'недопустимый проект или уровень');
    if (!hasDb(project)) return fail(response, 404, `проекта ${project} нет`);
    const db = getDb(project);
    const levelDoc = getLevelDoc(db, level);
    if (!levelDoc) return sendJson(response, 200, { ok: false, error: `уровня ${level} нет` });
    const nodes = levelDoc.nodes.map((nodeId) => getNodeDoc(db, nodeId));
    if (nodes.some((node) => !node)) return sendJson(response, 200, { ok: false, error: `у уровня ${level} не дочитаны узлы` });
    const edges = getEdgesDoc(db, level);
    return sendJson(response, 200, { ok: true, level: levelDoc, nodes, edges: edges?.edges ?? [] });
  }

  let match = pathname.match(BACKUP_ROUTE);
  if (match) {
    if (request.method !== 'POST') return fail(response, 405, 'резервная копия: поддерживается POST');
    return handleBackup(response, match[1]);
  }

  match = pathname.match(TRANSACTION_ROUTE);
  if (match) {
    if (request.method !== 'POST') return fail(response, 405, 'транзакция: поддерживается POST');
    return handleTransaction(response, match[1], await readBody(request));
  }

  match = pathname.match(DB_APPLY_ROUTE);
  if (match) {
    if (request.method !== 'POST') return fail(response, 405, 'применение DDL: поддерживается POST');
    const body = await readBody(request);
    return handleDbApply(response, match[1], body);
  }

  match = pathname.match(NODE_ROUTE);
  if (match) {
    const [, project, level, node] = match;
    if (!hasDb(project)) return fail(response, 404, `проекта ${project} нет`);
    const db = getDb(project);

    if (request.method === 'PUT') {
      const body = await readBody(request);
      if (body.id !== node) return fail(response, 400, `id в теле (${body.id}) не совпадает с адресом (${node})`);
      if (!checkSchema(response, 'node', body)) return;
      if (!getLevelDoc(db, level)) return fail(response, 404, `уровня ${level} нет`);
      putNode(db, level, body);
      return report(response, `data/${project}/levels/${level}/nodes/${node}/node.json`);
    }
    if (request.method === 'DELETE') {
      deleteNode(db, level, node);
      return report(response, `data/${project}/levels/${level}/nodes/${node}/node.json`, { deleted: true });
    }
    return fail(response, 405, 'узел: поддерживаются PUT и DELETE');
  }

  match = pathname.match(EDGES_ROUTE);
  if (match) {
    const [, project, level] = match;
    if (request.method !== 'PUT') return fail(response, 405, 'связи: поддерживается PUT');
    const body = await readBody(request);
    if (!Array.isArray(body.edges)) return fail(response, 400, 'ожидался объект { edges: [...] }');
    if (!checkSchema(response, 'edges', body)) return;
    putEdges(getDb(project), level, body.edges);
    return report(response, `data/${project}/levels/${level}/edges.json`, { edges: body.edges.length });
  }

  match = pathname.match(LEVEL_ROUTE);
  if (match) {
    const [, project, level] = match;
    if (!hasDb(project)) return fail(response, 404, `проекта ${project} нет`);
    const db = getDb(project);

    if (request.method === 'DELETE') {
      deleteLevel(db, level);
      return report(response, `data/${project}/levels/${level}/level.json`, { deleted: true });
    }
    if (request.method !== 'PUT') return fail(response, 405, 'уровень: поддерживаются PUT и DELETE');

    const body = await readBody(request);
    if (body.id !== level) return fail(response, 400, `id в теле (${body.id}) не совпадает с адресом (${level})`);
    if (!checkSchema(response, 'level', body)) return;
    putLevel(db, body);
    return report(response, `data/${project}/levels/${level}/level.json`);
  }

  match = pathname.match(LEVELS_ROUTE);
  if (match) {
    const [, project] = match;
    if (request.method !== 'POST') return fail(response, 405, 'создание уровня: поддерживается POST');
    const body = await readBody(request);
    if (!NAME.test(body.id ?? '')) return fail(response, 400, 'у уровня должен быть id вида l-name');
    if (!NAME.test(project)) return fail(response, 400, `недопустимый проект: ${project}`);
    if (!checkSchema(response, 'level', body)) return;
    putLevel(getDb(project), body);
    return report(response, `data/${project}/levels/${body.id}/level.json`);
  }

  match = pathname.match(INDEX_ROUTE);
  if (match) {
    const [, project] = match;
    if (request.method !== 'PUT') return fail(response, 405, 'индекс: поддерживается PUT');
    // Индекс выводится из БД (level_nodes + nodes), отдельного файла больше нет.
    // Запрос принимается и подтверждается, чтобы очередь клиента не менялась.
    const body = await readBody(request);
    if (!Array.isArray(body.nodes)) return fail(response, 400, 'ожидался объект { nodes: [...] }');
    if (!NAME.test(project)) return fail(response, 400, `недопустимый проект: ${project}`);
    return report(response, `data/${project}/index.json`, { nodes: body.nodes.length });
  }

  match = pathname.match(PROJECT_ROUTE);
  if (match) {
    const [, project] = match;
    if (!NAME.test(project)) return fail(response, 400, `недопустимый проект: ${project}`);
    if (!hasDb(project)) return fail(response, 404, `проекта ${project} нет`);
    const db = getDb(project);

    if (request.method === 'DELETE') {
      db.close();
      databases.delete(project);
      await rm(dbPath(project), { force: true });
      return sendJson(response, 200, { ok: true, deleted: true, path: `data/${project}.db` });
    }

    if (request.method === 'PATCH') {
      const body = await readBody(request);
      const name = String(body.name ?? '').trim();
      if (!name) return fail(response, 400, 'у проекта должно быть название');
      renameProject(db, name);
      return report(response, `data/${project}.db`, { name });
    }

    if (request.method !== 'PUT') return fail(response, 405, 'проект: поддерживаются PUT, PATCH и DELETE');
    const body = await readBody(request);
    if (body.id !== project) return fail(response, 400, `id в теле (${body.id}) не совпадает с адресом (${project})`);
    if (!Array.isArray(body.levels)) return fail(response, 400, 'в манифесте нет списка уровней');
    if (!checkSchema(response, 'project', body)) return;
    putProject(db, body);
    return report(response, `data/${project}.db`, { levels: body.levels.length });
  }

  return fail(response, 404, `неизвестный маршрут API: ${pathname}`);
}

async function handle(request, response) {
  try {
    const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
    let pathname = decodeURIComponent(url.pathname);

    if (pathname.startsWith('/api/')) {
      await handleApi(request, response, pathname);
      return;
    }

    if (pathname.startsWith('/data/')) {
      if (request.method === 'PUT') {
        await putDataContent(request, response, pathname);
        return;
      }
      await serveData(response, pathname);
      return;
    }

    if (pathname.startsWith('/.cache') || pathname.startsWith('/backups')) {
      response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('служебный каталог закрыт');
      return;
    }

    if (pathname.endsWith('/')) pathname += 'index.html';

    // Интерфейс v1 отдаётся из сборки v1/dist (vite build); остальное — из корня проекта.
    const filePath = pathname === '/v1' || pathname.startsWith('/v1/')
      ? normalize(join(root, 'v1', 'dist', pathname.slice(4) || '/'))
      : normalize(join(root, pathname));
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('за пределы каталога нельзя');
      return;
    }

    const info = await stat(filePath);
    if (info.isDirectory()) {
      response.writeHead(302, { location: `${pathname}/` });
      response.end();
      return;
    }

    const data = await readFile(filePath);
    response.writeHead(200, {
      'content-type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-cache'
    });
    response.end(data);
  } catch (error) {
    const status = error.code === 'ENOENT' ? 404 : error instanceof SyntaxError ? 400 : 500;
    const message = status === 404 ? 'не найдено' : status === 400 ? 'некорректный JSON' : error.message;
    if (status === 500) console.error(`${request.method} ${request.url}: ${error.message}`);
    if (response.headersSent) return;
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(message);
  }
}

/** Порт занят: узнать, не наш ли это сервер, чтобы второе окно не понадобилось. */
async function probe(candidate) {
  try {
    const response = await fetch(`http://127.0.0.1:${candidate}/api/ping`, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.ok === true && body.root === 'data' ? body : null;
  } catch {
    return null;
  }
}

/** Один сервер на порт. Занятый порт возвращает null, а не роняет процесс. */
function listenOn(candidate) {
  return new Promise((resolveListen, rejectListen) => {
    const server = createServer(handle);
    // Долгие паузы между запросами (пауза пользователя, прогон smoke-тестов):
    // тайм-аут keep-alive по умолчанию (5 с) устраивает гонку с переиспользованием
    // сокета в браузере — запрос уходит в момент закрытия соединения и виснет,
    // если фильтр антивируса не пропускает закрытие. Держим соединение дольше.
    server.keepAliveTimeout = 72_000;
    server.headersTimeout = 73_000;
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') resolveListen(null);
      else rejectListen(error);
    });
    server.once('listening', () => resolveListen(server));
    server.listen(candidate, '127.0.0.1');
  });
}

/** Автообновление окна разработки: после пересборки v1/dist подписчики
 *  перезагружают страницу. Подписчик в HTML подшивает vite-плагин в dev-сборке. */
const reloadClients = new Set();
let reloadTimer = null;

function handleDevEvents(response) {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive'
  });
  response.write('retry: 2000\n\n');
  reloadClients.add(response);
  response.on('close', () => reloadClients.delete(response));
}

function watchDist() {
  try {
    fsWatch(join(root, 'v1', 'dist'), { recursive: true }, () => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        for (const response of reloadClients) response.write('event: reload\ndata: v1/dist\n\n');
      }, 120);
    });
  } catch {
    // v1/dist ещё не собрана — наблюдать нечего, подписчики просто не получат событий
  }
}

function openWindow(url) {
  const child = spawn(process.execPath, [join(root, 'tools', 'open.mjs'), url], { detached: true, stdio: 'ignore' });
  child.unref();
}

function announce(actual, reused) {
  const base = `http://localhost:${actual}`;
  if (reused) {
    console.log(`сервер уже работает: ${base}/`);
  } else {
    console.log(`ПОТОК · ${base}/`);
    console.log(`хаб версий: ${base}/index.html`);
    console.log(`v1:        ${base}/v1/index.html`);
    console.log(`запись:    PUT /api/projects/<проект>/levels/<уровень>/nodes/<узел>`);
  }

  if (shouldOpen) openWindow(`${base}/v1/`);
  else if (reused) console.log('окно не открываю: npm run open');
}

for (let step = 0; step < PORT_TRIES; step += 1) {
  const candidate = port + step;
  const server = await listenOn(candidate);
  if (server) {
    watchDist();
    announce(candidate, false);
    break;
  }
  if (await probe(candidate)) {
    announce(candidate, true);
    break;
  }
  if (step === PORT_TRIES - 1) {
    console.error(`порты ${port}–${port + PORT_TRIES - 1} заняты чужими приложениями`);
    process.exit(1);
  }
  console.log(`порт ${candidate} занят другим приложением, беру ${candidate + 1}`);
}
