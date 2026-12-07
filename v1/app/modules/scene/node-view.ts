import { svgEl } from '../../lib/dom.ts';
import { fitText, LABEL_FONT } from './text.ts';
import { hasFieldRows, isBoundary, nodeBox, portSlots, TITLE_BASELINE, TITLE_LINE, TITLE_X, titleLines, fieldRowBaseline, FIELD_ROW } from './geometry.ts';
import { TASK_GLYPH } from '../task/task.ts';
import type { ContractStatus } from '@shared/facade/index.ts';
import type { Node, PresetKind, TaskStatus } from '@shared/types/domain.ts';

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
  boundary: ''
};

function colorOf(node: Node): string {
  return node.view?.color || node.preset;
}

function subtitle(node: Node, atoms: number | null): string {
  if (node.preset === 'group') return atoms === null ? 'уровень' : `${atoms} атомов`;
  if (node.preset === 'const') return '';
  return PRESET_LABEL[node.preset] ?? node.preset;
}

export interface NodeViewOptions {
  status?: ContractStatus | null;
  atoms?: number | null;
  /** Статус задания: у атома сохранённый, у группы — сведение (ADR-0009). */
  task?: TaskStatus | null;
  /** Фильтр по статусу: чужой статус приглушается. */
  dim?: boolean;
  /** Узел только что запускался — подсветка (v1.2). */
  ran?: boolean;
  /** Последний прогон узла упал — красная рамка (журнал прогона). */
  failed?: boolean;
}

/** Представление узла: коробка, шапка, подпись, порты. */
export function createNodeView(node: Node, { status = null, atoms = null, task = null, dim = false, ran = false, failed = false }: NodeViewOptions = {}): SVGElement {
  const box = nodeBox(node);
  const classes = ['node', `t-${colorOf(node)}`];
  if (isBoundary(node)) classes.push('boundary');
  if (status) classes.push(`st-${status}`);
  if (task) classes.push(`tk-${task}`);
  if (dim) classes.push('dim');
  if (ran) classes.push('ran');
  if (failed) classes.push('failed');

  const group = svgEl('g', {
    class: classes.join(' '),
    'data-id': node.id,
    transform: `translate(${node.position.x} ${node.position.y})`
  });

  const lines = titleLines(node);
  const headHeight = 22 + (lines.length - 1) * TITLE_LINE;

  group.append(
    svgEl('rect', { class: 'nbg', width: box.w, height: box.h, rx: 10 }),
    svgEl('rect', { class: 'ntint', width: box.w, height: box.h, rx: 10 }),
    svgEl('rect', { class: 'nhead', width: box.w, height: Math.min(headHeight, box.h), rx: 10 }),
    svgEl('rect', { class: 'stbar', x: 0, y: 9, width: 3, height: Math.max(8, box.h - 18), rx: 1.5 }),
    svgEl('text', { class: 'nicon', x: 11, y: TITLE_BASELINE }, node.view?.icon ?? '·')
  );

  lines.forEach((line, index) => {
    group.append(svgEl('text', { class: 'ntitle', x: TITLE_X, y: TITLE_BASELINE + index * TITLE_LINE }, line));
  });

  if (task) {
    group.append(
      svgEl('text', { class: 'tbadge', x: box.w - 15, y: TITLE_BASELINE - 1 }, TASK_GLYPH[task]),
      svgEl('title', {}, `задание: ${task}`)
    );
  }

  const sub = subtitle(node, atoms);
  if (sub && !hasFieldRows(node)) group.append(svgEl('text', { class: 'nsub', x: 12, y: box.h - 8 }, sub));

  if (node.preset === 'const') {
    group.append(svgEl('text', { class: 'nconst', x: 12, y: box.h - 10 }, String(node.content?.value ?? '')));
  }

  const labelWidth = isBoundary(node) ? box.w - 24 : box.w / 2 - 18;

  // Карточка таблицы: строки полей уже подписаны, порты — точки на своих строках.
  const fielded = hasFieldRows(node);
  if (fielded && node.fields) {
    node.fields.forEach((field, index) => {
      const y = fieldRowBaseline(node, index);
      const mark = field.pk ? '⚿' : field.fk ? '→' : '';
      const name = svgEl('text', { class: 'fname', x: 12, y }, (mark ? `${mark} ` : '') + field.name);
      name.append(svgEl('title', {}, field.fk ? `${field.name} ${field.type} → ${field.fk}` : `${field.name} · ${field.type}`));
      group.append(
        name,
        svgEl('text', { class: 'ftype', x: box.w - 12, y, 'text-anchor': 'end' }, fitText(field.type, box.w / 2 - 24, LABEL_FONT))
      );
    });
  }

  for (const slot of portSlots(node)) {
    const anchor = slot.side === 'in' ? 'start' : 'end';
    const labelX = slot.side === 'in' ? 12 : box.w - 12;
    const port = svgEl('circle', {
      class: `port p-${slot.port.type}`,
      cx: slot.x,
      cy: slot.y,
      r: 4.5,
      'data-port': slot.port.id,
      'data-side': slot.side
    });
    port.append(svgEl('title', {}, `${slot.port.name} · ${slot.port.type}`));
    group.append(port);
    if (!fielded) {
      group.append(
        svgEl(
          'text',
          { class: 'plab', x: labelX, y: slot.y + 3, 'text-anchor': anchor },
          fitText(slot.port.name, labelWidth, LABEL_FONT)
        )
      );
    }
  }

  // Результат запуска живёт на выходном порту до следующего запуска (ADR-0009).
  const outSlot = portSlots(node).find((slot) => slot.side === 'out');
  if (outSlot && node.content && 'value' in node.content && node.preset !== 'const') {
    const text = fitText(JSON.stringify(node.content.value), box.w / 2 - 12, LABEL_FONT);
    group.append(
      svgEl('text', { class: 'nvalue', x: box.w - 12, y: outSlot.y - 8, 'text-anchor': 'end' }, text),
      svgEl('title', {}, `результат запуска: ${JSON.stringify(node.content.value)}`)
    );
  }

  group.append(svgEl('title', {}, `${node.title} · ${node.preset} · ${node.id}`));
  return group;
}
