/**
 * Адреса данных. Приложение живёт в v1/, данные — в UniNodeGUI/data/,
 * поэтому корень считается от import.meta.url, а не от текущей страницы.
 */
const ROOT = new URL('../../../', import.meta.url);

export const DATA_ROOT = new URL('data/', ROOT);

export const paths = {
  project: (projectId: string): URL => new URL(`${projectId}/project.json`, DATA_ROOT),
  index: (projectId: string): URL => new URL(`${projectId}/index.json`, DATA_ROOT),
  level: (projectId: string, levelId: string): URL =>
    new URL(`${projectId}/levels/${levelId}/level.json`, DATA_ROOT),
  edges: (projectId: string, levelId: string): URL =>
    new URL(`${projectId}/levels/${levelId}/edges.json`, DATA_ROOT),
  node: (projectId: string, levelId: string, nodeId: string): URL =>
    new URL(`${projectId}/levels/${levelId}/nodes/${nodeId}/node.json`, DATA_ROOT),
  content: (projectId: string, levelId: string, nodeId: string, entry: string): URL =>
    new URL(`${projectId}/levels/${levelId}/nodes/${nodeId}/${entry}`, DATA_ROOT),
  bundle: (projectId: string, levelId: string): URL =>
    new URL(`api/projects/${projectId}/levels/${levelId}/bundle`, ROOT)
};
