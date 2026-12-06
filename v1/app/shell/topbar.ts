import { fmt } from '../lib/dom.ts';
import { renderCrumbs } from '../modules/navigation/navigation.ts';
import type { AppState, Store } from '../state.ts';

export interface TopbarOptions {
  crumbs: HTMLElement;
  rendered: HTMLElement;
  total: HTMLElement;
  atoms: HTMLElement;
  projectEl: HTMLElement | null;
  store: Store<AppState>;
  actions: { navigate(levelId: string): void };
}

export interface Topbar {
  render(): void;
}

/** Верхняя панель: путь, счётчики, кнопки. */
export function createTopbar({ crumbs, rendered, total, atoms, projectEl, store, actions }: TopbarOptions): Topbar {
  function render(): void {
    const state = store.get();
    const project = state.project;
    if (project) {
      renderCrumbs(crumbs, project.levels, state.levelId, actions.navigate);
      total.textContent = fmt(state.index?.nodes.length ?? 0);
      const root = project.levels.find((level) => level.id === project.rootLevel);
      atoms.textContent = fmt(root?.atoms ?? 0);
      if (projectEl) projectEl.textContent = project.name;
    }
    rendered.textContent = fmt(state.nodes.length);
  }

  return { render };
}
