/**
 * Минимальный валидатор JSON Schema — ровно то подмножество, которое
 * используют схемы shared/schema: type, required, properties,
 * additionalProperties, items, enum, const, minLength, pattern,
 * minItems, minimum, exclusiveMinimum и локальные $ref.
 *
 * Полная библиотека здесь не нужна: схемы свои, зависимостей в проекте нет.
 */
export function validate(schema, data) {
  const errors = [];
  check(schema, data, schema, '', errors);
  return errors;
}

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function matchesType(value, type) {
  const actual = typeOf(value);
  if (type === 'number') return actual === 'number' || actual === 'integer';
  return actual === type;
}

function resolveRef(ref, root) {
  if (!ref.startsWith('#/')) return null;
  return ref
    .slice(2)
    .split('/')
    .reduce((node, key) => (node === undefined || node === null ? null : node[key]), root);
}

function where(path) {
  return path || 'корень';
}

function check(schema, value, root, path, errors) {
  if (!schema || typeof schema !== 'object') return;

  if (schema.$ref) {
    const target = resolveRef(schema.$ref, root);
    if (target) check(target, value, root, path, errors);
    return;
  }

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(value, type))) {
      errors.push(`${where(path)}: ожидался ${types.join(' или ')}, пришло ${typeOf(value)}`);
      return;
    }
  }

  if ('const' in schema && value !== schema.const) {
    errors.push(`${where(path)}: ожидалось ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${where(path)}: допустимо ${schema.enum.join(', ')}`);
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${where(path)}: короче ${schema.minLength}`);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${where(path)}: не подходит под образец ${schema.pattern}`);
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${where(path)}: меньше ${schema.minimum}`);
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      errors.push(`${where(path)}: должно быть больше ${schema.exclusiveMinimum}`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${where(path)}: меньше ${schema.minItems} элементов`);
    }
    if (schema.items) {
      value.forEach((item, index) => check(schema.items, item, root, `${path}[${index}]`, errors));
    }
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${path ? `${path}.` : ''}${key}: обязательное поле`);
    }
    const properties = schema.properties ?? {};
    for (const [key, item] of Object.entries(value)) {
      const at = path ? `${path}.${key}` : key;
      if (properties[key]) check(properties[key], item, root, at, errors);
      else if (schema.additionalProperties === false) errors.push(`${at}: лишнее поле`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        check(schema.additionalProperties, item, root, at, errors);
      }
    }
  }
}
