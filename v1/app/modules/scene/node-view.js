import { svgEl } from '../../lib/dom.js';
import { fitText, LABEL_FONT } from './text.js';
import {
  isBoundary,
  nodeBox,
  portSlots,
  TITLE_BASELINE,
  TITLE_LINE,
  TITLE_X,
  titleLines
} from './geometry.js';

const PRESET_LABEL = {
  group: 'группа',
  op: 'операция',
  lua: 'скрипт lua',
  ai: 'внешний вызов',
  const: 'константа',
  note: 'заметка',
  merge: 'объединение',
  boundary: ''
};

function colorOf(node) {
  return node.view?.color || node.preset;
}

function subtitle(node, atoms) {
  if (node.preset === 'group') return atoms === null ? 'уровень' : `${atoms} атомов`;
  if (node.preset === 'const') return '';
  return PRESET_LABEL[node.preset] ?? node.preset;
}

/** Представление узла: коробка, шапка, подпись, порты. */
export function createNodeView(node, { status = null, atoms = null } = {}) {
  const box = nodeBox(node);
  const classes = ['node', `t-${colorOf(node)}`];
  if (isBoundary(node)) classes.push('boundary');
  if (status) classes.push(`st-${status}`);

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
    group.append(
      svgEl('text', { class: 'ntitle', x: TITLE_X, y: TITLE_BASELINE + index * TITLE_LINE }, line)
    );
  });

  const sub = subtitle(node, atoms);
  if (sub) group.append(svgEl('text', { class: 'nsub', x: 12, y: box.h - 8 }, sub));

  if (node.preset === 'const') {
    group.append(svgEl('text', { class: 'nconst', x: 12, y: box.h - 10 }, String(node.content?.value ?? '')));
  }

  const labelWidth = isBoundary(node) ? box.w - 24 : box.w / 2 - 18;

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
    group.append(
      port,
      svgEl(
        'text',
        { class: 'plab', x: labelX, y: slot.y + 3, 'text-anchor': anchor },
        fitText(slot.port.name, labelWidth, LABEL_FONT)
      )
    );
  }

  group.append(svgEl('title', {}, `${node.title} · ${node.preset} · ${node.id}`));
  return group;
}
