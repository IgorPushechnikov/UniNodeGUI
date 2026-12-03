import { fmt } from '../lib/dom.js';
import { renderCrumbs } from '../modules/navigation/navigation.js';

/** Верхняя панель: путь, счётчики, кнопки. */
export function createTopbar({ crumbs, rendered, total, atoms, projectEl, store, actions }) {
  function render() {
    const state = store.get();
    if (state.project) {
      renderCrumbs(crumbs, state.project.levels, state.levelId, actions.navigate);
      total.textContent = fmt(state.index?.nodes.length ?? 0);
      const root = state.project.levels.find((level) => level.id === state.project.rootLevel);
      atoms.textContent = fmt(root?.atoms ?? 0);
      if (projectEl) projectEl.textContent = state.project.name;
    }
    rendered.textContent = fmt(state.nodes.length);
  }

  return { render };
}
