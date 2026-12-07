import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('data/uninode-gui.db', { readOnly: true });
const levels = db.prepare('SELECT level_id, name FROM levels ORDER BY level_id').all();
for (const { level_id, name } of levels) {
  const nodes = db.prepare(`
    SELECT n.node_id, n.title, n.preset, n.boundary, n.child_level_id
    FROM level_nodes ln JOIN nodes n ON n.node_id = ln.node_id
    WHERE ln.level_id = ?`).all(level_id);
  const edges = db.prepare('SELECT from_node, to_node, kind FROM edges WHERE level_id = ?').all(level_id);
  const linked = new Set();
  for (const e of edges) { linked.add(e.from_node); linked.add(e.to_node); }
  const isolated = nodes.filter((n) => !linked.has(n.node_id) && !n.child_level_id && !n.boundary);
  const byPreset = {};
  for (const n of nodes) byPreset[n.preset] = (byPreset[n.preset] ?? 0) + 1;
  console.log(`${level_id} «${name}»: узлов ${nodes.length}, связей ${edges.length}, изолированных ${isolated.length}`);
  if (isolated.length) console.log('   изолированные:', isolated.map((n) => n.title).join(', '));
  console.log('   пресеты:', Object.entries(byPreset).map(([p, c]) => `${p}:${c}`).join(' '));
}
