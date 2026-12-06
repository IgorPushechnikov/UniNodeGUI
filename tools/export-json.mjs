/**
 * Обратный экспорт: data/<проект>.db -> JSON-дерево (формат обмена, ADR-0006).
 *
 * Формы файлов в точности прежние (project.json, index.json, level.json,
 * edges.json, node.json, content/), поэтому дерево из БД можно сравнивать
 * с исходным. index.json собирается канонически: уровни по манифесту,
 * узлы по ord — порядок генераторов (gen-demo, build-graph) не сохраняется.
 *
 * Запуск:
 *   node tools/export-json.mjs <проект> [каталог]
 * Каталог по умолчанию: .cache/export/<проект>/ (вне git).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDatabase, readProject, fileNameFromEntry } from './sqlite-docs.mjs';

const dataRoot = join(process.cwd(), 'data');

async function writeJson(target, data) {
  await mkdir(join(target, '..'), { recursive: true });
  await writeFile(target, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

async function exportProject(projectId, outDir) {
  const db = openDatabase(join(dataRoot, `${projectId}.db`));
  const docs = readProject(db);
  db.close();

  await writeJson(join(outDir, 'project.json'), docs.project);
  await writeJson(join(outDir, 'index.json'), docs.index);

  let nodeCount = 0;
  let fileCount = 0;
  for (const { level, nodes, edges, files } of docs.levels) {
    const levelDir = join(outDir, 'levels', level.id);
    await writeJson(join(levelDir, 'level.json'), level);
    await writeJson(join(levelDir, 'edges.json'), { edges });
    for (const node of nodes) {
      nodeCount += 1;
      await writeJson(join(levelDir, 'nodes', node.id, 'node.json'), node);
    }
    for (const file of files) {
      fileCount += 1;
      const target = join(levelDir, 'nodes', file.nodeId, 'content', file.name);
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, file.content, 'utf8');
    }
  }

  console.log(`${projectId}: ${docs.levels.length} уровней, ${nodeCount} узлов, ${fileCount} файлов -> ${outDir}`);
}

const [projectId, outArg] = process.argv.slice(2);
if (!projectId) {
  console.error('использование: node tools/export-json.mjs <проект> [каталог]');
  process.exit(1);
}
await exportProject(projectId, outArg ?? join(process.cwd(), '.cache', 'export', projectId));
