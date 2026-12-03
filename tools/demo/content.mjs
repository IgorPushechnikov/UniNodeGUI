/** Тексты файлов в папке content/ для демонстрационных узлов. */

const LUA_TEMPLATE = (title) => `-- ${title}
-- Входы приходят таблицей inbox, выходы пишутся в outbox.
local doc = inbox[1]

if doc == nil then
  outbox.error = "нет документа"
  return
end

local rows = doc.rows or {}
local total = 0

for _, row in ipairs(rows) do
  total = total + (row.qty or 0)
end

outbox.itog = { count = #rows, total = total }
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
  return null;
}
