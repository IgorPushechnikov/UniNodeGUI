import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('data/uninode-gui.db', { readOnly: true });
const L = process.argv[2];
const nodes = db.prepare(`
  SELECT n.node_id, n.title, n.preset, n.boundary
  FROM level_nodes ln JOIN nodes n ON n.node_id = ln.node_id
  WHERE ln.level_id = ? ORDER BY n.preset, n.title`).all(L);
console.log(`=== ${L}`);
for (const n of nodes) {
  const files = db.prepare('SELECT name FROM node_files WHERE node_id = ?').all(n.node_id);
  console.log(`  ${n.preset}${n.boundary ? '/' + n.boundary : ''}  ${n.title}${files.length ? '  [' + files.map((f) => f.name).join(', ') + ']' : ''}`);
}
const edges = db.prepare(`
  SELECT e.from_node, e.from_port, e.to_node, e.to_port, e.kind, e.label,
         fn.title AS ft, tn.title AS tt, fp.name AS fpn, tp.name AS tpn
  FROM edges e
  JOIN nodes fn ON fn.node_id = e.from_node
  JOIN nodes tn ON tn.node_id = e.to_node
  LEFT JOIN ports fp ON fp.node_id = e.from_node AND fp.port_id = e.from_port
  LEFT JOIN ports tp ON tp.node_id = e.to_node AND tp.port_id = e.to_port
  WHERE e.level_id = ? ORDER BY e.kind, e.from_node, e.to_node`).all(L);
console.log(`  связи (${edges.length}):`);
for (const e of edges) {
  const from = `${e.ft}${e.from_port ? '·' + e.fpn : ''}`;
  const to = `${e.tt}${e.to_port ? '·' + e.tpn : ''}`;
  console.log(`    ${e.kind === 'ref' ? '[ref] ' : ''}${from} -> ${to}${e.label ? '  «' + e.label + '»' : ''}`);
}
