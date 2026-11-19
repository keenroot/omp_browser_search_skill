# STATE — OMP browser-search

Обновлено: 2026-11-19. CONTRACT_06 реализован IMPLEMENTER (PASS, ожидается ревью). Контракт 07 не начат.

## Текущий результат

- 06: **PASS IMPLEMENTER**, отчёт `06-orchestration.md` (ревью не назначено). О00–O07 все PASS: O00–O05, O07 + installer-часть O06 — детерминированные интеграционные тесты (реальные адаптеры + fake browser, 18 новых); O06 (bootstrap/перезагрузка) и полный search/read-запуск — live в реальном OMP. Unit: **140/140 PASS** (122 прежних + 18 новых), лог `evidence/06-tests.txt`; live-свидетельство `evidence/06-live.json` (fingerprint-редакция).
- 06 — idempotent bootstrap: `src/install.js` (новый) `installBrowserSearchFacade({browser, globalScope, log, clock})` хранит facade в `globalThis.__ompBrowserSearch`; повторная установка той же `libVersion` возвращает тот же объект (`reused:true` — additive поле bootstrap-JSON), чужая версия — старый facade сохраняется + `ok:false, reason:version_mismatch` (молчаливая замена теряла бы task и pending tab). `bootstrap.js` переписан в тонкий 5-строчный скрипт `%load`. `LIB_VERSION` 06.0.
- 06 — live в реальном OMP: `%load` в свежем Eval `reused:false` (nonce `6860d0c6`), повторный `reused:true`, повторный при активном task `reused:true`; полный прогон search(both) → read (nodejs.org, `dom:main`, 8000 cp) → курсорный фрагмент (без новых вкладок) → уточняющий search с тем же `taskId` (общий бюджет `remainingSearches 2→1`, `unknown_task` не получен) → close (`releasedSources:12, releasedSnapshots:1, releasedCursors:2`, вкладок 0). DDG `ok`; Google `ok`, затем `markup_changed` (live-вариация, честно `partial`). Ручное участие не потребовалось.
- 06 — live-неподтверждённое (покрыто детерминированно): live consent/CAPTCHA-пауза, probe-путь unresolved `/goto` (live дала direct-результаты), version mismatch (детерминированный installer-тест).
- 06 — инцидент ядра JS Eval (артефакт отладки): top-level `const browser` в отладочной ячейке затёр `globalThis.browser` (ядро персистит top-level bindings); первый «live»-запуск вернул fake-данные без реальных вкладок/бюджета, обнаружено, ядро сброшено, прогон повторён в чистом ядре. Для SKILL.md (этап 07): предупреждение не объявлять top-level `browser` в JS Eval ячейках.
- Следующий этап — CONTRACT_07_SKILL_ACCEPTANCE по отдельному назначению IMPLEMENTER: глобальная установка + SKILL.md + полный Qwen-сценарий.

## Принятые зависимости

- 05: **ACCEPTED REVIEWER** по `09448dc23dc42e41b24a8cf4bdfee5c2c1260c29`. C05-R1–R4 закрыты (стыки инлайн-сегментов — точная конкатенация; дедлайн перехода — `timeout` без fallback/goto, worker и goto получают `seconds(остаток)`). Подробности: `05-reader.md`, `05-review.md`, `evidence/05-*.json`; unit на момент принятия 122/122, лог `evidence/05-tests.txt`.
- 04: **ACCEPTED REVIEWER** по `ef7b125fd622c39df261f9bb6901bc76dce6c4be`. C04-R1–R4 закрыты. Подробности: `04-google.md`, `04-review.md`, `evidence/04-*.json`.
- 03: **ACCEPTED REVIEWER**, SHA `8d5f758aa0ea194d07cf2a654ec49d4269f286a2`, `03-duckduckgo.md`, `03-review.md`.
- 02: **ACCEPTED REVIEWER**, SHA `9e93767f92d25767120edbab242d59944c97e5a3`, `02-lifecycle.md`, `02-review.md`. C02-R1–R3 CLOSED. (Изменено в 05: additive `destinationUrl` в `navigate()`, перепроверен в 05.)
- 01: **ACCEPTED REVIEWER**, SHA `8e450860fc6e94ea66f54b78e3c5667c1622d962`, `01-core.md`, `01-review.md`.
- 00: **ACCEPTED** после R1–R9 и решений 01/02. `00-runtime.md`, `00-review.md`, `01-visible-gpu.md`; runbook: `spikes/omp-browser-search/runbook.md`.

## Реализация 06

- `browser-search/src/install.js` (новый): `installBrowserSearchFacade({browser, globalScope, log, clock})` → production `createFacade({configSource: createSkillConfigSource(), engines:[createDuckDuckGoAdapter(), createGoogleAdapter()], reader: createReaderAdapter(), browser, clock})`; хранение в `globalScope[GLOBAL_KEY]` (`__ompBrowserSearch`); та же `libVersion` → возврат существующего facade с печатным `"reused":true`; чужая версия → существующий facade сохраняется, печатается `"ok":false,"reason":"version_mismatch"` (замена потеряла бы task и pending tab).
- `browser-search/bootstrap.js` (переписан): тонкий `%load`-скрипт — `installBrowserSearchFacade({browser: globalThis.browser ?? null, globalScope: globalThis, log: print})`.
- `browser-search/src/version.js`: `LIB_VERSION` 06.0. Схемы операций `search`/`read`/`resume`/`close` и бюджеты не менялись; additive — поле `reused` в bootstrap-JSON (задокументировано в `interface.md`, раздел «Загрузка», заголовок 01–06).
- `browser-search/test/orchestration.test.js` (новый, 18 тестов): production `createFacade` + production `createBrowserAdapter` + реальные адаптеры DDG/Google/reader поверх `createFakeBrowser` (fake возвращает документированные формы выводов экстракторов, страницы — по вкладке через обёртку `browser.tab`). O00 (3 engineMode + 6 плохих конфигов без browser), O01 (merge + occurrences с рангами), O02 (partial + оба empty → ok без ссылок), O03 (пауза/резюме: данные первого движка, 0 повторных goto, verify по имени паузной вкладки), O04 (общий бюджет 2/6/48000 → 2/5/40000 → 2/5/32000 → 1/5/32000; снапшот конфига task; failed read не переписывает поиск), O05 (close/повтор/TTL/отмена, чужая вкладка не тронута), O07 (JSON ≤ 400000 cp в худшем кейсе, поля в лимитах, stack/DOM не публикуются), O06 installer-level (reused + mismatch).
- `browser-search/testing/live-orchestration.js` (новый): `runOrchestrationStart` / `runOrchestrationFinish` для JS Eval (см. «Текущий результат»); при `needs_user_action` — возврат facade API и pending для явного ручного resume, автоповторов нет.
- Unit: `node --test --test-isolation=none browser-search/test/*.test.js` → **140/140 PASS** (~52 с), лог `evidence/06-tests.txt`.
- Live: `evidence/06-live.json` (fingerprint-редакция) — см. «Текущий результат».

## Реализация 05

- Изменения после ревью (C05-R1–R4, см. «Исправления по ревью» в `05-reader.md`):
  - Порядок классификации: 401 → 403/429 → прочие ≥400 → `errorTitle` → `hasContentLoginForm` — все до порога статьи (≥2 абзаца ∧ ≥300 cp); challenge/consent сохраняют приоритет над 403/503.
  - `renderedText` вместо цельного `innerText` абзаца: рекурсивный сбор текста с `skipSubtree` на каждой глубине.
  - `destinationUrl` передаётся целиком (транспортный верх 65536 ≫ 2048) — обрезанное значение не может пройти `assessUrl`.
  - `probeHref` — внутреннее поле источника (`probeHrefOf` в `src/url_policy.js`, перенос в `src/normalize.js`, передача в `src/facade.js`); `publicResult` его не публикует; `diagnosticHref` (≤500) — только отображение.
  - Request log: `deadlineCall(…, remaining())` + повторная проверка бюджета, конечный `timeout`, `finally` закрывает только свой слот (open и resume).
  - `testing/fake-browser.js` (additive): `requestsHang`/`requestsHangFrom`/поздний resolve, `requestsOnGotoQueue`, `calls.requests`.
- Изменения после повторного ревью (круг 2, см. «Исправления по ревью» в `05-reader.md`):
  - C05-R2: `joinSegment` — пробел на стыке сегментов только при букве/цифре с обеих сторон (`[\p{L}\p{N}]`); пунктуация и пробелы источника сохраняются; фикстура `inline-excluded` дополнена абзацем INLINE-D с точными ассертами.
  - C05-R3: экстрактор — точный DOM-адрес при ≤2048 cp, иначе `href: ""` + `hrefOverflow: true`; `extractSettled` и `resumeSource` при `hrefOverflow` → диагностический `navigation_error`, `observedUrl: null`, без текста.
  - C05-R4: `src/browser.js` — подготовка журнала (clearRequests/requests + fallback) и первый `requests()` после goto в `navigate()` ограничены `withTimeout` от бюджета перехода; зависание → конечный `timeout`, слот закрывается.
  - `src/google.js` (этап 04): классификация на границе wait deadline при `remaining() <= 0` не публикуется → `timeout`.
  - Новые тесты: R2b join (reader), R3b extractor/reader, R4b reader, B04 (browser), G04 boundary (google).
- Изменения после ревью третьего круга (круг 3 по `1a97959`, см. «Исправления по ревью» в `05-reader.md`):
  - C05-R2: стыки инлайн-сегментов — точная конкатенация как в рендере (граница тегов пробел не добавляет; `joinSegment`/`WORD_CHAR` удалены); фикстура `inline-excluded` дополнена абзацем INLINE-E (`read<b>File</b>`, `<span>Open</span>AI`, `学<span>習</span>内容。`) с точными ассертами; join-тест reader переписан на ожидания `readFile`/`OpenAI`/`学習内容。`/`Compactjoin`.
  - C05-R4: `src/browser.js` — после каждого ожидания подготовки (успех/catch/fallback) проверяется текущий остаток; по дедлайну переход прекращается без fallback и goto; worker и goto получают `seconds(остаток)`, при остатке < 1 с переход не запускается.
  - `testing/fake-browser.js` (additive): `clearRequestsDelayMs`/`clearRequestsHang`, журнал `runTimeouts: [{timeout, kind}]`.
  - Новые тесты: три B04 (browser) — подготовка ровно на дедлайне, таймаут подготовки с доступным fallback (0 goto, 0 fallback-чтений), ограничение goto остатком; все три детерминированно падают на коде до исправления.
- `src/reader.js`: `createReaderAdapter({emptyWaitMs?})` → `{open(ctx), resume(ctx)}`; closure-free `extractReaderDocument` (кандидаты `article → main → [role=main] → [role=article] → [itemprop=articleBody] → body`; инлайн-разметка в одном абзаце (рекурсивно собранный `renderedText`); script/style/form/iframe никогда в тексте; nav/header/footer/aside всегда исключены; скрытые поддерева — `aria-hidden`/`checkVisibility()===false` — пропущены; лимиты 24000/500 абзацев/8000 cp); host-`classifyReaderDocument`: нет body → `extraction_error`, не-HTML → `unsupported_content`, challenge → `needs_user_action`/`source_challenge`, consent → `needs_user_action`/`source_consent`, paywall (маркер/фраза в первых 1000 cp) → `access_required` без обхода, 401 → `access_required`, 403/429 → `blocked`, прочие ≥400 → `empty`, `errorTitle` → `empty`, `hasContentLoginForm` → `access_required`, порог статьи (≥2 абзаца и ≥300 cp) → `ok`, login-форма при тонкой странице → `access_required`, иначе → `empty`.
- До навигации: URL с неподдерживаемым расширением → `unsupported_content` без открытия; после загрузки — contentType-gate. Тонкий контент 2xx/304/null — перечитывание 250 мс до `emptyWaitMs` (default 5000 мс); 4xx/login-стены терминальны сразу.
- Probe unresolved `/goto`: слот `read:probe` на хостах движка (Google: `google.com`/`www.google.com`/`consent.google.com`; DDG: `duckduckgo.com`/`www.duckduckgo.com`); относительный href от base движка; абсолютный href вне хостов движки — без навигации; blocked redirect → назначение из `destinationUrl` (новое, `src/browser.js`, передаётся целиком; ссылка-обёртка и назначение обязаны целиком пройти `assessUrl` до любой навигации — за пределом остаётся неразрешимо) + проверка хоста; неразрешимо → `navigation_error` с `requestedUrl: null`.
- Pause/resume: reader не кликает challenge/consent; пауза сохраняет вкладку (до `manualWaitSeconds`); `resume` — пере-оценка экстрактора без reload/submit/навигации, повторная проверка allowlist (www/apex-пара; `chrome-error:` допустим), пере-классификация; challenge остался — та же пауза. Allowlist вкладки — верифицированный хост + www/apex-пара.
- Facade: три additive изменения (прокидка `error` адаптера в `normalizeReaderOutcome`; `context.adapterError ?? outcome.error` в non-ok `completeReaderOutcome`; `probeHref` источника в ctx `reader.open`) — provenance ошибок чтения и полный href для probe. Бюджеты/схема не изменены; `config.json` (`both`) не тронут.
- `testing/live-reader.js`: `readerFacade` (both + reader, production-конфиг-источник `both`), `runReaderFixtures` (15 кейсов на `https://fixture.test/<case>`), `runReaderRedirectChecks` (302 → allowed_domains-blocked: `destinationUrl`; self-redirect → конечный исход), `runReaderLive` (один живой поиск + чтения; при паузе возвращает `api`).
- Общие изменения: `bootstrap.js` (регистрация reader, новый note), `src/version.js` (`05.0`), `references/interface.md` (раздел «Reader (этап 05)», значения `extractionMethod`, исправлены строки про `adapter_unavailable`).

## Загрузка и проверка

- OMP JS Eval, `reset:true`: `%load <repo>/browser-search/bootstrap.js` → `{"ok":true,"lib":"05.0","schemaVersion":1,"capabilities":["core","browser"],"note":"DuckDuckGo, Google and reader installed"}`; своих вкладок 0.
- API: `search`, `read` (включая cursor), `resume` (паузы поиска и чтения), `close`. Подробности: `browser-search/references/interface.md`.
- Unit из workspace: `node --test --test-isolation=none browser-search/test/*.test.js` → 122/122 PASS (после исправлений круга 3; лог `evidence/05-tests.txt`).
- Fixtures в свежем OMP Eval: `const m = await import(".../browser-search/testing/live-reader.js"); await m.runReaderFixtures({browser}); await m.runReaderRedirectChecks({browser});` — реальных поисковых запросов не делает.
- Live: `await m.runReaderLive({browser, query, limitPerEngine})` — ровно один поиск на контракт; при `needs_user_action` возвращает `api` для явного resume (никаких автоповторов).

## Среда и ограничения

- OMP 18.22.0; локальная модель runtime-проверок `llama.cpp/Qwen3.8-27B-UD-Q5`; JS Eval — bundled Bun 1.4.4, managed Chrome for Testing 150.0.7871.24, Ubuntu/графический дисплей; unit — системный Node v24.13.0.
- Только browser OMP; никакого HTTP-reader/search fallback, внешнего Puppeteer/Playwright или Relay. Глобальные настройки, модель/llama.cpp и чужие профили не менялись.
- Факт 04 (без изменений): OMP 18.22.0 не подаёт через `tab.route` главный документ `www.google.com/search?q=<непустой>` (anti-spoofing guard); apex `google.com/search?q=…` и `fixture.test` — routable.
- CAPTCHA-политика не менялась: без обхода и автоповторов, ручная пауза + явное продолжение. В live-прогоне 05 ни consent, ни CAPTCHA не появлялись.
- Live-неподтверждённое 05 (покрыто unit/browser-level fixtures): probe-путь unresolved `/goto` (в прогоне неразрешённых не было — Google `markup_changed`), live consent/paywall-пауза в чтении. DNS-rebinding разрешённого hostname не покрывается (DECISION_02). Полный prompt-injection-щит — этап 07.
