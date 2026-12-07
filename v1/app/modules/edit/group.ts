import { validateLevel } from '@shared/validation/index';
import { loadLevel } from '../../boot/load.ts';
import type { Issue } from '@shared/validation/index';
import type { History } from './history.ts';
import type { Saver, TxOperation } from '../../boot/save.ts';
import type { AppState, IndexDoc, Store } from '../../state.ts';
import type { Edge, Level, Node, Port, PortType, Project } from '@shared/types/domain.ts';

/**
 * Свёртка выделения в группу.
 *
 * Выбранные узлы переезжают на новый уровень, а в текущем остаётся один
 * групповой узел. Всё, что пересекало границу, превращается в порты фасада:
 * внешние входящие связи — во входы группы, внутренние исходящие — в выходы.
 *
 * Это единственная правка, которая трогает сразу несколько файлов проекта,
 * поэтому она собирает полный снимок «до» и пишет его обратно при отмене.
 */
function clone<T>(value: T): T {
  return structuredClone(value);
}

function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

function shiftPositions(nodes: Node[]): Node[] {
  const minX = Math.min(...nodes.map((node) => node.position.x));
  const minY = Math.min(...nodes.map((node) => node.position.y));
  return nodes.map((node) => ({
    ...node,
    position: { x: node.position.x - minX + 80, y: node.position.y - minY + 80 }
  }));
}

interface Snapshot {
  level: Level;
  nodes: Node[];
  edges: Edge[];
  project: Project;
  index: IndexDoc;
  selectedId: string | null;
  selectedIds: string[];
}

export interface GroupResult {
  ok: boolean;
  error?: string;
  levelId?: string;
  nodeId?: string;
  nodes?: number;
  level?: string;
}

export interface CommitInfo {
  label: string;
  issues: Issue[];
}

export interface GroupingOptions {
  store: Store<AppState>;
  saver: Saver;
  history: History;
  onCommit?: (info: CommitInfo) => void;
}

export interface Grouping {
  collapse(ids: string[]): Promise<GroupResult>;
  expand(groupId: string): Promise<GroupResult>;
}

export function createGrouping({ store, saver, history, onCommit }: GroupingOptions): Grouping {
  // Вид и подпись связи (kind, label) переносятся при свёртке и развороте.
  const carry = (edge: Edge): Partial<Edge> => ({
    ...(edge.kind ? { kind: edge.kind } : {}),
    ...(edge.label ? { label: edge.label } : {})
  });

  function snapshot(): Snapshot {
    const state = store.get();
    const level = state.level;
    if (!level) throw new Error('уровень не загружен');
    if (!state.project || !state.index) throw new Error('проект ещё не загружен');
    return {
      level: clone(level),
      nodes: clone(state.nodes),
      edges: clone(state.edges),
      project: clone(state.project),
      index: clone(state.index),
      selectedId: state.selectedId,
      selectedIds: [...(state.selectedIds ?? [])]
    };
  }

  function apply(snap: Snapshot): void {
    const levelIds = new Set((snap.project?.levels ?? []).map((level) => level.id));
    store.set({
      level: snap.level,
      nodes: snap.nodes,
      edges: snap.edges,
      project: snap.project,
      index: snap.index,
      selectedId: snap.selectedId,
      selectedIds: snap.selectedIds,
      statuses: {},
      issues: validateLevel(snap.level, snap.nodes, snap.edges, { levelIds })
    });
  }

  async function collapse(ids: string[]): Promise<GroupResult> {
    const state = store.get();
    const { projectId, levelId, level, nodes, edges, project, index } = state;
    if (!projectId || !levelId) return { ok: false, error: 'проект ещё не загружен' };
    if (!level) return { ok: false, error: 'уровень не загружен' };
    const picked = nodes.filter((node) => ids.includes(node.id));

    if (picked.length < 2) return { ok: false, error: 'нужно выделить хотя бы два узла' };
    if (picked.some((node) => node.preset === 'boundary')) {
      return { ok: false, error: 'граничные узлы уровня не сворачиваются' };
    }
    if (!project || !index) return { ok: false, error: 'проект ещё не загружен' };

    const inside = (id: string) => ids.includes(id);
    // Функциональные связи (kind='ref') без портов: переписываются отдельно.
    const incoming = edges.filter((edge) => !inside(edge.from.node) && inside(edge.to.node) && edge.kind !== 'ref');
    const outgoing = edges.filter((edge) => inside(edge.from.node) && !inside(edge.to.node) && edge.kind !== 'ref');
    const refTouching = edges.filter(
      (edge) =>
        edge.kind === 'ref' &&
        (inside(edge.from.node) || inside(edge.to.node)) &&
        !(inside(edge.from.node) && inside(edge.to.node))
    );
    const inner = edges.filter((edge) => inside(edge.from.node) && inside(edge.to.node));

    const taken = new Set([...index.nodes.map((item) => item.id), ...nodes.map((node) => node.id)]);
    const groupId = uniqueId(`grp-${levelId.replace(/^l-/, '')}`, taken);
    const childLevelId = uniqueId(`l-${groupId}`, new Set(project.levels.map((item) => item.id)));

    const inPorts: Port[] = [];
    const inByKey = new Map<string, { facade: Port; edge: Edge }>();
    for (const edge of incoming) {
      const key = `${edge.from.node}::${edge.from.port}`;
      if (inByKey.has(key)) continue;
      const source = nodes.find((node) => node.id === edge.from.node);
      const port = source?.contract.out.find((item) => item.id === edge.from.port);
      const facade: Port = {
        id: `${childLevelId}-in-o${inPorts.length + 1}`,
        name: port?.name ?? edge.from.port ?? '',
        type: port?.type ?? ('any' as PortType)
      };
      inByKey.set(key, { facade, edge });
      inPorts.push(facade);
    }

    const outPorts: Port[] = [];
    const outByKey = new Map<string, { facade: Port; targets: Edge[] }>();
    for (const edge of outgoing) {
      const key = `${edge.from.node}::${edge.from.port}`;
      let entry = outByKey.get(key);
      if (!entry) {
        const source = nodes.find((node) => node.id === edge.from.node);
        const port = source?.contract.out.find((item) => item.id === edge.from.port);
        entry = {
          facade: {
            id: `${childLevelId}-out-i${outPorts.length + 1}`,
            name: port?.name ?? edge.from.port ?? '',
            type: port?.type ?? ('any' as PortType)
          },
          targets: []
        };
        outByKey.set(key, entry);
        outPorts.push(entry.facade);
      }
      entry.targets.push(edge);
    }

    const centroid = {
      x: Math.round(picked.reduce((sum, node) => sum + node.position.x, 0) / picked.length),
      y: Math.round(picked.reduce((sum, node) => sum + node.position.y, 0) / picked.length)
    };

    const title = picked.length <= 3 ? picked.map((node) => node.title).join(', ') : `Группа: ${picked.length} узла`;
    const groupNode: Node = {
      id: groupId,
      title,
      preset: 'group',
      contract: { in: inPorts, out: outPorts },
      params: [],
      content: { note: `Свёрнуто из узлов: ${picked.map((node) => node.title).join(', ')}` },
      behavior: { effect: 'pure', deterministic: true },
      view: { icon: '▣', color: 'group' },
      childLevel: childLevelId,
      position: centroid
    };

    const innerNodes = shiftPositions(picked);
    const inNode: Node = {
      id: `${childLevelId}-in`,
      title: 'Вход',
      preset: 'boundary',
      boundary: 'in',
      contract: { in: [], out: inPorts.map((port) => ({ ...port })) },
      params: [],
      content: {},
      behavior: { effect: 'pure', deterministic: true },
      view: { icon: '▶', color: 'boundary' },
      childLevel: null,
      position: { x: 0, y: 200 }
    };
    const outNode: Node = {
      id: `${childLevelId}-out`,
      title: 'Выход',
      preset: 'boundary',
      boundary: 'out',
      contract: { in: outPorts.map((port) => ({ ...port })), out: [] },
      params: [],
      content: {},
      behavior: { effect: 'pure', deterministic: true },
      view: { icon: '■', color: 'boundary' },
      childLevel: null,
      position: { x: 900, y: 200 }
    };

    const childNodes = [...innerNodes, inNode, outNode];
    let sequence = 0;
    const childEdge = (from: Edge['from'], to: Edge['to']): Edge => ({
      id: `e-${childLevelId.replace(/^l-/, '')}-${(sequence += 1)}`,
      from,
      to
    });
    const childEdges: Edge[] = [
      ...inner.map((edge) => ({ ...childEdge({ ...edge.from }, { ...edge.to }), ...carry(edge) })),
      ...[...inByKey.values()].map((entry) => childEdge({ node: inNode.id, port: entry.facade.id }, { ...entry.edge.to })),
      ...[...outByKey.values()].flatMap((entry) =>
        entry.targets.map((edge) => childEdge({ ...edge.from }, { node: outNode.id, port: entry.facade.id }))
      )
    ];

    const rest = edges.filter((edge) => !inside(edge.from.node) && !inside(edge.to.node));
    const parentEdge = (from: Edge['from'], to: Edge['to']): Edge => ({
      id: `e-${levelId.replace(/^l-/, '')}-${(sequence += 1)}`,
      from,
      to
    });
    const parentEdges: Edge[] = [
      ...rest,
      // Функциональная связь перепривязывается к узлу группы целиком:
      // у неё нет портов, фасад её не касается.
      ...refTouching.map((edge) => ({
        ...edge,
        ...(inside(edge.from.node) ? { from: { node: groupId } } : {}),
        ...(inside(edge.to.node) ? { to: { node: groupId } } : {})
      })),
      ...[...inByKey.values()].map((entry) => parentEdge({ ...entry.edge.from }, { node: groupId, port: entry.facade.id })),
      ...[...outByKey.values()].flatMap((entry) =>
        entry.targets.map((edge) => parentEdge({ node: groupId, port: entry.facade.id }, { ...edge.to }))
      )
    ];

    const nextLevel: Level = {
      ...level,
      nodes: [...level.nodes.filter((id) => !inside(id)), groupId]
    };
    const nextNodes: Node[] = [...nodes.filter((node) => !inside(node.id)), groupNode];
    const parentAtoms = nextNodes.filter((node) => node.preset !== 'boundary').length;
    const nextProject: Project = {
      ...project,
      levels: [
        ...project.levels.map((item) => (item.id === levelId ? { ...item, atoms: parentAtoms } : item)),
        { id: childLevelId, name: title, parent: levelId, ownerNode: groupId, atoms: picked.length }
      ]
    };
    const nextIndex: IndexDoc = {
      nodes: [
        ...index.nodes.filter((item) => !inside(item.id)),
        { id: groupId, level: levelId, title, preset: 'group' },
        ...picked.map((node) => ({ id: node.id, level: childLevelId, title: node.title, preset: node.preset }))
      ]
    };
    const childLevel: Level = {
      id: childLevelId,
      name: title,
      parent: levelId,
      ownerNode: groupId,
      nodes: childNodes.map((node) => node.id),
      camera: { x: 0, y: 0, k: 0.9 }
    };

    const before = snapshot();
    const after: Snapshot = {
      level: nextLevel,
      nodes: nextNodes,
      edges: parentEdges,
      project: nextProject,
      index: nextIndex,
      selectedId: groupId,
      selectedIds: [groupId]
    };

    // Свёртка уходит одной транзакцией: операции применяются на сервере
    // в порядке списка, либо целиком, либо никак.
    const writeParent = (snap: Snapshot, direction: 'undo' | 'redo'): void => {
      const ops: TxOperation[] =
        direction === 'redo'
          ? [
              { op: 'level', level: childLevel },
              ...childNodes.map((node) => ({ op: 'node' as const, level: childLevelId, node })),
              { op: 'edges', level: childLevelId, edges: childEdges },
              ...ids.map((id) => ({ op: 'removeNode' as const, level: levelId, node: id })),
              { op: 'node', level: levelId, node: groupNode }
            ]
          : [
              { op: 'removeNode', level: levelId, node: groupId },
              { op: 'removeLevel', level: childLevelId },
              ...picked.map((node) => ({ op: 'node' as const, level: levelId, node }))
            ];
      ops.push(
        { op: 'edges', level: levelId, edges: snap.edges },
        { op: 'level', level: snap.level },
        { op: 'project', project: snap.project }
      );
      saver.transaction(projectId, ops);
    };

    apply(after);
    writeParent(after, 'redo');

    const entry = {
      label: `свёртка в группу: ${title}`,
      undo: () => {
        apply(clone(before));
        writeParent(before, 'undo');
      },
      redo: () => {
        apply(clone(after));
        writeParent(after, 'redo');
      }
    };
    history.push(entry);
    onCommit?.({ label: entry.label, issues: store.get().issues });
    return saver.flush().then(() => ({ ok: true, levelId: childLevelId, nodeId: groupId }));
  }

  /**
   * Разворот группы — обратная операция к свёртке.
   *
   * Узлы вложенного уровня возвращаются на место группы, внешние связи
   * восстанавливаются через порты фасада: входящая связь в порт фасада
   * находит внутреннюю связь от границы «вход» и подключается к её концу.
   * Сам уровень после разворота удаляется.
   */
  async function expand(groupId: string): Promise<GroupResult> {
    const state = store.get();
    const { projectId, levelId, level, nodes, edges, project, index } = state;
    const group = nodes.find((node) => node.id === groupId);
    if (!group?.childLevel) return { ok: false, error: 'это не группа' };
    if (!project || !index) return { ok: false, error: 'проект ещё не загружен' };
    if (!level) return { ok: false, error: 'уровень не загружен' };
    if (!projectId || !levelId) return { ok: false, error: 'проект ещё не загружен' };

    const childId = group.childLevel;
    let child;
    try {
      child = await loadLevel(projectId, childId);
    } catch (error) {
      return { ok: false, error: `вложенный уровень не прочитан: ${error instanceof Error ? error.message : String(error)}` };
    }

    const boundaryIn = child.nodes.find((node) => node.boundary === 'in');
    const boundaryOut = child.nodes.find((node) => node.boundary === 'out');
    const inner = child.nodes.filter((node) => node.preset !== 'boundary');
    if (inner.length === 0) return { ok: false, error: 'внутри группы нет узлов' };

    const touching = edges.filter((edge) => edge.from.node === groupId || edge.to.node === groupId);
    // Функциональные связи не требуют границ: они указывают на группу целиком.
    const portTouching = touching.filter((edge) => edge.kind !== 'ref');
    const hasIn = portTouching.some((edge) => edge.to.node === groupId);
    const hasOut = portTouching.some((edge) => edge.from.node === groupId);
    if (hasIn && !boundaryIn) return { ok: false, error: 'у группы нет узла «вход»: входящие связи некуда вернуть' };
    if (hasOut && !boundaryOut) return { ok: false, error: 'у группы нет узла «выход»: исходящие связи некуда вернуть' };

    // Внутренние узлы встают вокруг места группы, сохраняя взаимное расположение.
    const cx = inner.reduce((sum, node) => sum + node.position.x, 0) / inner.length;
    const cy = inner.reduce((sum, node) => sum + node.position.y, 0) / inner.length;
    const placed = inner.map((node) => ({
      ...node,
      position: {
        x: Math.round(node.position.x + group.position.x - cx),
        y: Math.round(node.position.y + group.position.y - cy)
      }
    }));
    const innerIds = new Set(inner.map((node) => node.id));

    const taken = new Set(edges.map((edge) => edge.id));
    const stem = `e-${levelId.replace(/^l-/, '')}`;
    let sequence = 0;
    const nextEdgeId = () => {
      let id;
      do {
        sequence += 1;
        id = `${stem}-${sequence}`;
      } while (taken.has(id));
      taken.add(id);
      return id;
    };

    const restored: Edge[] = [];
    // Функциональные связи переезжают на первый внутренний узел:
    // группа целиком после разворота исчезает, терять связь незачем.
    const homeId = placed[0]?.id;
    const refRestored: Edge[] = !homeId
      ? []
      : touching
          .filter((edge) => edge.kind === 'ref')
          .map((edge) => ({
            ...edge,
            from: edge.from.node === groupId ? { node: homeId } : edge.from,
            to: edge.to.node === groupId ? { node: homeId } : edge.to
          }));
    for (const edge of portTouching) {
      if (edge.to.node === groupId) {
        const innerEdge = child.edges.find((item) => item.from.node === boundaryIn?.id && item.from.port === edge.to.port);
        if (innerEdge) restored.push({ id: nextEdgeId(), from: { ...edge.from }, to: { ...innerEdge.to }, ...carry(innerEdge) });
      } else {
        const innerEdge = child.edges.find((item) => item.to.node === boundaryOut?.id && item.to.port === edge.from.port);
        if (innerEdge) restored.push({ id: nextEdgeId(), from: { ...innerEdge.from }, to: { ...edge.to }, ...carry(innerEdge) });
      }
    }

    const moved = child.edges
      .filter((edge) => innerIds.has(edge.from.node) && innerIds.has(edge.to.node))
      .map((edge) => ({ id: nextEdgeId(), from: { ...edge.from }, to: { ...edge.to }, ...carry(edge) }));

    const nextEdges: Edge[] = [
      ...edges.filter((edge) => edge.from.node !== groupId && edge.to.node !== groupId),
      ...refRestored,
      ...restored,
      ...moved
    ];
    const nextLevel: Level = {
      ...level,
      nodes: level.nodes.flatMap((id) => (id === groupId ? inner.map((node) => node.id) : [id]))
    };
    const nextNodes: Node[] = [...nodes.filter((node) => node.id !== groupId), ...placed];
    const parentAtoms = nextNodes.filter((node) => node.preset !== 'boundary').length;
    const nextProject: Project = {
      ...project,
      levels: project.levels
        .filter((item) => item.id !== childId)
        .map((item) => (item.id === levelId ? { ...item, atoms: parentAtoms } : item))
    };
    const nextIndex: IndexDoc = {
      nodes: [
        ...index.nodes.filter((item) => item.id !== groupId && !innerIds.has(item.id)),
        ...placed.map((node) => ({ id: node.id, level: levelId, title: node.title, preset: node.preset }))
      ]
    };

    const before = snapshot();
    const after: Snapshot = {
      level: nextLevel,
      nodes: nextNodes,
      edges: nextEdges,
      project: nextProject,
      index: nextIndex,
      selectedId: placed[0]?.id ?? null,
      selectedIds: placed.map((node) => node.id)
    };

    const writeExpand = (snap: Snapshot, direction: 'undo' | 'redo'): void => {
      const ops: TxOperation[] =
        direction === 'redo'
          ? [
              ...placed.map((node) => ({ op: 'node' as const, level: levelId, node })),
              { op: 'removeNode', level: levelId, node: groupId },
              { op: 'removeLevel', level: childId }
            ]
          : [
              { op: 'level', level: child.level },
              ...child.nodes.map((node) => ({ op: 'node' as const, level: childId, node })),
              { op: 'edges', level: childId, edges: child.edges },
              ...placed.map((node) => ({ op: 'removeNode' as const, level: levelId, node: node.id })),
              { op: 'node', level: levelId, node: group }
            ];
      ops.push(
        { op: 'edges', level: levelId, edges: snap.edges },
        { op: 'level', level: snap.level },
        { op: 'project', project: snap.project }
      );
      saver.transaction(projectId, ops);
    };

    apply(after);
    writeExpand(after, 'redo');

    const entry = {
      label: `разворот группы: ${group.title}`,
      undo: () => {
        apply(clone(before));
        writeExpand(before, 'undo');
      },
      redo: () => {
        apply(clone(after));
        writeExpand(after, 'redo');
      }
    };
    history.push(entry);
    onCommit?.({ label: entry.label, issues: store.get().issues });
    return saver.flush().then(() => ({ ok: true, nodes: placed.length, level: childId }));
  }

  return { collapse, expand };
}
