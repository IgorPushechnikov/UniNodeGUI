import { svgEl } from '../../lib/dom.ts';
import { nodeBox, portKey } from './geometry.ts';
import type { PortPoint } from './geometry.ts';
import type { Edge, Node } from '@shared/types/domain.ts';

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface Point {
  x: number;
  y: number;
}

/** Кубическая кривая от выхода к входу. */
export function edgePath(from: Point, to: Point): string {
  const dx = Math.max(36, Math.abs(to.x - from.x) * 0.5);
  return `M ${round(from.x)} ${round(from.y)} C ${round(from.x + dx)} ${round(from.y)}, ${round(to.x - dx)} ${round(to.y)}, ${round(to.x)} ${round(to.y)}`;
}

/** Якорь на краю узла для связи без порта (kind='ref'): правая/левая середина. */
function nodeAnchor(node: Node, side: 'in' | 'out'): Point {
  const box = nodeBox(node);
  const { x, y } = node.position;
  return { x: side === 'out' ? x + box.w : x, y: y + box.h / 2 };
}

/** Связь и широкая невидимая полоса для попадания мышью. */
export function createEdgeView(
  edge: Edge,
  ports: Map<string, PortPoint>,
  nodesById: Map<string, Node>
): SVGElement | null {
  const source = nodesById.get(edge.from.node);
  const target = nodesById.get(edge.to.node);
  if (!source || !target) return null;

  const isRef = edge.kind === 'ref';
  const fromKey = portKey(edge.from.node, edge.from.port ?? '');
  const toKey = portKey(edge.to.node, edge.to.port ?? '');
  const from = !ports.has(fromKey) ? nodeAnchor(source, 'out') : ports.get(fromKey)!;
  const to = !ports.has(toKey) ? nodeAnchor(target, 'in') : ports.get(toKey)!;

  const color = source?.view?.color || source?.preset || 'any';
  const path = edgePath(from, to);
  const group = svgEl('g', {
    class: `edgeg${isRef ? ' ref' : ''}`,
    'data-id': edge.id,
    'data-from': edge.from.node,
    'data-to': edge.to.node
  });

  group.append(svgEl('path', { class: `edge t-${color}`, d: path }), svgEl('path', { class: 'ehit', d: path }));
  if (isRef && edge.label) {
    const midX = (from.x + to.x) / 2;
    const midY = (from.y + to.y) / 2 - 7;
    group.append(svgEl('text', { class: 'elabel', x: round(midX), y: round(midY), 'text-anchor': 'middle' }, edge.label));
  }
  return group;
}
