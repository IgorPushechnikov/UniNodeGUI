import { nodeBox } from '../scene/geometry.ts';
import type { Camera, Node } from '@shared/types/domain.ts';

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ViewportSize {
  w: number;
  h: number;
}

/** Габариты набора узлов в мировых координатах. */
export function boundsOf(nodes: Node[]): Bounds {
  if (nodes.length === 0) return { x: 0, y: 0, w: 1, h: 1 };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const node of nodes) {
    const box = nodeBox(node);
    minX = Math.min(minX, node.position.x);
    minY = Math.min(minY, node.position.y);
    maxX = Math.max(maxX, node.position.x + box.w);
    maxY = Math.max(maxY, node.position.y + box.h);
  }

  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

/** Камера, при которой уровень целиком помещается в видимую область. */
export function fitCamera(nodes: Node[], viewport: ViewportSize, padding = 84): Camera {
  const box = boundsOf(nodes);
  const scale = Math.min((viewport.w - padding * 2) / box.w, (viewport.h - padding * 2) / box.h, 1.4);
  const k = Math.max(0.15, scale);
  return {
    k,
    x: viewport.w / 2 - (box.x + box.w / 2) * k,
    y: viewport.h / 2 - (box.y + box.h / 2) * k
  };
}
