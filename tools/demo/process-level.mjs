import { OPS, AI_OPS, CONSTS, NOTES } from './vocabulary.mjs';
import { makeNode, makeBoundary, makePort } from './ports.mjs';
import { ensureMerge, layout, wire } from './layout.mjs';

export function shuffle(list, rng) {
  const result = list.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(rng() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function addWorkers(levelId, nodes, rng) {
  const titles = shuffle(OPS, rng).slice(0, 5 + Math.floor(rng() * 3));

  titles.forEach((title, index) => {
    const id = `${levelId}-n${index + 1}`;
    const isScript = index % 3 === 2;
    const node = makeNode(id, title, isScript ? 'lua' : 'op');
    // Вход демонстрационного оператора принимает любой поток: тип задаёт источник.
    node.contract.in = [makePort(id, 'i', 1, 'вход', 'any')];
    // Первый оператор принимает ещё и параметр: у узла может быть несколько входов.
    if (index === 0) node.contract.in.push(makePort(id, 'i', 2, 'параметр', 'any'));
    node.contract.out = [makePort(id, 'o', 1, 'итог', index % 2 === 0 ? 'record' : 'num')];
    node.view = isScript ? { icon: 'λ', color: 'lua' } : { icon: 'ОП', color: 'op' };
    if (isScript) node.content = { runtime: 'lua', entry: 'content/code.lua' };
    nodes.push(node);
  });

  const aiId = `${levelId}-ai`;
  const ai = makeNode(aiId, AI_OPS[Math.floor(rng() * AI_OPS.length)], 'ai');
  ai.contract.in = [makePort(aiId, 'i', 1, 'запрос', 'any')];
  ai.contract.out = [makePort(aiId, 'o', 1, 'ответ', 'text')];
  ai.behavior = { effect: 'ext', deterministic: false };
  ai.content = { runtime: 'prompt', entry: 'content/prompt.md' };
  ai.view = { icon: '✦', color: 'ai' };
  nodes.push(ai);

  if (rng() < 0.6) {
    const constId = `${levelId}-c1`;
    const source = CONSTS[Math.floor(rng() * CONSTS.length)];
    const node = makeNode(constId, source.title, 'const');
    node.contract.out = [makePort(constId, 'o', 1, 'значение', 'num')];
    node.content = { runtime: 'const', value: source.value };
    node.view = { icon: '◆', color: 'const' };
    nodes.push(node);
  }

  if (rng() < 0.5) {
    const noteId = `${levelId}-z1`;
    const node = makeNode(noteId, NOTES[Math.floor(rng() * NOTES.length)], 'note');
    node.content = { runtime: 'markdown', entry: 'content/note.md' };
    node.view = { icon: '✎', color: 'note' };
    nodes.push(node);
  }
}

/** Уровень процесса: границы, несколько операторов, ИИ-оператор, иногда константа и заметка. */
export function buildProcessLevel({ title, levelId, ownerNodeId, parentLevelId, rng }) {
  const nodes = [];
  const inId = `${levelId}-in`;
  const outId = `${levelId}-out`;

  nodes.push(makeBoundary(inId, 'in', [
    makePort(inId, 'o', 1, 'документ', 'record'),
    makePort(inId, 'o', 2, 'параметр', 'text')
  ]));
  // Выход уровня принимает любой итог: фасад не навязывает тип входа.
  nodes.push(makeBoundary(outId, 'out', [makePort(outId, 'i', 1, 'итог', 'any')]));

  addWorkers(levelId, nodes, rng);

  const buckets = layout(nodes);
  const merge = ensureMerge(nodes, buckets, levelId);
  const edges = wire(levelId, nodes, buckets, merge);

  const level = {
    id: levelId,
    name: title,
    parent: parentLevelId,
    ownerNode: ownerNodeId,
    nodes: nodes.map((node) => node.id),
    camera: { x: 0, y: 0, k: 0.9 }
  };

  return { level, nodes, edges, atoms: nodes.filter((node) => node.preset !== 'boundary').length };
}
