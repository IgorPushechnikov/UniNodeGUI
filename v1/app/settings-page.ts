import { DEFAULT_PREFERENCES } from './shell/preferences.ts';
import type { Preferences } from './shell/preferences.ts';
import { getSettings, loadSettings, patchPreferences } from './boot/settings.ts';

interface SettingFields {
  grid: HTMLInputElement;
  minimap: HTMLInputElement;
  hints: HTMLInputElement;
  protocol: HTMLInputElement;
  railWidth: HTMLInputElement;
  inspectorWidth: HTMLInputElement;
  protocolHeight: HTMLInputElement;
}

/** DOM-граница: идентификаторы полей заданы в settings.html. */
const fields: SettingFields = {
  grid: document.getElementById('pref-grid') as HTMLInputElement,
  minimap: document.getElementById('pref-minimap') as HTMLInputElement,
  hints: document.getElementById('pref-hints') as HTMLInputElement,
  protocol: document.getElementById('pref-protocol') as HTMLInputElement,
  railWidth: document.getElementById('pref-rail') as HTMLInputElement,
  inspectorWidth: document.getElementById('pref-inspector') as HTMLInputElement,
  protocolHeight: document.getElementById('pref-protocol-h') as HTMLInputElement
};

function fill(): void {
  const preferences = getSettings().preferences;
  fields.grid.checked = preferences.grid;
  fields.minimap.checked = preferences.minimap;
  fields.hints.checked = preferences.hints;
  fields.protocol.checked = preferences.protocol;
  fields.railWidth.value = String(preferences.railWidth);
  fields.inspectorWidth.value = String(preferences.inspectorWidth);
  fields.protocolHeight.value = String(preferences.protocolHeight);
}

function read(): Preferences {
  return {
    grid: fields.grid.checked,
    minimap: fields.minimap.checked,
    hints: fields.hints.checked,
    protocol: fields.protocol.checked,
    railWidth: Number(fields.railWidth.value) || DEFAULT_PREFERENCES.railWidth,
    inspectorWidth: Number(fields.inspectorWidth.value) || DEFAULT_PREFERENCES.inspectorWidth,
    protocolHeight: Number(fields.protocolHeight.value) || DEFAULT_PREFERENCES.protocolHeight
  };
}

function commit(): void {
  patchPreferences(read());
}

for (const field of Object.values(fields)) field.addEventListener('input', commit);

document.getElementById('reset')?.addEventListener('click', () => {
  patchPreferences(DEFAULT_PREFERENCES);
  location.reload();
});

document.getElementById('close')?.addEventListener('click', () => {
  if (window.opener && !window.opener.closed) window.close();
  else location.href = 'index.html';
});

void (async () => {
  await loadSettings();
  fill();
  document.body.dataset.ready = '1';
})();
