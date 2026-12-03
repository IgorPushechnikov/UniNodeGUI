import { clear } from '../../lib/dom.js';
import { createEdgeView } from './edges.js';
import { portMap } from './geometry.js';
import { createNodeView } from './node-view.js';

/** Сцена уровня: связи и узлы в одном SVG-слое. */
export function createScene({ surface, nodesLayer, edgesLayer, emptyEl, store, actions }) {
  const nodeViews = new Map();

  function atomsByNode(project) {
    const map = new Map();
    for (const level of project?.levels ?? []) {
      if (level.ownerNode) map.set(level.ownerNode, level.atoms ?? 0);
    }
    return map;
  }

  function render() {
    const state = store.get();
    clear(nodesLayer);
    clear(edgesLayer);
    nodeViews.clear();

    const nodesById = new Map(state.nodes.map((node) => [node.id, node]));
    const ports = portMap(state.nodes);
    const atoms = atomsByNode(state.project);

    for (const edge of state.edges) {
      const view = createEdgeView(edge, ports, nodesById);
      if (view) edgesLayer.append(view);
    }

    for (const node of state.nodes) {
      const view = createNodeView(node, {
        status: state.statuses[node.id]?.status ?? null,
        atoms: atoms.get(node.id) ?? null
      });
      nodesLayer.append(view);
      nodeViews.set(node.id, view);
    }

    if (emptyEl) emptyEl.hidden = state.nodes.length > 0;

    applyLod();
    highlight();
  }

  function applyStatuses() {
    const statuses = store.get().statuses;
    for (const [id, view] of nodeViews) {
      const status = statuses[id]?.status;
      view.classList.remove('st-ok', 'st-stale', 'st-broken', 'st-frozen');
      if (status) view.classList.add(`st-${status}`);
    }
  }

  function applyLod() {
    surface.dataset.lod = store.get().lod;
  }

  function highlight() {
    const state = store.get();
    const selected = new Set(state.selectedIds ?? []);
    if (selected.size === 0 && state.selectedId) selected.add(state.selectedId);

    for (const [id, view] of nodeViews) view.classList.toggle('sel', selected.has(id));

    for (const edge of edgesLayer.children) {
      const hot = selected.has(edge.dataset.from) || selected.has(edge.dataset.to);
      edge.querySelector('.edge')?.classList.toggle('hot', hot);
    }
  }

  function nodeIdOf(target) {
    return target.closest?.('.node')?.dataset.id ?? null;
  }

  surface.addEventListener('click', (event) => {
    const edge = event.target.closest?.('.edgeg');
    if (edge && !event.target.closest('.node')) {
      actions.select(edge.dataset.from);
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
    const edge = event.target.closest?.('.edgeg');
    if (edge) {
      actions.edgeMenu(edge.dataset.id, event.clientX, event.clientY);
      return;
    }
    actions.backgroundMenu(event.clientX, event.clientY);
  });

  return { render, applyStatuses, applyLod, highlight };
}
