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
  limit: number;
  percent: number;
  folded: number;
  edges: number;
  ok: boolean;
}

export function budgetReport(state: Pick<AppState, 'nodes' | 'edges'>): BudgetReport {
  const limit = 60;
  const rendered = state.nodes.length;
  return {
    rendered,
    limit,
    percent: Math.round((rendered / limit) * 100),
    folded: state.nodes.filter((node) => node.childLevel).length,
    edges: state.edges.length,
    ok: rendered <= limit
  };
}
