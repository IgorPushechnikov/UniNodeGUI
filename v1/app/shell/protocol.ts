import { htmlEl } from '../lib/dom.ts';
import { formatEntry } from '@shared/protocol/index';
import type { ProtocolEntry } from '@shared/protocol/index';

const LINE_CLASS: Record<string, string> = {
  request: 'req',
  response: 'res',
  event: 'evt',
  error: 'err'
};

export interface ProtocolViewOptions {
  root: HTMLElement;
  body: HTMLElement;
  copyBtn: HTMLButtonElement;
  clearBtn: HTMLButtonElement;
  collapseBtn: HTMLButtonElement;
}

export interface ProtocolView {
  log(entry: ProtocolEntry): void;
}

/** Нижняя панель журнала: строки json-rpc, копирование, очистка, свёртка. */
export function createProtocolView({ root, body, copyBtn, clearBtn, collapseBtn }: ProtocolViewOptions): ProtocolView {
  const entries: ProtocolEntry[] = [];

  function append(entry: ProtocolEntry): void {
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
    while (body.children.length > 400) body.firstElementChild?.remove();
  }

  function log(entry: ProtocolEntry): void {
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
