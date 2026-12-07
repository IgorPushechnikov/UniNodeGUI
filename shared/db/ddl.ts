import type { Field } from '../types/domain.ts';

/**
 * Генератор DDL карточки таблицы: поля узла данных в SQL SQLite.
 *
 * Один источник для клиента (предпросмотр в инспекторе) и сервера
 * (исполнение на живой базе через /db/apply). SQLite-специфика:
 *   - `REFERENCES <таблица>` без колонки ссылается на первичный ключ цели;
 *   - смену типа/ключа/ссылки у существующей колонки ALTER не умеет —
 *     это перестройка таблицы (rebuild), см. planTableOps.
 */

const QUOTED = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export interface TableOp {
  kind: 'create' | 'alter' | 'rebuild';
  /** Готовые SQL-операторы по порядку. */
  statements: string[];
  /** Человекочитаемое описание для протокола и тоста. */
  summary: string;
}

/** CREATE TABLE из полей: PK в определениях колонок, FK как REFERENCES. */
export function createTableSql(table: string, fields: Field[]): string {
  const defs = fields.map((field) => {
    const parts = [`  ${QUOTED(field.name)} ${field.type}`];
    if (field.pk) parts.push('PRIMARY KEY');
    if (field.fk) parts.push(`REFERENCES ${QUOTED(field.fk)}`);
    return parts.join(' ');
  });
  return `CREATE TABLE ${QUOTED(table)} (\n${defs.join(',\n')}\n);`;
}

/** Колонки живой таблицы в форме Field — для сравнения с полями карточки. */
export interface LiveColumn {
  name: string;
  type: string;
  pk: boolean;
}

export interface LiveFk {
  from: string;
  table: string;
}

/** План применения: что делать с живой таблицей, чтобы совпасть с полями. */
export function planTableOps(table: string, live: LiveColumn[], liveFks: LiveFk[], fields: Field[]): TableOp {
  const liveByName = new Map(live.map((column) => [column.name, column]));
  const fkByColumn = new Map(liveFks.map((fk) => [fk.from, fk.table]));
  const nextByName = new Map(fields.map((field) => [field.name, field]));

  // Таблицы нет — создать целиком.
  if (live.length === 0) {
    return { kind: 'create', statements: [createTableSql(table, fields)], summary: `создана таблица ${table}` };
  }

  // Совпадение по именам: что добавить, что убрать, что перестроить.
  const added = fields.filter((field) => !liveByName.has(field.name));
  const dropped = live.filter((column) => !nextByName.has(column.name));
  const changed = fields.filter((field) => {
    const column = liveByName.get(field.name);
    if (!column) return false;
    return (
      column.type.toUpperCase() !== field.type.toUpperCase() ||
      Boolean(field.pk) !== column.pk ||
      (field.fk ?? null) !== (fkByColumn.get(field.name) ?? null)
    );
  });

  // Переименование: ровно одна убранная и одна добавленная на том же месте
  // с тем же типом — ALTER RENAME, а не потеря данных (drop + add).
  const renames: { from: string; to: string }[] = [];
  if (added.length === 1 && dropped.length === 1 && changed.length === 0) {
    const from = dropped[0];
    const to = added[0];
    if (from && to && from.type.toUpperCase() === to.type.toUpperCase()) {
      const fromIndex = live.findIndex((column) => column.name === from.name);
      const toIndex = fields.findIndex((field) => field.name === to.name);
      if (fromIndex === toIndex) {
        renames.push({ from: from.name, to: to.name });
      }
    }
  }

  // Перестройка нужна, если изменились тип/ключ/ссылка существующей колонки
  // либо переименование не распозналось (сложная правка сразу в нескольких местах).
  if (changed.length > 0 || (dropped.length > 0 && added.length > dropped.length) || (dropped.length > 0 && renames.length === 0)) {
    const statements = rebuildSql(table, fields, liveByName);
    const parts = [];
    if (changed.length > 0) parts.push(`изменены ${changed.map((field) => field.name).join(', ')}`);
    if (dropped.length > 0) parts.push(`убраны ${dropped.map((column) => column.name).join(', ')}`);
    if (added.length > 0) parts.push(`добавлены ${added.map((field) => field.name).join(', ')}`);
    return { kind: 'rebuild', statements, summary: `таблица ${table} перестроена: ${parts.join('; ')}` };
  }

  const statements: string[] = [];
  const parts: string[] = [];
  for (const rename of renames) {
    statements.push(`ALTER TABLE ${QUOTED(table)} RENAME COLUMN ${QUOTED(rename.from)} TO ${QUOTED(rename.to)};`);
    parts.push(`${rename.from} → ${rename.to}`);
  }
  for (const column of dropped) {
    if (renames.some((rename) => rename.from === column.name)) continue;
    statements.push(`ALTER TABLE ${QUOTED(table)} DROP COLUMN ${QUOTED(column.name)};`);
    parts.push(`убрано ${column.name}`);
  }
  for (const field of added) {
    if (renames.some((rename) => rename.to === field.name)) continue;
    const def = [QUOTED(field.name), field.type];
    // ALTER ADD COLUMN не даёт PRIMARY KEY: ключевые изменения идут перестройкой,
    // до сюда добавленное поле доходит только без pk.
    if (field.fk) def.push(`REFERENCES ${QUOTED(field.fk)}`);
    statements.push(`ALTER TABLE ${QUOTED(table)} ADD COLUMN ${def.join(' ')};`);
    parts.push(`добавлено ${field.name}`);
  }
  return { kind: 'alter', statements, summary: `таблица ${table}: ${parts.join('; ')}` };
}

/** Перестройка: новая таблица, перенос строк, замена. Порты FK на время
 *  перестройки выключаются — SQLite не даёт менять внешние ключи на лету.
 *  Переносятся только колонки, живущие в обеих версиях. */
function rebuildSql(table: string, fields: Field[], liveByName: Map<string, LiveColumn>): string[] {
  const quoted = QUOTED(table);
  const tmp = `${table}__rebuild`;
  const common = fields.filter((field) => liveByName.has(field.name));
  const columns = common.map((field) => QUOTED(field.name)).join(', ');
  return [
    'PRAGMA foreign_keys = OFF;',
    'BEGIN;',
    createTableSql(tmp, fields),
    `INSERT INTO ${QUOTED(tmp)} (${columns}) SELECT ${columns} FROM ${quoted};`,
    `DROP TABLE ${quoted};`,
    `ALTER TABLE ${QUOTED(tmp)} RENAME TO ${quoted};`,
    'COMMIT;',
    'PRAGMA foreign_keys = ON;'
  ];
}
