import { dropLevel, dropProject } from './load.ts';
import type { IndexDoc } from '../state.ts';
import type { Edge, Level, Node, Project } from '@shared/types/domain.ts';

/**
 * Очередь записи: интерфейс меняет состояние сразу, файлы догоняют.
 *
 * Правила простые и намеренно жёсткие:
 *  - записи уходят по одной, иначе два PUT одного узла могут прийти в обратном порядке;
 *  - повторный вызов с тем же ключом не встаёт в очередь, а заменяет тело:
 *    десять быстрых правок заголовка дают один запрос с последним значением;
 *  - сбой повторяется трижды с паузой, потом задача попадает в список failed —
 *    интерфейс показывает ошибку, данные в памяти остаются, человек решает сам.
 */
const RETRY_DELAYS = [300, 900, 2000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function segment(value: string): string {
  return encodeURIComponent(String(value));
}

export interface SaveOutcome {
  ok: boolean;
  error?: string;
}

export interface SaveStatus {
  state: 'idle' | 'saving' | 'error';
  pending: number;
  failed: number;
  savedAt: number | null;
}

export interface SaveTask {
  key: string;
  method: string;
  url: string;
  body?: unknown;
  label: string;
  after?: () => void;
  error?: string;
}

type QueuedTask = SaveTask & {
  done: Promise<SaveOutcome>;
  resolve: (outcome: SaveOutcome) => void;
};

export interface SaverOptions {
  base?: string;
  fetchImpl?: typeof fetch;
  retryDelays?: number[];
  onStatus?: (status: SaveStatus) => void;
  onError?: (task: SaveTask, error: Error) => void;
}

export type TxOperation =
  | { op: 'node'; level: string; node: Node }
  | { op: 'removeNode'; level: string; node: string }
  | { op: 'edges'; level: string; edges: Edge[] }
  | { op: 'level'; level: Level }
  | { op: 'removeLevel'; level: string }
  | { op: 'project'; project: Project };

export interface Saver {
  node(projectId: string, levelId: string, node: Node): Promise<SaveOutcome>;
  /** Правка содержимого узла (скрипт lua, DDL, html): файл в node_files. */
  content(projectId: string, levelId: string, nodeId: string, entry: string, text: string): Promise<SaveOutcome>;
  removeNode(projectId: string, levelId: string, nodeId: string): Promise<SaveOutcome>;
  edges(projectId: string, levelId: string, edges: Edge[]): Promise<SaveOutcome>;
  level(projectId: string, levelId: string, level: Level): Promise<SaveOutcome>;
  createLevel(projectId: string, level: Level): Promise<SaveOutcome>;
  removeLevel(projectId: string, levelId: string): Promise<SaveOutcome>;
  project(projectId: string, project: Project): Promise<SaveOutcome>;
  index(projectId: string, index: IndexDoc): Promise<SaveOutcome>;
  transaction(projectId: string, operations: TxOperation[]): Promise<SaveOutcome>;
  flush(): Promise<void>;
  status(): SaveStatus;
  failed(): SaveTask[];
  retryFailed(): Promise<SaveOutcome[]>;
}

export function createSaver(options: SaverOptions = {}): Saver {
  const {
    base = globalThis.location?.origin ?? 'http://localhost:8080',
    fetchImpl,
    retryDelays = RETRY_DELAYS,
    onStatus,
    onError
  } = options;

  const request = fetchImpl ?? ((url: string | URL, init?: RequestInit) => globalThis.fetch(url, init));
  const queue = new Map<string, QueuedTask>();
  const failed: SaveTask[] = [];
  const waiters = new Set<() => void>();
  let running = false;
  let savedAt: number | null = null;
  let txSeq = 0;

  const snapshot = (): SaveStatus => ({
    state: failed.length > 0 ? 'error' : running || queue.size > 0 ? 'saving' : 'idle',
    pending: queue.size + (running ? 1 : 0),
    failed: failed.length,
    savedAt
  });

  function notify(): void {
    onStatus?.(snapshot());
  }

  function url(path: string): string {
    return new URL(`/api/${path}`, base).href;
  }

  function enqueue(task: SaveTask): Promise<SaveOutcome> {
    // Ключ склейки учитывает метод: PUT и DELETE одного узла — разные операции,
    // иначе удаление унаследует тело и метод ещё не отправленной записи.
    const key = `${task.method}:${task.key}`;
    const queued = queue.get(key);
    if (queued) {
      queued.body = task.body;
      queued.label = task.label;
      return queued.done;
    }

    let resolve!: (outcome: SaveOutcome) => void;
    const done = new Promise<SaveOutcome>((settle) => {
      resolve = settle;
    });
    queue.set(key, { ...task, done, resolve });
    notify();
    void drain();
    return done;
  }

  async function drain(): Promise<void> {
    if (running) return;
    running = true;
    notify();

    try {
      while (queue.size > 0) {
        const entry = queue.entries().next().value;
        if (!entry) break;
        const [key, task] = entry;
        queue.delete(key);
        const outcome = await send(task);
        task.resolve(outcome);
        notify();
      }
    } finally {
      running = false;
      notify();
      for (const waiter of [...waiters]) waiter();
      waiters.clear();
    }
  }

  async function send(task: SaveTask): Promise<SaveOutcome> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await request(task.url, {
          method: task.method,
          headers: { 'content-type': 'application/json' },
          body: task.body === undefined ? undefined : JSON.stringify(task.body)
        });

        if (!response.ok) {
          const detail = await response.text().catch(() => '');
          throw new Error(`HTTP ${response.status}${detail ? `: ${detail.trim()}` : ''}`);
        }

        savedAt = Date.now();
        if (task.after) task.after();
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= retryDelays.length) {
          failed.push({ ...task, error: message });
          onError?.(task, error instanceof Error ? error : new Error(message));
          return { ok: false, error: message };
        }
        await sleep(retryDelays[attempt] ?? 0);
      }
    }
  }

  const api: Saver = {
    node(projectId, levelId, node) {
      return enqueue({
        key: `node:${projectId}/${levelId}/${node.id}`,
        method: 'PUT',
        url: url(`projects/${segment(projectId)}/levels/${segment(levelId)}/nodes/${segment(node.id)}`),
        body: node,
        label: `узел ${node.id}`,
        after: () => dropLevel(projectId, levelId)
      });
    },

    content(projectId, levelId, nodeId, entry, text) {
      const file = entry.replace(/^content\//, '');
      return enqueue({
        key: `content:${projectId}/${levelId}/${nodeId}/${file}`,
        method: 'PUT',
        url: `data/${segment(projectId)}/levels/${segment(levelId)}/nodes/${segment(nodeId)}/content/${segment(file)}`,
        body: { content: text },
        label: `содержимое ${nodeId}/${file}`,
        after: () => dropLevel(projectId, levelId)
      });
    },

    removeNode(projectId, levelId, nodeId) {
      return enqueue({
        key: `node:${projectId}/${levelId}/${nodeId}`,
        method: 'DELETE',
        url: url(`projects/${segment(projectId)}/levels/${segment(levelId)}/nodes/${segment(nodeId)}`),
        body: undefined,
        label: `удаление ${nodeId}`,
        after: () => dropLevel(projectId, levelId)
      });
    },

    edges(projectId, levelId, edges) {
      return enqueue({
        key: `edges:${projectId}/${levelId}`,
        method: 'PUT',
        url: url(`projects/${segment(projectId)}/levels/${segment(levelId)}/edges`),
        body: { edges },
        label: `связи ${levelId}`,
        after: () => dropLevel(projectId, levelId)
      });
    },

    level(projectId, levelId, level) {
      return enqueue({
        key: `level:${projectId}/${levelId}`,
        method: 'PUT',
        url: url(`projects/${segment(projectId)}/levels/${segment(levelId)}`),
        body: level,
        label: `уровень ${levelId}`,
        after: () => dropLevel(projectId, levelId)
      });
    },

    createLevel(projectId, level) {
      return enqueue({
        key: `newlevel:${projectId}/${level.id}`,
        method: 'POST',
        url: url(`projects/${segment(projectId)}/levels`),
        body: level,
        label: `новый уровень ${level.id}`,
        after: () => dropProject(projectId)
      });
    },

    /** Удаление уровня целиком: откат свёртки в группу. */
    removeLevel(projectId, levelId) {
      return enqueue({
        key: `rmlevel:${projectId}/${levelId}`,
        method: 'DELETE',
        url: url(`projects/${segment(projectId)}/levels/${segment(levelId)}`),
        body: undefined,
        label: `удаление уровня ${levelId}`,
        after: () => dropProject(projectId)
      });
    },

    project(projectId, project) {
      return enqueue({
        key: `project:${projectId}`,
        method: 'PUT',
        url: url(`projects/${segment(projectId)}`),
        body: project,
        label: `манифест ${projectId}`,
        after: () => dropProject(projectId)
      });
    },

    index(projectId, index) {
      return enqueue({
        key: `index:${projectId}`,
        method: 'PUT',
        url: url(`projects/${segment(projectId)}/index`),
        body: index,
        label: `индекс ${projectId}`,
        after: () => dropProject(projectId)
      });
    },

    /**
     * Набор операций одним запросом: сервер применяет их в одной транзакции
     * БД — либо всё, либо ничего. Порядок операций значим: сначала то, на что
     * ссылаются поздние шаги (уровень — раньше своих узлов).
     */
    transaction(projectId, operations) {
      txSeq += 1;
      return enqueue({
        key: `tx:${projectId}/${txSeq}`,
        method: 'POST',
        url: url(`projects/${segment(projectId)}/transaction`),
        body: { operations },
        label: `транзакция: ${operations.length} опер.`,
        after: () => dropProject(projectId)
      });
    },

    /** Ждёт, пока очередь опустеет. Команды правки вызывают перед откатом. */
    flush() {
      if (!running && queue.size === 0) return Promise.resolve();
      return new Promise((resolve) => waiters.add(resolve));
    },

    status: snapshot,

    failed() {
      return [...failed];
    },

    /** Повтор для задач, которые не прошли три попытки. */
    retryFailed() {
      const tasks = failed.splice(0, failed.length);
      const results = tasks.map((task) => enqueue({ ...task }));
      notify();
      return Promise.all(results);
    }
  };

  return api;
}
