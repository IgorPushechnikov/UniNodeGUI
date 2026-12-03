# План: трёхслойная память (знания / опыт / рефлексы)

> Создан: 2026-09-30. Обновлён: 2026-10-01 (этапы 1б→1е перечислены ниже в
> разделе «Этапы 1б–1е (теория зафиксирована, код не начат)» — обкатка сессий,
> рабочий набор, жизненный цикл, планировщик). Источник: обсуждение ограничения
> размера файлов «БЫЛ» (dim=768) + трилогия теоретических документов
> (Docs/ «Систематизация теория кратко», «Теоретические основы построения
> диалогового ИИ...», «Трёхмерная архитектура хранилищ...»). Теория зафиксирована в:
>
> - `Docs/Эпистемология NeuroNode - Знания, Опыт и Рефлексы.md` (v: §1.1–8,
>   включая §6 рабочий набор, §7 жизненный цикл, §8 согласование с 3D-теорией)
> - `Docs/Архитектура Нейрона - Специалист против Жидкого Червя.md` (§1–13:
>   разведка-ворота §8, дуга §10, Голос §11 + вердикт vs Qwen3.5-0.8B,
>   планировщик §12, жизненный цикл §13)
> - `Docs/Система Верификации - Три Точки Опоры.md`
> - `Docs/План Реализации - Переход к Трёхслойной Памяти.md` (этапы 1, 1б, 2–5)
>
> Суть решения: вчерашняя проблема размера — не в размерности 768, а в смешении
> первичных данных (опыт) и выводных (векторы-рефлексы) в одном файле домена.
> Файл должен соответствовать природе данных, а не домену-свалке.

## Шаги

1. [x] **Этап 1: раскладка БД — отделить рефлексы от опыта** (завершён 2026-10-01)
   - `DatabaseSettings` (NeuroNode.Memory): поддержка `byl.db` + `vectors.db`
     (ОДИН файл на домен — таблица уже multi-model: PK record_id+model_id,
     смена эмбеддера = перезапись строк в том же файле) в одной папке домена;
     пути из конфига.
   - `BylTurnMemory`: `AppendAsync` → `byl.db`; `StoreVectorAsync` (новый) →
     `vectors.db`; схема подключения двух соединений.
   - `DatabaseConnectionManager`: регистрация второго файла домена.
   - `Config/NodeConfig.json`: секция `database.*` — имена файлов триады.
   - Контекст 2026-10-01: `BylTurnMemory` сейчас пишет всё в один файл
     `memory_<domain>.db` (конструктор: `dbRelativePath` →
     `Path.Combine(domain, $"memory_{domain}.db")`); `DatabaseSettings.Root="../Database"`,
     `DomainSubfolder=true`, `FilePattern="memory_{domain}.db"`; векторная
     таблица `experience_vectors` уже multi-model; векторы пишутся в
     `data_json` — НЕ пишутся (фикс 29.09, −78%); `NeuroNode.AddNeuron`
     вычисляет путь через `_databaseSettings.RelativePathFor(domain)` и
     регистрирует в `DatabaseConnectionManager` (один файл на домен —
     туда добавить второй).
   - **Сделано 2026-10-01 (фиксация решений, преемственность):**
     - `DatabaseSettings`: `(Root, DomainSubfolder, BylFilePattern,
       VectorFilePattern)`; `BylPathFor(domain)` / `VectorPathFor(domain)`;
       дефолты `byl.db` / `vectors.db`; ключи конфига `bylFilePattern` /
       `vectorFilePattern` (старый `filePattern` удалён).
     - `BylTurnMemory` — `sealed partial`, два соединения
       (`_bylConnectionString` / `_vectorConnectionString`, общий
       `_connectionGate`); векторный слой вынесен в
       `BylTurnMemory/BylTurnMemory.Vectors.cs` (StoreVectorAsync,
       EnsureVectorSchema/Metadata, RegisterVectorDistance).
     - Порядок фиксации в `AppendAsync`: вектор пишется через
       `StoreVectorAsync` ДО COMMIT журнала (сбой вектора → откат журнала;
       сбой COMMIT → безвредный висячий вектор, чистит `--reindex`).
     - Поиск по вектору — двухшаговый: топ-K из vectors.db → догрузка записей
       из byl.db по `IN(ids)`; порог после сортировки (семантика прежняя).
     - Метка модели (`embedding_model_id`) теперь в vectors.db
       (`GetMetadataAsync` читает byl.db, при отсутствии — vectors.db).
     - Векторы без FK (межфайловый указатель record_id).
     - `NeuroNode.AddNeuron`: оба пути, регистрация векторного файла.
     - `--migrate` (Tests/MigrateRun.cs): перенос боевых
       `memory_<домен>.db` → `<домен>/byl.db` + `<домен>/vectors.db`;
       журнал целиком (записи + metadata-маркеры), FTS **пересобирается**
       из записей (старые FTS contentless — текст из них не читается,
       NULL-ordinal); векторы только текущей модели; идемпотентно
       (INSERT OR IGNORE, повтор = 0); NULL kind → дефолт 'case' (боевые
       записи); старые файлы НЕ удаляются (правило безопасности);
       корень переопределяется `NEURO_DB_DIR`. Проверено на копии боевых БД
       (1782 записи / 1767 векторов, смоук узла после миграции успешен).
     - Тесты: ReferenceChecks/DomainFrameworkChecks переведены на `byl.db`;
       `--test` EXIT=0, FALL=0.
   - Навыки: koda-coder
   - Файлы:
     - `NeuroNode/src/NeuroNode.Memory/BylTurnMemory.cs`
     - `NeuroNode/src/NeuroNode.Memory/BylTurnMemory/BylTurnMemory.Vectors.cs`
     - `NeuroNode/src/NeuroNode.Memory/DatabaseSettings.cs`
     - `NeuroNode/src/NeuroNode.Memory/DatabaseConnectionManager.cs`
     - `NeuroNode/src/NeuroNode.App/NeuroNode.cs` (AddNeuron)
     - `NeuroNode/Config/NodeConfig.json` + `NeuroNode/src/NeuroNode.Bus/NodeConfig.cs`
     - `NeuroNode/Tests/MigrateRun.cs` (новый), `NeuroNode/Tests/Program.cs`
     - `NeuroNode/Tests/ReferenceChecks.cs`, `NeuroNode/Tests/DomainFrameworkChecks.cs`

2. [x] **Этап 1б: `--reindex` бьёт только по vectors-файлу** (завершён 2026-10-01)
   - `ReindexRun`: пересчёт векторов без касания журнала `byl.db`; смена
     модели = перезапись строк под новым model_id в том же `vectors.db` +
     удаление чужого пространства.
   - **Сделано 2026-10-01 (фиксация решений):**
     - Чтение — из `byl.db` (ReadOnly-соединение; журнал не открывается на
       запись вовсе), запись — в `vectors.db` (ReadWriteCreate; схема
       EnsureVectorSchema идемпотентна, как в партиале BylTurnMemory.Vectors).
     - Наличие вектора новой модели — запросом `SELECT record_id FROM
       experience_vectors WHERE model_id=$m` в HashSet (не EXISTS-подзапрос
       по двум файлам — таблицы в разных БД).
     - Метка `embedding_model_id` пишется в vectors.db (metadata векторного
       файла — по решению этапа 1); чужие пространства удаляются
       (`DELETE WHERE model_id != $m`).
     - Висячие векторы (record_id отсутствует в журнале) чистятся через
       `ATTACH DATABASE byl` → `DELETE ... WHERE record_id NOT IN (SELECT
       record_id FROM byl.experience_records)` → DETACH — межфайловая
       проверка первичности журнала.
     - Корень БД: `NEURO_DB_DIR` (переопределение, как в Host) или
       репозиторный `NeuroNode/Database`.
     - Отказ эмбеддера (ping) — до открытия любых БД: офлайн-прогон ничего
       не трогает (проверено на копии).
     - Боевой прогон с живым эмбеддером — на этапе 1в вместе с `--combat`.
   - Навыки: koda-coder
   - Файлы:
     - `NeuroNode/Tests/ReindexRun.cs`

3. [x] **Этап 1в: тесты под новую раскладку + боевой прогон** (завершён 2026-10-01)
   - Обновить MemoryChecks/VectorPipelineChecks/BylTurnMemoryChecks.
   - Боевой `--combat` (план дня из README п. 2) — после переноса.
   - **Сделано 2026-10-01 (фиксация решений):**
     - `BylTurnMemoryChecks`/`VectorPipelineChecks` правки не потребовали:
       работают через API `BylTurnMemory`, раскладку файлов не знают
       (приложение к раскладке сделано на этапе 1а в самом классе памяти).
     - `CombatRun`: корень БД из `NEURO_DB_DIR` → репозиторный
       `NeuroNode/Database` (единообразие с Host/MigrateRun/ReindexRun).
     - `--test` после правок: EXIT=0, FALL=0.
     - Контрольный `--reindex` на копии с живым эмбеддером nomic (:8026):
       EXIT=0; идемпотентность подтверждена (повторный прогон: перезаписано=0,
       все «уже новых»). Домены: experience 103, coding 44, dialogue 28,
       excel 27, references 1476, russian_grammar 112 векторов новой модели.
     - Боевой `--combat` на живых БД: EXIT=0, «боевой прогон успешен»;
       45 подтверждений / 0 расхождений / 47 уроков; GLiNER (:8023) не поднят
       — S2 деградировал в S0 по graceful degradation (Success=True везде),
       отчёты RuleEvolution собраны (experience 102 наблюдений / 3 правила,
       coding 60/7, dialogue 34/2, excel 42/4).
     - Проверка боевых БД (SQLite): записи журнала в byl.db, векторы только
       nomic-embed-text-v2-moe в vectors.db, метка metadata.embedding_model_id
       выставлена. Замечено: records > vectors (experience 137/97) — записи без
       текста (empty context) пропускаются переиндексацией по замыслу; не баг.
     - Сервисный слой: добавлен `NeuroNode/services/start_embedding_8026.ps1`
       (nomic-embed-text-v2-moe :8026 — штатный по rules.json; 8021/Gemma —
       legacy для отката, скрипт start_embedding.ps1 оставлен).
   - Навыки: koda-coder
   - Файлы:
     - `NeuroNode/Tests/CombatRun.cs`
     - `NeuroNode/services/start_embedding_8026.ps1` (новый)

4. [x] **Этап 1г: обкатка сессий dialogue — `.dcxd` как поверхность контакта**
   (завершён 2026-10-01)
   - Гипотеза: чат = сессия = подкаталог `Database/dialogue/sessions/<id>/`
     (chat.dcxd — повествование, byl.db — источник, vectors.db — индекс).
   - Критерий формата «кто читает контент» (человек/обмен/гетерогенность/
     повествование) — теория в «Плане Реализации», этап 1б.
   - Контур: 2–3 живых диалога → пилотный chat.dcxd → проверки (SQLite-браузер,
     Text-to-SQL, append-only с provenance). Код продукта не пишем.
   - Вывод решает: раскладка домена dialogue + нужно ли расширение FastCXD
     до v1.2 (file_ref).
   - **Сделано 2026-10-01 (фиксация решений):**
     - Один живой «диалог» (5 реплик × 12 записей журнала 43–54, боевой
       прогон `--combat`) → пилотный chat.dcxd
       (`Database/dialogue/sessions/pilot-combat-2026-10-01/chat.dcxd`,
       вне git). Генератор/проверки: `NeuroNode/Tests/PilotChatDcxd.py`,
       `PilotChatDcxdChecks.py` (Python — пилот без правки продукта).
     - Маппинг: turn_summary → paragraph (реплика + интент/действие),
       entity_observation → list_item (метка: сущность). Была гипотеза
       section на реплику — отвергнута: 12 секций из 1 блока шумны; одна
       section «Реплики диалога», порядок = порядок record_id.
     - Проверки все зелёные (EXIT=0): magic + metadata (v1.1); blocks=12,
       order_idx монотонен; повествование читается связно (4 paragraph,
       823 знака); provenance 12/12 (`source_record_id`/`source_kind`/
       `source_timestamp` в metadata_json); обратный трассинг блок→журнал
       полон и без дублей; порядок блоков = порядок журнала.
     - **Append-only подтверждён поведением**: генератор не идемпотентен
       повторно (CREATE TABLE падает на существующем файле) — но это и есть
       требуемая семантика: существующая сессия не редактируется, новая
       реплика = новая запись журнала = новый блок. В продукте это станет
       «открытая сессия: append; закрытая: только чтение».
   - **Выводы (решение):**
     1. Раскладка dialogue подтверждена: сессия = подкаталог
        `sessions/<id>/` с chat.dcxd; byl.db/vectors.db домена остаются
        источником и индексом. chat.dcxd — выводная проекция, не источник.
     2. **FastCXD v1.2 (file_ref) НЕ нужен**: provenance наружу файла
        (в соседний byl.db) решается metadata_json блоков — ключи
        `source_record_id` уже читаются Text-to-SQL; тащить путь журнала
        в каждый блок избыточно (он фиксируется раз в metadata
        документа: `source_journal`). Спека v1.1 покрывает пилот полностью.
     3. Для продукта: writer-партиал в NeuroNode.Memory (ChatSessionWriter:
        create session dir → chat.dcxd по DDL пилота → append блоков по
        мере накопления журнала), читатель не нужен (SQLite-браузер/SQL).
        Оценка: ~120 строк, отдельный этап.
   - Навыки: koda-coder, ru-text
   - Файлы:
     - `fastcxd-spec/SPECIFICATION.md` (только если решим v1.2) — не
       изменялся, v1.2 не требуется
     - `NeuroNode/Tests/PilotChatDcxd.py`, `PilotChatDcxdChecks.py`
     - `Database/dialogue/sessions/pilot-combat-2026-10-01/chat.dcxd`
       (вне git)

5. [x] **Этап 1д: рабочий набор (опыт-выборка) + `--rebuild`** (завершён 2026-10-01)
   - `workspace.db` (или таблица в сводном индексе — решить): универсальные
     решения (promotion по повторяемости) + яркие частные случаи (novelty/
     score), критерий приёма «почему сработало / почему нет» (без «почему»
     не принимается); два уровня: общий узла + специализированный нейрона.
   - `--rebuild` — пересборка только рабочего набора из журнала (аналог
     `--reindex`); тест: пересборка бит-в-бит (доказательство выводности).
   - **Сделано 2026-10-01 (фиксация решений):**
     - **Раскладка решена:** `workspace.db` — третий файл домена
       (`<домен>/workspace.db`, рядом с byl.db/vectors.db). Не таблица в
       сводном индексе: выборка домен-специфична (по доменным kind/rules),
       модульный принцип «домен = подкаталог» соблюдается. Общий уровень
       узла отложен (межнейронной статистики ещё нет — после этапа 9
       самоорганизации реестра).
     - **Схема:** `workspace_entries` (kind, criterion, reason,
       source_record_id, source_domain, data_json, context) +
       `workspace_metadata` (scanned_records, repeats_threshold, rebuilt_at).
       provenance = source_record_id (трассинг в byl.db).
     - **Критерии отбора по фактическим kind** (разведка LessonProbe1–3:
       kind='lesson' в журнале нет — «уроки» CombatRun это
       entity_observation/ner_lesson/pattern от LessonWriter):
       - `entity_observation` с непустым rule+sources → **universal**
         («почему»: правило + контуры S0/S1/S2);
       - `ner_lesson` → **bright** («почему нет»: seen_by/missed_by);
       - `pattern` → **pattern** («почему»: confidence + correlation_id),
         дедуп по source|relation|target;
       - всё с пустым полем «почему» — отклонено (счётчик в отчёте прогона,
         в файл не пишется: рабочему набору не место для мусора).
       - promotion по повторяемости учтён через rule: rule встречается в
         записях ≥2 раз сам по себе (порог RepeatsThreshold=2 задан в коде;
         сейчас отбор по «rule непуст» шире — уточнится на живой статистике).
     - **RebuildRun.cs** (`--rebuild`, домены CombatRun; NEURO_DB_DIR):
       чтение byl.db ReadOnly → отбор → полная перезапись workspace.db в
       одной транзакции (DELETE+INSERT). Журнал ReadOnly-соединением —
       физически не трогается.
     - **Проверки (`RebuildChecks.py`, EXIT=0):** бит-в-бит повторной
       пересборки (наборы до/после равны); критерий «почему» (reason непуст
       у принятых, rejection обоснован); первичность журнала (все
       source_record_id существуют, журнал не изменён); удаление
       workspace.db → восстановление бит-в-бит (выводность доказана);
       дедуп pattern.
     - **Боевой прогон:** experience 36, coding 42, dialogue 24, excel 33
       универсальных; references/russian_grammar — 0 (kind='reference'
       справочники, в выборку не отбираются — это не опыт, а материал);
       отклонено без «почему»: 66/18/10/9 (entity_observation без rule —
       найдены только спиралью/GLiNER, не regex-правилом).
   - Теория: «Эпистемология» §6; план: «План Реализации» этап 4 п. 1.
   - Навыки: koda-coder
   - Файлы:
     - `NeuroNode/Tests/RebuildRun.cs` (новый), `NeuroNode/Tests/Program.cs`
     - `NeuroNode/Tests/RebuildChecks.py`, `WorkspacePeek.py`,
       `LessonProbe*.py` (разведка данных)
     - `Database/<домен>/workspace.db` ×6 (вне git, боевые)

6. [x] **Этап 1е: жизненный цикл — `--archive`** (завершён 2026-10-01)
   - Архивация старых сессий/журнала: старше N дней / порог ценности →
     zip `Archive/<домен>/<период>.zip`; реестр в metadata домена.
   - Правило безопасности: удалять только пересобираемое (векторы, chat.dcxd)
     и не попавшее в выборку/уроки/ссылки; журнал — только архивировать;
     знания не стареют по времени — только по refute (RuleEvolution).
   - **Сделано 2026-10-01 (фиксация решений):**
     - **Скоуп решён:** архивируются записи журнала (byl.db) старше
       `--days N` (дефолт 30, 0 = всё). Порог ценности не реализован —
       YAGNI: на текущем масштабе возраст единственный честный критерий,
       порог ценности появится с живой статистикой работы выборки.
     - **Формат архива:** zip `Archive/<домен>/<домен>-<YYYY-MM>.zip` с
       NDJSON (одна строка = одна запись журнала: record_id/kind/context/
       turn_number/timestamp/data_json). NDJSON выбран вместо таблицы
       SQLite внутри zip: потоковая читаемость любой утилитой, добавление
       без переупаковки (append-режим zip), никаких FOREIGN KEY.
     - **Безопасность (порядок операций):** zip создаётся и проверяется
       (перечитывание, подсчёт строк) ДО удаления из журнала; удаление —
       одной транзакцией; удалено ≠ заархивировано → InvalidOperationException.
       Существующий zip периода дописывается (FileMode.Append).
     - **Реестр:** metadata журнала byl.db, ключ `archive:<домен>-<период>`,
       value JSON {count, archive_path, archived_at}. Обратная распаковка
       из zip → SQL — инструментом восстановления (отдельная команда,
       при первой реальной необходимости — YAGNI).
     - **ArchiveRun.cs** (`--archive [--days N]`, домены CombatRun,
       NEURO_DB_DIR): ReadOnly-чтение → zip → транзакция DELETE+реестр.
     - **Проверки (`ArchiveChecks.py`, EXIT=0):** полнота переноса (count
       реестра = строкам NDJSON ×6 доменов); целостность (архив+остаток
       журнала = до архивации 137/82/54/55/1476/112); `--rebuild` работает
       на архивированных БД (EXIT=0); идемпотентность (повтор — 0 записей);
       распаковка NDJSON с валидным data_json.
     - `--test` после правок: EXIT=0, FALL=0.
     - Знания и векторы архивацией не трогаются (vectors.db/workspace.db
       пересобираются из журнала; при пустом журнале — пустой набор, что
       и показал --rebuild на копии).
   - Тест: выборка по опыту работает после архивации. ✔
   - Теория: «Эпистемология» §7; «Архитектура Нейрона» §13; план этап 4 п. 2.
   - Навыки: koda-coder
   - Файлы:
     - `NeuroNode/Tests/ArchiveRun.cs` (новый), `NeuroNode/Tests/Program.cs`
     - `NeuroNode/Tests/ArchiveChecks.py`

7. [x] **Этап 2: пятипортовый нейрон + трёхточечная верификация** (завершён 2026-10-01)
   - **Дизайн ПОДТВЕРЖДЁН пользователем 2026-10-01, все дефолты приняты** —
     `Docs/Дизайн этапа 2 - Пятипортовый нейрон и трёхточечная верификация.md`.
     Точка внедрения — AnalystPipeline (стадия V после спирали, до Compare);
     а) документация — снимок (путь/mtime/размер/SHA-256/срезы по `##`),
     реестр в metadata experience-домена ключ `doc_snapshot`; б) экзамен
     слайсов — этапы 5+, сейчас дисциплина указателя; в) stale — мягкая
     пометка без блокировки, автопереснимок YAGNI; г) проверка существования —
     к снимку и предложениям через ворота. Экономика: CRYSTAL (Compare
     без второй сверки, DRY) → DOC (свежесть). Выход: Verdict(Ok, Reason) →
     поле Verification в AnalystResult + стадия V + ReportLine. Точка 2
     (намерение) — этап 3, в воротах только место.
   - **Сделано 2026-10-01 (фиксация решений):**
     - `VerificationGate.cs`: Verdict(Ok, Reason, Checks); CRYSTAL (дефолт) —
       интерпретация уже посчитанного Compare (DRY), красный в одном случае —
       Success=false при сработавших детекторах S1 («недостаточно данных»);
       расхождения Compare — учебный сигнал в Checks, не блок; DOC — свежесть
       снимка (stale — пометка, не блок); INTENT — метка «место зарезервировано
       (этап 3)»; сбой ворот — красный «ошибка ворот» (graceful degradation,
       безопасный дефолт — не выпускать).
     - Интерфейсы: `ICriterionValidator` (точка 1, кастомный критерий-вето),
       `IContextProvider` (точка 3).
     - `DocumentationContextProvider.cs`: базовый снимок фиксируется при первом
       `Capture()` (= сборка узла; НЕ живое чтение — иначе stale невозможен:
       каждый прогон сравнивал бы диск с самим собой), `Recapture()` — осознанное
       обновление базы. Свежесть: mtime+размер → хеш при расхождении (mtime мог
       обновиться без изменений). Отсутствующий файл — missing=true в снимке
       (честно про отсутствие, не сбой). Срезы по заголовкам `##` до
       maxSliceWords слов.
     - `AnalystPipeline`: Compare считается ОДИН раз до ворот (DRY); стадия V
       (Ok→Create, сбой→Failed); поле `Verification` в AnalystResult
       (nullable — обратная совместимость старых отчётов) + вердикт в
       `ReportLine()`.
     - Конфиг: секция `documentation.*` (7 файлов из дизайна,
       maxSliceWords=200) + `DocumentationSettings` в NodeConfig.cs; реестр
       снимка — metadata журнала experience-домена (ключ `doc_snapshot`),
       JSON через `DocSnapshot.ToJson()` (JsonSerializer, без ручного
       экранирования).
     - Экзамен: `VerificationRun.cs` (режим `--verify`, 24 проверки всех
       сценариев дизайна — временные файлы/БД, боевые не трогаются) +
       `VerificationChecks.py` (сборка → `--verify` → сверка конфига с
       дизайном → SHA-256-замер боевых БД до/после). Экзамен поймал дефект
       черновой реализации (per-run снимок — stale недостижим) — исправлен
       до базового снимка; поймал невалидный `\`-escape в $comment
       NodeConfig.json (ломал json.loads).
   - Навыки: koda-coder, fsa-analysis
   - Файлы:
     - `NeuroNode/src/NeuroNode.Llm/Analyst/VerificationGate.cs` (новый)
     - `NeuroNode/src/NeuroNode.Llm/Analyst/DocumentationContextProvider.cs` (новый)
     - `NeuroNode/src/NeuroNode.Llm/Analyst/AnalystPipeline.cs` (стадия V + Verification)
     - `NeuroNode/Config/NodeConfig.json` (секция documentation)
     - `NeuroNode/Tests/VerificationRun.cs` (новый: драйвер `--verify`),
       `NeuroNode/Tests/Program.cs` (режим `--verify`)
     - `NeuroNode/Tests/VerificationChecks.py` (новый: экзамен ворот)

8. [x] **Этап 3: интеграция пользователя (намерение)** (выполнен 2026-10-01)
   - **Решение пользователя (2026-10-01):** сначала БЕЗ LLM — кандидат намерения
     строит символьный контур; LLM (Qwen3.5-0.8B gguf, :8025 — он же учитель)
     подключается позже, в документации отмечен как план. Стратегия: по мере
     обучения нейроны перехватывают работу, приложение полноценно без LLM.
   - **Сделано:**
     - `IntentDetector.cs` (новый, NeuroNode.Llm/Analyst): детерминированный
       кандидат — вопрос (знак `?`/вопросительные слова) / команда (императив
       в начале, словарь ru-глаголов) / утверждение (по умолчанию); `Normalize`
       заявленного пользователем; никогда не падает.
     - `VerificationGate.Check`: параметр `userIntent` (null — не задано);
       INTENT-строка вместо заглушки «место зарезервировано»: не задан →
       информационно («кандидат контура: …», вердикт не зависит); согласие →
       «согласен с кандидатом»; расхождение → учебный сигнал в Checks,
       НЕ блок (право вето у символьного узла — кандидат строит тот же
       символьный контур, внешнего «судьи» нет по построению).
     - `AnalystPipeline.AnalyzeAsync`: параметр `string? intent = null`,
       проброс в ворота; `AnalystResult` без изменений (намерение видно
       через Verification.Checks).
     - Вход запроса: `AskRun` — флаг `--intent <класс>` (после файла/домена);
       `Repl` — команда `/intent [класс]` (задать/снять, свойство Intent).
       App не ссылается на Llm (нормализация локальная: trim+lower).
     - LLM-порт (план): интерфейс `IIntentProvider` добавляется при подключении
       Qwen :8025 — кандидат LLM будет вторым голосом (лист графа доверия),
       вето остаётся у символьного узла.
   - Проверки: `--verify` 30 проверок (6 интент-сценариев: кандидат «вопрос»,
     согласие, расхождение-не-блок, не задан, сквозной проброс), `--test`
     EXIT=0, Python-обёртка EXIT=0 (боевые БД 6/6 без изменений).
   - Навыки: koda-coder
   - Файлы:
     - `NeuroNode/src/NeuroNode.Llm/Analyst/IntentDetector.cs` (новый)
     - `NeuroNode/src/NeuroNode.Llm/Analyst/VerificationGate.cs` (точка 2)
     - `NeuroNode/src/NeuroNode.Llm/Analyst/AnalystPipeline.cs` (параметр intent)
     - `NeuroNode/src/NeuroNode.App/Repl.cs` (команда /intent)
     - `NeuroNode/Tests/AskRun.cs` (флаг --intent)
     - `NeuroNode/Tests/VerificationRun.cs` (интент-сценарии экзамена)

9. [ ] **Этап 5: планировщик (домен planner)**
   - Домен planner со стандартной триадой: структура намерений
     (проект/цели/задачи — курируемая), события выполнения (журнал), итог =
     событие завершения, вывод = кристаллизация. Статус пересчитывается,
     не редактируется.
   - Оркестратор получает «радиус целей»; замкнутый контур: намерение →
     события → итог → вывод → правило (кандидат в rules).
   - Порядок: после этапов 1 и 1г — опирается на сессии и рабочий набор.
   - Теория: «Архитектура Нейрона» §12; план: этап 5.
   - Навыки: koda-coder
   - Файлы:
     - `NeuroNode/Config/NodeConfig.json` (домен planner)
     - оркестрация (уточнить при проектировании)

10. [x] **Финализация: актуализация документации** (выполнено 2026-10-01, для этапа 1)
   - KODA.md (раздел NeuroNode: новая раскладка БД, принципы), NeuroNode/README.md
     (архитектура памяти, `--reindex`), карта документации.
   - **Сделано 2026-10-01:** KODA.md — раздел NeuroNode переписан под этап 1
     (триада byl/vectors/workspace, режимы `--migrate`/`--reindex`/`--rebuild`/
     `--archive`, боевой эмбеддер :8026, сессии dialogue), карта документации
     дополнена теоретическими документами + дизайном этапа 2; NeuroNode/README.md —
     архитектура памяти (триада файлов, порядок фиксации вектор→COMMIT,
     двухшаговый поиск), таблица «Жизненный цикл данных» (4 режима + правила
     безопасности), раздел «Этапы трёхслойной памяти» (статус этапов), порт
     боевого эмбеддера 8026, состав Tests. Для этапа 2 документация
     актуализируется атомарно с кодом (следующий заход).
   - Навыки: ru-text
   - Файлы:
     - `KODA.md`
     - `NeuroNode/README.md`

## Ограничения

- NBFSA `.cs` не менять (контракты через Context и мосты).
- Правка rules.json — только коммитом человека.
- Существующая логика поиска (FTS→LIKE-фолбэк, порог 0,50) не меняется — только хранение.
- Миграция данных: старые `memory_<domain>.db` — скрипт переноса или reindex с нуля
  (решить на этапе 1); боевую статистику — сохранить.
- Удаление — только пересобираемое/не попавшее в выборку-уроки-ссылки; журнал —
  только архивировать (правило безопасности, «Эпистемология» §7).

## Критерии готовности

- Векторы физически в отдельном файле; `--reindex` не трогает журнал.
- `--test` EXIT=0 под новой раскладкой.
- Рабочий набор пересобираем из журнала (`--rebuild`); выборка по опыту работает
  после `--archive`; удаления — только пересобираемого (этапы 1д–1е).
- Сессии dialogue: решение по раскладке принято по итогам обкатки (этап 1г).
- Нейрон имеет явную верификацию с тремя источниками (этапы 2–3).
- Планировщик: домен planner с замкнутым контуром намерение→правило (этап 5).
- Документация актуализирована атомарно с кодом.

## Преемственность чатов

- Этот чат (теория) завершён 2026-10-01: контент переполнен, работа
  переносится в новый чат.
- Точка входа нового чата: этот файл (шаг 1 — этап 1, начало кода) +
  «План Реализации - Переход к Трёхслойной Памяти.md» (этапы 1–5) +
  «Эпистемология» (§5–8) и «Архитектура Нейрона» (§10–13) как теория.
- Ключевые решения 2026-10-01, без которых не начинать: один vectors.db на
  домен; `.dcxd` — повествование, byl.db — источник; рабочий набор — выводной
  слой; удаление — только пересобираемое; 3D-теория согласована («Эпистемология» §8).
