import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { contentFor } from './content.mjs';

async function writeJson(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

async function writeText(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, 'utf8');
}

/** Раскладывает собранный проект по папкам: уровень, связи, узлы, содержимое. */
export async function writeProject(outDir, { project, index, levels }) {
  await rm(outDir, { recursive: true, force: true });

  let files = 0;
  await writeJson(join(outDir, 'project.json'), project);
  await writeJson(join(outDir, 'index.json'), index);
  files += 2;

  for (const [levelId, entry] of levels) {
    const levelDir = join(outDir, 'levels', levelId);
    await writeJson(join(levelDir, 'level.json'), entry.level);
    await writeJson(join(levelDir, 'edges.json'), { edges: entry.edges });
    files += 2;

    for (const node of entry.nodes) {
      const nodeDir = join(levelDir, 'nodes', node.id);
      await writeJson(join(nodeDir, 'node.json'), node);
      files += 1;

      const content = contentFor(node);
      if (content) {
        const pieces = Array.isArray(content) ? content : [{ path: node.content.entry, text: content }];
        for (const piece of pieces) {
          await writeText(join(nodeDir, piece.path), piece.text);
          files += 1;
        }
      }
    }
  }

  return { files, levels: levels.size };
}
