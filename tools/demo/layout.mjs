import { makeNode, makePort } from './ports.mjs';

/**
 * Раскладка слоями и прокладка связей для демонстрационных уровней.
 *
 * Правило связей: на входной порт приходит ровно одна связь.
 * Если в последнем столбце несколько источников, они сводятся
 * узлом объединения (merge), как Merge в Fusion.
 */

const COLUMN_STEP = 320;
const ROW_STEP = 180;
const START_X = 360;

/** Пресеты, которые производят поток и могут стоять у выхода уровня. */
const SINK_PRESETS = new Set(['op', 'lua', 'ai', 'group', 'merge']);

export function layout(nodes) {
  const workers = nodes.filter((node) => node.preset !== 'boundary');
  const columns = Math.max(2, Math.ceil(Math.sqrt(workers.length)));
  const buckets = Array.from({ length: columns }, () => []);

  workers.forEach((node, index) => buckets[index % columns].push(node));
  buckets.forEach((bucket, columnIndex) => {
    bucket.forEach((node, rowIndex) => {
      node.position = {
        x: START_X + columnIndex * COLUMN_STEP,
        y: Math.round((rowIndex - (bucket.length - 1) / 2) * ROW_STEP)
      };
    });
  });

  const inNode = nodes.find((node) => node.boundary === 'in');
  const outNode = nodes.find((node) => node.boundary === 'out');
  if (inNode) inNode.position = { x: 0, y: 0 };
  if (outNode) outNode.position = { x: START_X + columns * COLUMN_STEP, y: 0 };

  return buckets;
}

function sinksOf(bucket) {
  return (bucket ?? []).filter((node) => SINK_PRESETS.has(node.preset) && node.contract.out.length > 0);
}

/** Совместимость типов: any подходит всем, остальные — только сами себе. */
function compatible(a, b) {
  return a === 'any' || b === 'any' || a === b;
}

/**
 * Свободный вход узла подходящего типа. Тип важен: документ нельзя
 * подать на числовой параметр, иначе связь врёт о данных.
 */
function pickInlet(node, type, takenIn) {
  const free = node.contract.in.filter((port) => !takenIn.has(`${node.id}::${port.id}`));
  return free.find((port) => compatible(port.type, type)) ?? free[0] ?? null;
}

/**
 * Узел объединения: ставится между последним столбцом и выходом уровня.
 * Возвращает созданный узел или null, если источников меньше двух.
 */
export function ensureMerge(nodes, buckets, levelId) {
  const outNode = nodes.find((node) => node.boundary === 'out');
  const sources = sinksOf(buckets[buckets.length - 1]);
  if (!outNode || sources.length < 2) return null;

  const id = `${levelId}-m1`;
  const merge = makeNode(id, 'Объединение', 'merge');
  merge.contract.in = sources.map((node, index) =>
    makePort(id, 'i', index + 1, node.title, node.contract.out[0].type)
  );
  merge.contract.out = [makePort(id, 'o', 1, 'поток', 'any')];
  merge.view = { icon: '⋈', color: 'merge' };
  merge.position = {
    x: outNode.position.x,
    y: Math.round(sources.reduce((sum, node) => sum + node.position.y, 0) / sources.length)
  };

  outNode.position.x += COLUMN_STEP;
  nodes.push(merge);
  return merge;
}

export function wire(levelId, nodes, buckets, merge = null) {
  const edges = [];
  const takenIn = new Set();
  let sequence = 0;

  const add = (fromNode, fromPort, toNode, toPort) => {
    edges.push({
      id: `e-${levelId}-${++sequence}`,
      from: { node: fromNode, port: fromPort },
      to: { node: toNode, port: toPort }
    });
    takenIn.add(`${toNode}::${toPort}`);
  };

  const inNode = nodes.find((node) => node.boundary === 'in');
  const outNode = nodes.find((node) => node.boundary === 'out');
  const first = buckets[0] ?? [];
  const last = buckets[buckets.length - 1] ?? [];

  if (inNode && inNode.contract.out.length > 0) {
    first.forEach((node, index) => {
      const port = inNode.contract.out[index % inNode.contract.out.length];
      const inlet = pickInlet(node, port.type, takenIn);
      if (inlet) add(inNode.id, port.id, node.id, inlet.id);
    });
  }

  for (let column = 0; column < buckets.length - 1; column += 1) {
    const sources = buckets[column];
    buckets[column + 1].forEach((target, index) => {
      const source = sources[index % sources.length];
      if (!source) return;
      if (source.contract.out.length === 0) return;
      const inlet = pickInlet(target, source.contract.out[0].type, takenIn);
      if (!inlet) return;
      add(source.id, source.contract.out[0].id, target.id, inlet.id);
    });
  }

  if (outNode && outNode.contract.in.length > 0) {
    if (merge) {
      sinksOf(last).forEach((node, index) => {
        add(node.id, node.contract.out[0].id, merge.id, merge.contract.in[index].id);
      });
      add(merge.id, merge.contract.out[0].id, outNode.id, outNode.contract.in[0].id);
    } else {
      const [only] = sinksOf(last);
      if (only) add(only.id, only.contract.out[0].id, outNode.id, outNode.contract.in[0].id);
    }
  }

  // Константы — источники параметров: подаём их на свободный вход подходящего типа.
  for (const node of nodes) {
    if (node.preset !== 'const' || node.contract.out.length === 0) continue;
    const type = node.contract.out[0].type;
    const target = nodes.find((candidate) => {
      if (!SINK_PRESETS.has(candidate.preset)) return false;
      return candidate.contract.in.some((port) => compatible(port.type, type) && !takenIn.has(`${candidate.id}::${port.id}`));
    });
    if (!target) continue;
    const inlet = pickInlet(target, type, takenIn);
    if (inlet) add(node.id, node.contract.out[0].id, target.id, inlet.id);
  }

  return edges;
}
