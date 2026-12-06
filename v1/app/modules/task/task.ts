/**
 * Планирование: статусы заданий у узлов (ADR-0009).
 * Статус хранит атом; статус группы выводится из вложенных узлов
 * и не хранится — сведение считается по индексу проекта.
 */
import type { IndexDoc } from '../../state.ts';
import type { Project, TaskStatus } from '@shared/types/domain.ts';

export const TASK_STATUSES: readonly TaskStatus[] = ['todo', 'active', 'done', 'blocked'];

export const TASK_LABEL: Record<TaskStatus, string> = {
  todo: 'не начато',
  active: 'в работе',
  done: 'готово',
  blocked: 'стоит'
};

export const TASK_GLYPH: Record<TaskStatus, string> = {
  todo: '○',
  active: '◐',
  done: '●',
  blocked: '⊘'
};

export function isTaskStatus(value: unknown): value is TaskStatus {
  return value === 'todo' || value === 'active' || value === 'done' || value === 'blocked';
}

/** Слияние статусов: blocked заметнее active, done — только когда всё готово. */
function mergeStatuses(statuses: TaskStatus[]): TaskStatus | null {
  if (statuses.length === 0) return null;
  if (statuses.every((status) => status === 'done')) return 'done';
  if (statuses.includes('blocked')) return 'blocked';
  if (statuses.includes('active')) return 'active';
  return 'todo';
}

/** Свёртка по уровню: атомы берут свой статус, вложенные группы — их свёртку. */
function rollupLevel(index: IndexDoc, project: Project, levelId: string, seen: Set<string>): TaskStatus | null {
  if (seen.has(levelId)) return null;
  seen.add(levelId);
  const statuses: TaskStatus[] = [];
  for (const entry of index.nodes) {
    if (entry.level !== levelId) continue;
    if (entry.preset === 'group') {
      const nested = rollupOf(index, project, entry.id, seen);
      if (nested) statuses.push(nested);
    } else if (isTaskStatus(entry.taskStatus)) {
      statuses.push(entry.taskStatus);
    }
  }
  seen.delete(levelId);
  return mergeStatuses(statuses);
}

/** Сведение статуса группового узла: уровень группы — тот, чей ownerNode указывает на неё. */
export function rollupOf(index: IndexDoc, project: Project, groupId: string, seen: Set<string> = new Set()): TaskStatus | null {
  const level = project.levels.find((entry) => entry.ownerNode === groupId);
  if (!level) return null;
  return rollupLevel(index, project, level.id, new Set());
}

/** Статус узла для показа: у атома — сохранённый, у группы — вычисленный. */
export function taskOf(index: IndexDoc, project: Project, node: { id: string; preset: string; task?: { status: TaskStatus } }): TaskStatus | null {
  if (node.preset === 'group') return rollupOf(index, project, node.id);
  return isTaskStatus(node.task?.status) ? node.task.status : null;
}
