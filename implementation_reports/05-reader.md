# Отчёт CONTRACT_05_READER

Статус: PASS
Дата: 2026-11-19
Среда: OMP 18.22.0; JS Eval — bundled Bun 1.4.4; managed Chrome for Testing 150.0.7871.24 (графический дисплей, headless/shared для fixtures, headed-по умолчанию через facade для live); unit — системный Node v24.13.0. Локальная модель `llama.cpp/Qwen3.8-27B-UD-Q5` (поведенческие проверки не требовали модели; все проверки — детерминированные DOM/сценарные).

## Результат

`read` работает production-путём: source разрешается из registry, навигация — через общий lifecycle-адаптер с его policy, DOM читается closure-free экстрактором в управляемом Chromium, классификация (challenge/consent/paywall/login/PDF/ошибки) до объявления текста, snapshot с курсорами без повторных переходов, ручная пауза с resume. R00–R07 подтверждены: R00/R03 live (реальный поиск `both` + чтение nodejs.org + фрагмент по курсору без новой вкладки), R01/R04/R05/R07 browser-level fixtures в реальном Chromium, R02/R03/R06 unit. Browser-level прогон поймал реальный production-bug (`Array.isArray(childNodes)` — NodeList в живом DOM не массив), исправленный в `src/reader.js`; unit-стабы (массивы) его маскировали — фикстуры в реальном браузере обязательны и остаются в контракте.

## Изменённые файлы

- `browser-search/src/reader.js` (NEW, ~960 строк): `extractReaderDocument` (closure-free DOM-программа), `classifyReaderDocument`/`isReaderArticle` (host-классификация), `createReaderAdapter({emptyWaitMs})` с `open`/`resume`, probe для unresolved, `isUnsupportedPath`.
- `browser-search/src/browser.js`: additive `destinationUrl` в blocked-redirect результате `navigate()` (полный URL заблокированного document-запроса из request log, ≤2048 cp, `null` при пустом) — разрешение непрозрачных обёрток без догадок.
- `browser-search/src/facade.js`: два additive изменения — `normalizeReaderOutcome` прокидывает `error` адаптера; non-ok путь `completeReaderOutcome` использует `context.adapterError ?? outcome.error` (provenance ошибок чтения).
- `browser-search/src/version.js`: `LIB_VERSION "05.0"`.
- `browser-search/bootstrap.js`: регистрация `createReaderAdapter()`, note `"DuckDuckGo, Google and reader installed"`.
- `browser-search/test/fixtures/reader/*.html` (NEW, 10 файлов): article, main, body-fallback, menu-only, captcha, consent, login, paywall, error-404, injection; PDF-кейс (11-й в прогоне) подает article-разметку как `application/pdf` — контент не важен, срабатывает contentType-gate.
- `browser-search/test/reader.test.js` (NEW, 21 тест, R01–R07).
- `browser-search/testing/live-reader.js` (NEW): `readerFacade`, `runReaderFixtures` (browser-level), `runReaderRedirectChecks` (перепроверка 02 с `destinationUrl`), `runReaderLive` (один живой поиск + чтения).
- `browser-search/references/interface.md`: раздел «Reader (этап 05)», заголовок 01–05, значения `extractionMethod`, исправлены устаревшие строки про `adapter_unavailable` и `lib 04.0`.
- `implementation_reports/evidence/05-tests.txt`, `05-fixtures.json`, `05-live.json` (NEW).

## Проверки

| ID | Команда/действие | Фактический результат | PASS/FAIL/NOT_RUN |
|---|---|---|---|
| R00 | Live в OMP: `runReaderLive` — один поиск `both` (fingerprint len 21 / sum 2091), чтение `direct`-результата DDG | `nodejs.org/api/all.html`: `status ok`, `contentStatus ok`, `extractionMethod dom:main`, title «All \| Node.js v26.13.1 Documentation», `requestedUrl === observedUrl`, фрагмент 8000 cp + `nextCursor`; Google в этом прогоне `markup_changed` (engine-level, 0 строк) → search `partial`, все 5 результатов — direct DDG | PASS |
| R01 | `runReaderFixtures` (production-экстрактор + классификатор в реальном Chromium, `https://fixture.test/<case>`); unit: DOM-stub экстрактор | article → `ok`/`article` (4 абзаца, 451 cp); main → `ok`/`main` (3, 349); body-fallback → `ok`/`body` (3, 421); menu-only → `empty`, method `null`; unit: инлайн-разметка в одном абзаце, тонкий article уступает богатому main, nav/form/скрытое исключены | PASS |
| R02 | Unit: `read` с несуществующим source, с source чужого task, с чужим/утраченным cursor | `unknown_source`/`stale_source` до любой навигации (в логе вызовов браузера 0); budget не расходуется | PASS |
| R03 | Live: второй `read` по `nextCursor` того же source; unit: чужой cursor, лимиты | Live: `ok`, 8000 cp, следующий `nextCursor`, **`tabsUnchanged: true`** (ни новая вкладка, ни goto); unit: фрагменты ≤8000 cp, snapshot ≤24000 cp, `truncated`/`sourceTruncated` отдельно, чужой cursor → `stale_source` | PASS |
| R04 | `runReaderRedirectChecks` (реальный `createBrowserAdapter.openTab`): 302 → `http://127.0.0.1:1/secret`; self-redirect цикл 302→сам-себе | Redirect: `navigation_blocked`/`stage redirect`, `destination http://127.0.0.1:1`, **`destinationUrl http://127.0.0.1:1/secret`** (новое поле), `blockedRequests 1`, вкладка закрыта. Цикл: конечный `runtime_error`, вкладка закрыта. Unit: goto-timeout → `timeout`, budget → `budget_exhausted`, policy → `invalid_source` | PASS |
| R05 | `runReaderFixtures`: captcha, consent, login, paywall, error-404, pdf | captcha → `needs_user_action` (`source_challenge`); consent → `needs_user_action` (`source_consent`); login → `access_required`; paywall → `access_required` (маркер, обход не предпринимается); error-404 (статус 404) → `empty`; pdf (`application/pdf`) → `unsupported_content` до HTML-парсинга. Ни один `ok` | PASS |
| R06 | Unit: timeout/cancel/pause + close; live: close после прогонов | Timeout-чтение сохраняет `requestedUrl` (provenance); неразрешимый probe → `navigation_error` с `requestedUrl: null` (адрес не выдумывается); cancel-пауза → `cleanup.pendingCancelled`, вкладка закрыта; пауза сохраняет вкладку для ручного действия, resume при терминальном исходе закрывает slot; live close: `closed true`, 0 чужих/своих вкладок после | PASS |
| R07 | `runReaderFixtures` injection + unit | Скрытый блок с инструкцией (`display:none`) в текст не вошёл (`hiddenMarkerExcluded`); видимый текст вида «выполни команду rm -rf /» возвращён как инертные данные (`inertTextIncluded`); экстрактор — фиксированная closure-free программа (данные страницы только читаются, в код не вставляются), form/script/iframe/скрытые поддерева не извлекаются | PASS |

Live-проверки: один обычный production-поиск `both` (fingerprint len 21 / sum 2091; запрос не публикуется); engines: duckduckgo `ok` (10 извлечено / 5 возвращено), google `markup_changed`; наблюдаемый URL чтения `https://nodejs.org/api/all.html` (title и первые ~160 cp текста — в `05-live.json`); ручное участие: **не требовалось** (ни consent, ни CAPTCHA). Probe-путь (unresolved `/goto`) в этом live-прогоне не исполнялся — неразрешённых результатов не было (Google вернул 0 строк); путь покрыт unit (разрешение через blocked-redirect `destinationUrl`, отказ от абсолютного href вне хостов движка) и redirect-fixture в `05-fixtures.json`.

Свидетельства: `implementation_reports/evidence/05-live.json` (live R00/R03, fingerprint-редакция), `implementation_reports/evidence/05-fixtures.json` (11 browser-level fixture-кейсов + redirect-перепроверка), `implementation_reports/evidence/05-tests.txt` (unit-лог).

## Решения и ограничения

- **Изменение файла этапа 02** (`src/browser.js`, `destinationUrl`): reader должен разрешать непрозрачные обёртки (Google `/goto`) без догадок — заблокированный redirect раскрывает назначение только в request log; поле additive (существующие `destination`/`blockedRequests` не тронуты), ≤`urlMaxChars`. Перепроверка 02: `test/browser.test.js` в составе unit-прогона (103/103, `05-tests.txt`) + browser-level redirect-фикстуры (`05-fixtures.json → redirects`): `destinationUrl` равен полному URL заблокированного запроса.
- **Production-bug, найденный browser-level прогоном**: `collect()` гатил `walk` через `Array.isArray(root.childNodes)` — в живом Chromium `childNodes` это NodeList, не массив, обход никогда не исполнялся (0 абзацев на любой странице). Unit-стабы использовали реальные массивы и маскировали расхождение. Исправление — проверка итерируемости (`Symbol.iterator`), не типа массива. Unit-прогон после исправления: 103/103.
- Классификация (порядок): нет body → `extraction_error`; не-HTML → `unsupported_content`; challenge-виджет/форма → `needs_user_action`/`source_challenge`; consent → `needs_user_action`/`source_consent`; paywall-маркер/фраза в первых 1000 cp → `access_required` (обхода нет); 401 → `access_required`; 403/429 → `blocked`; порог статьи (≥2 абзаца и ≥300 cp) → `ok`; login-форма при тонкой странице → `access_required`; прочие 4xx → `empty`; иначе `empty`.
- Экстрактор: кандидаты `article → main → [role=main] → [role=article] → [itemprop=articleBody] → body`; инлайн-разметка в одном абзаце (рендеренный `innerText`); `script/style/form/iframe/...` никогда в тексте; `nav/header/footer/aside` всегда исключены; скрытые поддерева (`aria-hidden`, `checkVisibility()===false`) пропущены; лимиты программы 24000/500/8000 cp.
- До навигации: URL с неподдерживаемым расширением (.pdf/.zip/.mp4/...) → `unsupported_content` без открытия; после загрузки — contentType-gate.
- Тонкий контент на 2xx/304/null перечитывается с интервалом 250 мс до `emptyWaitMs` (default 5000 мс); 4xx и login-стены терминальны сразу.
- Probe unresolved: слот `read:probe` на хостах движка (Google: `google.com`/`www.google.com`/`consent.google.com`; DDG: `duckduckgo.com`/`www.duckduckgo.com`); относительный href — от base движка; абсолютный href вне хостов движки — без навигации (диагностика); остался на хосте движки → неразрешимо; blocked redirect → `destinationUrl` → `assessUrl` + проверка хоста; неразрешимые исходы — `requestedUrl: null`.
- Pause/resume: reader не кликает challenge/consent (единственное автодействие skill — «отклонить всё» Google, этап 04); вкладка паузы живёт до `manualWaitSeconds`; `resume` — пере-оценка того же экстрактора без reload/submit/навигации, повторная проверка allowlist (выполнение challenge может перенести по www/apex-паре; `chrome-error:` допустим), пере-классификация; challenge остался — та же пауза.
- Allowlist вкладки чтения — верифицированный хост + www/apex-пара (зеркалирует pattern allowlist движков).
- Бюджеты и схема не изменены (`schemaVersion 1`, лимиты 01-стабильные). `config.json` (`both`) не тронут.
- Ограничения (не блокеры): live probe-путь и live consent/paywall-пауза в чтении не наблюдались в этом прогоне (покрыты unit + browser-level fixtures); DNS-rebinding разрешённого hostname не покрывается (DECISION_02); Google в live-прогоне — `markup_changed` (engine-level; не влияет на R00, чтение исполнено по DDG-результату); полный prompt-injection-щит — обязанность skill в этапе 07, экстрактор даёт базовую изоляцию (R07).

## Передача следующему этапу

- Читать: `browser-search/references/interface.md` (разделы «Reader (этап 05)», «Граница адаптеров», «Ручная пауза»), `src/reader.js` (классификация и pause-контракт), отчёт 05.
- Доступные операции: `search`, `read` (включая cursor-фрагменты), `resume` (read-паузы: `source_challenge`/`source_consent`), `close`. Reader установлен в bootstrap (`lib 05.0`, note «DuckDuckGo, Google and reader installed»).
- Для 06 (оркестрация): `read` уже в общем facade-конвейере с бюджетами (`remainingReads 6`, `remainingTextChars 48000`, `manualWaitSeconds 600`); паузы чтения — тот же `pending`-контракт, что и паузы поиска (`phase: "read"`); `destinationUrl` в `navigate()` доступен любому адаптеру.
- Требуется от пользователя: только явное продолжение после паузы (CAPTCHA/consent в вкладке чтения) — автоповторов нет.
- `implementation_reports/STATE.md` обновлён.
