/**
 * Адреса данных. В браузере корень — origin страницы: приложение всегда живёт
 * под /v1/, данные — под /data/, API — под /api/. Так адреса не зависят от
 * сборщика: import.meta.url в bundle указывает на assets/ и Vite подменяет
 * базу относительных URL, что ломало пути (assets/data/...). В Node (проверки)
 * location нет — берём file:/// как формальную базу, адреса там не вызываются.
 */
const BASE = globalThis.location?.href ?? 'file:///';
const pageOrigin = new URL(BASE).origin; // «null» для file: — берём file:/// как базу
const ORIGIN = pageOrigin === 'null' ? 'file:///' : pageOrigin;

export const DATA_ROOT = new URL('/data/', ORIGIN);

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
    new URL(`/api/projects/${projectId}/levels/${levelId}/bundle`, ORIGIN)
};
