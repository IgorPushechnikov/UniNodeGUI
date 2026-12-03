/** Поиск по индексу всего проекта: узлы всех уровней, без загрузки уровней. */
export function searchNodes(index, project, query) {
  const text = query.trim().toLowerCase();
  if (!text || !index || !project) return [];

  const levelNames = new Map(project.levels.map((level) => [level.id, level.name]));
  const hits = [];

  for (const node of index.nodes) {
    const title = node.title.toLowerCase();
    if (!title.includes(text)) continue;
    const score = title === text ? 0 : title.startsWith(text) ? 1 : 2;
    hits.push({
      ...node,
      score,
      levelName: levelNames.get(node.level) ?? node.level
    });
  }

  hits.sort((a, b) => a.score - b.score || a.title.localeCompare(b.title, 'ru'));
  return hits.slice(0, 40);
}
