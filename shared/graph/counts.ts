import { findLevel } from './tree.ts';
import type { LevelRef } from '../types/domain.ts';

/** Число атомов в поддереве уровня. Считается генератором и лежит в манифесте. */
export function countAtoms(levels: LevelRef[], levelId: string): number {
  const level = findLevel(levels, levelId);
  return level && Number.isFinite(level.atoms) ? (level.atoms ?? 0) : 0;
}

/** Число уровней в поддереве, включая сам уровень. */
export function countLevels(levels: LevelRef[], levelId: string): number {
  let total = 0;
  const stack = [levelId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    total += 1;
    for (const child of levels) {
      if (child.parent === id) stack.push(child.id);
    }
  }
  return total;
}
