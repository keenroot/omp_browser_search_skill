# Отчёт CONTRACT_06

Статус: PASS
Дата: 2026-11-19
Среда: OMP 18.22.0, JS Eval (Bun 1.4.4), Chrome for Testing 150.0.7871.24 (managed, visible), Ubuntu, графический дисплей; unit — Node v24.13.0. Поведенческие проверки без модели: детерминированные интеграционные тесты + скриптовый live-прогон (модель не писала браузерное JS и не принимала решений в прогоне).

## Результат

Публичный facade объединяет конфиг, task registry, адаптеры DuckDuckGo/Google и reader в согласованные операции `search`/`read`/`resume`/`close`; единая схема, без скрытых Google/DDG-специфичных путей. Bootstrap идемпотентен: повторная загрузка той же версии возвращает установленный facade (`reused:true`), расхождение версий сохраняет старый facade и явно сообщает `ok:false, version_mismatch` — второго registry не возникает, pending tab не теряется. В реальном OMP выполнен полный прогон: search(both) → read → курсорный фрагмент → повторный `%load` bootstrap при активном task → уточняющий search с тем же `taskId` (общий бюджет, `unknown_task` не получен) → close с полным освобождением. Live: DDG `ok`; Google `ok` в первом поиске и `markup_changed` во втором (live-вариация разметки, честно `partial`).

## Изменённые файлы

| Путь | Назначение |
|---|---|
| `browser-search/src/install.js` (новый) | `installBrowserSearchFacade({browser, globalScope, log, clock})`: создаёт facade через production `createFacade` (production конфиг/движки/reader), хранит в `globalThis.__ompBrowserSearch`; повторная установка той же `libVersion` возвращает существующий facade (`reused:true`), чужая версия — `ok:false, reason:version_mismatch` без замены (замена потеряла бы task и pending tab); печатает один JSON-объект. |
| `browser-search/bootstrap.js` (переписан) | Тонкий скрипт `%load` (5 строк): вызывает `installBrowserSearchFacade({browser: globalThis.browser ?? null, globalScope: globalThis, log: print})`; путь разрешается относительно файла bootstrap (проверено в 00). |
| `browser-search/src/version.js` | `LIB_VERSION` `"05.0"` → `"06.0"`. |
| `browser-search/references/interface.md` | Заголовок CONTRACT_01–06; раздел «Загрузка» документирует флаг `reused` и поведение при расхождении версий; исправлен разрыв кодовой рамки в разделе загрузки. |
| `browser-search/test/orchestration.test.js` (новый) | 18 интеграционных тестов O00–O05, O07 и O06 (installer-level): production `createFacade` + production `createBrowserAdapter` + реальные `createDuckDuckGoAdapter`/`createGoogleAdapter`/`createReaderAdapter` поверх `createFakeBrowser` (fake возвращает документированные формы выводов экстракторов; страницы — по вкладке через обёртку `browser.tab`). |
| `browser-search/testing/live-orchestration.js` (новый) | Скрипты live-прогона для OMP JS Eval: `runOrchestrationStart` (search both → read первого `direct` результата, иначе probe-путь → курсорный фрагмент; task остаётся открытым, возвращается `taskId`) и `runOrchestrationFinish` (уточняющий search с тем же `taskId` → close). При `needs_user_action` возвращают facade API и pending-контекст для явного ручного resume — без автоповторов. Публикуют только fingerprint запросов (len + сумма кодовых точек). |

Производственное поведение facade/движков/reader/browser-адаптера не менялось: только интеграция + идемпотентность bootstrap.

## Проверки

Команда unit-прогона (от корня workspace): `node --test --test-isolation=none browser-search/test/*.test.js` → **140/140 PASS** (122 прежних + 18 новых), ~52 с. Лог: `implementation_reports/evidence/06-tests.txt`.

| ID из контракта | Команда/действие | Фактический результат | PASS/FAIL/NOT_RUN |
|---|---|---|---|
| O00 | Тесты «O00 engineMode …» + «bad config …» (детерминированные) | `duckduckgo` — только DDG (0 вызовов Google-адаптера, 0 google-вкладок); `google` — только Google; `both` — порядок навигации DDG → Google (первое goto DDG раньше первого goto Google, URL точные). 6 плохих конфигов (не-JSON, пустой, `bing`, `{}`, лишнее поле, массив) → `invalid_config`, `taskId:null`, 0 `open`/0 `goto`/0 вызовов адаптеров | PASS |
| O01 | Тест «O01 a URL match …» (детерминированный) | URL, совпавший у обоих движков, → одна запись, `occurrences: [{engine:duckduckgo, count:2},{engine:google, count:1}]` с исходными рангами, `returnedCount` 2+1 | PASS |
| O02 | Тесты «O02 …» (детерминированные, ~10 с каждый — production bounded wait window) | DDG ok + Google `markup_changed` → `partial`, данные DDG на месте; оба empty (DDG `empty`, Google empty-marker) → `ok`, `results:[]`, выдуманных ссылок нет | PASS |
| O03 | Тест «O03 pause …» (детерминированный) | DDG ok, затем challenge Google → `needs_user_action` (phase `search`), результаты DDG сохранены, read того же task на паузе → `operation_pending`; после замены страницы (модель решает challenge) `resume` → `ok` с тем же `operationId`, 2 merged результата, `stats.duckduckgo {searchCalls:1, resumeCalls:0}`, `stats.google {searchCalls:1, resumeCalls:1}`, число goto не выросло (успешный поиск не повторён), `verifyLog` содержит точное имя паузной вкладки | PASS |
| O04 | Тесты «O04 …» (детерминированные) | search → read (8000 cp) → cursor (8000 cp, 0 новых вкладок/goto) → follow-up search: бюджет `{searches,reads,text} = {2,6,48000} → {2,5,40000} → {2,5,32000} → {1,5,32000}` — один общий; смена конфига после старта task не меняет его снапшот (engines по-прежнему both); failed read (`contentStatus:empty`) не переписывает успешный поиск — replay через `resume` возвращает сохранённый `ok` с теми же результатами | PASS |
| O05 | Тесты «O05 …» (детерминированные) | close освобождает pending task-вкладку, повторный close — `cleanup.closed:false`; чужая вкладка (foreign) переживает close, re-close и close неизвестного task; TTL: `clock.advance(601000)`, sweep при следующем search → `task_active`, pending вкладка освобождена; глобальная отмена → `cancelled`, оставшийся движок `not_attempted` с 0 вызовов; чужая вкладка не тронута ни в одном сценарии | PASS |
| O06 | LIVE в реальном OMP: `%load` bootstrap в свежем JS Eval (абсолютный путь, ядро без сессии), повторный `%load`, повторный `%load` при активном task; плюс детерминированные installer-тесты (reuse + version mismatch) | Свежая загрузка: `{"ok":true,"lib":"06.0","schemaVersion":1,"capabilities":["core","browser"],"note":"DuckDuckGo, Google and reader installed","reused":false}` (sessionNonce `6860d0c6`). Повторная загрузка: `reused:true`, тот же nonce, тот же объект facade. При активном task: `reused:true`; уточняющий search с тем же `taskId` успешен (второй registry ответил бы `unknown_task`), общий бюджет продолжился (`remainingSearches 2 → 1`). Детерминированно: reinstall при pending task + pending tab сохраняет оба (resume проходит через пере загруженный facade); seed facade с `libVersion "99.9"` сохраняется, печатается `ok:false, reason:version_mismatch` | PASS |
| O07 | Тесты «O07 …» (детерминированные) | Худший кейс (20 результатов: URL 2048 cp, заголовки 1000 cp, сниппеты 3000 cp, query 2000 cp) → `JSON.stringify(out).length ≤ 400000` (`searchResponseMaxChars`), полевые лимиты title/snippet/url соблюдены; stack-error внутри `evaluate` Google-адаптера → `partial`, в JSON нет `file:///`, `at async`, `childNodes`, `querySelector`, `innerHTML`; код/сообщение ошибки движка в пределах 64/500 cp | PASS |

Группы: O00–O05, O07 и installer-часть O06 — детерминированные интеграционные проверки (реальные адаптеры + fake browser; контракт допускает их для ошибок). O06 (bootstrap/перезагрузка) и полный search/read-запуск — live в реальном OMP (см. ниже).

## Live-проверки

Проведены в реальном OMP (OMP 18.22.0, JS Eval Bun 1.4.4, managed Chromium) скриптом `testing/live-orchestration.js`; запросы не публикуются — только fingerprint. Свидетельство: `implementation_reports/evidence/06-live.json`.

- Запрос 1 (fingerprint `len:29, sum:2922`), `engineMode: both`, `limitPerEngine:5`: search `ok` — DDG `ok` (extracted 10 / returned 5), Google `ok` (extracted 2 / returned 2), 7 merged результатов (5 direct, 2 unresolved). Read первого direct: `https://nodejs.org/api/stream.html` → `ok`, `contentStatus:ok`, `extractionMethod:dom:main`, 8000 cp, заголовок «Stream | Node.js v26.13.1 Documentation». Курсорный фрагмент: `ok`, 8000 cp, новых вкладок нет (`tabsUnchanged:true`), попыток открытия не потрачено.
- Повторный `%load` bootstrap при активном task: `reused:true`, nonce `6860d0c6` не изменился.
- Запрос 2 (fingerprint `len:38, sum:3714`), уточняющий search с тем же `taskId: t_45fbfe3362c779c0`: `partial` — DDG `ok` (5 direct), Google `markup_changed` (0). Бюджет task продолжился: `remainingSearches 2 → 1`, `remainingReads 5`, `remainingTextChars 32000` — единый общий бюджет подтверждён.
- `close`: `status:ok`, `cleanup:{closed:true, pendingCancelled:false, releasedSources:12, releasedSnapshots:1, releasedCursors:2}` (12 = 7 + 5 источников двух поисков); вкладки после — `browser.tabs() → []`.
- Live-бюджет, потраченный этим прогоном: 2 поиска, 2 read + 1 курсорный фрагмент, 16000 cp возвращённого текста.
- Факт ручного участия: не потребовался (challenge/consent не встретились).

## Решения и ограничения

- **Idempotent bootstrap через `src/install.js`** (тестируемый модуль) + тонкий `bootstrap.js`. Правило: та же `libVersion` → тот же объект facade (он и есть holder registry — второго registry не возникает); чужая версия → старый facade сохраняется и сообщается явно, потому что молчаливая замена потеряла бы живой task и pending tab. В bootstrap-JSON добавлено поле `reused` (additive, задокументировано в `interface.md`); схемы операций `search`/`read`/`resume`/`close` и бюджеты не менялись.
- **Интеграционные тесты на уровне реальных адаптеров + fake browser**: контракт допускает deterministic fake-проверки для ошибок; live — только O06 и полный search/read-запуск, оба выполнены в реальном OMP.
- **Live-неподтверждённое (покрыто детерминированно)**: live consent/CAPTCHA-пауза (`needs_user_action` в live не наступал; O03 детерминированный, авто-«Отклонить всё» Google consent проверено live в 04); probe-путь чтения unresolved `/goto` (live-выдача дала direct-результаты; покрывается fixture 05); версия mismatch — только детерминированно (live потребовала бы подсаженного старого facade).
- **Форма live O06**: bootstrap загружается абсолютным путём из свежего JS Eval; cwd-независимость относительных импортов модулей проверена в 00 (механизм `%load` не менялся).
- **Инцидент ядра OMP JS Eval (артефакт отладки, не продукт)**: при отладке тестов в ядре JS Eval была объявлена top-level `const browser` (fake) — ядро персистит top-level bindings в общий global scope, и `globalThis.browser` был затёрт. Первый «live»-запуск вернул fake-данные (`example.org/a`, вкладок реально не открывалось, реальный search-бюджет не тратился), что было обнаружено по результату. Ядро сброшено, подлинность `browser` проверена по исходнику `browser.open`, последовательность live-прогона повторена полностью в чистом ядре. Для этапа 07: в SKILL.md стоит предупредить — в JS Eval ячейках не объявлять top-level `browser` (или любые инжектированные OMP глобалы), использовать `const b = globalThis.browser`.
- Ограничения среды (как в 00–05): live-результаты Google зависят от текущей разметки (в этом прогоне: ok, затем markup_changed); live-прогон не воспроизводит каждый сценарий детерминированных тестов — это и есть разделение групп.

## Передача следующему этапу

- Читать: `browser-search/references/interface.md` (схемы операций, раздел «Загрузка» с `reused`/mismatch-поведением, примеры вызовов), `browser-search/bootstrap.js`, `browser-search/testing/live-orchestration.js` (форма скриптового прогона), этот отчёт.
- Доступные операции (после `%load browser-search/bootstrap.js`): `globalThis.__ompBrowserSearch.{search,read,resume,close}` — единая схема; бюджеты task `{3 поиска, 6 чтений, 48000 cp}`, `manualWait 600 с`, TTL 180 с.
- Для CONTRACT_07: глобальная установка + SKILL.md; примеры операций берутся из `interface.md` (короткие, без implementation source в контексте модели); предупреждение про top-level `browser` в JS Eval (выше); CAPTCHA — только ручная пауза с явным продолжением (auto — только «Отклонить всё» Google consent, проверено в 04).
- `implementation_reports/STATE.md` обновлён.
