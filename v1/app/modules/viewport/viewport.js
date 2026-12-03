import { clamp } from '../../lib/dom.js';
import { fitCamera } from '../layout/bounds.js';

/**
 * Камера сцены: перетаскивание, зум колесом, вписывание уровня.
 * Камера — единственный источник истины для преобразования мира.
 */
export function createViewport({ surface, world, store, onBackgroundClick }) {
  let camera = { ...store.get().camera };
  let size = { w: 1, h: 1 };
  let pan = null;

  function measure() {
    size = { w: surface.clientWidth || 1, h: surface.clientHeight || 1 };
  }

  function apply() {
    world.setAttribute('transform', `translate(${camera.x} ${camera.y}) scale(${camera.k})`);
    store.set({ camera: { ...camera } });
  }

  function set(next) {
    camera = { ...next };
    apply();
  }

  function fit(nodes, padding = 84) {
    measure();
    set(fitCamera(nodes, size, padding));
  }

  function zoomAt(x, y, factor) {
    const k = clamp(camera.k * factor, 0.12, 3);
    const wx = (x - camera.x) / camera.k;
    const wy = (y - camera.y) / camera.k;
    camera = { k, x: x - wx * k, y: y - wy * k };
    apply();
  }

  function zoomBy(factor) {
    measure();
    zoomAt(size.w / 2, size.h / 2, factor);
  }

  function centerOn(x, y) {
    measure();
    camera = { ...camera, x: size.w / 2 - x * camera.k, y: size.h / 2 - y * camera.k };
    apply();
  }

  function viewRect() {
    return {
      x: -camera.x / camera.k,
      y: -camera.y / camera.k,
      w: size.w / camera.k,
      h: size.h / camera.k
    };
  }

  surface.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const rect = surface.getBoundingClientRect();
      zoomAt(event.clientX - rect.left, event.clientY - rect.top, Math.exp(-event.deltaY * 0.0015));
    },
    { passive: false }
  );

  surface.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    if (event.button === 0 && event.target.closest?.('.node')) return;
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, cx: camera.x, cy: camera.y, moved: 0 };
    surface.setPointerCapture(event.pointerId);
    surface.classList.add('panning');
  });

  surface.addEventListener('pointermove', (event) => {
    if (!pan || pan.id !== event.pointerId) return;
    const dx = event.clientX - pan.x;
    const dy = event.clientY - pan.y;
    pan.moved = Math.max(pan.moved, Math.hypot(dx, dy));
    camera = { ...camera, x: pan.cx + dx, y: pan.cy + dy };
    apply();
  });

  function endPan(event) {
    if (!pan || pan.id !== event.pointerId) return;
    const moved = pan.moved;
    pan = null;
    surface.classList.remove('panning');
    if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
    if (moved < 4) onBackgroundClick?.();
  }

  surface.addEventListener('pointerup', endPan);
  surface.addEventListener('pointercancel', endPan);

  const observer = new ResizeObserver(measure);
  observer.observe(surface);
  measure();

  return { fit, zoomBy, centerOn, viewRect, getCamera: () => ({ ...camera }) };
}
