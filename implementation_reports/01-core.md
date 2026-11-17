# Отчёт CONTRACT_01

Статус: PASS
Дата: 2026-11-18
Среда: OMP 18.22.0; JS Eval — bundled Bun 1.4.4; unit-тесты — Node v24.13.0; Ubuntu, x86_64. Поведенческие проверки — чистые функции и инъецированные адаптеры, без сети. Модель Qwen для этих проверок не использовалась.

## Результат

Ядро `browser-search/` реализует schemaVersion=1: строгую валидацию конфига/входов до browser-действий, общий envelope с UTC-временем и бюджетами, URL policy, консервативную нормализацию и merge с occurrences, bounded registry, task-бюджеты, provenance и доменные операции `search`/`read`/`resume`/`close` с инъецируемыми engine/reader/browser адаптерами. Все обязательные проверки K00–K07 и исправления ревью C01-R1–R4 пройдены 34 unit-тестами; bootstrap загружается через `%load` в OMP Eval, читает `config.json` относительно skill и без адаптеров честно возвращает `adapter_unavailable`, не создавая task. Live-поиск, чтение страниц и ручная пауза с реальным Chromium не проверялись: адаптеры — предмет контрактов 02–06, поэтому live-готовность не заявляется.

## Изменённые файлы

- `browser-search/bootstrap.js` — `%load`-загрузчик, публикует `globalThis.__ompBrowserSearch`; только core, без фиктивных адаптеров.
- `browser-search/config.json` — `{"engineMode":"both"}`.
- `browser-search/src/version.js` — schemaVersion, libVersion, окончательные лимиты.
- `browser-search/src/errors.js` — machine codes, engine/content/url statuses, bounded error helper.
- `browser-search/src/ids.js` — случайные `t_/o_/s_/c_` + 16 hex, проверка формата.
- `browser-search/src/config.js` — чтение/строгая валидация `config.json`, snapshot на task.
- `browser-search/src/inputs.js` — валидация search/read/resume/close, trim query, целые пределы, unknown fields.
- `browser-search/src/url_policy.js` — допустимость http(s), credentials, literal loopback/private/link-local/reserved (IPv4 numeric-формы, IPv6).
- `browser-search/src/normalize.js` — нормализация полей, dedup по URL, occurrences, merge без общего ранга.
- `browser-search/src/budget.js` — неизменяемые лимиты, счётчики search/open/text, remaining work ms.
- `browser-search/src/state.js` — task state, sources/snapshots/cursors/operations, bounded eviction.
- `browser-search/src/registry.js` — один live task, retained closed, sweep TTL, bounded entries.
- `browser-search/src/envelope.js` — общий envelope и ISO UTC.
- `browser-search/src/facade.js` — операции, агрегация, пауза/resume/replay, расход бюджетов.
- `browser-search/references/interface.md` — окончательные типы, лимиты, коды, примеры, граница адаптеров.
- `browser-search/test/{validation,merge,lifecycle,review-fixes}.test.js`, `browser-search/testing/helpers.js` — проверки K00–K07 и C01-R1–R4.
- `implementation_reports/01-core.md`, `implementation_reports/STATE.md`.

## Проверки

Команда для всех unit-проверок: `cd browser-search && node --test` → `tests 34`, `pass 34`, `fail 0`, `duration_ms ≈ 56`.

| ID | Команда/действие | Фактический результат | PASS/FAIL/NOT_RUN |
|---|---|---|---|
| K00 | Тесты «K00 bad or missing config…», «K00 invalid inputs…»; счётчик `browser.open` в engine-заглушке | Missing/невалидный JSON/`engineMode:"bing"`/лишнее поле → `invalid_config`; пустой query, query=42, limit="5", taskId=7, поле `filters`, `null` → `invalid_input`; `browser.calls=0`, `engine.calls=0`; без адаптеров → `adapter_unavailable`, taskId=null | PASS |
| K01 | Тест «K01 integer limitPerEngine…» | 1/5/10 → `ok`, адаптер получает точный limit; default → 5; 0/11/1.5/−1/NaN → `invalid_input`, адаптер не вызван | PASS |
| K02 | Тест «K02 merge…» | 6 уникальных записей из 8: общий URL сохраняет occurrences `{ddg,1},{google,1}` и `{ddg,3},{google,5}`; query/fragment и http/https/www различаются; две null-записи не схлопнуты; порядок первого появления; title/snippet из ddg | PASS |
| K03 | Тесты «K03 unsafe URLs…», «K03 diagnostic href…»; `assessUrl` + merge/read | `javascript:`, `file:`, `data:`, credentials, `localhost`/`localhost.`, `127.0.0.1`, `127.1`, `2130706433`, hex/octal IPv4, `::1`, IPv4-mapped, 10/8, 172.16/12, 192.168/16, 169.254/16, 0.0.0.0, ULA/link-local/multicast IPv6 → `invalid_source`/`url=null/unresolved`; private href остаётся только в `diagnosticHref`, reader получает `requestedUrl=null`, browser-счётчик не растёт | PASS |
| K04 | Тест «K04 unknown/foreign sources…» | Source другого task и случайный source → `unknown_source`; unknown task → `unknown_task`; read/search/resume закрытого task → `task_closed`; повторный close → `ok`, `cleanup.closed=false`; закрытый task не оживает, новый поиск создаёт новый task | PASS |
| K05 | Тесты «K05 repeated search…», «K05 active task time…», «K05 cursor…», «K05 failed source-open…», «K05 repeated resume…», C01-R1, C01-R4 | remainingSearches 2→1→0, 4-й поиск `failed/budget_exhausted`; clock +171 s: первый вызов `partial`+`budget_exhausted` без запуска следующего движка, следующий поиск `failed`; cursor-чтение не увеличивает `reader.openCalls`, 8000-фрагменты уменьшают текст 48000→0, затем `failed/budget_exhausted` до open; 6 неуспешных open → 7-й `budget_exhausted`; replay read с достаточным лимитом списывает 6 символов, с недостаточным — не списывает остаток (7999 сохраняется) | PASS |
| K06 | Тесты K06 (6 шт.), C01-R1, C01-R2 | ddg ok + google navigation_error → `partial`; оба empty → `ok`, results=[]; ddg ok + google needs_user_action → `needs_user_action`, результаты ddg сохранены; пауза: `pending.operationId === operationId`, expiry 600 s, google `not_attempted`, повторный search → `operation_pending`; resume → `ok`, тот же operationId, budget не сброшен, повторных search/resume нет; read-пауза → resume без нового open; истёкшая пауза → `expired_operation`; cancelled движок (search и resume) → `cancelled`, следующий adapter не вызван; overrun при resume → `partial`/`budget_exhausted`, следующий движок не запущен | PASS |
| K07 | Тесты «K07 text fields…», «K07 registry entries…», C01-R3 | title 1000→300, snippet 1000→400, diagnostic 1000→500, engine error 2000→500, error code 1000→64; URL 100023 → `url=null/unresolved`, diagnostic 500; worst-case 20 результатов с URL 2048, NUL-escaping title/snippet, query 2000 и pending metadata → JSON < 400000; Unicode URL (вход 1920) после percent-encoding отклоняется; 20 create/close → entries ≤8, closed ≤4; live pending task не вытесняется (новый search → `task_active`), его resume успешен; TTL/время управляются fake clock без ожидания | PASS |

Live-проверки: сетевых live-проверок в контракте 01 нет. Дополнительно выполнен live загрузчик в OMP Eval:

```js
%load <repo>/browser-search/bootstrap.js
// {"ok":true,"lib":"01.0","schemaVersion":1,"capabilities":["core"],
//  "note":"core only; engine and reader adapters are not installed"}
```

В следующей ячейке: `__ompBrowserSearch.search({query:"x"})` → `failed/adapter_unavailable`, `taskId:null`, budget-поля null; `search({query:"x",filters:{}})` → `invalid_input`; `search` с неизвестным `t_…` → `unknown_task`. Это подтверждает загрузчик и чтение `config.json` относительно skill (иначе был бы `invalid_config`), но не live-поиск. Cookies/CAPTCHA/DOM не публиковались.

## Исправления по ревью 01 (C01-R1–R4)

| ID | Исправление | Проверка | Результат |
|---|---|---|---|
| C01-R1 | Остаток активного времени операции проверяется перед каждым engine/reader/resume-вызовом и после `await`; адаптеры получают `remainingMs` и `deadlineAtMs`; при исчерпании следующая стадия не начинается, полученные данные сохраняются, search → `partial`/`failed` + `budget_exhausted` | Тесты C01-R1 (5 шт.) + воспроизведение ревью: ddg +171 s, google empty | `partial`, `budget_exhausted`, calls `[1,0]`, google `not_attempted:budget_exhausted`; single engine → `partial`, не `ok`; reader/resume read → `failed/budget_exhausted`, text `""` |
| C01-R2 | `cancelled` движка немедленно завершает операцию; оставшиеся движки не вызываются и получают `not_attempted`; уже собранные результаты сохраняются; то же при resume | Тесты C01-R2 (2 шт.) + воспроизведение: ddg cancelled, google empty | `cancelled`, calls `[1,0]`, google `not_attempted`; при resume ddg → google.calls=0 |
| C01-R3 | `urlMaxChars=2048` применяется к входу и к нормализованному `parsed.href` (percent-encoding/IDNA): длинный адрес отклоняется целиком, не обрезается; `errorCodeMaxChars=64`, fallback message использует безопасный код; документированный предел search envelope 400000 с учётом JSON-escaping (≤6 символов/code point) | Тесты C01-R3 (6 шт.) + воспроизведения обзора A/B/C | A: Unicode path 1920→11420 отклонён (`invalid_source`); B: code 100000/message "" → code/message 64, JSON 651; C: NUL title/snippet + query 2000 + 20×URL 2048 → JSON 140133 < 400000; pending metadata < 400000 |
| C01-R4 | Достаточность текстового бюджета проверяется до списания; при нехватке replay возвращает `failed/budget_exhausted`, остаток не меняется, сохранённый результат не перезаписывается | Тест C01-R4: 5×8000 + 1 символ, resume пятого read (8000) | остаток 7999 сохраняется, `text=""`, повторный replay также 7999, reader calls не растут |

## Решения и ограничения

- **Базовые лимиты INTERFACES не менялись**: данные 00 не дали оснований для корректировки. По ревью C01-R3 добавлены технические пределы: URL 2048 code points (длиннее — отклоняется целиком), error code 64, расчётный предел search envelope 400000 символов JSON (6× code points на escaping + структура). Единицы: code points для текста, миллисекунды для `durationMs`, секунды для лимитов времени, ISO UTC для времени в envelope.
- **Registry**: 1 live task на facade, 4 retained closed, 8 entries, 64 sources, 8 snapshots, 64 cursors, 8 operations на task. Pending task не вытесняется; новый search без taskId → `task_active`. TTL паузы проверяется sweep-ом при каждой операции, фоновое закрытие не обещается.
- **Budget spending**: search списывается после валидации/config/task-проверок и до первого адаптера; открытие источника — в момент начала попытки (неуспех считается); cursor/resume не списывают open повторно; replay текста снова расходует text budget, но только после проверки достаточности (C01-R4). При исчерпании — `failed/budget_exhausted` до browser-действия.
- **Активное время**: 180 s всего, 10 s резерв cleanup, ожидание пользователя исключено; остаток проверяется перед каждым engine/reader/resume-вызовом и после `await`; адаптер получает `remainingMs`/`deadlineAtMs` (C01-R1). Исчерпание не запускает следующие стадии; search сохраняет полученные данные и возвращает `partial`/`failed` + `budget_exhausted`.
- **Отмена**: `cancelled` движка немедленно завершает операцию; оставшиеся движки `not_attempted` и не вызываются, в том числе при resume (C01-R2).
- **Adapter gate**: без engine-адаптера search возвращает `adapter_unavailable` до создания task и расхода бюджета; отсутствие reader → `adapter_unavailable` до open. Это исключает видимость готового skill.
- **Read failures**: после разрешения источника `error.code` равен `contentStatus` (`blocked`, `timeout`, `navigation_error`, …), кроме `adapter_unavailable`/`runtime_error`; успех без непустого текста невозможен.
- **Replay**: повторный resume завершённой операции возвращает сохранённый результат; достаточность текстового бюджета проверяется до списания. При нехватке — `failed/budget_exhausted`, остаток сохраняется, сохранённый успешный результат не перезаписывается (C01-R4).
- **URL policy**: только http/https, без credentials, literal private/loopback/link-local/reserved и numeric-форм IPv4/IPv6; URL >2048 (включая нормализованный percent-encoded href) отклоняется целиком и не используется как адрес (C01-R3). Это не резолвер: DNS rebinding разрешённого hostname не покрывается; redirect-обёртки не поставляются и добавляются только данными адаптеров 03/04/05. K03 не является доказательством полной сетевой защиты.
- **Гипотезы/передача**: сигнатуры engine/reader адаптеров в `interface.md` — проектный контракт для 02–06, live не проверялись. Reader-адаптер обязан повторно применять `assessUrl` до навигации, включая unresolved-ссылки.
- **Блокеров нет.** Live-поиск/чтение — NOT_RUN по границам этапа, не выдаются за PASS.

## Передача следующему этапу

- Прочитать `browser-search/references/interface.md` (типы, коды, лимиты, примеры), затем `src/facade.js` (контексты адаптеров и lifecycle), `src/url_policy.js`, `src/budget.js`, `src/registry.js`.
- Доступно: все доменные операции ядра; в production bootstrap адаптеров нет. 02 добавляет browser adapter и владение вкладками/ручным продолжением; 03/04 — engine adapters; 05 — reader; 06 — реальная сборка facade. Регистрация адаптеров не должна менять envelope/коды без повторного согласования.
- Пользователь для проверок 01 не требовался. `implementation_reports/STATE.md` обновлён: контракт 01 — PASS IMPLEMENTER, следующий контракт не начат.
