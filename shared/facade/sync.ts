import type { Contract, Port } from '../types/domain.ts';
import type { Side } from './ports.ts';

/**
 * Синхронизация объявленного контракта с фасадом уровня.
 *
 * Фасад — истина: он выведен из граничных узлов вложенного уровня.
 * Но идентификаторы портов менять нельзя: на них ссылаются связи родителя.
 * Поэтому порт, совпавший по id или по паре «имя + тип», сохраняет свой id.
 */
export function syncContract(declared: Contract, derived: Contract): {
  contract: Contract;
  kept: number;
  added: number;
  removed: number;
} {
  const stats = { kept: 0, added: 0, removed: 0 };

  function pick(side: Side): Port[] {
    const used = new Set<string>();
    const ports: Port[] = [];

    for (const port of derived[side]) {
      const byId = declared[side].find((item) => item.id === port.id);
      const byName =
        !byId && declared[side].find((item) => item.name === port.name && item.type === port.type && !used.has(item.id));
      const match = byId ?? byName ?? null;

      if (match) {
        used.add(match.id);
        ports.push({ ...port, id: match.id });
        stats.kept += 1;
      } else {
        ports.push({ ...port });
        stats.added += 1;
      }
    }

    stats.removed += declared[side].length - used.size;
    return ports;
  }

  return { contract: { in: pick('in'), out: pick('out') }, ...stats };
}
