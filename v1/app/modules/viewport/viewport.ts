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
  /** Рамка выделения: прямоугольник в координатах сцены. */
  marqueeEl?: SVGRectElement | null;
  /** Итог рамки: прямоугольник в мировых координатах и признак добавления к выделению. */
  onMarquee?: (rect: ViewportRect, additive: boolean) => void;
}

/**
 * Камера сцены: перетаскивание, зум колесом, вписывание уровня.
 * Камера — единственный источник истины для преобразования мира.
 */
export function createViewport({ surface, world, store, onBackgroundClick, marqueeEl, onMarquee }: ViewportOptions): Viewport {
  let camera: Camera = { ...store.get().camera };
  let size = { w: 1, h: 1 };
  let pan: { id: number; x: number; y: number; cx: number; cy: number } | null = null;
  let press: {
    id: number;
    x: number;
    y: number;
    background: boolean;
    additive: boolean;
    marquee: boolean;
  } | null = null;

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

  function hideMarquee(): void {
    marqueeEl?.setAttribute('display', 'none');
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
    if (event.button === 0) {
      const target = event.target instanceof Element ? event.target : null;
      press = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        background: !target?.closest('.node, .edgeg'),
        additive: event.shiftKey || event.ctrlKey || event.metaKey,
        marquee: false
      };
      return;
    }
    if (event.button !== 1) return;
    // Полотно двигает только средняя кнопка (зажатое колёсико), не левая.
    event.preventDefault();
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, cx: camera.x, cy: camera.y };
    surface.setPointerCapture(event.pointerId);
    surface.classList.add('panning');
  });

  surface.addEventListener('pointermove', (event) => {
    if (pan && pan.id === event.pointerId) {
      const dx = event.clientX - pan.x;
      const dy = event.clientY - pan.y;
      camera = { ...camera, x: pan.cx + dx, y: pan.cy + dy };
      apply();
      return;
    }
    if (!press || press.id !== event.pointerId || !press.background || !onMarquee) return;
    if (!press.marquee) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4) return;
      press.marquee = true;
      surface.setPointerCapture(event.pointerId);
    }
    if (!marqueeEl) return;
    // Рамка живёт в координатах сцены (SVG без viewBox): единица равна пикселю.
    const rect = surface.getBoundingClientRect();
    const x1 = Math.min(press.x, event.clientX) - rect.left;
    const y1 = Math.min(press.y, event.clientY) - rect.top;
    marqueeEl.setAttribute('x', String(x1));
    marqueeEl.setAttribute('y', String(y1));
    marqueeEl.setAttribute('width', String(Math.abs(event.clientX - press.x)));
    marqueeEl.setAttribute('height', String(Math.abs(event.clientY - press.y)));
    marqueeEl.removeAttribute('display');
  });

  function endPan(event: PointerEvent): void {
    if (!pan || pan.id !== event.pointerId) return;
    pan = null;
    surface.classList.remove('panning');
    if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
  }

  function endPress(event: PointerEvent): void {
    if (!press || press.id !== event.pointerId) return;
    const current = press;
    press = null;
    if (current.marquee) {
      hideMarquee();
      if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
      if (event.type !== 'pointerup') return;
      const rect = surface.getBoundingClientRect();
      const x1 = Math.min(current.x, event.clientX) - rect.left;
      const y1 = Math.min(current.y, event.clientY) - rect.top;
      const x2 = Math.max(current.x, event.clientX) - rect.left;
      const y2 = Math.max(current.y, event.clientY) - rect.top;
      onMarquee?.(
        {
          x: (x1 - camera.x) / camera.k,
          y: (y1 - camera.y) / camera.k,
          w: (x2 - x1) / camera.k,
          h: (y2 - y1) / camera.k
        },
        current.additive
      );
      return;
    }
    if (event.type !== 'pointerup' || !current.background) return;
    if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 4) onBackgroundClick?.();
  }

  surface.addEventListener('pointerup', endPan);
  surface.addEventListener('pointercancel', endPan);
  surface.addEventListener('pointerup', endPress);
  surface.addEventListener('pointercancel', endPress);
  surface.addEventListener('auxclick', (event) => {
    if (event.button === 1) event.preventDefault();
  });

  const observer = new ResizeObserver(measure);
  observer.observe(surface);
  measure();

  return { fit, zoomBy, centerOn, viewRect, getCamera: () => ({ ...camera }) };
}
