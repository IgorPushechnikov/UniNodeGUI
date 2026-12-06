import { clamp } from '../../lib/dom.ts';
import { fitCamera } from '../layout/bounds.ts';
import type { Store } from '../../state.ts';
import type { AppState } from '../../state.ts';
import type { Camera, Node } from '@shared/types/domain.ts';

export interface ViewportRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Viewport {
  fit(nodes: Node[], padding?: number): void;
  zoomBy(factor: number): void;
  centerOn(x: number, y: number): void;
  viewRect(): ViewportRect;
  getCamera(): Camera;
}

export interface ViewportOptions {
  surface: SVGSVGElement;
  world: SVGGElement;
  store: Store<AppState>;
  onBackgroundClick?: () => void;
}

/**
 * Камера сцены: перетаскивание, зум колесом, вписывание уровня.
 * Камера — единственный источник истины для преобразования мира.
 */
export function createViewport({ surface, world, store, onBackgroundClick }: ViewportOptions): Viewport {
  let camera: Camera = { ...store.get().camera };
  let size = { w: 1, h: 1 };
  let pan: { id: number; x: number; y: number; cx: number; cy: number; moved: number } | null = null;

  function measure(): void {
    size = { w: surface.clientWidth || 1, h: surface.clientHeight || 1 };
  }

  function apply(): void {
    world.setAttribute('transform', `translate(${camera.x} ${camera.y}) scale(${camera.k})`);
    store.set({ camera: { ...camera } });
  }

  function set(next: Camera): void {
    camera = { ...next };
    apply();
  }

  function fit(nodes: Node[], padding = 84): void {
    measure();
    set(fitCamera(nodes, size, padding));
  }

  function zoomAt(x: number, y: number, factor: number): void {
    const k = clamp(camera.k * factor, 0.12, 3);
    const wx = (x - camera.x) / camera.k;
    const wy = (y - camera.y) / camera.k;
    camera = { k, x: x - wx * k, y: y - wy * k };
    apply();
  }

  function zoomBy(factor: number): void {
    measure();
    zoomAt(size.w / 2, size.h / 2, factor);
  }

  function centerOn(x: number, y: number): void {
    measure();
    camera = { ...camera, x: size.w / 2 - x * camera.k, y: size.h / 2 - y * camera.k };
    apply();
  }

  function viewRect(): ViewportRect {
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
    if (event.button === 0 && event.target instanceof Element && event.target.closest('.node')) return;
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

  function endPan(event: PointerEvent): void {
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
