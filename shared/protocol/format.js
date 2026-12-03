export const ARROWS = {
  request: '→',
  response: '←',
  event: '⚡',
  error: '✕'
};

/** Вид записи по её содержимому: запрос, ответ, событие или ошибка. */
export function kindOf(entry) {
  if (entry.error) return 'error';
  if (entry.result) return 'response';
  if (entry.method && entry.id) return 'request';
  return 'event';
}

/** Плоское представление записи для строки журнала. */
export function formatEntry(entry) {
  const kind = kindOf(entry);
  const payload = entry.error ?? entry.result ?? entry.params ?? {};
  return {
    kind,
    arrow: ARROWS[kind],
    time: entry.ts ?? '',
    method: entry.method ?? 'result',
    text: JSON.stringify(payload)
  };
}
