/**
 * История правок: две стопки и ничего больше.
 *
 * Записи создаёт commands.js — здесь только порядок. Отмена и повтор
 * асинхронны, потому что запись в файлы идёт очередью, но человеку
 * об этом знать не нужно: интерфейс откатывается сразу.
 */
export function createHistory({ limit = 100, onChange } = {}) {
  const undoStack = [];
  const redoStack = [];

  const state = () => ({
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    undoLabel: undoStack.at(-1)?.label ?? null,
    redoLabel: redoStack.at(-1)?.label ?? null,
    depth: undoStack.length
  });

  function notify() {
    onChange?.(state());
  }

  return {
    /** Новая правка обнуляет повтор: ветка истории одна. */
    push(entry) {
      undoStack.push(entry);
      if (undoStack.length > limit) undoStack.shift();
      redoStack.length = 0;
      notify();
      return entry;
    },

    async undo() {
      const entry = undoStack.pop();
      if (!entry) return null;
      await entry.undo();
      redoStack.push(entry);
      notify();
      return entry.label;
    },

    async redo() {
      const entry = redoStack.pop();
      if (!entry) return null;
      await entry.redo();
      undoStack.push(entry);
      notify();
      return entry.label;
    },

    clear() {
      undoStack.length = 0;
      redoStack.length = 0;
      notify();
    },

    state
  };
}
