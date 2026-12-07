import type { Contract, Field, Node } from '@shared/types/domain.ts';

/**
 * Каталог шаблонов конструктора БД: из чего собирают карточки таблиц.
 *
 * Список живёт в shared/presets/db-templates.json — здесь только
 * загрузка и материализация, как у пресетов узлов. Поля и таблицы
 * применяются к карточкам узлов данных (role=data) в инспекторе;
 * индексы и триггеры — заготовки SQL до записи DDL в живую базу.
 */
export interface DbTemplateItem {
  id: string;
  title: string;
  description: string;
  field?: Field;
  fields?: Field[];
  sql?: string;
}

export interface DbTemplateCategory {
  id: string;
  title: string;
  items: DbTemplateItem[];
}

export interface DbCatalog {
  format: string;
  categories: DbTemplateCategory[];
}

let pending: Promise<DbCatalog> | null = null;
let catalog: DbCatalog | null = null;

/** Грузит каталог один раз; повторные вызовы получают тот же промис. */
export function loadDbTemplates(): Promise<DbCatalog> {
  if (!pending) {
    pending = fetch('/shared/presets/db-templates.json')
      .then((response) => {
        if (!response.ok) throw new Error(`каталог шаблонов БД недоступен: ${response.status}`);
        return response.json() as Promise<DbCatalog>;
      })
      .then((data) => {
        catalog = data;
        return data;
      });
  }
  return pending;
}

/** Загруженный каталог; до первой загрузки null. */
export function dbCatalog(): DbCatalog | null {
  return catalog;
}

/** Элемент по категории и id; null, если каталог ещё не загружен. */
export function templateItem(categoryId: string, itemId: string): DbTemplateItem | null {
  return (
    catalog?.categories
      .find((category) => category.id === categoryId)
      ?.items.find((item) => item.id === itemId) ?? null
  );
}

/**
 * Контракт карточки таблицы из списка полей: PK-поля — выходы,
 * FK-поля — входы. Без PK остаётся сводный выход «строки».
 * Соответствует раскладке build-graph: имена портов — имена колонок.
 */
export function contractForTable(nodeId: string, fields: Field[]): Contract {
  const pk = fields.filter((field) => field.pk);
  const out = pk.length > 0
    ? pk.map((field, index) => ({ id: `${nodeId}-o${index + 1}`, name: field.name, type: 'any' as const }))
    : [{ id: `${nodeId}-o1`, name: 'строки', type: 'any' as const }];
  const inPorts = fields
    .filter((field) => field.fk)
    .map((field, index) => ({ id: `${nodeId}-i${index + 1}`, name: field.name, type: 'any' as const }));
  return { in: inPorts, out };
}

/** Патч узла: применить поле-шаблон к карточке таблицы. */
export function patchWithField(node: Node, field: Field): Partial<Node> {
  const fields = [...(node.fields ?? []), field];
  return { fields, contract: contractForTable(node.id, fields) };
}

/** Патч узла: применить шаблон таблицы — поля заменяются целиком. */
export function patchWithTable(node: Node, fields: Field[]): Partial<Node> {
  return { fields: [...fields], contract: contractForTable(node.id, [...fields]) };
}
