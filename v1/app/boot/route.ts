/** Маршрут живёт в адресной строке: проект, уровень, выбранный узел. */
const DEFAULT_PROJECT = 'warehouse';

export interface Route {
  projectId: string;
  levelId: string | null;
  nodeId: string | null;
}

export function readRoute(): Route {
  const params = new URLSearchParams(window.location.search);
  return {
    projectId: params.get('project') || DEFAULT_PROJECT,
    levelId: params.get('level'),
    nodeId: params.get('node')
  };
}

export function routeUrl(route: Partial<Route>): string {
  const params = new URLSearchParams();
  if (route.projectId) params.set('project', route.projectId);
  if (route.levelId) params.set('level', route.levelId);
  if (route.nodeId) params.set('node', route.nodeId);
  const query = params.toString();
  return `${window.location.pathname}${query ? `?${query}` : ''}`;
}

export function writeRoute(route: Partial<Route>, mode: 'push' | 'replace' = 'push'): void {
  const url = routeUrl(route);
  if (mode === 'replace') window.history.replaceState({ ...route }, '', url);
  else window.history.pushState({ ...route }, '', url);
}
