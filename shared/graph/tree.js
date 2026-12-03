/**
 * Навигация по плоскому списку уровней проекта.
 * Уровень описан объектом { id, name, parent, ownerNode, atoms }.
 */

export function findLevel(levels, levelId) {
  for (const level of levels) {
    if (level.id === levelId) return level;
  }
  return null;
}

export function childrenOf(levels, levelId) {
  return levels.filter((level) => level.parent === levelId);
}

export function pathToLevel(levels, levelId) {
  const path = [];
  const seen = new Set();
  let current = findLevel(levels, levelId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current);
    current = current.parent ? findLevel(levels, current.parent) : null;
  }
  return path;
}

export function depthOf(levels, levelId) {
  const path = pathToLevel(levels, levelId);
  return path.length > 0 ? path.length - 1 : 0;
}
