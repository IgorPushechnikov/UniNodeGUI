import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, writeProject, readProject } from './sqlite-docs.mjs';
import { buildProject } from './demo/build.mjs';
import { contentFor } from './demo/content.mjs';

/**
 * Демо-проект «Склад» пишется сразу в data/warehouse.db.
 * JSON-дерево в data/ больше не хранится: при необходимости снимок
 * делает tools/export-json.mjs в .cache/export/.
 */
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const dbPath = join(projectRoot, 'data', 'warehouse.db');

const built = buildProject();
const levels = [...built.levels.values()].map((entry) => ({
  level: entry.level,
  nodes: entry.nodes,
  edges: entry.edges,
  files: entry.nodes.flatMap((node) => {
    const content = contentFor(node);
    if (!content) return [];
    const pieces = Array.isArray(content) ? content : [{ path: node.content.entry, text: content }];
    return pieces.map((piece) => ({
      nodeId: node.id,
      name: piece.path.split('/').pop(),
      mime: piece.path.endsWith('.html') ? 'text/html'
        : piece.path.endsWith('.css') ? 'text/css'
        : piece.path.endsWith('.lua') ? 'text/plain'
        : 'text/plain',
      content: piece.text
    }));
  })
}));

const db = createDatabase(dbPath);
writeProject(db, { project: built.project, levels });
const stats = readProject(db);
db.close();

const files = stats.levels.reduce((sum, level) => sum + level.files.length, 0);
console.log('Проект «Склад» собран.');
console.log(`  уровней: ${stats.levels.length}`);
console.log(`  файлов содержимого: ${files}`);
console.log(`  узлов:   ${built.index.nodes.length}`);
console.log(`  база:    ${dbPath}`);
