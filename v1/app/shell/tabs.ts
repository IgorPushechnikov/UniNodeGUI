import { clear, fmt, htmlEl } from '../lib/dom.ts';
import { findLevel } from '@shared/graph/index';
import type { AppState, Store } from '../state.ts';

export interface TabsActions {
  activateTab(levelId: string): void;
  tabMenu(levelId: string, x: number, y: number): void;
  closeTab(levelId: string): void;
  moveTab(from: string, to: string, after: boolean): void;
  closePreview(): void;
}

export interface TabsOptions {
  container: HTMLElement;
  store: Store<AppState>;
  actions: TabsActions;
}

export interface Tabs {
  render(): void;
}

/**
 * Полоса вкладок уровней.
 *
 * Вкладка — открытый уровень. Щелчок переключает, крестик закрывает,
 * перетаскивание меняет порядок, правый клик открывает меню вкладки.
 * Список хранится в состоянии, а не в DOM: панель только показывает его.
 */
export function createTabs({ container, store, actions }: TabsOptions): Tabs {
  let dragging: string | null = null;

  /** Курсор правее середины вкладки — вставлять после неё. */
  function afterTarget(tab: HTMLElement, event: DragEvent): boolean {
    const rect = tab.getBoundingClientRect();
    return event.clientX > rect.left + rect.width / 2;
  }

  function clearMarks(): void {
    for (const tab of container.children) tab.classList.remove('drop-before', 'drop-after');
  }

  function render(): void {
    const state = store.get();
    clear(container);
    container.hidden = !state.project || (state.tabs.length === 0 && !state.previewNode);

    if (state.previewNode) {
      const node = state.index?.nodes.find((entry) => entry.id === state.previewNode);
      const tab = htmlEl(
        'div',
        {
          class: 'ltab pv on',
          role: 'tab',
          tabindex: '0',
          title: state.previewNode,
          'aria-selected': 'true'
        },
        htmlEl('span', { class: 'dot' }),
        htmlEl('span', { class: 'nm' }, `▤ ${node?.title ?? state.previewNode}`),
        htmlEl('span', { class: 'cnt' }, 'просмотр')
      );
      tab.addEventListener('click', () => actions.activateTab(state.levelId ?? ''));
      tab.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          actions.activateTab(state.levelId ?? '');
        }
      });
      const close = htmlEl('button', { class: 'lx', type: 'button', title: 'Закрыть предпросмотр' }, '✕');
      close.addEventListener('click', (event) => {
        event.stopPropagation();
        actions.closePreview();
      });
      tab.append(close);
      container.append(tab);
    }

    for (const levelId of state.tabs) {
      const level = findLevel(state.project?.levels ?? [], levelId);
      const active = levelId === state.levelId;
      const tab = htmlEl(
        'div',
        {
          class: `ltab${active ? ' on' : ''}`,
          role: 'tab',
          tabindex: '0',
          title: levelId,
          draggable: 'true',
          'data-level': levelId,
          'aria-selected': active ? 'true' : 'false'
        },
        htmlEl('span', { class: 'dot' }),
        htmlEl('span', { class: 'nm' }, level?.name ?? levelId),
        htmlEl('span', { class: 'cnt' }, fmt(level?.atoms ?? 0))
      );

      tab.addEventListener('click', () => actions.activateTab(levelId));
      tab.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          actions.activateTab(levelId);
        }
      });

      tab.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        actions.tabMenu(levelId, event.clientX, event.clientY);
      });

      tab.addEventListener('dragstart', (event) => {
        if (event.target instanceof Element && event.target.closest('.lx')) {
          event.preventDefault();
          return;
        }
        dragging = levelId;
        tab.classList.add('dragging');
        event.dataTransfer?.setData('text/plain', levelId);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      });

      tab.addEventListener('dragend', () => {
        dragging = null;
        tab.classList.remove('dragging');
        clearMarks();
      });

      tab.addEventListener('dragover', (event) => {
        if (!dragging || dragging === levelId) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        clearMarks();
        tab.classList.add(afterTarget(tab, event) ? 'drop-after' : 'drop-before');
      });

      tab.addEventListener('dragleave', () => {
        tab.classList.remove('drop-before', 'drop-after');
      });

      tab.addEventListener('drop', (event) => {
        if (!dragging || dragging === levelId) return;
        event.preventDefault();
        const after = afterTarget(tab, event);
        const from = dragging;
        dragging = null;
        clearMarks();
        actions.moveTab(from, levelId, after);
      });

      if (state.tabs.length > 1) {
        const close = htmlEl('button', { class: 'lx', type: 'button', title: 'Закрыть вкладку' }, '✕');
        close.addEventListener('click', (event) => {
          event.stopPropagation();
          actions.closeTab(levelId);
        });
        tab.append(close);
      }

      container.append(tab);
    }
  }

  return { render };
}
