# Синхронизация документации с кодом (v1.6)

## Контекст

История git: 38 коммитов, последние — 08.12.2026. Код ушёл вперёд: Electron-обёртка,
конструктор БД, панель «Структура» с outline, импорт проекта, API v1, узлы данных на карте.
Документация обновлялась только в `AGENTS.md` и `Docs/06`. Отставание: README — 27 коммитов,
KODA — 20, Docs/02–03 — 21, Docs/04 — 24, Docs/01 — 30, Docs/05 — 37.

Правила не нарушены, а изменены: решение об отказе от Electron (§2 обсуждения № 07) отменено
кодом коммита `32128f0`. Это фиксируется новым ADR-0010, а не считается нарушением.

## Задачи

1. [x] ADR-0010 «Обёртка Electron» + реестр ADR.
2. [x] README: Electron, хранение, версии, проверки, структура.
3. [x] KODA.md: зависимости, десктоп, проверки, структура, состояние, шаги.
4. [x] Docs/01-Обзор: возможности после v1.5, структура, запуск.
5. [x] Docs/02-Архитектура: settings.json, .ts, модули, API, проверки.
6. [x] Docs/03-Модель-данных: task, fields, role, source/html, runs.
7. [x] Docs/04-Протокол и Docs/05-Дизайн-система.
8. [x] Протокол обсуждения № 14 + реестр.
9. [x] AGENTS.md: состав зависимостей; сверка ссылок.

## Опорные факты

- Node >= 24.13; `node:sqlite`; TypeScript 7 + Vite; Electron 43.4.1.
- Проверки: check-imports 54, check-schema 33, check-save 28, check-run 19,
  smoke 63, smoke-edit 58, smoke-dbapply 12; check-data, check-labels, big-level.
- Electron: `npm run electron`, `npx electron . --check`; порты 8080–8083;
  `tools/electron/{main.mjs,preload.cjs,shell.html}`.
- Новые маршруты: `POST /api/run`, `GET .../runs`, `GET .../bundle`,
  `POST .../db/apply`, `POST /api/projects/import-path`, `POST /api/projects/import`.
- Схема узла: `task`, `fields`, `role`; пресеты `source`, `html`.
- Таблица `runs`; роль файла `code/conf/data`.
