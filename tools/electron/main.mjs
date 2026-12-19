import { app, BrowserWindow, Menu, WebContentsView, ipcMain } from 'electron';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Десктоп-обёртка ПОТОКа: окно с полосой вкладок как в браузере.
 * Каждая вкладка — отдельная WebContentsView со своей страницей (хаб,
 * проекты, открытые в новой вкладке уровни). Сервер приложение
 * поднимает само: сначала ищет живой, иначе запускает tools/serve.mjs.
 */

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = process.argv.includes('--check');
const STRIP_HEIGHT = 40;
const PORTS = [8080, 8081, 8082, 8083];

/** Живой сервер: отвечает на /api/projects одним из портов. */
async function probe(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/projects`, { signal: AbortSignal.timeout(500) });
    return response.ok ? port : null;
  } catch {
    return null;
  }
}

async function findRunningServer() {
  for (const port of PORTS) {
    const alive = await probe(port);
    if (alive) return alive;
  }
  return null;
}

/** Запуск tools/serve.mjs: фактический порт берём из его stdout. */
function spawnServer() {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [join(root, 'tools', 'serve.mjs')], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('сервер не поднялся за 20 с'));
    }, 20_000);
    child.stdout.on('data', async (chunk) => {
      buffer += chunk.toString('utf8');
      const match = buffer.match(/localhost:(\d+)/);
      if (!match) return;
      const port = Number(match[1]);
      for (let step = 0; step < 40; step += 1) {
        if (await probe(port)) {
          clearTimeout(timer);
          resolve({ child, port });
          return;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 200));
      }
    });
    child.stderr.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`сервер завершился с кодом ${code}`));
    });
  });
}

let win = null;
let serverPort = null;
let serverChild = null;
let nextTabId = 1;
let activeTabId = null;
/** Вкладки в порядке открытия: id → { id, view, title, url }. */
const tabs = new Map();

const hubUrl = () => `http://127.0.0.1:${serverPort}/index.html`;

function tabList() {
  return [...tabs.values()].map((tab) => ({ id: tab.id, title: tab.title, url: tab.url, active: tab.id === activeTabId }));
}

function broadcast() {
  if (win && !win.isDestroyed()) win.webContents.send('tabs:changed', tabList());
}

function activeView() {
  const tab = tabs.get(activeTabId);
  return tab ? tab.view : null;
}

/** Раскладка: полоса вкладок сверху, активная страница занимает остальное. */
function layout() {
  if (!win) return;
  const [width, height] = win.getContentSize();
  for (const tab of tabs.values()) {
    if (tab.id === activeTabId) tab.view.setBounds({ x: 0, y: STRIP_HEIGHT, width, height: height - STRIP_HEIGHT });
    else tab.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  }
}

function createTab(url) {
  const view = new WebContentsView({
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  const tab = { id: nextTabId, view, title: 'Новая вкладка', url: url ?? hubUrl() };
  nextTabId += 1;
  tabs.set(tab.id, tab);

  const web = view.webContents;
  web.on('page-title-updated', (_event, title) => {
    tab.title = title;
    broadcast();
  });
  const rememberUrl = (_event, address) => {
    tab.url = address;
    broadcast();
  };
  web.on('did-navigate', rememberUrl);
  web.on('did-navigate-in-page', rememberUrl);
  // Ссылки «в новом окне» из приложения открываем новой вкладкой, не окном.
  web.setWindowOpenHandler(({ url: target }) => {
    createTab(target);
    return { action: 'deny' };
  });

  win.contentView.addChildView(view);
  activateTab(tab.id);
  void web.loadURL(tab.url);
  return tab.id;
}

function activateTab(id) {
  if (!tabs.has(id)) return;
  activeTabId = id;
  layout();
  broadcast();
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  const order = [...tabs.keys()];
  const index = order.indexOf(id);
  tabs.delete(id);
  win.contentView.removeChildView(tab.view);
  tab.view.webContents.close();
  if (activeTabId === id) {
    const neighbor = order[index + 1] ?? order[index - 1] ?? null;
    activeTabId = null;
    if (neighbor !== null) activateTab(neighbor);
  }
  broadcast();
  if (tabs.size === 0 && win) win.close();
}

function cycleTab(step) {
  const order = [...tabs.keys()];
  if (order.length < 2) return;
  const index = order.indexOf(activeTabId);
  activateTab(order[(index + step + order.length) % order.length]);
}

function registerMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Вкладки',
        submenu: [
          { label: 'Новая вкладка', accelerator: 'CmdOrCtrl+T', click: () => createTab() },
          { label: 'Закрыть вкладку', accelerator: 'CmdOrCtrl+W', click: () => closeTab(activeTabId) },
          { label: 'Следующая вкладка', accelerator: 'Ctrl+Tab', click: () => cycleTab(1) },
          { label: 'Предыдущая вкладка', accelerator: 'Ctrl+Shift+Tab', click: () => cycleTab(-1) },
          { type: 'separator' },
          { label: 'Перезагрузить', accelerator: 'CmdOrCtrl+R', click: () => activeView()?.webContents.reload() },
          { label: 'Инструменты разработчика', accelerator: 'F12', click: () => activeView()?.webContents.toggleDevTools() }
        ]
      }
    ])
  );
}

function registerIpc() {
  ipcMain.handle('tabs:list', () => tabList());
  ipcMain.handle('tabs:new', (_event, payload) => createTab(payload?.url));
  ipcMain.handle('tabs:close', (_event, payload) => closeTab(payload?.id));
  ipcMain.handle('tabs:activate', (_event, payload) => activateTab(payload?.id));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#1c1c1c',
    autoHideMenuBar: false,
    show: !CHECK,
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.on('resize', layout);
  win.on('closed', () => {
    win = null;
  });
  void win.loadFile(join(HERE, 'shell.html'));
}

function killServer() {
  if (!serverChild) return;
  try {
    serverChild.kill();
  } catch {
    // уже не работает
  }
  serverChild = null;
}

async function start() {
  registerIpc();
  serverPort = await findRunningServer();
  if (!serverPort) {
    const started = await spawnServer();
    serverPort = started.port;
    serverChild = started.child;
  }
  createWindow();
  registerMenu();
  await new Promise((resolveReady) => win.webContents.once('did-finish-load', resolveReady));
  createTab();
  if (CHECK) {
    const pageErrors = [];
    const collectErrors = (web) => {
      web.on('console-message', (event) => {
        const level = typeof event === 'object' && event !== null ? event.level : event;
        const message = typeof event === 'object' && event !== null ? event.message : arguments[2];
        if (level === 2 || level === 'error') pageErrors.push(String(message ?? '').slice(0, 200));
      });
      web.on('render-process-gone', (_event, details) => pageErrors.push(`render gone: ${details.reason}`));
    };
    createTab(`http://127.0.0.1:${serverPort}/v1/?project=warehouse`);
    for (const tab of tabs.values()) collectErrors(tab.view.webContents);
    // Ждём, пока приложение v1 подставит имя проекта в заголовок вкладки
    // (page-title-updated приходит в главный процесс без опроса страницы).
    const titles = () => [...tabs.values()].map((tab) => tab.title);
    let settled = false;
    for (let step = 0; step < 60 && !settled; step += 1) {
      settled = titles().some((title) => title.includes('Склад'));
      if (!settled) await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    }
    if (!settled || tabs.size < 2) {
      console.error(`электрон: вкладки не загрузились (${titles().join(' | ')})`);
      console.error(`электрон: ошибки страницы: ${pageErrors.slice(0, 8).join(' || ') || 'нет'}`);
      app.exit(1);
      return;
    }
    console.log(`электрон: ок — сервер на порту ${serverPort}, вкладок ${tabs.size}: ${titles().join(' | ')}`);
    app.exit(0);
    return;
  }
  broadcast();
}

app.whenReady().then(() => {
  start().catch((error) => {
    console.error(`электрон: ${error instanceof Error ? error.message : String(error)}`);
    killServer();
    app.exit(1);
  });
});

app.on('window-all-closed', () => {
  killServer();
  app.quit();
});
