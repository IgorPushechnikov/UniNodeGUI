import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Дымовой тест интерфейса через Chrome DevTools Protocol.
 * Проверяет загрузку проекта, переход по уровням, выбор узла, вкладки, поиск,
 * возврат на стартовую страницу и создание пустого проекта.
 */
const BASE = process.argv[2] ?? 'http://localhost:8080';
const PORT = 9333;
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DATA = fileURLToPath(new URL('../data/', import.meta.url));
const TEST_PROJECT = 'tmp-project';

// Проект живёт одним файлом БД: прошлая копия снимается до прогона.
// Сервер держит файл открытым — снимаем через его API.
await fetch(`${BASE}/api/projects/${TEST_PROJECT}`, { method: 'DELETE' }).catch(() => {});
await rm(join(DATA, `${TEST_PROJECT}.db`), { force: true });

// Вкладки и закладки теперь персистентны (settings.json): сбрасываем настройки,
// чтобы прогоны не накапливали состояние друг друга.
await fetch(`${BASE}/api/settings`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    preferences: { grid: true, minimap: true, hints: true, protocol: true, railWidth: 262, inspectorWidth: 330, protocolHeight: 132 },
    bookmarks: [],
    openTabs: {}
  })
}).catch(() => {});

const profile = await mkdtemp(join(tmpdir(), 'uninode-smoke-'));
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
const consoleErrors = [];
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(message.params.exceptionDetails.exception?.description ?? 'исключение');
  }
  if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
    consoleErrors.push(message.params.entry.text + " @ " + (message.params.entry.url ?? "?"));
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

async function press(key) {
  const code = { Escape: 27, F5: 116 }[key] ?? 0;
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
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
    // Страница после навигации ещё не готова: выражение может бросить на null.
    let value = false;
    try {
      value = await evaluate(expression);
    } catch {
      // ждём дальше
    }
    if (value) return true;
    await sleep(120);
  }
  const seen = await evaluate(
    `location.href + ' | ' + (document.getElementById('inspector-title')?.textContent ?? '') + ' | ' + (document.getElementById('projects')?.textContent ?? '').slice(0, 160)`
  ).catch(() => '');
  throw new Error(`не дождались: ${label} (${seen})`);
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await waitFor(`document.querySelectorAll('.node').length === 10`, 'корневой уровень');
  check('корень: 10 узлов', true);
  const projectName = await evaluate(`document.getElementById('project-name').textContent`);
  check('имя проекта в шапке', projectName === 'Приложение «Склад»', projectName);
  const total = await evaluate(
    `(async () => String((await (await fetch('/data/warehouse/index.json')).json()).nodes.length))()`
  );
  check('счётчик проекта', (await evaluate(`document.getElementById('c-total').textContent`)) === total, total);
  await waitFor(`document.querySelectorAll('.node.st-ok').length === 6`, 'статусы контрактов');
  const okCount = await evaluate(`document.querySelectorAll('.node.st-ok').length`);
  const staleCount = await evaluate(`document.querySelectorAll('.node.st-stale').length`);
  const brokenCount = await evaluate(`document.querySelectorAll('.node.st-broken').length`);
  check('статусы контрактов', okCount === 6 && staleCount === 1 && brokenCount === 1, `ok ${okCount}, stale ${staleCount}, broken ${brokenCount}`);

  await evaluate(`document.querySelector('[data-id="l-root-g1"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await waitFor(`location.search.includes('level=l-accept')`, 'переход в уровень «Приёмка»');
  await waitFor(`document.querySelectorAll('.node').length === 9`, 'уровень «Приёмка»');
  check('двойной клик входит в уровень', true, 'l-accept');
  check('крошки выросли', (await evaluate(`document.querySelectorAll('.crumb').length`)) === 2, '2');

  const tabCount = await evaluate(`document.querySelectorAll('.ltab').length`);
  const activeTab = await evaluate(`document.querySelector('.ltab.on .nm')?.textContent ?? ''`);
  check('уровень открылся вкладкой', tabCount === 2 && activeTab === 'Приёмка', `вкладок ${tabCount}, активная «${activeTab}»`);

  await evaluate(`document.querySelector('.ltab[data-level="l-root"]').click()`);
  await waitFor(`location.search.includes('level=l-root') && document.querySelector('.ltab.on')?.dataset.level === 'l-root'`, 'переключение вкладки');
  check('вкладка переключает уровень', true, 'l-root');

  await evaluate(`document.querySelector('.ltab[data-level="l-accept"]').click()`);
  await waitFor(`document.querySelector('.ltab.on')?.dataset.level === 'l-accept' && document.querySelectorAll('.node').length === 9`, 'возврат на вкладку уровня');

  await evaluate(`document.querySelector('.ltab[data-level="l-accept"] .lx').click()`);
  await waitFor(`location.search.includes('level=l-root') && document.querySelectorAll('.ltab').length === 1`, 'закрытие активной вкладки');
  check('крестик закрывает вкладку', true, 'остался корень');

  await evaluate(`document.querySelector('[data-id="l-root-g1"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await waitFor(`location.search.includes('level=l-accept') && document.querySelectorAll('.node').length === 9`, 'повторный вход в уровень');

  await evaluate(`document.querySelector('[data-id="l-accept-g1"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor(`document.getElementById('inspector-title').textContent === 'Разбор накладной'`, 'инспектор узла');
  check('клик выбирает узел', true, 'Разбор накладной');

  const overflow = await evaluate(`(() => {
    const bad = [];
    for (const node of document.querySelectorAll('.node')) {
      const box = node.querySelector('.nbg');
      const w = Number(box.getAttribute('width'));
      const h = Number(box.getAttribute('height'));
      for (const text of node.querySelectorAll('text')) {
        const b = text.getBBox();
        if (b.x < -0.5 || b.x + b.width > w + 0.5 || b.y < -0.5 || b.y + b.height > h + 0.5) {
          bad.push(text.textContent + ' [' + Math.round(b.x) + '…' + Math.round(b.x + b.width) + ' из ' + w + ']');
        }
      }
    }
    return bad;
  })()`);
  check('текст не выходит за карточку', overflow.length === 0, overflow.join('; ') || 'все подписи внутри');

  await evaluate(`[...document.querySelectorAll('.inspector-tab')].find(b => b.dataset.tab === 'contract').click()`);
  await waitFor(`document.getElementById('inspector-body').textContent.includes('Расхождение')`, 'вкладка контракта');
  const diff = await evaluate(`document.querySelectorAll('.diff-row').length`);
  check('контракт: фасад выведен', true, `расхождений ${diff}`);

  await evaluate(`document.querySelector('[data-id="l-root-g5"]') || null`);
  await evaluate(`document.querySelector('.crumb').click()`);
  await waitFor(`document.querySelectorAll('.node').length === 10`, 'возврат на корень');
  await evaluate(`document.querySelector('[data-id="l-root-g5"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor(`document.getElementById('inspector-title').textContent === 'Инвентаризация'`, 'узел с нарушенным контрактом');
  await evaluate(`[...document.querySelectorAll('.inspector-tab')].find(b => b.dataset.tab === 'contract').click()`);
  await waitFor(`document.querySelectorAll('.diff-row.removed').length === 1`, 'расхождение контракта');
  const brokenDiff = await evaluate(`document.querySelector('.diff-row.removed')?.textContent ?? ''`);
  check('нарушенный контракт виден', brokenDiff.includes('устаревший вход'), brokenDiff.trim());

  // ── задания (ADR-0009): редактор статуса в инспекторе, бейдж, сохранение ──
  await evaluate(`history.pushState({}, '', '?project=warehouse&level=l-accept-1'); dispatchEvent(new PopStateEvent('popstate'))`);
  await waitFor(`document.querySelector('[data-id="l-accept-1-n3"]')`, 'узел-файл «Разделить партию»');
  await evaluate(`document.querySelector('[data-id="l-accept-1-n3"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor(`document.getElementById('inspector-title').textContent === 'Разделить партию'`, 'инспектор узла-файла');
  await evaluate(`[...document.querySelectorAll('.inspector-tab')].find(b => b.dataset.tab === 'properties').click()`);
  await evaluate(`(() => {
    const select = document.querySelector('#inspector-body .task-edit select');
    if (!select) throw new Error('нет редактора задания');
    select.value = 'active';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(`document.querySelector('[data-id="l-accept-1-n3"]').classList.contains('tk-active')`, 'класс статуса на узле');
  const badge = await evaluate(`document.querySelector('[data-id="l-accept-1-n3"] .tbadge')?.textContent ?? ''`);
  check('статус: бейдж и класс', badge === '◐', badge || 'бейджа нет');

  await send('Page.navigate', { url: `${BASE}/v1/index.html?project=warehouse&level=l-accept-1` });
  await waitFor(`document.querySelector('[data-id="l-accept-1-n3"]').classList.contains('tk-active')`, 'статус после перезагрузки');
  check('статус переживает перезагрузку', true, 'l-accept-1-n3');

  // ── запуск узла-файла: кнопка в инспекторе, подсветка и результат ──
  await evaluate(`document.querySelector('[data-id="l-accept-1-n3"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor(`document.getElementById('inspector-title').textContent === 'Разделить партию'`, 'выбор узла после перезагрузки');
  await evaluate(`[...document.querySelectorAll('.inspector-tab')].find(b => b.dataset.tab === 'content').click()`);
  await waitFor(`document.querySelector('#inspector-body .btn-run')`, 'кнопка запуска');
  await evaluate(`document.querySelector('#inspector-body .btn-run').click()`);
  await waitFor(
    `document.querySelector('[data-id="l-accept-1-n3"]').classList.contains('ran') && document.querySelector('[data-id="l-accept-1-n3"] .nvalue')`,
    'подсветка запуска и чип результата'
  );
  const runLog = await evaluate(`document.getElementById('protocol-body').textContent`);
  check('запуск: подсветка и результат в протоколе', runLog.includes('run.result'), 'run.result');

  await evaluate(`history.pushState({}, '', '?project=warehouse&level=l-accept-1'); dispatchEvent(new PopStateEvent('popstate'))`);
  await waitFor(`document.querySelector('#crumbs .crumb.last')?.title === 'l-accept-1'`, 'уровень процесса');
  const fanIn = await evaluate(
    `[...document.querySelectorAll('.edgeg')].filter(e => e.dataset.to === 'l-accept-1-out').length`
  );
  check('на входе выхода одна связь', fanIn === 1, `связей ${fanIn}`);
  const merges = await evaluate(`document.querySelectorAll('[data-id="l-accept-1-m1"]').length`);
  check('есть узел объединения', merges === 1, 'l-accept-1-m1');
  const mergeInputs = await evaluate(
    `[...document.querySelectorAll('.edgeg')].filter(e => e.dataset.to === 'l-accept-1-m1').length`
  );
  check('объединение собирает потоки', mergeInputs >= 2, `входов ${mergeInputs}`);

  await evaluate(`history.pushState({}, '', '?project=warehouse&level=l-root'); dispatchEvent(new PopStateEvent('popstate'))`);
  await waitFor(`document.querySelectorAll('.node').length === 10`, 'возврат на корень');

  await evaluate(`const s = document.getElementById('search'); s.value = 'штрихкод'; s.dispatchEvent(new Event('input', { bubbles: true }))`);
  await waitFor(`document.querySelectorAll('#rail-body .hit').length > 0`, 'поиск');
  const hits = await evaluate(`document.querySelectorAll('#rail-body .hit').length`);
  check('поиск по проекту', hits > 0, `попаданий ${hits}`);

  await evaluate(`document.getElementById('search').value = ''; document.getElementById('search').dispatchEvent(new Event('input', { bubbles: true }))`);
  await press('Escape');
  await waitFor(`location.search.includes('level=l-root') && !location.search.includes('node=')`, 'выход из выбора');
  check('Esc снимает выбор', true, 'l-root');

  await evaluate(`document.querySelector('[data-id="l-root-g1"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await waitFor(`location.search.includes('level=l-accept')`, 'вход в уровень');
  await press('Escape');
  await waitFor(`location.search.includes('level=l-root')`, 'возврат на корень');
  check('Esc: уровень выше', true, 'l-root');

  await evaluate(`document.querySelector('[data-id="l-root-g1"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 300 }))`);
  await waitFor(`document.getElementById('ctx').classList.contains('open')`, 'контекстное меню');
  check('контекстное меню', true);

  await evaluate(`history.pushState({}, '', '?project=warehouse&level=l-accept'); dispatchEvent(new PopStateEvent('popstate'))`);
  await waitFor(`document.querySelector('.ltab.on')?.dataset.level === 'l-accept'`, 'вкладка «Приёмка»');
  await evaluate(`history.pushState({}, '', '?project=warehouse&level=l-accept-1'); dispatchEvent(new PopStateEvent('popstate'))`);
  await waitFor(`document.querySelector('.ltab.on')?.dataset.level === 'l-accept-1'`, 'вкладка процесса');

  const orderBefore = await evaluate(`[...document.querySelectorAll('.ltab')].map(t => t.dataset.level)`);
  await evaluate(`(() => {
    const src = document.querySelector('.ltab[data-level="l-accept-1"]');
    const dst = document.querySelector('.ltab[data-level="l-root"]');
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    const r = dst.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 2 };
    dst.dispatchEvent(new DragEvent('dragover', at));
    dst.dispatchEvent(new DragEvent('drop', at));
  })()`);
  await waitFor(`document.querySelector('.ltab')?.dataset.level === 'l-accept-1'`, 'перестановка вкладок');
  check('вкладки переставляются', true, `было ${orderBefore.join(' → ')}`);

  await evaluate(`document.querySelector('.ltab[data-level="l-accept"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 90 }))`);
  await waitFor(`document.getElementById('ctx').classList.contains('open')`, 'меню вкладки');
  await evaluate(`[...document.querySelectorAll('#ctx button')].find(b => b.textContent.includes('Закрыть остальные')).click()`);
  await waitFor(
    `document.querySelectorAll('.ltab').length === 1 && document.querySelector('.ltab.on')?.dataset.level === 'l-accept'`,
    'закрыть остальные'
  );
  check('меню вкладки: закрыть остальные', true, 'осталась «Приёмка»');

  const railBefore = await evaluate(`document.querySelector('.rail').getBoundingClientRect().width`);
  await evaluate(`(() => {
    const h = document.getElementById('gutter-rail');
    const r = h.getBoundingClientRect();
    const base = { bubbles: true, pointerId: 1, clientY: r.top + 200 };
    h.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: r.left + 3 }));
    window.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: r.left + 63 }));
    window.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: r.left + 63 }));
  })()`);
  await waitFor(
    `Math.abs(document.querySelector('.rail').getBoundingClientRect().width - ${Math.round(railBefore + 60)}) < 2`,
    'ширина каталога'
  );
  const railAfter = await evaluate(`document.querySelector('.rail').getBoundingClientRect().width`);
  check('граница каталога тянется', Math.abs(railAfter - railBefore - 60) < 2, `${Math.round(railBefore)} → ${Math.round(railAfter)}`);

  const protocolBefore = await evaluate(`document.getElementById('protocol').getBoundingClientRect().height`);
  await evaluate(`(() => {
    const h = document.getElementById('gutter-protocol');
    const r = h.getBoundingClientRect();
    const base = { bubbles: true, pointerId: 2, clientX: r.left + 100 };
    h.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientY: r.top + 3 }));
    window.dispatchEvent(new PointerEvent('pointermove', { ...base, clientY: r.top - 37 }));
    window.dispatchEvent(new PointerEvent('pointerup', { ...base, clientY: r.top - 37 }));
  })()`);
  await waitFor(
    `Math.abs(document.getElementById('protocol').getBoundingClientRect().height - ${Math.round(protocolBefore + 40)}) < 2`,
    'высота протокола'
  );
  const protocolAfter = await evaluate(`document.getElementById('protocol').getBoundingClientRect().height`);
  check('высота протокола тянется', Math.abs(protocolAfter - protocolBefore - 40) < 2, `${Math.round(protocolBefore)} → ${Math.round(protocolAfter)}`);
  const saved = await (async () => {
    for (let i = 0; i < 20; i += 1) {
      const body = await fetch(`${BASE}/api/settings`).then((r) => r.json());
      const height = body.settings?.preferences?.protocolHeight;
      if (typeof height === 'number' && Math.abs(height - protocolAfter) < 2) return height;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  })();
  check('высота протокола запомнена', typeof saved === 'number' && Math.abs(saved - protocolAfter) < 2, `${saved}`);

  await evaluate(`history.pushState({}, '', '?project=warehouse&level=l-root'); dispatchEvent(new PopStateEvent('popstate'))`);
  await waitFor(`document.querySelectorAll('.node').length === 10`, 'корень для предпросмотра');
  await evaluate(`window.uninode.actions.openPreview('l-root-z2')`);
  await waitFor(`!document.getElementById('preview').hidden`, 'панель предпросмотра');
  await waitFor(`document.getElementById('preview-frame').contentDocument?.querySelector('h1') !== null`, 'страница в iframe');
  const h1 = await evaluate(`document.getElementById('preview-frame').contentDocument.querySelector('h1').textContent`);
  check('предпросмотр: заголовок страницы', h1 === 'Страница приёмки', h1);
  const sheets = await evaluate(`document.getElementById('preview-frame').contentDocument.styleSheets.length`);
  check('предпросмотр: стили загрузились', sheets >= 1, `таблиц стилей ${sheets}`);
  const tab = await evaluate(`document.querySelector('.ltab.pv .nm')?.textContent`);
  check('предпросмотр: вкладка в полосе', tab?.includes('Страница приёмки') ?? false, tab);
  await press('Escape');
  await waitFor(`document.getElementById('preview').hidden`, 'Esc закрывает предпросмотр');
  check('Esc закрывает предпросмотр', true);
  const luaHit = await evaluate(`(() => { const e = window.uninode.store.get().index.nodes.find(n => n.preset === 'lua'); window.__lua = e ?? null; return e ? e.id + '|' + e.level : ''; })()`);
  check('есть узел-файл в демо', luaHit !== '', luaHit);
  const [luaId, luaLevel] = luaHit.split('|');
  await evaluate(`window.uninode.actions.openLevel(window.__lua.level, window.__lua.id)`);
  await waitFor(`location.search.includes('node=' + window.__lua.id)`, 'выбор узла-файла');
  await evaluate(`window.uninode.store.set({ lastRuns: Object.assign({}, window.uninode.store.get().lastRuns, (() => { const r = {}; r[window.__lua.id] = { runId: 1, nodeId: window.__lua.id, levelId: window.__lua.level, startedAt: '2026-01-01T00:00:00Z', durationMs: 12, status: 'error', error: 'падение по задумке', log: '', inbox: null, outbox: null, wired: true, fed: 1 }; return r; })()) })`);
  await waitFor(`document.querySelector('.node.failed')?.dataset.id === window.__lua.id`, 'красная рамка у упавшего узла');
  check('журнал: узел помечен ошибкой', true, luaId);
  await waitFor(`document.getElementById('inspector-body').textContent.includes('Последний прогон')`, 'блок журнала в инспекторе');
  await waitFor(`document.getElementById('inspector-body').textContent.includes('падение по задумке')`, 'текст ошибки в инспекторе');
  check('журнал: инспектор показывает прогон', true, luaId);

  // Структура: дерево проекта — уровни-папки, узлы-файлы.
  await evaluate(`document.querySelector('#rail-tabs .tab[data-tab="structure"]')?.click()`);
  await waitFor(`document.getElementById('rail-body').textContent.includes('Файлы проекта')`, 'дерево файлов');
  const treeRows = await evaluate(`document.querySelectorAll('#rail-body .entry').length`);
  check('структура: уровни и файлы в дереве', treeRows > 10, String(treeRows));
  const scriptRow = await evaluate(`[...document.querySelectorAll('#rail-body .entry .kd')].some((k) => k.textContent === 'скрипт')`);
  check('структура: файлы с подписью природы', scriptRow, 'скрипт виден');
  // Свёртка: возврат на корень — тогда любая ветка складывается независимо.
  await evaluate(`window.uninode.actions.navigate('l-root')`);
  const rowsBefore = await evaluate(`document.querySelectorAll('#rail-body .entry').length`);
  await evaluate(`document.querySelector('#rail-body .entry .fold:not(.blank)')?.click()`);
  const rowsFolded = await evaluate(`document.querySelectorAll('#rail-body .entry').length`);
  check('структура: ветка сворачивается значком', rowsFolded < rowsBefore, `${rowsBefore} → ${rowsFolded}`);
  await evaluate(`document.querySelector('#rail-body .entry .fold:not(.blank)')?.click()`);
  const rowsBack = await evaluate(`document.querySelectorAll('#rail-body .entry').length`);
  check('структура: ветка разворачивается значком', rowsBack === rowsBefore, String(rowsBack));
  // Outline: разворачивание файла показывает структуру содержимого,
  // клик по символу открывает файл в инспекторе на нужной строке.
  await evaluate(
    `(() => { const row = [...document.querySelectorAll('#rail-body .entry')].find((r) => r.querySelector('.kd')?.textContent === 'скрипт'); row?.querySelector('.fold')?.click(); return row ? (row.querySelector('.nm')?.textContent ?? '') : ''; })()`
  );
  // «чтение…» — промежуточная строка: ждём настоящие символы или честную пустоту.
  await waitFor(
    `[...document.querySelectorAll('#rail-body .entry.sym .nm')].some((n) => n.textContent !== 'чтение…')`,
    'символы файла в дереве'
  );
  const symText = await evaluate(
    `[...document.querySelectorAll('#rail-body .entry.sym')].map((r) => (r.querySelector('.nm')?.textContent ?? '') + ':' + (r.querySelector('.kd')?.textContent ?? '')).join(', ')`
  );
  check('структура: outline файла показывает функции', symText.includes('функция'), symText);
  await evaluate(`document.querySelector('#rail-body .entry.sym')?.click()`);
  await waitFor(`window.uninode.store.get().inspectorTab === 'content'`, 'вкладка содержимого по символу');
  await waitFor(
    `(() => { const box = document.querySelector('.content-edit'); return !!box && box.selectionEnd > box.selectionStart; })()`,
    'строка выделена в содержимом',
    12000
  );
  const focusLine = await evaluate(
    `(() => { const box = document.querySelector('.content-edit'); return box ? box.value.slice(box.selectionStart, box.selectionEnd) : ''; })()`
  );
  check('структура: клик по символу открывает строку', focusLine.includes('local function'), focusLine);
  await evaluate(
    `[...document.querySelectorAll('#rail-body .entry')].find((r) => r.querySelector('.kd')?.textContent === 'скрипт')?.querySelector('.fold')?.click()`
  );
  await waitFor(`document.querySelectorAll('#rail-body .entry.sym').length === 0`, 'символы скрыты после свёртки');
  check('структура: свёртка файла прячет символы', true);
  const catalogText = await evaluate(`document.querySelector('#rail-tabs .tab[data-tab="catalog"]')?.click(); document.getElementById('rail-body').textContent`);
  check('каталог: только шаблоны, без навигации', !catalogText.includes('Внутри уровня') && !catalogText.includes('Уровень выше'), catalogText.slice(0, 80));
  await evaluate(`document.getElementById('btn-home').click()`);
  await waitFor(
    `location.pathname === '/index.html' && document.querySelectorAll('#projects .card').length > 0`,
    'стартовая страница'
  );
  const cards = await evaluate(`[...document.querySelectorAll('#projects .card b')].map(b => b.textContent)`);
  check('стартовая страница: список проектов', cards.includes('Приложение «Склад»'), cards.join(', '));

  const badId = await fetch(`${BASE}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'Bad Id', name: 'x' })
  }).then((response) => response.status);
  check('API: недопустимый id отклонён', badId === 400, String(badId));
  const duplicate = await fetch(`${BASE}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'warehouse', name: 'x' })
  }).then((response) => response.status);
  check('API: занятый id отклонён', duplicate === 409, String(duplicate));
  const mapIndex = await fetch(`${BASE}/data/uninode-gui/index.json`).then((response) => response.json());
  check(
    'API: роль файла в индексе',
    mapIndex.nodes.some((node) => node.role === 'code' || node.role === 'conf' || node.role === 'data'),
    'роль у файлового узла'
  );

  // Импорт стороннего проекта: путь, загрузка, отказ на чужом файле, уборка.
  for (const id of ['tmp-imp-src', 'tmp-imp-src-2', 'tmp-imp-src-3']) {
    await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' }).catch(() => {});
  }
  const impMade = await fetch(`${BASE}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'tmp-imp-src', name: 'Импорт-источник' })
  }).then((response) => response.status);
  check('API: импорт-источник создан', impMade === 201, String(impMade));
  const byPath = await fetch(`${BASE}/api/projects/import-path`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'data/tmp-imp-src.db' })
  }).then((response) => response.json());
  check(
    'API: импорт по пути — коллизия решена суффиксом',
    byPath.ok === true && byPath.project?.id === 'tmp-imp-src-2',
    JSON.stringify(byPath).slice(0, 140)
  );
  const copyManifest = await fetch(`${BASE}/data/tmp-imp-src-2/project.json`).then((response) => response.json());
  check('API: у копии id = имени файла', copyManifest.id === 'tmp-imp-src-2', String(copyManifest.id));
  const impBytes = await readFile(join(DATA, 'tmp-imp-src.db'));
  const byUpload = await fetch(`${BASE}/api/projects/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent('tmp-imp-src.db') },
    body: impBytes
  }).then((response) => response.json());
  check(
    'API: импорт загрузкой',
    byUpload.ok === true && byUpload.project?.id === 'tmp-imp-src-3',
    JSON.stringify(byUpload).slice(0, 140)
  );
  const junk = await fetch(`${BASE}/api/projects/import-path`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'settings.json' })
  }).then((response) => response.status);
  check('API: чужой файл на импорте отклонён', junk === 400, String(junk));
  for (const id of ['tmp-imp-src', 'tmp-imp-src-2', 'tmp-imp-src-3']) {
    await fetch(`${BASE}/api/projects/${id}`, { method: 'DELETE' });
  }
  const impClean = await stat(join(DATA, 'tmp-imp-src-2.db')).then(() => false).catch(() => true);
  check('API: импортированные проекты убраны', impClean, 'файлов нет');

  await evaluate(`(() => { const n = document.getElementById('p-name'); n.value = 'Тестовый проект'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const slug = await evaluate(`document.getElementById('p-id').value`);
  check('название превращается в id', slug === 'testovyy-proekt', slug);

  await evaluate(`(() => { const i = document.getElementById('p-id'); i.value = '${TEST_PROJECT}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await evaluate(`(() => { const n = document.getElementById('p-name'); n.value = 'Проверка API'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await evaluate(`document.getElementById('create').requestSubmit()`);
  await waitFor(
    `document.getElementById('project-name')?.textContent === 'Проверка API' && !document.getElementById('empty-level')?.hidden`,
    'пустой проект'
  );
  const newTab = await evaluate(`document.querySelector('.ltab .nm')?.textContent ?? ''`);
  check('новый проект: пустой уровень и вкладка', newTab === 'Уровень 1', `вкладка «${newTab}»`);

  await send('Page.navigate', { url: `${BASE}/index.html` });
  await waitFor(
    `[...document.querySelectorAll('#projects .card')].some(a => a.textContent.includes('Проверка API'))`,
    'карточка нового проекта'
  );
  const card = await evaluate(
    `[...document.querySelectorAll('#projects .card')].find(a => a.textContent.includes('Проверка API'))?.textContent ?? ''`
  );
  check('карточка проекта в списке', card.includes('1 уровней') && card.includes('0 узлов'), card.trim());
  check('карточка проекта: время изменения', /\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}/.test(card), card.trim());

  await evaluate(`window.prompt = () => 'Проект переименован'; window.confirm = () => true`);
  await evaluate(
    `[...document.querySelectorAll('#projects .card')].find(c => c.textContent.includes('Проверка API'))?.querySelector('[data-act="rename"]').click()`
  );
  await waitFor(
    `[...document.querySelectorAll('#projects .card b')].some(b => b.textContent === 'Проект переименован')`,
    'переименование проекта'
  );
  check('проект переименован', true, 'Проект переименован');

  await evaluate(
    `[...document.querySelectorAll('#projects .card')].find(c => c.textContent.includes('Проект переименован'))?.querySelector('[data-act="remove"]').click()`
  );
  await waitFor(
    `![...document.querySelectorAll('#projects .card b')].some(b => b.textContent === 'Проект переименован')`,
    'удаление проекта'
  );
  const gone = await stat(join(DATA, `${TEST_PROJECT}.db`)).then(() => false).catch(() => true);
  check('проект удалён с диска', gone, 'файла БД нет');

  // Импорт через хаб: выбранный файл сразу открывает проект, без кнопки.
  await send('Page.navigate', { url: `${BASE}/index.html` });
  await waitFor(`document.readyState === 'complete' && !!document.getElementById('import-file')`, 'секция импорта на хабе');
  const pickLabel = await evaluate(`document.getElementById('import-pick')?.textContent ?? ''`);
  check('импорт: кнопка «Открыть» у поля файла', pickLabel === 'Открыть', pickLabel);
  await fetch(`${BASE}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'tmp-imp-ui', name: 'Открывашка' })
  });
  const sourceCopy = join(tmpdir(), 'tmp-imp-ui-src.db');
  await copyFile(join(DATA, 'tmp-imp-ui.db'), sourceCopy);
  await fetch(`${BASE}/api/projects/tmp-imp-ui`, { method: 'DELETE' });
  const hubDoc = await send('DOM.getDocument', {});
  const hubInput = await send('DOM.querySelector', { nodeId: hubDoc.result.root.nodeId, selector: '#import-file' });
  await send('DOM.setFileInputFiles', { files: [sourceCopy], nodeId: hubInput.result.nodeId });
  await waitFor(`location.pathname === '/v1/' && location.search.includes('project=tmp-imp-ui')`, 'автооткрытие выбранного файла');
  check('импорт: выбранный файл открывает проект', true, 'tmp-imp-ui');
  await send('Page.navigate', { url: `${BASE}/index.html` });
  await waitFor(`[...document.querySelectorAll('#projects .card b')].some(b => b.textContent === 'Открывашка')`, 'карточка открытого проекта');
  check('импорт: открытый проект в списке', true, 'Открывашка');
  await fetch(`${BASE}/api/projects/tmp-imp-ui`, { method: 'DELETE' });
  await rm(sourceCopy, { force: true }).catch(() => {});

  check('без ошибок в консоли', consoleErrors.length === 0, consoleErrors.join(' | ') || '0');
} finally {
  socket.close();
  chrome.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(join(DATA, `${TEST_PROJECT}.db`), { force: true }).catch(() => {});
}

const failed = checks.filter((item) => !item.ok).length;
console.log(`\nпроверок: ${checks.length}, провалено: ${failed}`);
if (failed > 0) process.exitCode = 1;
