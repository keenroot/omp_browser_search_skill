# STATE — OMP browser-search

Обновлено: 2026-11-19. CONTRACT_05 реализован, замечания ревью C05-R1–R4 исправлены, ожидает повторного ревью (первое ревью: `05-review.md`, коммит `668dbcd8f7f82d0eb2d1c43abb8a8a0d611495a0`). Контракт 06 не начат.

## Текущий результат

- 05: **IMPLEMENTER PASS** — все четыре замечания ревью C05-R1–R4 исправлены (раздел «Исправления по ревью» в `05-reader.md`); повторное ревью не проводилось.
- C05-R1: HTTP-ошибки (любой ≥400), error-title (в т.ч. при 200) и login-стены в основном содержимом проверяются до порога статьи; новый сигнал `hasContentLoginForm` (password-форма вне nav/header/footer/aside → `access_required`); форма в навигации полноценную статью не блокирует.
- C05-R2: рекурсивный `renderedText` — исключения (form-контролы, non-content, `aria-hidden`, скрытые поддерева) применяются на любой глубине; инлайн-разметка в абзаце сохраняется.
- C05-R3: `destinationUrl` передаётся целиком (транспортный верх 65536 ≫ `urlMaxChars` 2048); probe — внутреннее поле `probeHref` (полный href, не публикуется) и `assessUrl` ссылки-обёртки и назначения до любой навигации; за-пределы URL остаётся неразрешимым (0 браузерных вызовов, навигация по обрезанному адресу исключена).
- C05-R4: чтение request log в `open`/`resume` ограничено остатком stage-бюджета (`deadlineCall` + повторная проверка); по дедлайну конечный `timeout`, контент за дедлайном не публикуется, своя вкладка закрыта.
- R00/R03 подтверждены свидетельствами IMPLEMENTER: чтение результата DDG `nodejs.org/api/all.html` и следующий фрагмент по курсору. Google в прогоне `markup_changed`. Независимый live-прогон REVIEWER — NOT_RUN; повторный live-поиск для исправлений ревью по требованию REVIEWER не требовался (все дефекты воспроизведены offline).
- Unit: **113/113 PASS** (82 прежних + 31 reader, включая 10 тестов по C05-R1–R4). Лог: `evidence/05-tests.txt` (пересохранён после исправлений).
- Evidence: `evidence/05-live.json` (live, fingerprint-редакция, pre-review), `evidence/05-fixtures.json` (ревизия post-review C05-R1..R4: 15 browser-level fixture-кейсов, включая error-404-long/soft-error/login-long/inline-excluded, + redirect-перепроверка 02 с `destinationUrl`-целиком), `evidence/05-tests.txt`. Запросы/токены не публикуются.
- Следующий шаг — повторное ревью 05 (должно явно закрыть C05-R1–R4 проверкой затронутых веток). CONTRACT_06_ORCHESTRATION по отдельному назначению.

## Принятые зависимости

- 04: **ACCEPTED REVIEWER** по `ef7b125fd622c39df261f9bb6901bc76dce6c4be`. C04-R1–R4 закрыты. Подробности: `04-google.md`, `04-review.md`, `evidence/04-*.json`.
- 03: **ACCEPTED REVIEWER**, SHA `8d5f758aa0ea194d07cf2a654ec49d4269f286a2`, `03-duckduckgo.md`, `03-review.md`.
- 02: **ACCEPTED REVIEWER**, SHA `9e93767f92d25767120edbab242d59944c97e5a3`, `02-lifecycle.md`, `02-review.md`. C02-R1–R3 CLOSED. (Изменено в 05: additive `destinationUrl` в `navigate()`, перепроверен в 05.)
- 01: **ACCEPTED REVIEWER**, SHA `8e450860fc6e94ea66f54b78e3c5667c1622d962`, `01-core.md`, `01-review.md`.
- 00: **ACCEPTED** после R1–R9 и решений 01/02. `00-runtime.md`, `00-review.md`, `01-visible-gpu.md`; runbook: `spikes/omp-browser-search/runbook.md`.

## Реализация 05

- Изменения после ревью (C05-R1–R4, см. «Исправления по ревью» в `05-reader.md`):
  - Порядок классификации: 401 → 403/429 → прочие ≥400 → `errorTitle` → `hasContentLoginForm` — все до порога статьи (≥2 абзаца ∧ ≥300 cp); challenge/consent сохраняют приоритет над 403/503.
  - `renderedText` вместо цельного `innerText` абзаца: рекурсивный сбор текста с `skipSubtree` на каждой глубине.
  - `destinationUrl` передаётся целиком (транспортный верх 65536 ≫ 2048) — обрезанное значение не может пройти `assessUrl`.
  - `probeHref` — внутреннее поле источника (`probeHrefOf` в `src/url_policy.js`, перенос в `src/normalize.js`, передача в `src/facade.js`); `publicResult` его не публикует; `diagnosticHref` (≤500) — только отображение.
  - Request log: `deadlineCall(…, remaining())` + повторная проверка бюджета, конечный `timeout`, `finally` закрывает только свой слот (open и resume).
  - `testing/fake-browser.js` (additive): `requestsHang`/`requestsHangFrom`/поздний resolve, `requestsOnGotoQueue`, `calls.requests`.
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
- Unit из workspace: `node --test --test-isolation=none browser-search/test/*.test.js` → 113/113 PASS.
- Fixtures в свежем OMP Eval: `const m = await import(".../browser-search/testing/live-reader.js"); await m.runReaderFixtures({browser}); await m.runReaderRedirectChecks({browser});` — реальных поисковых запросов не делает.
- Live: `await m.runReaderLive({browser, query, limitPerEngine})` — ровно один поиск на контракт; при `needs_user_action` возвращает `api` для явного resume (никаких автоповторов).

## Среда и ограничения

- OMP 18.22.0; локальная модель runtime-проверок `llama.cpp/Qwen3.8-27B-UD-Q5`; JS Eval — bundled Bun 1.4.4, managed Chrome for Testing 150.0.7871.24, Ubuntu/графический дисплей; unit — системный Node v24.13.0.
- Только browser OMP; никакого HTTP-reader/search fallback, внешнего Puppeteer/Playwright или Relay. Глобальные настройки, модель/llama.cpp и чужие профили не менялись.
- Факт 04 (без изменений): OMP 18.22.0 не подаёт через `tab.route` главный документ `www.google.com/search?q=<непустой>` (anti-spoofing guard); apex `google.com/search?q=…` и `fixture.test` — routable.
- CAPTCHA-политика не менялась: без обхода и автоповторов, ручная пауза + явное продолжение. В live-прогоне 05 ни consent, ни CAPTCHA не появлялись.
- Live-неподтверждённое 05 (покрыто unit/browser-level fixtures): probe-путь unresolved `/goto` (в прогоне неразрешённых не было — Google `markup_changed`), live consent/paywall-пауза в чтении. DNS-rebinding разрешённого hostname не покрывается (DECISION_02). Полный prompt-injection-щит — этап 07.
