# OMP Browser Search Implementation Contracts

[English](#english) · [Русский](#русский)

## English

These contracts follow the [revised MVP plan](../OMP_browser_search_plan_v2.md). They were written for an IMPLEMENTER running Qwen 3.8 27B Q5 locally in OMP with a 213k context window. The contracts describe the development work. The runnable package is in [`browser-search/`](../browser-search/README.md#english).

[Decision 01](DECISION_01_VISIBLE_GPU.md) clarifies contract 00 and the browser lifecycle, including visible Chromium and GPU behavior. [Decision 02](DECISION_02_READER_POLICY.md) records the agreed reader policy and its network limits. Search and reading both use the browser.

### Working through the contracts

Work on one contract per session or completed work cycle. Start with this file, [COMMON.md](COMMON.md), [INTERFACES.md](INTERFACES.md), the assigned contract, and the reports it references. Consult the original plan or a review to resolve a specific question.

| Contract | Deliverable | Prerequisite |
|---|---|---|
| [00](CONTRACT_00_RUNTIME_SPIKE.md) | Verified bootstrap, Chromium, manual pause, and navigation limits | None |
| [01](CONTRACT_01_CORE.md) | Schema, configuration, budgets, provenance, URL handling, and merging | 00 PASS |
| [02](CONTRACT_02_BROWSER_LIFECYCLE.md) | Browser adapter, tab ownership, and manual continuation | 01 PASS |
| [03](CONTRACT_03_DUCKDUCKGO.md) | DuckDuckGo search | 02 PASS |
| [04](CONTRACT_04_GOOGLE.md) | Google search | 03 PASS |
| [05](CONTRACT_05_READER.md) | Page reading and subsequent fragments | 04 PASS |
| [06](CONTRACT_06_ORCHESTRATION.md) | Public operations, both engines, and the shared lifecycle | 05 PASS |
| [07](CONTRACT_07_SKILL_ACCEPTANCE.md) | Skill package and a verified end-to-end Qwen workflow | 06 PASS |

Follow the contract order. Start the next stage once the previous one passes its required checks and the next stage is assigned. `NOT_RUN` does not count as `PASS`.

### IMPLEMENTER starting prompt

```text
Complete only implementation_contracts/CONTRACT_00_RUNTIME_SPIKE.md.
First read implementation_contracts/README.md, COMMON.md, and INTERFACES.md.
Follow the contract and leave later stages for their own assignments. Use verified OMP APIs.
Save the report using REPORT_TEMPLATE.md and record PASS, BLOCKED, or FAIL.
If a check needs manual action, clearly ask the user to take part.
```

For a later stage, replace the contract filename. The user or lead agent assigns the next stage after reviewing the report.

### Session handoff

The implementation lives in `browser-search/` and the development evidence in `implementation_reports/`, both relative to the workspace root. Keep the work in that workspace.

After each stage, update [STATE.md](../implementation_reports/STATE.md) with the last completed contract, current status, verification commands, public interface, and open questions. Aim for about 80 lines. Pass STATE and the immediately preceding report into a fresh session. Follow references to decisions in the reports for 00 or 01 when they apply.

Use `rg` to locate relevant implementation files. Keep the context focused on the files, fixtures, and transcripts needed for the current check. Save lengthy output as an artifact and retain a summary and its path.

### Project acceptance

All eight contracts must pass. In a fresh OMP session, local Qwen must use an explicit skill invocation to search and read at least one result page from each engine. Acceptance also requires a verified manual continuation and documented failure modes and limitations. The final check runs in OMP with Qwen.

## Русский

Основание: [уточнённый план MVP](../OMP_browser_search_plan_v2.md). Исполнитель (IMPLEMENTER): локальный агент Qwen 3.8 27B Q5 в OMP, контекст 213k. Этот комплект — задания для разработки, а не реализация скила.

Актуальное уточнение контракта 00 и браузерного lifecycle: [решение 01 — видимость/GPU](DECISION_01_VISIBLE_GPU.md). Это ограниченное дополнительное задание текущего этапа, не новый этап проекта.

Принятая пользователем схема чтения и пределы сетевой гарантии: [решение 02 — reader-policy](DECISION_02_READER_POLICY.md). Поиск и чтение остаются browser-only.

## Как работать

Выполнять по одному контракту за сессию либо за отдельный завершённый цикл работы. Размер доступного контекста не является причиной загружать весь репозиторий. Для старта достаточно этого файла, `COMMON.md`, `INTERFACES.md`, текущего контракта и указанных в нём отчётов. Исходный план и ревью читать только для разрешения конкретного вопроса.

| Контракт | Результат | Зависимости |
|---|---|---|
| [00](CONTRACT_00_RUNTIME_SPIKE.md) | Проверенные загрузчик, Chromium, ручная пауза, сетевые ограничения | Нет |
| [01](CONTRACT_01_CORE.md) | Схема, конфиг, бюджеты, provenance, URL и merge | 00 PASS |
| [02](CONTRACT_02_BROWSER_LIFECYCLE.md) | Browser adapter, владение вкладками, ручное продолжение | 01 PASS |
| [03](CONTRACT_03_DUCKDUCKGO.md) | Поиск DuckDuckGo | 02 PASS |
| [04](CONTRACT_04_GOOGLE.md) | Поиск Google | 03 PASS |
| [05](CONTRACT_05_READER.md) | Чтение страницы и следующих фрагментов | 04 PASS |
| [06](CONTRACT_06_ORCHESTRATION.md) | Публичные операции, оба движка, общий lifecycle | 05 PASS |
| [07](CONTRACT_07_SKILL_ACCEPTANCE.md) | Skill и подтверждённый полный сценарий на Qwen | 06 PASS |

Номер контракта определяет порядок. Параллельной агентной работы не требуется. Не начинать следующий контракт, если обязательная проверка предыдущего не выполнена. `NOT_RUN` не равен `PASS`.

## Стартовый промпт IMPLEMENTER

```text
Выполни только implementation_contracts/CONTRACT_00_RUNTIME_SPIKE.md.
Сначала прочитай implementation_contracts/README.md, COMMON.md и INTERFACES.md.
Работай по контракту; не реализуй последующие этапы и не выдумывай API OMP.
Сохрани отчёт по REPORT_TEMPLATE.md и укажи PASS / BLOCKED / FAIL.
Если нужен пользователь для ручного действия, явно запроси его участие.
```

Для следующих этапов заменить имя контракта. Пользователь или ведущий агент передаёт следующий контракт после проверки отчёта; IMPLEMENTER не обязан угадывать, принят ли неполный этап.

## Передача между сессиями

Реализация хранится в `browser-search/`; свидетельства разработки — в `implementation_reports/`. Это относительные пути от корня текущего workspace. Не создавать ещё один репозиторий в домашней директории.

После этапа обновлять `implementation_reports/STATE.md`: последний завершённый контракт, текущий статус, команды проверки, публичный интерфейс и нерешённые вопросы. Объём — ориентировочно до 80 строк. В новую сессию передавать STATE и отчёт непосредственного предшественника. Если отчёт ссылается на решение из 00/01, читать указанный раздел исходного отчёта.

Нужные файлы реализации находить адресно через `rg`; не загружать все исходники, fixtures и транскрипты одновременно. При большом выводе сохранять артефакт, а в контекст возвращать итог и путь.

## Что считается завершением всего проекта

Все восемь отчётов имеют PASS; в свежей OMP-сессии локальная Qwen по явному вызову выполняет поиск и читает минимум одну страницу из выдачи каждого движка; ручное продолжение подтверждено; ошибки и ограничения описаны. Проверка одним Codex или одними unit-тестами не заменяет итоговую приёмку в OMP.
