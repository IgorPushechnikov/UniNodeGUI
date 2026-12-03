/** Стороны контракта. Порядок важен для стабильного вывода. */
export const SIDES = ['in', 'out'];

function clonePort(port) {
  return { id: port.id, name: port.name, type: port.type };
}

/** Граничный узел уровня: 'in' отдаёт данные внутрь, 'out' принимает результат. */
export function findBoundary(nodes, side) {
  for (const node of nodes) {
    if (node.preset === 'boundary' && node.boundary === side) return node;
  }
  return null;
}

/**
 * Порты фасада уровня, выведенные из граничных узлов.
 * Вход фасада — это выходы узла «вход»; выход фасада — входы узла «выход».
 */
export function derivePorts(nodes) {
  const inNode = findBoundary(nodes, 'in');
  const outNode = findBoundary(nodes, 'out');
  return {
    in: inNode ? inNode.contract.out.map(clonePort) : [],
    out: outNode ? outNode.contract.in.map(clonePort) : []
  };
}
