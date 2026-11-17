# Отчёт CONTRACT_03_DUCKDUCKGO

Статус: **PASS IMPLEMENTER** (ожидает независимого REVIEWER).
Дата: 2026-11-18 (Europe/Moscow; live timestamps в свидетельствах — UTC 2026-11-17).
Среда: `omp --version` → `omp/18.22.0`; штатный JS Eval OMP, managed Chromium, `headed:true` для live-поиска, `headed:false` для локальных fixtures. Модель runtime-проверок: `llama.cpp/Qwen3.8-27B-UD-Q5`, без изменения модели/настроек. Финальная Eval-проверка: Bun 1.4.4 (`process.versions.node` в Bun: 26.3.0), lib 03.0, вкладок 0. Установленный Chromium 150.0.7871.24 — версия предшествующего принятого этапа 02; системный Node для unit-тестов — v24.13.0.

## Результат

Реализован и подключён к существующему bootstrap один поисковый адаптер DuckDuckGo. Два обычных live-запроса RU/EN дали органические HTTP(S) ссылки, source provenance и snippets; поиск не открывал найденные статьи. Тот же DOM-парсер проверен на минимальных HTML-fixtures в Chromium; consent/challenge передаются общему lifecycle без кликов и повторного submit. Google, reader и полный skill не реализовывались.

Зависимость проверена до работы: контракт 02 имеет PASS IMPLEMENTER и **ACCEPTED REVIEWER** по `9e93767f92d25767120edbab242d59944c97e5a3`; C02-R1–R3 закрыты. Прочитаны AGENTS, README/COMMON/INTERFACES, текущий контракт, REPORT_TEMPLATE, `references/interface.md`, отчёт/ревью 02, наблюдения DDG в `00-runtime.md` (S06, итоговые замечания), решения 01/02. Исходный план адресно не понадобился: неоднозначность разрешена новым наблюдением DOM. Уже имевшиеся изменения `02-review.md` сохранены без правок исполнителя.

## Изменённые файлы

- `browser-search/src/duckduckgo.js` — построение URL, фиксированный DOM-парсер, состояния, ограниченные ожидания, search/resume и cleanup своего slot.
- `browser-search/src/duckduckgo-url.js` — проверка прямых URL и ограниченный decoder `/l/?uddg=…`, честные unresolved.
- `browser-search/bootstrap.js`, `src/version.js` — регистрация DDG, версия `03.0`; `config.json` остаётся `both`.
- `browser-search/src/facade.js` — сохранение bounded `extractedCount` адаптера до limit/merge. Ранее ядро заменяло его длиной уже ограниченного массива. Схема, бюджеты и порядок движков не изменены; все прежние проверки повторены.
- `browser-search/test/duckduckgo.test.js` — 6 поведенческих тестов; `test/fixtures/ddg/*.html` — органика/empty/unknown/consent/challenge.
- `browser-search/testing/live-duckduckgo.js` — воспроизводимые OMP-сценарии; `references/interface.md` — селекторы, loader, decoder и ограничения.
- Этот отчёт, `implementation_reports/STATE.md`, `implementation_reports/evidence/03-{live,fixtures}.json`, `03-tests.txt` — результаты и передача.

## Проверки

Unit-команда из корня workspace:

```sh
node --test --test-isolation=none browser-search/test/*.test.js
```

Итог: **65 tests, 65 pass, 0 fail**, включая 59 прежних и 6 DDG-тестов. Полный короткий лог: `<repo>/implementation_reports/evidence/03-tests.txt`. `git diff --check` и синтаксическая проверка новых JS-модулей проходят.

| ID из контракта | Команда/действие | Фактический результат | PASS/FAIL/NOT_RUN |
|---|---|---|---|
| D00 | OMP JS Eval/Qwen: RU-навигация → наблюдение DOM → `checkObservedRu({browser})`; затем `ddgFacade(browser).search` с EN-запросом | RU: `ok`, extracted 10 / returned 3; EN: `ok`, extracted 9 / returned 3. URL пригодны, `sourceId` и occurrences с ranks 1–3 присутствуют. После завершения `browser.tabs()` → `[]` | PASS |
| D01 | Production DOM extractor на `organic.html` через `runDdgFixtures`; Node limit/provenance/decoder; live limit 3 | Три карточки; реклама, settings, related links, sitelinks и menu исключены; первый/третий snippets не смешаны, второй отсутствует. Direct/decoded/unresolved различаются. Node limit 2 возвращает ровно 2 из 3; live не превышает 3 | PASS |
| D02 | `empty.html`, `unknown.html` в Chromium + unit-классификация | `.no-results` с явным empty-текстом → engine `empty`, envelope `ok`, 0 результатов; произвольный текст «No results…» вне маркера и неизвестный DOM → `markup_changed`, envelope `failed`. Malformed cards не превращаются в empty | PASS |
| D03 | Fixture query с кавычками, Unicode, `&?#` и строкой, похожей на JS; Node URL roundtrip; live RU и EN с кавычками | Query roundtrip true во всех HTML-fixtures; JS не исполняется; Unicode в title fixture сохранён. RU Unicode и EN кавычки не повредили live-поиск | PASS |
| D04 | Consent/challenge HTML через production parser и facade, без кликов | `needs_user_action`, причины `explicit_consent_widget`/`explicit_challenge_widget`; одна своя вкладка сохранена. Синтетический ранний resume возвращает ту же паузу, href/timeOrigin неизменны. Accept all не нажимается. Unit дополнительно проверяет challenge на engine-пути `/anomaly` без q и успешное продолжение | PASS |
| D05 | Chromium route с delay 5000 ms и stage budget 1500 ms; Node зависший evaluate, ошибка navigation, pause/resume | Live fixture: `timeout` за 229 ms, вкладка освобождена. Node unresolved evaluate завершается примерно за 1.1 s; navigation/error → cleanup; ровно одна попытка goto. Consent/challenge fixtures: completed goto=1 после resume, тот же документ; после close — своих вкладок нет | PASS |

Live-свидетельства: `<repo>/implementation_reports/evidence/03-live.json`. HTML-fixtures в реальном Chromium, **не live DDG**: `<repo>/implementation_reports/evidence/03-fixtures.json`. В JSON нет cookies, DOM, токенов challenge/рекламы или секретов.

Live-запросы были искусственными техническими проверками: RU о документации Python; EN о Python с заключённым в кавычки словом documentation. Наблюдаемый интерфейс: `https://duckduckgo.com/?q=…`, allowlist только `duckduckgo.com`. Примеры реально возвращённых адресов: RU `https://docs.python.org/ru/3/tutorial/index.html`, EN `https://docs.python.org/`, оба прогона также вернули `https://www.python.org/doc/`. Ручного участия, CAPTCHA и consent на этих двух поисках не было. Содержание сайтов считается недоверенным; названия версий Python в выдаче не проверялись и не являются утверждениями отчёта.

RU-запрос отправлен один раз диагностическим `browser.open` с `app:"chromium"`, `headed:true`, `persist:true`, timeout 30 s, `domcontentloaded`. Сначала подтверждены текущие карточки и snippet. Затем тестовый wrapper записал точный targetId **собственной** диагностической вкладки в task; production `openTab` переиспользовал её без второго запроса, DDG-адаптер и facade сформировали итог и закрыли вкладку. EN прошёл полный production `openTab → navigation → extraction → merge/provenance → cleanup`. Итого ровно два обычных live-запроса, автоматических повторов нет.

В предварительной диагностике были JS parse error до навигации и ошибочный Python `await read` локального файла; они исправлены и не засчитаны как успех. Первый fixture-прогон выявил отсутствие UTF-8 meta в тестовом HTML; fixture исправлен, повтор в свежем Eval подтвердил `Я 😀`. Повторный прогон не обращался к DDG: страницы поданы через `tab.route`. Фактические engine-результаты взяты из структурированных Eval views, поскольку текстовый вывод OMP сокращает длинные строки.

Свежая загрузка подтверждена отдельно:

```text
eval language:"js", reset:true, code:
%load <repo>/browser-search/bootstrap.js
→ {"ok":true,"lib":"03.0","schemaVersion":1,
   "capabilities":["core","browser"],
   "note":"DuckDuckGo installed; Google and reader are not installed"}
```

Повтор fixtures в свежем Eval:

```js
const f = await import("file://<repo>/browser-search/testing/live-duckduckgo.js");
await f.runDdgFixtures({ browser });
// organic ok, empty empty, unknown markup_changed,
// consent/challenge needs_user_action, timeout timeout; cleanup true
```

Для отдельного нового live-прогона предусмотрен `runDdgLive({browser})` в том же модуле (две навигации, без retry); он не запускался поверх уже выполненных двух запросов. При `needs_user_action` возвращается API для явного пользовательского продолжения. В текущем прогоне вызывались непосредственно `checkObservedRu` и `ddgFacade`, как описано выше.

## Решения и ограничения

- Live-селекторы: `article[data-testid="result"]`, `h2 a[data-testid="result-title-a"]`, `[data-result="snippet"]` внутри конкретной карточки. Старое наблюдение 00 про `a.result__a` уточнено: сейчас это related searches, не органика. Ни hash-классы, ни сбор всех ссылок не используются. Парсер один для fixtures/live, без HTML/lite fallback.
- Empty/consent/challenge и decoder проверены fixtures, **не** реальной пустой выдачей/реальной CAPTCHA. Эти дополнительные live-сценарии — **NOT_RUN**, не требуются таблицей D00–D05 и не провоцировались сверх двух обычных запросов. `.no-results` + явный empty-текст — ограниченный fixture-проверенный детектор, его наличие в текущей реальной пустой выдаче не заявляется; другая разметка даст `markup_changed`.
- Decoder поддерживает только однократный `URLSearchParams` decode единственного `uddg` на HTTPS `duckduckgo.com`/`www.duckduckgo.com`, путь `/l/`. Назначение повторно проходит `assessUrl`; токены/иные DDG paths остаются unresolved с ограниченной диагностикой. На live были прямые ссылки; live wrapper-resolution — **NOT_RUN**. Поиск не посещает их назначения.
- Автокликов нет: consent тоже ставит ручную паузу. В fixture ранний resume — детерминированная симуляция, не подтверждение ввода пользователя. Production resume разрешён только после явного сообщения пользователя; повторно не отправляет запрос/форму, проверяет ownership и engine host, для результатов — исходный query/path. У challenge может быть иной путь движка.
- Бюджеты и схема не изменились. Поиск ограничен 30 s navigation + 10 s DOM wait/read с ограничением остатком stage deadline; нет автоматических повторов. Предельная длина URL 2048 остаётся в силе: длинный percent-encoded query может быть отклонён политикой даже при валидной длине входного текста; форму/fallback ради обхода политики не добавляли.
- Поставляемый `engineMode:"both"` сохранён. До этапа 04 успешный DDG в этом режиме даёт `partial` с Google `not_attempted`; это отсутствие Google, а не его поддержка. Для изолированных live-проверок использован тестовый config source `duckduckgo`, файл конфига не записывался.
- Прежние ограничения managed Chromium сохраняются: GPU hardware, отключение UNAVAILABLE по решению 01; host allowlist не является DNS/private-network sandbox; popup закрывается только при доказанном ownership; TTL обслуживается при операциях. Глобальные настройки OMP, llama.cpp, TLS/sandbox и чужие профили не изменялись. Новых runtime-зависимостей нет.
- Граф обновлён; связь bootstrap/test helpers → `createDuckDuckGoAdapter` подтверждена graph query и чтением исходников. Код и отчёт не считаются независимым REVIEWER-принятием.

## Передача следующему этапу

Читать этот отчёт, `src/duckduckgo.js`, `src/duckduckgo-url.js`, `testing/live-duckduckgo.js`, раздел DuckDuckGo в `references/interface.md` и актуальный STATE. Доступны search DDG, общий resume/close; reader ещё отсутствует. Блокеров обязательных проверок 03 нет; пользовательское действие потребуется только при фактической ручной паузе. STATE обновлён; контракт 04 не начат, требуется независимое ревью 03 и отдельное назначение следующего этапа.
