/** Настройки вида: значения живут в settings.json (boot/settings.ts), здесь —
 *  форма, значения по умолчанию и применение к документу. */

export interface Preferences {
  grid: boolean;
  minimap: boolean;
  hints: boolean;
  protocol: boolean;
  railWidth: number;
  inspectorWidth: number;
  protocolHeight: number;
}

export const DEFAULT_PREFERENCES: Preferences = {
  grid: true,
  minimap: true,
  hints: true,
  protocol: true,
  railWidth: 262,
  inspectorWidth: 330,
  protocolHeight: 132
};

export function applyPreferences(preferences: Preferences): void {
  const root = document.documentElement;
  root.style.setProperty('--rail-w', `${preferences.railWidth}px`);
  root.style.setProperty('--inspector-w', `${preferences.inspectorWidth}px`);
  root.style.setProperty('--protocol-h', `${preferences.protocolHeight ?? DEFAULT_PREFERENCES.protocolHeight}px`);

  const grid = document.getElementById('grid-rect');
  if (grid) grid.style.display = preferences.grid ? '' : 'none';
  document.getElementById('minimap')?.classList.toggle('hidden', !preferences.minimap);
  document.getElementById('hint')?.classList.toggle('hidden', !preferences.hints);
  document.getElementById('protocol')?.classList.toggle('collapsed', !preferences.protocol);
}
