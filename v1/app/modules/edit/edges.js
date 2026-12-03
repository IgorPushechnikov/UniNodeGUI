import { svgEl } from '../../lib/dom.js';
import { edgePath } from '../scene/edges.js';
import { portSlots } from '../scene/geometry.js';
import { typesCompatible } from '@shared/validation/index.js';

/**
 * Связи: протяжка от порта к порту и проверки до записи.
 *
 * Правило уровня — на входной порт одна связь. Поэтому попытка прийти
 * вторым потоком не создаёт связь, а объясняет, что нужен узел объединения.
 */
export function createEdgeEditor({ surface, world, store, viewport, commands, overlays }) {
  let link = null;

  function worldPoint(event) {
    const rect = surface.getBoundingClientRect();
    const camera = viewport.getCamera();
    return {
      x: (event.clientX - rect.left - camera.x) / camera.k,
      y: (event.clientY - rect.top - camera.y) / camera.k
    };
  }

  function slotOf(nodeId, portId) {
    const node = store.get().nodes.find((item) => item.id === nodeId);
    const slot = node ? portSlots(node).find((item) => item.port.id === portId) : null;
    if (!slot) return null;
    return { x: node.position.x + slot.x, y: node.position.y + slot.y, type: slot.port.type, name: slot.port.name };
  }

  function portAt(x, y) {
    const element = document.elementFromPoint(x, y);
    const port = element?.closest?.('.port');
    const group = port?.closest('.node');
    if (!port || !group) return null;
    return { node: group.dataset.id, port: port.dataset.port, side: port.dataset.side };
  }

  function cleanup() {
    if (!link) return;
    link.path.remove();
    if (surface.hasPointerCapture(link.pointerId)) surface.releasePointerCapture(link.pointerId);
    link = null;
    surface.classList.remove('linking');
  }

  surface.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const port = event.target.closest?.('.port');
    const group = port?.closest('.node');
    if (!port || !group) return;

    const from = { node: group.dataset.id, port: port.dataset.port, side: port.dataset.side };
    const point = slotOf(from.node, from.port);
    if (!point) return;

    const path = svgEl('path', { class: 'edge temp', d: edgePath(point, point) });
    world.append(path);
    link = { from, point, path, pointerId: event.pointerId };
    surface.setPointerCapture(event.pointerId);
    surface.classList.add('linking');
    event.preventDefault();
    event.stopPropagation();
  });

  surface.addEventListener('pointermove', (event) => {
    if (!link || link.pointerId !== event.pointerId) return;
    link.path.setAttribute('d', edgePath(link.point, worldPoint(event)));
  });

  function finish(event) {
    if (!link || link.pointerId !== event.pointerId) return;
    const start = link.from;
    cleanup();
    if (event.type === 'pointercancel') return;

    const target = portAt(event.clientX, event.clientY);
    if (!target) return;

    if (target.node === start.node) {
      overlays.toast('Узел не соединяется сам с собой', 'warn');
      return;
    }
    if (target.side === start.side) {
      overlays.toast('Соединяют выход со входом, а не два порта одной стороны', 'warn');
      return;
    }

    const from = start.side === 'out' ? start : target;
    const to = start.side === 'out' ? target : start;
    const state = store.get();

    if (state.edges.some((edge) => edge.from.node === from.node && edge.from.port === from.port && edge.to.node === to.node && edge.to.port === to.port)) {
      overlays.toast('Такая связь уже есть', 'warn');
      return;
    }

    const busy = state.edges.find((edge) => edge.to.node === to.node && edge.to.port === to.port);
    if (busy) {
      overlays.toast('На вход приходит одна связь: сведите потоки узлом объединения', 'warn');
      return;
    }

    const fromSlot = slotOf(from.node, from.port);
    const toSlot = slotOf(to.node, to.port);
    if (fromSlot && toSlot && !typesCompatible(fromSlot.type, toSlot.type)) {
      overlays.toast(`Типы не сходятся: выход ${fromSlot.type} → вход ${toSlot.type}`, 'warn');
      return;
    }

    commands.addEdge({
      id: commands.nextEdgeId(),
      from: { node: from.node, port: from.port },
      to: { node: to.node, port: to.port }
    });
    overlays.toast('Связь добавлена');
  }

  surface.addEventListener('pointerup', finish);
  surface.addEventListener('pointercancel', finish);

  return { linking: () => Boolean(link) };
}
