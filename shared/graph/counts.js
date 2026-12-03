import { findLevel } from './tree.js';

/** Число атомов в поддереве уровня. Считается генератором и лежит в манифесте. */
export function countAtoms(levels, levelId) {
  const level = findLevel(levels, levelId);
  return level && Number.isFinite(level.atoms) ? level.atoms : 0;
}

/** Число уровней в поддереве, включая сам уровень. */
export function countLevels(levels, levelId) {
  let total = 0;
  const stack = [levelId];
  const seen = new Set();
  while (stack.length > 0) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    total += 1;
    for (const child of levels) {
      if (child.parent === id) stack.push(child.id);
    }
  }
  return total;
}
