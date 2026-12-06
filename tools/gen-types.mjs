import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Генерация типов домена из JSON-схем: shared/types/domain.ts.
 *  Схемы — источник истины, типы не пишутся параллельно (план v1.5, шаг 16).
 *  Режим --check: сравнить файл с новой генерацией, ненулевой код при расхождении. */

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(ROOT, 'shared', 'types', 'domain.ts');
const SCHEMAS = ['node', 'edges', 'level', 'project', 'presets'];

// Имена типов: корень — по файлу схемы, вложенные $defs и enum — по таблице.
const ROOT_NAMES = { node: 'Node', edges: 'Edge', level: 'Level', project: 'Project', presets: 'Presets' };
const ROOT_DOCS = { node: 'Node', edges: 'EdgesDoc', level: 'Level', project: 'Project', presets: 'Presets' };
const DEF_NAMES = { port: 'Port', contract: 'Contract', param: 'Param', position: 'Position', endpoint: 'EdgeEndpoint', camera: 'Camera', levelRef: 'LevelRef', preset: 'Preset' };
const ENUM_NAMES = { preset: 'PresetKind', type: 'PortType', effect: 'Effect', boundary: 'Boundary', status: 'TaskStatus' };

const pascal = (value) => value.replace(/(^|-)([a-z])/g, (_, dash, letter) => letter.toUpperCase());
const singular = (value) => (value.endsWith('s') && value.length > 1 ? value.slice(0, -1) : value);

/** Имя вложенной структуры: «РодительПоле» (NodeContent, ParamTarget, PresetPorts). */
function nestedName(base, field, prop) {
  const type = Array.isArray(prop.type) ? null : prop.type;
  if (base === pascal(singular(field))) return base;
  if (type === 'object' && prop.properties) return pascal(base + pascal(field));
  if (type === 'array' && prop.items?.properties) return pascal(base + pascal(singular(field)));
  return null;
}

/** Регистрация имённых структур схемы. Корень схемы не регистрируется (skipSelf):
 *  он выводится отдельно, а его вложенности получают имена от его имени. */
function register(schema, name, defs, skipSelf = false) {
  if (!skipSelf && !defs.has(name)) defs.set(name, schema);
  for (const [field, prop] of Object.entries(schema.properties ?? {})) {
    if (Array.isArray(prop.enum)) prop.enumField = field;
    const nested = nestedName(name, field, prop);
    if (nested) register(prop.type === 'array' ? prop.items : prop, nested, defs);
  }
}

function schemaType(schema, defs, enums, hint) {
  if (schema.$ref) {
    const key = schema.$ref.split('/').pop();
    return DEF_NAMES[key] ?? pascal(key);
  }
  if (Array.isArray(schema.enum)) {
    if (schema.enum.every((item) => typeof item === 'string')) {
      const name = ENUM_NAMES[schema.enumField] ?? pascal(schema.enumField ?? '');
      const values = [...schema.enum].sort();
      if (name) enums.set(name, values);
      return name;
    }
    return schema.enum.map((item) => JSON.stringify(item)).join(' | ');
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return types.map((one) => {
    if (one === 'string') return 'string';
    if (one === 'number' || one === 'integer') return 'number';
    if (one === 'boolean') return 'boolean';
    if (one === 'null') return 'null';
    if (one === 'object') return schema.properties ? (hint ?? 'Record<string, unknown>') : 'unknown';
    if (one === 'array') return `${schemaType(schema.items ?? {}, defs, enums, hint)}[]`;
    return 'unknown';
  }).join(' | ');
}

function renderInterface(name, schema, enums, base) {
  const lines = Object.entries(schema.properties ?? {}).map(([key, prop]) => {
    const field = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
    const optional = (schema.required ?? []).includes(key) ? '' : '?';
    return `  ${field}${optional}: ${schemaType(prop, null, enums, nestedName(base ?? name, key, prop))};`;
  });
  return `export interface ${name} {\n${lines.join('\n')}\n}`;
}

function generate(schemas) {
  const defs = new Map();
  const enums = new Map();

  for (const [file, schema] of Object.entries(schemas)) {
    for (const [key, def] of Object.entries(schema.$defs ?? {})) {
      register(def, DEF_NAMES[key] ?? pascal(key), defs);
    }
    register(schema, ROOT_NAMES[file], defs, true);
  }

  // Сначала структуры — они наполняют enums побочным проходом по свойствам.
  const structures = [...defs].map(([name, def]) => renderInterface(name, def, enums));
  for (const [file, schema] of Object.entries(schemas)) {
    structures.push(renderInterface(ROOT_DOCS[file], schema, enums, ROOT_NAMES[file]));
  }
  // Перечисления наверх, структуры ниже: читается сверху вниз.
  const types = [...enums].sort(([a], [b]) => a.localeCompare(b))
    .map(([name, values]) => `export type ${name} = ${values.map((item) => JSON.stringify(item)).join(' | ')};`);
  return `// Автогенерация из shared/schema/*.schema.json (tools/gen-types.mjs). Не править руками.

${types.join('\n')}

${structures.join('\n\n')}\n`;
}

const schemas = {};
for (const name of SCHEMAS) {
  schemas[name] = JSON.parse(await readFile(join(ROOT, 'shared', 'schema', `${name}.schema.json`), 'utf8'));
}
const generated = generate(schemas);

if (process.argv.includes('--check')) {
  const current = await readFile(OUT, 'utf8');
  if (current !== generated) {
    console.log('domain.ts расходится со схемами — запусти node tools/gen-types.mjs');
    process.exitCode = 1;
  } else {
    console.log('domain.ts соответствует схемам');
  }
} else {
  await mkdir(join(ROOT, 'shared', 'types'), { recursive: true });
  await writeFile(OUT, generated);
  console.log(`записан ${OUT}`);
}
