import type { ContractDiff, ContractStatus } from '@shared/facade/index.ts';
import type { Issue } from '@shared/validation/index.ts';
import type { Camera, Contract, Edge, Level, Node, Project } from '@shared/types/domain.ts';

/**
 * Минимальное хранилище состояния: одно дерево и явные подписчики.
 * Компоненты читают состояние целиком и сами решают, что перерисовать.
 */
export interface Store<S extends object> {
  get(): S;
  set(patch: Partial<S> | ((state: S) => Partial<S> | null)): void;
  subscribe(listener: (state: S) => void): () => boolean;
}

export function createStore<S extends object>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<(state: S) => void>();

  return {
    get() {
      return state;
    },
    set(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch;
      if (!next || next === state) return;
      state = { ...state, ...next };
      for (const listener of listeners) listener(state);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

/** Строка индекса проекта: узел с адресом уровня (index.json не хранится в БД). */
export interface IndexEntry {
  id: string;
  level: string;
  title: string;
  preset: string;
  boundary?: string | null;
  /** Роль файлового узла (code/conf/data); у остальных пресетов роли нет. */
  role?: string | null;
  /** Статус задания (планирование, ADR-0009); у групп — хранимый, но показывается свёртка. */
  taskStatus?: string;
}

export interface IndexDoc {
  nodes: IndexEntry[];
}

/** Вычисленный контракт группового узла: статус, расхождение, порты фасада. */
export interface NodeStatus {
  status: ContractStatus;
  diff: ContractDiff;
  derived: Contract;
  error?: string;
}

/** Запись журнала прогона узла-файла (ADR-0009, наблюдение за исполнением). */
export interface RunRecord {
  runId: number;
  nodeId: string;
  levelId: string | null;
  startedAt: string;
  durationMs: number;
  status: 'ok' | 'error' | 'timeout';
  error: string | null;
  log: string | null;
  inbox: unknown[] | null;
  outbox: unknown;
  wired: boolean;
  fed: number;
}

/** Состояние приложения: одно дерево, читается и правится через store. */
export interface AppState {
  projectId: string | null;
  project: Project | null;
  index: IndexDoc | null;
  levelId: string | null;
  level: Level | null;
  nodes: Node[];
  edges: Edge[];
  tabs: string[];
  camera: Camera;
  selectedId: string | null;
  selectedIds: string[];
  statuses: Record<string, NodeStatus>;
  issues: Issue[];
  railTab: string;
  inspectorTab: string;
  search: string;
  /** Фильтр сцены и поиска по статусу задания; '' — без фильтра (ADR-0009). */
  taskFilter: string;
  /** Узел, запущенный последним: подсветка узла и его связей до сброса. */
  ranNode: string | null;
  /** Последний прогон по узлу: статус, ошибка, лог, снимки inbox/outbox. */
  lastRuns: Record<string, RunRecord>;
  /** Узел-страница, открытый в предпросмотре; null — предпросмотр закрыт. */
  previewNode: string | null;
  lod: 'minimal' | 'compact' | 'full';
  bookmarks: string[];
  /** Свёрнутые ветви дерева в «Структуре» (id уровней); сессия, не настройки. */
  treeFolded: string[];
}
