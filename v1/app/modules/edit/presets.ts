import type { Effect, Node, Port, PortType, Position, Preset } from '@shared/types/domain.ts';

/**
 * Каталог пресетов: из чего собирают уровень.
 *
 * Список живёт в shared/presets/presets.json (ADR-0006) — здесь только
 * загрузка и материализация. Пресет задаёт заготовку — иконку, цвет,
 * поведение и порты. Контракт можно править после вставки, поэтому
 * входы и выходы минимальные.
 */
let pending: Promise<Preset[]> | null = null;
let list: Preset[] = [];

/** Грузит каталог один раз; повторные вызовы получают тот же промис. */
export function loadPresets(): Promise<Preset[]> {
  if (!pending) {
    pending = fetch('/shared/presets/presets.json')
      .then((response) => {
        if (!response.ok) throw new Error(`каталог пресетов недоступен: ${response.status}`);
        return response.json() as Promise<{ presets: Preset[] }>;
      })
      .then((data) => {
        list = data.presets;
        return list;
      });
  }
  return pending;
}

/** Загруженный список; до первой загрузки пуст. */
export function presetsList(): Preset[] {
  return list;
}

export function blankNode(presetId: string, { id, position }: { id: string; position: Position }): Node {
  if (list.length === 0) throw new Error('каталог пресетов ещё не загружен');
  const spec = list.find((item) => item.id === presetId) ?? list[0];
  if (!spec) throw new Error(`пресет не найден: ${presetId}`);

  const ports = (side: 'in' | 'out', count: number): Port[] =>
    Array.from({ length: count }, (_, index) => ({
      id: `${id}-${side === 'in' ? 'i' : 'o'}${index + 1}`,
      name: `${side === 'in' ? 'вход' : 'выход'} ${index + 1}`,
      type: 'any' as PortType
    }));

  const effect: Effect = spec.effect;

  return {
    id,
    title: spec.title,
    preset: (spec.preset ?? spec.id) as Node['preset'],
    ...(spec.role ? { role: spec.role } : {}),
    ...(spec.fields ? { fields: spec.fields.map((field) => ({ ...field })) } : {}),
    contract: { in: ports('in', spec.ports.in), out: ports('out', spec.ports.out) },
    params: [],
    content: {},
    behavior: { effect, deterministic: true },
    view: { icon: spec.icon, color: spec.color },
    childLevel: null,
    position
  };
}
