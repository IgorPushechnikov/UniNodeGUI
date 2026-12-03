import { paths } from './paths.js';

/**
 * Загрузка проекта, уровня и файлов содержимого.
 * Уровень кешируется целиком: возврат назад не должен ходить в сеть заново.
 */
const jsonCache = new Map();
const levelCache = new Map();

async function getJson(url) {
  const key = url.href;
  let promise = jsonCache.get(key);
  if (!promise) {
    promise = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${url.pathname}`);
      return response.json();
    });
    jsonCache.set(key, promise);
    promise.catch(() => jsonCache.delete(key));
  }
  return promise;
}

export async function loadProject(projectId) {
  const [project, index] = await Promise.all([getJson(paths.project(projectId)), getJson(paths.index(projectId))]);
  return { project, index };
}

export async function loadLevel(projectId, levelId) {
  const key = `${projectId}/${levelId}`;
  let promise = levelCache.get(key);
  if (!promise) {
    promise = (async () => {
      const [level, edgesDoc] = await Promise.all([
        getJson(paths.level(projectId, levelId)),
        getJson(paths.edges(projectId, levelId))
      ]);
      const nodes = await Promise.all(level.nodes.map((nodeId) => getJson(paths.node(projectId, levelId, nodeId))));
      return { level, nodes, edges: edgesDoc.edges ?? [] };
    })();
    levelCache.set(key, promise);
    promise.catch(() => levelCache.delete(key));
  }
  return promise;
}

export async function loadText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url.pathname}`);
  return response.text();
}

export function resetCache() {
  jsonCache.clear();
  levelCache.clear();
}

/** После записи уровень перечитывается из файлов, а не из памяти. */
export function dropLevel(projectId, levelId) {
  const marker = `/data/${projectId}/levels/${levelId}/`;
  levelCache.delete(`${projectId}/${levelId}`);
  for (const key of [...jsonCache.keys()]) {
    if (new URL(key).pathname.includes(marker)) jsonCache.delete(key);
  }
}

/** Новый уровень меняет манифест и индекс проекта: их тоже перечитываем. */
export function dropProject(projectId) {
  const marker = `/data/${projectId}/`;
  for (const key of [...jsonCache.keys()]) {
    if (new URL(key).pathname.includes(marker)) jsonCache.delete(key);
  }
  for (const key of [...levelCache.keys()]) {
    if (key.startsWith(`${projectId}/`)) levelCache.delete(key);
  }
}
