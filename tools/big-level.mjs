/**
 * Синтетический тест большого уровня: 300 узлов и 299 связей на одном уровне.
 * Меряем FPS после загрузки, объём DOM сцены, время выбора узла и время пана.
 * Запуск: node tools/big-level.mjs (живой сервер на 8080). Проект tmp-big
 * создаётся и удаляется сам.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, putNode, putEdges, putLevel, getLevelDoc } from './sqlite-docs.mjs';

const BASE = process.argv[2] ?? 'http://localhost:8080';
const PORT = 9336;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DATA = fileURLToPath(new URL('../data/', import.meta.url));
const PROJECT = 'tmp-big';
const LEVEL = 'l-root';
const COUNT = 300;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. Свежий проект через API.
await fetch(`${BASE}/api/projects/${PROJECT}`, { method: 'DELETE' }).catch(() => {});
const created = await fetch(`${BASE}/api/projects`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: PROJECT, name: 'Большой уровень' })
});
if (!created.ok) throw new Error(`проект не создался: ${created.status}`);

// 2. Наполняем БД напрямую: сетка 20x15, связи цепочкой.
const db = openDatabase(`${DATA}${PROJECT}.db`);
const nodes = [];
const edges = [];
for (let i = 0; i < COUNT; i += 1) {
  const id = `n${String(i).padStart(3, '0')}`;
  nodes.push({
    id,
    title: `Операция ${i + 1}`,
    preset: 'op',
    contract: {
      in: [{ id: `${id}-in1`, name: 'вход', type: 'any' }],
      out: [{ id: `${id}-out1`, name: 'выход', type: 'any' }]
    },
    position: { x: 260 + (i % 20) * 190, y: 160 + Math.floor(i / 20) * 130 }
  });
  if (i > 0) {
    const prev = `n${String(i - 1).padStart(3, '0')}`;
    edges.push({ id: `e${String(i).padStart(3, '0')}`, from: { node: prev, port: `${prev}-out1` }, to: { node: id, port: `${id}-in1` } });
  }
}
putLevel(db, { id: LEVEL, name: 'Корень', parent: null, ownerNode: null, nodes: nodes.map((n) => n.id), camera: { x: 0, y: 0, k: 0.35 } });
for (const node of nodes) putNode(db, LEVEL, node);
putEdges(db, LEVEL, edges);
const check = getLevelDoc(db, LEVEL);
console.log(`БД: узлов ${check.nodes.length}, связей ${edges.length}`);
db.close();

// 3. Headless Chrome.
const profile = await mkdtemp(join(tmpdir(), 'uninode-big-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1600,900', 'about:blank'
], { stdio: 'ignore' });

async function endpoint(path) {
  for (let a = 0; a < 60; a += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: path.startsWith('/json/new') ? 'PUT' : 'GET' });
      if (r.ok) return r.json();
    } catch {
      // браузер ещё поднимается
    }
    await sleep(200);
  }
  throw new Error('CDP не ответил');
}

const tab = await endpoint(`/json/new?${encodeURIComponent(`${BASE}/v1/index.html?project=${PROJECT}`)}`);
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});
let nextId = 0;
const waiting = new Map();
socket.addEventListener('message', (event) => {
  const m = JSON.parse(event.data);
  const resolve = waiting.get(m.id);
  if (resolve) { waiting.delete(m.id); resolve(m); }
});
const send = (method, params = {}) => {
  const id = ++nextId;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => waiting.set(id, r));
};
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'ошибка в странице');
  return r.result?.result?.value;
};

const started = Date.now();
for (;;) {
  try { if (await evaluate(`document.querySelectorAll('.node').length`)) break; } catch {
    // страница ещё грузится
  }
  if (Date.now() - started > 15000) throw new Error('уровень не загрузился');
  await sleep(150);
}
const loadMs = Date.now() - started;

// 4. Замеры.
const domNodes = await evaluate(`document.querySelectorAll('.node').length`);
const domElements = await evaluate(`document.getElementById('scene').querySelectorAll('*').length`);
const statusNodes = await evaluate(`document.getElementById('st-nodes').textContent`);

// FPS из статусбара: он обновляется сам, снимаем несколько раз с интервалом.
const fps = [];
for (let i = 0; i < 3; i += 1) { await sleep(1200); fps.push(await evaluate(`document.getElementById('st-fps').textContent`)); }

// Время выбора узла (клик по карточке → инспектор).
const selStart = Date.now();
await evaluate(`document.querySelector('[data-id="n150"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
for (;;) {
  if (await evaluate(`document.getElementById('inspector-title').textContent.includes('Операция 151')`)) break;
  if (Date.now() - selStart > 5000) throw new Error('выбор не отработал');
  await sleep(50);
}
const selectMs = Date.now() - selStart;

// Пан: 10 шагов мыши с зажатой кнопкой, меряем общий срок (160 мс из них — сон).
const panStart = Date.now();
const p = await evaluate(`(() => {
  const r = document.getElementById('scene').getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
for (let s = 1; s <= 10; s += 1) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + s * 15, y: p.y + s * 8, button: 'left' });
  await sleep(16);
}
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + 150, y: p.y + 80, button: 'left', clickCount: 1 });
const panMs = Date.now() - panStart;

const fpsAfterPan = [];
for (let i = 0; i < 2; i += 1) { await sleep(1200); fpsAfterPan.push(await evaluate(`document.getElementById('st-fps').textContent`)); }

console.log(`загрузка: ${loadMs} мс; узлов на сцене: ${domNodes} (статусбар ${statusNodes}); DOM-элементов сцены: ${domElements}`);
console.log(`FPS в покое: ${fps.join(' / ')}; после пана: ${fpsAfterPan.join(' / ')}`);
console.log(`выбор узла: ${selectMs} мс; пан: ${panMs} мс (160 мс — сон)`);

chrome.kill();
await sleep(600);
await rm(profile, { recursive: true, force: true }).catch(() => {});
await fetch(`${BASE}/api/projects/${PROJECT}`, { method: 'DELETE' });
console.log('готово, проект удалён');
