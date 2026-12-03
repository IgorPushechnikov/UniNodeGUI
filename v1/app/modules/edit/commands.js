import { validateLevel } from '@shared/validation/index.js';
import { blankNode } from './presets.js';

/**
 * Команды правки уровня.
 *
 * Каждая команда — это снимок «до» и «после» плюс список файлов, которые надо
 * переписать. Снимок нужен истории: откат восстанавливает состояние целиком,
 * а не пытается вычесть правку по частям. Уровень маленький (десятки узлов),
 * поэтому копия дешевле любой арифметики.
 */
const clone = (value) => (value === undefined ? undefined : structuredClone(value));

function uniqueId(base, taken) {
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

export function createCommands({ store, saver, history, onCommit }) {
  function levelIds() {
    return new Set((store.get().project?.levels ?? []).map((level) => level.id));
  }

  function snapshot() {
    const state = store.get();
    return { level: clone(state.level), nodes: clone(state.nodes), edges: clone(state.edges) };
  }

  function validate(next) {
    return validateLevel(next.level, next.nodes, next.edges, { levelIds: levelIds() });
  }

  /** Несколько свободных идентификаторов связей подряд. */
  function edgeIds(count) {
    const state = store.get();
    const stem = `e-${state.levelId.replace(/^l-/, '')}`;
    const used = new Set(state.edges.map((edge) => edge.id));
    const result = [];
    let index = 1;
    while (result.length < count) {
      const id = `${stem}-${index}`;
      if (!used.has(id)) result.push(id);
      index += 1;
    }
    return result;
  }

  function applyToStore(next) {
    const state = store.get();
    const selected = next.nodes.some((node) => node.id === state.selectedId) ? state.selectedId : null;
    store.set({
      level: next.level,
      nodes: next.nodes,
      edges: next.edges,
      selectedId: selected,
      issues: validate(next)
    });
  }

  /**
   * Запись снимка на диск. Появившиеся узлы создаются, исчезнувшие удаляются,
   * изменённые перезаписываются — в обе стороны, поэтому отмена не оставляет
   * осиротевших файлов и не теряет удалённых.
   */
  function write(before, next, files, direction) {
    const state = store.get();
    const { projectId, levelId } = state;
    const source = direction === 'redo' ? next : before;
    const target = direction === 'redo' ? before : next;
    const inSource = new Set(source.nodes.map((node) => node.id));
    const inTarget = new Set(target.nodes.map((node) => node.id));

    for (const node of target.nodes) {
      if (!inSource.has(node.id)) saver.removeNode(projectId, levelId, node.id);
    }
    for (const node of source.nodes) {
      if (!inTarget.has(node.id)) saver.node(projectId, levelId, node);
    }
    for (const id of files.nodes ?? []) {
      const node = source.nodes.find((item) => item.id === id);
      if (node) saver.node(projectId, levelId, node);
    }
    if (files.edges) saver.edges(projectId, levelId, source.edges);
    if (files.level) saver.level(projectId, levelId, source.level);
  }

  /**
   * Единственная точка входа: mutate получает копию и возвращает новое
   * состояние либо null, если правка не имеет смысла.
   */
  function commit(label, mutate, files) {
    const before = snapshot();
    const next = mutate(snapshot());
    if (!next) return Promise.resolve({ ok: false, error: 'правка не изменила состояние' });

    applyToStore(next);
    write(before, next, files, 'redo');

    const entry = {
      label,
      undo: () => {
        applyToStore(clone(before));
        write(before, next, files, 'undo');
      },
      redo: () => {
        applyToStore(clone(next));
        write(before, next, files, 'redo');
      }
    };
    history.push(entry);
    onCommit?.({ label, issues: store.get().issues });

    return saver.flush().then(() => ({ ok: true }));
  }

  const api = {
    updateNode(nodeId, patch, label = 'правка узла') {
      return commit(
        label,
        (draft) => {
          const index = draft.nodes.findIndex((node) => node.id === nodeId);
          if (index < 0) return null;
          draft.nodes[index] = { ...draft.nodes[index], ...patch };
          return draft;
        },
        { nodes: [nodeId] }
      );
    },

    addNode(node) {
      const taken = new Set(store.get().nodes.map((item) => item.id));
      const created = { ...node, id: uniqueId(node.id, taken) };
      return commit(
        `добавлен узел ${created.title}`,
        (draft) => {
          draft.nodes.push(created);
          draft.level.nodes = [...draft.level.nodes, created.id];
          return draft;
        },
        { nodes: [created.id], level: true }
      ).then((result) => ({ ...result, id: created.id }));
    },

    /**
     * Копия узла рядом с оригиналом. Порты получают новые идентификаторы,
     * иначе два узла делили бы адреса портов и связи путались бы.
     */
    duplicateNode(nodeId) {
      const state = store.get();
      const source = state.nodes.find((node) => node.id === nodeId);
      if (!source) return Promise.resolve({ ok: false, error: 'узел не найден' });
      if (source.childLevel) {
        return Promise.resolve({ ok: false, error: 'группа дублируется вместе с содержимым — это шаблоны из v1.3' });
      }

      const taken = new Set(state.nodes.map((node) => node.id));
      const id = uniqueId(source.id, taken);
      const renamePorts = (ports) =>
        ports.map((port) => ({
          ...port,
          id: port.id.startsWith(`${source.id}-`) ? `${id}${port.id.slice(source.id.length)}` : port.id
        }));
      const copy = {
        ...structuredClone(source),
        id,
        title: `${source.title} (копия)`,
        contract: { in: renamePorts(source.contract.in), out: renamePorts(source.contract.out) },
        position: { x: Math.round(source.position.x + 48), y: Math.round(source.position.y + 48) }
      };

      return commit(
        `копия узла ${source.title}`,
        (draft) => {
          const at = draft.nodes.findIndex((node) => node.id === nodeId);
          draft.nodes.splice(at + 1, 0, copy);
          draft.level.nodes = draft.level.nodes.flatMap((item) => (item === nodeId ? [item, id] : [item]));
          return draft;
        },
        { nodes: [id], level: true }
      ).then((result) => ({ ...result, id }));
    },

    /**
     * Объединение в разрыв связи: исходная связь рвётся, её концы
     * заводятся в первый вход и выход нового узла ⋈. Второй вход остаётся
     * свободным — для потока, ради которого объединение и ставят.
     */
    insertMerge(edgeId) {
      const state = store.get();
      const edge = state.edges.find((item) => item.id === edgeId);
      if (!edge) return Promise.resolve({ ok: false, error: 'связь не найдена' });

      const fromNode = state.nodes.find((node) => node.id === edge.from.node);
      const toNode = state.nodes.find((node) => node.id === edge.to.node);
      if (!fromNode || !toNode) return Promise.resolve({ ok: false, error: 'концы связи не найдены' });

      const id = uniqueId('merge', new Set(state.nodes.map((node) => node.id)));
      const position = {
        x: Math.round((fromNode.position.x + toNode.position.x) / 2),
        y: Math.round((fromNode.position.y + toNode.position.y) / 2)
      };
      const node = blankNode('merge', { id, position });
      const [first, second] = edgeIds(2);

      return commit(
        'объединение в разрыв связи',
        (draft) => {
          draft.nodes.push(node);
          draft.level.nodes = [...draft.level.nodes, id];
          draft.edges = [
            ...draft.edges.filter((item) => item.id !== edgeId),
            { id: first, from: { ...edge.from }, to: { node: id, port: `${id}-i1` } },
            { id: second, from: { node: id, port: `${id}-o1` }, to: { ...edge.to } }
          ];
          return draft;
        },
        { nodes: [id], edges: true, level: true }
      ).then((result) => ({ ...result, id }));
    },

    removeNode(nodeId) {
      return api.removeNodes([nodeId]);
    },

    removeNodes(ids) {
      const drop = new Set(ids);
      return commit(
        ids.length === 1 ? 'удаление узла' : `удаление узлов: ${ids.length}`,
        (draft) => {
          if (!draft.nodes.some((node) => drop.has(node.id))) return null;
          draft.nodes = draft.nodes.filter((node) => !drop.has(node.id));
          draft.level.nodes = draft.level.nodes.filter((id) => !drop.has(id));
          draft.edges = draft.edges.filter((edge) => !drop.has(edge.from.node) && !drop.has(edge.to.node));
          return draft;
        },
        { nodes: ids, edges: true, level: true }
      );
    },

    addEdge(edge) {
      return commit(
        'новая связь',
        (draft) => {
          if (draft.edges.some((item) => item.id === edge.id)) return null;
          draft.edges = [...draft.edges, edge];
          return draft;
        },
        { edges: true }
      );
    },

    removeEdge(edgeId) {
      return commit(
        'удаление связи',
        (draft) => {
          if (!draft.edges.some((edge) => edge.id === edgeId)) return null;
          draft.edges = draft.edges.filter((edge) => edge.id !== edgeId);
          return draft;
        },
        { edges: true }
      );
    },

    updateEdge(edgeId, patch, label = 'правка связи') {
      return commit(
        label,
        (draft) => {
          const index = draft.edges.findIndex((edge) => edge.id === edgeId);
          if (index < 0) return null;
          draft.edges[index] = { ...draft.edges[index], ...patch };
          return draft;
        },
        { edges: true }
      );
    },

    updateLevel(patch, label = 'правка уровня') {
      return commit(
        label,
        (draft) => {
          draft.level = { ...draft.level, ...patch };
          return draft;
        },
        { level: true }
      );
    },

    /** Идентификаторы связей в духе демо-данных: e-<уровень без l->-<номер>. */
    nextEdgeId() {
      return edgeIds(1)[0];
    },

    undo: () => history.undo(),
    redo: () => history.redo(),
    history
  };

  return api;
}
