import { createStore } from './state.ts';
import type { RunRecord } from './state.ts';
import { readRoute, routeUrl, writeRoute } from './boot/route.ts';
import { paths } from './boot/paths.ts';
import { loadLevel, loadLevelBundle, loadProject, resetCache, dropLevel } from './boot/load.ts';
import { applyPreferences } from './shell/preferences.ts';
import { dropLegacySettings, getSettings, importLegacySettings, loadSettings, saveSettings } from './boot/settings.ts';
import { createResizers } from './shell/splitter.ts';
import { createScene } from './modules/scene/scene.ts';
import { createViewport } from './modules/viewport/viewport.ts';
import { createMinimap } from './modules/viewport/minimap.ts';
import { nodeBox } from './modules/scene/geometry.ts';
import { lodFor } from './modules/budget/budget.ts';
import { createTopbar } from './shell/topbar.ts';
import { createRail } from './shell/rail.ts';
import { createInspector } from './shell/inspector.ts';
import { createTabs } from './shell/tabs.ts';
import { createProtocolView } from './shell/protocol.ts';
import { createStatusbar } from './shell/statusbar.ts';
import { createOverlays } from './shell/overlays.ts';
import type { MenuItem } from './shell/overlays.ts';
import { createProtocol } from '@shared/protocol/index';
import { derivePorts, diffContract, statusOf } from '@shared/facade/index';
import { validateLevel, validateProject } from '@shared/validation/index';
import type { Issue } from '@shared/validation/index';
import { searchNodes } from './modules/search/search.ts';
import type { SearchHit } from './modules/search/search.ts';
import { createSaver } from './boot/save.ts';
import { createHistory } from './modules/edit/history.ts';
import { createCommands } from './modules/edit/commands.ts';
import type { Commands, CommitInfo } from './modules/edit/commands.ts';
import { createNodeDrag } from './modules/edit/nodes.ts';
import { createEdgeEditor } from './modules/edit/edges.ts';
import { createGrouping } from './modules/edit/group.ts';
import { createPresetDrop } from './modules/edit/drop.ts';
import { blankNode, loadPresets } from './modules/edit/presets.ts';
import { loadDbTemplates } from './modules/edit/db-templates.ts';
import type { AppState, NodeStatus, Store } from './state.ts';
import type { Contract, Node, Position } from '@shared/types/domain.ts';

/** Элемент по идентификатору; разметка статична, отсутствие — ошибка сборки страницы. */
function byId<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`нет элемента #${id}`);
  return el as unknown as T;
}

const store = createStore<AppState>({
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
  taskFilter: '',
  ranNode: null,
  lastRuns: {},
  previewNode: null,
  lod: 'full',
  bookmarks: [],
  treeFolded: []
});
/**
 * Полный набор действий интерфейса: хаб, через который панели зовут друг друга.
 * Наполняется ниже через Object.assign — панели создаются раньше функций.
 */
interface AppActions {
  navigate(levelId: string | null, nodeId?: string | null): Promise<void>;
  openLevel(levelId: string | null, nodeId?: string | null): void;
  activateTab(levelId: string): void;
  closeTab(levelId: string): void;
  moveTab(from: string, to: string, after: boolean): void;
  tabMenu(levelId: string, x: number, y: number): void;
  select(nodeId: string | null, options?: { additive?: boolean }): void;
  selectMany(ids: string[], additive?: boolean): void;
  enter(nodeId: string): void;
  up(): void;
  openWindow(levelId: string | null): void;
  openSettings(): void;
  openHit(hit: SearchHit): void;
  openSymbol(target: { level: string; node: string; line?: number }): void;
  toggleBookmark(levelId: string | null): void;
  nodeMenu(node: Node | undefined, x: number, y: number): void;
  edgeMenu(edgeId: string, x: number, y: number): void;
  deleteNode(nodeId: string): void;
  deleteEdge(edgeId: string): void;
  duplicateNode(nodeId: string): Promise<void>;
  insertMerge(edgeId: string): Promise<void>;
  runNode(nodeId: string): Promise<void>;
  clearRun(): void;
  saveContent(nodeId: string, entry: string, text: string): Promise<void>;
  applyDbTable(nodeId: string): Promise<void>;
  openPreview(nodeId: string): void;
  closePreview(): void;
  backgroundMenu(x: number, y: number): void;
  undo(): Promise<void>;
  redo(): Promise<void>;
  commands: Commands;
  toast(message: string, kind?: string): void;
  contractChanged(): void;
  groupSelection(ids: string[]): Promise<void>;
  expandGroup(nodeId: string): Promise<void>;
  deleteNodes(ids: string[]): void;
  addNode(presetId: string, position?: Position | null): Promise<void>;
}

const protocol = createProtocol();
const actions = {} as AppActions;
const sceneEl = byId<SVGSVGElement>('scene');
const loading = byId('loading');

const overlays = createOverlays({ ctx: byId('ctx'), toasts: byId('toasts') });
const scene = createScene({
  surface: sceneEl,
  nodesLayer: byId<SVGGElement>('nodes'),
  edgesLayer: byId<SVGGElement>('edges'),
  emptyEl: byId('empty-level'),
  store,
  actions
});
const viewport = createViewport({
  surface: sceneEl,
  world: byId<SVGGElement>('world'),
  store,
  onBackgroundClick: () => select(null),
  marqueeEl: byId<SVGRectElement>('marquee'),
  onMarquee: (rect, additive) => {
    const ids = store
      .get()
      .nodes.filter((node) => {
        const box = nodeBox(node);
        return (
          node.position.x < rect.x + rect.w &&
          node.position.x + box.w > rect.x &&
          node.position.y < rect.y + rect.h &&
          node.position.y + box.h > rect.y
        );
      })
      .map((node) => node.id);
    selectMany(ids, additive);
  }
});
const minimap = createMinimap({
  surface: byId<SVGSVGElement>('minimap-svg'),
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
  searchEl: byId<HTMLInputElement>('search'),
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
  copyBtn: byId<HTMLButtonElement>('btn-copy'),
  clearBtn: byId<HTMLButtonElement>('btn-clear'),
  collapseBtn: byId<HTMLButtonElement>('btn-collapse')
});
const statusbar = createStatusbar({
  els: {
    zoom: byId('st-zoom'),
    lod: byId('st-lod'),
    edges: byId('st-edges'),
    fps: byId('st-fps'),
    nodes: byId('st-nodes'),
    folded: byId('st-folded'),    depth: byId('st-depth'),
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
function logCommit({ label, issues }: CommitInfo): void {
  protocolView.log(protocol.event('edit.commit', { label, issues: issues.length }));
  const errors = issues.filter((issue) => issue.severity === 'error');
  const first = errors[0];
  if (errors.length > 0 && first) overlays.toast(`Замечаний уровня: ${errors.length} — ${first.message}`, 'warn');
}

const commands = createCommands({
  store,
  saver,
  history,
  onCommit: logCommit
});

const grouping = createGrouping({ store, saver, history, onCommit: logCommit });

createNodeDrag({ surface: sceneEl, store, viewport, commands });
createEdgeEditor({ surface: sceneEl, world: byId<SVGGElement>('world'), store, viewport, commands, overlays });

// Пресет из каталога можно перетащить в точку сцены: узел встанет под курсором.
createPresetDrop({ surface: sceneEl, viewport, onDrop: (presetId, point) => void actions.addNode(presetId, point) });

createResizers();

const hint = byId('hint');
const hintTimer = setTimeout(() => hint.classList.add('fade'), 12000);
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

function summarizeIssues(issues: Issue[]): { total: number; errors: number; warnings: number } {
  return {
    total: issues.length,
    errors: issues.filter((issue) => issue.severity === 'error').length,
    warnings: issues.filter((issue) => issue.severity === 'warn').length
  };
}

function showLoading(text: string): void {
  loading.textContent = text;
  loading.classList.remove('hidden');
}

function hideLoading(): void {
  loading.classList.add('hidden');
}

/** Поиск в окне узлов: фокус на поле поиска левой панели и выделение текста. */
function focusSearch(): void {
  const input = byId<HTMLInputElement>('search');
  input.focus();
  input.select();
}

function select(nodeId: string | null, { additive = false } = {}): void {
  const state = store.get();
  if (nodeId && !state.nodes.some((node) => node.id === nodeId)) return;

  let selectedIds: string[];
  if (!nodeId) selectedIds = [];
  else if (additive) {
    selectedIds = state.selectedIds.includes(nodeId)
      ? state.selectedIds.filter((id) => id !== nodeId)
      : [...state.selectedIds, nodeId];
  } else selectedIds = [nodeId];

  const primary = nodeId !== null && selectedIds.includes(nodeId) ? nodeId : (selectedIds.at(-1) ?? null);
  store.set({ selectedId: primary, selectedIds });
  protocolView.log(protocol.event('node.select', { node: primary, count: selectedIds.length }));
  writeRoute({ projectId: state.projectId ?? '', levelId: state.levelId, nodeId: primary }, 'replace');
}

/** Выделение набора узлов: рамкой на сцене или другим списком. */
function selectMany(ids: string[], additive = false): void {
  const state = store.get();
  const known = ids.filter((id) => state.nodes.some((node) => node.id === id));
  const selectedIds = additive ? [...new Set([...state.selectedIds, ...known])] : known;
  const primary = selectedIds.at(-1) ?? null;
  store.set({ selectedId: primary, selectedIds });
  protocolView.log(protocol.event('node.select', { node: primary, count: selectedIds.length }));
  writeRoute({ projectId: state.projectId ?? '', levelId: state.levelId, nodeId: primary }, 'replace');
}

function goUp(): void {
  const state = store.get();
  if (!state.level?.parent) return;
  void navigate(state.level.parent, state.level.ownerNode ?? null);
}

function openWindow(levelId: string | null): void {
  const state = store.get();
  if (!state.projectId || !levelId) return;
  window.open(routeUrl({ projectId: state.projectId, levelId }), '_blank', 'noopener');
}

function openSettings(): void {
  window.open(`settings.html?project=${encodeURIComponent(store.get().projectId ?? 'warehouse')}`, '_blank', 'noopener');
}

async function copyText(text: string, message = 'Скопировано'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    overlays.toast(message);
  } catch {
    overlays.toast('Буфер обмена недоступен', 'warn');
  }
}

function toggleBookmark(levelId: string | null): void {
  if (!levelId) return;
  const state = store.get();
  const bookmarks = state.bookmarks.includes(levelId)
    ? state.bookmarks.filter((id) => id !== levelId)
    : [...state.bookmarks, levelId];
  getSettings().bookmarks = bookmarks;
  void saveSettings();
  store.set({ bookmarks });
}

/** Открытые вкладки живут в settings.json — переживают перезапуск окна. */
function persistTabs(): void {
  const state = store.get();
  if (!state.projectId) return;
  getSettings().openTabs[state.projectId] = state.tabs;
  void saveSettings();
}

/** Уровень открывается в новой вкладке; уже открытый — просто активируется. */
function openLevel(levelId: string | null, nodeId: string | null = null): void {
  const state = store.get();
  if (!levelId || !state.project?.levels.some((level) => level.id === levelId)) return;
  if (levelId === state.levelId) {
    if (nodeId && nodeId !== state.selectedId) select(nodeId);
    return;
  }
  void navigate(levelId, nodeId);
}

function activateTab(levelId: string): void {
  const state = store.get();
  if (levelId === state.levelId) return;
  void navigate(levelId);
}

/** Предпросмотр: узел-страница открывается в изолированном iframe поверх сцены. */
function openPreview(nodeId: string): void {
  store.set({ previewNode: nodeId });
}

function closePreview(): void {
  store.set({ previewNode: null });
}

/** Показать или спрятать панель предпросмотра по состоянию. */
function renderPreview(state: AppState): void {
  const panel = byId('preview');
  const frame = byId<HTMLIFrameElement>('preview-frame');
  const node = state.previewNode ? state.nodes.find((item) => item.id === state.previewNode) : undefined;
  const entry = node?.content?.entry ?? '';
  if (!node || !entry.startsWith('content/') || !entry.endsWith('.html')) {
    if (!panel.hidden) {
      panel.hidden = true;
      frame.src = 'about:blank';
    }
    return;
  }
  if (!state.projectId || !state.levelId) return;
  const url = paths.content(state.projectId, state.levelId, node.id, entry);
  if (frame.src !== url.href) frame.src = url.href;
  panel.hidden = false;
}

/** Закрытие вкладки: активная уступает соседу, последняя — корню проекта. */
function closeTab(levelId: string): void {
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
  if (next) void navigate(next);
}

/** Перестановка вкладок: тянут за ярлык, вставляют до или после цели. */
function moveTab(dragId: string, targetId: string, after: boolean): void {
  const state = store.get();
  if (dragId === targetId) return;
  if (!state.tabs.includes(dragId) || !state.tabs.includes(targetId)) return;
  const tabs = state.tabs.filter((id) => id !== dragId);
  const index = tabs.indexOf(targetId);
  tabs.splice(after ? index + 1 : index, 0, dragId);
  store.set({ tabs });
}

/** Оставить одну вкладку: остальные закрываются без перехода. */
function closeOthers(levelId: string): void {
  const state = store.get();
  if (!state.tabs.includes(levelId)) return;
  if (state.tabs.length === 1) return;
  store.set({ tabs: [levelId] });
  if (state.levelId !== levelId) void navigate(levelId);
}

function tabMenu(levelId: string, x: number, y: number): void {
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

async function undo(): Promise<void> {
  const label = await commands.undo();
  if (!label) {
    overlays.toast('Отменять нечего');
    return;
  }
  protocolView.log(protocol.event('edit.undo', { label }));
  overlays.toast(`Отменено: ${label}`);
}

async function redo(): Promise<void> {
  const label = await commands.redo();
  if (!label) {
    overlays.toast('Повторять нечего');
    return;
  }
  protocolView.log(protocol.event('edit.redo', { label }));
  overlays.toast(`Повторено: ${label}`);
}

function deleteNode(nodeId: string): void {
  const node = store.get().nodes.find((item) => item.id === nodeId);
  if (!node) return;
  void commands.removeNode(nodeId);
  protocolView.log(protocol.event('edit.delete', { node: nodeId }));
  overlays.toast(`Узел «${node.title}» удалён — Ctrl+Z вернёт`);
}

async function duplicateNode(nodeId: string): Promise<void> {
  const node = store.get().nodes.find((item) => item.id === nodeId);
  if (!node) return;
  const result = await commands.duplicateNode(nodeId);
  if (!result.ok) {
    overlays.toast(result.error ?? 'не получилось', 'warn');
    return;
  }
  if (result.id) select(result.id);
  protocolView.log(protocol.event('edit.duplicate', { from: nodeId, to: result.id }));
  overlays.toast(`Копия узла «${node.title}» — Ctrl+Z уберёт`);
}

/** Запуск узла-файла: POST /api/run, результат — в content.value узла (ADR-0009).
 *  Каждый прогон попадает в журнал узла: статус, ошибка, лог, снимки входов и выхода. */
async function runNode(nodeId: string): Promise<void> {
  const state = store.get();
  if (!state.projectId) return;
  protocolView.log(protocol.event('run.request', { node: nodeId }));
  const saveRun = (record: Partial<RunRecord> & { status: RunRecord['status'] }): void => {
    const runs = { ...store.get().lastRuns };
    runs[nodeId] = {
      runId: runs[nodeId]?.runId ?? 0,
      nodeId,
      levelId: state.levelId,
      startedAt: new Date().toISOString(),
      durationMs: record.durationMs ?? 0,
      status: record.status,
      error: record.error ?? null,
      log: record.log ?? null,
      inbox: record.inbox ?? null,
      outbox: record.outbox ?? null,
      wired: record.wired ?? false,
      fed: record.fed ?? 0
    };
    store.set({ lastRuns: runs });
  };
  try {
    const response = await fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: state.projectId, level: state.levelId, nodeId })
    });
    const data = await response.json() as {
      ok?: boolean; error?: string; value?: unknown; saved?: boolean; durationMs?: number; wired?: boolean; fed?: number; log?: string;
    };
    if (!response.ok || !data.ok) {
      saveRun({ status: 'error', error: data.error ?? `HTTP ${response.status}`, log: data.log ?? null, durationMs: data.durationMs });
      throw new Error(data.error ?? `HTTP ${response.status}`);
    }
    const node = store.get().nodes.find((item) => item.id === nodeId);
    if (node && data.value !== null && data.value !== undefined) {
      commands.updateNode(nodeId, { content: { ...(node.content ?? {}), value: data.value } }, 'результат запуска');
    }
    saveRun({
      status: 'ok',
      durationMs: data.durationMs,
      log: data.log ?? null,
      inbox: null,
      outbox: data.value ?? null,
      wired: data.wired === true,
      fed: data.fed ?? 0
    });
    store.set({ ranNode: nodeId });
    protocolView.log(protocol.event('run.result', { node: nodeId, ms: data.durationMs, saved: data.saved === true, fed: data.fed ?? 0 }));
    overlays.toast(`Готово за ${data.durationMs ?? 0} мс`, 'ok');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    protocolView.log(protocol.error('run.result', { node: nodeId }, message));
    overlays.toast(`Запуск не удался: ${message}`, 'err');
  }
}

/** Журнал прогона узла с сервера: подставляется в инспектор при выборе узла. */
async function loadRuns(nodeId: string): Promise<void> {
  const state = store.get();
  if (!state.projectId) return;
  try {
    const response = await fetch(`/api/projects/${state.projectId}/nodes/${nodeId}/runs`);
    if (!response.ok) return;
    const data = await response.json() as { ok?: boolean; runs?: RunRecord[] };
    const [last] = data.runs ?? [];
    if (!last) return;
    store.set({ lastRuns: { ...store.get().lastRuns, [nodeId]: last } });
  } catch {
    // журнал не критичен для работы: нет связи или ошибки — показываем пусто
  }
}

function clearRun(): void {
  store.set({ ranNode: null });
}

async function insertMerge(edgeId: string): Promise<void> {
  const result = await commands.insertMerge(edgeId);
  if (!result.ok) {
    overlays.toast(result.error ?? 'не получилось', 'warn');
    return;
  }
  if (result.id) select(result.id);
  protocolView.log(protocol.event('edit.merge', { edge: edgeId, node: result.id }));
  overlays.toast('Объединение поставлено: второй вход свободен — Ctrl+Z вернёт связь');
}

function deleteEdge(edgeId: string): void {
  void commands.removeEdge(edgeId);
  protocolView.log(protocol.event('edit.delete', { edge: edgeId }));
  overlays.toast('Связь удалена — Ctrl+Z вернёт');
}

function edgeMenu(edgeId: string, x: number, y: number): void {
  const edge = store.get().edges.find((item) => item.id === edgeId);
  if (!edge) return;
  overlays.menu(
    [
      { label: 'Поставить объединение ⋈', action: () => void insertMerge(edgeId) },
      '-',
      { label: 'Удалить связь', action: () => deleteEdge(edgeId) },
      { label: 'Выбрать источник', action: () => select(edge.from.node) },
      { label: 'Копировать идентификатор', action: () => void copyText(edgeId, 'Идентификатор связи скопирован') }
    ],
    x,
    y
  );
}

function nodeMenu(node: Node | undefined, x: number, y: number): void {
  if (!node) return;
  const state = store.get();
  const items: (MenuItem | '-')[] = [];

  if (node.childLevel) {
    const childId = node.childLevel;
    items.push({ label: 'Войти в уровень', hint: '2×клик', action: () => void navigate(childId) });
  }
  items.push({ label: 'Выбрать', action: () => select(node.id) });
  if (node.childLevel) {
    items.push({ label: 'Открыть в новом окне', action: () => openWindow(node.childLevel ?? null) });
  }
  items.push({ label: 'Копировать идентификатор', action: () => void copyText(node.id, 'Идентификатор скопирован') });
  items.push('-');
  if (node.childLevel) {
    const marked = state.bookmarks.includes(node.childLevel);
    items.push({ label: marked ? 'Убрать закладку' : 'В закладки', action: () => toggleBookmark(node.childLevel ?? null) });
  }
    items.push({ label: 'Свойства узла', action: () => {
      store.set({ inspectorTab: 'properties' });
      select(node.id);
    }
  });
  items.push({ label: 'Поиск по проекту', hint: 'Ctrl+F', action: focusSearch });
  items.push('-');
  items.push({ label: 'Дублировать узел', hint: 'Ctrl+D', action: () => void duplicateNode(node.id) });
  items.push({ label: 'Удалить узел', action: () => deleteNode(node.id) });

  overlays.menu(items, x, y);
}

function backgroundMenu(x: number, y: number): void {
  overlays.menu(
    [
      { label: 'Поиск по проекту', hint: 'Ctrl+F', action: focusSearch },
      '-',
      { label: 'Вписать уровень', hint: 'F', action: () => viewport.fit(store.get().nodes) },
      { label: 'Уровень выше', hint: 'Esc', action: () => goUp(), disabled: !store.get().level?.parent },
      '-',
      { label: 'Обновить данные', action: () => void refresh() },
      { label: 'Настройки вида', action: openSettings }
    ],
    x,
    y
  );
}

async function refresh(): Promise<void> {
  await saver.flush();
  resetCache();
  await navigate(store.get().levelId, store.get().selectedId, { replace: true });
  overlays.toast('Данные перечитаны');
}

async function computeStatuses(levelId: string | null, nodes: Node[]): Promise<void> {
  const state = store.get();
  if (!state.projectId) return;
  const groups = nodes.filter((node) => node.childLevel);
  if (groups.length === 0) return;

  const entries = await Promise.all(
    groups.map(async (node): Promise<[string, NodeStatus]> => {
      const childId = node.childLevel;
      if (!childId) return [node.id, { status: 'broken', diff: { entries: [], severity: 'broken' }, derived: { in: [], out: [] } }];
      try {
        const bundle = await loadLevelBundle(state.projectId ?? '', childId);
        if (!bundle.ok || !bundle.nodes) {
          return [
            node.id,
            {
              status: 'broken',
              diff: { entries: [], severity: 'broken' },
              derived: { in: [], out: [] } as Contract,
              error: bundle.error ?? 'уровень недоступен'
            }
          ];
        }
        const derived = derivePorts(bundle.nodes);
        const diff = diffContract(node.contract, derived);
        return [node.id, { status: statusOf(node.contract, derived), diff, derived }];
      } catch (error) {
        return [
          node.id,
          {
            status: 'broken',
            diff: { entries: [], severity: 'broken' },
            derived: { in: [], out: [] } as Contract,
            error: error instanceof Error ? error.message : String(error)
          }
        ];
      }
    })
  );

  if (store.get().levelId !== levelId) return;

  const statuses: Record<string, NodeStatus> = { ...store.get().statuses };
  for (const [id, info] of entries) statuses[id] = info;
  store.set({ statuses });

  const counts = entries.reduce<Record<string, number>>((acc, [, info]) => {
    acc[info.status] = (acc[info.status] ?? 0) + 1;
    return acc;
  }, {});
  protocolView.log(protocol.event('contract.derive', { level: levelId, ...counts }));
}

async function navigate(
  levelId: string | null,
  nodeId: string | null = null,
  options: { replace?: boolean } = {}
): Promise<void> {
  const state = store.get();
  if (!state.project || !levelId || !state.projectId) return;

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
      issues,
      previewNode: null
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

    void computeStatuses(levelId, data.nodes);
  } catch (error) {
    if (token !== navToken) return;
    failed = true;
    const message = error instanceof Error ? error.message : String(error);
    protocolView.log(protocol.error('level.load', { level: levelId }, message));
    overlays.toast(`Уровень не загрузился: ${message}`, 'err');
    showLoading(`Ошибка загрузки: ${message}`);
  } finally {
    if (token === navToken && !failed) hideLoading();
  }
}

Object.assign(actions, {
  navigate: (levelId: string | null, nodeId: string | null) => navigate(levelId, nodeId),
  openLevel,
  activateTab,
  closeTab,
  moveTab,
  tabMenu,
  select,
  selectMany,
  enter: (nodeId: string) => {
    const node = store.get().nodes.find((item) => item.id === nodeId);
    if (node?.childLevel) openLevel(node.childLevel);
    else select(nodeId);
  },
  up: () => goUp(),
  openWindow,
  openSettings,
  openHit: (hit: SearchHit) => openLevel(hit.level, hit.id),
  openSymbol: ({ level, node, line }: { level: string; node: string; line?: number }) => {
    openLevel(level, node);
    store.set({ inspectorTab: 'content' });
    inspector.reveal(node, line ?? 0);
  },
  toggleBookmark,
  nodeMenu,
  edgeMenu,
  deleteNode,
  deleteEdge,
  duplicateNode,
  insertMerge,
  runNode,
  clearRun,
  saveContent: async (nodeId: string, entry: string, text: string) => {
    const state = store.get();
    if (!state.projectId || !state.levelId) return;
    const outcome = await saver.content(state.projectId, state.levelId, nodeId, entry, text);
    if (!outcome.ok) {
      overlays.toast(`Содержимое не сохранено: ${outcome.error ?? 'неизвестная ошибка'}`, 'warn');
      return;
    }
    protocolView.log(protocol.event('edit.content', { node: nodeId, entry }));
    overlays.toast('Содержимое сохранено');
  },
  applyDbTable: async (nodeId: string) => {
    const state = store.get();
    if (!state.projectId) return;
    const node = state.nodes.find((item) => item.id === nodeId);
    if (!node?.fields?.length) {
      overlays.toast('У узла нет полей для применения', 'warn');
      return;
    }
    // База и таблица: из идентификатора карточки (data-<база>--<таблица>),
    // иначе из уровня-каталога (l-data-<база>), иначе хранилище проекта.
    // Таблица без шаблонного идентификатора берётся из названия узла.
    const idMatch = nodeId.match(/^data-([a-z0-9-]+)--([a-z0-9-]+)$/);
    const levelMatch = /^l-data-([a-z0-9-]+)$/.exec(state.levelId ?? '');
    const db = idMatch?.[1] ?? levelMatch?.[1] ?? state.projectId ?? '';
    const table = idMatch?.[2] ?? node.title;
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(state.projectId)}/db/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ node: nodeId, db, table, fields: node.fields })
      });
      const result = (await response.json()) as { ok?: boolean; error?: string; kind?: string; summary?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      protocolView.log(protocol.event('db.apply', { node: nodeId, table, kind: result.kind }));
      overlays.toast(`БД: ${result.summary ?? 'готово'}`);
      if (state.levelId) dropLevel(state.projectId, state.levelId);
    } catch (error) {
      overlays.toast(`DDL не применён: ${error instanceof Error ? error.message : String(error)}`, 'warn');
    }
  },
  openPreview,
  closePreview,
  backgroundMenu,
  undo,
  redo,
  commands,
  toast: (message: string, kind?: string) => overlays.toast(message, kind),
  contractChanged: () => void computeStatuses(store.get().levelId, store.get().nodes),
  groupSelection: async (ids: string[]) => {
    const result = await grouping.collapse(ids);
    if (!result.ok) {
      overlays.toast(result.error ?? 'не получилось', 'warn');
      return;
    }
    protocolView.log(protocol.event('edit.group', { nodes: ids.length, level: result.levelId }));
    overlays.toast('Узлы свёрнуты в группу — Ctrl+Z вернёт');
    void computeStatuses(store.get().levelId, store.get().nodes);
  },
  expandGroup: async (nodeId: string) => {
    const node = store.get().nodes.find((item) => item.id === nodeId);
    if (!node?.childLevel) {
      overlays.toast('Это не группа: разворачивать нечего', 'warn');
      return;
    }
    const result = await grouping.expand(nodeId);
    if (!result.ok) {
      overlays.toast(result.error ?? 'не получилось', 'warn');
      return;
    }
    protocolView.log(protocol.event('edit.expand', { node: nodeId, nodes: result.nodes, level: result.level }));
    overlays.toast(`Группа «${node.title}» развёрнута: узлов ${result.nodes} — Ctrl+Z вернёт`);
  },
  deleteNodes: (ids: string[]) => {
    void commands.removeNodes(ids);
    overlays.toast(`Удалено узлов: ${ids.length} — Ctrl+Z вернёт`);
  },
  addNode: async (presetId: string, position: Position | null = null) => {
    const state = store.get();
    if (!state.level) return;
    let point = position;
    if (!point) {
      const view = viewport.viewRect();
      point = { x: Math.round(view.x + view.w / 2), y: Math.round(view.y + view.h / 2) };
    }
    // Префикс идентификатора: у базы данных и карточки таблицы — свой
    // (data-<база> живёт на корне, карточки ищутся по data-<база>--<таблица>).
    const idPrefix = presetId === 'db' ? 'data-db-' : `${presetId}-`;
    const number = state.nodes.filter((node) => node.id.startsWith(idPrefix)).length + 1;
    const node = blankNode(presetId, {
      id: `${idPrefix}${number}`,
      position: { x: Math.round(point.x), y: Math.round(point.y) }
    });
    const result = await commands.addNode(node);
    if (result.ok && result.id) {
      select(result.id);
      overlays.toast(`Добавлен узел: ${node.title}`);
    }
  }
});

byId<HTMLButtonElement>('btn-window').addEventListener('click', () => openWindow(store.get().levelId));
byId<HTMLButtonElement>('btn-settings').addEventListener('click', openSettings);
byId<HTMLButtonElement>('btn-home').addEventListener('click', () => {
  window.location.href = '../index.html';
});
byId<HTMLButtonElement>('btn-newproject').addEventListener('click', () => {
  window.location.href = '../index.html#new';
});
byId<HTMLButtonElement>('z-in').addEventListener('click', () => viewport.zoomBy(1.2));
byId<HTMLButtonElement>('z-out').addEventListener('click', () => viewport.zoomBy(0.833));
byId<HTMLButtonElement>('z-fit').addEventListener('click', () => viewport.fit(store.get().nodes));
byId<HTMLButtonElement>('z-up').addEventListener('click', () => goUp());

// Поиск по узлам текущего уровня: выделяет найденный узел и ставит его в центр сцены.
const sceneSearchEl = byId<HTMLInputElement>('scene-search');
const sceneSearchCount = byId('scene-search-count');
let sceneSearchIndex = 0;

function sceneMatches(): Node[] {
  const text = sceneSearchEl.value.trim().toLowerCase();
  if (!text) return [];
  return store
    .get()
    .nodes.filter((node) => node.title.toLowerCase().includes(text) || node.id.toLowerCase().includes(text));
}

function pickSceneMatch(index: number): void {
  const matches = sceneMatches();
  if (matches.length === 0) {
    sceneSearchCount.textContent = sceneSearchEl.value.trim() ? 'нет' : '';
    return;
  }
  const normalized = ((index % matches.length) + matches.length) % matches.length;
  sceneSearchIndex = normalized;
  sceneSearchCount.textContent = `${normalized + 1}/${matches.length}`;
  const node = matches[normalized];
  if (!node) return;
  select(node.id);
  const box = nodeBox(node);
  viewport.centerOn(node.position.x + box.w / 2, node.position.y + box.h / 2);
}

sceneSearchEl.addEventListener('input', () => pickSceneMatch(0));
sceneSearchEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    pickSceneMatch(sceneSearchIndex + 1);
  } else if (event.key === 'Escape') {
    sceneSearchEl.value = '';
    sceneSearchCount.textContent = '';
    sceneSearchEl.blur();
  }
});

const searchEl = byId<HTMLInputElement>('search');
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
    if (event.shiftKey) void redo();
    else void undo();
    return;
  }
  if (ctrl && (event.key === 'y' || event.key === 'н' || event.key === 'Y' || event.key === 'Н')) {
    event.preventDefault();
    void redo();
    return;
  }
  if (ctrl && (event.key === 'd' || event.key === 'в' || event.key === 'D' || event.key === 'В')) {
    event.preventDefault();
    const selected = store.get().selectedId;
    if (selected) void duplicateNode(selected);
    return;
  }
  if (ctrl && (event.key === 'f' || event.key === 'а' || event.key === 'F' || event.key === 'А')) {
    event.preventDefault();
    focusSearch();
    return;
  }
  if (event.key === 'Escape') {
    if (store.get().previewNode) closePreview();
    else if (store.get().selectedId) select(null);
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
    void navigate(route.levelId, route.nodeId, { replace: true });
  } else if (route.nodeId !== state.selectedId) {
    select(route.nodeId);
  }
});

let prev = { ...store.get() };
store.subscribe((state) => {
  const changed = (key: keyof AppState) => state[key] !== prev[key];
  if (changed('levelId')) {
    sceneSearchEl.value = '';
    sceneSearchCount.textContent = '';
    sceneSearchIndex = 0;
  }

  if (changed('project') || changed('index')) {
    topbar.render();
    rail.render();
    inspector.render();
    // Заголовок окна: в десктоп-обёртке он становится названием вкладки.
    document.title = state.project ? `ПОТОК · ${state.project.name}` : 'ПОТОК';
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
    persistTabs();
  }
  if (changed('selectedId') || changed('selectedIds')) {
    scene.highlight();
    inspector.render();
    rail.render();
    const selected = state.selectedId;
    if (selected && state.nodes.find((item) => item.id === selected)?.preset === 'lua') void loadRuns(selected);
  }
  if (changed('statuses')) {
    scene.applyStatuses();
    inspector.render();
  }
  if (changed('ranNode') || changed('taskFilter') || changed('lastRuns')) {
    scene.render();
    inspector.render();
  }
  if (changed('previewNode')) {
    renderPreview(state);
    tabsView.render();
  }
  if (changed('railTab') || changed('search') || changed('bookmarks') || changed('issues') || changed('treeFolded')) rail.render();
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
function tick(now: number): void {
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

async function boot(): Promise<void> {
  const route = readRoute();
  store.set({ projectId: route.projectId });

  // Настройки вида применяются до отрисовки: панель не мигает раскладкой.
  const { settings, fresh } = await loadSettings();
  if (fresh && importLegacySettings(settings)) void saveSettings();
  dropLegacySettings();
  applyPreferences(settings.preferences);

  const request = protocol.request('project.load', { project: route.projectId });
  protocolView.log(request);

  try {
    // Каталог пресетов нужен и панели, и добавлению узлов — грузим до проекта.
    // Шаблоны конструктора БД — секция инспектора на карточках таблиц.
    await loadPresets();
    loadDbTemplates().catch(() => {
      // Без каталога инспектор просто не покажет секцию конструктора.
    });
    const { project, index } = await loadProject(route.projectId);
    const known = new Set(project.levels.map((level) => level.id));
    const tabs = (settings.openTabs[route.projectId] ?? []).filter((id) => known.has(id));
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
    const message = error instanceof Error ? error.message : String(error);
    protocolView.log(protocol.error('project.load', { project: route.projectId }, message));
    showLoading(`Проект не загрузился: ${message}`);
    overlays.toast('Проект не загрузился', 'err');
  }
}

void boot();

/** Точка входа для проверок и отладки из консоли браузера. */
(window as typeof window & { uninode: Record<string, unknown> }).uninode = { store, actions, commands, saver, protocol };
