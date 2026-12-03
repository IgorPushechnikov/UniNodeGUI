# План: интеграция LLM-инфраструктуры в NeuroNode (эмбеддер, NER, Analyst, самообучение)

> Создан: 2026-09-28. Контекст: сравнительные тесты эмбеддеров завершены (победила
> EmbeddingGemma-300M, dim=768; Qwen3-0.6B — план Б), GLiNER v2.5 проверен живьём
> (русские сущности + кодовые метки, ~350 мс, тесты: ModuleLLM/Dialogue/test_gliner_*.py).
> Архитектурные решения согласованы с пользователем (диалог от 2026-09-27/28).

## Целевая структура

```
ВХОД (текст)
   ├──► Внешний контур: rules.json (нарезка+regex ru/en) → GLiNER (8023) → Gemma (8021)
   ├──► Внутренний контур: нейрон NBFSA по сырому входу (L0 сырой → L1 слова →
   │        L2 структуры → L3 сущности → L4 связи)
   ├──► Compare (расхождения = аномалии = учебный сигнал)
   ▼
«БЫЛ» (доменные SQLite): entity_observation, ner_lesson, pattern;
   домены (модульный принцип: подкаталоги Database/<домен>/): experience,
   references, russian_grammar; задел: coding, dialogue, excel
   ▼
Эволюция: счётчики confirm/refute правил → правила закрепляются/правятся (коммитом);
   при накоплении датасета — дообучение (задел на самостоятельность без моделей)

Лестница эскалации (политика, конфиг): E0 правила+опыт → E1 внешний контур →
   E2 нейрон-модели → E3 справочники (docs-домены) → E4 интернет (опц.) → E5 пользователь
Триггер: SufficiencyAssessor.Gaps (уже есть в NBFSA) + расхождения Compare.

Порты: 8021 Gemma-эмбеддер (осн.) | 8022 Qwen3-0.6B (запас) | 8023 NER-сервис |
   8024 Qwen3.5-генератор (план док. 09).
Решения: regex-правила — внешний файл rules.json В GIT (веса/бинарники — вне);
   статистика срабатываний — «БЫЛ»; max_width=12 GLiNER — слова (не BPE-токены),
   длинные сущности режутся — лечится нарезкой клауз ≤14 слов + склейкой нейроном.
```

## Шаги

1. [x] **rules.json + Preprocessor** (готово: 8/8 проверок в Tests/PreprocessorChecks)
   - Файл правил (в git, JSON): нарезка (предложения/клаузы, max_words=14, min_words=4),
     regex-детекторы ru+en (дата, число, код-файл, сумма), bypass `\d+[+\-*/^]\d+`,
     секции `domains` (default/coding/dialogue/excel).
   - C#-класс `TextPreprocessor` (NeuroNode.App или отдельный NeuroNode.Llm):
     загрузка правил, нарезка, детекторы, метрики.
   - Навыки: koda-coder
   - Файлы: `NeuroNode/LLM/rules.json`, `NeuroNode/src/NeuroNode.Llm/TextPreprocessor.cs`

2. [x] **ner-сервис (порт 8023)** (готово: `NeuroNode/services/ner_service.py`,
   stdlib HTTP, /health=200 только после прогрева; /health+проверки — зелёные)
   - Python-сервис в стиле llama-server: HTTP `/ner` (стадии: prep-only / gliner /
     full), `/health`, прогрев при старте (первый вызов 35 с → рабочий ~350 мс).
   - Источник: ModuleLLM/PyTorch/GLiNER-Small-v2.5, gliner 0.2.29 (venv есть).
   - Навыки: koda-coder
   - Файлы: `NeuroNode/LLM/ner-service/ner_server.py`, `start_ner_service.ps1`

3. [x] **Смоук конвейера на русских записях** (готово: `NeuroNode/services/ner_smoke.py`,
   EXIT=0: запуск+прогрев 30 с, /extract 314–716 мс CPU, средняя 456 мс;
   4 русские записи (проза/код/Excel/документ), edge cases, живость сервиса)

4. [x] **C#-мосты сервисов** (готово: LlamaEmbeddingClient 8021 + GlinerClient 8023,
    UTF-8/Content-Length фиксы; ServiceBridgeChecks зелёные/SKIP без сервисов)

5. [x] **BylTurnMemory: векторный поиск Gemma-768** (готово: embeddingDimension=768,
    model_id="embeddinggemma-300m", порог 0.50 по живым замерам; VectorPipelineChecks)

6. [x] **Analyst-конвейер + Compare** (готово: NeuroNode.Llm/Analyst — нейрон главный
    исполнитель, S1/S2 сенсоры в Context, S0=онто-срез, Compare — сбор мнений
    (согласие ≥2 = confirm, одиночное = расхождение); AnalystChecks 12/12)

7. [x] **Уроки в «БЫЛ»** (готово: LessonWriter — entity_observation/ner_lesson/pattern
    с provenance; LearningReport — сводка «чему научился» + DigestAsync (подборка
    по частям, дедупликация, ранжирование по силе); LessonChecks 9/9, LearningChecks 12/12)

8. [x] **Эскалационная политика E0–E5** (готово: контракты EscalationRequest/Outcome/
    IEscalationExecutor + EscalationPolicy в NeuroNode.Bus; GapPolicy (гэп полноты→E0,
    уверенность/гармония→E1, провал→E1) + EscalationRunner + исполнители E0/E1/E5
    (Self — повтор с known-опытом из DigestAsync+сырого поиска, External — Analyst-цикл,
    UserQuestion — делегат REPL) в NeuroNode.Llm/Analyst; NodeOrchestrator — хук
    Escalate + NeuronFinal.Gaps; конфиг: escalationThreshold=0.75, карта уровней;
    EscalationChecks зелёные: сквозной сценарий E0 с подкреплением опытом)

9. [x] **Справочники (references-домен)** (готово: ReferenceIndexer — нарезка MD
   по заголовкам/абзацам ≤14 слов → домен references (1473 куска учебника
   TEXTBOOK_MCP, provenance source/section); GrammarBridge — read-only ридер
   Russian_Grammar.db (109 правил, веса pattern×3/description×2/examples×1,
   порог 2 слова против шума, provenance rule_id); ReferenceExecutor — E3-исполнитель
   (порядок источников: правила → учебник); ReferenceBootstrapper — идемпотентная
   индексация при старте узла (маркеры reference_indexed в metadata); ReferenceChecks
   зелёные)
   - Файлы: `NeuroNode/src/NeuroNode.Llm/Analyst/ReferenceIndexer.cs`,
     `GrammarBridge.cs`, `ReferenceExecutor.cs`, `ReferenceBootstrapper.cs`

10. [x] **Эволюция правил + каркас доменов** (готово: LessonWriter проставляет
    поле `rule` в уроках; RuleEvolution — счётчики confirm/refute, precision,
    отчёт «правила к пересмотру» + кандидаты на новые правила (только отчёт,
    правка rules.json — человеком коммитом); RuleEvolutionChecks зелёные;
    домены coding/dialogue/excel включены в NodeConfig.json, DomainFrameworkChecks —
    подкаталоги/metadata/изоляция/динамическое добавление; детекторы доменов
    rules.json: sql_keywords, dialogue_question, dialogue_greeting, excel_sheet;
    боевой прогон --combat: 106 подтверждений / 0 расхождений, уроки по доменам
    experience 36 / coding 32 / dialogue 18 / excel 20, эмбеддер dim=768)
    - Навыки: koda-coder
    - Файлы: `NeuroNode/src/NeuroNode.Llm/Analyst/RuleEvolution.cs`,
      `NeuroNode/Tests/RuleEvolutionChecks.cs`, `NeuroNode/Tests/DomainFrameworkChecks.cs`,
      `NeuroNode/Tests/CombatRun.cs` (режим `--combat`), `NeuroNode/LLM/rules.json`,
      `NeuroNode/Config/NodeConfig.json`, `NeuroNode/README.md` (раздел «Эволюция
      правил»), `KODA.md`

## Шаг 1а: мультидоменность (готово)

- NeuroNode.App переключается на DatabaseConnectionManager (реестр доменов
  System/Learned/External уже есть в NeuroNode.Memory) + DomainMLMemoryManager.
- metadata-таблица (FastCXD-паттерн: domain_name, schema_template, model_id, created_at)
  в каждой доменной БД.
- Тест: 3+ домена, запись/поиск в правильные домены, QueryAll с пометкой _domain.

## Шаг 1б: NeuroBus + NodeConfig + оркестратор (готово: BusChecks 9/9)

- NeuroNode.Bus (новый проект): упрощённый CognitiveBus — pub/sub на Channel<T>,
  регистрация клиентов (INeuroClient с подписками), роли (worker/analyst/
  orchestrator/reference/observer), упрощённая диагностика (латентности по топикам).
- NodeOrchestrator: маршрутизация запроса по доменам, correlationId, сбор финалов,
  каркас эскалации E0–E5.
- Config/NodeConfig.json — ЕДИНАЯ точка настройки узла, в git, русские комментарии
  ($comment-ключи): bus, neurons[] (id/role/domain/db/enabled — нейрон добавляется
  конфигом), domains, orchestration (maxRounds, priority, escalation), services
  (порты 8021/8023).
- Ключевой принцип (зафиксирован пользователем): нейрон УНИВЕРАЛЕН — спираль одна,
  специализация = файл БД домена; экземпляры нейрона запускаются последовательно/
  параллельно, синхронно/асинхронно — код не меняется, добавляются только настройки
  и домены. Алгоритмика — позже.

## Шаг 9а: каталог БД + пути в конфиге (готово)

- Раскладка БД перенесена в конфиг (пути НЕ в коде): секция `database.*` —
  `root` (`../Database`), `domainSubfolder` (модульный принцип: домен = подкаталог),
  `filePattern` (`memory_{domain}.db`). Реализация: `DatabaseSettings` в
  `NeuroNode.Memory` (Bus→App цикл недопустим), проброс через `NeuroNode.AddNeuron`.
- CWD больше не влияет: корень — относительно директории конфига
  (`NeuroNode/Database/`); приоритет — `NEURO_DB_DIR`.
- Устранены файлы-призраки: реестр доменов и BylTurnMemory вычисляют ОДИН путь
  (раньше реестр создавал плоский `Database/memory_x.db`, память писала в подкаталог).
- Чистка фанских `Database/` (корень репозитория, Host, App, mcp_smoke) — удалены;
  `.gitignore` дополнен `NeuroNode/Database/`.

## Отменённые/поглощённые подзадачи

- ~~Правила в БД~~ → rules.json в git (решено ранее).
- ~~Тесты препроцессора на одном домене~~ → будут перенесены в мультидоменный смоук.
- NBFSA/.cs не менять (контракты через Context и мосты).
- Веса/бинарники — вне git (NeuroNode/LLM/models, server*, logs; rules.json — в git).
- Не включать E4 (интернет) в проде без явного решения пользователя.
- Шаги 1–6 — работающая инфраструктура; 7–10 — самообучение (можно итерировать).

## Критерии готовности
- Поиск по «БЫЛ» возвращает семантически похожие записи (векторы Gemma 768). ✅
- ner-сервис стабильно < 500 мс на реплике после прогрева. ✅ (351–766 мс в бою, ~450 мс среднее)
- Compare даёт отчёт расхождений; уроки пишутся в «БЫЛ». ✅ (боевой прогон: 106 подтверждений, уроки по доменам)
- Справочник (например, глоссарий) индексируется и находится через E3. ✅
- Шаг 10 (эволюция правил + каркас доменов): ✅ — все 10 шагов плана завершены (2026-09-29).
  Генератор свободной речи: Koda + Qwen3.5-0.8B (плагин VSCode) вместо RWKV —
  RWKV-заготовка из neuro/config.toml отменена, нейро-слой узла остаётся
  понимающим (сводка спирали + ретривал), речь — на стороне Koda.
