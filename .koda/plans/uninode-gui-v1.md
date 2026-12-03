# План: UniNodeGUI v1.0

**Проект:** узловой интерфейс с фрактальной свёрткой графа. Папка `UniNodeGUI/` — самостоятельный проект.
**Дата:** 2026-12-01
**Основание:** обсуждения № 01–03 (`UniNodeGUI/Docs/Обсуждение/`), ADR-0001…0003 (`UniNodeGUI/Docs/ADR/`).

## Рамки v1.0

Входит: каркас, чтение проекта с диска, навигация по уровням, сцена, инспектор, поиск, окно ветви, валидатор контрактов, протокол, догфудинг (граф самого интерфейса).

Не входит: редактирование графа, свёртка и разворот, отмена, исполнение, Lua. Это v1.1 и v1.2.

## Принятые ограничения

- Ванильный JavaScript, ES-модули, без сборки и зависимостей.
- Запуск через локальный HTTP-сервер (`tools/serve.ps1`), не `file://`.
- Данные: `project.json` + `index.json` + `levels/<id>/level.json` + `levels/<id>/edges.json` + `levels/<id>/nodes/<nodeId>/node.json`.
- Границы уровня — узлы `in` и `out`; порты фасада группы совпадают с их портами по идентификатору (ADR-0003).
- Пресет узла — подсказка интерфейсу, ядро проверяет контракт (ADR-0001).
- Группа — узел с `childLevel`, отдельного типа нет (ADR-0002).

## Шаги

1. [x] **Каркас проекта и документация**
   - Навыки: `ru-text`
   - Файлы:
     - `UniNodeGUI/README.md`
     - `UniNodeGUI/index.html`
     - `UniNodeGUI/Docs/01-Обзор.md` … `06-Дорожная-карта.md`

2. [x] **Схемы данных и общие модули**
   - Навыки: —
   - Файлы:
     - `UniNodeGUI/shared/schema/project.schema.json`
     - `UniNodeGUI/shared/schema/level.schema.json`
     - `UniNodeGUI/shared/schema/node.schema.json`
     - `UniNodeGUI/shared/schema/edges.schema.json`
     - `UniNodeGUI/shared/schema/module.schema.json`
     - `UniNodeGUI/shared/graph/`
     - `UniNodeGUI/shared/facade/`
     - `UniNodeGUI/shared/validation/`
     - `UniNodeGUI/shared/protocol/`

3. [x] **Демо-данные «Склад»**
   - Навыки: —
   - Файлы:
     - `UniNodeGUI/tools/gen-demo.mjs`
     - `UniNodeGUI/data/warehouse/**`

4. [x] **Каркас v1: оболочка, стили, роутинг**
   - Навыки: —
   - Файлы:
     - `UniNodeGUI/v1/index.html`
     - `UniNodeGUI/v1/app/main.js`
     - `UniNodeGUI/v1/app/boot/`
     - `UniNodeGUI/v1/app/shell/`
     - `UniNodeGUI/v1/styles/`

5. [x] **Сцена и viewport**
   - Навыки: —
   - Файлы:
     - `UniNodeGUI/v1/app/modules/scene/`
     - `UniNodeGUI/v1/app/modules/viewport/`
     - `UniNodeGUI/v1/app/modules/layout/`

6. [x] **Навигация, крошки, поиск, бюджет, мини-карта, окно ветви**
   - Навыки: —
   - Файлы:
     - `UniNodeGUI/v1/app/modules/navigation/`
     - `UniNodeGUI/v1/app/modules/search/`
     - `UniNodeGUI/v1/app/modules/budget/`
     - `UniNodeGUI/v1/app/boot/route.js`

7. [x] **Инспектор и окно настроек**
   - Навыки: —
   - Файлы:
     - `UniNodeGUI/v1/app/shell/inspector.js`
     - `UniNodeGUI/v1/settings.html`

8. [x] **Генератор графа интерфейса и данные `uninode-gui`**
   - Навыки: —
   - Файлы:
     - `UniNodeGUI/tools/build-graph.mjs`
     - `UniNodeGUI/**/module.json`
     - `UniNodeGUI/data/uninode-gui/**`

9. [x] **Сервер запуска и приёмка в браузере**
   - Навыки: —
   - Файлы:
     - `UniNodeGUI/tools/serve.mjs`, `UniNodeGUI/tools/serve.ps1`
     - `UniNodeGUI/tools/check-data.mjs`, `UniNodeGUI/tools/check-imports.mjs`, `UniNodeGUI/tools/smoke.mjs`
   - Итог: 13 дымовых проверок пройдено, ошибок данных нет.

## Критерии приёмки

- `http://localhost:8080/` открывает хаб версий.
- `http://localhost:8080/v1/` открывает проект «Склад» на корневом уровне.
- Двойной клик по группе открывает её уровень, `Esc` возвращает назад, крошки кликабельны.
- На экране одного уровня не больше 60 узлов; счётчик бюджета показывает долю от всех узлов проекта.
- Инспектор показывает свойства, контракт с diff, содержимое и связи выделенного узла.
- Поиск находит узлы на любой глубине.
- Валидатор показывает статусы `ok` / `stale` / `broken` и объясняет расхождение.
- Проект `uninode-gui` открывается и показывает структуру самого интерфейса.
- Окно ветви (`?level=<id>`) открывается как полный shell со всеми панелями.
