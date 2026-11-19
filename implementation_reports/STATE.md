# STATE — OMP browser-search

Обновлено: 2026-11-19. CONTRACT_05 реализован (PASS, R00–R07), ожидает назначения REVIEWER. Контракт 06 не начат.

## Текущий результат

- 05: **PASS IMPLEMENTER** (отчёт `05-reader.md`). R00/R03 live: один поиск `both` (fingerprint len 21 / sum 2091), чтение `nodejs.org/api/all.html` → `ok`/`dom:main`, фрагмент по курсору без новой вкладки (`tabsUnchanged`); Google в прогоне `markup_changed` (engine-level) → search `partial`. R01/R04/R05/R07 — 11 browser-level fixture-кейсов в реальном Chromium (`05-fixtures.json`), R02/R03/R06 — unit. Ручное участие не требовалось.
- Browser-level прогон поймал и закрыл production-bug: `collect()` гатил обход `Array.isArray(childNodes)` — в живом DOM это NodeList, обход не исполнялся. Исправление в `src/reader.js` (проверка итерируемости); unit-стабы (массивы) его маскировали — фикстуры в реальном браузере остаются обязательной проверкой.
- Unit: **103/103 PASS** (82 прежних + 21 reader). Лог: `evidence/05-tests.txt`.
- Свидетельства: `evidence/05-live.json` (live, fingerprint-редакция), `evidence/05-fixtures.json` (Chromium-fixture + redirect-перепроверка 02 с `destinationUrl`), `evidence/05-tests.txt`. Запросы/токены не публикуются.
- Следующий этап — CONTRACT_06_ORCHESTRATION по отдельному назначению.

## Принятые зависимости

- 04: **ACCEPTED REVIEWER** по `ef7b125fd622c39df261f9bb6901bc76dce6c4be`. C04-R1–R4 закрыты. Подробности: `04-google.md`, `04-review.md`, `evidence/04-*.json`.
- 03: **ACCEPTED REVIEWER**, SHA `8d5f758aa0ea194d07cf2a654ec49d4269f286a2`, `03-duckduckgo.md`, `03-review.md`.
- 02: **ACCEPTED REVIEWER**, SHA `9e93767f92d25767120edbab242d59944c97e5a3`, `02-lifecycle.md`, `02-review.md`. C02-R1–R3 CLOSED. (Изменено в 05: additive `destinationUrl` в `navigate()`, перепроверен в 05.)
- 01: **ACCEPTED REVIEWER**, SHA `8e450860fc6e94ea66f54b78e3c5667c1622d962`, `01-core.md`, `01-review.md`.
- 00: **ACCEPTED** после R1–R9 и решений 01/02. `00-runtime.md`, `00-review.md`, `01-visible-gpu.md`; runbook: `spikes/omp-browser-search/runbook.md`.

## Реализация 05

- `src/reader.js`: `createReaderAdapter({emptyWaitMs?})` → `{open(ctx), resume(ctx)}`; closure-free `extractReaderDocument` (кандидаты `article → main → [role=main] → [role=article] → [itemprop=articleBody] → body`; инлайн-разметка в одном абзаце через рендеренный `innerText`; script/style/form/iframe никогда в тексте; nav/header/footer/aside всегда исключены; скрытые поддерева — `aria-hidden`/`checkVisibility()===false` — пропущены; лимиты 24000/500 абзацев/8000 cp); host-`classifyReaderDocument`: нет body → `extraction_error`, не-HTML → `unsupported_content`, challenge → `needs_user_action`/`source_challenge`, consent → `needs_user_action`/`source_consent`, paywall (маркер/фраза в первых 1000 cp) → `access_required` без обхода, 401 → `access_required`, 403/429 → `blocked`, порог статьи (≥2 абзаца и ≥300 cp) → `ok`, login-форма при тонкой странице → `access_required`, прочие 4xx и иначе → `empty`.
- До навигации: URL с неподдерживаемым расширением → `unsupported_content` без открытия; после загрузки — contentType-gate. Тонкий контент 2xx/304/null — перечитывание 250 мс до `emptyWaitMs` (default 5000 мс); 4xx/login-стены терминальны сразу.
- Probe unresolved `/goto`: слот `read:probe` на хостах движка (Google: `google.com`/`www.google.com`/`consent.google.com`; DDG: `duckduckgo.com`/`www.duckduckgo.com`); относительный href от base движка; абсолютный href вне хостов движки — без навигации; blocked redirect → назначение из `destinationUrl` (new, `src/browser.js`) → `assessUrl` + проверка хоста; неразрешимо → `navigation_error` с `requestedUrl: null`.
- Pause/resume: reader не кликает challenge/consent; пауза сохраняет вкладку (до `manualWaitSeconds`); `resume` — пере-оценка экстрактора без reload/submit/навигации, повторная проверка allowlist (www/apex-пара; `chrome-error:` допустим), пере-классификация; challenge остался — та же пауза. Allowlist вкладки — верифицированный хост + www/apex-пара.
- Facade: два additive изменения (прокидка `error` адаптера в `normalizeReaderOutcome`; `context.adapterError ?? outcome.error` в non-ok `completeReaderOutcome`) — provenance ошибок чтения. Бюджеты/схема не изменены; `config.json` (`both`) не тронут.
- `testing/live-reader.js`: `readerFacade` (both + reader, production-конфиг-источник `both`), `runReaderFixtures` (11 кейсов на `https://fixture.test/<case>`), `runReaderRedirectChecks` (302 → allowed_domains-blocked: `destinationUrl`; self-redirect → конечный исход), `runReaderLive` (один живой поиск + чтения; при паузе возвращает `api`).
- Общие изменения: `bootstrap.js` (регистрация reader, новый note), `src/version.js` (`05.0`), `references/interface.md` (раздел «Reader (этап 05)», значения `extractionMethod`, исправлены строки про `adapter_unavailable`).

## Загрузка и проверка

- OMP JS Eval, `reset:true`: `%load <repo>/browser-search/bootstrap.js` → `{"ok":true,"lib":"05.0","schemaVersion":1,"capabilities":["core","browser"],"note":"DuckDuckGo, Google and reader installed"}`; своих вкладок 0.
- API: `search`, `read` (включая cursor), `resume` (паузы поиска и чтения), `close`. Подробности: `browser-search/references/interface.md`.
- Unit из workspace: `node --test --test-isolation=none browser-search/test/*.test.js` → 103/103 PASS.
- Fixtures в свежем OMP Eval: `const m = await import(".../browser-search/testing/live-reader.js"); await m.runReaderFixtures({browser}); await m.runReaderRedirectChecks({browser});` — реальных поисковых запросов не делает.
- Live: `await m.runReaderLive({browser, query, limitPerEngine})` — ровно один поиск на контракт; при `needs_user_action` возвращает `api` для явного resume (никаких автоповторов).

## Среда и ограничения

- OMP 18.22.0; локальная модель runtime-проверок `llama.cpp/Qwen3.8-27B-UD-Q5`; JS Eval — bundled Bun 1.4.4, managed Chrome for Testing 150.0.7871.24, Ubuntu/графический дисплей; unit — системный Node v24.13.0.
- Только browser OMP; никакого HTTP-reader/search fallback, внешнего Puppeteer/Playwright или Relay. Глобальные настройки, модель/llama.cpp и чужие профили не менялись.
- Факт 04 (без изменений): OMP 18.22.0 не подаёт через `tab.route` главный документ `www.google.com/search?q=<непустой>` (anti-spoofing guard); apex `google.com/search?q=…` и `fixture.test` — routable.
- CAPTCHA-политика не менялась: без обхода и автоповторов, ручная пауза + явное продолжение. В live-прогоне 05 ни consent, ни CAPTCHA не появлялись.
- Live-неподтверждённое 05 (покрыто unit/browser-level fixtures): probe-путь unresolved `/goto` (в прогоне неразрешённых не было — Google `markup_changed`), live consent/paywall-пауза в чтении. DNS-rebinding разрешённого hostname не покрывается (DECISION_02). Полный prompt-injection-щит — этап 07.
