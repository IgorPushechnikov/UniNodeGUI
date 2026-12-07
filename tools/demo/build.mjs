import { DOMAINS } from './vocabulary.mjs';
import { makeNode, makeBoundary, makePort, portsOf } from './ports.mjs';
import { ensureMerge, layout, wire } from './layout.mjs';
import { buildProcessLevel } from './process-level.mjs';

export function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function buildDomain(domain, domainIndex, rng, levels, manifest) {  const domainLevelId = `l-${domain.id}`;
  const ownerNodeId = `l-root-g${domainIndex + 1}`;
  const nodes = [];
  const inId = `${domainLevelId}-in`;
  const outId = `${domainLevelId}-out`;

  nodes.push(makeBoundary(inId, 'in', [makePort(inId, 'o', 1, 'документ', 'record')]));
  nodes.push(makeBoundary(outId, 'out', [makePort(outId, 'i', 1, 'итог', 'record')]));

  let atoms = 0;
  domain.processes.forEach((title, index) => {
    const levelId = `l-${domain.id}-${index + 1}`;
    const groupId = `${domainLevelId}-g${index + 1}`;
    const child = buildProcessLevel({
      title,
      levelId,
      ownerNodeId: groupId,
      parentLevelId: domainLevelId,
      rng
    });

    levels.set(levelId, child);
    manifest.push({ id: levelId, name: title, parent: domainLevelId, ownerNode: groupId, atoms: child.atoms });
    atoms += child.atoms;

    // План работ (ADR-0009): первый процесс домена готов, второй в работе,
    // остальные не начаты. Статусы — только у рабочих узлов; группы
    // показывают свёртку, границы и заметки в плане не участвуют.
    const planStatus = index === 0 ? 'done' : index === 1 ? 'active' : 'todo';
    for (const node of child.nodes) {
      if (node.preset === 'lua' || node.preset === 'op' || node.preset === 'ai') {
        node.task = { status: planStatus };
      }
    }

    const group = makeNode(groupId, title, 'group');
    group.childLevel = levelId;
    group.contract = portsOf(child.nodes);
    group.view = { icon: '⊞', color: 'group' };
    nodes.push(group);
  });

  const buckets = layout(nodes);
  const merge = ensureMerge(nodes, buckets, domainLevelId);
  const edges = wire(domainLevelId, nodes, buckets, merge);

  levels.set(domainLevelId, {
    level: {
      id: domainLevelId,
      name: domain.name,
      parent: 'l-root',
      ownerNode: ownerNodeId,
      nodes: nodes.map((node) => node.id),
      camera: { x: 0, y: 0, k: 0.9 }
    },
    nodes,
    edges,
    atoms
  });

  manifest.push({ id: domainLevelId, name: domain.name, parent: 'l-root', ownerNode: ownerNodeId, atoms });
  return atoms;
}

/**
 * Намеренный долг контракта в демо: две группы расходятся с фасадом.
 * Нужен, чтобы интерфейс показывал статусы stale и broken на живых данных.
 */
function applyContractDrift(rootNodes) {
  const stale = rootNodes.find((node) => node.id === 'l-root-g3');
  if (stale?.contract.in[0]) stale.contract.in[0].name = 'документ (старое имя)';

  // Фантомный порт: объявлен, но в уровне его нет. Контракт нарушен,
  // а связи остаются целыми — проверка типов на них не срабатывает.
  const broken = rootNodes.find((node) => node.id === 'l-root-g5');
  if (broken) broken.contract.in.push({ id: 'l-stock-in-o2', name: 'устаревший вход', type: 'text' });
}

/** Собирает проект «Склад» целиком: уровни, узлы, связи, манифест, индекс. */
export function buildProject(seed = 20261201) {  const rng = mulberry32(seed);
  const levels = new Map();
  const manifest = [];
  let rootAtoms = 0;

  DOMAINS.forEach((domain, index) => {
    rootAtoms += buildDomain(domain, index, rng, levels, manifest);
  });

  const rootNodes = [];
  DOMAINS.forEach((domain, index) => {
    const levelId = `l-${domain.id}`;
    const child = levels.get(levelId);
    const group = makeNode(`l-root-g${index + 1}`, domain.name, 'group');
    group.childLevel = levelId;
    group.contract = portsOf(child.nodes);
    group.view = { icon: '⊞', color: 'group' };
    rootNodes.push(group);
  });

  const note = makeNode('l-root-z1', 'Демонстрационный проект', 'note');
  note.content = { runtime: 'markdown', entry: 'content/note.md' };
  note.view = { icon: '✎', color: 'note' };
  rootNodes.push(note);

  const page = makeNode('l-root-z2', 'Страница приёмки', 'html');
  page.content = { runtime: 'page', entry: 'content/index.html' };
  page.view = { icon: '▤', color: 'note' };
  rootNodes.push(page);

  applyContractDrift(rootNodes);

  const rootBuckets = layout(rootNodes);
  const rootMerge = ensureMerge(rootNodes, rootBuckets, 'l-root');
  const rootEdges = wire('l-root', rootNodes, rootBuckets, rootMerge);

  levels.set('l-root', {
    level: {
      id: 'l-root',
      name: 'Приложение «Склад»',
      parent: null,
      ownerNode: null,
      nodes: rootNodes.map((node) => node.id),
      camera: { x: 0, y: 0, k: 0.9 }
    },
    nodes: rootNodes,
    edges: rootEdges,
    atoms: rootAtoms
  });

  manifest.unshift({ id: 'l-root', name: 'Приложение «Склад»', parent: null, ownerNode: null, atoms: rootAtoms });

  const project = {
    format: 'uninode/1.0',
    id: 'warehouse',
    name: 'Приложение «Склад»',
    rootLevel: 'l-root',
    levels: manifest
  };

  const index = { nodes: [] };
  for (const [levelId, entry] of levels) {
    for (const node of entry.nodes) {
      const item = { id: node.id, level: levelId, title: node.title, preset: node.preset };
      if (node.boundary) item.boundary = node.boundary;
      index.nodes.push(item);
    }
  }

  return { project, index, levels };
}
