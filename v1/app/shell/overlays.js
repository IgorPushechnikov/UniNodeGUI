import { clear, htmlEl } from '../lib/dom.js';

/** Контекстное меню и всплывающие сообщения. */
export function createOverlays({ ctx, toasts }) {
  let open = false;

  function closeMenu() {
    ctx.classList.remove('open');
    clear(ctx);
    open = false;
  }

  function menu(items, x, y) {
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

  function toast(message, kind = 'ok') {
    const node = htmlEl('div', { class: `toast ${kind}` }, htmlEl('span', { class: 'ti' }), htmlEl('span', {}, message));
    toasts.append(node);
    setTimeout(() => {
      node.classList.add('out');
      setTimeout(() => node.remove(), 220);
    }, 3200);
  }

  document.addEventListener('pointerdown', (event) => {
    if (open && !ctx.contains(event.target)) closeMenu();
  });
  window.addEventListener('blur', closeMenu);

  return { menu, toast, closeMenu };
}
