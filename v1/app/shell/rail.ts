import { clear, fmt, htmlEl } from '../lib/dom.ts';
import { childrenOf, findLevel } from '@shared/graph/index';
import { searchNodes } from '../modules/search/search.ts';
import { loadPresets, presetsList } from '../modules/edit/presets.ts';
import { loadOutline, OUTLINE_KIND_LABEL } from '../modules/outline/outline.ts';
import type { OutlineItem } from '../modules/outline/outline.ts';
import { TASK_GLYPH, TASK_LABEL, TASK_STATUSES } from '../modules/task/task.ts';
import type { AppState, IndexEntry, Store } from '../state.ts';
import type { SearchHit } from '../modules/search/search.ts';

export interface RailActions {
  navigate(levelId: string | null): void;
  up(): void;
  addNode(presetId: string): void;
  openHit(hit: SearchHit): void;
  openSymbol(target: { level: string; node: string; line?: number }): void;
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

  // Раскрытые файлы и их структура: кэш переживает перерисовки панели,
  // структура читается лениво — при первом разворачивании файла.
  const filesOpen = new Set<string>();
  const outlineCache = new Map<string, OutlineItem[]>();
  const outlinePending = new Set<string>();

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

  /** Каталог — только библиотека шаблонов: навигация по проекту живёт в «Структуре». */
  function renderCatalog(state: AppState): void {
    if (!state.project) return;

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
  }

  /** Узлы, которые в дереве считаются файлами: исходники, скрипты, страницы. */
  const FILE_PRESETS = new Set(['source', 'lua', 'html']);
  const ROLE_LABEL: Record<string, string> = { code: 'код', conf: 'конфиг', data: 'данные' };

  /** Подпись файла в дереве: роль файлового узла, у скриптов и страниц — природа. */
  function fileLabel(file: IndexEntry): string {
    const label = file.role ? ROLE_LABEL[file.role] : undefined;
    if (label) return label;
    if (file.preset === 'lua') return 'скрипт';
    if (file.preset === 'html') return 'страница';
    return '';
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

    // Дерево проекта как каталогов: уровни — папки, узлы-файлы — файлы.
    // Индекс даёт все узлы с адресами уровней, порядок — порядок уровней и узлов в БД.
    bodyEl.append(section('Файлы проекта'));
    const filesByLevel = new Map<string, IndexEntry[]>();
    for (const file of state.index?.nodes ?? []) {
      if (!FILE_PRESETS.has(file.preset)) continue;
      const list = filesByLevel.get(file.level);
      if (list) list.push(file);
      else filesByLevel.set(file.level, [file]);
    }
    const presetColor = new Map(presetsList().map((preset) => [preset.id, preset.color]));

    // Свёртка ветвей: что свернул пользователь; цепочка до текущего уровня всегда развёрнута.
    const ancestors = new Set<string>();
    for (let cursor = state.levelId ? findLevel(project.levels, state.levelId) : undefined; cursor?.parent; cursor = findLevel(project.levels, cursor.parent)) {
      ancestors.add(cursor.parent);
    }
    const folded = new Set(state.treeFolded.filter((id) => !ancestors.has(id)));
    const toggle = (id: string): void => {
      const next = new Set(state.treeFolded);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      store.set({ treeFolded: [...next] });
    };

    /** Строка дерева: линии ствола и ветки, значок свёртки, точка-цвет, имя, подпись. */
    const treeRow = (options: {
      name: string;
      sub: string;
      color: string;
      depth: number;
      guides: boolean[];
      last: boolean;
      foldable: boolean;
      isFolded: boolean;
      active: boolean;
      onClick: () => void;
      onToggle?: () => void;
    }): HTMLElement => {
      const row = entry({ name: options.name, sub: options.sub, color: options.color, active: options.active, onClick: options.onClick });
      row.classList.add('tree');
      const guides = htmlEl('span', { class: 'guides' });
      for (let column = 0; column < options.depth; column += 1) {
        guides.append(htmlEl('span', { class: `guide${options.guides[column] ? ' line' : ''}` }));
      }
      guides.append(htmlEl('span', { class: `guide join${options.last ? ' elbow' : ''}` }));
      if (options.foldable) {
        const { onToggle } = options;
        const mark = htmlEl('span', { class: 'fold', title: options.isFolded ? 'Развернуть' : 'Свернуть' }, options.isFolded ? '▸' : '▾');
        if (onToggle) mark.addEventListener('click', (event) => { event.stopPropagation(); onToggle(); });
        row.prepend(mark);
      } else {
        row.prepend(htmlEl('span', { class: 'fold blank' }));
      }
      row.prepend(guides);
      return row;
    };

    /** Цвет символа в дереве: у каждой природы своя точка. */
    const KIND_COLOR: Record<string, string> = {
      import: 'note',
      function: 'op',
      class: 'boundary',
      type: 'ai',
      const: 'group',
      table: 'boundary',
      field: 'group',
      style: 'ai',
      script: 'ai',
      anchor: 'note'
    };

    /** Строка символа внутри файла: как строка дерева, но без свёртки и тише. */
    const symbolRow = (options: {
      name: string;
      sub: string;
      color: string;
      depth: number;
      guides: boolean[];
      last: boolean;
      active: boolean;
      onClick?: () => void;
    }): HTMLElement => {
      const row = treeRow({
        name: options.name,
        sub: options.sub,
        color: options.color,
        depth: options.depth,
        guides: options.guides,
        last: options.last,
        foldable: false,
        isFolded: false,
        active: options.active,
        onClick: options.onClick ?? (() => {})
      });
      row.classList.add('sym');
      return row;
    };

    /** Развернуть или свернуть файл; при первом разворачивании читается структура. */
    const toggleFile = (file: IndexEntry, levelId: string): void => {
      if (filesOpen.has(file.id)) {
        filesOpen.delete(file.id);
        render();
        return;
      }
      filesOpen.add(file.id);
      const projectId = store.get().projectId;
      if (projectId && !outlineCache.has(file.id) && !outlinePending.has(file.id)) {
        outlinePending.add(file.id);
        void loadOutline(projectId, levelId, file.id)
          .then((items) => {
            outlineCache.set(file.id, items);
          })
          .catch((error) => console.error(`структура файла: ${error instanceof Error ? error.message : String(error)}`))
          .finally(() => {
            outlinePending.delete(file.id);
            render();
          });
      }
      render();
    };

    const seen = new Set<string>();
    const walk = (id: string, depth: number, guides: boolean[], last: boolean): void => {
      if (seen.has(id)) return;
      seen.add(id);
      const level = findLevel(project.levels, id);
      if (!level) return;
      const files = filesByLevel.get(id) ?? [];
      const children = childrenOf(project.levels, id);
      const isFolded = folded.has(id);
      bodyEl.append(
        treeRow({
          name: level.name,
          sub: String(files.length),
          color: 'boundary',
          depth,
          guides,
          last,
          foldable: files.length > 0 || children.length > 0,
          isFolded,
          active: level.id === state.levelId,
          onClick: () => actions.navigate(level.id),
          onToggle: () => toggle(level.id)
        })
      );
      if (isFolded) return;
      const hasChildren = children.length > 0;
      const nextGuides = [...guides, !last];
      files.forEach((file, index) => {
        const isFileLast = !hasChildren && index === files.length - 1;
        const open = filesOpen.has(file.id);
        bodyEl.append(
          treeRow({
            name: file.title,
            sub: fileLabel(file),
            color: presetColor.get(file.preset) ?? 'group',
            depth: depth + 1,
            guides: nextGuides,
            last: isFileLast,
            foldable: true,
            isFolded: !open,
            active: file.id === state.selectedId && level.id === state.levelId,
            onClick: () => actions.openHit({ ...file, score: 0, levelName: level.name }),
            onToggle: () => toggleFile(file, level.id)
          })
        );
        if (!open) return;
        const items = outlineCache.get(file.id);
        const symGuides = [...nextGuides, !isFileLast];
        if (!items) {
          bodyEl.append(
            symbolRow({
              name: outlinePending.has(file.id) ? 'чтение…' : 'структуры нет',
              sub: '',
              color: 'note',
              depth: depth + 2,
              guides: symGuides,
              last: true,
              active: false
            })
          );
          return;
        }
        if (items.length === 0) {
          bodyEl.append(
            symbolRow({
              name: '— пусто —',
              sub: '',
              color: 'note',
              depth: depth + 2,
              guides: symGuides,
              last: true,
              active: false
            })
          );
          return;
        }
        items.forEach((item, itemIndex) => {
          bodyEl.append(
            symbolRow({
              name: item.label,
              sub: OUTLINE_KIND_LABEL[item.kind] ?? item.kind,
              color: KIND_COLOR[item.kind] ?? 'group',
              depth: depth + 2,
              guides: symGuides,
              last: itemIndex === items.length - 1,
              active: false,
              onClick: () => actions.openSymbol({ level: level.id, node: file.id, line: item.line })
            })
          );
        });
      });
      children.forEach((child, index) => {
        walk(child.id, depth + 1, nextGuides, index === children.length - 1);
      });
    };
    walk(project.rootLevel, 0, [], true);

    if (seen.size === 0) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Уровней нет.'));
    }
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
