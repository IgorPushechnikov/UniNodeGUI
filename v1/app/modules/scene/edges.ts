import { svgEl } from '../../lib/dom.ts';
import { portKey } from './geometry.ts';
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

/** Связь и широкая невидимая полоса для попадания мышью. */
export function createEdgeView(
  edge: Edge,
  ports: Map<string, PortPoint>,
  nodesById: Map<string, Node>
): SVGElement | null {
  const from = ports.get(portKey(edge.from.node, edge.from.port));
  const to = ports.get(portKey(edge.to.node, edge.to.port));
  if (!from || !to) return null;

  const source = nodesById.get(edge.from.node);
  const color = source?.view?.color || source?.preset || 'any';
  const path = edgePath(from, to);
  const group = svgEl('g', {
    class: 'edgeg',
    'data-id': edge.id,
    'data-from': edge.from.node,
    'data-to': edge.to.node
  });

  group.append(svgEl('path', { class: `edge t-${color}`, d: path }), svgEl('path', { class: 'ehit', d: path }));
  return group;
}
