/**
 * Каталог пресетов: из чего собирают уровень.
 *
 * Список живёт в shared/presets/presets.json (ADR-0006) — здесь только
 * загрузка и материализация. Пресет задаёт заготовку — иконку, цвет,
 * поведение и порты. Контракт можно править после вставки, поэтому
 * входы и выходы минимальные.
 */
let pending = null;
let list = [];

/** Грузит каталог один раз; повторные вызовы получают тот же промис. */
export function loadPresets() {
  if (!pending) {
    pending = fetch('/shared/presets/presets.json')
      .then((response) => {
        if (!response.ok) throw new Error(`каталог пресетов недоступен: ${response.status}`);
        return response.json();
      })
      .then((data) => {
        list = data.presets;
        return list;
      });
  }
  return pending;
}

/** Загруженный список; до первой загрузки пуст. */
export function presetsList() {
  return list;
}

export function blankNode(presetId, { id, position }) {
  if (list.length === 0) throw new Error('каталог пресетов ещё не загружен');
  const spec = list.find((item) => item.id === presetId) ?? list[0];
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
    contract: { in: ports('in', spec.ports.in), out: ports('out', spec.ports.out) },
    params: [],
    content: {},
    behavior: { effect: spec.effect, deterministic: true },
    view: { icon: spec.icon, color: spec.color },
    childLevel: null,
    position
  };
}
