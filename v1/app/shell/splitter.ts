import { clamp } from '../lib/dom.ts';
import { patchPreferences } from '../boot/settings.ts';
import type { Preferences } from './preferences.ts';

/**
 * Перетаскивание границ панелей.
 *
 * Ширина каталога и инспектора живёт в CSS-переменных `--rail-w` и
 * `--inspector-w`, высота протокола — в `--protocol-h`. Пока тянут, меняется
 * только переменная: раскладка пересчитывается браузером, запись в
 * settings.json уходит один раз на отпускании.
 *
 * Границы абсолютные и лежат поверх рабочей области, поэтому не занимают
 * колонку сетки и не мешают сцене. На узком экране они скрыты стилями.
 */
const LIMITS = {
  rail: [180, 520],
  inspector: [220, 640],
  protocol: [60, 640]
} as const;

interface BindOptions {
  handle: HTMLElement | null;
  axis: 'x' | 'y';
  direction: 1 | -1;
  reset: number;
  size: () => number;
  write: (value: number) => void;
  limits: () => readonly [number, number];
  save: (value: number) => Partial<Preferences>;
}

function bind({ handle, axis, direction, reset, size, write, limits, save }: BindOptions): void {
  if (!handle) return;
  const gutter = handle;
  let drag: { start: number; size: number; value: number } | null = null;

  function persist(value: number): void {
    patchPreferences(save(value));
  }

  function move(event: PointerEvent): void {
    if (!drag) return;
    const current = axis === 'x' ? event.clientX : event.clientY;
    const delta = (current - drag.start) * direction;
    const [min, max] = limits();
    // Размер запоминаем здесь же: раскладка обновится к следующему кадру,
    // и читать его из DOM в момент отпускания рано.
    drag.value = clamp(drag.size + delta, min, max);
    write(drag.value);
  }

  function stop(): void {
    if (!drag) return;
    const value = drag.value ?? drag.size;
    gutter.classList.remove('on');
    document.body.classList.remove('resizing');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
    drag = null;
    persist(value);
  }

  gutter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = size();
    drag = { start: axis === 'x' ? event.clientX : event.clientY, size: start, value: start };
    gutter.classList.add('on');
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  });

  // Двойной щелчок возвращает панель к ширине по умолчанию.
  gutter.addEventListener('dblclick', () => {
    const [min, max] = limits();
    const value = clamp(reset, min, max);
    write(value);
    persist(value);
  });
}

export function createResizers(): void {
  const root = document.documentElement;
  const rail = document.getElementById('rail');
  const inspector = document.getElementById('inspector');
  const protocol = document.getElementById('protocol');

  bind({
    handle: document.getElementById('gutter-rail'),
    axis: 'x',
    direction: 1,
    reset: 262,
    size: () => rail?.getBoundingClientRect().width ?? 0,
    write: (value) => root.style.setProperty('--rail-w', `${Math.round(value)}px`),
    limits: () => LIMITS.rail,
    save: (value) => ({ railWidth: Math.round(value) })
  });

  bind({
    handle: document.getElementById('gutter-inspector'),
    axis: 'x',
    direction: -1,
    reset: 330,
    size: () => inspector?.getBoundingClientRect().width ?? 0,
    write: (value) => root.style.setProperty('--inspector-w', `${Math.round(value)}px`),
    limits: () => LIMITS.inspector,
    save: (value) => ({ inspectorWidth: Math.round(value) })
  });

  bind({
    handle: document.getElementById('gutter-protocol'),
    axis: 'y',
    direction: -1,
    reset: 132,
    size: () => protocol?.getBoundingClientRect().height ?? 0,
    write: (value) => root.style.setProperty('--protocol-h', `${Math.round(value)}px`),
    limits: () => [LIMITS.protocol[0], Math.min(LIMITS.protocol[1], Math.round(window.innerHeight * 0.7))],
    save: (value) => ({ protocolHeight: Math.round(value) })
  });
}
