/**
 * Документы проекта поверх SQLite (ADR-0006).
 *
 * Один модуль на все преобразования «JSON-документ <-> строки таблиц»:
 * им пользуются миграция, экспорт, сервер и проверка эквивалентности.
 * Формы документов в точности прежние (node.json, edges.json, level.json,
 * project.json, index.json) — интерфейс и валидатор ничего не знают о БД.
 *
 * Ключевой приём: сервер отдаёт документы по старым адресам, собирая их
 * из БД на лету, поэтому load.js не меняется.
 *
 * Порядок узлов уровня живёт в level_nodes, а не в nodes.ord: список
 * уровня приходит к серверу раньше строк узлов (сначала POST /levels,
 * потом PUT узлов), поэтому состав уровня нельзя держать на узлах.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'shared', 'schema', 'project.sql');

/** Новый файл БД по шаблону project.sql. Существующий файл стирается. */
export function createDatabase(dbPath) {
  rmSync(dbPath, { force: true });
  const db = new DatabaseSync(dbPath);
  db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
  return db;
}

/** Существующий файл БД. */
export function openDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  // v1.2 (ADR-0009): колонки планирования. Старые БД получают их ALTER'ом;
  // CHECK в ALTER не переносится — целостность значения держит схема node.json.
  for (const ddl of ['ALTER TABLE nodes ADD COLUMN task_status TEXT', 'ALTER TABLE nodes ADD COLUMN task_note TEXT', 'ALTER TABLE nodes ADD COLUMN role TEXT']) {
    try {
      db.exec(ddl);
    } catch {
      // колонка уже есть
    }
  }
  // Журнал прогонов: в шаблоне он есть, старые файлы получают его без пересоздания.
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
        run_id       INTEGER PRIMARY KEY,
        node_id      TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
        level_id     TEXT,
        started_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        duration_ms  INTEGER NOT NULL DEFAULT 0,
        status       TEXT NOT NULL CHECK (status IN ('ok', 'error', 'timeout')),
        error        TEXT,
        log          TEXT,
        inbox_json   TEXT,
        outbox_json  TEXT,
        wired        INTEGER NOT NULL DEFAULT 1 CHECK (wired IN (0, 1)),
        fed          INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_runs_node ON runs(node_id, run_id);
  `);
  // Функциональные связи (kind='ref'): порты становятся nullable, добавляются
  // kind и label. NOT NULL в SQLite не ослабить — таблица перестраивается.
  // Представления на edges снимаем: после DROP таблицы RENAME перепарсивает
  // схему и падает на «no such table», поэтому восстанавливаем их в конце.
  const edgeCols = db.prepare('PRAGMA table_info(edges)').all();
  const fromPort = edgeCols.find((column) => column.name === 'from_port');
  const hasEdgesNew = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'edges_new'").get() !== undefined;
  const viewSqls = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view'").all()
    .filter((view) => /\bedges\b/.test(view.sql));
  // Прерванная перестройка: edges_new уже наполнена, edges исчезла —
  // доводим до конца (drop представления, rename, возврат представлений).
  if (!edgeCols.length && hasEdgesNew) {
    db.exec(`${viewSqls.map((view) => `DROP VIEW IF EXISTS ${view.name};`).join(' ')}`);
    db.exec('ALTER TABLE edges_new RENAME TO edges;');
    for (const view of viewSqls) db.exec(view.sql);
  } else if (fromPort?.notnull) {
    db.exec(`DROP TABLE IF EXISTS edges_new; ${viewSqls.map((view) => `DROP VIEW IF EXISTS ${view.name};`).join(' ')}`);
    db.exec(`
      CREATE TABLE edges_new (
          edge_id    TEXT PRIMARY KEY,
          level_id   TEXT NOT NULL REFERENCES levels(level_id) ON DELETE CASCADE,
          ord        INTEGER NOT NULL DEFAULT 0,
          from_node  TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
          from_port  TEXT,
          to_node    TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
          to_port    TEXT,
          CHECK (from_node <> to_node)
      );
      INSERT INTO edges_new (edge_id, level_id, ord, from_node, from_port, to_node, to_port)
          SELECT edge_id, level_id, ord, from_node, from_port, to_node, to_port FROM edges;
      DROP TABLE edges;
      ALTER TABLE edges_new RENAME TO edges;
    `);
    for (const view of viewSqls) db.exec(view.sql);
  }
  for (const ddl of ['ALTER TABLE edges ADD COLUMN kind TEXT', 'ALTER TABLE edges ADD COLUMN label TEXT']) {
    try {
      db.exec(ddl);
    } catch {
      // колонка уже есть
    }
  }
  return db;
}

/**
 * Транзакция: функция либо целиком применяется, либо целиком откатывается.
 * Реентерабельна: операция внутри групповой транзакции не открывает
 * свою BEGIN, а присоединяется к внешней — откат остаётся общим.
 */
export function inTransaction(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// ------------------------------------------------------------
// Запись: полный проект (миграция)
// ------------------------------------------------------------

/**
 * Полная запись проекта одной транзакцией. Ожидает пустую БД
 * (свежую из createDatabase): перезапись делает вызывающий код,
 * пересоздавая файл, — так миграция идемпотентна.
 *
 * docs — { project, levels: [{ level, nodes, edges, files }] },
 * где level/nodes/edges — документы в прежних JSON-формах,
 * files — [{ nodeId, name, mime, content }] содержимого узлов.
 */
export function writeProject(db, docs) {
  const { project, levels } = docs;

  inTransaction(db, () => {
    db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('format', ?)").run(project.format);
    db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('project_id', ?)").run(project.id);
    db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('project_name', ?)").run(project.name);
    db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('root_level', ?)").run(project.rootLevel);

    insertLevelRows(db, project, levels);
    insertLevelNodes(db, levels);

    const insNode = db.prepare(
      `INSERT INTO nodes (node_id, level_id, title, preset, boundary, child_level_id, effect, deterministic,
                          view_icon, view_color, pos_x, pos_y, note, value, fields_json, runtime, entry, task_status, task_note, role)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insPort = db.prepare(
      'INSERT INTO ports (node_id, port_id, side, name, type, port_ord) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const insParam = db.prepare(
      'INSERT INTO params (node_id, param_id, name, type, target_node, target_field, value_json, param_ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );

    for (const { level, nodes, files } of levels) {
      for (const node of nodes) {
        insertNodeRow(db, insNode, insPort, insParam, level.id, node);
      }
      for (const file of files ?? []) {
        db.prepare('INSERT INTO node_files (node_id, name, mime, content, sha256) VALUES (?, ?, ?, ?, ?)').run(
          file.nodeId, file.name, file.mime ?? 'text/plain', file.content, null
        );
      }
    }

    const insEdge = db.prepare(
      'INSERT INTO edges (edge_id, level_id, ord, from_node, from_port, to_node, to_port, kind, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const { level, edges } of levels) {
      edges.forEach((edge, index) => {
        insEdge.run(
          edge.id, level.id, index,
          edge.from.node, edge.from.port ?? null,
          edge.to.node, edge.to.port ?? null,
          edge.kind ?? null, edge.label ?? null
        );
      });
    }
  });
}

/** Уровни из манифеста. Родитель проставляется вторым проходом:
 *  вложенный уровень в манифесте бывает раньше родителя, а FK немедленный. */
function insertLevelRows(db, project, levels) {
  const insLevel = db.prepare(
    'INSERT INTO levels (level_id, ord, name, parent_id, owner_node_id, atoms, camera_x, camera_y, camera_k) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  project.levels.forEach((entry, index) => {
    const camera = levels.find((item) => item.level.id === entry.id)?.level.camera ?? { x: 0, y: 0, k: 1 };
    insLevel.run(entry.id, index, entry.name, null, entry.ownerNode ?? null, entry.atoms ?? 0, camera.x, camera.y, camera.k);
  });
  const setParent = db.prepare('UPDATE levels SET parent_id = ? WHERE level_id = ?');
  for (const entry of project.levels) {
    if (entry.parent) setParent.run(entry.parent, entry.id);
  }
}

function insertLevelNodes(db, levels) {
  const ins = db.prepare('INSERT INTO level_nodes (level_id, node_id, ord) VALUES (?, ?, ?)');
  for (const { level } of levels) {
    level.nodes.forEach((nodeId, index) => ins.run(level.id, nodeId, index));
  }
}

function insertNodeRow(db, insNode, insPort, insParam, levelId, node) {
  const content = node.content ?? {};
  insNode.run(
    node.id,
    levelId,
    node.title,
    node.preset,
    node.boundary ?? null,
    node.childLevel ?? null,
    node.behavior?.effect ?? 'pure',
    node.behavior?.deterministic === false ? 0 : 1,
    node.view?.icon ?? null,
    node.view?.color ?? null,
    node.position?.x ?? 0,
    node.position?.y ?? 0,
    content.note ?? null,
    'value' in content ? JSON.stringify(content.value) : null,
    node.fields ? JSON.stringify(node.fields) : null,
    content.runtime ?? null,
    content.entry ?? null,
    node.task?.status ?? null,
    node.task?.note ?? null,
    node.role ?? null
  );
  insertPortsAndParams(db, insPort, insParam, node);
}

function insertPortsAndParams(db, insPort, insParam, node) {
  (node.contract?.in ?? []).forEach((port, index) => insPort.run(node.id, port.id, 'in', port.name, port.type ?? 'any', index));
  (node.contract?.out ?? []).forEach((port, index) => insPort.run(node.id, port.id, 'out', port.name, port.type ?? 'any', index));
  (node.params ?? []).forEach((param, index) =>
    insParam.run(node.id, param.id, param.name, param.type ?? 'any', param.target.node, param.target.field,
      'value' in param ? JSON.stringify(param.value) : null, index)
  );
}

// ------------------------------------------------------------
// Чтение: документные сборки для сервера
// ------------------------------------------------------------

function meta(db) {
  return Object.fromEntries(db.prepare('SELECT key, value FROM metadata').all().map((row) => [row.key, row.value]));
}

function cameraOf(row) {
  return { x: row.camera_x, y: row.camera_y, k: row.camera_k };
}

export function getProjectDoc(db) {
  const m = meta(db);
  return {
    format: m.format ?? 'uninode/1.0',
    id: m.project_id,
    name: m.project_name,
    rootLevel: m.root_level,
    levels: db.prepare('SELECT * FROM levels ORDER BY ord').all().map((row) => ({
      id: row.level_id,
      name: row.name,
      parent: row.parent_id,
      ownerNode: row.owner_node_id,
      atoms: row.atoms
    }))
  };
}

export function getIndexDoc(db) {
  return {
    nodes: db.prepare(
      `SELECT n.node_id AS id, ln.level_id AS level, n.title, n.preset, n.boundary, n.role, n.task_status
       FROM level_nodes ln
       JOIN levels l ON l.level_id = ln.level_id
       JOIN nodes n ON n.node_id = ln.node_id
       ORDER BY l.ord, ln.ord`
    ).all().map((row) => ({
      id: row.id,
      level: row.level,
      title: row.title,
      preset: row.preset,
      ...(row.boundary === null ? {} : { boundary: row.boundary }),
      ...(row.role === null || row.role === undefined ? {} : { role: row.role }),
      ...(row.task_status === null || row.task_status === undefined ? {} : { taskStatus: row.task_status })
    }))
  };
}

export function getLevelDoc(db, levelId) {
  const row = db.prepare('SELECT * FROM levels WHERE level_id = ?').get(levelId);
  if (!row) return null;
  return {
    id: row.level_id,
    name: row.name,
    parent: row.parent_id,
    ownerNode: row.owner_node_id,
    nodes: db.prepare('SELECT node_id FROM level_nodes WHERE level_id = ? ORDER BY ord').all(levelId).map((item) => item.node_id),
    camera: cameraOf(row)
  };
}

export function getEdgesDoc(db, levelId) {
  return {
    edges: db.prepare('SELECT * FROM edges WHERE level_id = ? ORDER BY ord').all(levelId).map(edgeDocOf)
  };
}

/** Связь из строки БД: пустые порты и kind='port' в документ не попадают. */
function edgeDocOf(row) {
  return {
    id: row.edge_id,
    from: { node: row.from_node, ...(row.from_port ? { port: row.from_port } : {}) },
    to: { node: row.to_node, ...(row.to_port ? { port: row.to_port } : {}) },
    ...(row.kind && row.kind !== 'port' ? { kind: row.kind } : {}),
    ...(row.label ? { label: row.label } : {})
  };
}

/** Узел в форме node.json; ports и params — по ord. */
export function getNodeDoc(db, nodeId) {
  const row = db.prepare('SELECT * FROM nodes WHERE node_id = ?').get(nodeId);
  if (!row) return null;
  const ports = db.prepare('SELECT * FROM ports WHERE node_id = ? ORDER BY side, port_ord').all(nodeId);
  const params = db.prepare('SELECT * FROM params WHERE node_id = ? ORDER BY param_ord').all(nodeId);
  return nodeToDoc(row, ports, params);
}

function nodeToDoc(row, ports, params) {
  const doc = {
    id: row.node_id,
    title: row.title,
    preset: row.preset,
    contract: {
      in: ports.filter((p) => p.side === 'in').map((p) => ({ id: p.port_id, name: p.name, type: p.type })),
      out: ports.filter((p) => p.side === 'out').map((p) => ({ id: p.port_id, name: p.name, type: p.type }))
    },
    params: params.map((p) => ({
      id: p.param_id,
      name: p.name,
      type: p.type,
      target: { node: p.target_node, field: p.target_field },
      ...(p.value_json === null ? {} : { value: JSON.parse(p.value_json) })
    })),
    content: {},
    behavior: { effect: row.effect, deterministic: row.deterministic === 1 },
    view: row.view_color === null ? { icon: row.view_icon } : { icon: row.view_icon, color: row.view_color },
    childLevel: row.child_level_id,
    position: { x: row.pos_x, y: row.pos_y }
  };
  if (row.runtime !== null) doc.content.runtime = row.runtime;
  if (row.entry !== null) doc.content.entry = row.entry;
  if (row.note !== null) doc.content.note = row.note;
  if (row.value !== null) doc.content.value = JSON.parse(row.value);
  if (row.fields_json !== null && row.fields_json !== undefined) doc.fields = JSON.parse(row.fields_json);
  if (row.task_status !== null && row.task_status !== undefined) {
    doc.task = { status: row.task_status, ...(row.task_note === null ? {} : { note: row.task_note }) };
  }
  if (row.boundary !== null) doc.boundary = row.boundary;
  if (row.role !== null && row.role !== undefined) doc.role = row.role;
  return doc;
}

export function getContentFile(db, nodeId, fileName) {
  const row = db.prepare('SELECT mime, content FROM node_files WHERE node_id = ? AND name = ?').get(nodeId, fileName);
  return row ?? null;
}

/** PUT содержимого узла: upsert файла в node_files. Правит только текст
 *  файла; поля узла не затрагиваются. Имя файла уже проверено маршрутом. */
export function putContentFile(db, nodeId, fileName, content) {
  const ext = `.${fileName.split('.').pop() ?? ''}`;
  const mime = {
    '.lua': 'text/plain; charset=utf-8',
    '.sql': 'text/plain; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.ts': 'text/plain; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8'
  }[ext] ?? 'text/plain; charset=utf-8';
  inTransaction(db, () => {
    db.prepare(
      `INSERT INTO node_files (node_id, name, mime, content, sha256) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (node_id, name) DO UPDATE SET mime = excluded.mime, content = excluded.content`
    ).run(nodeId, fileName, mime, content, null);
  });
  return { name: fileName, mime };
}

/**
 * Синхронизация карточки таблицы после применения DDL к живой базе:
 * fields_json узла, порты (PK — выходы, FK — входы) и DDL в node_files
 * приводятся к фактической схеме таблицы. fields — прочитанные из базы
 * PRAGMA table_info/foreign_key_list, уже приведённые к форме Field.
 */
export function syncTableCard(db, nodeId, tableName, fields, ddlSql) {
  inTransaction(db, () => {
    db.prepare('UPDATE nodes SET fields_json = ? WHERE node_id = ?').run(JSON.stringify(fields), nodeId);
    db.prepare('DELETE FROM ports WHERE node_id = ?').run(nodeId);
    const insPort = db.prepare('INSERT INTO ports (node_id, port_id, side, name, type, port_ord) VALUES (?, ?, ?, ?, ?, ?)');
    const pk = fields.filter((field) => field.pk);
    const outs = pk.length > 0 ? pk : [{ name: 'строки' }];
    const ins = fields.filter((field) => field.fk);
    outs.forEach((port, index) => insPort.run(nodeId, `${nodeId}-o${index + 1}`, 'out', port.name, 'any', index));
    ins.forEach((port, index) => insPort.run(nodeId, `${nodeId}-i${index + 1}`, 'in', port.name, 'any', index));
    putContentFile(db, nodeId, `${tableName}.sql`, ddlSql);
  });
}

// ------------------------------------------------------------
// Журнал прогонов (ADR-0009): запись при каждом запуске узла-файла
// ------------------------------------------------------------

const RUNS_KEEP = 20;

/** Запись прогона: статус, длительность, ошибка, лог, снимки inbox/outbox. */
export function putRun(db, run) {
  const info = db
    .prepare(
      `INSERT INTO runs (node_id, level_id, duration_ms, status, error, log, inbox_json, outbox_json, wired, fed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      run.nodeId,
      run.levelId ?? null,
      run.durationMs ?? 0,
      run.status,
      run.error ?? null,
      run.log ?? null,
      run.inbox === undefined ? null : JSON.stringify(run.inbox),
      run.outbox === undefined ? null : JSON.stringify(run.outbox),
      run.wired === false ? 0 : 1,
      run.fed ?? 0
    );
  // Журнал не растёт бесконечно: на узле остаются последние записи.
  db.prepare(
    `DELETE FROM runs WHERE node_id = ? AND run_id NOT IN
     (SELECT run_id FROM runs WHERE node_id = ? ORDER BY run_id DESC LIMIT ${RUNS_KEEP})`
  ).run(run.nodeId, run.nodeId);
  return info.lastInsertRowid;
}

/** Журнал узла: последние записи, свежие раньше. */
export function listRuns(db, nodeId, limit = RUNS_KEEP) {
  return db
    .prepare('SELECT * FROM runs WHERE node_id = ? ORDER BY run_id DESC LIMIT ?')
    .all(nodeId, limit)
    .map((row) => ({
      runId: row.run_id,
      nodeId: row.node_id,
      levelId: row.level_id,
      startedAt: row.started_at,
      durationMs: row.duration_ms,
      status: row.status,
      error: row.error,
      log: row.log,
      inbox: row.inbox_json === null ? null : JSON.parse(row.inbox_json),
      outbox: row.outbox_json === null ? null : JSON.parse(row.outbox_json),
      wired: row.wired === 1,
      fed: row.fed
    }));
}

// ------------------------------------------------------------
// Чтение: весь проект (экспорт, проверка эквивалентности)
// ------------------------------------------------------------

/**
 * Чтение всего проекта в прежних JSON-формах.
 * Возвращает { project, index, levels: [{ level, nodes, edges, files }] }.
 */
export function readProject(db) {
  const levelRows = db.prepare('SELECT * FROM levels ORDER BY ord').all();
  const nodeRows = new Map(db.prepare('SELECT * FROM nodes').all().map((row) => [row.node_id, row]));
  const portRows = db.prepare('SELECT * FROM ports ORDER BY node_id, side, port_ord').all();
  const paramRows = db.prepare('SELECT * FROM params ORDER BY node_id, param_ord').all();
  const fileRows = db.prepare('SELECT node_id, name, mime, content FROM node_files ORDER BY node_id, name').all();
  const edgeRows = db.prepare('SELECT * FROM edges ORDER BY level_id, ord').all();
  const mappingRows = db.prepare(
    'SELECT ln.level_id, ln.node_id FROM level_nodes ln JOIN levels l ON l.level_id = ln.level_id ORDER BY l.ord, ln.ord'
  ).all();

  const portsByNode = new Map();
  for (const row of portRows) {
    if (!portsByNode.has(row.node_id)) portsByNode.set(row.node_id, []);
    portsByNode.get(row.node_id).push(row);
  }
  const paramsByNode = new Map();
  for (const row of paramRows) {
    if (!paramsByNode.has(row.node_id)) paramsByNode.set(row.node_id, []);
    paramsByNode.get(row.node_id).push(row);
  }
  const filesByNode = new Map();
  for (const row of fileRows) {
    if (!filesByNode.has(row.node_id)) filesByNode.set(row.node_id, []);
    filesByNode.get(row.node_id).push(row);
  }
  const edgesByLevel = new Map();
  for (const row of edgeRows) {
    if (!edgesByLevel.has(row.level_id)) edgesByLevel.set(row.level_id, []);
    edgesByLevel.get(row.level_id).push(row);
  }
  const idsByLevel = new Map();
  for (const row of mappingRows) {
    if (!idsByLevel.has(row.level_id)) idsByLevel.set(row.level_id, []);
    idsByLevel.get(row.level_id).push(row.node_id);
  }

  const levels = levelRows.map((row) => {
    const nodeIds = idsByLevel.get(row.level_id) ?? [];
    const nodes = nodeIds
      .map((id) => nodeRows.get(id))
      .filter(Boolean)
      .map((nodeRow) => nodeToDoc(nodeRow, portsByNode.get(nodeRow.node_id) ?? [], paramsByNode.get(nodeRow.node_id) ?? []));
    const level = {
      id: row.level_id,
      name: row.name,
      parent: row.parent_id,
      ownerNode: row.owner_node_id,
      nodes: nodeIds,
      camera: cameraOf(row)
    };
    const edges = (edgesByLevel.get(row.level_id) ?? []).map(edgeDocOf);
    const files = nodes.flatMap((node) =>
      (filesByNode.get(node.id) ?? []).map((file) => ({
        nodeId: node.id,
        name: file.name,
        mime: file.mime,
        content: file.content
      }))
    );
    return { level, nodes, edges, files };
  });

  return { project: getProjectDoc(db), index: getIndexDoc(db), levels };
}

// ------------------------------------------------------------
// Запись: адресные операции сервера (каждая — транзакция)
// ------------------------------------------------------------

/** Новый проект: пустой файл с корневым уровнем. */
export function createProjectDatabase(dbPath, project) {
  const db = createDatabase(dbPath);
  inTransaction(db, () => {
    db.prepare("INSERT INTO metadata (key, value) VALUES ('format', ?)").run(project.format);
    db.prepare("INSERT INTO metadata (key, value) VALUES ('project_id', ?)").run(project.id);
    db.prepare("INSERT INTO metadata (key, value) VALUES ('project_name', ?)").run(project.name);
    db.prepare("INSERT INTO metadata (key, value) VALUES ('root_level', ?)").run(project.rootLevel);
    for (const [index, entry] of project.levels.entries()) {
      db.prepare(
        'INSERT INTO levels (level_id, ord, name, parent_id, owner_node_id, atoms, camera_x, camera_y, camera_k) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 1)'
      ).run(entry.id, index, entry.name, entry.parent ?? null, entry.ownerNode ?? null, entry.atoms ?? 0);
    }
  });
  return db;
}

/**
 * PUT узла: строка узла целиком, порты и параметры пересобираются.
 * Обновление, а не INSERT OR REPLACE: REPLACE сначала удаляет строку,
 * и каскад внешних ключей стёр бы связи и уровень-владелец этого узла.
 */
export function putNode(db, levelId, node) {
  inTransaction(db, () => {
    db.prepare('DELETE FROM ports WHERE node_id = ?').run(node.id);
    db.prepare('DELETE FROM params WHERE node_id = ?').run(node.id);
    // node_files не трогаем: документ узла файлов не содержит, они приходят
    // только с деревом проекта (writeProject). Иначе любая правка узла
    // через API стирала бы код узла-файла.
    const content = node.content ?? {};
    const updated = db.prepare(
      `UPDATE nodes SET level_id = ?, title = ?, preset = ?, boundary = ?, child_level_id = ?,
         effect = ?, deterministic = ?, view_icon = ?, view_color = ?, pos_x = ?, pos_y = ?,
         note = ?, value = ?, fields_json = ?, runtime = ?, entry = ?, task_status = ?, task_note = ?, role = ?
       WHERE node_id = ?`
    ).run(
      levelId,
      node.title,
      node.preset,
      node.boundary ?? null,
      node.childLevel ?? null,
      node.behavior?.effect ?? 'pure',
      node.behavior?.deterministic === false ? 0 : 1,
      node.view?.icon ?? null,
      node.view?.color ?? null,
      node.position?.x ?? 0,
      node.position?.y ?? 0,
      content.note ?? null,
      'value' in content ? JSON.stringify(content.value) : null,
      node.fields ? JSON.stringify(node.fields) : null,
      content.runtime ?? null,
      content.entry ?? null,
      node.task?.status ?? null,
      node.task?.note ?? null,
      node.role ?? null,
      node.id
    );
    if (updated.changes === 0) {
      insertNodeRow(
        db,
        db.prepare(
          `INSERT INTO nodes (node_id, level_id, title, preset, boundary, child_level_id, effect, deterministic,
                              view_icon, view_color, pos_x, pos_y, note, value, fields_json, runtime, entry, task_status, task_note, role)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ),
        db.prepare('INSERT INTO ports (node_id, port_id, side, name, type, port_ord) VALUES (?, ?, ?, ?, ?, ?)'),
        db.prepare('INSERT INTO params (node_id, param_id, name, type, target_node, target_field, value_json, param_ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
        levelId,
        node
      );
    } else {
      insertPortsAndParams(
        db,
        db.prepare('INSERT INTO ports (node_id, port_id, side, name, type, port_ord) VALUES (?, ?, ?, ?, ?, ?)'),
        db.prepare('INSERT INTO params (node_id, param_id, name, type, target_node, target_field, value_json, param_ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
        node
      );
    }
  });
}

/**
 * DELETE узла с уровня. Узел в БД один, а «удаление с уровня» может значить
 * переезд (свёртка: узел уже пересоздан под дочерним уровнем) — поэтому
 * снимается маппинг этого уровня, а строка узла удаляется, только если
 * ссылок на неё не осталось.
 */
export function deleteNode(db, levelId, nodeId) {
  inTransaction(db, () => {
    db.prepare('DELETE FROM level_nodes WHERE node_id = ? AND level_id = ?').run(nodeId, levelId);
    db.prepare(
      'DELETE FROM nodes WHERE node_id = ? AND NOT EXISTS (SELECT 1 FROM level_nodes WHERE node_id = ?)'
    ).run(nodeId, nodeId);
  });
}

/** PUT связей уровня: список целиком, порядок — как прислан. */
export function putEdges(db, levelId, edges) {
  inTransaction(db, () => {
    db.prepare('DELETE FROM edges WHERE level_id = ?').run(levelId);
    const ins = db.prepare(
      'INSERT INTO edges (edge_id, level_id, ord, from_node, from_port, to_node, to_port, kind, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    edges.forEach((edge, index) => {
      ins.run(
        edge.id, levelId, index,
        edge.from.node, edge.from.port ?? null,
        edge.to.node, edge.to.port ?? null,
        edge.kind ?? null, edge.label ?? null
      );
    });
  });
}

/** PUT/POST уровня: свойства плюс состав узлов (список может содержать
 *  идентификаторы узлов, строки которых придут следующим запросом). */
export function putLevel(db, level) {
  inTransaction(db, () => {
    const updated = db.prepare(
      `INSERT INTO levels (level_id, ord, name, parent_id, owner_node_id, atoms, camera_x, camera_y, camera_k)
       VALUES (?, 0, ?, ?, ?, 0, ?, ?, ?)
       ON CONFLICT (level_id) DO UPDATE SET
         name = excluded.name, parent_id = excluded.parent_id, owner_node_id = excluded.owner_node_id,
         camera_x = excluded.camera_x, camera_y = excluded.camera_y, camera_k = excluded.camera_k`
    ).run(
      level.id, level.name, level.parent ?? null, level.ownerNode ?? null,
      level.camera?.x ?? 0, level.camera?.y ?? 0, level.camera?.k ?? 1
    );
    if (updated.changes === 0) throw new Error(`уровень ${level.id} не записан`);

    // ord нового уровня — после существующих; порядок манифеста чинит PUT проекта.
    const ordRow = db.prepare('SELECT COUNT(*) AS c FROM levels').get();
    db.prepare('UPDATE levels SET ord = ? WHERE level_id = ? AND ord = 0').run(ordRow.c - 1, level.id);

    db.prepare('DELETE FROM level_nodes WHERE level_id = ?').run(level.id);
    const ins = db.prepare('INSERT INTO level_nodes (level_id, node_id, ord) VALUES (?, ?, ?)');
    (level.nodes ?? []).forEach((nodeId, index) => ins.run(level.id, nodeId, index));
  });
}

/** DELETE уровня: маппинг уровня чистится явно (нет FK), узлы и связи
 *  уровня удаляет CASCADE по levels. */
export function deleteLevel(db, levelId) {
  inTransaction(db, () => {
    db.prepare('DELETE FROM level_nodes WHERE level_id = ?').run(levelId);
    db.prepare('DELETE FROM levels WHERE level_id = ?').run(levelId);
  });
}

/** PUT манифеста: состав уровней и их порядок, счётчики atoms. */
export function putProject(db, project) {
  inTransaction(db, () => {
    const keep = project.levels.map((entry) => entry.id);
    const remove = db.prepare(
      `DELETE FROM levels WHERE level_id NOT IN (${keep.map(() => '?').join(',') || "''"})`
    );
    remove.run(...(keep.length ? keep : ['']));

    const upsert = db.prepare(
      `INSERT INTO levels (level_id, ord, name, parent_id, owner_node_id, atoms, camera_x, camera_y, camera_k)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, 1)
       ON CONFLICT (level_id) DO UPDATE SET
         ord = excluded.ord, name = excluded.name, parent_id = excluded.parent_id,
         owner_node_id = excluded.owner_node_id, atoms = excluded.atoms`
    );
    project.levels.forEach((entry, index) => {
      upsert.run(entry.id, index, entry.name, entry.parent ?? null, entry.ownerNode ?? null, entry.atoms ?? 0);
    });

    db.prepare("UPDATE metadata SET value = ? WHERE key = 'project_name'").run(project.name);
    db.prepare("UPDATE metadata SET value = ? WHERE key = 'root_level'").run(project.rootLevel);
  });
}

/** PATCH проекта: переименование. */
export function renameProject(db, name) {
  inTransaction(db, () => {
    db.prepare("UPDATE metadata SET value = ? WHERE key = 'project_name'").run(name);
  });
}

/** Счётчики для списка проектов на стартовой странице. */
export function projectStats(db) {
  const m = meta(db);
  const root = db.prepare('SELECT name, atoms FROM levels WHERE level_id = ?').get(m.root_level);
  return {
    id: m.project_id,
    name: m.project_name,
    levels: db.prepare('SELECT COUNT(*) AS c FROM levels').get().c,
    nodes: db.prepare('SELECT COUNT(*) AS c FROM level_nodes').get().c,
    atoms: root?.atoms ?? 0
  };
}

// ------------------------------------------------------------
// Разное
// ------------------------------------------------------------

/** Имя файла в node_files из прежнего entry ('content/prompt.md' -> 'prompt.md'). */
export function fileNameFromEntry(entry) {
  return entry.startsWith('content/') ? entry.slice('content/'.length) : entry;
}
