import { htmlEl } from '../lib/dom.js';
import { formatEntry } from '@shared/protocol/index.js';

const LINE_CLASS = {
  request: 'req',
  response: 'res',
  event: 'evt',
  error: 'err'
};

/** Нижняя панель журнала: строки json-rpc, копирование, очистка, свёртка. */
export function createProtocolView({ root, body, copyBtn, clearBtn, collapseBtn }) {
  const entries = [];

  function append(entry) {
    const view = formatEntry(entry);
    const line = htmlEl(
      'div',
      { class: `pline ${LINE_CLASS[view.kind] ?? 'evt'}` },
      htmlEl('span', { class: 'pt' }, view.time),
      htmlEl('span', { class: 'pa' }, view.arrow),
      htmlEl('span', { class: 'pm' }, view.method),
      htmlEl('span', { class: 'pp' }, view.text)
    );
    body.append(line);
    body.scrollTop = body.scrollHeight;
    while (body.children.length > 400) body.firstElementChild.remove();
  }

  function log(entry) {
    entries.push(entry);
    append(entry);
  }

  copyBtn.addEventListener('click', async () => {
    const text = entries.map((entry) => JSON.stringify(entry)).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = 'Скопировано';
      setTimeout(() => {
        copyBtn.textContent = 'Копировать';
      }, 1200);
    } catch {
      copyBtn.textContent = 'Не вышло';
      setTimeout(() => {
        copyBtn.textContent = 'Копировать';
      }, 1200);
    }
  });

  clearBtn.addEventListener('click', () => {
    entries.length = 0;
    body.replaceChildren();
  });

  collapseBtn.addEventListener('click', () => {
    const collapsed = root.classList.toggle('collapsed');
    collapseBtn.textContent = collapsed ? '▸' : '▾';
  });

  return { log };
}
