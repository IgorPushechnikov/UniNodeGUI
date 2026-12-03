/**
 * Каталог пресетов: из чего собирают уровень.
 *
 * Пресет задаёт только заготовку — иконку, цвет, поведение и порты.
 * Контракт можно править после вставки, поэтому входы и выходы здесь
 * минимальные: операция получает один вход и один выход.
 */
export const PRESETS = [
  { id: 'op', title: 'Операция', icon: '⚙', color: 'op', effect: 'pure', in: 1, out: 1 },
  { id: 'lua', title: 'Скрипт lua', icon: 'ƒ', color: 'lua', effect: 'pure', in: 1, out: 1 },
  { id: 'ai', title: 'Внешний вызов', icon: '✦', color: 'ai', effect: 'ext', in: 1, out: 1 },
  { id: 'const', title: 'Константа', icon: '=', color: 'const', effect: 'pure', in: 0, out: 1 },
  { id: 'note', title: 'Заметка', icon: '✎', color: 'note', effect: 'pure', in: 0, out: 0 },
  { id: 'merge', title: 'Объединение', icon: '⋈', color: 'merge', effect: 'pure', in: 2, out: 1 }
];

export function blankNode(presetId, { id, position }) {
  const spec = PRESETS.find((item) => item.id === presetId) ?? PRESETS[0];
  const ports = (side, count) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${id}-${side === 'in' ? 'i' : 'o'}${index + 1}`,
      name: `${side === 'in' ? 'вход' : 'выход'} ${index + 1}`,
      type: 'any'
    }));

  return {
    id,
    title: spec.title,
    preset: spec.id,
    contract: { in: ports('in', spec.in), out: ports('out', spec.out) },
    params: [],
    content: {},
    behavior: { effect: spec.effect, deterministic: true },
    view: { icon: spec.icon, color: spec.color },
    childLevel: null,
    position
  };
}
