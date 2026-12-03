# KODA.md — Контекст проекта base-uni-ml-cs-final

> Файл контекста для AI-плагина Koda (аналог AGENTS.md): плагин автоматически подгружает его как системный контекст при работе с этим репозиторием. Актуализирован **31.08.2026** по фактическому коду (верифицировано сборкой, SDK 10.0.303). Полный анализ: `Docs/Анализ 2/`.

## Обзор проекта

**AI Multy Node** — мультиузловая когнитивная система, моделирующая человеческое мышление с двумя полушариями: **FSA** (логическое, rule-based, матрица 3×3) и **Understanding** (конвейер понимания L1–L14), соединёнными через **CognitiveBus**. Опыт накапливается в доменных SQLite-БД (самообучение), поиск — гибридный (FTS5 + векторный HNSW).

**Текущий этап (по факту кода и конфига):** сборка зелёная (0 ошибок / 247 предупреждений). В `Config/appconfig.toml` включены централизованное управление, ПА и оба cognitive-клиента (understanding-system, fsa-system). Understanding и FSA обрабатывают запросы параллельно, финалы агрегируются в шине по correlationId.

## Технологии (факт из CognitiveCore.csproj)

- **Язык:** C# (.NET 10.0, `LangVersion=latest`, SDK `Microsoft.NET.Sdk.Web`)
- **Nullable:** `enable`; **Unsafe:** `enable` (SIMD в HNSW); **ImplicitUsings:** `disable`
- **БД:** SQLite — `Microsoft.Data.Sqlite 9.0.0` + `SQLitePCLRaw.lib.e_sqlite3 3.53.3` (FTS5)
- **Конфиг:** TOML — `Tomlyn 0.19.0`
- **Веб/API:** `Swashbuckle.AspNetCore 6.6.2`, `Microsoft.AspNetCore.OpenApi 8.0.0`
- **Тесты:** MSTest 2.2.10 + Test.Sdk 17.3.2 (подключены к основному csproj; тесты в `Tests/`)

## Сборка и запуск

```bash
dotnet build base-uni-ml-cs-final            # сборка
dotnet run --project base-uni-ml-cs-final -- --cli   # CLI-режим (AiTerminal + InternalTerminalServer на named pipes, Windows-only)
dotnet run --project base-uni-ml-cs-final    # GUI-режим (Console.ReadKey)
dotnet test base-uni-ml-cs-final             # тесты (3 файла: шина ×2, HNSW ×1)
```

## Конфигурация

Файл: **`Config/appconfig.toml`** (TOML, не JSON!). Загрузка — `Config/ConfigurationLoader.cs`, валидация — `Config/ConfigurationValidator.cs`.

```toml
[cognitiveBus]
enableCentralizedManagement = true   # клиенты из конфига вместо endpoint-ов
enableAbstractionSpace = true        # Пространство Абстракций
maxMessageSize = 1048576
defaultTimeout = 30000

[[cognitiveSystems]]                 # understanding-system (UnderstandingClient)
[[cognitiveSystems]]                 # fsa-system (FSAClient)
```

Внимание: `Service/ConfigProvider.cs` читает конфигурацию **также из БД** — два источника правды (известная проблема).

## Архитектура (факт)

```
CognitiveSystem (Program.cs, ручное DI, 479 строк)
├── CognitiveBus — шина (Channel<T>): pub/sub + request/response + клиенты
│   └── агрегация финалов fsa.final + understanding.final по correlationId
├── FSA — логическое полушарие (132 файла)
│   ├── Matrix/Core — FSAMatrixEngine (спираль: MaxCycles=3, Sufficiency=0.85)
│   ├── Matrix/Functions — 9 функций: Row1_What F1–F3, Row2_How F4–F6, Row3_When F7–F9
│   ├── Matrix/Layers — L5…L11, L14; Matrix/Helpers — ActionEvaluator, IntentAnalyzer…
│   └── Services — FSAEndpoint + партиал-хендлеры, ConvolutionEngine, QueryComplexityAnalyzer
├── UnderstandingPipeline — 13 активных уровней (L13 Safety удалён из кода)
│   ├── L1 Surface → L2 Semantic → L3 Contextual → L4 Domain → L5 Strategic
│   ├── L6 MetaCognitive → L7 Emotional → L8 UserModeling → L9 Philosophical → L10 Universal
│   ├── L11 ResponseGeneration → L12 ResponseValidation → L14 FeedbackLoop
│   └── L9–L10 получают allLevelResults для cross-layer анализа
├── SmartMemory (папка Service/, namespace CognitiveCore.SmartMemory — исторически)
│   ├── DomainMLMemoryManager — доменные SQLite-БД (источник истины)
│   ├── HybridSearchService — FTS5 (BM25) + HNSW (768-мерные эмбеддинги)
│   └── Hnsw/ — HNSW на чистом C# (unsafe SIMD), M=16, efConstruction=200, efSearch=64
└── AbstractionSpace — сессии абстракций (./Database/abstraction_sessions/)
Периферия: Calculator, Cli, Api (minimal API), CXD (.dcxd/.tcxd/.vcxd), Config (TOML)
```

### Поток данных (по коду)

1. Запрос → `external.request` (CognitiveBus).
2. Обрабатывают оба полушария (клиенты из конфига при `enableCentralizedManagement=true`, иначе endpoint-ы).
3. Память — через `memory.query.request` → `MemoryEndpoint` → SmartMemory.
4. L6+ получают `allLevelResults`; L9–L10 — кросс-слойный анализ; опыт пишется через `_domainMemory.Save()`.
5. Финалы: `fsa.final` + `understanding.final` → агрегация в шине → `external.response`.

### CognitiveBus (Communication/)

- Топики: `external.request`, `fsa.analysis.complete`, `fsa.final`, `understanding.result/.final/.progress`, `memory.*`, `external.response`.
- Endpoints: `UnderstandingEndpoint`, `FSAEndpoint`, `MemoryEndpoint`, `SearchBusEndpoint`, `IndexingBusEndpoint`.
- Клиенты: `UnderstandingClientWrapper`, `FSAClientWrapper` (ICognitiveClient); `DialogueOrchestrator` — оркестрация диалогов.

## Структура директорий (факт)

```
base-uni-ml-cs-final/
├── Program.cs            — точка входа + CognitiveSystem (композиционный корень)
├── Config/               — appconfig.toml + загрузчик/валидатор
├── Communication/        — CognitiveBus, endpoints (Memory/Search/Indexing), DialogueOrchestrator
├── Service/              — SmartMemory: DomainMLMemoryManager, HybridSearch, Hnsw/, ConfigProvider, UnifiedLogger
├── Understanding/        — Levels 1–14 (без L13), Pipeline/, Results/, Services/ (Endpoint + партиалы)
├── FSA/                  — Matrix/ (Core, Functions Row1–3, Helpers, Layers L5–L11+L14), Services/ (FSAEndpoint)
├── AbstractionSpace/     — сессии абстракций, движки слияния/сравнения
├── Cognitive/            — интеграция грамматических БЗ (namespace CognitiveCore.KnowledgeBase)
├── Calculator/           — фасад + endpoint + операции категорий A–E
├── Cli/                  — AiTerminal, InternalTerminalServer (named pipes), CliInterface
├── Api/                  — ApiModule.cs (minimal API: /api/health, /api/process)
├── CXD/                  — CxdDocumentManager, VisualSchemaWriter
├── Database/             — доменные SQLite-БД, схемы, ApplyMigrations.cs
├── Docs/                 — документация (см. «Карта документации»)
├── Tests/                — 3 тест-файла (шина ×2, HNSW ×1)
└── My_Node_Instance/     — развёрнутая копия узла (артефакты; в git не добавлять)
```

## Правила разработки

### Стиль кодирования
- **Nullable:** `enable` — использовать `?` / `!`; **не добавлять новые CS86xx-предупреждения** (сейчас 247 — цель снижения).
- **Языки:** комментарии/логи — русский; идентификаторы — английский.
- **Error handling:** try-catch с fallback на каждом уровне (graceful degradation).
- **DI:** явные конструкторы, опциональные параметры с дефолтами; без контейнера.
- **Размер файлов:** < 500 строк (порог FSA_CODE). Превышение → разбивать на `partial class` в подпапке `<ИмяКласса>/`.
- **Бэкапы:** НЕ создавать `.bak` — история в git (откат: `git checkout -- <путь>`).

### Тестирование
- MSTest, тесты в `Tests/`; HNSW-тесты обязательны к прогону при изменении векторного поиска.

### Ключевые принципы
1. Core-логика без внешних зависимостей (HNSW на чистом C#).
2. Graceful degradation — сбой уровня не роняет систему.
3. ПА и FSA переключаются конфигом (`enableAbstractionSpace`, `cognitiveSystems[].enabled`).
4. Опыт пишется в доменную память (`_domainMemory.Save()`).
5. Новый модуль → endpoint + партиал-хендлеры + клиент-обёртка (единый стиль шины).
6. Миграции атомарно: код + документация (README/KODA) + конфиг в одном изменении.

## Известные проблемы (полный список — Docs/Анализ 2/03_АНОМАЛИИ_И_ТЕХДОЛГ.md)

- **Namespace ≠ папка:** `Service/` → `CognitiveCore.SmartMemory` (15 файлов), `Cognitive/` → `CognitiveCore.KnowledgeBase`.
- **Дубли:** `class MatrixFunction` ×6; старые 9 функций (`Bil.cs`…) рядом с новыми F1–F9.
- **Заглушки:** `CognitiveSystem.StartAsync/StopAsync` — только логи; мёртвый `tasks` в `CognitiveBus.PublishAsync`.
- **Pending-утечки:** `_pendingRequests` / `_pendingFinalCorrelationIds` без TTL.
- **Два источника конфига:** TOML + ConfigProvider из БД.
- **Intent classification** — узкий набор интентов; **SessionManager** — in-memory.

## Нейро-слой (neuro/ — в разработке)

- **Роль:** нейро-модули (модели, а не символьный пайплайн). Understanding сам по себе беседовать не может — L11 подбирает ответ из шаблонов `response_templates` или ретривалом из БД; свободную речь должен дать нейро-слой.
- **Статус:** `normalizer` — готов и обучен (Sage-FRED-T5-95M + LoRA, JSON stdin/stdout, «запускается из C#»); **генератор — решено (2026-09-29): Koda + Qwen3.5-0.8B (плагин VSCode) вместо RWKV** — RWKV-заготовка из `neuro/config.toml` отменена, свободную речь даёт связка Koda+Qwen3.5, узел остаётся понимающим (сводка спирали + ретривал); `styler` (rut5-base-styler) — заготовка без кода; `requirements.txt` пуст; в C# не подключён (0 ссылок).
- **Известный конфликт:** нормализация ломает математические выражения — при подключении обязателен bypass по regex-детектору `\d+[+\-*/^]\d+`.
- Подробности: `Docs/Анализ 2/05_НЕЙРО_СЛОЙ.md`.

## NeuroNode (NeuroNode/ — автономный нейрон-узел, готова база)

Автономный узел «нейрон + память» вне CognitiveCore: ядро познания **NBFSA** (`.cs` править запрещено) + память опыта **«БЫЛ»** на SQLite. Детали — `NeuroNode/README.md`.

- **Структура:** `src/NeuroNode.Memory` (BylTurnMemory: append-only журнал в `byl.db` + векторы в `vectors.db` (партиал BylTurnMemory.Vectors, sealed partial), contentless FTS5, metadata-таблица FastCXD; реестр доменов DatabaseConnectionManager System/Learned/External; DomainMLMemoryManager; DatabaseSettings — раскладка БД из конфига), `src/NeuroNode.App` (мультидоменный узел: NeuronInstance — универсальный нейрон + доменная БД; AddNeuron — динамическое добавление; Repl), `src/NeuroNode.Bus` (NeuroBus: pub/sub на Channel + латентности; NodeConfig — загрузчик Config/NodeConfig.json; NodeOrchestrator — маршрутизация по доменам, параллельно/последовательно по конфигу; Escalation — контракты E0–E5), `src/NeuroNode.Llm` (TextPreprocessor по LLM/rules.json; Analyst/: конвейер S1/S2+Compare, LessonWriter (поле rule в уроках), RuleEvolution (счётчики confirm/refute по правилам, отчёт «правила к пересмотру», кандидаты на новые правила — только отчёт, правка rules.json коммитом человека), LearningReport+Digest, эскалация EscalationRunner+исполнители E0/E1/E3/E5, справочники ReferenceIndexer/GrammarBridge/ReferenceExecutor/ReferenceBootstrapper), `src/NeuroNode.Mcp` (MCP-сервер stdio, протокол 2024-11-05), `src/NeuroNode.Host` (Exe: смоук / `--cli` / `--mcp`, композиция из конфига), `Tests/` (самопроверки `--test`: память, шина, препроцессор, Analyst, уроки, эволюция правил, каркас доменов, обучение, эскалация, справочники — EXIT=0; `--combat` — боевой прогон полного конвейера на живых сервисах с записью в боевые БД; `--migrate` / `--reindex` / `--rebuild` / `--archive` — служебные режимы этапа 1).
- **Принцип:** нейрон УНИВЕРАЛЕН (спираль одна, абстрактные сущности/связи); специализация = файл БД домена; добавление нейрона = запись в `Config/NodeConfig.json` (neurons[]) + домен, код не меняется. Режим запуска (parallel/seq) — настройка orchestration. Домены coding/dialogue/excel включены в конфиг (шаг 10: каркас доменных БД + детекторы rules.json: sql_keywords, dialogue_question, dialogue_greeting, excel_sheet).
- **БД — трёхслойная память (этап 1, раскладка в конфиге, не в коде):** `database.*` — `root` (`../Database`), `domainSubfolder` (модульный принцип: домен = подкаталог, базы не свалены), `bylFilePattern` (`byl.db`) + `vectorFilePattern` (`vectors.db`). Корень — `NeuroNode/Database/<домен>/byl.db` (журнал опыта, первичный слой) + `<домен>/vectors.db` (векторы-рефлексы, выводной слой; таблица multi-model: PK record_id+model_id, смена эмбеддера = перезапись строк) + `<домен>/workspace.db` (рабочий набор — выводной слой из журнала, пересобирается `--rebuild`). CWD не влияет. Вектор пишется в vectors.db ДО COMMIT журнала (сбой вектора → откат журнала); поиск — двухшаговый (топ-K из vectors.db → догрузка записей из byl.db по IN(ids)). При старте — идемпотентный bootstrap справочников E3: учебник → `references/`, правила русского языка → `russian_grammar/` (маркеры в metadata).
- **Жизненный цикл (служебные режимы Tests/):** `--migrate` — разовый перенос старых `memory_<домен>.db` → `byl.db`+`vectors.db` (FTS пересобирается, идемпотентно, старые файлы не удаляются); `--reindex` — пересчёт векторов, журнал не трогается (смена эмбеддера, чистка висячих векторов через ATTACH); `--rebuild` — пересборка workspace.db из журнала (бит-в-бит воспроизводимо, критерий «почему» для отбора); `--archive` — архивация записей журнала старше N дней в zip `Archive/<домен>/<домен>-<ГГГГ-ММ>.zip` (NDJSON; zip проверяется до удаления, удаляется только пересобираемое; журнал — только архивировать). Сессии dialogue: `sessions/<id>/chat.dcxd` — выводная проекция журнала (FastCXD v1.1, provenance в metadata_json блоков).
- **Прогон:** `dotnet build NeuroNode/src/NeuroNode.Host`; `dotnet run --project NeuroNode/Tests --no-build -- --test` (самопроверки) / `-- --combat` (боевой прогон полного конвейера на живых сервисах GLiNER :8023 + эмбеддер :8026 с записью в боевые БД) / `-- --verify` (экзамен ворот выхода, 24 проверки на временных файлах/БД); конфиг — `NeuroNode/Config/NodeConfig.json` (NEURO_CONFIG/NEURO_DB_DIR). Боевой эмбеддер — nomic-embed-text-v2-moe (:8026, dim=768), Gemma :8021 — legacy для отката.
- **Верификация (этапы 2–3, ворота V в AnalystPipeline):** трёхточечная — CRYSTAL (интерпретация Compare: красный только Success=false при сработавших детекторах S1, расхождения — учебный сигнал, не блок) → INTENT (точка 2, цель: заявленное пользователем намерение против кандидата символьного контура `IntentDetector` — вопрос/команда/утверждение; расхождение — учебный сигнал, не блок; LLM-кандидат Qwen :8025 — план, порт позже) → DOC (снимок документации: путь/mtime/SHA-256, базовый снимок фиксируется при первом `Capture()`, `Recapture()` — обновление; stale — пометка, не блок). Реестр снимка — metadata experience-домена (ключ `doc_snapshot`); состав файлов — секция `documentation.*` конфига. Verdict(Ok, Reason, Checks) → поле Verification в AnalystResult + строка в ReportLine. Вход намерения: `--ask … --intent <класс>`, REPL `/intent`.
- **MCP-инструменты:** `neuro_understand` (цикл познания), `neuro_memory_search` (FTS5+LIKE-фолбэк), `neuro_memory_save` (прямая запись опыта).
- **Справочный слой (уровни 4–6):** учебники русского (Росаков, МРП) в машиночитаемом Markdown — `Docs/Учебники/Рус/TEXTBOOK_MCP/` (оглавление + 10 томов; DOCX/PDF/EPUB/XLSX вне git, `.gitignore`); FTS-индекс в домене `references`; ссылки с маркерами (раздел/пункт/пример) без LLM; урок из ссылки с самопроверкой → БЫЛ; аналитик 5 стадий (ссылка→уроки→грамматика→спираль→LLM); грамматика: SQL-выгрузка 2176 правил → JSON-словарь (`GrammarBridge`).
- **Ограничения:** MCP-ресурсы/промпты не реализованы; вывод сводки спирали сериализует List именем типа (косметика); эскалации E2/E4 (внешние ресурсы) — заготовки без исполнителей.
- **Дорожная карта:** `Docs/NeuroNode - план поэтапного ввода языкового функционала.md` — уровни 0–6 сделаны; далее: уровень 7 (доменные нейроны морфологии/синтаксиса), 8 (активное обучение диалогом), 9 (FastCXD-обмен), 10 (самоорганизация реестра).

## Карта документации

| Документ | Роль |
|---|---|
| `README.md` | Витрина проекта (обзор, стек, ссылки) |
| `KODA.md` | Этот файл — контекст AI-агента (Koda) |
| `Docs/Анализ 2/` | Текущий глубокий анализ (метрики, архитектура, аномалии, план P0–P3) |
| `Docs/architectural-components/` | Справочник модулей (проверять актуальность путей!) |
| `Docs/LOGGING.md` | Документация логирования |
| `Docs/NeuroNode - план поэтапного ввода языкового функционала.md` | Дорожная карта NeuroNode (уровни 0–10) |
| `Docs/Эпистемология NeuroNode - Знания, Опыт и Рефлексы.md` | Теория трёхслойной памяти: знания/опыт/рефлексы (§1–8) |
| `Docs/Архитектура Нейрона - Специалист против Жидкого Червя.md` | Теория нейрона: ворота, дуга, Голос, планировщик (§1–13) |
| `Docs/Система Верификации - Три Точки Опоры.md` | Теория верификации: логика/цель/контекст |
| `Docs/План Реализации - Переход к Трёхслойной Памяти.md` | Этапы внедрения трёхслойной памяти (1, 1б, 2–5) |
| `Docs/Дизайн этапа 2 - Пятипортовый нейрон и трёхточечная верификация.md` | Дизайн этапа 2 (подтверждён 2026-10-01, дефолты; этап сделан) |
| `KnowledgeBases/*.md` | Отчёты и гайды по базам знаний |

