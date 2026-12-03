/** Бюджет кадра: сколько узлов держим на экране и какую детализацию включаем. */
export const LOD_LABEL = {
  minimal: 'контуры',
  compact: 'кратко',
  full: 'полная'
};

export function lodFor(zoom) {
  if (zoom < 0.3) return 'minimal';
  if (zoom < 0.5) return 'compact';
  return 'full';
}

export function budgetReport(state) {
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
