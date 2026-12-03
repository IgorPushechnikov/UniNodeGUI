import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Проверка подписей на всех уровнях: ни один текст не должен выходить
 * за прямоугольник своей карточки. Ловит регрессии переноса заголовков.
 */
const BASE = process.argv[2] ?? 'http://localhost:8080';
const PORT = 9334;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const profile = await mkdtemp(join(tmpdir(), 'uninode-labels-'));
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

const tab = await endpoint(`/json/new?${encodeURIComponent(`${BASE}/v1/index.html?project=warehouse`)}`);
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 0;
const waiting = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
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
    if (await evaluate(expression)) return;
    await sleep(100);
  }
  throw new Error(`не дождались: ${label}`);
}

const OVERFLOW = `(() => {
  const bad = [];
  for (const node of document.querySelectorAll('.node')) {
    const box = node.querySelector('.nbg');
    const w = Number(box.getAttribute('width'));
    const h = Number(box.getAttribute('height'));
    for (const text of node.querySelectorAll('text')) {
      const b = text.getBBox();
      const over = b.x < -0.5 || b.x + b.width > w + 0.5 || b.y < -0.5 || b.y + b.height > h + 0.5;
      if (over) {
        bad.push({
          node: node.dataset.id,
          text: text.textContent,
          right: Math.round(b.x + b.width),
          bottom: Math.round(b.y + b.height),
          w,
          h
        });
      }
    }
  }
  return bad;
})()`;

let failures = 0;
let checked = 0;

try {
  await waitFor(`document.querySelectorAll('.node').length > 0`, 'первый уровень');
  const levels = await evaluate(
    `(async () => (await (await fetch('/data/warehouse/project.json')).json()).levels.map(l => l.id))()`
  );

  for (const levelId of levels) {
    await evaluate(`history.pushState({}, '', '?project=warehouse&level=${levelId}'); dispatchEvent(new PopStateEvent('popstate'))`);
    await waitFor(`document.querySelector('#crumbs .crumb.last')?.title === '${levelId}'`, `уровень ${levelId}`);
    await sleep(60);

    const bad = await evaluate(OVERFLOW);
    checked += 1;
    if (bad.length > 0) {
      failures += bad.length;
      console.log(`FAIL ${levelId}`);
      for (const item of bad) {
        console.log(`  «${item.text}» ${item.node}: ${item.right}×${item.bottom} при ${item.w}×${item.h}`);
      }
    }
  }

  console.log(`\nуровней: ${checked}, переполнений: ${failures}`);

  // Самопроверка детектора: заведомо длинный текст должен быть пойман.
  const probe = await evaluate(`(() => {
    const node = document.querySelector('.node');
    const clone = node.cloneNode(true);
    clone.dataset.id = 'probe';
    clone.querySelectorAll('text').forEach((t) => t.remove());
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('x', '30');
    text.setAttribute('y', '15');
    text.textContent = 'Нарочито длинная подпись, которая обязана вылезти за карточку';
    clone.append(text);
    node.parentNode.append(clone);
    const caught = ${OVERFLOW}.length > 0;
    clone.remove();
    return caught;
  })()`);

  console.log(`самопроверка детектора: ${probe ? 'ловит' : 'НЕ ЛОВИТ'}`);
  if (!probe) process.exitCode = 1;
  if (failures > 0) process.exitCode = 1;
} finally {
  socket.close();
  chrome.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
