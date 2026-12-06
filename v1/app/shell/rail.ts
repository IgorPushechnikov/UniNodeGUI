import { clear, fmt, htmlEl } from '../lib/dom.ts';
import { childrenOf, findLevel } from '@shared/graph/index';
import { searchNodes } from '../modules/search/search.ts';
import { loadPresets, presetsList } from '../modules/edit/presets.ts';
import { TASK_GLYPH, TASK_LABEL, TASK_STATUSES } from '../modules/task/task.ts';
import type { AppState, Store } from '../state.ts';
import type { SearchHit } from '../modules/search/search.ts';

export interface RailActions {
  navigate(levelId: string | null): void;
  up(): void;
  addNode(presetId: string): void;
  openHit(hit: SearchHit): void;
  toggleBookmark(levelId: string | null): void;
}

export interface RailOptions {
  tabsEl: HTMLElement;
  bodyEl: HTMLElement;
  searchEl: HTMLInputElement;
  store: Store<AppState>;
  actions: RailActions;
}

export interface Rail {
  render(): void;
}

/** Левая панель: каталог уровня, дерево проекта, закладки, поиск. */
export function createRail({ tabsEl, bodyEl, searchEl, store, actions }: RailOptions): Rail {
  for (const tab of tabsEl.querySelectorAll<HTMLElement>('.tab')) {
    tab.addEventListener('click', () => store.set({ railTab: tab.dataset.tab ?? '' }));
  }
  searchEl.addEventListener('input', () => store.set({ search: searchEl.value }));

  // Каталог грузится один раз; когда придёт — перерисовать плитки.
  loadPresets()
    .then(() => render())
    .catch((error) => console.error(`каталог пресетов: ${error instanceof Error ? error.message : String(error)}`));

  function section(title: string): HTMLElement {
    return htmlEl('div', { class: 'grouplbl' }, title);
  }

  interface EntryOptions {
    name: string;
    sub?: string;
    color?: string;
    active?: boolean;
    onClick?: () => void;
  }

  function entry({ name, sub = '', color = 'group', active = false, onClick }: EntryOptions): HTMLElement {
    const button = htmlEl(
      'button',
      { class: `entry${active ? ' on' : ''}`, type: 'button' },
      htmlEl('span', { class: 'dot' }),
      htmlEl('span', { class: 'nm' }, name),
      sub ? htmlEl('span', { class: 'kd' }, sub) : null
    );
    button.style.setProperty('--tc', `var(--t-${color})`);
    if (onClick) button.addEventListener('click', onClick);
    return button;
  }

  function renderCatalog(state: AppState): void {
    const project = state.project;
    const level = state.level;
    if (!project || !level) return;

    bodyEl.append(section('Добавить узел'));
    const row = htmlEl('div', { class: 'preset-row' });
    for (const preset of presetsList()) {
      const chip = htmlEl(
        'button',
        { class: 'preset', type: 'button', title: `Добавить: ${preset.title}. Или перетащите на сцену.` },
        htmlEl('span', { class: 'ic' }, preset.icon),
        htmlEl('span', { class: 'tt' }, preset.title)
      );
      chip.style.setProperty('--tc', `var(--t-${preset.color})`);
      chip.draggable = true;
      chip.addEventListener('dragstart', (event) => {
        if (event.dataTransfer) {
          event.dataTransfer.setData('text/plain', preset.id);
          event.dataTransfer.setData('application/x-uninode-preset', preset.id);
          event.dataTransfer.effectAllowed = 'copy';
        }
      });
      chip.addEventListener('click', () => actions.addNode(preset.id));
      row.append(chip);
    }
    bodyEl.append(row);

    if (level.parent) {
      const parent = findLevel(project.levels, level.parent);
      if (parent) {
        bodyEl.append(section('Уровень выше'));
        bodyEl.append(
          entry({
            name: `↑ ${parent.name}`,
            sub: fmt(parent.atoms),
            color: 'boundary',
            onClick: () => actions.up()
          })
        );
      }
    }

    const groups = state.nodes.filter((node) => node.childLevel);
    bodyEl.append(section(groups.length ? 'Внутри уровня' : 'Вложенности нет'));
    if (groups.length === 0) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Уровень состоит из атомов. Вглубь вести некуда.'));
    }
    for (const node of groups) {
      const child = findLevel(project.levels, node.childLevel ?? '');
      const childId = node.childLevel;
      bodyEl.append(
        entry({
          name: node.title,
          sub: child ? fmt(child.atoms) : '?',
          color: node.view?.color || 'group',
          active: node.id === state.selectedId,
          onClick: () => {
            if (childId) actions.navigate(childId);
          }
        })
      );
    }

    const root = findLevel(project.levels, project.rootLevel);
    if (root && root.id !== level.id) {
      bodyEl.append(section('Проект'));
      bodyEl.append(
        entry({
          name: `⌂ ${root.name}`,
          sub: fmt(root.atoms),
          color: 'group',
          onClick: () => actions.navigate(root.id)
        })
      );
    }
  }

  function renderStructure(state: AppState): void {
    const project = state.project;
    if (!project) return;

    bodyEl.append(section('Проверка уровня'));
    const issues = state.issues ?? [];
    if (issues.length === 0) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Замечаний нет.'));
    } else {
      for (const issue of issues) {
        bodyEl.append(
          htmlEl(
            'div',
            { class: `hit issue ${issue.severity}` },
            htmlEl('div', { class: 'hn' }, issue.severity === 'error' ? '✕ ошибка' : '! предупреждение'),
            htmlEl('div', { class: 'hp' }, issue.message)
          )
        );
      }
    }

    bodyEl.append(section('Все уровни'));
    const seen = new Set<string>();
    const walk = (id: string, depth: number): void => {
      if (seen.has(id)) return;
      seen.add(id);
      const level = findLevel(project.levels, id);
      if (!level) return;
      const button = entry({
        name: level.name,
        sub: fmt(level.atoms),
        color: depth === 0 ? 'group' : 'op',
        active: level.id === state.levelId,
        onClick: () => actions.navigate(level.id)
      });
      button.style.paddingLeft = `${8 + depth * 12}px`;
      bodyEl.append(button);
      for (const child of childrenOf(project.levels, id)) walk(child.id, depth + 1);
    };
    walk(project.rootLevel, 0);
  }

  function renderBookmarks(state: AppState): void {
    const project = state.project;
    if (!project) return;

    const current = state.levelId;
    const marked = current !== null && state.bookmarks.includes(current);
    const toggle = entry({
      name: marked ? 'Убрать текущий уровень' : 'Добавить текущий уровень',
      sub: marked ? '−' : '+',
      color: marked ? 'note' : 'op',
      onClick: () => actions.toggleBookmark(current)
    });
    bodyEl.append(section('Закладки'), toggle);

    if (state.bookmarks.length === 0) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Пусто. Отметьте уровень, чтобы вернуться к нему позже.'));
    }
    for (const id of state.bookmarks) {
      const level = findLevel(project.levels, id);
      if (!level) continue;
      bodyEl.append(
        entry({
          name: level.name,
          sub: fmt(level.atoms),
          color: 'ai',
          active: id === state.levelId,
          onClick: () => actions.navigate(id)
        })
      );
    }
  }

  function renderSearch(state: AppState): void {
    const hits = searchNodes(state.index, state.project, state.search, state.taskFilter);
    // Фильтр по статусу задания живёт в панели поиска и виден всегда, где поиск.
    const filter = htmlEl('select', { class: 'edit tkfilter' }) as HTMLSelectElement;
    const values: readonly ('' | (typeof TASK_STATUSES)[number])[] = ['', ...TASK_STATUSES];
    for (const option of values) {
      const item = htmlEl('option', { value: option }, option === '' ? 'все статусы' : `${TASK_GLYPH[option]} ${TASK_LABEL[option]}`);
      if (option === state.taskFilter) (item as HTMLOptionElement).selected = true;
      filter.append(item);
    }
    filter.addEventListener('change', () => store.set({ taskFilter: filter.value }));
    bodyEl.append(filter);

    bodyEl.append(section(`Найдено: ${hits.length}`));
    if (hits.length === 0) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Ничего не найдено.'));
      return;
    }
    for (const hit of hits) {
      const button = htmlEl(
        'button',
        { class: 'hit', type: 'button' },
        htmlEl('div', { class: 'hn' }, hit.title),
        htmlEl(
          'div',
          { class: 'hp' },
          `${hit.levelName} · ${hit.preset}${hit.task ? ` · ${TASK_GLYPH[hit.task]} ${TASK_LABEL[hit.task]}` : ''}`
        )
      );
      button.addEventListener('click', () => actions.openHit(hit));
      bodyEl.append(button);
    }
  }

  function render(): void {
    const state = store.get();
    for (const tab of tabsEl.querySelectorAll<HTMLElement>('.tab')) {
      tab.classList.toggle('on', tab.dataset.tab === state.railTab);
    }
    clear(bodyEl);
    if (!state.project) return;
    if (state.search.trim() || state.taskFilter) renderSearch(state);
    else if (state.railTab === 'structure') renderStructure(state);
    else if (state.railTab === 'bookmarks') renderBookmarks(state);
    else renderCatalog(state);
  }

  return { render };
}
