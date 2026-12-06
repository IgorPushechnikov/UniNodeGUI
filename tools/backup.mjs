/**
 * Резервная копия проекта: снимок файла БД в backups/<проект>/<дата>.db.
 *
 * VACUUM INTO пишет согласованный снимок, не трогая рабочий файл:
 * копировать можно при запущенном сервере и открытых вкладках.
 *
 * Запуск:
 *   node tools/backup.mjs                # все проекты из data/*.db
 *   node tools/backup.mjs warehouse ...  # перечисленные проекты
 */
import { readdir } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openDatabase } from './sqlite-docs.mjs';

const dataRoot = join(process.cwd(), 'data');
const backupsRoot = join(process.cwd(), 'backups');

/** Штамп для имени файла: 2026-12-06T20-25-59. */
function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

async function backupProject(projectId) {
  const source = join(dataRoot, `${projectId}.db`);
  const dir = join(backupsRoot, projectId);
  const target = join(dir, `${stamp()}.db`);
  await mkdir(dir, { recursive: true });

  const db = openDatabase(source);
  try {
    // Путь в VACUUM INTO экранируем одинарными кавычками SQL.
    const safe = target.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${safe}'`);
  } finally {
    db.close();
  }
  console.log(`${projectId}: снимок -> ${target.replace(process.cwd(), '.')}`);
}

const args = process.argv.slice(2);
const projects = args.length > 0
  ? args
  : (await readdir(dataRoot, { withFileTypes: true }))
      .filter((item) => item.isFile() && item.name.endsWith('.db'))
      .map((item) => item.name.slice(0, -'.db'.length));

if (projects.length === 0) {
  console.log('в data/ нет проектов (*.db)');
  process.exit(0);
}

for (const projectId of projects) {
  try {
    await backupProject(projectId);
  } catch (error) {
    console.error(`${projectId}: ошибка — ${error.message}`);
    process.exitCode = 1;
  }
}
