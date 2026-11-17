# STATE — OMP browser-search

Обновлено: 2026-11-18. Выполнен только назначенный CONTRACT_03; контракт 04 не начат.

## Текущий результат

- 03: **ACCEPTED REVIEWER** по коммиту `8d5f758aa0ea194d07cf2a654ec49d4269f286a2` (2026-11-18). Отчёт: `implementation_reports/03-duckduckgo.md`; ревью: `implementation_reports/03-review.md`. Блокирующих замечаний нет.
- Два обычных live-запроса OMP/Chromium/Qwen успешны: RU extracted 10 / returned 3, EN 9 / 3, пригодные direct URL и source provenance; статьи не открывались; итог `browser.tabs()=[]`.
- Минимальные HTML-fixtures проходят в реальном Chromium через `tab.route`: organic/empty/unknown/consent/challenge и bounded timeout. Это локальные страницы, не live DDG/CAPTCHA.
- Unit: **65/65 PASS**, включая 59 прежних и 6 DDG, независимо повторены REVIEWER. Дополнительно проверены both/dedup, changed host/path/query, challenge resume/replay, decoder и сохранение чужой вкладки. Live/Chromium-свидетельства IMPLEMENTER изучены; независимый live-повтор REVIEWER — NOT_RUN. Свидетельства: `implementation_reports/evidence/03-live.json`, `03-fixtures.json`, `03-tests.txt`.
- Следующий шаг: назначить IMPLEMENTER `CONTRACT_04_GOOGLE.md`. Контракт 04 автоматически не начат.

## Принятые зависимости

- 02: **ACCEPTED REVIEWER**, SHA `9e93767f92d25767120edbab242d59944c97e5a3`, `02-review.md`. C02-R1–R3 CLOSED. Независимые 59/59 тестов, loaded main 200/304/403/404/429/500/503 с blocked iframe, pause/resume/replay и настоящий blocked redirect. Live-свидетельства IMPLEMENTER изучены; независимый live-повтор REVIEWER — NOT_RUN.
- Реализация/свидетельства 02: `02-lifecycle.md`, `src/browser.js`, `src/lifecycle.js`, `src/detectors.js`; `testing/live-{adapter,manual,b04}.js`. Busy-lock, pending cleanup, failed replacement и non-2xx main document исправлены и проверены.
- 01: **ACCEPTED REVIEWER**, SHA `8e450860fc6e94ea66f54b78e3c5667c1622d962`, `01-review.md`, `01-core.md`. C01-R1–R4 CLOSED, 34/34 теста: schema/config/input, budgets, registry, URL policy, merge/provenance, bounded envelope.
- 00: **ACCEPTED** после R1–R9 и решений 01/02. `00-runtime.md`, `00-review.md`, `01-visible-gpu.md`; полный runtime runbook: `spikes/omp-browser-search/runbook.md`.
- Исторический S04 live show/hide — FAIL; новое согласованное headed workflow — PASS. R7 fresh bootstrap вне cwd — PASS. GPU — UNAVAILABLE в managed; фактически аппаратный. Эти результаты не переисследовались в 03.

## Реализация 03

- `src/duckduckgo.js`: `createDuckDuckGoAdapter() -> {engine,search(ctx),resume(ctx)}`; единственный интерфейс `https://duckduckgo.com/?q=…`, query через URLSearchParams; allowlist `["duckduckgo.com"]`.
- Live-селекторы: `article[data-testid="result"]`, `h2 a[data-testid="result-title-a"]`, snippet внутри карточки `[data-result="snippet"]`. `a.result__a` сейчас related searches, а не органика (уточнение наблюдения 00).
- Парсер один для live и fixtures; реклама/меню/sitelinks исключены. ≤64 извлечённых карточек; limit 1–10 применяет адаптер, provenance/merge — ядро.
- `src/duckduckgo-url.js`: direct URL policy; только HTTPS DDG `/l/?uddg=…` декодируется один раз. Opaque/unsafe → unresolved + diagnosticHref ≤500; источники не посещаются.
- Consent/challenge → общий pending lifecycle; автокликов/автоповторов нет. Resume только читает свою страницу, повторно не отправляет query/форму; терминальный исход закрывает свой slot.
- Navigation ≤30 s, DOM wait/read ≤10 s, всё ограничено stage deadline. Бюджеты/схема не изменены; facade сохраняет bounded extractedCount адаптера до limit/merge.
- `testing/live-duckduckgo.js`: `ddgFacade`, `checkObservedRu`, `runDdgFixtures`; `runDdgLive` — сборка воспроизводимого нового двухзапросного прогона, поверх уже выполненных live-запросов не запускалась.

## Загрузка и проверка

- OMP JS Eval, `reset:true`: `%load <repo>/browser-search/bootstrap.js` → `globalThis.__ompBrowserSearch`, libVersion `03.0`, schemaVersion 1, capabilities `["core","browser"]`; свежая загрузка подтверждена.
- Bootstrap регистрирует DDG. Поставляемый `config.json` по-прежнему `{"engineMode":"both"}`; успешный DDG + отсутствующий Google дают `partial`/`not_attempted`. Google и reader отсутствуют; полный skill не собирался.
- API: `search({query,taskId?,limitPerEngine?})`, `read({taskId,sourceId,cursor?})`, `resume({taskId,operationId})`, `close({taskId})`. Подробности: `browser-search/references/interface.md`. Resume — только после явного сообщения пользователя.
- Unit из workspace: `node --test --test-isolation=none browser-search/test/*.test.js` → 65/65 PASS.
- Fixtures в свежем OMP Eval: import `file://<repo>/browser-search/testing/live-duckduckgo.js`; `await module.runDdgFixtures({browser})`. Реальных поисковых запросов этот сценарий не делает.
- Точный способ RU-наблюдения и reuse своей вкладки, EN production-навигация, bootstrap и результаты — в отчёте 03. Блокеров обязательных D00–D05 нет.

## Среда и ограничения

- OMP 18.22.0; локальная модель runtime-проверок `llama.cpp/Qwen3.8-27B-UD-Q5`; JS Eval — bundled Bun, managed Chromium. Версии предшествующего принятого этапа: Bun 1.4.4, Chrome for Testing 150.0.7871.24, Ubuntu/графический дисплей.
- Только browser OMP; никакого HTTP-reader/search fallback, внешнего Puppeteer/Playwright или Relay. Глобальные настройки, модель/llama.cpp и чужие профили не менялись.
- Решение 01: разрешён headed с начала задачи; GPU-отключение managed UNAVAILABLE (`argv` только spawned, hardware effective). Не закрывать чужие вкладки/shared процесс.
- Решение 02: host allowlist движка → проверка источника → отдельная вкладка источника. Allowlist не sandbox: DNS rebinding, подресурсы разрешённых хостов и popup без opener ownership полностью не изолированы. TTL проверяется при операциях.
- Empty/consent/challenge/decoder проверены fixtures; реальная пустая выдача, CAPTCHA и live wrapper-resolution — NOT_RUN (не обязательные live-сценарии 03). `.no-results` + явный empty-текст не заявляется как наблюдение текущей live-пустой выдачи.
- URL policy 2048 code points сохранена; длинный percent-encoded query может быть отклонён даже при валидной длине входа. Ошибка не запускает fallback.
- Google opaque goto и reader-policy передаются этапам 04/05 по прежним свидетельствам; никакой их реализации в 03 нет.
