import type { ProtocolEntry } from './entry.ts';

export type ProtocolKind = 'request' | 'response' | 'event' | 'error';

export const ARROWS: Record<ProtocolKind, string> = {
  request: '→',
  response: '←',
  event: '⚡',
  error: '✕'
};

/** Вид записи по её содержимому: запрос, ответ, событие или ошибка. */
export function kindOf(entry: ProtocolEntry): ProtocolKind {
  if (entry.error) return 'error';
  if (entry.result) return 'response';
  if (entry.method && entry.id) return 'request';
  return 'event';
}

export interface FormattedEntry {
  kind: ProtocolKind;
  arrow: string;
  time: string;
  method: string;
  text: string;
}

/** Плоское представление записи для строки журнала. */
export function formatEntry(entry: ProtocolEntry): FormattedEntry {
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
