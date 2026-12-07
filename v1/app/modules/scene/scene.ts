import { clear } from '../../lib/dom.ts';
import { createEdgeView } from './edges.ts';
import { portMap } from './geometry.ts';
import { createNodeView } from './node-view.ts';
import { taskOf } from '../task/task.ts';
import type { AppState, Store } from '../../state.ts';
import type { Node, Project } from '@shared/types/domain.ts';

/** Действия сцены: минимальный набор, который ей нужен. */
export interface SceneActions {
  select(id: string | null, options?: { additive?: boolean }): void;
  enter(id: string): void;
  nodeMenu(node: Node | undefined, x: number, y: number): void;
  edgeMenu(edgeId: string, x: number, y: number): void;
  backgroundMenu(x: number, y: number): void;
}

export interface SceneOptions {
  surface: SVGSVGElement;
  nodesLayer: SVGGElement;
  edgesLayer: SVGGElement;
  emptyEl: HTMLElement | null;
  store: Store<AppState>;
  actions: SceneActions;
}

export interface Scene {
  render(): void;
  applyStatuses(): void;
  applyLod(): void;
  highlight(): void;
}

/** Сцена уровня: связи и узлы в одном SVG-слое. */
export function createScene({ surface, nodesLayer, edgesLayer, emptyEl, store, actions }: SceneOptions): Scene {
  const nodeViews = new Map<string, SVGElement>();

  function atomsByNode(project: Project | null): Map<string, number> {
    const map = new Map<string, number>();
    for (const level of project?.levels ?? []) {
      if (level.ownerNode) map.set(level.ownerNode, level.atoms ?? 0);
    }
    return map;
  }

  /** DOM-граница: цель события приводится к Element, если это элемент. */
  function elementOf(target: EventTarget | null): Element | null {
    return target instanceof Element ? target : null;
  }

  function nodeIdOf(target: EventTarget | null): string | null {
    return elementOf(target)?.closest?.('.node')?.getAttribute('data-id') ?? null;
  }

  function render(): void {
    const state = store.get();
    clear(nodesLayer);
    clear(edgesLayer);
    nodeViews.clear();

    const nodesById = new Map(state.nodes.map((node) => [node.id, node]));
    const ports = portMap(state.nodes);
    const atoms = atomsByNode(state.project);

    for (const edge of state.edges) {
      const view = createEdgeView(edge, ports, nodesById);
      if (state.ranNode && (edge.from.node === state.ranNode || edge.to.node === state.ranNode)) {
        view?.classList.add('e-ran');
      }
      if (view) edgesLayer.append(view);
    }

    const index = state.index;
    const project = state.project;
    for (const node of state.nodes) {
      const task = index && project ? taskOf(index, project, node) : null;
      const view = createNodeView(node, {
        status: state.statuses[node.id]?.status ?? null,
        atoms: atoms.get(node.id) ?? null,
        task,
        dim: state.taskFilter !== '' && task !== state.taskFilter,
        ran: state.ranNode === node.id,
        failed: state.lastRuns[node.id]?.status === 'error' || state.lastRuns[node.id]?.status === 'timeout'
      });
      nodesLayer.append(view);
      nodeViews.set(node.id, view);
    }

    if (emptyEl) emptyEl.hidden = state.nodes.length > 0;

    applyLod();
    highlight();
  }

  function applyStatuses(): void {
    const statuses = store.get().statuses;
    for (const [id, view] of nodeViews) {
      const status = statuses[id]?.status;
      view.classList.remove('st-ok', 'st-stale', 'st-broken', 'st-frozen');
      if (status) view.classList.add(`st-${status}`);
    }
  }

  function applyLod(): void {
    surface.dataset.lod = store.get().lod;
  }

  function highlight(): void {
    const state = store.get();
    const selected = new Set(state.selectedIds ?? []);
    if (selected.size === 0 && state.selectedId) selected.add(state.selectedId);

    for (const [id, view] of nodeViews) view.classList.toggle('sel', selected.has(id));

    for (const edge of edgesLayer.children) {
      const hot = selected.has(edge.getAttribute('data-from') ?? '') || selected.has(edge.getAttribute('data-to') ?? '');
      edge.querySelector('.edge')?.classList.toggle('hot', hot);
    }
  }

  surface.addEventListener('click', (event) => {
    const target = elementOf(event.target);
    const edge = target?.closest('.edgeg');
    if (edge && !target?.closest('.node')) {
      actions.select(edge.getAttribute('data-from'));
      return;
    }
    const id = nodeIdOf(event.target);
    if (id) actions.select(id, { additive: event.shiftKey || event.ctrlKey || event.metaKey });
  });

  surface.addEventListener('dblclick', (event) => {
    const id = nodeIdOf(event.target);
    if (id) actions.enter(id);
  });

  surface.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    const id = nodeIdOf(event.target);
    if (id) {
      const node = store.get().nodes.find((item) => item.id === id);
      actions.nodeMenu(node, event.clientX, event.clientY);
      return;
    }
    const edge = elementOf(event.target)?.closest('.edgeg');
    if (edge) {
      actions.edgeMenu(edge.getAttribute('data-id') ?? '', event.clientX, event.clientY);
      return;
    }
    actions.backgroundMenu(event.clientX, event.clientY);
  });

  return { render, applyStatuses, applyLod, highlight };
}
