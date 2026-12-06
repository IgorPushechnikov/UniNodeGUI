import { clear, htmlEl } from '../lib/dom.ts';

export interface MenuItem {
  label?: string;
  title?: string;
  hint?: string;
  disabled?: boolean;
  action?: () => void;
}

export interface OverlaysOptions {
  ctx: HTMLElement;
  toasts: HTMLElement;
}

export interface Overlays {
  menu(items: (MenuItem | '-')[], x: number, y: number): void;
  toast(message: string, kind?: string): void;
  closeMenu(): void;
}

/** Контекстное меню и всплывающие сообщения. */
export function createOverlays({ ctx, toasts }: OverlaysOptions): Overlays {
  let open = false;

  function closeMenu(): void {
    ctx.classList.remove('open');
    clear(ctx);
    open = false;
  }

  function menu(items: (MenuItem | '-')[], x: number, y: number): void {
    clear(ctx);
    for (const item of items) {
      if (item === '-') {
        ctx.append(htmlEl('hr'));
        continue;
      }
      if (item.title) {
        ctx.append(htmlEl('div', { class: 'ct' }, item.title));
        continue;
      }
      const button = htmlEl(
        'button',
        { type: 'button', disabled: item.disabled },
        htmlEl('span', {}, item.label),
        item.hint ? htmlEl('span', { class: 'kbd' }, item.hint) : null
      );
      button.addEventListener('click', () => {
        closeMenu();
        item.action?.();
      });
      ctx.append(button);
    }

    ctx.classList.add('open');
    const rect = ctx.getBoundingClientRect();
    ctx.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    ctx.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
    open = true;
  }

  function toast(message: string, kind = 'ok'): void {
    const node = htmlEl('div', { class: `toast ${kind}` }, htmlEl('span', { class: 'ti' }), htmlEl('span', {}, message));
    toasts.append(node);
    setTimeout(() => {
      node.classList.add('out');
      setTimeout(() => node.remove(), 220);
    }, 3200);
  }

  document.addEventListener('pointerdown', (event) => {
    if (open && event.target instanceof Node && !ctx.contains(event.target)) closeMenu();
  });
  window.addEventListener('blur', closeMenu);

  return { menu, toast, closeMenu };
}
