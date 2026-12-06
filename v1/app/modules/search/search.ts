import { isTaskStatus, rollupOf } from '../task/task.ts';
import type { TaskStatus } from '@shared/types/domain.ts';
import type { IndexDoc, IndexEntry } from '../../state.ts';
import type { Project } from '@shared/types/domain.ts';

export type SearchHit = IndexEntry & {
  score: number;
  levelName: string;
  /** Статус задания для показа: у группы — сведение (ADR-0009). */
  task?: TaskStatus;
};

function statusOf(index: IndexDoc, project: Project, entry: IndexEntry): TaskStatus | null {
  if (entry.preset === 'group') return rollupOf(index, project, entry.id);
  return isTaskStatus(entry.taskStatus) ? entry.taskStatus : null;
}

/** Поиск по индексу всего проекта: узлы всех уровней, без загрузки уровней.
 *  taskFilter — необязательный фильтр по статусу задания; без запроса
 *  фильтр работает как список узлов со статусом. */
export function searchNodes(index: IndexDoc | null, project: Project | null, query: string, taskFilter = ''): SearchHit[] {
  const text = query.trim().toLowerCase();
  if ((!text && !taskFilter) || !index || !project) return [];

  const levelNames = new Map(project.levels.map((level) => [level.id, level.name]));
  const hits: SearchHit[] = [];

  for (const node of index.nodes) {
    if (taskFilter && statusOf(index, project, node) !== taskFilter) continue;
    if (text) {
      const title = node.title.toLowerCase();
      if (!title.includes(text)) continue;
    }
    const score = text ? (node.title.toLowerCase() === text ? 0 : node.title.toLowerCase().startsWith(text) ? 1 : 2) : 3;
    const task = statusOf(index, project, node) ?? undefined;
    hits.push({
      ...node,
      score,
      levelName: levelNames.get(node.level) ?? node.level,
      ...(task ? { task } : {})
    });
  }

  hits.sort((a, b) => a.score - b.score || a.title.localeCompare(b.title, 'ru'));
  return hits.slice(0, 40);
}
