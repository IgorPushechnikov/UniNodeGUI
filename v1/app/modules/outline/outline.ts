import { paths } from '../../boot/paths.ts';
import type { Node } from '@shared/types/domain.ts';

/**
 * Структура файла для дерева «Структура»: лёгкий построчный сканер
 * содержимого узла. Без парсера — только начала строк, поэтому сканер
 * быстрый и не падает на частичном тексте.
 */

export interface OutlineItem {
  kind: 'import' | 'function' | 'class' | 'type' | 'const' | 'table' | 'field' | 'style' | 'script' | 'anchor';
  label: string;
  /** Номер строки (с единицы); 0 — позиции в тексте нет (поля карточки БД). */
  line: number;
}

export const OUTLINE_KIND_LABEL: Record<OutlineItem['kind'], string> = {
  import: 'импорт',
  function: 'функция',
  class: 'класс',
  type: 'тип',
  const: 'константа',
  table: 'таблица',
  field: 'поле',
  style: 'стили',
  script: 'скрипт',
  anchor: 'якорь'
};

const RE_TS_IMPORT = /^\s*import\s+(?:.+?\s+from\s+)?["']([^"']+)["']/;
const RE_TS_FUNCTION = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/;
const RE_TS_CLASS = /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const RE_TS_TYPE = /^\s*(?:export\s+)?(?:interface|enum)\s+([A-Za-z_$][\w$]*)/;
const RE_TS_ALIAS = /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/;
const RE_TOP_CONST = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/;
const RE_LUA_FUNCTION = /^\s*(?:local\s+)?function\s+([\w.:]+)/;
const RE_SQL_TABLE = /create\s+table\s+(?:if\s+not\s+exists\s+)?["`[]?([\w-]+)/i;
const RE_HTML_ANCHOR = /\sid="([^"]+)"/;

/** Скан содержимого по расширению имени файла. */
export function scanOutline(fileName: string, text: string): OutlineItem[] {
  const ext = fileName.includes('.') ? (fileName.split('.').pop() ?? '').toLowerCase() : '';
  const items: OutlineItem[] = [];
  const add = (kind: OutlineItem['kind'], label: string, index: number): void => {
    const clean = label.trim();
    if (clean) items.push({ kind, label: clean, line: index + 1 });
  };
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    if (ext === 'ts' || ext === 'tsx' || ext === 'js' || ext === 'mjs') {
      let m = line.match(RE_TS_IMPORT);
      if (m) {
        add('import', m[1] ?? '', i);
        continue;
      }
      m = line.match(RE_TS_FUNCTION);
      if (m) {
        add('function', m[1] ?? '', i);
        continue;
      }
      m = line.match(RE_TS_CLASS);
      if (m) {
        add('class', m[1] ?? '', i);
        continue;
      }
      m = line.match(RE_TS_TYPE);
      if (m) {
        add('type', m[1] ?? '', i);
        continue;
      }
      m = line.match(RE_TS_ALIAS);
      if (m) {
        add('type', m[1] ?? '', i);
        continue;
      }
      m = line.match(RE_TOP_CONST);
      if (m) add('const', m[1] ?? '', i);
    } else if (ext === 'lua') {
      const m = line.match(RE_LUA_FUNCTION);
      if (m) add('function', m[1] ?? '', i);
    } else if (ext === 'sql') {
      const m = line.match(RE_SQL_TABLE);
      if (m) add('table', m[1] ?? '', i);
    } else if (ext === 'html') {
      if (/<style[\s>]/.test(line)) add('style', 'стили', i);
      if (/<script[\s>]/.test(line)) add('script', 'скрипт', i);
      const m = line.match(RE_HTML_ANCHOR);
      if (m) add('anchor', `#${m[1]}`, i);
    }
  }
  return items;
}

/** Чтение текста с таймаутом и одним повтором: зависший запрос (фильтр
 *  антивируса, сокет) не должен навсегда оставлять структуру в «чтение…». */
async function loadTextBounded(url: URL, ms = 3000): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${url.pathname}`);
      return await response.text();
    } catch (error) {
      if (attempt === 1) throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('попытки кончились');
}

/** Структура узла для дерева: карточка БД — поля, файл — скан текста из node_files. */
export async function loadOutline(projectId: string, levelId: string, nodeId: string): Promise<OutlineItem[]> {
  const doc = JSON.parse(await loadTextBounded(paths.node(projectId, levelId, nodeId))) as Node;
  if (doc.fields && doc.fields.length > 0) {
    const slug = doc.id.match(/^data-[a-z0-9-]+--([a-z0-9-]+)$/)?.[1] ?? doc.title;
    const items: OutlineItem[] = [{ kind: 'table', label: slug, line: 0 }];
    for (const item of doc.fields) items.push({ kind: 'field', label: `${item.name} ${item.type}`, line: 0 });
    return items;
  }
  const entry = doc.content?.entry;
  if (!entry) return [];
  const text = await loadTextBounded(paths.content(projectId, levelId, nodeId, entry));
  return scanOutline(entry, text);
}
