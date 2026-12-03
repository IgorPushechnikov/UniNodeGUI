/** Настройки вида: хранятся в localStorage, применяются к документу. */
const KEY = 'uninode.settings.v1';

export const DEFAULT_PREFERENCES = {
  grid: true,
  minimap: true,
  hints: true,
  protocol: true,
  railWidth: 262,
  inspectorWidth: 330,
  protocolHeight: 132
};

export function loadPreferences() {
  try {
    const raw = localStorage.getItem(KEY);
    return { ...DEFAULT_PREFERENCES, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(preferences) {
  try {
    localStorage.setItem(KEY, JSON.stringify(preferences));
  } catch {
    // приватный режим — настройки живут до перезагрузки
  }
}

export function applyPreferences(preferences) {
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
