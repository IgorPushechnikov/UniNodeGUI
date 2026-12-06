/** Запись журнала: JSON-RPC 2.0 с меткой времени. */
export interface ProtocolEntry {
  jsonrpc: '2.0';
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
  ts: string;
}

export interface Protocol {
  request(method: string, params?: Record<string, unknown>): ProtocolEntry & { id: number };
  response(id: number, result?: Record<string, unknown>): ProtocolEntry;
  event(method: string, params?: Record<string, unknown>): ProtocolEntry;
  error(method: string, params: Record<string, unknown>, message: string): ProtocolEntry;
}

function timestamp(): string {
  const now = new Date();
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}

/**
 * Журнал действий. Счётчик идентификаторов живёт внутри экземпляра,
 * а не в модуле: два окна не должны делить нумерацию.
 */
export function createProtocol(): Protocol {
  let nextId = 0;
  return {
    request(method, params) {
      return { jsonrpc: '2.0', id: ++nextId, method, params: params ?? {}, ts: timestamp() };
    },
    response(id, result) {
      return { jsonrpc: '2.0', id, result: result ?? {}, ts: timestamp() };
    },
    event(method, params) {
      return { jsonrpc: '2.0', method, params: params ?? {}, ts: timestamp() };
    },
    error(method, params, message) {
      return { jsonrpc: '2.0', id: ++nextId, method, params: params ?? {}, error: { message }, ts: timestamp() };
    }
  };
}
