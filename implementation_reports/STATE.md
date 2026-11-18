# STATE — OMP browser-search

Обновлено: 2026-11-18. C04-R1–R4 исправлены IMPLEMENTER; ожидается повторное независимое ревью 04. Контракт 05 не начат.

## Текущий результат

- 04: **PASS IMPLEMENTER (после C04-R1–R4)**, ожидает повторного ревью. Ревью №1 — CHANGES_REQUIRED по `7645cbe4b3929baee9be7456eb111e4fac8e4e86`, `implementation_reports/04-review.md`. Все четыре замечания исправлены и закрыты регрессиями (раздел «Ревью» в отчёте 04): R1 — page-binding до автоклика + in-page re-verify + ровно одна цель + не более одного автоклика на операцию (`pendingState.consentClicked`, resume перечитывает); R2 — empty только по положительному маркеру, `rowsTotal>0` без карточек и пустой/недогруженный контейнер → `markup_changed`; R3 — текстовая challenge-эвристика только вне SERP/consent; R4 — консервативная проверка внутренних хостов (включая trailing-dot) к href и назначению, decode только на подтверждённых хостах.
- Live-поиск G00 (production-путь, `ok`, extracted 5 / returned 3, все `/goto` unresolved) свидетельствован **до** исправлений; повтор не делался (ровно один обычный production-поиск на контракт; по ревью достаточно fixtures/инъекций; наблюдаемый live-путь исправлениями не меняется). Независимый live-прогон — NOT_RUN.
- Google-фикстуры: **12 кейсов** (organic/empty/unknown/rso-changed/rso-underloaded/organic-access-denied/consent/consent-accept-only/consent-ambiguous/consent-no-marker/consent-wrongpage/challenge) исполнены в реальном Chromium **browser-level** после исправлений; consent-фикстуры — на `consent.google.com/fixture/…` (ожидаемый consent-хост, где in-page page-binding срабатывает), негатив wrongpage — тот же body на неприменимом пути www.google.com. Адаптер-level fixture-прогон на production-URL невозможен: OMP 18.22.0 anti-spoofing guard (регистрация в `tab.routes()`, документ не подаётся; CDP Fetch document-request не видит) — зафиксировано в отчёте и `04-fixtures.json`.
- Unit: **79/79 PASS** (65 прежних core/facade/DDG + 14 Google, включая 5 регрессий C04-R1 и расширенные G02/G04). Лог: `implementation_reports/evidence/04-tests.txt`.
- Sвидетельства: `implementation_reports/evidence/04-live.json` (live, fingerprint-редакция), `04-fixtures.json` (Chromium-fixture после исправлений, не live Google), `04-tests.txt`. Запросы/токены не публикуются (fingerprint и префикс+длина).
- Следующий шаг — повторное независимое ревью 04 (закрытие C04-R1–R4), затем назначение CONTRACT_05. Контракт 05 зависит от принятия 04.

## Принятые зависимости

- 03: **ACCEPTED REVIEWER** по коммиту `8d5f758aa0ea194d07cf2a654ec49d4269f286a2` (2026-11-18). Отчёт: `implementation_reports/03-duckduckgo.md`; ревью: `implementation_reports/03-review.md`. Блокирующих замечаний нет.
- 02: **ACCEPTED REVIEWER**, SHA `9e93767f92d25767120edbab242d59944c97e5a3`, `02-review.md`. C02-R1–R3 CLOSED.
- 01: **ACCEPTED REVIEWER**, SHA `8e450860fc6e94ea66f54b78e3c5667c1622d962`, `01-review.md`, `01-core.md`. C01-R1–R4 CLOSED.
- 00: **ACCEPTED** после R1–R9 и решений 01/02. `00-runtime.md`, `00-review.md`, `01-visible-gpu.md`; runbook: `spikes/omp-browser-search/runbook.md`.

## Реализация 04

- `src/google.js`: `createGoogleAdapter()` → `{engine:"google",search(ctx),resume(ctx)}`; единственный интерфейс `https://www.google.com/search?q=…`, query через URLSearchParams; allowlist `["google.com","www.google.com","consent.google.com"]`; slot `search:google`.
- Live-селекторы 2026-11-18: органика — строки таблицы `#rso tr`, карточка `h3[role=heading] > a[href]`, snippet — первый следующий sibling h3 с текстом без ссылок. AI-ответ, related/suggestion, карусели, карты — div-цепочки вне строк таблицы, не собираются. Классы хешированные; при смене вёрстки — `markup_changed`.
- Empty-маркер (C04-R2): только положительный задокументированный признак — классическая формулировка «не найдено документов» (EN/RU/DE/FR/ES/IT) при нуле карточек. Живые пробы 2026-11-18 (RU+EN): в вёрстке 2026 классического текста нет (`#rso` с 0 строк, только AI-блок) → реальный empty в этой вёрстке честно → `markup_changed`. Строки без распознанных карточек (`rowsTotal>0`) и пустой/недогруженный контейнер — всегда `markup_changed`.
- `src/google-url.js` (C04-R4): `/goto?url=<CAES… токен>` никогда не декодируется (unresolved, diagnosticHref ≤500); `isInternalGoogleHost` (`google.com`/`*.google.com`, включая trailing-dot `www.google.com.`) применяется к href и декодированному назначению — любая URL на внутреннем хосте (неизвестные обёртки включено) → unresolved, никогда не direct; decode `/url?q=…` (один decode + assessUrl) — только на подтверждённых `google.com`/`www.google.com`, внутреннее назначение отклоняется (decoded); прямые внешние HTTP(S) — direct (query/fragment сохраняются).
- Consent (C04-R1): страница согласия не выдаётся за SERP (consent-хост — экран согласия, пока не рендерит SERP); автоклик — только при (1) ожидаемой странице операции (search-URL с точным `q` или consent-хост), (2) ровно одной распознанной цели во всём наборе кнопок (два разных ярлыка или повтор — неоднозначно), (3) in-page re-verify в момент действия (страница, consent-структура, одна цель; closure-free, без аргументов); «Accept all» никогда; не более одного автоклика на операцию (`pendingState.consentClicked`), resume после автоклика — перечитывание. Live-consent в RU-прогоне NOT_RUN → fixture (все негативные ветки включено).
- Challenge (C04-R3): `/sorry`-путь и структурные признаки экрана проверки авторитетны везде; текстовая эвристика («unusual traffic» и т.п.) — только вне SERP и вне consent-страницы (органика с такой фразой не даёт паузы); resume перечитывает страницу без повторного submit.
- Navigation ≤30 s, DOM wait/read ≤10 s (интервал 250 ms), всё ограничено stage deadline; терминальные исходы закрывают slot, пауза сохраняет вкладку. Бюджеты/схема не изменены.
- `testing/live-google.js`: `googleFacade`, `runGoogleFixtures` (browser-level), `runGoogleLive` (ровно один живой запрос, без автоповторов; при паузе возвращает `api` для явного resume).
- Общие изменения: `bootstrap.js` (регистрация Google вторым, новый note), `src/version.js` (`LIB_VERSION 04.0`), `references/interface.md` (раздел Google, заголовок/примеры). Поставляемый `config.json` (`both`) не тронут; DDG-код не изменялся.

## Загрузка и проверка

- OMP JS Eval, `reset:true`: `%load <repo>/browser-search/bootstrap.js` → `{"ok":true,"lib":"04.0","schemaVersion":1,"capabilities":["core","browser"],"note":"DuckDuckGo and Google installed; reader is not installed"}`; своих вкладок 0.
- Bootstrap регистрирует DDG и Google. `config.json` по-прежнему `{"engineMode":"both"}`; успешные оба → `ok`, успех одного → `partial`. Reader отсутствует (`adapter_unavailable`) — контракт 05.
- API: `search({query,taskId?,limitPerEngine?})`, `read({taskId,sourceId,cursor?})`, `resume({taskId,operationId})`, `close({taskId})`. Подробности: `browser-search/references/interface.md` (разделы DuckDuckGo/Google). Resume — только после явного сообщения пользователя.
- Unit из workspace: `node --test --test-isolation=none browser-search/test/*.test.js` → 79/79 PASS.
- Fixtures в свежем OMP Eval: import `file://<repo>/browser-search/testing/live-google.js`; `await module.runGoogleFixtures({browser})`. Реальных поисковых запросов этот сценарий не делает (fixture HTML на routable fixture-URL).
- Точный production-прогон, наблюдения `/goto` и empty-выдачи, guard OMP и результаты — в отчёте 04. Блокеров обязательных G00–G05 нет.

## Среда и ограничения

- OMP 18.22.0; локальная модель runtime-проверок `llama.cpp/Qwen3.8-27B-UD-Q5`; JS Eval — bundled Bun 1.4.4, managed Chrome for Testing 150.0.7871.24, Ubuntu/графический дисплей; unit — системный Node v24.13.0.
- Только browser OMP; никакого HTTP-reader/search fallback, внешнего Puppeteer/Playwright или Relay. Глобальные настройки, модель/llama.cpp и чужие профили не менялись.
- Факт 04: OMP 18.22.0 не подаёт через `tab.route` главный документ `www.google.com/search?q=<непустой>` (anti-spoofing guard) — воспроизводимо; поэтому Google-фикстуры browser-level. DDG-фикстуры через `tab.route` продолжают работать (эндпоинт `duckduckgo.com/?q=…` не под guard).
- Платформенное ограничение: `page.route` в `tab.run` недоступен (объект Page обрезан), вторичные CDP Fetch-сессии document-request не видят — альтернативных способов fixture-поставки на production-URL не найдено.
- Google-специфичное live-неподтверждённое: live-consent (RU-прогон без consent), live-реклама (маркерное исключение), `/url?q=` в текущей вёрстке (documented form, fixture-verified). Частично закрыто наблюдением 00 (DE-consent, 302-разрешение `/goto` в request log).
- CAPTCHA-политика не менялась: без обхода и автоповторов, ручная пауза + явное продолжение; если завершить нельзя — BLOCKED. В 04 CAPTCHA в production-прогоне не появлялась (первая попытка на старом VPN-IP — `/sorry`, обработан как пауза; пользователь сменил страну/IP).
- Google opaque goto и reader-policy передаются этапу 05 по свидетельствам 00/04: неразрешённые ссылки имеют `url:null` + `diagnosticHref`, назначение — только навигацией на стороне read.
