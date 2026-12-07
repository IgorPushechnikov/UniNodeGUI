import { wrapText } from './text.ts';
import type { Node, Port, PortType } from '@shared/types/domain.ts';

/**
 * Геометрия узла: размер коробки и места портов.
 * Одна функция считается и при отрисовке, и при прокладке связей,
 * поэтому порт и конец связи не могут разойтись.
 */
export const NODE_W = 200;
export const BOUNDARY_W = 124;
export const PORT_STEP = 17;
export const PORT_TOP = 38;

/** Карточка таблицы БД: высота строки поля и отступ списка от шапки. */
export const FIELD_ROW = 16;
export const FIELD_TOP = 8;

export const TITLE_X = 30;
export const TITLE_BASELINE = 15;
export const TITLE_LINE = 14;
export const TITLE_MAX_LINES = 3;

export function isBoundary(node: Node): boolean {
  return node.preset === 'boundary';
}

/** Ширина, отведённая заголовку: иконка слева, отступ справа. */
function titleWidth(node: Node): number {
  return isBoundary(node) ? BOUNDARY_W - TITLE_X - 10 : NODE_W - TITLE_X - 12;
}

/** Строки заголовка после переноса по словам. */
export function titleLines(node: Node): string[] {
  return wrapText(node.title, titleWidth(node), { maxLines: TITLE_MAX_LINES });
}

/** Нижняя граница последней строки заголовка. */
function titleBottom(node: Node): number {
  return TITLE_BASELINE + (titleLines(node).length - 1) * TITLE_LINE + 5;
}

/** Карточка таблицы (role=data со списком полей) рисуется иначе, чем потоковый узел. */
export function hasFieldRows(node: Node): boolean {
  return node.role === 'data' && Array.isArray(node.fields) && node.fields.length > 0;
}

/** Y-центр строки поля с данным именем; -1, если поля нет. */
export function fieldRowY(node: Node, fieldName: string): number {
  const index = fieldRowIndex(node, fieldName);
  if (index === -1) return -1;
  return titleBottom(node) + FIELD_TOP + index * FIELD_ROW + FIELD_ROW / 2;
}

/** Номер строки поля по имени; -1, если поля нет. */
export function fieldRowIndex(node: Node, fieldName: string): number {
  if (!node.fields) return -1;
  return node.fields.findIndex((field) => field.name === fieldName);
}

/** Базовая линия текста строки поля по индексу (для отрисовки). */
export function fieldRowBaseline(node: Node, index: number): number {
  return titleBottom(node) + FIELD_TOP + index * FIELD_ROW + FIELD_ROW / 2 + 3;
}

/** Центр блока портов: ниже заголовка, но не ниже базовой линии. */
export function portCenterY(node: Node): number {
  const rows = Math.max(node.contract.in.length, node.contract.out.length, 1);
  const span = (rows - 1) * PORT_STEP;
  return Math.max(PORT_TOP - 5, titleBottom(node) + 6 + span / 2);
}

export interface NodeBox {
  w: number;
  h: number;
}

export function nodeBox(node: Node): NodeBox {
  if (isBoundary(node)) {
    const rows = Math.max(1, node.contract.in.length + node.contract.out.length);
    const span = (rows - 1) * PORT_STEP;
    return {
      w: BOUNDARY_W,
      h: Math.max(48, portCenterY(node) + span / 2 + 16)
    };
  }

  // Карточка таблицы: высота — весь список полей, не число портов;
  // запас снизу держит и сводный порт «строки» у таблиц без PK.
  if (hasFieldRows(node)) {
    const rows = node.fields?.length ?? 0;
    return { w: NODE_W, h: titleBottom(node) + FIELD_TOP + rows * FIELD_ROW + 18 };
  }

  const rows = Math.max(node.contract.in.length, node.contract.out.length, 1);
  const span = (rows - 1) * PORT_STEP;
  return { w: NODE_W, h: Math.max(66, portCenterY(node) + span / 2 + 18) };
}

export interface PortSlot {
  side: 'in' | 'out';
  port: Port;
  x: number;
  y: number;
}

/** Порты узла в локальных координатах: слева входы, справа выходы.
 *  У карточки таблицы порт выравнивается по строке своего поля. */
export function portSlots(node: Node): PortSlot[] {
  const { w } = nodeBox(node);
  const center = portCenterY(node);
  const fielded = hasFieldRows(node);
  const slots: PortSlot[] = [];

  const place = (side: 'in' | 'out', ports: Port[]): void => {
    const span = (ports.length - 1) * PORT_STEP;
    ports.forEach((port, index) => {
      const fieldY = fielded ? fieldRowY(node, port.name) : -1;
      // Порт без своего поля (сводный «строки») — под списком полей.
      const tailY = titleBottom(node) + FIELD_TOP + (node.fields?.length ?? 0) * FIELD_ROW + 8;
      slots.push({
        side,
        port,
        x: side === 'in' ? 0 : w,
        y: fieldY >= 0 ? fieldY : fielded ? tailY : center + index * PORT_STEP - span / 2
      });
    });
  };

  place('in', node.contract.in);
  place('out', node.contract.out);
  return slots;
}

export function portKey(nodeId: string, portId: string): string {
  return `${nodeId}::${portId}`;
}

export interface PortPoint {
  x: number;
  y: number;
  side: 'in' | 'out';
  type: PortType;
}

/** Карта «узел + порт → точка в мировых координатах». */
export function portMap(nodes: Node[]): Map<string, PortPoint> {
  const map = new Map<string, PortPoint>();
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
