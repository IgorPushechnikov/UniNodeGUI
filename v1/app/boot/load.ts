import { paths } from './paths.ts';
import type { IndexDoc } from '../state.ts';
import type { Edge, Level, Node, Project } from '@shared/types/domain.ts';

/**
 * Загрузка проекта, уровня и файлов содержимого.
 * Уровень кешируется целиком: возврат назад не должен ходить в сеть заново.
 */
const jsonCache = new Map<string, Promise<unknown>>();
const levelCache = new Map<string, Promise<LoadedLevel>>();

async function getJson<T>(url: URL): Promise<T> {
  const key = url.href;
  let promise = jsonCache.get(key) as Promise<T> | undefined;
  if (!promise) {
    promise = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${url.pathname}`);
      return response.json() as Promise<T>;
    });
    jsonCache.set(key, promise);
    promise.catch(() => jsonCache.delete(key));
  }
  return promise;
}

export interface LoadedLevel {
  level: Level;
  nodes: Node[];
  edges: Edge[];
}

export async function loadProject(projectId: string): Promise<{ project: Project; index: IndexDoc }> {
  const [project, index] = await Promise.all([
    getJson<Project>(paths.project(projectId)),
    getJson<IndexDoc>(paths.index(projectId))
  ]);
  return { project, index };
}

export async function loadLevel(projectId: string, levelId: string): Promise<LoadedLevel> {
  const key = `${projectId}/${levelId}`;
  let promise = levelCache.get(key);
  if (!promise) {
    promise = (async () => {
      const [level, edgesDoc] = await Promise.all([
        getJson<Level>(paths.level(projectId, levelId)),
        getJson<{ edges: Edge[] }>(paths.edges(projectId, levelId))
      ]);
      const nodes = await Promise.all(level.nodes.map((nodeId) => getJson<Node>(paths.node(projectId, levelId, nodeId))));
      return { level, nodes, edges: edgesDoc.edges ?? [] };
    })();
    levelCache.set(key, promise);
    promise.catch(() => levelCache.delete(key));
  }
  return promise;
}

export async function loadText(url: URL): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url.pathname}`);
  return response.text();
}

export interface LevelBundle {
  ok: boolean;
  error?: string;
  level?: Level;
  nodes?: Node[];
  edges?: Edge[];
}

/**
 * Уровень одним запросом через API: сервер сам читает БД, поэтому
 * исчезнувший уровень (например, после отмены свёртки) приходит как
 * { ok: false }, а не как россыпь 404 в консоли браузера. Без кеша:
 * производные статусы всегда считаются по свежим данным.
 */
export async function loadLevelBundle(projectId: string, levelId: string): Promise<LevelBundle> {
  const url = paths.bundle(projectId, levelId);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url.pathname}`);
  return response.json() as Promise<LevelBundle>;
}

export function resetCache(): void {
  jsonCache.clear();
  levelCache.clear();
}

/** После записи уровень перечитывается из файлов, а не из памяти. */
export function dropLevel(projectId: string, levelId: string): void {
  const marker = `/data/${projectId}/levels/${levelId}/`;
  levelCache.delete(`${projectId}/${levelId}`);
  for (const key of [...jsonCache.keys()]) {
    if (new URL(key).pathname.includes(marker)) jsonCache.delete(key);
  }
}

/** Новый уровень меняет манифест и индекс проекта: их тоже перечитываем. */
export function dropProject(projectId: string): void {
  const marker = `/data/${projectId}/`;
  for (const key of [...jsonCache.keys()]) {
    if (new URL(key).pathname.includes(marker)) jsonCache.delete(key);
  }
  for (const key of [...levelCache.keys()]) {
    if (key.startsWith(`${projectId}/`)) levelCache.delete(key);
  }
}
