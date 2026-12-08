import { clear, fmt, htmlEl } from '../lib/dom.ts';
import { loadText } from '../boot/load.ts';
import { paths } from '../boot/paths.ts';
import { syncContract } from '@shared/facade/index';
import type { ContractStatus } from '@shared/facade/index';
import type { AppState, Store } from '../state.ts';
import type { Commands } from '../modules/edit/commands.ts';
import { dbCatalog, contractForTable, patchWithField, patchWithTable, templateItem } from '../modules/edit/db-templates.ts';
import { createTableSql } from '@shared/db/index';
import type { Contract, Effect, Field, Node, NodeTask, Port, PortType, PresetKind, TaskStatus } from '@shared/types/domain.ts';
import { TASK_GLYPH, TASK_LABEL, TASK_STATUSES, isTaskStatus, taskOf } from '../modules/task/task.ts';

const KIND_LABEL: Record<string, string> = {
  added: 'добавлен',
  removed: 'удалён',
  renamed: 'имя',
  widened: 'расширен',
  narrowed: 'сужен',
  retyped: 'тип'
};

const STATUS_LABEL: Record<string, string> = {
  ok: '✓ контракт в порядке',
  stale: '! контракт устарел',
  broken: '✕ контракт нарушен',
  frozen: '❄ заморожен'
};

const PRESET_LABEL: Record<PresetKind, string> = {
  group: 'группа',
  op: 'операция',
  lua: 'скрипт lua',
  ai: 'внешний вызов',
  const: 'константа',
  note: 'заметка',
  html: 'страница',
  source: 'файл',
  merge: 'объединение',
  boundary: 'граница'
};

function typeColor(type: PortType): string {
  return ({ num: 'const', text: 'boundary', bool: 'op', record: 'group', list: 'lua', stream: 'note' } as Record<string, string>)[type] ?? 'op';
}

function field(label: string, ...children: (HTMLElement | string | null | undefined)[]): HTMLElement {
  return htmlEl('div', { class: 'field' }, htmlEl('label', {}, label), ...children);
}

const PRESET_OPTIONS: [string, string][] = Object.entries(PRESET_LABEL);

const ROLE_LABEL: Record<string, string> = {
  code: 'код',
  conf: 'конфиг',
  data: 'данные'
};

const EFFECT_OPTIONS: [Effect, string][] = [
  ['pure', 'чистая'],
  ['read', 'чтение'],
  ['write', 'запись'],
  ['ext', 'внешний вызов']
];

const TYPE_OPTIONS: [PortType, string][] = [
  ['any', 'any'],
  ['num', 'num'],
  ['text', 'text'],
  ['bool', 'bool'],
  ['record', 'record'],
  ['list', 'list'],
  ['stream', 'stream']
];

/** Текстовое поле: сохраняет по Enter или уходу из поля. */
function editText(
  current: string | null | undefined,
  onCommit: (value: string) => void,
  { multiline = false } = {}
): HTMLInputElement | HTMLTextAreaElement {
  // DOM-граница: конкретный тип поля зависит от multiline.
  const el = (multiline
    ? htmlEl('textarea', { class: 'edit', rows: 3 })
    : htmlEl('input', { class: 'edit', type: 'text' })) as HTMLInputElement | HTMLTextAreaElement;
  el.value = current ?? '';
  el.addEventListener('change', () => {
    const next = el.value.trim();
    if (next === (current ?? '') || next === '') {
      el.value = current ?? '';
      return;
    }
    onCommit(next);
  });
  return el;
}

function editSelect(options: [string, string][], current: string, onCommit: (value: string) => void): HTMLSelectElement {
  // DOM-граница: селект нужен как HTMLSelectElement ради .value.
  const el = htmlEl('select', { class: 'edit' }) as HTMLSelectElement;
  for (const [key, label] of options) el.append(htmlEl('option', { value: key }, label));
  el.value = current;
  el.addEventListener('change', () => onCommit(el.value));
  return el;
}

function value(text: string, mono = false): HTMLElement {
  return htmlEl('div', { class: `value${mono ? ' mono' : ''}` }, text);
}

/** Плашка сведённого статуса группы — только для чтения, правится у вложенных узлов. */
function taskChip(state: AppState, node: Node): HTMLElement {
  const status = state.index && state.project ? taskOf(state.index, state.project, node) : null;
  if (!status) return value('вложенных узлов с заданиями нет');
  return htmlEl('span', { class: `status-chip tk-${status}` }, `${TASK_GLYPH[status]} ${TASK_LABEL[status]} (сведение)`);
}

/** Редактор задания у атома: выбор статуса и заметка; пустой статус снимает задание. */
function taskEditor(node: Node, onCommit: (task: NodeTask | undefined) => void): HTMLElement {
  const current = isTaskStatus(node.task?.status) ? node.task.status : '';
  const select = editSelect(
    [['', '— нет —'], ...TASK_STATUSES.map((s) => [s, `${TASK_GLYPH[s]} ${TASK_LABEL[s]}`] as [string, string])],
    current,
    (next) => {
      if (next === '') {
        onCommit(undefined);
        return;
      }
      onCommit({ status: next as TaskStatus, note: node.task?.note });
    }
  );
  const note = htmlEl('textarea', { class: 'edit', rows: 2 }) as HTMLTextAreaElement;
  note.value = node.task?.note ?? '';
  note.addEventListener('change', () => {
    const text = note.value.trim();
    if (!isTaskStatus(current) || text === (node.task?.note ?? '')) return;
    onCommit({ status: current, note: text });
  });
  const wrap = htmlEl('div', { class: 'task-edit' }, select, note);
  wrap.style.display = 'grid';
  wrap.style.gap = '4px';
  return wrap;
}

function cell(number: number, label: string): HTMLElement {
  return htmlEl('div', { class: 'cell' }, htmlEl('b', {}, fmt(number)), htmlEl('span', {}, label));
}

function portRow(port: Port): HTMLElement {
  const row = htmlEl(
    'div',
    { class: 'port-row' },
    htmlEl('span', { class: 'pd' }),
    htmlEl('span', { class: 'pn' }, port.name),
    htmlEl('span', { class: 'pt' }, port.type)
  );
  row.style.setProperty('--pc', `var(--t-${typeColor(port.type)})`);
  return row;
}

function statusChip(status: ContractStatus): HTMLElement {
  return htmlEl('span', { class: `status-chip ${status}` }, STATUS_LABEL[status] ?? status);
}

/** Блок «Последний прогон»: статус, длительность, ошибка, вывод, результат (ADR-0009). */
function runJournal(state: AppState, nodeId: string): HTMLElement[] {
  const run = state.lastRuns[nodeId];
  if (!run) return [];
  const chip = htmlEl(
    'span',
    { class: `status-chip ${run.status === 'ok' ? 'ok' : 'broken'}` },
    run.status === 'ok' ? 'ок' : run.status === 'timeout' ? 'таймаут' : 'ошибка'
  );
  const meta = htmlEl(
    'div',
    { class: 'run-meta' },
    chip,
    htmlEl('span', { class: 'muted' }, `${run.durationMs} мс · ${run.wired ? `по связям, входов ${run.fed}` : 'ручной запуск'}`)
  );
  const items: HTMLElement[] = [field('Последний прогон', meta)];
  if (run.error) items.push(field('Ошибка', htmlEl('div', { class: 'note-box err' }, run.error)));
  if (run.log) items.push(field('Вывод', htmlEl('div', { class: 'note-box' }, run.log)));
  if (run.outbox !== null && run.outbox !== undefined) {
    items.push(field('Результат', value(JSON.stringify(run.outbox), true)));
  }
  return items;
}

export interface InspectorActions {
  navigate(levelId: string | null): void;
  expandGroup(nodeId: string): void;
  openWindow(levelId: string | null): void;
  duplicateNode(nodeId: string): void;
  deleteNode(nodeId: string): void;
  deleteNodes(ids: string[]): void;
  deleteEdge(edgeId: string): void;
  toggleBookmark(levelId: string | null): void;
  select(nodeId: string | null): void;
  groupSelection(ids: string[]): void;
  runNode(nodeId: string): Promise<void>;
  clearRun(): void;
  /** Правка содержимого узла (скрипт, DDL): PUT файла в node_files. */
  saveContent(nodeId: string, entry: string, text: string): Promise<void>;
  /** Применение полей карточки таблицы к живой базе (POST /db/apply). */
  applyDbTable?(nodeId: string): Promise<void>;
  openPreview(nodeId: string): void;
  commands: Commands;
  contractChanged?(): void;
  toast?(message: string, kind?: string): void;
}

export interface InspectorOptions {
  titleEl: HTMLElement;
  tabsEl: HTMLElement;
  bodyEl: HTMLElement;
  store: Store<AppState>;
  actions: InspectorActions;
}

export interface Inspector {
  render(): void;
  /** Показать содержимое узла и подсветить строку (переход из дерева «Структура»). */
  reveal(nodeId: string, line: number): void;
}

/** Правая панель: свойства, контракт, содержимое, связи выбранного узла. */
export function createInspector({ titleEl, tabsEl, bodyEl, store, actions }: InspectorOptions): Inspector {
  let contentToken = 0;
  // Отложенный переход к строке содержимого: применяется после загрузки текста.
  let contentFocus: { node: string; line: number } | null = null;

  for (const tab of tabsEl.querySelectorAll<HTMLElement>('.inspector-tab')) {
    tab.addEventListener('click', () => store.set({ inspectorTab: tab.dataset.tab ?? '' }));
  }

  function renderLevel(state: AppState): void {
    if (!state.level) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Проект загружается…'));
      return;
    }
    const manifest = state.project?.levels.find((level) => level.id === state.levelId);
    bodyEl.append(
      field('Уровень', value(state.level.name)),
      field('Идентификатор', value(state.level.id, true)),
      htmlEl(
        'div',
        { class: 'grid2' },
        cell(state.nodes.length, 'узлов'),
        cell(state.edges.length, 'связей'),
        cell(manifest?.atoms ?? 0, 'атомов'),
        cell((state.issues ?? []).length, 'замечаний')
      ),
      htmlEl('div', { class: 'empty' }, 'Выберите узел на сцене: контракт, содержимое и связи появятся здесь.')
    );
  }

  /** Секция «Конструктор БД» на карточке таблицы: правка полей по месту.
   *  Имя — вводом, тип — выбором из родных типов SQLite, PK и FK — флажками.
   *  Правки применяются к карточке (поля + контракт); DDL в node_files
   *  обновится при следующей пересборке карты, записи в живую базу нет. */
  function renderDbConstructor(
    state: AppState,
    node: Node,
    update: (patch: Partial<Node>, label: string) => Promise<unknown>
  ): void {
    const catalog = dbCatalog();
    if (!catalog) return;
    const fields = node.fields ?? [];

    const applyFields = (next: Field[], label: string): void => {
      update({ fields: next, contract: contractForTable(node.id, next) }, label);
    };

    // Цели FK — другие таблицы каталога данных этого уровня.
    const fkTargets: [string, string][] = [
      ['', '—'],
      ...state.nodes
        .filter((item) => item.role === 'data' && item.fields && item.id !== node.id)
        .map((item) => [item.title, item.title] as [string, string])
    ];

    const rows = fields.map((f, index) => {
      const rename = htmlEl('input', { class: 'edit dbf-name', value: f.name, title: 'имя поля' }) as HTMLInputElement;
      rename.addEventListener('change', () => {
        if (rename.value === f.name || !rename.value.trim()) return;
        const next = fields.map((field, i) => (i === index ? { ...field, name: rename.value.trim() } : field));
        applyFields(next, `поле ${f.name} → ${rename.value.trim()}`);
      });

      const types = ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB'];
      const typeOptions: [string, string][] = (types.includes(f.type) ? types : [...types, f.type]).map(
        (type) => [type, type] as [string, string]
      );
      const retype = editSelect(typeOptions, f.type, (type) => {
        const next = fields.map((field, i) => (i === index ? { ...field, type } : field));
        applyFields(next, `тип ${f.name}: ${type}`);
      });
      retype.classList.add('dbf-type');

      const pk = htmlEl('input', { type: 'checkbox', title: 'первичный ключ (⚿)' }) as HTMLInputElement;
      pk.checked = f.pk ?? false;
      pk.addEventListener('change', () => {
        const next = fields.map((field, i) => {
          if (i !== index) return field;
          const { pk: _pk, ...rest } = field;
          return pk.checked ? { ...rest, pk: true } : rest;
        });
        applyFields(next, `${f.name}: ${pk.checked ? 'ключ' : 'не ключ'}`);
      });

      const fk = editSelect(fkTargets, f.fk ?? '', (target) => {
        const next = fields.map((field, i) => {
          if (i !== index) return field;
          const { fk: _fk, ...rest } = field;
          return target ? { ...rest, fk: target } : rest;
        });
        applyFields(next, `${f.name}: ${target ? `ссылка на ${target}` : 'без ссылки'}`);
      });
      fk.classList.add('dbf-type');

      const remove = htmlEl('button', { class: 'pbtn', type: 'button', title: `убрать поле ${f.name}` }, '×');
      remove.addEventListener('click', () => {
        applyFields(fields.filter((_, i) => i !== index), `поле ${f.name} убрано`);
      });

      return htmlEl('div', { class: 'dbfield' }, rename, retype, pk, fk, remove);
    });

    const fieldOptions = (catalog.categories.find((category) => category.id === 'field')?.items ?? []).map(
      (item) => [item.id, item.title] as [string, string]
    );
    const tableOptions = (catalog.categories.find((category) => category.id === 'table')?.items ?? []).map(
      (item) => [item.id, item.title] as [string, string]
    );

    // Имя таблицы: из идентификатора data-<база>--<таблица>, иначе название узла.
    const tableSlug = node.id.match(/^data-[a-z0-9-]+--([a-z0-9-]+)$/)?.[1] ?? node.title;
    const preview = htmlEl('pre', { class: 'ddl-preview' }, createTableSql(tableSlug, fields));
    const applyBtn = htmlEl(
      'button',
      { class: 'pbtn', type: 'button', title: 'CREATE/ALTER на живой базе и синхронизация карточки' },
      'Применить к базе'
    );
    applyBtn.addEventListener('click', () => void actions.applyDbTable?.(node.id));

    bodyEl.append(
      field('Конструктор БД', ...rows),
      field('DDL', preview),
      field('Живая база', applyBtn),
      field(
        'Добавить поле из шаблона',
        editSelect(fieldOptions, fieldOptions[0]?.[0] ?? '', (id) => {
          const item = templateItem('field', id);
          if (item?.field) update(patchWithField(node, item.field), `поле из шаблона: ${item.title}`);
        })
      ),
      field(
        'Шаблон таблицы (заменяет поля)',
        editSelect(tableOptions, tableOptions[0]?.[0] ?? '', (id) => {
          const item = templateItem('table', id);
          if (item?.fields) update(patchWithTable(node, item.fields), `шаблон таблицы: ${item.title}`);
        })
      ),
      htmlEl(
        'div',
        { class: 'muted' },
        'Поля и порты правятся на карточке, Ctrl+Z отменяет. «Применить к базе» исполняет DDL на живой базе (создание, переименование, добавление колонок, перестройка) и возвращает карточку по фактической схеме.'
      )
    );
  }

  function renderProperties(state: AppState, node: Node): void {
    const commands = actions.commands;
    const update = (patch: Partial<Node>, label: string) => commands.updateNode(node.id, patch, label);

    if (node.childLevel) {
      const info = state.statuses[node.id];
      bodyEl.append(
        field('Контракт группы', info ? statusChip(info.status) : htmlEl('span', { class: 'muted' }, 'вычисляется…'))
      );
    }

    // DOM-граница: чекбокс нужен как HTMLInputElement ради .checked.
    const deterministic = htmlEl('input', { type: 'checkbox' }) as HTMLInputElement;
    deterministic.checked = node.behavior?.deterministic ?? true;
    deterministic.addEventListener('change', () =>
      update({ behavior: { ...node.behavior, deterministic: deterministic.checked } }, 'детерминированность')
    );

    if (node.preset === 'source' && node.role) {
      bodyEl.append(field('Роль', value(ROLE_LABEL[node.role] ?? node.role, true)));
    }
    if (node.role === 'data' && node.fields) renderDbConstructor(state, node, update);
    bodyEl.append(
      field('Название', editText(node.title, (title) => update({ title }, 'новое имя узла'))),
      field('Идентификатор', value(node.id, true)),
      field(
        'Пресет',
        editSelect(PRESET_OPTIONS, node.preset, (preset) =>
          update({ preset: preset as PresetKind, view: { ...node.view, color: preset } }, 'смена пресета')
        )
      ),
      field(
        'Поведение',
        editSelect(EFFECT_OPTIONS, node.behavior?.effect ?? 'pure', (effect) =>
          update({ behavior: { ...node.behavior, effect: effect as Effect } }, 'режим поведения')
        ),
        htmlEl('label', { class: 'edit-row' }, deterministic, 'детерминированный')
      ),
      field(
        'Заметка',
        editText(node.content?.note ?? '', (note) => update({ content: { ...node.content, note } }, 'заметка узла'), {
          multiline: true
        })
      ),
      field(
        'Задание',
        node.childLevel
          ? taskChip(state, node)
          : taskEditor(node, (task) => update({ task }, task ? `статус: ${task.status}` : 'статус снят'))
      ),
      field('Позиция', value(`${Math.round(node.position.x)}, ${Math.round(node.position.y)}`, true)),
      htmlEl('div', { class: 'muted' }, 'Enter или уход из поля сохраняет правку. Ctrl+Z отменяет.')
    );

    if (node.params?.length) {
      bodyEl.append(
        field(
          'Опубликованные параметры',
          ...node.params.map((param) => value(`${param.name} → ${param.target.node}.${param.target.field}`))
        )
      );
    }

    const box = htmlEl('div', { class: 'field' });
    if (node.childLevel) {
      const open = htmlEl('button', { class: 'pbtn', type: 'button' }, 'Войти в уровень');
      open.addEventListener('click', () => {
        if (node.childLevel) actions.navigate(node.childLevel);
      });
      const expand = htmlEl('button', { class: 'pbtn', type: 'button' }, 'Развернуть группу');
      expand.addEventListener('click', () => actions.expandGroup(node.id));
      box.append(open, expand);
    }
    const win = htmlEl('button', { class: 'pbtn', type: 'button' }, 'В новом окне');
    win.addEventListener('click', () => actions.openWindow(state.levelId));
    box.append(win);
    if (!node.childLevel) {
      const copy = htmlEl('button', { class: 'pbtn', type: 'button' }, 'Дублировать');
      copy.title = 'Ctrl+D';
      copy.addEventListener('click', () => actions.duplicateNode(node.id));
      box.append(copy);
    }
    if (node.childLevel) {
      const marked = state.bookmarks.includes(node.childLevel);
      const bookmark = htmlEl('button', { class: 'pbtn', type: 'button' }, marked ? 'Убрать закладку' : 'В закладки');
      bookmark.addEventListener('click', () => actions.toggleBookmark(node.childLevel ?? null));
      box.append(bookmark);
    }
    const remove = htmlEl('button', { class: 'pbtn', type: 'button' }, 'Удалить узел');
    remove.addEventListener('click', () => actions.deleteNode(node.id));
    box.append(remove);
    bodyEl.append(box);
  }

  function renderContract(state: AppState, node: Node): void {
    const declared = node.contract;
    const commands = actions.commands;

    const update = (contract: Contract, label: string) => {
      void commands.updateNode(node.id, { contract }, label);
      actions.contractChanged?.();
    };

    const portsOf = (side: 'in' | 'out', next: Port[]): Contract =>
      side === 'in' ? { ...declared, in: next } : { ...declared, out: next };

    function removePort(side: 'in' | 'out', port: Port): void {
      const used = state.edges.some(
        (edge) =>
          (edge.from.node === node.id && edge.from.port === port.id) ||
          (edge.to.node === node.id && edge.to.port === port.id)
      );
      if (used) {
        actions.toast?.('Порт занят связями: сначала уберите их', 'warn');
        return;
      }
      update(portsOf(side, declared[side].filter((item) => item.id !== port.id)), 'удаление порта');
    }

    function addPort(side: 'in' | 'out'): void {
      const stem = `${node.id}-${side === 'in' ? 'i' : 'o'}`;
      const taken = new Set([...declared.in, ...declared.out].map((port) => port.id));
      let index = 1;
      while (taken.has(`${stem}${index}`)) index += 1;
      const port: Port = {
        id: `${stem}${index}`,
        name: side === 'in' ? `вход ${index}` : `выход ${index}`,
        type: 'any'
      };
      update(portsOf(side, [...declared[side], port]), 'новый порт');
    }

    const portEditor = (side: 'in' | 'out', port: Port) =>
      htmlEl(
        'div',
        { class: 'port-edit' },
        editText(port.name, (name) =>
          update(
            portsOf(
              side,
              declared[side].map((item) => (item.id === port.id ? { ...item, name } : item))
            ),
            'имя порта'
          )
        ),
        editSelect(
          TYPE_OPTIONS,
          port.type,
          (type) =>
            update(
              portsOf(
                side,
                declared[side].map((item) => (item.id === port.id ? { ...item, type: type as PortType } : item))
              ),
              'тип порта'
            )
        ),
        (() => {
          const cut = htmlEl('button', { class: 'pbtn', type: 'button' }, '✕');
          cut.title = 'Удалить порт';
          cut.addEventListener('click', () => removePort(side, port));
          return cut;
        })()
      );

    bodyEl.append(htmlEl('div', { class: 'grouplbl' }, 'Объявленный контракт'));
    if (declared.in.length === 0 && declared.out.length === 0) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Портов нет.'));
    }
    if (declared.in.length) bodyEl.append(field('Входы', ...declared.in.map((port) => portEditor('in', port))));
    if (declared.out.length) bodyEl.append(field('Выходы', ...declared.out.map((port) => portEditor('out', port))));

    const addIn = htmlEl('button', { class: 'pbtn', type: 'button' }, '+ вход');
    addIn.addEventListener('click', () => addPort('in'));
    const addOut = htmlEl('button', { class: 'pbtn', type: 'button' }, '+ выход');
    addOut.addEventListener('click', () => addPort('out'));
    bodyEl.append(htmlEl('div', { class: 'field' }, addIn, addOut));

    if (!node.childLevel) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Атом: контракт задан вручную и не выводится из уровня.'));
      return;
    }

    const info = state.statuses[node.id];
    if (!info) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Сверка с вложенным уровнем…'));
      return;
    }

    bodyEl.append(htmlEl('div', { class: 'grouplbl' }, 'Выведено из уровня'));
    if (info.derived.in.length) bodyEl.append(field('Входы фасада', ...info.derived.in.map(portRow)));
    if (info.derived.out.length) bodyEl.append(field('Выходы фасада', ...info.derived.out.map(portRow)));

    bodyEl.append(htmlEl('div', { class: 'grouplbl' }, 'Расхождение'));
    if (info.diff.entries.length === 0) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Совпадает с фасадом.'));
    }
    for (const entry of info.diff.entries) {
      bodyEl.append(
        htmlEl(
          'div',
          { class: `diff-row ${entry.kind}` },
          htmlEl('span', { class: 'kind' }, KIND_LABEL[entry.kind] ?? entry.kind),
          htmlEl(
            'span',
            {},
            `${entry.side === 'in' ? 'вход' : 'выход'} · ${entry.name}${entry.was ? ` (было ${entry.was})` : ''}`
          )
        )
      );
    }

    const sync = htmlEl('button', { class: 'pbtn', type: 'button' }, 'Синхронизировать контракт');
    sync.addEventListener('click', () => {
      const result = syncContract(declared, info.derived);
      update(result.contract, 'синхронизация контракта');
      actions.toast?.(
        `Контракт синхронизирован: сохранено ${result.kept}, добавлено ${result.added}, убрано ${result.removed}`
      );
    });
    bodyEl.append(
      field(
        'Синхронизация',
        sync,
        htmlEl('div', { class: 'muted' }, 'Порты фасада становятся объявленным контрактом; совпавшие сохраняют идентификаторы.')
      )
    );
  }

  function renderContent(state: AppState, node: Node): void {
    const content = node.content ?? {};
    const keys = Object.keys(content);
    if (keys.length === 0) {
      bodyEl.append(htmlEl('div', { class: 'empty' }, 'Содержимое пустое. Узел живёт контрактом и поведением.'));
    }
    if (content.runtime) bodyEl.append(field('Среда', value(content.runtime, true)));
    if (content.entry) bodyEl.append(field('Файл', value(content.entry, true)));
    if (node.preset === 'lua' && content.entry) {
      const run = htmlEl('button', { class: 'btn-run', type: 'button' }, 'Запустить');
      run.addEventListener('click', () => void actions.runNode(node.id));
      const reset = htmlEl('button', { class: 'btn-run quiet', type: 'button' }, 'Снять подсветку');
      reset.addEventListener('click', () => actions.clearRun());
      const row = htmlEl('div', { class: 'run-row' }, run, reset);
      bodyEl.append(field('Запуск', row));
      bodyEl.append(...runJournal(state, node.id));
    }
    if (node.preset === 'html' && content.entry) {
      const view = htmlEl('button', { class: 'btn-run', type: 'button' }, 'Просмотр');
      view.addEventListener('click', () => actions.openPreview(node.id));
      bodyEl.append(field('Предпросмотр', view));
    }
    if ('value' in content) bodyEl.append(field('Значение', value(JSON.stringify(content.value), true)));
    if (content.note) bodyEl.append(field('Заметка', htmlEl('div', { class: 'note-box' }, content.note)));
    if (node.childLevel) bodyEl.append(field('Вложенный уровень', value(node.childLevel, true)));
    if (!content.entry || !state.projectId || !state.levelId) return;

    // Редактор содержимого: lua-скрипт, DDL, html — текст в node_files,
    // сохранение через очередь записи (Ctrl+Enter или кнопка).
    const token = contentToken;
    const box = htmlEl('textarea', { class: 'edit mono content-edit', spellcheck: 'false' }) as HTMLTextAreaElement;
    box.rows = 12;
    const save = htmlEl('button', { class: 'btn-run', type: 'button' }, 'Сохранить') as HTMLButtonElement;
    save.disabled = true;
    const commit = (): void => {
      if (save.disabled) return;
      save.disabled = true;
      void actions.saveContent(node.id, content.entry ?? '', box.value);
    };
    box.addEventListener('input', () => {
      save.disabled = false;
    });
    save.addEventListener('click', commit);
    box.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') commit();
    });
    const wrap = htmlEl('div', { class: 'content-wrap' }, box, save);
    if (node.role === 'data' && node.fields) {
      wrap.append(
        htmlEl('div', { class: 'muted' }, 'Структуру таблицы удобнее править в «Конструкторе БД» на вкладке «Свойства»; правки DDL текстом живут в файле узла.')
      );
    }
    bodyEl.append(field('Файл содержимого', wrap));
    loadText(paths.content(state.projectId, state.levelId, node.id, content.entry))
      .then((text) => {
        if (token === contentToken) {
          box.value = text;
          save.disabled = true;
          const focus = contentFocus;
          if (focus && focus.node === node.id) {
            contentFocus = null;
            if (focus.line > 0) {
              const lines = text.split('\n');
              const index = Math.min(Math.max(focus.line - 1, 0), lines.length - 1);
              const target = lines[index] ?? '';
              const start = lines.slice(0, index).reduce((sum, current) => sum + current.length + 1, 0);
              box.focus();
              box.setSelectionRange(start, start + target.length);
              const lineHeight = parseFloat(getComputedStyle(box).lineHeight) || 16;
              box.scrollTop = Math.max(0, index * lineHeight - box.clientHeight / 2);
            }
          }
        }
      })
      .catch((error) => {
        if (token === contentToken) {
          box.value = `не прочитан: ${error instanceof Error ? error.message : String(error)}`;
          box.disabled = true;
        }
      });
  }

  function renderLinks(state: AppState, node: Node): void {
    const incoming = state.edges.filter((edge) => edge.to.node === node.id);
    const outgoing = state.edges.filter((edge) => edge.from.node === node.id);

    const row = (edge: (typeof incoming)[number], side: 'in' | 'out') => {
      const otherId = side === 'in' ? edge.from.node : edge.to.node;
      const other = state.nodes.find((item) => item.id === otherId);
      // Функциональная связь (kind='ref') без портов: показываем её суть.
      const portText = edge.kind === 'ref'
        ? edge.label ?? 'функциональная связь'
        : (() => {
            const portId = side === 'in' ? edge.to.port : edge.from.port;
            const port = node.contract[side].find((item) => item.id === portId);
            return port?.name ?? portId;
          })();
      const button = htmlEl(
        'button',
        { class: 'hit', type: 'button' },
        htmlEl('div', { class: 'hn' }, other?.title ?? otherId),
        htmlEl('div', { class: 'hp' }, `${portText} · ${edge.id}`)
      );
      button.addEventListener('click', () => actions.select(otherId));

      const cut = htmlEl('button', { class: 'pbtn', type: 'button' }, '✕');
      cut.title = 'Удалить связь';
      cut.addEventListener('click', (event) => {
        event.stopPropagation();
        actions.deleteEdge(edge.id);
      });

      return htmlEl('div', { class: 'link-row' }, button, cut);
    };

    bodyEl.append(htmlEl('div', { class: 'grouplbl' }, `Входы: ${incoming.length}`));
    if (incoming.length === 0) bodyEl.append(htmlEl('div', { class: 'empty' }, 'Нет входящих связей.'));
    incoming.forEach((edge) => bodyEl.append(row(edge, 'in')));

    bodyEl.append(htmlEl('div', { class: 'grouplbl' }, `Выходы: ${outgoing.length}`));
    if (outgoing.length === 0) bodyEl.append(htmlEl('div', { class: 'empty' }, 'Нет исходящих связей.'));
    outgoing.forEach((edge) => bodyEl.append(row(edge, 'out')));
  }

  function renderSelection(state: AppState, ids: string[]): void {
    const nodes = ids
      .map((id) => state.nodes.find((item) => item.id === id))
      .filter((item): item is Node => Boolean(item));
    bodyEl.append(
      field(
        'Выделение',
        htmlEl('div', { class: 'muted' }, 'Shift+клик добавляет узел. Свёртка переносит узлы на новый уровень.')
      ),
      ...nodes.map((node) =>
        htmlEl(
          'div',
          { class: 'value' },
          `${node.title} · ${node.preset}${node.childLevel ? ` · ${node.childLevel}` : ''}`
        )
      )
    );

    const fold = htmlEl('button', { class: 'pbtn', type: 'button' }, 'Свернуть в группу');
    fold.addEventListener('click', () => actions.groupSelection(ids));
    const cut = htmlEl('button', { class: 'pbtn', type: 'button' }, 'Удалить выбранные');
    cut.addEventListener('click', () => actions.deleteNodes(ids));
    bodyEl.append(htmlEl('div', { class: 'field' }, fold, cut));
  }

  function render(): void {
    const state = store.get();
    const selectedIds = state.selectedIds ?? [];
    const node = state.nodes.find((item) => item.id === state.selectedId) ?? null;
    const tab = state.inspectorTab;

    contentToken += 1;
    const multiple = selectedIds.length > 1;
    titleEl.textContent = multiple
      ? `Выбрано узлов: ${selectedIds.length}`
      : node
        ? node.title
        : state.level
          ? state.level.name
          : 'Инспектор';
    for (const button of tabsEl.querySelectorAll<HTMLElement>('.inspector-tab')) {
      button.classList.toggle('on', button.dataset.tab === tab);
    }

    clear(bodyEl);
    if (multiple) {
      renderSelection(state, selectedIds);
      return;
    }
    if (!node) {
      renderLevel(state);
      return;
    }
    if (tab === 'contract') renderContract(state, node);
    else if (tab === 'content') renderContent(state, node);
    else if (tab === 'links') renderLinks(state, node);
    else renderProperties(state, node);
  }

  /** Переход к строке содержимого: вкладка «Содержимое» уже или будет открыта,
   *  позиция применяется, когда текст файла загружен. */
  function reveal(nodeId: string, line: number): void {
    contentFocus = { node: nodeId, line };
    render();
  }

  return { render, reveal };
}
