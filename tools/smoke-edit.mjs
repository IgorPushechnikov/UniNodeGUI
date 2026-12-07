import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, getNodeDoc, getEdgesDoc, getLevelDoc, getProjectDoc, getIndexDoc } from './sqlite-docs.mjs';

/**
 * Дымовой тест правки: браузер пишет в копию проекта, состояние проверяется по БД.
 * Демо-данные не трогаются — работаем на data/tmp-edit.db и удаляем её в конце.
 */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASE = process.argv[2] ?? 'http://localhost:8080';
const PORT = 9335;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PROJECT = 'tmp-edit';
const LEVEL = 'l-accept';

// Копия проекта: клон файла БД, id в метаданных должен зваться как проект.
// Сервер держит файл открытым — прошлая копия снимается через его API.
const source = join(ROOT, 'data', 'warehouse.db');
const target = join(ROOT, 'data', `${PROJECT}.db`);
if (!existsSync(source)) throw new Error('нет data/warehouse.db — сначала node tools/migrate-sqlite.mjs');
await fetch(`${BASE}/api/projects/${PROJECT}`, { method: 'DELETE' }).catch(() => {});
await cp(source, target);
const db = openDatabase(target);
db.prepare("UPDATE metadata SET value = ? WHERE key = 'project_id'").run(PROJECT);

const profile = await mkdtemp(join(tmpdir(), 'uninode-edit-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--window-size=1600,900',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function endpoint(path) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: path.startsWith('/json/new') ? 'PUT' : 'GET' });
      if (response.ok) return response.json();
    } catch {
      // браузер ещё поднимается
    }
    await sleep(200);
  }
  throw new Error('CDP не ответил');
}

const tab = await endpoint(`/json/new?${encodeURIComponent(`${BASE}/v1/index.html?project=${PROJECT}&level=${LEVEL}`)}`);
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 0;
const waiting = new Map();
const consoleErrors = [];
const netErrors = [];
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(message.params.exceptionDetails.exception?.description ?? 'исключение');
  }
  if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
    consoleErrors.push(message.params.entry.text);
  }
  if (message.method === 'Network.responseReceived' && message.params.response.status >= 400) {
    netErrors.push(`${message.params.response.status} ${message.params.response.url}`);
  }
  const resolve = waiting.get(message.id);
  if (!resolve) return;
  waiting.delete(message.id);
  resolve(message);
});

function send(method, params = {}) {
  const id = ++nextId;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => waiting.set(id, resolve));
}

await send('Network.enable');

async function evaluate(expression) {
  const response = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  });
  if (response.result?.exceptionDetails) {
    throw new Error(response.result.exceptionDetails.exception?.description ?? 'ошибка в странице');
  }
  return response.result?.result?.value;
}

async function waitFor(expression, label, timeout = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await evaluate(expression)) return true;
    } catch {
      // контекст страницы сменился (перезагрузка) — ждём дальше
    }
    await sleep(120);
  }
  throw new Error(`не дождались: ${label}`);
}

async function waitSaved(timeout = 8000) {
  await waitFor(`document.getElementById('st-save').dataset.state !== 'saving'`, 'запись закончена', timeout);
  const state = await evaluate(`document.getElementById('st-save').dataset.state`);
  if (state === 'error') {
    const failed = await evaluate(
      `JSON.stringify(window.uninode.saver.failed().map((task) => ({ label: task.label, method: task.method, url: task.url, error: task.error })))`
    );
    throw new Error(`запись не прошла: ${failed}`);
  }
}

// Состояние копии читается из БД: те же формы, что раньше лежали в node.json.
const nodeDoc = (id) => getNodeDoc(db, id);
const edgesDoc = (level) => getEdgesDoc(db, level);
const levelDoc = (level) => getLevelDoc(db, level);
const projectDoc = () => getProjectDoc(db);
const indexDoc = () => getIndexDoc(db);
const hasNode = (id) => getNodeDoc(db, id) !== null;
const hasLevel = (id) => getLevelDoc(db, id) !== null;

async function box(selector) {
  const result = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (!result) throw new Error(`нет элемента ${selector}`);
  return result;
}

async function drag(from, to) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
  for (let step = 1; step <= 4; step += 1) {
    const x = Math.round(from.x + ((to.x - from.x) * step) / 4);
    const y = Math.round(from.y + ((to.y - from.y) * step) / 4);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left' });
    await sleep(20);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
}

async function key(keyName, modifiers = 0) {
  const codes = { z: 90, y: 89, d: 68 };
  const code = codes[keyName] ?? 0;
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code: keyName, windowsVirtualKeyCode: code, modifiers });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code: keyName, windowsVirtualKeyCode: code, modifiers });
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const NODE = 'l-accept-g2';

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await waitFor(`document.querySelectorAll('.node').length > 0`, 'уровень загружен');
  check('проект открылся', true, PROJECT);

  // 1. Имя узла через поле инспектора.
  const before = await nodeDoc(NODE);
  await evaluate(`document.querySelector('[data-id="${NODE}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor(`document.getElementById('inspector-title').textContent.length > 0`, 'инспектор узла');
  const renamed = `${before.title} (правка)`;
  await evaluate(`(() => {
    const input = [...document.querySelectorAll('#inspector-body input.edit')][0];
    input.value = ${JSON.stringify(renamed)};
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitSaved();
  const afterRename = await nodeDoc(NODE);
  check('правка имени записана', afterRename.title === renamed, afterRename.title);

  // 2. Отмена возвращает файл.
  await evaluate(`document.body.focus()`);
  await key('z', 2);
  await waitSaved();
  const afterUndo = await nodeDoc(NODE);
  check('Ctrl+Z вернул имя', afterUndo.title === before.title, afterUndo.title);

  // 3. Перетаскивание узла меняет позицию.
  const startBox = await box(`[data-id="${NODE}"] .ntitle`);
  await drag(startBox, { x: startBox.x + 90, y: startBox.y + 50 });
  await waitSaved();
  const afterDrag = await nodeDoc(NODE);
  const moved = Math.hypot(afterDrag.position.x - before.position.x, afterDrag.position.y - before.position.y);
  check('перетаскивание записано', moved > 20, `сдвиг ${Math.round(moved)}`);

  // 4. Связь протяжкой от выхода к свободному входу (выход может ветвиться).
  const pair = await evaluate(`(() => {
    const state = window.uninode.store.get();
    const busyIn = new Set(state.edges.map((e) => e.to.node + '::' + e.to.port));
    const fits = (a, b) => a === 'any' || b === 'any' || a === b;
    for (const a of state.nodes) {
      for (const out of a.contract.out) {
        for (const b of state.nodes) {
          if (b.id === a.id) continue;
          for (const input of b.contract.in) {
            if (busyIn.has(b.id + '::' + input.id)) continue;
            if (!fits(out.type, input.type)) continue;
            return { from: { node: a.id, port: out.id }, to: { node: b.id, port: input.id } };
          }
        }
      }
    }
    return null;
  })()`);
  if (!pair) throw new Error('в уровне нет свободного входного порта для проверки связи');
  check('нашлась свободная пара портов', true, `${pair.from.node} → ${pair.to.node}`);

  const edgesBefore = (await edgesDoc(LEVEL)).edges.length;
  const fromPoint = await box(`[data-id="${pair.from.node}"] .port[data-port="${pair.from.port}"]`);
  const toPoint = await box(`[data-id="${pair.to.node}"] .port[data-port="${pair.to.port}"]`);
  await drag(fromPoint, toPoint);
  await waitSaved();
  const edgesAfter = await edgesDoc(LEVEL);
  if (edgesAfter.edges.length !== edgesBefore + 1) {
    const toast = await evaluate(`document.getElementById('toasts').textContent`);
    throw new Error(`связь не создана (${edgesBefore} → ${edgesAfter.edges.length}); тосты: ${toast}`);
  }
  check('связь протяжкой создана', edgesAfter.edges.length === edgesBefore + 1, `было ${edgesBefore}, стало ${edgesAfter.edges.length}`);

  // 5. Вторая связь на занятый вход отклоняется.
  const occupied = edgesAfter.edges.at(-1).to;
  const extraSource = await evaluate(`(() => {
    const state = window.uninode.store.get();
    for (const a of state.nodes) {
      if (a.id === ${JSON.stringify(occupied.node)}) continue;
      for (const out of a.contract.out) {
        if (a.id === ${JSON.stringify(pair.from.node)} && out.id === ${JSON.stringify(pair.from.port)}) continue;
        return { node: a.id, port: out.id };
      }
    }
    return null;
  })()`);
  if (extraSource) {
    const fromExtra = await box(`[data-id="${extraSource.node}"] .port[data-port="${extraSource.port}"]`);
    const toBusy = await box(`[data-id="${occupied.node}"] .port[data-port="${occupied.port}"]`);
    await drag(fromExtra, toBusy);
    await sleep(400);
    const edgesNow = (await edgesDoc(LEVEL)).edges.length;
    check('второй поток на вход не прошёл', edgesNow === edgesAfter.edges.length, `связей ${edgesNow}`);
  }

  // 6. Удаление связи кнопкой в инспекторе.
  const victim = edgesAfter.edges.at(-1);
  await evaluate(`document.querySelector('[data-id="${victim.from.node}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await evaluate(`[...document.querySelectorAll('.inspector-tab')].find(b => b.dataset.tab === 'links').click()`);
  await waitFor(`document.querySelectorAll('#inspector-body .link-row').length > 0`, 'список связей');
  await evaluate(`document.querySelector('#inspector-body .link-row .pbtn').click()`);
  await waitSaved();
  const edgesAfterCut = (await edgesDoc(LEVEL)).edges.length;
  check('связь удалена из БД', edgesAfterCut === edgesBefore, `связей ${edgesAfterCut}`);

  // 7. Удаление узла и возврат отменой.
  await evaluate(`document.querySelector('[data-id="${NODE}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await evaluate(`[...document.querySelectorAll('.inspector-tab')].find(b => b.dataset.tab === 'properties').click()`);
  await waitFor(`[...document.querySelectorAll('#inspector-body .pbtn')].some(b => b.textContent === 'Удалить узел')`, 'кнопка удаления');
  await evaluate(`[...document.querySelectorAll('#inspector-body .pbtn')].find(b => b.textContent === 'Удалить узел').click()`);
  await waitSaved();
  const levelAfterDelete = await levelDoc(LEVEL);
  check('узел удалён из списка уровня', !levelAfterDelete.nodes.includes(NODE), `узлов ${levelAfterDelete.nodes.length}`);
  check('узел удалён из БД', !hasNode(NODE));

  await evaluate(`document.body.focus()`);
  await key('z', 2);
  await waitSaved();
  const levelAfterUndo = await levelDoc(LEVEL);
  check('Ctrl+Z вернул узел', levelAfterUndo.nodes.includes(NODE) && hasNode(NODE));

  // 8. Контракт группы: синхронизация с фасадом и пересчёт статуса.
  const GROUP = 'l-accept-g1';
  await evaluate(`document.querySelector('[data-id="${GROUP}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await evaluate(`[...document.querySelectorAll('.inspector-tab')].find(b => b.dataset.tab === 'contract').click()`);
  await waitFor(
    `[...document.querySelectorAll('#inspector-body .pbtn')].some(b => b.textContent === 'Синхронизировать контракт')`,
    'вкладка контракта'
  );

  await evaluate(`[...document.querySelectorAll('#inspector-body .pbtn')].find(b => b.textContent === 'Синхронизировать контракт').click()`);
  await waitSaved();
  await waitFor(`document.querySelector('[data-id="${GROUP}"]').classList.contains('st-ok')`, 'статус после синхронизации');
  const synced = await nodeDoc(GROUP);
  check('синхронизация записана', synced.contract.in.length > 0, `входов ${synced.contract.in.length}`);
  check('статус после синхронизации — в порядке', true);

  const declaredType = synced.contract.in[0].type;
  await evaluate(`(() => {
    const select = document.querySelector('#inspector-body .port-edit select');
    select.value = select.value === 'stream' ? 'text' : 'stream';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitSaved();
  const broken = await nodeDoc(GROUP);
  check('смена типа порта записана', broken.contract.in[0].type !== declaredType, broken.contract.in[0].type);
  await waitFor(`document.querySelector('[data-id="${GROUP}"]').classList.contains('st-broken')`, 'контракт стал нарушенным');
  check('статус пересчитан — контракт нарушен', true);

  await evaluate(`[...document.querySelectorAll('#inspector-body .pbtn')].find(b => b.textContent === 'Синхронизировать контракт').click()`);
  await waitSaved();
  const restored = await nodeDoc(GROUP);
  check('повторная синхронизация вернула тип', restored.contract.in[0].type === declaredType, restored.contract.in[0].type);
  await waitFor(`document.querySelector('[data-id="${GROUP}"]').classList.contains('st-ok')`, 'статус вернулся');

  // 9. Каталог пресетов: новый узел появляется в БД.
  const nodesBeforeAdd = (await levelDoc(LEVEL)).nodes.length;
  await evaluate(`[...document.querySelectorAll('.preset')].find(b => b.title.includes('Операция')).click()`);
  await waitSaved();
  const levelAfterAdd = await levelDoc(LEVEL);
  const addedId = levelAfterAdd.nodes.find((id) => !levelAfterAdd.nodes.slice(0, nodesBeforeAdd).includes(id)) ?? levelAfterAdd.nodes.at(-1);
  check('узел добавлен из каталога', levelAfterAdd.nodes.length === nodesBeforeAdd + 1, `узлов ${levelAfterAdd.nodes.length}`);
  check('новый узел записан', hasNode(addedId), addedId);

  // 9б. Дублирование узла: Ctrl+D создаёт копию с собственными портами.
  const levelBeforeCopy = await levelDoc(LEVEL);
  await evaluate(`document.querySelector('[data-id="${addedId}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await evaluate(`document.body.focus()`);
  await key('d', 2);
  await waitSaved();
  const levelAfterCopy = await levelDoc(LEVEL);
  const copyId = levelAfterCopy.nodes.find((id) => !levelBeforeCopy.nodes.includes(id));
  check('Ctrl+D создал копию', Boolean(copyId), copyId ?? 'нет');
  const copyNode = copyId ? await nodeDoc(copyId) : null;
  check(
    'у копии собственные порты',
    Boolean(copyNode?.contract.in.every((port) => port.id.startsWith(copyId))),
    copyNode?.contract.in[0]?.id ?? 'нет'
  );
  await evaluate(`document.body.focus()`);
  await key('z', 2);
  await waitSaved();
  const levelAfterCopyUndo = await levelDoc(LEVEL);
  check(
    'Ctrl+Z убрал копию',
    Boolean(copyId) && !levelAfterCopyUndo.nodes.includes(copyId) && !hasNode(copyId)
  );

  // 9в. Объединение в разрыв связи через контекстное меню связи.
  const edgesBeforeMerge = (await edgesDoc(LEVEL)).edges;
  const targetEdge = edgesBeforeMerge[0];
  const nodesBeforeMerge = (await levelDoc(LEVEL)).nodes;
  await evaluate(
    `document.querySelector('.edgeg[data-id="${targetEdge.id}"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 300 }))`
  );
  await waitFor(`document.getElementById('ctx').classList.contains('open')`, 'меню связи');
  await evaluate(`[...document.querySelectorAll('#ctx button')].find(b => b.textContent.includes('объединение')).click()`);
  await waitSaved();
  const edgesAfterMerge = (await edgesDoc(LEVEL)).edges;
  const levelAfterMerge = await levelDoc(LEVEL);
  const mergeId = levelAfterMerge.nodes.find((id) => !nodesBeforeMerge.includes(id));
  check('объединение появилось в уровне', Boolean(mergeId), mergeId ?? 'нет');
  check('связь заменена двумя', edgesAfterMerge.length === edgesBeforeMerge.length + 1, `связей ${edgesAfterMerge.length}`);
  check(
    'исходная связь разорвана',
    !edgesAfterMerge.some((edge) => edge.from.node === targetEdge.from.node && edge.to.node === targetEdge.to.node)
  );
  const mergeNode = mergeId ? await nodeDoc(mergeId) : null;
  check('у объединения два входа', mergeNode?.contract.in.length === 2, `входов ${mergeNode?.contract.in.length ?? 0}`);
  await key('z', 2);
  await waitSaved();
  const edgesAfterMergeUndo = (await edgesDoc(LEVEL)).edges;
  check(
    'Ctrl+Z вернул связь',
    edgesAfterMergeUndo.length === edgesBeforeMerge.length && (!mergeId || !hasNode(mergeId))
  );

  // 9г. Пресет из каталога перетаскивается в точку сцены.
  const nodesBeforeDrop = (await levelDoc(LEVEL)).nodes.length;
  const presetId = await evaluate(`(() => {
    const chip = [...document.querySelectorAll('.preset')].find((b) => b.title.includes('Скрипт lua'));
    const scene = document.getElementById('scene');
    const data = new DataTransfer();
    chip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: data }));
    const rect = scene.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    scene.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data, clientX: x, clientY: y }));
    scene.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: x, clientY: y }));
    return data.getData('application/x-uninode-preset');
  })()`);
  await waitSaved();
  const levelAfterDrop = await levelDoc(LEVEL);
  check('пресет перетащен на сцену', levelAfterDrop.nodes.length === nodesBeforeDrop + 1, presetId);
  const droppedId = levelAfterDrop.nodes.find((id) => !levelAfterMerge.nodes.includes(id) && id !== copyId);
  const droppedNode = droppedId ? await nodeDoc(droppedId) : null;
  check('узел получил пресет lua', droppedNode?.preset === 'lua', droppedNode?.preset ?? 'нет');
  await key('z', 2);
  await waitSaved();
  check('Ctrl+Z убрал перетащенный узел', Boolean(droppedId) && !hasNode(droppedId));

  // 9д. Сервер не принимает узел, который не проходит схему.
  const schemaBody = { ...(await nodeDoc(NODE)), position: { x: 'сто', y: 0 } };
  const status = await evaluate(
    `fetch('/api/projects/${PROJECT}/levels/${LEVEL}/nodes/${NODE}', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(schemaBody)}) }).then((r) => r.status)`
  );
  check('сервер отверг узел вне схемы', status === 400, `HTTP ${status}`);
  const keptNode = await nodeDoc(NODE);
  check('файл после отказа не изменился', typeof keptNode.position.x === 'number', String(keptNode.position.x));

  // 9е. Правка содержимого узла: PUT файла в node_files и чтение назад.
  const putContent = await evaluate(
    `fetch('/data/${PROJECT}/levels/${LEVEL}/nodes/${NODE}/content/edit-test.lua', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '-- правка из smoke\\nreturn 1' }) }).then((r) => r.json())`
  );
  check('содержимое записано', putContent.ok === true, putContent.error ?? putContent.mime);
  const readBack = await evaluate(
    `fetch('/data/${PROJECT}/levels/${LEVEL}/nodes/${NODE}/content/edit-test.lua').then((r) => r.text())`
  );
  check('содержимое прочиталось назад', readBack.includes('return 1'), readBack.slice(0, 40));

  // 10. Мультивыбор и свёртка в группу.
  const A = 'l-accept-g2';
  const B = 'l-accept-g3';
  const levelBeforeFold = await levelDoc(LEVEL);
  await evaluate(`document.querySelector('[data-id="${A}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await evaluate(
    `document.querySelector('[data-id="${B}"]').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))`
  );
  await waitFor(`document.getElementById('inspector-title').textContent === 'Выбрано узлов: 2'`, 'мультивыбор');
  check('Shift+клик копит выделение', true, `${A}, ${B}`);

  await evaluate(`[...document.querySelectorAll('#inspector-body .pbtn')].find(b => b.textContent === 'Свернуть в группу').click()`);
  await waitSaved();
  const levelAfterFold = await levelDoc(LEVEL);
  const groupId = levelAfterFold.nodes.find((id) => !levelBeforeFold.nodes.includes(id));
  check('группа появилась в уровне', Boolean(groupId), groupId);

  const group = groupId ? await nodeDoc(groupId) : null;
  check('у группы есть вложенный уровень', Boolean(group?.childLevel?.startsWith('l-')), group?.childLevel ?? 'нет');
  const childLevel = group ? await levelDoc(group.childLevel) : null;
  check('уровень создан с родителем', childLevel?.parent === LEVEL && childLevel?.ownerNode === groupId, childLevel?.parent);
  check(
    'узлы переехали на новый уровень',
    Boolean(childLevel?.nodes.includes(A) && childLevel?.nodes.includes(B) && !levelAfterFold.nodes.includes(A)),
    `внутри ${childLevel?.nodes.length}`
  );
  check('границы уровня на месте', Boolean(childLevel?.nodes.includes(`${group.childLevel}-in`) && childLevel?.nodes.includes(`${group.childLevel}-out`)));

  const projectAfter = await projectDoc();
  check('манифест знает новый уровень', projectAfter.levels.some((level) => level.id === group.childLevel));
  const indexAfter = await indexDoc();
  check(
    'индекс переставил узлы',
    indexAfter.nodes.find((item) => item.id === A)?.level === group.childLevel && indexAfter.nodes.some((item) => item.id === groupId)
  );

  const parentEdges = await edgesDoc(LEVEL);
  const touching = parentEdges.edges.filter((edge) => edge.from.node === groupId || edge.to.node === groupId);
  const facadeOk = touching.every((edge) =>
    (edge.from.node === groupId ? edge.from.port : edge.to.port).startsWith(group.childLevel)
  );
  check('связи подведены к портам фасада', touching.length > 0 && facadeOk, `связей ${touching.length}`);

  await evaluate(`document.body.focus()`);
  await key('z', 2);
  await waitSaved();
  check('отмена убрала уровень', !hasLevel(group.childLevel));
  const levelUndo = await levelDoc(LEVEL);
  check('отмена вернула узлы', levelUndo.nodes.includes(A) && levelUndo.nodes.includes(B) && !levelUndo.nodes.includes(groupId));
  const projectUndo = await projectDoc();
  check('отмена убрала уровень из манифеста', !projectUndo.levels.some((level) => level.id === group.childLevel));

  // 10б. Разворот группы: обратная операция к свёртке.
  const G1 = 'l-accept-g1';
  const g1 = await nodeDoc(G1);
  const g1ChildId = g1.childLevel;
  const g1Child = await levelDoc(g1ChildId);
  const g1ChildEdges = (await edgesDoc(g1ChildId)).edges;
  const g1Inner = g1Child.nodes.filter((id) => id !== `${g1ChildId}-in` && id !== `${g1ChildId}-out`);
  const innerSet = new Set(g1Inner);
  const g1MovedEdges = g1ChildEdges.filter((edge) => innerSet.has(edge.from.node) && innerSet.has(edge.to.node));
  const edgesBeforeExpand = (await edgesDoc(LEVEL)).edges;

  await evaluate(`document.querySelector('[data-id="${G1}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await evaluate(`[...document.querySelectorAll('.inspector-tab')].find(b => b.dataset.tab === 'properties').click()`);
  await waitFor(
    `[...document.querySelectorAll('#inspector-body .pbtn')].some(b => b.textContent === 'Развернуть группу')`,
    'кнопка разворота'
  );
  await evaluate(`[...document.querySelectorAll('#inspector-body .pbtn')].find(b => b.textContent === 'Развернуть группу').click()`);
  // Разворот читает вложенный уровень с диска: сначала ждём состояние, потом запись.
  await waitFor(`!window.uninode.store.get().nodes.some((node) => node.id === '${G1}')`, 'группа развернулась');
  await waitSaved();
  const levelAfterExpand = await levelDoc(LEVEL);
  check('группа исчезла из уровня', !levelAfterExpand.nodes.includes(G1));
  check('внутренние узлы вернулись', g1Inner.every((id) => levelAfterExpand.nodes.includes(id)), `узлов ${g1Inner.length}`);
  check('группа удалена', !hasNode(G1));
  check('вложенный уровень удалён', !hasLevel(g1ChildId));
  const projectAfterExpand = await projectDoc();
  check('манифест забыл уровень', !projectAfterExpand.levels.some((level) => level.id === g1ChildId));
  const edgesAfterExpand = (await edgesDoc(LEVEL)).edges;
  check('связи не ссылаются на группу', !edgesAfterExpand.some((edge) => edge.from.node === G1 || edge.to.node === G1));
  check(
    'внутренние связи перенесены',
    edgesAfterExpand.length === edgesBeforeExpand.length + g1MovedEdges.length,
    `связей ${edgesAfterExpand.length}`
  );

  await evaluate(`document.body.focus()`);
  await key('z', 2);
  await waitSaved();
  const levelAfterExpandUndo = await levelDoc(LEVEL);
  check('Ctrl+Z вернул группу', levelAfterExpandUndo.nodes.includes(G1) && hasNode(G1));
  check('Ctrl+Z вернул вложенный уровень', hasLevel(g1ChildId));
  const edgesAfterExpandUndo = (await edgesDoc(LEVEL)).edges;
  check('Ctrl+Z вернул связи', edgesAfterExpandUndo.length === edgesBeforeExpand.length, `связей ${edgesAfterExpandUndo.length}`);

  // 11. Перезагрузка: интерфейс показывает то, что лежит в БД.
  const titleNow = (await nodeDoc(NODE)).title;
  await evaluate(`window.__beforeReload = true`);
  await send('Page.reload');
  // Метка живёт только в старом документе: её исчезновение и есть признак новой страницы.
  await waitFor(`window.__beforeReload === undefined && document.querySelectorAll('.node').length > 0`, 'перезагрузка');
  await evaluate(`document.querySelector('[data-id="${NODE}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor(`document.getElementById('inspector-title').textContent === ${JSON.stringify(titleNow)}`, 'имя после перезагрузки');
  check('после перезагрузки данные из БД', true, titleNow);

  // Отказ схемы — ожидаемый: убираем его из счётчиков ошибок.
  const expected = `400 http://localhost:8080/api/projects/${PROJECT}/levels/${LEVEL}/nodes/${NODE}`;
  const netAt = netErrors.indexOf(expected);
  if (netAt >= 0) netErrors.splice(netAt, 1);
  const logAt = consoleErrors.findIndex((item) => item.includes('400 (Bad Request)'));
  if (logAt >= 0) consoleErrors.splice(logAt, 1);

  check('без ошибок в консоли', consoleErrors.length === 0, consoleErrors.join(' | ') || '0');
  check('без отказов сервера', netErrors.length === 0, netErrors.join(' | ') || '0');
} finally {
  socket.close();
  chrome.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  db.close();
  await fetch(`${BASE}/api/projects/${PROJECT}`, { method: 'DELETE' }).catch(() => {});
  await rm(target, { force: true }).catch(() => {});
}

const failed = checks.filter((item) => !item.ok).length;
console.log(`\nпроверок: ${checks.length}, провалено: ${failed}`);
if (failed > 0) process.exitCode = 1;
