import { SIDES } from './ports.js';

/** Смена типа: сужение ломает связи, расширение до any — только предупреждение. */
function classifyTypeChange(declaredType, derivedType) {
  if (declaredType === derivedType) return null;
  if (declaredType === 'any') return 'narrowed';
  if (derivedType === 'any') return 'widened';
  return 'retyped';
}

const SEVERITY = {
  added: 'stale',
  renamed: 'stale',
  widened: 'stale',
  removed: 'broken',
  narrowed: 'broken',
  retyped: 'broken'
};

/**
 * Расхождение объявленного контракта группы с тем, что выведено из уровня.
 * `declared` — контракт группового узла, `derived` — порты граничных узлов.
 */
export function diffContract(declared, derived) {
  const entries = [];
  for (const side of SIDES) {
    const declaredPorts = new Map((declared?.[side] ?? []).map((port) => [port.id, port]));
    const derivedPorts = new Map((derived?.[side] ?? []).map((port) => [port.id, port]));

    for (const [id, port] of derivedPorts) {
      const before = declaredPorts.get(id);
      if (!before) {
        entries.push({ side, id, kind: 'added', name: port.name, type: port.type });
        continue;
      }
      if (before.name !== port.name) {
        entries.push({ side, id, kind: 'renamed', name: port.name, was: before.name });
      }
      const change = classifyTypeChange(before.type, port.type);
      if (change) {
        entries.push({ side, id, kind: change, name: port.name, was: before.type, type: port.type });
      }
    }

    for (const [id, port] of declaredPorts) {
      if (derivedPorts.has(id)) continue;
      entries.push({ side, id, kind: 'removed', name: port.name, type: port.type });
    }
  }

  let severity = 'ok';
  for (const entry of entries) {
    if (SEVERITY[entry.kind] === 'broken') {
      severity = 'broken';
      break;
    }
    severity = 'stale';
  }
  return { entries, severity };
}
