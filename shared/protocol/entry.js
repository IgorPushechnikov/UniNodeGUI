function timestamp() {
  const now = new Date();
  const pad = (value, size = 2) => String(value).padStart(size, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}

/**
 * Журнал действий. Счётчик идентификаторов живёт внутри экземпляра,
 * а не в модуле: два окна не должны делить нумерацию.
 */
export function createProtocol() {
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
