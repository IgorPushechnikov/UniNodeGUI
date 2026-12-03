/** Фабрики портов и узлов. Идентификаторы строятся из идентификатора узла. */

export function makePort(nodeId, side, index, name, type) {
  return { id: `${nodeId}-${side}${index}`, name, type };
}

export function makeNode(id, title, preset, portsIn = [], portsOut = []) {
  return {
    id,
    title,
    preset,
    contract: { in: portsIn, out: portsOut },
    params: [],
    content: {},
    behavior: { effect: 'pure', deterministic: true },
    view: {},
    childLevel: null,
    position: { x: 0, y: 0 }
  };
}

export function makeBoundary(id, side, ports) {
  const node = side === 'in'
    ? makeNode(id, 'Вход', 'boundary', [], ports)
    : makeNode(id, 'Выход', 'boundary', ports, []);
  node.boundary = side;
  node.behavior = { effect: 'pure', deterministic: true };
  node.view = { icon: side === 'in' ? '⇥' : '⇤' };
  return node;
}

/** Порты фасада уровня, выведенные из граничных узлов. */
export function portsOf(nodes) {
  const inNode = nodes.find((node) => node.boundary === 'in');
  const outNode = nodes.find((node) => node.boundary === 'out');
  return {
    in: inNode ? inNode.contract.out.map((port) => ({ ...port })) : [],
    out: outNode ? outNode.contract.in.map((port) => ({ ...port })) : []
  };
}
