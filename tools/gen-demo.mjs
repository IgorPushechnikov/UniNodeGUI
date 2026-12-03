import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProject } from './demo/build.mjs';
import { writeProject } from './demo/write.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(projectRoot, 'data', 'warehouse');

const built = buildProject();
const stats = await writeProject(outDir, built);

console.log('Проект «Склад» собран.');
console.log(`  уровней: ${stats.levels}`);
console.log(`  файлов:  ${stats.files}`);
console.log(`  узлов:   ${built.index.nodes.length}`);
console.log(`  атомов:  ${built.project.levels[0].atoms}`);
console.log(`  папка:   ${outDir}`);
