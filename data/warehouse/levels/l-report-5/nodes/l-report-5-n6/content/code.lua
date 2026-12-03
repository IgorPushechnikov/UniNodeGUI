-- Проверить срок годности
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
