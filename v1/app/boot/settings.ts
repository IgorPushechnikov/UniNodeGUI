/**
 * Пользовательские настройки: машинно-локальный settings.json через /api/settings
 * (ADR-0008). Настройки вида, закладки и открытые вкладки переживают сброс
 * профиля браузера. Кэш один на страницу: loadSettings() зовётся один раз при
 * загрузке, дальше чтение синхронное, запись — через saveSettings().
 */
import { applyPreferences, DEFAULT_PREFERENCES } from '../shell/preferences.ts';
import type { Preferences } from '../shell/preferences.ts';

export interface Settings {
  preferences: Preferences;
  bookmarks: string[];
  /** Открытые вкладки: ключ — идентификатор проекта. */
  openTabs: Record<string, string[]>;
}

let cache: Settings | null = null;

export function getSettings(): Settings {
  if (!cache) throw new Error('настройки ещё не загружены — сначала loadSettings()');
  return cache;
}

/** Читает settings.json; файла нет — настройки по умолчанию и признак fresh. */
export async function loadSettings(): Promise<{ settings: Settings; fresh: boolean }> {
  try {
    const response = await fetch('/api/settings', { cache: 'no-store' });
    const body = await response.json();
    const raw = body?.settings;
    if (!raw || typeof raw !== 'object') {
      cache = { preferences: { ...DEFAULT_PREFERENCES }, bookmarks: [], openTabs: {} };
      return { settings: cache, fresh: true };
    }
    cache = normalize(raw);
    return { settings: cache, fresh: false };
  } catch {
    cache = { preferences: { ...DEFAULT_PREFERENCES }, bookmarks: [], openTabs: {} };
    return { settings: cache, fresh: true };
  }
}

function normalize(raw: Record<string, unknown>): Settings {
  const preferences = { ...DEFAULT_PREFERENCES, ...(raw.preferences as Partial<Preferences> | undefined) };
  const bookmarks = Array.isArray(raw.bookmarks) ? raw.bookmarks.filter((id): id is string => typeof id === 'string') : [];
  const openTabs: Record<string, string[]> = {};
  if (raw.openTabs && typeof raw.openTabs === 'object') {
    for (const [project, tabs] of Object.entries(raw.openTabs as Record<string, unknown>)) {
      if (Array.isArray(tabs)) openTabs[project] = tabs.filter((id): id is string => typeof id === 'string');
    }
  }
  return { preferences, bookmarks, openTabs };
}

/** Патч к настройкам вида: правит кэш, применяет к документу, пишет файл. */
export function patchPreferences(patch: Partial<Preferences>): void {
  const settings = getSettings();
  settings.preferences = { ...settings.preferences, ...patch };
  applyPreferences(settings.preferences);
  void saveSettings();
}

export async function saveSettings(): Promise<void> {
  if (!cache) return;
  try {
    await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cache)
    });
  } catch {
    // сервер недоступен — настройки живут до перезагрузки в кэше
  }
}

const LEGACY_PREFERENCES_KEY = 'uninode.settings.v1';
const LEGACY_BOOKMARKS_KEY = 'uninode.bookmarks.v1';
const LEGACY_TABS_KEY = 'uninode.tabs.v1';

/**
 * Однократный перенос из старых localStorage/sessionStorage ключей при первом
 * запуске (файл настроек ещё не создан). После переноса ключи удаляются.
 */
export function importLegacySettings(settings: Settings): boolean {
  let changed = false;
  try {
    const raw = localStorage.getItem(LEGACY_PREFERENCES_KEY);
    if (raw) {
      settings.preferences = { ...settings.preferences, ...JSON.parse(raw) };
      changed = true;
    }
  } catch {
    // битый ключ игнорируем
  }
  try {
    const raw = localStorage.getItem(LEGACY_BOOKMARKS_KEY);
    const list = raw ? JSON.parse(raw) : null;
    if (Array.isArray(list)) {
      settings.bookmarks = list.filter((id): id is string => typeof id === 'string');
      changed = true;
    }
  } catch {
    // битый ключ игнорируем
  }
  try {
    const raw = sessionStorage.getItem(LEGACY_TABS_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    if (saved && typeof saved.projectId === 'string' && Array.isArray(saved.tabs)) {
      settings.openTabs[saved.projectId] = saved.tabs.filter((id: unknown): id is string => typeof id === 'string');
      changed = true;
    }
  } catch {
    // битый ключ игнорируем
  }
  return changed;
}

/** Старые ключи больше не читаются: чистим, чтобы не тянулись при отладке. */
export function dropLegacySettings(): void {
  localStorage.removeItem(LEGACY_PREFERENCES_KEY);
  localStorage.removeItem(LEGACY_BOOKMARKS_KEY);
  sessionStorage.removeItem(LEGACY_TABS_KEY);
}
