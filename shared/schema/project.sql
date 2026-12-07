-- ============================================================
-- ПОТОК (UniNodeGUI) — шаблон БД проекта
-- ============================================================
-- Статус: принят (ADR-0006, v1.4). JSON-схемы в этом же каталоге
-- остаются контрактом API-слоя (сервер <-> браузер).
-- Назначение: один SQLite-файл = один проект (data/<проект>.db).
-- База: SQLite 3, без расширений. Создание файла:
--   sqlite3 data/<проект>.db < shared/schema/project.sql
--   (project_id, project_name, root_level вносит миграция)
-- ============================================================
-- Принципы схемы:
--  1. Всё содержимое узла — явные колонки, а не JSON-строки.
--     Исключение одно: value (значение константы любого типа).
--  2. Инварианты ADR enforcement-ятся базой, где это выражается
--     декларативно; остальное — валидатор приложения
--     (shared/validation), он остаётся истиной по семантике.
--  3. Идентификаторы — стабильные строки (как в файлах сейчас):
--     «app.core», «l-modules», «e-modules-12». AUTOINCREMENT нет.
--  4. Комментарии и имена — чтобы схему мог читать и человек,
--     и AI одним SQL-запросом: SELECT sql FROM sqlite_master.
-- ============================================================

PRAGMA foreign_keys = ON;

-- ------------------------------------------------------------
-- Метаданные файла (как в FastCXD: key-value, обязательна)
-- ------------------------------------------------------------
-- format_version — версия этой схемы, например '1.0'
-- format_type    — всегда 'uninode-sql'
-- project_id     — идентификатор проекта ('warehouse')
-- project_name   — отображаемое имя
-- root_level     — id корневого уровня (FK на levels.level_id)
CREATE TABLE metadata (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Постоянные метки формата: вносятся при создании файла,
-- миграция дополняет project_id, project_name, root_level.
INSERT INTO metadata (key, value) VALUES
    ('format_version', '1.0'),
    ('format_type',    'uninode-sql');

-- ------------------------------------------------------------
-- Уровни. Один уровень = один экран интерфейса.
-- Корневой уровень: parent_id IS NULL и owner_node_id IS NULL.
-- Вложенный уровень: оба поля заполнены; owner_node_id указывает
-- на групповой узел родителя (ADR-0001, ADR-0002).
-- ord — порядок уровня в манифесте проекта (project.levels[]).
-- atoms — счётчик атомов из манифеста; хранится как есть, потому что
-- у писателей разная семантика (генератор — кумулятив поддерева,
-- свёртка в интерфейсе — прямые не-граничные узлы).
-- camera — вид уровня при последнем закрытии (k > 0).
-- ------------------------------------------------------------
CREATE TABLE levels (
    level_id      TEXT PRIMARY KEY,
    ord           INTEGER NOT NULL DEFAULT 0,
    name          TEXT NOT NULL,
    parent_id     TEXT REFERENCES levels(level_id) ON DELETE CASCADE,
    owner_node_id TEXT,
    atoms         INTEGER NOT NULL DEFAULT 0,
    camera_x      REAL NOT NULL DEFAULT 0,
    camera_y      REAL NOT NULL DEFAULT 0,
    camera_k      REAL NOT NULL DEFAULT 1 CHECK (camera_k > 0),
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ------------------------------------------------------------
-- Узлы — универсальный контейнер (node.json, ADR-0001).
-- Поля прежнего content разнесены в колонки:
--   note, value, fields_json, runtime, entry.
-- view_icon / view_color — представление (иконка и цвет карточки).
-- ord — позиция в списке уровня (прежний порядок level.nodes[]).
-- Ограничения:
--   - у граничного узла заполнен boundary, у остальных NULL;
--   - граничный узел не может содержать уровень (ADR-0003).
-- ------------------------------------------------------------
CREATE TABLE nodes (
    node_id        TEXT PRIMARY KEY,
    level_id       TEXT NOT NULL REFERENCES levels(level_id) ON DELETE CASCADE,
    title          TEXT NOT NULL CHECK (length(title) > 0),
    preset         TEXT NOT NULL CHECK (preset IN
                     ('group', 'op', 'lua', 'ai', 'const', 'note', 'merge', 'boundary', 'html', 'source')),
    boundary       TEXT CHECK (boundary IN ('in', 'out')),
    -- child_level_id без FK: клиент шлёт узел раньше восстановления вложенного
    -- уровня (отмена разворота), существование уровня проверяет валидатор.
    child_level_id TEXT,
    effect         TEXT NOT NULL DEFAULT 'pure' CHECK (effect IN ('pure', 'read', 'write', 'ext')),
    deterministic  INTEGER NOT NULL DEFAULT 1 CHECK (deterministic IN (0, 1)),
    view_icon      TEXT,
    view_color     TEXT,
    pos_x          REAL NOT NULL DEFAULT 0,
    pos_y          REAL NOT NULL DEFAULT 0,
    note           TEXT,
    value          TEXT,            -- значение константы, JSON любого типа
    fields_json    TEXT,            -- поля таблицы (role=data), JSON-массив NodeField
    runtime        TEXT,            -- вид исполнения (ADR-0009)
    entry          TEXT,            -- точка входа (файл из node_files)
    task_status    TEXT CHECK (task_status IN ('todo', 'active', 'done', 'blocked')),
    task_note      TEXT,            -- фидбек задания: почему на этом этапе
    role           TEXT CHECK (role IS NULL OR role IN ('code', 'conf', 'data')),
    CHECK (role IS NULL OR preset = 'source'),  -- роль только у файлового узла
    CHECK (
        (preset = 'boundary' AND boundary IN ('in', 'out'))
        OR (preset <> 'boundary' AND boundary IS NULL)
    ),
    CHECK (preset <> 'boundary' OR child_level_id IS NULL)
);

-- ------------------------------------------------------------
-- Состав уровня: порядок узлов уровня (порядок level.nodes[]).
-- Отдельная таблица, а не колонка nodes.ord, потому что список
-- уровня приходит раньше строк узлов (POST /levels перед PUT узлов).
-- node_id без FK на nodes: клиент пишет уровень раньше узлов.
-- ------------------------------------------------------------
CREATE TABLE level_nodes (
    level_id TEXT NOT NULL REFERENCES levels(level_id) ON DELETE CASCADE,
    node_id  TEXT NOT NULL,
    ord      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (level_id, node_id)
);

-- ------------------------------------------------------------
-- Порты — это контракт узла (прежний node.contract).
-- Одна таблица для всех узлов: у атома — его порты, у группы —
-- объявленные порты фасада, у границы — сторона уровня.
-- Вход фасада уровня = выходные порты узла boundary='in'
-- (derivePorts становится запросом, см. виды ниже).
-- ------------------------------------------------------------
CREATE TABLE ports (
    node_id  TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
    port_id  TEXT NOT NULL,
    side     TEXT NOT NULL CHECK (side IN ('in', 'out')),
    name     TEXT NOT NULL CHECK (length(name) > 0),
    type     TEXT NOT NULL DEFAULT 'any' CHECK (type IN
             ('any', 'num', 'text', 'bool', 'record', 'list', 'stream')),
    port_ord INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (node_id, port_id)
);

-- ------------------------------------------------------------
-- Связи уровня (edges.json).
-- Связь всегда порт -> порт и всегда внутри уровня (ADR-0003).
-- Инвариант ADR-0004 «на входной порт — одна связь» выражен
-- UNIQUE (to_node_id, to_port_id): второй поток в тот же вход
-- база отклонит сама.
-- Сторону (выход -> вход) и совместимость типов база не
-- проверяет — это семантика валидатора приложения.
-- ------------------------------------------------------------
CREATE TABLE edges (
    edge_id    TEXT PRIMARY KEY,
    level_id   TEXT NOT NULL REFERENCES levels(level_id) ON DELETE CASCADE,
    ord        INTEGER NOT NULL DEFAULT 0,
    from_node  TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
    from_port  TEXT,
    to_node    TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
    to_port    TEXT,
    -- Порты nullable: у функциональной связи kind='ref' конца без порта.
    -- kind='ref' — функциональная связь (код — данные, точка входа), портов
    -- не имеет; подпись label утверждает человек в паспорте module.json.
    kind       TEXT CHECK (kind IS NULL OR kind IN ('port', 'ref')),
    label      TEXT,
    -- Ссылку на порты и уникальность входа (fan-in) не ставим: во время
    -- свёртки/разворота группы связанное состояние расходится по двум уровням,
    -- а правила портов проверяет валидатор, как в файлах.
    CHECK (from_node <> to_node)
);

-- ------------------------------------------------------------
-- Публикуемые настройки узла (node.params, аналог Publish).
-- value_json — текущее значение, JSON любого типа.
-- ------------------------------------------------------------
CREATE TABLE params (
    node_id     TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
    param_id    TEXT NOT NULL,
    name        TEXT NOT NULL,
    type        TEXT NOT NULL DEFAULT 'any' CHECK (type IN
                ('any', 'num', 'text', 'bool', 'record', 'list', 'stream')),
    target_node TEXT NOT NULL,
    target_field TEXT NOT NULL,
    value_json  TEXT,
    param_ord   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (node_id, param_id)
);

-- ------------------------------------------------------------
-- Файлы содержимого узла (прежняя папка content/): код, промпты.
-- name — прежний entry ('main.lua', 'prompt.md'). Текст храним
-- как есть; sha256 — для дедупликации и контроля изменений.
-- ------------------------------------------------------------
CREATE TABLE node_files (
    node_id  TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
    name     TEXT NOT NULL,
    mime     TEXT NOT NULL DEFAULT 'text/plain',
    content  TEXT NOT NULL,
    sha256   TEXT,
    PRIMARY KEY (node_id, name)
);

-- ------------------------------------------------------------
-- Журнал прогонов узла-файла (ADR-0009, наблюдение за исполнением).
-- Это журнал событий, а не контент проекта: у записи сквозной
-- номер (rowid), стабильные строковые идентификаторы не нужны.
-- Хранится последний прогон и история (обрезается до 20 записей
-- на узел при записи). inbox_json / outbox_json — снимки таблиц
-- контракта на момент прогона; log — собственный вывод скрипта
-- до маркера результата.
-- ------------------------------------------------------------
CREATE TABLE runs (
    run_id       INTEGER PRIMARY KEY,
    node_id      TEXT NOT NULL REFERENCES nodes(node_id) ON DELETE CASCADE,
    level_id     TEXT,
    started_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    duration_ms  INTEGER NOT NULL DEFAULT 0,
    status       TEXT NOT NULL CHECK (status IN ('ok', 'error', 'timeout')),
    error        TEXT,
    log          TEXT,
    inbox_json   TEXT,
    outbox_json  TEXT,
    wired        INTEGER NOT NULL DEFAULT 1 CHECK (wired IN (0, 1)),
    fed          INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_runs_node ON runs(node_id, run_id);

-- ------------------------------------------------------------
-- Индексы под запросы интерфейса и ИИ
-- ------------------------------------------------------------
CREATE INDEX idx_nodes_level  ON nodes(level_id);
CREATE INDEX idx_nodes_child  ON nodes(child_level_id) WHERE child_level_id IS NOT NULL;
CREATE INDEX idx_ln_node      ON level_nodes(node_id);
CREATE INDEX idx_edges_level  ON edges(level_id);
CREATE INDEX idx_edges_from   ON edges(from_node);
CREATE INDEX idx_edges_to     ON edges(to_node);
CREATE INDEX idx_ports_type   ON ports(type);

-- ------------------------------------------------------------
-- Виды для чтения (Text-to-SQL для ИИ, отладка для человека)
-- ------------------------------------------------------------

-- Граф уровня одной выборкой: связь + имена и типы обоих портов.
CREATE VIEW v_edges AS
SELECT
    e.level_id,
    e.edge_id,
    e.from_node,  fn.title  AS from_title,  e.from_port,  fp.name AS from_port_name,  fp.type AS from_type,
    e.to_node,    tn.title  AS to_title,    e.to_port,    tp.name AS to_port_name,    tp.type AS to_type
FROM edges e
JOIN nodes fn ON fn.node_id = e.from_node
JOIN nodes tn ON tn.node_id = e.to_node
JOIN ports fp ON fp.node_id = e.from_node AND fp.port_id = e.from_port
JOIN ports tp ON tp.node_id = e.to_node   AND tp.port_id = e.to_port;

-- Фасад каждого вложенного уровня: порты, выведенные из граничных
-- узлов (derivePorts становится запросом). Вход фасада — выходные
-- порты узла boundary='in'; выход фасада — входные порты узла
-- boundary='out'. Объявленный контракт группы сравнивается с этим
-- видом (diffContract).
CREATE VIEW v_facades AS
SELECT
    lvl.level_id,
    lvl.parent_id,
    lvl.owner_node_id,
    CASE b.boundary WHEN 'in' THEN 'in' ELSE 'out' END AS side,
    p.port_id,
    p.name,
    p.type,
    p.port_ord
FROM levels lvl
JOIN nodes b ON b.level_id = lvl.level_id AND b.preset = 'boundary'
JOIN ports p ON p.node_id = b.node_id
WHERE (b.boundary = 'in'  AND p.side = 'out')
   OR (b.boundary = 'out' AND p.side = 'in');
