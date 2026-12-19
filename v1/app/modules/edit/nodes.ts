import type { Store } from '../../state.ts';
import type { AppState } from '../../state.ts';
import type { Node, Position } from '@shared/types/domain.ts';
import type { Viewport } from '../viewport/viewport.ts';

/**
 * Перетаскивание узла по сцене.
 *
 * Пока тянем — двигаем только представление (одна строка transform),
 * запись в файл уходит один раз, на отпускании. Иначе каждое движение
 * мыши порождало бы правку и запись.
 */
export interface NodeDragOptions {
  surface: SVGSVGElement;
  store: Store<AppState>;
  viewport: Pick<Viewport, 'getCamera'>;
  commands: {
    updateNode(nodeId: string, patch: Partial<Node>, label?: string): Promise<unknown>;
  };
}

export interface NodeDrag {
  dragging(): boolean;
}

export function createNodeDrag({ surface, store, viewport, commands }: NodeDragOptions): NodeDrag {
  let drag: {
    id: string;
    group: Element;
    pointerId: number;
    start: Position;
    origin: Position;
    moved: number;
  } | null = null;

  function worldPoint(event: PointerEvent): Position {
    const rect = surface.getBoundingClientRect();
    const camera = viewport.getCamera();
    return {
      x: (event.clientX - rect.left - camera.x) / camera.k,
      y: (event.clientY - rect.top - camera.y) / camera.k
    };
  }

  surface.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.port')) return;
    const group = target?.closest('.node');
    if (!group) return;

    const node = store.get().nodes.find((item) => item.id === group.getAttribute('data-id'));
    if (!node) return;

    drag = {
      id: node.id,
      group,
      pointerId: event.pointerId,
      start: worldPoint(event),
      origin: { ...node.position },
      moved: 0
    };
  });

  surface.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = worldPoint(event);
    const dx = point.x - drag.start.x;
    const dy = point.y - drag.start.y;
    drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
    if (drag.moved < 3) return;
    // Захват указателя только после начала перетаскивания: иначе click и dblclick
    // приходят на сцену, а не на узел, и выделение с входом в уровень не работают.
    if (!surface.hasPointerCapture(event.pointerId)) surface.setPointerCapture(event.pointerId);
    drag.group.classList.add('dragging');
    drag.group.setAttribute('transform', `translate(${drag.origin.x + dx} ${drag.origin.y + dy})`);
  });

  function finish(event: PointerEvent): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const current = drag;
    drag = null;
    current.group.classList.remove('dragging');
    if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
    if (current.moved < 3) return;

    const point = worldPoint(event);
    const position = {
      x: Math.round(current.origin.x + point.x - current.start.x),
      y: Math.round(current.origin.y + point.y - current.start.y)
    };
    void commands.updateNode(current.id, { position }, 'перемещение узла');
  }

  surface.addEventListener('pointerup', finish);
  surface.addEventListener('pointercancel', finish);

  return { dragging: () => Boolean(drag) };
}
