import { dropLevel, dropProject } from './load.js';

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function segment(value) {
  return encodeURIComponent(String(value));
}

export function createSaver(options = {}) {
  const {
    base = globalThis.location?.origin ?? 'http://localhost:8080',
    fetchImpl,
    retryDelays = RETRY_DELAYS,
    onStatus,
    onError
  } = options;

  const request = fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const queue = new Map();
  const failed = [];
  const waiters = new Set();
  let running = false;
  let savedAt = null;
  let txSeq = 0;

  const snapshot = () => ({
    state: failed.length > 0 ? 'error' : running || queue.size > 0 ? 'saving' : 'idle',
    pending: queue.size + (running ? 1 : 0),
    failed: failed.length,
    savedAt
  });

  function notify() {
    onStatus?.(snapshot());
  }

  function url(path) {
    return new URL(`/api/${path}`, base).href;
  }

  function enqueue(task) {
    // Ключ склейки учитывает метод: PUT и DELETE одного узла — разные операции,
    // иначе удаление унаследует тело и метод ещё не отправленной записи.
    const key = `${task.method}:${task.key}`;
    const queued = queue.get(key);
    if (queued) {
      queued.body = task.body;
      queued.label = task.label;
      return queued.done;
    }

    let resolve;
    const done = new Promise((settle) => {
      resolve = settle;
    });
    queue.set(key, { ...task, done, resolve });
    notify();
    void drain();
    return done;
  }

  async function drain() {
    if (running) return;
    running = true;
    notify();

    try {
      while (queue.size > 0) {
        const [key, task] = queue.entries().next().value;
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

  async function send(task) {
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
        if (attempt >= retryDelays.length) {
          failed.push({ ...task, error: error.message });
          onError?.(task, error);
          return { ok: false, error: error.message };
        }
        await sleep(retryDelays[attempt]);
      }
    }
  }

  const api = {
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
      const results = tasks.map((task) => enqueue({ ...task, done: undefined, resolve: undefined }));
      notify();
      return Promise.all(results);
    }
  };

  return api;
}
