/**
 * Импорт обмена: JSON-дерево -> data/<проект>.db (ADR-0006). Дерево в
 * data/ больше не живёт: экспорт делает tools/export-json.mjs в
 * .cache/export/<проект>/, обратный импорт — этот скрипт оттуда же.
 *
 * Читает project.json, index.json, уровни, узлы, связи и папки content/,
 * пишет по шаблону shared/schema/project.sql в одной транзакции на проект.
 * Идемпотентен: существующий .db пересоздаётся с нуля.
 *
 * Запуск:
 *   node tools/migrate-sqlite.mjs                # все проекты из data/
 *   node tools/migrate-sqlite.mjs warehouse ...  # перечисленные проекты
 */
import { readdirSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDatabase, writeProject } from './sqlite-docs.mjs';

const dataRoot = join(process.cwd(), '.cache', 'export');

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

/** Содержимое узла: папка content/ -> [{ nodeId, name, mime, content }]. */
function readContentFiles(nodeDir, node) {
  const contentDir = join(nodeDir, 'content');
  let entries;
  try {
    entries = readdirSync(contentDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const item of entries) {
    if (!item.isFile()) continue;
    const name = item.name;
    files.push({
      nodeId: node.id,
      name,
      mime: name.endsWith('.lua') ? 'text/plain'
        : name.endsWith('.md') ? 'text/markdown'
        : name.endsWith('.html') ? 'text/html'
        : name.endsWith('.css') ? 'text/css'
        : 'text/plain',
      content: readFileSync(join(contentDir, name), 'utf8')
    });
  }
  return files;
}

async function migrateProject(projectId) {
  const projectDir = join(dataRoot, projectId);
  const dbPath = join(dataRoot, `${projectId}.db`);

  const project = await readJson(join(projectDir, 'project.json'));
  const levels = [];
  let nodeCount = 0;
  let edgeCount = 0;
  let fileCount = 0;

  for (const entry of project.levels) {
    const levelDir = join(projectDir, 'levels', entry.id);
    const level = await readJson(join(levelDir, 'level.json'));
    const { edges } = await readJson(join(levelDir, 'edges.json'));
    const nodes = [];
    const files = [];
    for (const nodeId of level.nodes) {
      const nodeDir = join(levelDir, 'nodes', nodeId);
      const node = await readJson(join(nodeDir, 'node.json'));
      nodes.push(node);
      const nodeFiles = readContentFiles(nodeDir, node);
      files.push(...nodeFiles);
      fileCount += nodeFiles.length;
    }
    nodeCount += nodes.length;
    edgeCount += edges.length;
    levels.push({ level, nodes, edges, files });
  }

  const db = createDatabase(dbPath);
  try {
    writeProject(db, { project, levels });
  } finally {
    db.close();
  }

  console.log(`${projectId}: ${levels.length} уровней, ${nodeCount} узлов, ${edgeCount} связей, ${fileCount} файлов -> ${projectId}.db`);
  return { levels: levels.length, nodes: nodeCount, edges: edgeCount, files: fileCount };
}

const args = process.argv.slice(2);
const projects = args.length > 0
  ? args
  : (await readdir(dataRoot, { withFileTypes: true }))
      .filter((item) => item.isDirectory() && !item.name.startsWith('tmp-'))
      .map((item) => item.name);

for (const projectId of projects) {
  try {
    await migrateProject(projectId);
  } catch (error) {
    console.error(`${projectId}: ошибка миграции — ${error.message}`);
    process.exitCode = 1;
  }
}
