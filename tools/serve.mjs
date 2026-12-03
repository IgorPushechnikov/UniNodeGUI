import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './schema.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dataRoot = join(root, 'data');
const args = process.argv.slice(2);
const shouldOpen = args.includes('--open');
const portArg = args.find((item) => /^\d+$/.test(item));
const port = Number(portArg ?? process.env.PORT ?? 8080);
const PORT_TRIES = 10;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.lua': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const MAX_BODY = 4 * 1024 * 1024;

/** Схемы читаются один раз: они часть проекта, а не данных. */
const schemas = {};
for (const name of ['node', 'edges', 'level', 'project']) {
  schemas[name] = JSON.parse(await readFile(join(root, 'shared', 'schema', `${name}.schema.json`), 'utf8'));
}

/** Тело проверяется по схеме до записи: битый файл на диск не попадёт. */
function checkSchema(response, name, body) {
  const errors = validate(schemas[name], body);
  if (errors.length === 0) return true;
  const shown = errors.slice(0, 5).join('; ');
  const rest = errors.length > 5 ? ` и ещё ${errors.length - 5}` : '';
  fail(response, 400, `схема ${name}: ${shown}${rest}`);
  return false;
}

function sendJson(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`${JSON.stringify(payload)}\n`);
}

function fail(response, status, message) {
  sendJson(response, status, { ok: false, error: message });
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('тело запроса больше 4 МБ');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) throw new Error('пустое тело запроса');
  return JSON.parse(text);
}

/**
 * Запись через временный файл: сбой не оставит половину JSON.
 * Имя временного файла уникально, иначе два писателя перетирают друг друга;
 * на Windows переименование иногда упирается в занятый файл — повторяем.
 */
async function writeJson(target, data) {
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temp, target);
      return;
    } catch (error) {
      const retry = attempt < 2 && (error.code === 'EPERM' || error.code === 'EBUSY');
      if (!retry) {
        await rm(temp, { force: true });
        throw error;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 60 * (attempt + 1)));
    }
  }
}

/** Путь внутри data/. Имена проверяются, выход за каталог запрещён. */
function dataPath(...segments) {
  const path = normalize(join(dataRoot, ...segments));
  if (path !== dataRoot && !path.startsWith(dataRoot + sep)) throw new Error('путь вне data/');
  return path;
}

function levelDir(project, level) {
  if (!NAME.test(project)) throw new Error(`недопустимый проект: ${project}`);
  if (!NAME.test(level)) throw new Error(`недопустимый уровень: ${level}`);
  return dataPath(project, 'levels', level);
}

function report(response, target, extra = {}) {
  sendJson(response, 200, { ok: true, path: relative(root, target).replace(/\\/g, '/'), ...extra });
}

const NODE_ROUTE = /^\/api\/projects\/([^/]+)\/levels\/([^/]+)\/nodes\/([^/]+)$/;
const EDGES_ROUTE = /^\/api\/projects\/([^/]+)\/levels\/([^/]+)\/edges$/;
const LEVEL_ROUTE = /^\/api\/projects\/([^/]+)\/levels\/([^/]+)$/;
const LEVELS_ROUTE = /^\/api\/projects\/([^/]+)\/levels$/;
const INDEX_ROUTE = /^\/api\/projects\/([^/]+)\/index$/;
const PROJECT_ROUTE = /^\/api\/projects\/([^/]+)$/;

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** Список проектов: каталог считается проектом, только если в нём есть манифест. */
async function listProjects() {
  const entries = await readdir(dataRoot, { withFileTypes: true });
  const projects = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || !NAME.test(entry.name)) continue;
    const dir = join(dataRoot, entry.name);
    try {
      const project = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8'));
      const index = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'));
      const levels = project.levels ?? [];
      const root = levels.find((level) => level.id === project.rootLevel);
      projects.push({
        id: project.id ?? entry.name,
        name: project.name ?? entry.name,
        levels: levels.length,
        nodes: index.nodes?.length ?? 0,
        atoms: root?.atoms ?? 0
      });
    } catch {
      // каталог без манифеста или с битым JSON — не проект
    }
  }

  projects.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  return projects;
}

/** Пустой проект: один корневой уровень без узлов и связей. */
async function createProject(response, body) {
  const id = String(body.id ?? '').trim();
  const name = String(body.name ?? '').trim();
  if (!NAME.test(id)) return fail(response, 400, 'id проекта: строчные латинские буквы, цифры и дефис');
  if (!name) return fail(response, 400, 'у проекта должно быть название');

  const dir = dataPath(id);
  if (await exists(dir)) return fail(response, 409, `проект ${id} уже есть`);

  const levelId = 'l-root';
  const levelName = 'Уровень 1';
  const project = {
    format: 'uninode/1.0',
    id,
    name,
    rootLevel: levelId,
    levels: [{ id: levelId, name: levelName, parent: null, atoms: 0 }]
  };
  const level = { id: levelId, name: levelName, parent: null, ownerNode: null, nodes: [], camera: { x: 0, y: 0, k: 1 } };
  if (!checkSchema(response, 'project', project)) return;
  if (!checkSchema(response, 'level', level)) return;

  const rootDir = join(dir, 'levels', levelId);
  try {
    await mkdir(join(rootDir, 'nodes'), { recursive: true });
    await writeJson(join(dir, 'project.json'), project);
    await writeJson(join(dir, 'index.json'), { nodes: [] });
    await writeJson(join(rootDir, 'level.json'), level);
    await writeJson(join(rootDir, 'edges.json'), { edges: [] });
  } catch (error) {
    // Каталог появился только что: недописанный проект не должен занимать имя.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  return sendJson(response, 201, { ok: true, project, path: relative(root, dir).replace(/\\/g, '/') });
}

async function handleApi(request, response, pathname) {
  if (pathname === '/api/ping') {
    sendJson(response, 200, { ok: true, writable: true, root: relative(root, dataRoot).replace(/\\/g, '/') });
    return;
  }

  if (pathname === '/api/projects') {
    if (request.method === 'GET') return sendJson(response, 200, { ok: true, projects: await listProjects() });
    if (request.method !== 'POST') return fail(response, 405, 'проекты: поддерживаются GET и POST');
    return createProject(response, await readBody(request));
  }

  let match = pathname.match(NODE_ROUTE);
  if (match) {
    const [, project, level, node] = match;
    if (!NAME.test(node)) return fail(response, 400, `недопустимый узел: ${node}`);
    const dir = join(levelDir(project, level), 'nodes', node);

    if (request.method === 'PUT') {
      const body = await readBody(request);
      if (body.id !== node) return fail(response, 400, `id в теле (${body.id}) не совпадает с адресом (${node})`);
      if (!checkSchema(response, 'node', body)) return;
      await writeJson(join(dir, 'node.json'), body);
      return report(response, dir);
    }
    if (request.method === 'DELETE') {
      await rm(dir, { recursive: true, force: true });
      return report(response, dir, { deleted: true });
    }
    return fail(response, 405, 'узел: поддерживаются PUT и DELETE');
  }

  match = pathname.match(EDGES_ROUTE);
  if (match) {
    const [, project, level] = match;
    if (request.method !== 'PUT') return fail(response, 405, 'связи: поддерживается PUT');
    const body = await readBody(request);
    if (!Array.isArray(body.edges)) return fail(response, 400, 'ожидался объект { edges: [...] }');
    if (!checkSchema(response, 'edges', body)) return;
    const target = join(levelDir(project, level), 'edges.json');
    await writeJson(target, { edges: body.edges });
    return report(response, target, { edges: body.edges.length });
  }

  match = pathname.match(LEVEL_ROUTE);
  if (match) {
    const [, project, level] = match;

    if (request.method === 'DELETE') {
      const dir = levelDir(project, level);
      await rm(dir, { recursive: true, force: true });
      return report(response, dir, { deleted: true });
    }
    if (request.method !== 'PUT') return fail(response, 405, 'уровень: поддерживаются PUT и DELETE');

    const body = await readBody(request);
    if (body.id !== level) return fail(response, 400, `id в теле (${body.id}) не совпадает с адресом (${level})`);
    if (!checkSchema(response, 'level', body)) return;
    const target = join(levelDir(project, level), 'level.json');
    await writeJson(target, body);
    return report(response, target);
  }

  match = pathname.match(INDEX_ROUTE);
  if (match) {
    const [, project] = match;
    if (request.method !== 'PUT') return fail(response, 405, 'индекс: поддерживается PUT');
    if (!NAME.test(project)) return fail(response, 400, `недопустимый проект: ${project}`);
    const body = await readBody(request);
    if (!Array.isArray(body.nodes)) return fail(response, 400, 'ожидался объект { nodes: [...] }');
    const target = dataPath(project, 'index.json');
    await writeJson(target, body);
    return report(response, target, { nodes: body.nodes.length });
  }

  match = pathname.match(PROJECT_ROUTE);
  if (match) {
    const [, project] = match;
    if (!NAME.test(project)) return fail(response, 400, `недопустимый проект: ${project}`);
    const dir = dataPath(project);
    const manifestPath = join(dir, 'project.json');

    if (request.method === 'DELETE') {
      if (!(await exists(manifestPath))) return fail(response, 404, `проекта ${project} нет`);
      await rm(dir, { recursive: true, force: true });
      return sendJson(response, 200, { ok: true, deleted: true, path: relative(root, dir).replace(/\\/g, '/') });
    }

    if (request.method === 'PATCH') {
      const body = await readBody(request);
      const name = String(body.name ?? '').trim();
      if (!name) return fail(response, 400, 'у проекта должно быть название');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.name = name;
      if (!checkSchema(response, 'project', manifest)) return;
      await writeJson(manifestPath, manifest);
      return report(response, manifestPath, { name });
    }

    if (request.method !== 'PUT') return fail(response, 405, 'проект: поддерживаются PUT, PATCH и DELETE');
    const body = await readBody(request);
    if (body.id !== project) return fail(response, 400, `id в теле (${body.id}) не совпадает с адресом (${project})`);
    if (!Array.isArray(body.levels)) return fail(response, 400, 'в манифесте нет списка уровней');
    if (!checkSchema(response, 'project', body)) return;
    await writeJson(manifestPath, body);
    return report(response, manifestPath, { levels: body.levels.length });
  }

  match = pathname.match(LEVELS_ROUTE);
  if (match) {
    const [, project] = match;
    if (request.method !== 'POST') return fail(response, 405, 'создание уровня: поддерживается POST');
    const body = await readBody(request);
    if (!NAME.test(body.id ?? '')) return fail(response, 400, 'у уровня должен быть id вида l-name');
    if (!NAME.test(project)) return fail(response, 400, `недопустимый проект: ${project}`);
    if (!checkSchema(response, 'level', body)) return;

    const dir = levelDir(project, body.id);
    await mkdir(join(dir, 'nodes'), { recursive: true });
    await writeJson(join(dir, 'level.json'), body);
    await writeJson(join(dir, 'edges.json'), { edges: [] });
    return report(response, dir);
  }

  return fail(response, 404, `неизвестный маршрут API: ${pathname}`);
}

async function handle(request, response) {
  try {
    const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
    let pathname = decodeURIComponent(url.pathname);

    if (pathname.startsWith('/api/')) {
      await handleApi(request, response, pathname);
      return;
    }

    if (pathname.startsWith('/.cache')) {
      response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('служебный каталог закрыт');
      return;
    }

    if (pathname.endsWith('/')) pathname += 'index.html';

    const filePath = normalize(join(root, pathname));
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('за пределы каталога нельзя');
      return;
    }

    const info = await stat(filePath);
    if (info.isDirectory()) {
      response.writeHead(302, { location: `${pathname}/` });
      response.end();
      return;
    }

    const data = await readFile(filePath);
    response.writeHead(200, {
      'content-type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-cache'
    });
    response.end(data);
  } catch (error) {
    const status = error.code === 'ENOENT' ? 404 : error instanceof SyntaxError ? 400 : 500;
    const message = status === 404 ? 'не найдено' : status === 400 ? 'некорректный JSON' : error.message;
    if (status === 500) console.error(`${request.method} ${request.url}: ${error.message}`);
    if (response.headersSent) return;
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(message);
  }
}

/** Порт занят: узнать, не наш ли это сервер, чтобы второе окно не понадобилось. */
async function probe(candidate) {
  try {
    const response = await fetch(`http://127.0.0.1:${candidate}/api/ping`, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.ok === true && body.root === 'data' ? body : null;
  } catch {
    return null;
  }
}

/** Один сервер на порт. Занятый порт возвращает null, а не роняет процесс. */
function listenOn(candidate) {
  return new Promise((resolveListen, rejectListen) => {
    const server = createServer(handle);
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') resolveListen(null);
      else rejectListen(error);
    });
    server.once('listening', () => resolveListen(server));
    server.listen(candidate, '127.0.0.1');
  });
}

function openWindow(url) {
  const child = spawn(process.execPath, [join(root, 'tools', 'open.mjs'), url], { detached: true, stdio: 'ignore' });
  child.unref();
}

function announce(actual, reused) {
  const base = `http://localhost:${actual}`;
  if (reused) {
    console.log(`сервер уже работает: ${base}/`);
  } else {
    console.log(`ПОТОК · ${base}/`);
    console.log(`хаб версий: ${base}/index.html`);
    console.log(`v1:        ${base}/v1/index.html`);
    console.log(`запись:    PUT /api/projects/<проект>/levels/<уровень>/nodes/<узел>`);
  }

  if (shouldOpen) openWindow(`${base}/v1/`);
  else if (reused) console.log('окно не открываю: npm run open');
}

for (let step = 0; step < PORT_TRIES; step += 1) {
  const candidate = port + step;
  const server = await listenOn(candidate);
  if (server) {
    announce(candidate, false);
    break;
  }
  if (await probe(candidate)) {
    announce(candidate, true);
    break;
  }
  if (step === PORT_TRIES - 1) {
    console.error(`порты ${port}–${port + PORT_TRIES - 1} заняты чужими приложениями`);
    process.exit(1);
  }
  console.log(`порт ${candidate} занят другим приложением, беру ${candidate + 1}`);
}
