/** Маршрут живёт в адресной строке: проект, уровень, выбранный узел. */
const DEFAULT_PROJECT = 'warehouse';

export function readRoute() {
  const params = new URLSearchParams(window.location.search);
  return {
    projectId: params.get('project') || DEFAULT_PROJECT,
    levelId: params.get('level'),
    nodeId: params.get('node')
  };
}

export function routeUrl({ projectId, levelId, nodeId }) {
  const params = new URLSearchParams();
  if (projectId) params.set('project', projectId);
  if (levelId) params.set('level', levelId);
  if (nodeId) params.set('node', nodeId);
  const query = params.toString();
  return `${window.location.pathname}${query ? `?${query}` : ''}`;
}

export function writeRoute(route, mode = 'push') {
  const url = routeUrl(route);
  if (mode === 'replace') window.history.replaceState({ ...route }, '', url);
  else window.history.pushState({ ...route }, '', url);
}
