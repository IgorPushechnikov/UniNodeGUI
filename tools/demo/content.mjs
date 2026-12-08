/** Тексты файлов в папке content/ для демонстрационных узлов. */

const LUA_TEMPLATE = (title) => `-- ${title}
-- Входы приходят таблицей inbox, выходы пишутся в outbox.

local function itogo(rows)
  local summa = 0
  for _, row in ipairs(rows) do
    summa = summa + (row.qty or 0)
  end
  return summa
end

local function pusto(doc)
  return doc == nil or doc.rows == nil
end

local doc = inbox[1]

if pusto(doc) then
  outbox.error = "нет документа"
  return
end

local rows = doc.rows or {}

outbox.itog = { count = #rows, total = itogo(rows) }
`;

const PROMPT_TEMPLATE = (title) => `# ${title}

Запрос: содержимое узла, пришедшее на вход.
Схема ответа: { "ответ": "text", "уверенность": "num" }
Модель: локальная.
Журнал: обязателен, запись при каждом вызове.
При невалидном ответе результат уходит на порт «ошибка».
`;

const NOTE_TEMPLATE = (title) => `${title}

Заметка не участвует в исполнении. Читает человек.
`;

export function contentFor(node) {
  const runtime = node.content?.runtime;
  if (runtime === 'lua') return LUA_TEMPLATE(node.title);
  if (runtime === 'prompt') return PROMPT_TEMPLATE(node.title);
  if (runtime === 'markdown') return NOTE_TEMPLATE(node.title);
  if (runtime === 'page') return PAGE_TEMPLATE(node.title);
  return null;
}

const PAGE_CSS = `:root { --accent: #2563eb; --bg: #f8fafc; --line: #e2e8f0; }
* { box-sizing: border-box; }
body { margin: 0; font: 15px/1.5 system-ui, sans-serif; background: var(--bg); color: #0f172a; }
.wrap { max-width: 720px; margin: 0 auto; padding: 32px 24px; }
h1 { font-size: 22px; margin: 0 0 4px; }
.sub { color: #64748b; margin: 0 0 24px; }
table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid var(--line); }
th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--line); }
th { font-size: 12px; text-transform: uppercase; color: #64748b; }
tr.done td.status { color: #16a34a; }
tr.active td.status { color: var(--accent); }
tr.todo td.status { color: #94a3b8; }
.bar { height: 6px; background: var(--line); margin-top: 24px; }
.bar i { display: block; height: 100%; width: 45%; background: var(--accent); }
`;

const PAGE_TEMPLATE = (title) => {
  const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <div class="wrap">
    <h1>${title}</h1>
    <p class="sub">Проектируемая страница приёмки: статус партий и прогресс смены.</p>
    <table>
      <thead>
        <tr><th>Партия</th><th>Позиции</th><th>Статус</th></tr>
      </thead>
      <tbody>
        <tr class="done"><td>П-1042</td><td>320</td><td class="status">принята</td></tr>
        <tr class="active"><td>П-1043</td><td>180</td><td class="status">на приёмке</td></tr>
        <tr class="todo"><td>П-1044</td><td>0</td><td class="status">ожидает</td></tr>
      </tbody>
    </table>
    <div class="bar"><i></i></div>
  </div>
</body>
</html>
`;
  return [
    { path: 'content/index.html', text: html },
    { path: 'content/style.css', text: PAGE_CSS }
  ];
};
