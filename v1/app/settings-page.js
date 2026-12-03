import { applyPreferences, DEFAULT_PREFERENCES, loadPreferences, savePreferences } from './shell/preferences.js';

const preferences = loadPreferences();

const fields = {
  grid: document.getElementById('pref-grid'),
  minimap: document.getElementById('pref-minimap'),
  hints: document.getElementById('pref-hints'),
  protocol: document.getElementById('pref-protocol'),
  railWidth: document.getElementById('pref-rail'),
  inspectorWidth: document.getElementById('pref-inspector'),
  protocolHeight: document.getElementById('pref-protocol-h')
};

function fill() {
  fields.grid.checked = preferences.grid;
  fields.minimap.checked = preferences.minimap;
  fields.hints.checked = preferences.hints;
  fields.protocol.checked = preferences.protocol;
  fields.railWidth.value = preferences.railWidth;
  fields.inspectorWidth.value = preferences.inspectorWidth;
  fields.protocolHeight.value = preferences.protocolHeight;
}

function read() {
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

function commit() {
  const next = read();
  savePreferences(next);
  applyPreferences(next);
}

for (const field of Object.values(fields)) field.addEventListener('input', commit);

document.getElementById('reset').addEventListener('click', () => {
  savePreferences(DEFAULT_PREFERENCES);
  location.reload();
});

document.getElementById('close').addEventListener('click', () => {
  if (window.opener && !window.opener.closed) window.close();
  else location.href = 'index.html';
});

fill();
document.body.dataset.ready = '1';
