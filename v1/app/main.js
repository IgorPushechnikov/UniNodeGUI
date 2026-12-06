import { createStore } from './state.js';
import { readRoute, routeUrl, writeRoute } from './boot/route.js';
import { loadLevel, loadProject, resetCache } from './boot/load.js';
import { applyPreferences, loadPreferences } from './shell/preferences.js';
import { createResizers } from './shell/splitter.js';
import { createScene } from './modules/scene/scene.js';
import { createViewport } from './modules/viewport/viewport.js';
import { createMinimap } from './modules/viewport/minimap.js';
import { lodFor } from './modules/budget/budget.js';
import { createTopbar } from './shell/topbar.js';
import { createRail } from './shell/rail.js';
import { createInspector } from './shell/inspector.js';
import { createTabs } from './shell/tabs.js';
import { createProtocolView } from './shell/protocol.js';
import { createStatusbar } from './shell/statusbar.js';
import { createOverlays } from './shell/overlays.js';
import { createProtocol } from '@shared/protocol/index';
import { derivePorts, diffContract, statusOf } from '@shared/facade/index';
import { validateLevel, validateProject } from '@shared/validation/index';
import { searchNodes } from './modules/search/search.js';
import { createSaver } from './boot/save.js';
import { createHistory } from './modules/edit/history.js';
import { createCommands } from './modules/edit/commands.js';
import { createNodeDrag } from './modules/edit/nodes.js';
import { createEdgeEditor } from './modules/edit/edges.js';
import { createGrouping } from './modules/edit/group.js';
import { createPresetDrop } from './modules/edit/drop.js';
import { blankNode, loadPresets } from './modules/edit/presets.js';

const BOOKMARKS_KEY = 'uninode.bookmarks.v1';
const TABS_KEY = 'uninode.tabs.v1';

const byId = (id) => document.getElementById(id);

function readBookmarks() {
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Открытые вкладки помнятся до закрытия окна: перезагрузка их не теряет. */
function readTabs(projectId) {
  try {
    const raw = sessionStorage.getItem(TABS_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.projectId === projectId && Array.isArray(saved.tabs) ? saved.tabs : [];
  } catch {
    return [];
  }
}

function saveTabs() {
  const state = store.get();
  try {
    sessionStorage.setItem(TABS_KEY, JSON.stringify({ projectId: state.projectId, tabs: state.tabs }));
  } catch {
    // без sessionStorage вкладки живут до перезагрузки
  }
}

const store = createStore({
  projectId: null,
  project: null,
  index: null,
  levelId: null,
  level: null,
  nodes: [],
  edges: [],
  tabs: [],
  camera: { x: 0, y: 0, k: 1 },
  selectedId: null,
  selectedIds: [],
  statuses: {},
  issues: [],
  railTab: 'catalog',
  inspectorTab: 'properties',
  search: '',
  lod: 'full',
  bookmarks: readBookmarks()
});

const protocol = createProtocol();
const actions = {};
const sceneEl = byId('scene');
const loading = byId('loading');

const overlays = createOverlays({ ctx: byId('ctx'), toasts: byId('toasts') });
const scene = createScene({
  surface: sceneEl,
  nodesLayer: byId('nodes'),
  edgesLayer: byId('edges'),
  emptyEl: byId('empty-level'),
  store,
  actions
});
const viewport = createViewport({
  surface: sceneEl,
  world: byId('world'),
  store,
  onBackgroundClick: () => select(null)
});
const minimap = createMinimap({
  surface: byId('minimap-svg'),
  store,
  viewport,
  onNavigate: (x, y) => viewport.centerOn(x, y)
});
const topbar = createTopbar({
  crumbs: byId('crumbs'),
  rendered: byId('c-rendered'),
  total: byId('c-total'),
  atoms: byId('c-atoms'),
  projectEl: byId('project-name'),
  store,
  actions
});
const rail = createRail({
  tabsEl: byId('rail-tabs'),
  bodyEl: byId('rail-body'),
  searchEl: byId('search'),
  store,
  actions
});
const tabsView = createTabs({ container: byId('leveltabs'), store, actions });
const inspector = createInspector({
  titleEl: byId('inspector-title'),
  tabsEl: byId('inspector-tabs'),
  bodyEl: byId('inspector-body'),
  store,
  actions
});
const protocolView = createProtocolView({
  root: byId('protocol'),
  body: byId('protocol-body'),
  copyBtn: byId('btn-copy'),
  clearBtn: byId('btn-clear'),
  collapseBtn: byId('btn-collapse')
});
const statusbar = createStatusbar({
  els: {
    zoom: byId('st-zoom'),
    lod: byId('st-lod'),
    edges: byId('st-edges'),
    fps: byId('st-fps'),
    budget: byId('st-budget'),
    folded: byId('st-folded'),
    depth: byId('st-depth'),
    save: byId('st-save'),
    hudZoom: byId('hud-zoom'),
    hudLod: byId('hud-lod'),
    hudEdges: byId('hud-edges'),
    hudFps: byId('hud-fps')
  },
  store
});

const saver = createSaver({
  onStatus: (status) => statusbar.setSave(status),
  onError: (task, error) => overlays.toast(`Не сохранилось: ${task.label} — ${error.message}`, 'err')
});

const history = createHistory({
  onChange: (state) => {
    document.body.dataset.canUndo = state.canUndo ? '1' : '0';
    document.body.dataset.canRedo = state.canRedo ? '1' : '0';
  }
});

/** Общий хвост любой правки: строка в протокол и предупреждение о замечаниях. */
function logCommit({ label, issues }) {
  protocolView.log(protocol.event('edit.commit', { label, issues: issues.length }));
  const errors = issues.filter((issue) => issue.severity === 'error');
  if (errors.length > 0) overlays.toast(`Замечаний уровня: ${errors.length} — ${errors[0].message}`, 'warn');
}

const commands = createCommands({
  store,
  saver,
  history,
  onCommit: logCommit
});

const grouping = createGrouping({ store, saver, history, onCommit: logCommit });

createNodeDrag({ surface: sceneEl, store, viewport, commands });
createEdgeEditor({ surface: sceneEl, world: byId('world'), store, viewport, commands, overlays });

// Пресет из каталога можно перетащить в точку сцены: узел встанет под курсором.
createPresetDrop({ surface: sceneEl, viewport, onDrop: (presetId, point) => actions.addNode(presetId, point) });

const preferences = loadPreferences();
applyPreferences(preferences);
createResizers();

window.addEventListener('storage', (event) => {
  if (event.key === 'uninode.settings.v1') applyPreferences(loadPreferences());
});

const hint = byId('hint');
let hintTimer = setTimeout(() => hint.classList.add('fade'), 12000);
for (const type of ['pointerdown', 'wheel', 'keydown']) {
  window.addEventListener(
    type,
    () => {
      clearTimeout(hintTimer);
      hint.classList.add('fade');
    },
    { once: true, passive: true }
  );
}

let navToken = 0;

function summarizeIssues(issues) {
  return {
    total: issues.length,
    errors: issues.filter((issue) => issue.severity === 'error').length,
    warnings: issues.filter((issue) => issue.severity === 'warn').length
  };
}

function showLoading(text) {
  loading.textContent = text;
  loading.classList.remove('hidden');
}

function hideLoading() {
  loading.classList.add('hidden');
}

function select(nodeId, { additive = false } = {}) {
  const state = store.get();
  if (nodeId && !state.nodes.some((node) => node.id === nodeId)) return;

  let selectedIds;
  if (!nodeId) selectedIds = [];
  else if (additive) {
    selectedIds = state.selectedIds.includes(nodeId)
      ? state.selectedIds.filter((id) => id !== nodeId)
      : [...state.selectedIds, nodeId];
  } else selectedIds = [nodeId];

  const primary = selectedIds.includes(nodeId) ? nodeId : (selectedIds.at(-1) ?? null);
  store.set({ selectedId: primary, selectedIds });
  protocolView.log(protocol.event('node.select', { node: primary, count: selectedIds.length }));
  writeRoute({ projectId: state.projectId, levelId: state.levelId, nodeId: primary }, 'replace');
}

function goUp() {
  const state = store.get();
  if (!state.level?.parent) return;
  navigate(state.level.parent, state.level.ownerNode ?? null);
}

function openWindow(levelId) {
  const state = store.get();
  if (!state.projectId || !levelId) return;
  window.open(routeUrl({ projectId: state.projectId, levelId }), '_blank', 'noopener');
}

function openSettings() {
  window.open(`settings.html?project=${encodeURIComponent(store.get().projectId ?? 'warehouse')}`, '_blank', 'noopener');
}

async function copyText(text, message = 'Скопировано') {
  try {
    await navigator.clipboard.writeText(text);
    overlays.toast(message);
  } catch {
    overlays.toast('Буфер обмена недоступен', 'warn');
  }
}

function toggleBookmark(levelId) {
  if (!levelId) return;
  const state = store.get();
  const bookmarks = state.bookmarks.includes(levelId)
    ? state.bookmarks.filter((id) => id !== levelId)
    : [...state.bookmarks, levelId];
  try {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(bookmarks));
  } catch {
    // закладки останутся до перезагрузки
  }
  store.set({ bookmarks });
}

/** Уровень открывается в новой вкладке; уже открытый — просто активируется. */
function openLevel(levelId, nodeId = null) {
  const state = store.get();
  if (!levelId || !state.project?.levels.some((level) => level.id === levelId)) return;
  if (levelId === state.levelId) {
    if (nodeId && nodeId !== state.selectedId) select(nodeId);
    return;
  }
  navigate(levelId, nodeId);
}

function activateTab(levelId) {
  const state = store.get();
  if (levelId === state.levelId) return;
  navigate(levelId);
}

/** Закрытие вкладки: активная уступает соседу, последняя — корню проекта. */
function closeTab(levelId) {
  const state = store.get();
  if (!state.tabs.includes(levelId)) return;
  const tabs = state.tabs.filter((id) => id !== levelId);

  if (levelId !== state.levelId) {
    store.set({ tabs });
    return;
  }

  const index = state.tabs.indexOf(levelId);
  const next = tabs[Math.min(index, tabs.length - 1)] ?? state.project?.rootLevel;
  store.set({ tabs });
  if (next) navigate(next);
}

/** Перестановка вкладок: тянут за ярлык, вставляют до или после цели. */
function moveTab(dragId, targetId, after) {
  const state = store.get();
  if (dragId === targetId) return;
  if (!state.tabs.includes(dragId) || !state.tabs.includes(targetId)) return;
  const tabs = state.tabs.filter((id) => id !== dragId);
  const index = tabs.indexOf(targetId);
  tabs.splice(after ? index + 1 : index, 0, dragId);
  store.set({ tabs });
}

/** Оставить одну вкладку: остальные закрываются без перехода. */
function closeOthers(levelId) {
  const state = store.get();
  if (!state.tabs.includes(levelId)) return;
  if (state.tabs.length === 1) return;
  store.set({ tabs: [levelId] });
  if (state.levelId !== levelId) navigate(levelId);
}

function tabMenu(levelId, x, y) {
  const state = store.get();
  const single = state.tabs.length < 2;
  overlays.menu(
    [
      { label: 'Открыть уровень', action: () => activateTab(levelId), disabled: levelId === state.levelId },
      '-',
      { label: 'Закрыть вкладку', action: () => closeTab(levelId), disabled: single },
      { label: 'Закрыть остальные', action: () => closeOthers(levelId), disabled: single },
      '-',
      { label: 'Открыть в новом окне', action: () => openWindow(levelId) }
    ],
    x,
    y
  );
}

async function undo() {
  const label = await commands.undo();
  if (!label) {
    overlays.toast('Отменять нечего');
    return;
  }
  protocolView.log(protocol.event('edit.undo', { label }));
  overlays.toast(`Отменено: ${label}`);
}

async function redo() {
  const label = await commands.redo();
  if (!label) {
    overlays.toast('Повторять нечего');
    return;
  }
  protocolView.log(protocol.event('edit.redo', { label }));
  overlays.toast(`Повторено: ${label}`);
}

function deleteNode(nodeId) {
  const node = store.get().nodes.find((item) => item.id === nodeId);
  if (!node) return;
  commands.removeNode(nodeId);
  protocolView.log(protocol.event('edit.delete', { node: nodeId }));
  overlays.toast(`Узел «${node.title}» удалён — Ctrl+Z вернёт`);
}

async function duplicateNode(nodeId) {
  const node = store.get().nodes.find((item) => item.id === nodeId);
  if (!node) return;
  const result = await commands.duplicateNode(nodeId);
  if (!result.ok) {
    overlays.toast(result.error, 'warn');
    return;
  }
  select(result.id);
  protocolView.log(protocol.event('edit.duplicate', { from: nodeId, to: result.id }));
  overlays.toast(`Копия узла «${node.title}» — Ctrl+Z уберёт`);
}

async function insertMerge(edgeId) {
  const result = await commands.insertMerge(edgeId);
  if (!result.ok) {
    overlays.toast(result.error, 'warn');
    return;
  }
  select(result.id);
  protocolView.log(protocol.event('edit.merge', { edge: edgeId, node: result.id }));
  overlays.toast('Объединение поставлено: второй вход свободен — Ctrl+Z вернёт связь');
}

function deleteEdge(edgeId) {
  commands.removeEdge(edgeId);
  protocolView.log(protocol.event('edit.delete', { edge: edgeId }));
  overlays.toast('Связь удалена — Ctrl+Z вернёт');
}

function edgeMenu(edgeId, x, y) {
  const edge = store.get().edges.find((item) => item.id === edgeId);
  if (!edge) return;
  overlays.menu(
    [
      { label: 'Поставить объединение ⋈', action: () => insertMerge(edgeId) },
      '-',
      { label: 'Удалить связь', action: () => deleteEdge(edgeId) },
      { label: 'Выбрать источник', action: () => select(edge.from.node) },
      { label: 'Копировать идентификатор', action: () => copyText(edgeId, 'Идентификатор связи скопирован') }
    ],
    x,
    y
  );
}

function nodeMenu(node, x, y) {
  if (!node) return;
  const state = store.get();
  const items = [];

  if (node.childLevel) {
    items.push({ label: 'Войти в уровень', hint: '2×клик', action: () => navigate(node.childLevel) });
    items.push({ label: 'Развернуть группу', action: () => actions.expandGroup(node.id) });
  }
  items.push({ label: 'Выбрать', action: () => select(node.id) });
  if (node.childLevel) {
    items.push({ label: 'Открыть в новом окне', action: () => openWindow(node.childLevel) });
  }
  items.push({ label: 'Копировать идентификатор', action: () => copyText(node.id, 'Идентификатор скопирован') });
  items.push('-');
  if (node.childLevel) {
    const marked = state.bookmarks.includes(node.childLevel);
    items.push({ label: marked ? 'Убрать закладку' : 'В закладки', action: () => toggleBookmark(node.childLevel) });
  }
  items.push({
    label: 'Свойства узла',
    action: () => {
      store.set({ inspectorTab: 'properties' });
      select(node.id);
    }
  });
  items.push('-');
  items.push({ label: 'Дублировать узел', hint: 'Ctrl+D', action: () => duplicateNode(node.id) });
  items.push({ label: 'Удалить узел', action: () => deleteNode(node.id) });

  overlays.menu(items, x, y);
}

function backgroundMenu(x, y) {
  overlays.menu(
    [
      { label: 'Вписать уровень', hint: 'F', action: () => viewport.fit(store.get().nodes) },
      { label: 'Уровень выше', hint: 'Esc', action: goUp, disabled: !store.get().level?.parent },
      '-',
      { label: 'Обновить данные', action: refresh },
      { label: 'Настройки вида', action: openSettings }
    ],
    x,
    y
  );
}

async function refresh() {
  await saver.flush();
  resetCache();
  navigate(store.get().levelId, store.get().selectedId, { replace: true });
  overlays.toast('Данные перечитаны');
}

async function computeStatuses(levelId, nodes) {
  const state = store.get();
  const groups = nodes.filter((node) => node.childLevel);
  if (groups.length === 0) return;

  const entries = await Promise.all(
    groups.map(async (node) => {
      try {
        const child = await loadLevel(state.projectId, node.childLevel);
        const derived = derivePorts(child.nodes);
        const diff = diffContract(node.contract, derived);
        return [node.id, { status: statusOf(node.contract, derived), diff, derived }];
      } catch (error) {
        return [
          node.id,
          { status: 'broken', diff: { entries: [], severity: 'broken' }, derived: { in: [], out: [] }, error: error.message }
        ];
      }
    })
  );

  if (store.get().levelId !== levelId) return;

  const statuses = { ...store.get().statuses };
  for (const [id, info] of entries) statuses[id] = info;
  store.set({ statuses });

  const counts = entries.reduce((acc, [, info]) => {
    acc[info.status] = (acc[info.status] ?? 0) + 1;
    return acc;
  }, {});
  protocolView.log(protocol.event('contract.derive', { level: levelId, ...counts }));
}

async function navigate(levelId, nodeId = null, options = {}) {
  const state = store.get();
  if (!state.project || !levelId) return;

  const token = ++navToken;
  const request = protocol.request('level.load', { level: levelId });
  protocolView.log(request);
  showLoading('загрузка уровня…');
  let failed = false;

  try {
    const data = await loadLevel(state.projectId, levelId);
    if (token !== navToken) return;

    const levelIds = new Set(state.project.levels.map((level) => level.id));
    const issues = validateLevel(data.level, data.nodes, data.edges, { levelIds });
    const selectedId = nodeId && data.nodes.some((node) => node.id === nodeId) ? nodeId : null;
    const open = store.get().tabs;
    const tabs = open.includes(levelId) ? open : [...open, levelId];

    store.set({
      levelId,
      level: data.level,
      nodes: data.nodes,
      edges: data.edges,
      tabs,
      selectedId,
      selectedIds: selectedId ? [selectedId] : [],
      statuses: {},
      issues
    });

    protocolView.log(
      protocol.response(request.id, {
        level: data.level.name,
        nodes: data.nodes.length,
        edges: data.edges.length,
        issues: issues.length
      })
    );

    writeRoute({ projectId: state.projectId, levelId, nodeId: selectedId }, options.replace ? 'replace' : 'push');

    requestAnimationFrame(() => {
      if (token === navToken) viewport.fit(store.get().nodes);
    });

    computeStatuses(levelId, data.nodes);
  } catch (error) {
    if (token !== navToken) return;
    failed = true;
    protocolView.log(protocol.error('level.load', { level: levelId }, error.message));
    overlays.toast(`Уровень не загрузился: ${error.message}`, 'err');
    showLoading(`Ошибка загрузки: ${error.message}`);
  } finally {
    if (token === navToken && !failed) hideLoading();
  }
}

Object.assign(actions, {
  navigate: (levelId, nodeId) => navigate(levelId, nodeId),
  openLevel,
  activateTab,
  closeTab,
  moveTab,
  tabMenu,
  select,
  enter: (nodeId) => {
    const node = store.get().nodes.find((item) => item.id === nodeId);
    if (node?.childLevel) openLevel(node.childLevel);
    else select(nodeId);
  },
  up: goUp,
  openWindow,
  openSettings,
  openHit: (hit) => openLevel(hit.level, hit.id),
  toggleBookmark,
  nodeMenu,
  edgeMenu,
  deleteNode,
  deleteEdge,
  duplicateNode,
  insertMerge,
  backgroundMenu,
  undo,
  redo,
  commands,
  toast: (message, kind) => overlays.toast(message, kind),
  contractChanged: () => computeStatuses(store.get().levelId, store.get().nodes),
  groupSelection: async (ids) => {
    const result = await grouping.collapse(ids);
    if (!result.ok) {
      overlays.toast(result.error, 'warn');
      return;
    }
    protocolView.log(protocol.event('edit.group', { nodes: ids.length, level: result.levelId }));
    overlays.toast('Узлы свёрнуты в группу — Ctrl+Z вернёт');
    computeStatuses(store.get().levelId, store.get().nodes);
  },
  expandGroup: async (nodeId) => {
    const node = store.get().nodes.find((item) => item.id === nodeId);
    if (!node?.childLevel) {
      overlays.toast('Это не группа: разворачивать нечего', 'warn');
      return;
    }
    const result = await grouping.expand(nodeId);
    if (!result.ok) {
      overlays.toast(result.error, 'warn');
      return;
    }
    protocolView.log(protocol.event('edit.expand', { node: nodeId, nodes: result.nodes, level: result.level }));
    overlays.toast(`Группа «${node.title}» развёрнута: узлов ${result.nodes} — Ctrl+Z вернёт`);
  },
  deleteNodes: (ids) => {
    commands.removeNodes(ids);
    overlays.toast(`Удалено узлов: ${ids.length} — Ctrl+Z вернёт`);
  },
  addNode: async (presetId, position = null) => {
    const state = store.get();
    if (!state.level) return;
    let point = position;
    if (!point) {
      const view = viewport.viewRect();
      point = { x: Math.round(view.x + view.w / 2), y: Math.round(view.y + view.h / 2) };
    }
    const number = state.nodes.filter((node) => node.id.startsWith(`${presetId}-`)).length + 1;
    const node = blankNode(presetId, { id: `${presetId}-${number}`, position: { x: Math.round(point.x), y: Math.round(point.y) } });
    const result = await commands.addNode(node);
    if (result.ok) {
      select(result.id);
      overlays.toast(`Добавлен узел: ${node.title}`);
    }
  }
});

byId('btn-window').addEventListener('click', () => openWindow(store.get().levelId));
byId('btn-settings').addEventListener('click', openSettings);
byId('btn-home').addEventListener('click', () => {
  window.location.href = '../index.html';
});
byId('btn-newproject').addEventListener('click', () => {
  window.location.href = '../index.html#new';
});
byId('z-in').addEventListener('click', () => viewport.zoomBy(1.2));
byId('z-out').addEventListener('click', () => viewport.zoomBy(0.833));
byId('z-fit').addEventListener('click', () => viewport.fit(store.get().nodes));
byId('z-up').addEventListener('click', goUp);

const searchEl = byId('search');
searchEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    const state = store.get();
    const [hit] = searchNodes(state.index, state.project, state.search);
    if (hit) openLevel(hit.level, hit.id);
  } else if (event.key === 'Escape') {
    searchEl.value = '';
    store.set({ search: '' });
    searchEl.blur();
  }
});

document.addEventListener('keydown', (event) => {
  const target = event.target;
  if (target instanceof Element && target.closest('input, textarea, select')) return;
  const ctrl = event.ctrlKey || event.metaKey;
  if (ctrl && (event.key === 'z' || event.key === 'я' || event.key === 'Z' || event.key === 'Я')) {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if (ctrl && (event.key === 'y' || event.key === 'н' || event.key === 'Y' || event.key === 'Н')) {
    event.preventDefault();
    redo();
    return;
  }
  if (ctrl && (event.key === 'd' || event.key === 'в' || event.key === 'D' || event.key === 'В')) {
    event.preventDefault();
    if (store.get().selectedId) duplicateNode(store.get().selectedId);
    return;
  }
  if (event.key === 'Escape') {
    if (store.get().selectedId) select(null);
    else goUp();
  } else if (event.key === 'f' || event.key === 'F' || event.key === 'а' || event.key === 'А') {
    viewport.fit(store.get().nodes);
  } else if (event.key === '+' || event.key === '=') {
    viewport.zoomBy(1.2);
  } else if (event.key === '-') {
    viewport.zoomBy(0.833);
  } else if (event.key === 'ArrowUp' && event.altKey) {
    goUp();
  }
});

window.addEventListener('popstate', () => {
  const route = readRoute();
  const state = store.get();
  if (route.projectId !== state.projectId) {
    window.location.reload();
    return;
  }
  if (route.levelId && route.levelId !== state.levelId) {
    navigate(route.levelId, route.nodeId, { replace: true });
  } else if (route.nodeId !== state.selectedId) {
    select(route.nodeId);
  }
});

let prev = { ...store.get() };
store.subscribe((state) => {
  const changed = (key) => state[key] !== prev[key];

  if (changed('project') || changed('index')) {
    topbar.render();
    rail.render();
    inspector.render();
  }
  if (changed('levelId') || changed('level') || changed('nodes') || changed('edges')) {
    scene.render();
    topbar.render();
    rail.render();
    inspector.render();
    statusbar.render();
    minimap.render();
    tabsView.render();
  }
  if (changed('tabs')) {
    tabsView.render();
    saveTabs();
  }
  if (changed('selectedId') || changed('selectedIds')) {
    scene.highlight();
    inspector.render();
    rail.render();
  }
  if (changed('statuses')) {
    scene.applyStatuses();
    inspector.render();
  }
  if (changed('railTab') || changed('search') || changed('bookmarks') || changed('issues')) rail.render();
  if (changed('inspectorTab')) inspector.render();
  if (changed('lod')) {
    scene.applyLod();
    statusbar.render();
  }
  if (changed('camera')) {
    minimap.render();
    statusbar.render();
    const lod = lodFor(state.camera.k);
    if (lod !== state.lod) queueMicrotask(() => store.set({ lod }));
  }

  prev = { ...store.get() };
});

let frames = 0;
let last = performance.now();
function tick(now) {
  frames += 1;
  if (now - last >= 500) {
    statusbar.setFps(Math.round((frames * 1000) / (now - last)));
    frames = 0;
    last = now;
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

topbar.render();
rail.render();
inspector.render();
statusbar.render();

async function boot() {
  const route = readRoute();
  store.set({ projectId: route.projectId });

  const request = protocol.request('project.load', { project: route.projectId });
  protocolView.log(request);

  try {
    // Каталог пресетов нужен и панели, и добавлению узлов — грузим до проекта.
    await loadPresets();
    const { project, index } = await loadProject(route.projectId);
    const known = new Set(project.levels.map((level) => level.id));
    const tabs = readTabs(route.projectId).filter((id) => known.has(id));
    store.set({ project, index, tabs });
    protocolView.log(
      protocol.response(request.id, { name: project.name, levels: project.levels.length, nodes: index.nodes.length })
    );

    const issues = validateProject(project);
    protocolView.log(protocol.event('project.validate', summarizeIssues(issues)));
    if (issues.length > 0) overlays.toast(`Манифест проекта: замечаний ${issues.length}`, 'warn');

    const levelId = route.levelId && known.has(route.levelId) ? route.levelId : project.rootLevel;
    await navigate(levelId, route.nodeId, { replace: true });
  } catch (error) {
    protocolView.log(protocol.error('project.load', { project: route.projectId }, error.message));
    showLoading(`Проект не загрузился: ${error.message}`);
    overlays.toast('Проект не загрузился', 'err');
  }
}

boot();

/** Точка входа для проверок и отладки из консоли браузера. */
window.uninode = { store, actions, commands, saver, protocol };
