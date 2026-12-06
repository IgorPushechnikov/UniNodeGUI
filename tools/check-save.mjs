import { createSaver } from '../v1/app/boot/save.ts';

/**
 * Самопроверка очереди записи: без сервера, на подставном fetch.
 * Проверяем три свойства, от которых зависит вся правка:
 *  - склейка (десять правок одного узла → один запрос с последним телом);
 *  - повтор после сбоя (третья попытка доходит до сервера);
 *  - честный отказ (после всех попыток задача попадает в failed, а не теряется).
 */
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok, detail });

const okResponse = () => ({ ok: true, status: 200, text: async () => '' });
const failResponse = (status = 500) => ({ ok: false, status, text: async () => 'сбой' });

function nodeBody(title) {
  return { id: 'n-1', title };
}

// 1. Склейка: пока первая запись в полёте, последующие с тем же ключом заменяют тело.
{
  const calls = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const saver = createSaver({
    base: 'http://example.test',
    retryDelays: [],
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (calls.length === 1) await gate;
      return okResponse();
    }
  });

  saver.node('warehouse', 'l-root', nodeBody('первый'));
  saver.node('warehouse', 'l-root', nodeBody('второй'));
  const last = saver.node('warehouse', 'l-root', nodeBody('третий'));
  release();

  const outcome = await last;
  await saver.flush();

  check('склейка: запросов не больше двух', calls.length <= 2, `запросов ${calls.length}`);
  check('склейка: последнее тело победило', calls.at(-1).body.title === 'третий', calls.at(-1).body.title);
  check('склейка: адрес верный', calls.at(-1).url === 'http://example.test/api/projects/warehouse/levels/l-root/nodes/n-1', calls.at(-1).url);
  check('склейка: успех доложен', outcome.ok === true, JSON.stringify(outcome));
  check('склейка: очередь пуста', saver.status().pending === 0 && saver.status().state === 'idle', JSON.stringify(saver.status()));
}

// 2. Повтор после сбоя: два отказа, третий проходит.
{
  let attempts = 0;
  const saver = createSaver({
    base: 'http://example.test',
    retryDelays: [0, 0],
    fetchImpl: async () => {
      attempts += 1;
      return attempts < 3 ? failResponse(503) : okResponse();
    }
  });

  const outcome = await saver.node('warehouse', 'l-root', nodeBody('после сбоя'));
  check('повтор: три попытки', attempts === 3, `попыток ${attempts}`);
  check('повтор: запись прошла', outcome.ok === true, JSON.stringify(outcome));
  check('повтор: ошибок нет', saver.failed().length === 0, `failed ${saver.failed().length}`);
}

// 3. Отказ: все попытки провалены — задача остаётся видимой и повторяемой.
{
  let attempts = 0;
  let reported = null;
  const saver = createSaver({
    base: 'http://example.test',
    retryDelays: [0],
    onError: (task, error) => {
      reported = { label: task.label, message: error.message };
    },
    fetchImpl: async () => {
      attempts += 1;
      return failResponse(400);
    }
  });

  const outcome = await saver.node('warehouse', 'l-root', nodeBody('не судьба'));
  check('отказ: две попытки', attempts === 2, `попыток ${attempts}`);
  check('отказ: результат отрицательный', outcome.ok === false && outcome.error.includes('400'), JSON.stringify(outcome));
  check('отказ: задача в списке failed', saver.failed().length === 1, `failed ${saver.failed().length}`);
  check('отказ: ошибка доложена с подписью', reported?.label === 'узел n-1', JSON.stringify(reported));
  check('отказ: состояние error', saver.status().state === 'error', JSON.stringify(saver.status()));
}

// 4. Связи и уровень идут своими адресами.
{
  const calls = [];
  const saver = createSaver({
    base: 'http://example.test',
    retryDelays: [],
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body === undefined ? null : JSON.parse(init.body) });
      return okResponse();
    }
  });

  await saver.edges('warehouse', 'l-root', [{ id: 'e-1' }]);
  await saver.level('warehouse', 'l-root', { id: 'l-root', name: 'Корень' });
  await saver.createLevel('warehouse', { id: 'l-new', name: 'Новый' });
  await saver.removeNode('warehouse', 'l-root', 'n-2');

  check('связи: адрес', calls[0].url.endsWith('/levels/l-root/edges'), calls[0].url);
  check('связи: тело { edges }', Array.isArray(calls[0].body.edges) && calls[0].body.edges.length === 1, JSON.stringify(calls[0].body));
  check('уровень: адрес и метод', calls[1].method === 'PUT' && calls[1].url.endsWith('/levels/l-root'), calls[1].url);
  check('новый уровень: POST в /levels', calls[2].method === 'POST' && calls[2].url.endsWith('/levels'), calls[2].url);
  check('удаление: DELETE без тела', calls[3].method === 'DELETE' && calls[3].body === null, `${calls[3].method} ${calls[3].body}`);
}

// 5. Транзакция: набор операций уходит одним POST, порядок сохранён.
{
  const calls = [];
  const saver = createSaver({
    base: 'http://example.test',
    retryDelays: [],
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: JSON.parse(init.body) });
      return okResponse();
    }
  });

  await saver.transaction('warehouse', [
    { op: 'level', level: { id: 'l-g', name: 'Группа' } },
    { op: 'node', level: 'l-g', node: { id: 'g-1', title: 'Узел' } },
    { op: 'edges', level: 'l-g', edges: [] },
    { op: 'removeNode', level: 'l-root', node: 'n-9' }
  ]);

  const call = calls[0];
  check('транзакция: один запрос', calls.length === 1, `запросов ${calls.length}`);
  check('транзакция: метод POST', call.method === 'POST', call.method);
  check('транзакция: адрес /transaction', call.url.endsWith('/api/projects/warehouse/transaction'), call.url);
  check('транзакция: операции в теле', Array.isArray(call.body.operations) && call.body.operations.length === 4, JSON.stringify(call.body));
  check(
    'транзакция: порядок операций сохранён',
    call.body.operations.map((item) => item.op).join(',') === 'level,node,edges,removeNode',
    JSON.stringify(call.body.operations.map((item) => item.op))
  );
  check('транзакция: очередь пуста', saver.status().state === 'idle', JSON.stringify(saver.status()));
}

// 6. Транзакция с отказом: видна в failed и повторяется целиком.
{
  let attempts = 0;
  let failing = true;
  const bodies = [];
  const saver = createSaver({
    base: 'http://example.test',
    retryDelays: [0],
    fetchImpl: async (url, init) => {
      attempts += 1;
      bodies.push(JSON.parse(init.body));
      return failing ? failResponse(400) : okResponse();
    }
  });

  const ops = [
    { op: 'level', level: { id: 'l-g', name: 'Группа' } },
    { op: 'node', level: 'l-g', node: { id: 'g-1', title: 'Узел' } }
  ];
  const outcome = await saver.transaction('warehouse', ops);
  check('транзакция: отказ доложен', outcome.ok === false && outcome.error.includes('400'), JSON.stringify(outcome));
  check('транзакция: задача в failed', saver.failed().length === 1, `failed ${saver.failed().length}`);

  failing = false;
  await saver.retryFailed();
  // Первая отправка тратит обе попытки (retryDelays), retryFailed — третью.
  check('транзакция: повтор ушёл тем же телом', attempts === 3 && bodies[2].operations.length === 2, `попыток ${attempts}`);
  check('транзакция: после повтора failed пуст', saver.failed().length === 0, `failed ${saver.failed().length}`);
}

const failed = checks.filter((item) => !item.ok);
for (const item of checks) console.log(`${item.ok ? 'ok  ' : 'ПЛОХ'} ${item.name}${item.ok ? '' : `  → ${item.detail}`}`);
console.log(`проверок: ${checks.length}, провалено: ${failed.length}`);
if (failed.length > 0) process.exitCode = 1;
