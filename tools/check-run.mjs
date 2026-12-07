/**
 * Проверка запуска узла-файла (ADR-0009) через живой сервер.
 * Сценарий: константа -> связь -> узел Lua; сервер сам собирает inbox
 * по связям уровня, ручные inputs имеют приоритет.
 *
 * Запуск: node tools/check-run.mjs [адрес сервера]
 * Требует: запущенный сервер (npm run serve) и Lua (LUA_BIN или в системе).
 */
const BASE = process.argv[2] ?? 'http://localhost:8080';
const PROJECT = 'tmp-run';

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const call = async (path, method = 'GET', body = null) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: response.status, data: await response.json().catch(() => ({})) };
};

const port = (id, side, type, ord) => ({ id, name: side === 'in' ? 'вход' : 'выход', type });
const baseNode = (id, preset, contract, content) => ({
  id,
  title: id,
  preset,
  contract,
  params: [],
  content,
  behavior: { effect: preset === 'lua' ? 'ext' : 'pure', deterministic: true },
  view: { icon: '⚙', color: preset },
  childLevel: null,
  position: { x: 0, y: 0 }
});

// 1. Чистый полигон.
await call(`/api/projects/${PROJECT}`, 'DELETE');
const created = await call('/api/projects', 'POST', { id: PROJECT, name: 'Проверка запуска' });
check('полигон создан', created.status === 201, String(created.status));

// 2. Константа, узел-файл, связь между ними.
const constNode = baseNode('c-1', 'const', { in: [], out: [port('c-1-o1', 'out', 'num')] }, { value: 21 });
const luaNode = baseNode(
  'n-1',
  'lua',
  { in: [port('n-1-i1', 'in', 'any')], out: [port('n-1-o1', 'out', 'num')] },
  { entry: 'content/code.lua' }
);
const putConst = await call(`/api/projects/${PROJECT}/levels/l-root/nodes/c-1`, 'PUT', constNode);
const putLua = await call(`/api/projects/${PROJECT}/levels/l-root/nodes/n-1`, 'PUT', luaNode);
check('узлы записаны', putConst.status === 200 && putLua.status === 200, `${putConst.status} ${putLua.status}`);

const putEdge = await call(`/api/projects/${PROJECT}/levels/l-root/edges`, 'PUT', {
  edges: [{ id: 'e-1', from: { node: 'c-1', port: 'c-1-o1' }, to: { node: 'n-1', port: 'n-1-i1' } }]
});
check('связь записана', putEdge.status === 200, String(putEdge.status));

// 3. Код узла — прямой вставкой в node_files (загрузка файлов вне сценария).
const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(`data/${PROJECT}.db`);
db.prepare('INSERT INTO node_files (node_id, name, mime, content, sha256) VALUES (?, ?, ?, ?, ?)').run(
  'n-1', 'code.lua', 'text/plain', '-- проверка запуска\noutbox.sum = (inbox[1] or 0) * 2\n', null
);
db.close();

// 4. Запуск без ручных входов: inbox собирается по связи из константы.
const wired = await call('/api/run', 'POST', { project: PROJECT, level: 'l-root', nodeId: 'n-1' });
check('запуск по связям прошёл', wired.status === 200 && wired.data.ok === true, JSON.stringify(wired.data).slice(0, 120));
check('вход взят из константы', wired.data.value?.sum === 42, JSON.stringify(wired.data.value));
check('входов подано: 1', wired.data.fed === 1 && wired.data.wired === true, `fed ${wired.data.fed}, wired ${wired.data.wired}`);
check('результат сохранён в узел', wired.data.saved === true, String(wired.data.saved));

// 5. Ручные inputs перекрывают связи.
const manual = await call('/api/run', 'POST', { project: PROJECT, nodeId: 'n-1', inputs: [5] });
check('ручные входы перекрывают', manual.data.value?.sum === 10, JSON.stringify(manual.data.value));
check('ручной режим помечен', manual.data.wired === false, String(manual.data.wired));

// 6. Значение узла обновилось после запуска по связи.
const after = new DatabaseSync(`data/${PROJECT}.db`, { readOnly: true });
const stored = after.prepare('SELECT value FROM nodes WHERE node_id = ?').get('n-1');
after.close();
check('значение узла в БД', JSON.parse(stored?.value ?? 'null')?.sum === 10, stored?.value ?? 'пусто');

// 7. Журнал прогонов: ok-запись со снимком результата.
const runs1 = await call(`/api/projects/${PROJECT}/nodes/n-1/runs`);
check('журнал читается', runs1.status === 200 && Array.isArray(runs1.data.runs), String(runs1.status));
check('последний прогон — ок', runs1.data.runs?.[0]?.status === 'ok', JSON.stringify(runs1.data.runs?.[0]?.status));
check('в журнале снимок результата', runs1.data.runs?.[0]?.outbox?.sum === 10, JSON.stringify(runs1.data.runs?.[0]?.outbox));
check('в журнале режим и входы', runs1.data.runs?.[0]?.wired === false && runs1.data.runs?.[0]?.fed === 1,
  `wired ${runs1.data.runs?.[0]?.wired}, fed ${runs1.data.runs?.[0]?.fed}`);

// 8. Ошибочный прогон попадает в журнал со статусом error и текстом.
const errDb = new DatabaseSync(`data/${PROJECT}.db`);
errDb.prepare("UPDATE node_files SET content = 'error(\"падение по задумке\")' WHERE node_id = 'n-1' AND name = 'code.lua'").run();
errDb.close();
const bad = await call('/api/run', 'POST', { project: PROJECT, nodeId: 'n-1', inputs: [1] });
check('ошибочный прогон отклонён', bad.status === 500 && bad.data.ok === false, String(bad.status));
const runs2 = await call(`/api/projects/${PROJECT}/nodes/n-1/runs`);
check('ошибка в журнале', runs2.data.runs?.[0]?.status === 'error', JSON.stringify(runs2.data.runs?.[0]?.status));
check('текст ошибки сохранён', (runs2.data.runs?.[0]?.error ?? '').includes('падение'), runs2.data.runs?.[0]?.error);
check('лог предшествует ошибке', typeof runs2.data.runs?.[0]?.log === 'string', typeof runs2.data.runs?.[0]?.log);

// 9. Уборка.
const removed = await call(`/api/projects/${PROJECT}`, 'DELETE');
check('полигон удалён', removed.status === 200, String(removed.status));

const failed = checks.filter((item) => !item.ok).length;
console.log(`\nпроверок: ${checks.length}, провалено: ${failed}`);
if (failed > 0) process.exitCode = 1;
