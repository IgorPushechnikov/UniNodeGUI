import type { AppState } from '../../state.ts';

/** Бюджет кадра: сколько узлов держим на экране и какую детализацию включаем. */
export type Lod = 'minimal' | 'compact' | 'full';

export const LOD_LABEL: Record<Lod, string> = {
  minimal: 'контуры',
  compact: 'кратко',
  full: 'полная'
};

export function lodFor(zoom: number): Lod {
  if (zoom < 0.3) return 'minimal';
  if (zoom < 0.5) return 'compact';
  return 'full';
}

export interface BudgetReport {
  rendered: number;
  folded: number;
  edges: number;
}

/**
 * Счётчики уровня для статусбара. Жёсткого лимита узлов нет: детализация
 * регулируется LOD по зуму, а тяжесть холста показывает FPS, не константа.
 */
export function budgetReport(state: Pick<AppState, 'nodes' | 'edges'>): BudgetReport {
  return {
    rendered: state.nodes.length,
    folded: state.nodes.filter((node) => node.childLevel).length,
    edges: state.edges.length
  };
}
