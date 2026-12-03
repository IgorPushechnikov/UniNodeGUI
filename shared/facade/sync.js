/**
 * Синхронизация объявленного контракта с фасадом уровня.
 *
 * Фасад — истина: он выведен из граничных узлов вложенного уровня.
 * Но идентификаторы портов менять нельзя: на них ссылаются связи родителя.
 * Поэтому порт, совпавший по id или по паре «имя + тип», сохраняет свой id.
 */
export function syncContract(declared, derived) {
  const stats = { kept: 0, added: 0, removed: 0 };

  function pick(side) {
    const used = new Set();
    const ports = [];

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
