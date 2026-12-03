import { wrapText } from './text.js';

/**
 * Геометрия узла: размер коробки и места портов.
 * Одна функция считается и при отрисовке, и при прокладке связей,
 * поэтому порт и конец связи не могут разойтись.
 */
export const NODE_W = 200;
export const BOUNDARY_W = 124;
export const PORT_STEP = 17;
export const PORT_TOP = 38;

export const TITLE_X = 30;
export const TITLE_BASELINE = 15;
export const TITLE_LINE = 14;
export const TITLE_MAX_LINES = 3;

export function isBoundary(node) {
  return node.preset === 'boundary';
}

/** Ширина, отведённая заголовку: иконка слева, отступ справа. */
function titleWidth(node) {
  return isBoundary(node) ? BOUNDARY_W - TITLE_X - 10 : NODE_W - TITLE_X - 12;
}

/** Строки заголовка после переноса по словам. */
export function titleLines(node) {
  return wrapText(node.title, titleWidth(node), { maxLines: TITLE_MAX_LINES });
}

/** Нижняя граница последней строки заголовка. */
function titleBottom(node) {
  return TITLE_BASELINE + (titleLines(node).length - 1) * TITLE_LINE + 5;
}

/** Центр блока портов: ниже заголовка, но не ниже базовой линии. */
export function portCenterY(node) {
  const rows = Math.max(node.contract.in.length, node.contract.out.length, 1);
  const span = (rows - 1) * PORT_STEP;
  return Math.max(PORT_TOP - 5, titleBottom(node) + 6 + span / 2);
}

export function nodeBox(node) {
  if (isBoundary(node)) {
    const rows = Math.max(1, node.contract.in.length + node.contract.out.length);
    const span = (rows - 1) * PORT_STEP;
    return {
      w: BOUNDARY_W,
      h: Math.max(48, portCenterY(node) + span / 2 + 16)
    };
  }

  const rows = Math.max(node.contract.in.length, node.contract.out.length, 1);
  const span = (rows - 1) * PORT_STEP;
  return { w: NODE_W, h: Math.max(66, portCenterY(node) + span / 2 + 18) };
}

/** Порты узла в локальных координатах: слева входы, справа выходы. */
export function portSlots(node) {
  const { w } = nodeBox(node);
  const center = portCenterY(node);
  const slots = [];

  const place = (side, ports) => {
    const span = (ports.length - 1) * PORT_STEP;
    ports.forEach((port, index) => {
      slots.push({
        side,
        port,
        x: side === 'in' ? 0 : w,
        y: center + index * PORT_STEP - span / 2
      });
    });
  };

  place('in', node.contract.in);
  place('out', node.contract.out);
  return slots;
}

export function portKey(nodeId, portId) {
  return `${nodeId}::${portId}`;
}

/** Карта «узел + порт → точка в мировых координатах». */
export function portMap(nodes) {
  const map = new Map();
  for (const node of nodes) {
    for (const slot of portSlots(node)) {
      map.set(portKey(node.id, slot.port.id), {
        x: node.position.x + slot.x,
        y: node.position.y + slot.y,
        side: slot.side,
        type: slot.port.type
      });
    }
  }
  return map;
}
