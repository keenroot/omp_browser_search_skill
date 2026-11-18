# Отчёт CONTRACT_04_GOOGLE

Статус: **PASS IMPLEMENTER** (ожидает независимого REVIEWER).
Дата: 2026-11-18 (Europe/Moscow).
Среда: `omp/18.22.0`; штатный JS Eval OMP, managed Chromium 150.0.7871.24 (`headed:true` для live-поиска, `headed:false` для fixture-прогона). Модель runtime-проверок: `llama.cpp/Qwen3.8-27B-UD-Q5`, без изменения модели/настроек OMP, llama.cpp и чужих профилей. Runtime Eval: Bun 1.4.4; unit-тесты — системный Node v24.13.0. После всех проверок: lib 04.0, своих вкладок 0.

## Результат

Реализован и подключён ко второму слоту bootstrap Google-адаптер с тем же внутренним контрактом, что и DDG. Один обычный live-поиск «Python documentation» (RU-регион) через production-путь `facade → adapter → browser` дал `ok`: 5 органических карточек извлечено, 3 возвращено, все href — непрозрачные `/goto?url=CAES…`, ни один не декодирован и не подставлен в `url`. Тот же closure-free DOM-парсер и классификатор проверены в реальном Chromium на шести обезличенных fixtures (organic/empty/unknown/consent/consent-accept-only/challenge); decoder, лимиты, ранги, provenance и lifecycle совместимы с DDG (74/74 unit-тестов, включая все 65 прежних core/facade/DDG).

Зависимость проверена до работы: контракт 03 имеет PASS IMPLEMENTER и **ACCEPTED REVIEWER** по `8d5f758`; отчёты 00 (S06/S07.3), 02, 03, AGENTS, README/COMMON/INTERFACES и REPORT_TEMPLATE прочитаны. DDG-код не изменялся; общие файлы (`bootstrap.js`, `src/version.js`, `references/interface.md`) изменены на регистрацию/версию/документацию, все прежние DDG-проверки повторены зелёными.

## Изменённые файлы

- `browser-search/src/google.js` — `googleSearchUrl`, `GOOGLE_REJECT_ALL_LABELS`, `findRejectAllLabel`, `clickConsentReject` (фиксированная в-страничная программа, одна кликабельная цель), `extractGoogleDocument` (closure-free DOM-программа: строки `#rso tr`, h3 с `a[href]`, структурный snippet, исключение рекламы, признаки challenge/consent, ограниченные тексты), `classifyGoogleDocument` (challenge > consent > ok > empty > markup_changed), `createGoogleAdapter()` (slot `search:google`, allowlist `["google.com","www.google.com","consent.google.com"]`, ограниченные ожидания, consent reject-all один раз, pause/resume без повторного submit).
- `browser-search/src/google-url.js` — `resolveGoogleHref`: `/goto?url=…` никогда не декодируется (unresolved), документированная обёртка `/url?q=…` — один decode + `assessUrl` + отклонение google.com-назначений (decoded), прямые внешние HTTP(S) — direct, прочее — unresolved с `diagnosticHref` ≤500.
- `browser-search/bootstrap.js` — регистрация `createGoogleAdapter()` вторым; note «DuckDuckGo and Google installed; reader is not installed». Поставляемый `config.json` (`both`) не тронут.
- `browser-search/src/version.js` — `LIB_VERSION` `03.0` → `04.0`; лимиты не менялись.
- `browser-search/test/google.test.js` — 9 поведенческих тестов (G00/G01/G02/G03/G04/G05, включая both-режим DDG→Google); `browser-search/test/fixtures/google/*.html` — шесть обезличенных fixtures по live-наблюдаемой вёрстке 2026-11-18 (токены `/goto` синтетические).
- `browser-search/testing/live-google.js` — `googleFacade`, `runGoogleFixtures` (production DOM-программы на fixture HTML в Chromium), `runGoogleLive` (ровно один живой запрос, при паузе возвращает `api` для явного resume).
- `browser-search/references/interface.md` — раздел «Google (этап 04)», заголовок/загрузка/примеры обновлены под 04.
- Этот отчёт, `implementation_reports/STATE.md`, `implementation_reports/evidence/04-{live,fixtures}.json`, `04-tests.txt`.

## Проверки

Unit-команда из корня workspace:

```sh
node --test --test-isolation=none browser-search/test/*.test.js
```

Итог: **74 tests, 74 pass, 0 fail**, включая все 65 прежних (core/facade/DDG) и 9 Google-тестов. Лог: `<repo>/implementation_reports/evidence/04-tests.txt`. `git diff --check` чист.

| ID из контракта | Команда/действие | Фактический результат | PASS/FAIL/NOT_RUN |
|---|---|---|---|
| G00 | Свежий OMP JS Eval: `runGoogleLive({browser})` через `googleFacade` + `createBrowserAdapter` (headed, engineMode google) с одним запросом | `status: ok` за 2281 ms; engine `ok`, extracted 5 / returned 3; 3 результата с `sourceId` и occurrences rank 1–3; все `urlStatus: unresolved` (`/goto?url=CAES…`), `url: null`; вкладки освобождены, `browser.tabs() → []`; ручного участия не потребовалось | PASS |
| G01 | `runGoogleFixtures` в Chromium (production `extractGoogleDocument` + `clickConsentReject`) + unit: точность/уникальность метки | Consent fixture: страница согласия **не выдаётся за SERP** (0 результатов, `needs_user_action`, `explicit_consent_widget`); однозначный «Reject all» (`found:1, clicked:true`) один клик; после клика та же вкладка классифицируется `ok` с 1 SERP-результатом; «Accept all» не нажимался. Accept-only fixture: метки нет, клик не предпринимался, ручная пауза. Unit: двойная/частичная/отсутствующая метка не кликаются | PASS |
| G02 | Unit `resolveGoogleHref`: 17 unresolved-случаев (известная/неизвестная обёртка, пустой/двойной `url`, encoded, malformed, `javascript:`/`data:`/`file:`/http/credentials, цикл `/url?q=` в google.com, >2048, не-строка) + direct + decoded | Все 17 случаев → `url: null`, `urlStatus: "unresolved"`, `diagnosticHref` ≤500 (включая цикл `/url?q=https://www.google.com/url?q=…` и `javascript:`); `https://example.org/one?q=1#part` → direct с query и fragment; `/url?q=https%3A%2F%2Fexample.net%2Ftwo%3Fx%3D1%23f` → `decoded` `https://example.net/two?x=1#f` | PASS |
| G03 | Unit: unresolved href не становится URL статьи; direct не объявлен посещённым; search не навигирует на источники | `url: null` + `diagnosticHref` для `/goto`; `navigation_confirmed` в результатах поиска отсутствует; ровно 1 goto (страница движка), источников не открыто | PASS |
| G04 | `runGoogleFixtures` в Chromium: empty/unknown/challenge + unit-классификация и bounded wait | Три разных исхода: empty fixture → `empty`; unknown DOM → `markup_changed`; challenge → `needs_user_action` (`explicit_challenge_widget`, инструкция на ручное действие). Unit: empty-маркер (валидный SERP + `#rso` + 0 строк) позитивный; строки без `h3 a[href]` → `markup_changed`, не empty; stage budget короче окна ожидания → `timeout` с cleanup (совпадает со скелетом DDG); live-пустая выдача наблюдалась диагностически (2 запроса, см. ниже) | PASS |
| G05 | Unit: лимиты/ранги/provenance/lifecycle + both-режим; live: лимит 3 из 5 | Limit 2 из 3 в fixture-прогоне и live returned 3 из 5; ranks 1–3; `sourceId` `s_` + 16 hex, occurrences с engine/rank; пауза challenge сохраняет ровно одну вкладку, resume перечитывает тот же документ без повторного goto (`goto===1`), close освобождает; both-режим: фиксированный порядок DDG→Google, общий URL схлопывается в одну запись с двумя occurrences (title от первого движка), 2 goto (по одному на движок); live limit 3 соблюдён | PASS |

Live-свидетельства: `<repo>/implementation_reports/evidence/04-live.json`. Fixture-свидетельства в реальном Chromium (**не live Google**): `<repo>/implementation_reports/evidence/04-fixtures.json`. В JSON нет cookies, DOM, challenge-токенов, полных `/goto`-токенов (только префикс+длина) и секретов; запрос опубликован только как fingerprint.

Live-поиск был искусственной технической проверкой: один запрос о документации Python (fingerprint: len 20, сумма code points 2076; текст не публикуется). Наблюдаемый интерфейс: `https://www.google.com/search?q=…` (финальный URL мог нести `&sei=<token>` — наблюдали в том же прогоне-наблюдении того же дня). Наблюдения live 2026-11-18: органика — строки таблицы `#rso tr` (`h3[role=heading] > a[href]`), все органические href — относительные `/goto?url=<CAES… токен, ~220–230 символов>` без plaintext-назначения на странице; AI-ответ и related/suggestion-блоки — div-цепочки вне строк таблицы со своими `/goto`-якорями; прямых внешних ссылок внутри `#rso` нет; рекламы на этот запрос не было. Пустая выдача (2 диагностических запроса-пробы с бессмысленными строками): валидный SERP с `#rso` и **нулём органических строк** — только AI/suggestion-блоки, классического «не найдено ни одного документа» в вёрстке 2026 нет; это и зафиксирован empty-маркер.

Первый live-попытка контракта (до смены IP) на VPN-адресе закончилась CAPTCHA: `https://www.google.com/sorry/index?continue=…` («unusual traffic», `form#captcha-form`, reCAPTCHA) — обработан как lifecycle-пауза, обхода и автоповторов не было. Пользователь изменил страну/IP (явная причина, по его указанию); повторная диагностика и production-поиск прошли без CAPTCHA и consent. Ручного участия в самой production-операции не потребовалось; участие пользователя ограничено сменой IP до прогона.

Важный платформенный факт для fixture-прогона: **OMP 18.22.0 намеренно не подаёт через `tab.route` главный документ `https://www.google.com/search?q=<непустой>`** (anti-SERP-spoofing guard): регистрация принимается и видна в `tab.routes()`, но документ не фулфиллится; CDP Fetch-сессии (вторичная и дефолтная) этот document-request не видят. Граница зафиксирована экспериментально: `google.com/search?q=a` (без www), `www.google.com/search?x=1`, `www.google.com/search?q=` (пустой), `www.google.com/search2?q=a` — routуются; `www.google.com/search?q=a` и `?q=a&hl=ru` — нет. Из-за этого Google-фикстуры исполняются browser-level: production DOM-программы и классификатор работают на fixture HTML в Chromium; адаптер-level навигация, проверка URL и bounded wait покрыты unit-тестами и live-прогоном. Это отличие от механики DDG-фикстур (там `tab.route` работает) указано в `interface.md` и в `04-fixtures.json`.

Свежая загрузка подтверждена отдельно:

```text
eval language:"js", reset:true
%load <repo>/browser-search/bootstrap.js
-> {"ok":true,"lib":"04.0","schemaVersion":1,
    "capabilities":["core","browser"],
    "note":"DuckDuckGo and Google installed; reader is not installed"}
```

## Решения и ограничения

- **Органика = строки `#rso tr` с `h3 a[href]`** (live-наблюдение 2026-11-18). Классы хешированные/ротирующиеся, поэтому селекторы опираются на структуру (таблица/заголовок), а AI-ответ, related/suggestion, карусели и карты исключены критерием «не строка таблицы». При смене вёрстки честный исход — `markup_changed`.
- **Empty-маркер**: валидный SERP + `#rso` + 0 органических строк после ограниченного ожидания ≤10 s (live-наблюдение: в вёрстке 2026 нет классического empty-текста). Строки без ссылки — `markup_changed`, не empty.
- **`/goto` никогда не декодируется** (контракт: «не считать любой параметр url достоверным адресом»); назначение — только навигацией в reader (контракт 05). **`/url?q=…`** — документированная классическая обёртка: подтверждена fixture, **не наблюдалась live** в текущей вёрстке (в live-выдаче только `/goto`); в отчёте и interface.md помечена как «documented form, fixture-verified».
- **Consent**: автодействие — ровно один клик однозначно найденного «отклонить всё» (ровный trimmed текст, ровно одно вхождение; `["Alle ablehnen","Reject all"]` — DE наблюдалось в 00, EN документирован); «Accept all» никогда. **Live-consent в RU-прогоне не появлялось → NOT_RUN live, fixture-верифицировано.**
- **Challenge → lifecycle, не терминальный `blocked`** (пункт 6 контракта): `/sorry`-путь или «unusual traffic»/виджет → `needs_user_action` с причиной; resume перечитывает страницу без повторного submit.
- **Адаптер-level fixture-прогон невозможен на OMP 18.22.0** из-за anti-spoofing guard (см. Проверки) — зафиксировано как платформенное ограничение с доказательством; наблюдаемые поведения G01/G04 подтверждены browser-level в реальном Chromium, остальное — unit + live.
- **Реклама** исключается явными маркерами (листья `Реклама`/`Ad`/`Sponsored`/`Anzeige`/`Annonce`, `[data-text-ad="true"]`, `aria-hidden`): live-рекламы на этот запрос не наблюдалось, проверка marker-based.
- **DDG не изменялся**; общие изменения — регистрация в bootstrap, версия `04.0`, docs. Все 65 прежних тестов повторены зелёными (74/74). Лимиты/бюджеты/схема envelope не менялись.
- Hypothesis (не подтверждено live): `consent.google.com`-redirect возможен в других регионах; адаптер обрабатывает и страницу согласия на search-URL, и origin `consent.google.com`, оба пути fixture-покрыты.

Блокеров нет. Минимальный воспроизводимый сценарий guard'а OMP: `tab.route("https://www.google.com/search?q=a", {body})` → `tab.routes()` показывает регистрацию → `goto` той же URL загружает реальный Google.

## Передача следующему этапу

Читать этот отчёт, `src/google.js`, `src/google-url.js`, `testing/live-google.js`, разделы DuckDuckGo/Google в `references/interface.md` и актуальный STATE. Доступны search (google/duckduckgo/both), общий `resume`/`close`; reader отсутствует (`adapter_unavailable`) — его реализует контракт 05; ему передаются ограниченные данные исходной ссылки (`url`/`diagnosticHref`/`urlStatus`), неразрешённые `/goto`-ссылки разрешаются только навигацией на стороне read. Пользователю действие потребуется только при фактической ручной паузе (consent без reject-all/CAPTCHA) — в видимом окне, затем явный `resume`. STATE обновлён; контракт 05 не начат, требуется независимое ревью 04 и отдельное назначение следующего этапа.
