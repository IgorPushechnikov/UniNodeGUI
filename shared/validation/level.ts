import { findBoundary } from '../facade/index.ts';
import type { Edge, Level, Node, PortType } from '../types/domain.ts';

export type IssueSeverity = 'error' | 'warn';

/** Замечание валидатора: код, строгость, текст и адрес (узел, связь, уровень). */
export interface Issue {
  code: string;
  severity: IssueSeverity;
  message: string;
  [key: string]: unknown;
}

function issue(code: string, severity: IssueSeverity, message: string, extra: Record<string, unknown> = {}): Issue {
  return { code, severity, message, ...extra };
}

/**
 * Совместимость типов на связи. `any` подходит ко всему,
 * остальные типы должны совпадать: молчаливое приведение здесь дороже ошибки.
 */
export function typesCompatible(source: PortType, target: PortType): boolean {
  return source === 'any' || target === 'any' || source === target;
}

function checkBoundaries(level: Level, nodes: Node[], issues: Issue[]): void {
  const inNode = findBoundary(nodes, 'in');
  const outNode = findBoundary(nodes, 'out');

  if (!level.parent) {
    if (inNode || outNode) {
      issues.push(issue('boundary.forbidden', 'error', 'У корневого уровня не бывает граничных узлов'));
    }
    return;
  }

  // Уровень-каталог (раскрытие узла данных): карточки таблиц без потока
  // исполнения, вход/выход не требуются и не должны появляться.
  if (nodes.length > 0 && nodes.every((node) => node.role === 'data')) {
    if (inNode || outNode) {
      issues.push(issue('boundary.forbidden', 'error', 'У уровня-каталога данных не бывает граничных узлов'));
    }
    return;
  }

  if (!inNode) issues.push(issue('boundary.in.missing', 'error', 'В уровне нет узла входа'));
  if (!outNode) issues.push(issue('boundary.out.missing', 'error', 'В уровне нет узла выхода'));
  if (inNode && inNode.contract.in.length > 0) {
    issues.push(issue('boundary.in.hasInputs', 'error', 'У узла входа не может быть входных портов', { node: inNode.id }));
  }
  if (outNode && outNode.contract.out.length > 0) {
    issues.push(issue('boundary.out.hasOutputs', 'error', 'У узла выхода не может быть выходных портов', { node: outNode.id }));
  }
}

function checkEdges(nodes: Node[], edges: Edge[], issues: Issue[]): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();

  for (const edge of edges) {
    if (seen.has(edge.id)) {
      issues.push(issue('edge.duplicate', 'error', `Связь ${edge.id} объявлена дважды`, { edge: edge.id }));
    }
    seen.add(edge.id);

    const source = byId.get(edge.from.node);
    const target = byId.get(edge.to.node);
    if (!source || !target) {
      issues.push(issue('edge.dangling', 'error', `Связь ${edge.id} ссылается на несуществующий узел`, { edge: edge.id }));
      continue;
    }
    if (source.id === target.id) {
      issues.push(issue('edge.loop', 'error', `Связь ${edge.id} замыкает узел сам на себя`, { edge: edge.id }));
    }
    // Функциональная связь (kind='ref') указывает только узлы: портов,
    // типов и правил направления потока у неё нет.
    if (edge.kind === 'ref') continue;

    if (!edge.from.port || !edge.to.port) {
      issues.push(issue('edge.port.missing', 'error', `Портовая связь ${edge.id} без порта на конце`, { edge: edge.id }));
      continue;
    }
    if (!source.contract.out.some((port) => port.id === edge.from.port)) {
      issues.push(issue('edge.port.missing', 'error', `У узла «${source.title}» нет выходного порта ${edge.from.port}`, { edge: edge.id }));
    }
    if (!target.contract.in.some((port) => port.id === edge.to.port)) {
      issues.push(issue('edge.port.missing', 'error', `У узла «${target.title}» нет входного порта ${edge.to.port}`, { edge: edge.id }));
    }

    const fromPort = source.contract.out.find((port) => port.id === edge.from.port);
    const toPort = target.contract.in.find((port) => port.id === edge.to.port);
    if (fromPort && toPort && !typesCompatible(fromPort.type, toPort.type)) {
      issues.push(
        issue(
          'edge.type',
          'error',
          `Выход «${fromPort.name}» типа ${fromPort.type} не подходит ко входу «${toPort.name}» типа ${toPort.type}`,
          { edge: edge.id }
        )
      );
    }
    if (target.preset === 'boundary' && target.boundary === 'in') {
      issues.push(issue('edge.into.boundary.in', 'error', 'В узел входа нельзя входить: он отдаёт данные внутрь', { edge: edge.id }));
    }
    if (source.preset === 'boundary' && source.boundary === 'out') {
      issues.push(issue('edge.from.boundary.out', 'error', 'Из узла выхода нельзя выходить: он принимает результат', { edge: edge.id }));
    }
  }
}

/**
 * На входной порт приходит ровно одна связь. Несколько потоков
 * сводятся узлом объединения (merge), как Merge в Fusion.
 */
function checkFanIn(nodes: Node[], edges: Edge[], issues: Issue[]): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const incoming = new Map<string, Edge[]>();

  for (const edge of edges) {
    if (edge.kind === 'ref' || !edge.to.port) continue;
    const key = `${edge.to.node}::${edge.to.port}`;
    const list = incoming.get(key);
    if (list) list.push(edge);
    else incoming.set(key, [edge]);
  }

  for (const list of incoming.values()) {
    if (list.length < 2) continue;
    const first = list[0];
    if (!first) continue;
    const node = byId.get(first.to.node);
    const port = node?.contract.in.find((item) => item.id === first.to.port);
    issues.push(
      issue(
        'edge.fanIn',
        'error',
        `На вход «${port?.name ?? first.to.port}» узла «${node?.title ?? first.to.node}» приходит связей: ${list.length}. Сведите их узлом объединения (merge)`,
        { node: first.to.node, port: first.to.port, edges: list.map((edge) => edge.id) }
      )
    );
  }
}

function checkGroups(nodes: Node[], levelIds: Set<string>, issues: Issue[]): void {
  for (const node of nodes) {
    const isGroup = node.preset === 'group';
    if (isGroup && !node.childLevel) {
      issues.push(issue('group.childless', 'warn', `Группа «${node.title}» не имеет вложенного уровня`, { node: node.id }));
    }
    // Файловый узел с вложенным уровнем — легитимно: узел БД раскрывается
    // в уровень таблиц (роль data). Остальные пресеты — подозрительны.
    if (!isGroup && node.childLevel && node.preset !== 'source') {
      issues.push(issue('group.preset', 'warn', `Узел «${node.title}» имеет вложенный уровень, но не помечен как группа`, { node: node.id }));
    }
    if (node.preset === 'boundary' && node.childLevel) {
      issues.push(issue('boundary.nested', 'error', 'Граничный узел не может содержать уровень', { node: node.id }));
    }
    if (node.childLevel && !levelIds.has(node.childLevel)) {
      issues.push(issue('group.missing', 'error', `Вложенный уровень ${node.childLevel} не найден`, { node: node.id }));
    }
  }
}

export interface ValidateLevelOptions {
  levelIds?: Set<string>;
}

/** Проверка структуры уровня: узлы, границы, связи, группы. */
export function validateLevel(level: Level, nodes: Node[], edges: Edge[], options: ValidateLevelOptions = {}): Issue[] {
  const issues: Issue[] = [];
  const levelIds = options.levelIds ?? new Set<string>();

  const declared = new Set(level.nodes);
  for (const id of declared) {
    if (!nodes.some((node) => node.id === id)) {
      issues.push(issue('node.missing', 'error', `Узел ${id} объявлен в уровне, но не загружен`, { node: id }));
    }
  }
  for (const node of nodes) {
    if (!declared.has(node.id)) {
      issues.push(issue('node.orphan', 'warn', `Узел «${node.title}» не указан в списке уровня`, { node: node.id }));
    }
  }

  checkBoundaries(level, nodes, issues);
  checkEdges(nodes, edges, issues);
  checkFanIn(nodes, edges, issues);
  checkGroups(nodes, levelIds, issues);
  return issues;
}
