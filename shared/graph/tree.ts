import type { LevelRef } from '../types/domain.ts';

/**
 * Навигация по плоскому списку уровней проекта.
 * Уровень описан в манифесте: { id, name, parent, ownerNode, atoms }.
 */

export function findLevel(levels: LevelRef[], levelId: string): LevelRef | null {
  for (const level of levels) {
    if (level.id === levelId) return level;
  }
  return null;
}

export function childrenOf(levels: LevelRef[], levelId: string): LevelRef[] {
  return levels.filter((level) => level.parent === levelId);
}

export function pathToLevel(levels: LevelRef[], levelId: string): LevelRef[] {
  const path: LevelRef[] = [];
  const seen = new Set<string>();
  let current = findLevel(levels, levelId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current);
    current = current.parent ? findLevel(levels, current.parent) : null;
  }
  return path;
}

export function depthOf(levels: LevelRef[], levelId: string): number {
  const path = pathToLevel(levels, levelId);
  return path.length > 0 ? path.length - 1 : 0;
}
