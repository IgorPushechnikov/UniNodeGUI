/**
 * Адреса данных. Приложение живёт в v1/, данные — в UniNodeGUI/data/,
 * поэтому корень считается от import.meta.url, а не от текущей страницы.
 */
const ROOT = new URL('../../../', import.meta.url);

export const DATA_ROOT = new URL('data/', ROOT);

export const paths = {
  project: (projectId) => new URL(`${projectId}/project.json`, DATA_ROOT),
  index: (projectId) => new URL(`${projectId}/index.json`, DATA_ROOT),
  level: (projectId, levelId) => new URL(`${projectId}/levels/${levelId}/level.json`, DATA_ROOT),
  edges: (projectId, levelId) => new URL(`${projectId}/levels/${levelId}/edges.json`, DATA_ROOT),
  node: (projectId, levelId, nodeId) => new URL(`${projectId}/levels/${levelId}/nodes/${nodeId}/node.json`, DATA_ROOT),
  content: (projectId, levelId, nodeId, entry) =>
    new URL(`${projectId}/levels/${levelId}/nodes/${nodeId}/${entry}`, DATA_ROOT)
};
