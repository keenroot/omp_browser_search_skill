# browser-search — интерфейс (CONTRACT_01–07)

Доменный API проекта. Схема зафиксирована (`schemaVersion: 1`); браузерные и
поисковые адаптеры подключены: DuckDuckGo, Google и reader (этапы 03–05),
оркестрация публичных операций — этап 06. При поставляемом
`engineMode:"both"` успешные оба движка дают `ok`, успех одного — `partial`.
`read` работает через reader (этап 05).

## Загрузка

```js
// OMP JS Eval, reset:true в свежей сессии:
%load <install-dir>/browser-search/bootstrap.js
// -> {"ok":true,"lib":"07.0","schemaVersion":1,
//     "capabilities":["core","browser"],
//     "note":"DuckDuckGo, Google and reader installed","reused":false}
```

Bootstrap идемпотентен в пределах сессии: повторная загрузка той же версии
возвращает уже установленный facade (те же registry, task и pending-вкладка)
и печатает `"reused":true`. Загрузка другой версии facade не заменяет его
незаметно: результат — `"ok":false,"reason":"version_mismatch"`, существующий
facade остаётся доступен.

```js
const api = globalThis.__ompBrowserSearch;
```

Путь разрешается относительно файла bootstrap, не cwd пользователя.
`api.libVersion`, `api.schemaVersion`, `api.limits` — диагностика версии.
Bootstrap не создаёт вкладок и не делает запросов.

## Операции

```js
await api.search({ query, taskId?, limitPerEngine? })
await api.read({ taskId, sourceId, cursor? })
await api.resume({ taskId, operationId })
await api.close({ taskId })            // cleanup, не инструмент OMP
```

Параметры — только объект с перечисленными полями. Неизвестное поле
(включая будущие `filters`) → `invalid_input`, без сетевого действия.
`query.trim()`; `limitPerEngine` — целое 1–10 (по умолчанию 5); строки и
дроби не преобразуются. `taskId` — `t_` + 16 hex, `operationId` — `o_`,
`sourceId` — `s_`, cursor — `c_`. Неверный формат → `invalid_input`;
формально верный, но отсутствующий id → соответствующая `unknown_*` ошибка.

Первый `search` без `taskId` создаёт task; повторный поиск той же задачи
передаёт его `taskId` и общий бюджет. Пока в facade есть незакрытый task,
новый `search` без `taskId` возвращает `task_active` (ожидающий ручного
действия task не вытесняется). `read`/`resume`/`close` работают только с
существующим `taskId`.

## Конфиг

`browser-search/config.json`, поставляется `{"engineMode":"both"}`.
Допустимые значения: `google`, `duckduckgo`, `both`. Отсутствующий файл,
невалидный JSON, чужие поля и неизвестный режим → `invalid_config` до
сетевых действий. Конфиг читается один раз при создании task и фиксируется
на время task; изменения действуют на следующий task.

## Общий envelope

```js
{
  schemaVersion: 1,
  taskId: "t_0123456789abcdef" | null,   // null, если task не создан/не найден
  operationId: "o_0123456789abcdef" | null,
  startedAt: "2026-11-18T00:00:00.000Z", // ISO UTC
  finishedAt: "2026-11-18T00:00:01.250Z",
  status: "ok" | "partial" | "failed" | "needs_user_action" | "cancelled",
  error?: { code, message },             // короткое безопасное объяснение
  pending?: { operationId, phase, reason, instruction, expiresAt },
  budget: {                              // null-поля до привязки к task
    remainingSearches: 3 | null,
    remainingReads: 6 | null,
    remainingTextChars: 48000 | null
  },
  // далее payload операции: query/engines/results, поля read или cleanup
}
```

Ошибки валидации возвращаются как envelope (`status=failed`), не исключения.
Нормализуются все доменные ошибки; аварийное уничтожение runtime может
вернуть ошибку инструмента OMP.

## search

Payload: `query`, `engines[]`, `results[]`.

```js
{
  engine: "duckduckgo",
  status: "ok" | "empty" | "blocked" | "needs_user_action" | "timeout"
        | "markup_changed" | "navigation_error" | "budget_exhausted"
        | "cancelled" | "not_attempted",
  extractedCount: 3, returnedCount: 2, durationMs: 412,
  error?: { code, message }
}
```

```js
{
  sourceId: "s_0123456789abcdef",
  title: "Example",
  url: "https://example.com/a?q=1#frag" | null,
  urlStatus: "direct" | "decoded" | "navigation_confirmed" | "unresolved",
  snippet?: "…",
  diagnosticHref?: "…",                 // только для unresolved, ≤500
  occurrences: [{ engine: "duckduckgo", rank: 1 }, { engine: "google", rank: 2 }]
}
```

`rank` — 1..N внутри извлечённых органических результатов одного движка.
Для `both` порядок движков фиксирован: DuckDuckGo, затем Google; результаты
идут в порядке первого появления без общего ранга. Dedup — по URL после
стандартного parsing; query, fragment, `www` и http/https различаются.
`url=null` записи не схлопываются. Заголовок/сниппет берутся из первого
появления. `direct`/`decoded` не доказывают посещение; только
`navigation_confirmed` означает проверенный переход. Обёртки redirect
добавляются только данными последующих адаптеров.

Агрегация: все завершённые движки `ok/empty` → `ok`; успех одного и
терминальная ошибка другого → `partial`; успешных нет → `failed`;
ожидание ручного действия → `needs_user_action` с сохранением доступных
результатов; общая отмена → `cancelled`. Отмена движка немедленно
прекращает операцию: следующие движки получают `not_attempted`, уже
полученные результаты сохраняются. Исчерпание активного времени после
завершённого движка также прекращает запуск следующих: при наличии
успешных результатов статус `partial` с `error.code=budget_exhausted`,
иначе `failed`/`budget_exhausted`; данные завершённых движков сохраняются.

## read

```js
{
  sourceId: "s_0123456789abcdef",
  occurrences: [{ engine: "duckduckgo", rank: 1 }],
  requestedUrl: "https://example.com/a" | null,
  observedUrl: "https://example.com/a" | null,
  title: "Example",
  retrievedAt: "2026-11-18T00:00:02.000Z" | null,
  contentStatus: "ok" | "empty" | "unsupported_content" | "access_required"
        | "blocked" | "needs_user_action" | "timeout" | "navigation_error"
        | "extraction_error" | "invalid_source" | "stale_source"
        | "budget_exhausted",
  text: "…", extractionMethod: "dom:article" | "dom:main" | "dom:body" | "none",
  truncated: false,
  sourceTruncated: false, nextCursor: "c_0123456789abcdef" | null
}
```

Успех — `status=ok`, `contentStatus=ok`, непустой основной текст. Пустой
текст не даёт `ok`. `truncated` — есть следующий фрагмент либо документ
обрезан лимитом snapshot; `sourceTruncated` — обрезано за пределами
snapshot. `nextCursor` — непрозрачный токен; cursor принадлежит
task/source/snapshot. Курсор не открывает страницу заново; повторный
фрагмент расходует текстовый лимит. Потерянный snapshot → `stale_source`.
Сниппет, consent и challenge не считаются текстом статьи. Ошибка чтения не
меняет статус ранее успешного поиска.

## Ручная пауза

`needs_user_action` содержит `pending: {operationId, phase, reason,
instruction, expiresAt}`; `phase` — `search` или `read`, `operationId`
совпадает с envelope. В task одна ожидающая операция; `search`/`read` того
же task до `resume`/`close` → `operation_pending`. `resume` вызывается
только после явного сообщения пользователя. Успех возвращает результат
исходной операции с тем же `operationId`; если challenge остался — та же
пауза без нового submit/reload. Неизвестный id → `unknown_operation`,
просроченный → `expired_operation`, без создания вкладки. Повторный
`resume` завершённой операции возвращает сохранённый итог; повторно
выводимый текст снова расходует лимит.

## close

Идемпотентен для ранее закрытого task в пределах retention; для
неизвестного id → `unknown_task`, без воздействия на чужие ресурсы.
`close` может вызвать во время активной операции: она вернётся
`cancelled`, незапущенные движки не стартуют, а поздний результат
уже выполнявшегося движка, read или resume не создаёт паузу, snapshot
или cursor и не попадает в выдачу; закрытая задача не переходит в
`pending`/`active`.
Payload — только итоги cleanup:

```js
{
  status: "ok",
  cleanup: { closed: true, pendingCancelled: false,
             releasedSources: 2, releasedSnapshots: 1, releasedCursors: 3 }
}
```

## Короткие валидные примеры

```js
// 1. Новый поиск (task создаётся, limitPerEngine по умолчанию 5)
await api.search({ query: "пример запроса" });
// -> { schemaVersion: 1, taskId: "t_…", operationId: "o_…", status: "ok",
//      budget: { remainingSearches: 2, remainingReads: 6, remainingTextChars: 48000 },
//      query: "пример запроса", engines: [...], results: [...] }

// 2. Первый фрагмент страницы
await api.read({ taskId: "t_…", sourceId: "s_…" });
// -> { status: "ok", contentStatus: "ok", text: "…", truncated: true,
//      nextCursor: "c_…", budget: { remainingReads: 5, … }, … }

// 3. Следующий фрагмент по курсору (страница не открывается заново)
await api.read({ taskId: "t_…", sourceId: "s_…", cursor: "c_…" });

// 4. Пауза на ручное действие
await api.search({ query: "уточнение", taskId: "t_…" });
// -> { status: "needs_user_action",
//      pending: { operationId: "o_…", phase: "search",
//                 reason: "explicit_challenge_widget",
//                 instruction: "Выполните действие в видимом окне",
//                 expiresAt: "2026-11-18T00:10:00.000Z" }, … }

// 5. Продолжение после явного сообщения пользователя
await api.resume({ taskId: "t_…", operationId: "o_…" });

// 6. Завершение задачи и освобождение её ресурсов
await api.close({ taskId: "t_…" });
// -> { status: "ok", cleanup: { closed: true, pendingCancelled: false,
//      releasedSources: 1, releasedSnapshots: 0, releasedCursors: 0 } }
```

На этапе 05 шаг 1 работает с DuckDuckGo и Google, шаг 2 — через reader
(этап 05); шаги 2–3 показывают фрагменты одной страницы без повторного
открытия.
`capabilities:["core","browser"]` описывает инфраструктуру; установленные
движок(и) и reader указаны в bootstrap `note`.

## DuckDuckGo (этап 03)

- `src/duckduckgo.js`: `createDuckDuckGoAdapter()` →
  `{engine:"duckduckgo",search(ctx),resume(ctx)}` по общей границе адаптеров.
  Bootstrap регистрирует его, не меняя поставляемый конфиг `both`.
- Единственный интерфейс — `https://duckduckgo.com/?q=…`, query через
  `URL.searchParams.set`, allowlist `["duckduckgo.com"]`. HTML/lite и
  альтернативные движки не используются. Поиск не открывает источники.
- Live 2026-11-18: органика `article[data-testid="result"]`, главный
  заголовок `h2 a[data-testid="result-title-a"]`, snippet только внутри
  карточки `[data-result="snippet"]`. `a.result__a` оказались похожими
  запросами, для органики не используются. Реклама `data-testid="ad"`
  не входит в выбранные карточки; известные ad-маркеры исключаются отдельно.
  Sitelinks и меню не получают отдельного rank.
- Один closure-free `extractDdgDocument` исполняется и на live DOM, и на
  HTML-fixtures в Chromium. До передачи в Eval: ≤64 карточек, title/snippet
  ≤300/400 code points, href ≤2049 (превышающий 2048 не становится URL).
  `extractedCount` сохраняет число извлечённых карточек до limit/merge;
  ядро ограничивает заявленное адаптером число 64.
- `.no-results` + явный текст `No results found for…` — позитивный empty
  в fixture. Live-пустая выдача не вызывалась: допускаются только два
  обычных live-запроса. Пустой/неизвестный DOM → `markup_changed` после
  ограниченного ожидания, а не empty; нераспознанный blocked → `blocked`.
- Consent/challenge → общий `needs_user_action`. Автокликов нет, включая
  Accept all. `resume` только перечитывает страницу своего task/slot,
  проверяет host/path/query, не вызывает goto/submit. Проверки общих
  operationId/TTL/ownership остаются в facade/lifecycle.
- Навигация ≤30 s; DOM-ожидание ≤10 s с интервалом 250 ms, отдельное чтение
  ≤10 s; все ограничены остатком stage deadline. Автоповторов нет.
  Терминальные исходы закрывают свой slot; ручная пауза его сохраняет.
- `src/duckduckgo-url.js`: direct external HTTP(S) проходят `assessUrl`.
  Только HTTPS `/l/?uddg=…` на `duckduckgo.com`/`www.duckduckgo.com`
  декодируется стандартным URLSearchParams ровно один раз, с одним `uddg`;
  credentials/нестандартный порт/непригодное назначение запрещены.
  Decoder проверен на fixtures, на двух live-запросах были direct URLs.
  Иные DDG wrappers остаются `url:null`, `urlStatus:"unresolved"` с
  `diagnosticHref` ≤500; никаких пробных переходов на источники.
- Проверки: `node --test --test-isolation=none browser-search/test/*.test.js`;
  OMP: `testing/live-duckduckgo.js`, `runDdgFixtures({browser})` (локальные
  routes, не live DDG). `ddgFacade(browser)` задаёт тестовый snapshot конфига
  `duckduckgo`, не записывает конфиг на диск. `checkObservedRu` переиспользует
  только вкладку, созданную диагностической RU-навигацией этого прогона.

## Google (этап 04)

- `src/google.js`: `createGoogleAdapter()` → `{engine:"google",search(ctx),
  resume(ctx)}` по той же границе, что и DDG. Bootstrap регистрирует его
  вторым; порядок движков в `both` фиксирован: DuckDuckGo, затем Google.
- Единственный интерфейс — `https://www.google.com/search?q=…`, query через
  `URL.searchParams.set`, allowlist
  `["google.com","www.google.com","consent.google.com"]`. Поиск не открывает
  источники. Live 2026-11-18: финальный URL мог нести `&sei=<token>`
  (непрозрачный сессионный токен).
- Live 2026-11-18: органика — строки таблицы `#rso tr`, карточка
  `h3[role=heading] > a[href]`, snippet — первый следующий sibling h3 с
  текстом без ссылок. AI-ответ, related/suggestion-блоки, карусели и карты —
  div-цепочки вне строк таблицы и не собираются. Классы (`mslg`, `dUH2Zd`…)
  хешированные и ротирующиеся; селекторы — наблюдаемые, при смене вёрстки —
  `markup_changed`, не пустая выдача.
- Live 2026-11-21: наблюдалась выдача без `tr`, где органический заголовок
  находится в `#rso .MjjYud .yuRUbf a[href] h3`. Этот шаблон применяется
  при отсутствии строк таблицы. Скрытые, рекламные, вложенные в карусели
  и нераспознанные карточки пропускаются. Сниппет для этой разметки пока
  не извлекается.
- Пустая выдача: только положительный задокументированный признак —
  классическая формулировка «не найдено документов» Google
  (EN/RU/DE/FR/ES/IT), проверенная **как видимый текст внутри видимого
  структурного блока** пустой выдачи: классический контейнер `#noarticles`
  или семантический id/class `no-results`/`no_results` (оболочка гатится
  `checkVisibility()`; видимый текст — Chromium `innerText`, фолбэк —
  обход поддерева по `checkVisibility()`, далее `textContent`, если
  сигналов нет; DOM без этих API считается видимым). Видимость оболочки не
  подтверждает видимость сообщения: скрытый потомок (`display:none`)
  внутри видимого блока маркером не считается, как и title страницы,
  скрытый текст (`<script>`) и карточки выдачи (строки таблицы или div,
  при любой форме контейнера): карточки и сниппеты цитируют произвольный
  текст. Требуются `rowsTotal === 0` и `divCardsTotal === 0`, а также
  search-страница исходного запроса. Живые пробы 2026-11-18 (RU и EN)
  показали: в вёрстке 2026 ни этот текст, ни такой блок не наблюдались
  (`#rso` с нулём строк, только AI-блок), поэтому реальный empty в этой
  вёрстке честно отдаётся как `markup_changed`. Пустой/недогруженный
  контейнер `#rso`, отсутствие контейнера и строки, не распознанные как
  карточки (`rowsTotal > 0` при нуле карточек) — всегда
  `markup_changed`, догадка «пусто» не делается. Подтверждение — после
  ограниченного ожидания (≤10 s).
- Терминальные исходы `ok` и `empty` объявляются только на search-странице
  исходного запроса (https без credentials/port, хост `www.google.com` или
  `google.com`, путь `/search`, точный `q`; дополнительные параметры, напр.
  `&sei=…`, допустимы). Карточки на странице, которая не привязана к
  запросу, — `markup_changed`, не результат.
- `src/google-url.js`: live-органика 2026 — относительные
  `/goto?url=<непрозрачный CAES… токен>`: токен никогда не декодируется,
  результат `url:null`, `urlStatus:"unresolved"`, `diagnosticHref` ≤500.
  Консервативная проверка «внутреннего» хоста
  (`google.com`/`*.google.com`, включая trailing-dot форму
  `www.google.com.`) применяется одинаково к исходному href и к
  декодированному назначению: любая URL на внутреннем хосте
  (неизвестные обёртки включено) — `unresolved`, никогда не публикуется как
  direct; decode разрешённого формата `/url?q=…` (один `q`, один decode,
  `assessUrl`, без credentials) происходит только на подтверждённых
  хостах `google.com`/`www.google.com`, внутреннее назначение отклоняется
  (защита от цикла) — `decoded`; прямые внешние HTTP(S) — `direct`
  (query/fragment сохраняются). Разрешение назначения по навигации — только
  в reader (этап 05).
- Consent: страница согласия не выдаётся за SERP (0 результатов,
  `needs_user_action`, `reason:"explicit_consent_widget"`); хост
  `consent.google.com` — экран согласия **на любой своей странице**, в том
  числе с отрендеренными строками выдачи: это не search-страница исходного
  запроса, поэтому результат там никогда не терминальный.
  Единственное автодействие — один клик «отклонить всё», и только когда:
  (1) страница — ожидаемая для операции (её search-URL с точным `q` или
  consent-хост, любой путь; http/credentials/port отклоняются), (2) в
  снапшоте ровно одна распознанная цель в **полном** наборе кнопок
  (ровный trimmed текст из `["Alle ablehnen","Reject all"]`; ДВА разных
  распознанных ярлыка или повтор ярлыка — неоднозначно; верхний предел
  набора отсутствует), (3) in-page программа (closure-free, получает
  аргументы: query операции и ключ документа снапшота — href +
  timeOrigin) в момент действия повторно подтверждает: идентичность
  проверенного документа (`document_changed`), ожидаемую страницу
  (`wrong_page`), привязку к поиску на `/search` (точный `q`,
  `query_mismatch`), consent-структуру (`no_consent_marker`) и единственную
  цель по полному набору кандидатов (`ambiguous`/`not_found`; те же
  селекторы/нормализация, что в снапшоте). Любое несоответствие — ручная
  пауза, клик не выполняется. «Accept all» никогда не кликается.
  Автоклик — не более одного на операцию: факт выполненного (включая
  неопределённо завершённый) клика монотонно записывается в `pendingState`
  (`consentClicked`) и передаётся во всех последующих паузах, поэтому
  resume после автоклика исключительно перечитывает состояние.
  Live-consent в RU-прогоне не появлялось — fixture-верификация (включая
  негативные кейсы: две цели, отсутствие consent-структуры, чужая
  страница, смена документа/запроса до действия).
- CAPTCHA/unusual traffic (live `/sorry/index`, `form#captcha-form`,
  reCAPTCHA) → общий `needs_user_action` (lifecycle, не терминальный
  `blocked`): `reason` `google_sorry_challenge` (путь `/sorry`) или
  `explicit_challenge_widget`. Challenge привязан к маршруту
  (`/sorry`) и структурным признакам экрана проверки; текстовая эвристика
  («unusual traffic» и т.п.) учитывается только вне SERP и вне
  consent-страницы — органический результат с такой фразой в title/snippet
  не вызывает паузу. Resume перечитывает страницу, не повторяет submit; без
  явного продолжения — пауза до TTL.
- Один closure-free `extractGoogleDocument` — на live DOM и на fixture HTML
  (≤64 строки, title/snippet ≤300/400, href ≤2049, полный набор кнопок для
  consent-проверки, структурные сигналы: `rowsTotal`, `hasEmptyMarker`
  (фраза как видимый текст внутри `#noarticles`/no-results блока), признаки
  challenge/consent).
  Ожидаемые статусы: challenge > consent (любая страница consent-хоста или
  consent-виджет) > ok (карточки на bound-странице) > empty (маркер +
  `rowsTotal 0` + bound-страница) > markup_changed.
- Навигация ≤30 s; DOM-ожидание ≤10 s с интервалом 250 ms, отдельное
  чтение ≤10 s; все ограничены остатком stage deadline. Терминальные исходы
  закрывают slot; ручная пауза сохраняет вкладку.
- Проверки: тот же unit-прогон; OMP: `testing/live-google.js`,
  `runGoogleLive({browser})` — ровно один живой запрос, без автоповторов
  (при паузе возвращает `api` для явного resume). `runGoogleFixtures({browser})`
  исполняет production DOM-программы на fixture HTML в Chromium (18 кейсов:
  organic/empty/unknown/rso-changed/rso-underloaded/rso-empty-quote/
  empty-quote-divcard/empty-quote-title/empty-quote-hidden/
  empty-hidden-inside/empty-shown-inside/
  organic-access-denied/challenge/consent/consent-accept-only/
  consent-ambiguous/consent-no-marker/consent-wrongpage): OMP 18.22.0
  намеренно не routует главный документ
  `www.google.com/search?q=<непустой>` (anti-spoofing guard: регистрация
  принимается и видна в `tab.routes()`, документ не подаётся), но apex-форму
  `google.com/search?q=<непустой>` routует (проба 2026-11-18), поэтому
  SERP-кейсы подают на bound search URL каждого кейса
  (`https://google.com/search?q=<кейс>`) — правило «ok/empty только на
  search-странице исходного запроса» проверяется в реальном браузере.
  Consent-фикстуры подают на `consent.google.com/fixture/…` (ожидаемый
  consent-хост — в этом классе страниц in-page page-binding срабатывает),
  негатив consent-wrongpage — тот же consent-body на неприменимом пути
  www.google.com. После успешного клика в кейсе consent перечитывание того
  же документа остаётся consent-паузой (consent-хост не терминален), а
  продолжение моделируется переходом на bound search URL с body
  post-consent SERP (`consent-serp.html`) → `ok`. Адаптер-level
  навигация/проверка URL покрываются unit-тестами и live-прогоном.

## Reader (этап 05)

- `src/reader.js`: `createReaderAdapter({emptyWaitMs?})` → `{open(ctx),
  resume(ctx)}` по общей границе адаптеров. Bootstrap регистрирует reader,
  не меняя поставляемый конфиг `both`. Reader — только через управляемый
  браузер OMP (JS Eval + Chromium); HTTP-фолбэков нет.
- Один closure-free `extractReaderDocument` исполняется и на live-страницах,
  и на фикстурах (тот же managed Chromium): кандидаты по порядку
  `article → main → [role=main] → [role=article] →
  [itemprop=articleBody] → body`; статья — не менее 2 абзацев И не менее
  300 code points. Инлайн-разметка остаётся в одном абзаце (рендеренный
  `innerText`). `script/style/form/iframe/embed/...` никогда не входят в
  текст; `nav/header/footer/aside` исключаются всегда; скрытые поддерева
  (`aria-hidden="true"`, `checkVisibility()===false`) пропускаются —
  скрытые инструкции не извлекаются. Лимиты программы: текст ≤24000,
  абзацев ≤500, абзац ≤8000. `extractionMethod` — `dom:article` /
  `dom:main` / `dom:body` / `none`.
- До навигации: URL с неподдерживаемым расширением (.pdf, .zip, .mp4, ...)
  → `unsupported_content` без открытия; после загрузки contentType-gate —
  запасной (не-HTML → `unsupported_content`).
- Host-классификация (порядок): нет body → `extraction_error`; не-HTML →
  `unsupported_content`; challenge-виджет/форма → `needs_user_action`
  (`reason:"source_challenge"`); consent-маркеры → `needs_user_action`
  (`reason:"source_consent"`); paywall-маркер/фраза в первых 1000 символах
  → `access_required` (обход не выполняется); 401 → `access_required`;
  403/429 → `blocked`; прочие 4xx/5xx → `empty` — до порога статьи, длинная
  404/503 страница не становится статьёй; распознанный заголовок ошибки
  («404 - Not Found», в т.ч. поданный с 200) → `empty`; видимая
  password-форма в основном содержимом (не в nav/header/footer/aside) →
  `access_required`, даже при большом объёме текста; порог статьи → `ok`;
  login-форма только в nav/aside при тонкой странице → `access_required`
  (боковая login-форма при полноценной статье не мешает); иначе → `empty`.
- Сбор текста применяет исключения на любой глубине: форм-контролы,
  помеченные non-content, `aria-hidden` и `display:none` поддерева не
  попадают в текст даже внутри абзаца; обычная инлайн-разметка остаётся в
  том же абзаце.
- Чтение request log (`tab.requests()`) подчинено остатку stage-бюджета:
  журнал без ответа — конечный `timeout` с provenance, полезный контент за
  дедлайном не выдаётся, своя вкладка закрывается (и в open, и в resume).
- Тонкий контент на 2xx/304/null повторно читается с интервалом 250 мс до
  `emptyWaitMs` (по умолчанию 5000 мс); 4xx и login-стены терминальны
  сразу.
- Пауза: challenge и consent reader НЕ кликает автоматически (единственное
  автодействие skill — «отклонить всё» Google в этапе 04). Вкладка
  остаётся открытой; `resume` только после явного сообщения пользователя:
  пере-оценка того же экстрактора в той же вкладке (без submit/reload/
  навигации), затем повторная проверка allowlist хоста (выполнение
  challenge может перенести по www/apex-паре; префикс `chrome-error:`
  допустим) и пере-классификация. Challenge остался — та же пауза;
  терминальный исход — вкладка закрывается. Allowlist вкладки —
  верифицированный хост плюс его www/apex-пара.
- `unresolved` /goto (этап 04, `url:null`): назначение выясняется только
  навигацией — probe в слоте `read:probe` на хосте движка (Google:
  `google.com`/`www.google.com`/`consent.google.com`; DuckDuckGo:
  `duckduckgo.com`/`www.duckduckgo.com`); ссылка probe — полное внутреннее
  поле источника `probeHref` (не публикуется; отображаемое
  `diagnosticHref` ≤500 не является основанием для навигации);
  относительный href резолвится от base движка, абсолютный href вне хостов
  движки не навигирует. Ссылка и назначение обязаны целиком проходить
  `assessUrl` (2048 cp, до и после нормализации): адрес за пределом
  остаётся неразрешимым, никогда не обрезается в новый URL. Остался на
  хосте движки → неразрешимо; blocked redirect → назначение берётся из
  request log (`destinationUrl` передаётся целиком, additive-изменение
  этапа 02), затем `assessUrl` + проверка хоста; успех → чтение цели,
  `requestedUrl` = разрешённое назначение. Неразрешимые исходы возвращают
  `requestedUrl:null` — адрес не выдумывается.
- Проверки: тот же unit-прогон; OMP: `testing/live-reader.js` —
  фикстуры на `https://fixture.test/<case>` (production-экстрактор +
  классификатор в реальном Chromium; PDF через `application/pdf`
  contentType; скрытые инструкции R07), redirect-перепроверка этапа 02
  (302 → blocked по allowed_domains: `destinationUrl`; self-redirect-цикл
  → конечный исход) и один live-поиск `both` с чтением.

## Лимиты (окончательные)

Числа не менялись относительно таблицы INTERFACES: проверки 00 не дали данных,
требующих корректировки. Текст измеряется в Unicode code points.

| Параметр | Значение |
|---|---:|
| query | 1–2000 code points после trim |
| limitPerEngine | целое 1–10, по умолчанию 5 |
| title / snippet / diagnostic / error message | 300 / 400 / 500 / 500 |
| error code / extractionMethod | 64 / 100 |
| абсолютный URL (search и read) | 2048 code points |
| расчётный верхний предел одного search envelope | 400000 символов JSON (UTF-16 code units) |
| search-вызовы на task | 3 |
| попытки открытия источника на task | 6, включая неуспешные |
| snapshot / один фрагмент страницы | 24000 / 8000 code points |
| суммарный возвращённый текст на task | 48000 code points |
| активное время task / резерв cleanup | 180 / 10 секунд |
| срок ручного ожидания | 600 секунд |
| автоматический повтор временного сбоя | ≤1 на этап; 0 при CAPTCHA |
| live task на facade / retained closed / записей registry | 1 / 4 / 8 |
| sources / snapshots / cursors / operations на task | 64 / 8 / 64 / 8 |
| своих browser-вкладок на task / ожидающих операций | 2 / 1 |
| browser navigation / page read timeout | 30 / 10 секунд (не больше остатка работы) |
| интервал ограниченного ожидания страницы | 250 мс |

Единицы: `durationMs` — миллисекунды; лимиты времени — секунды;
`startedAt`/`finishedAt`/`expiresAt` — ISO UTC. Предел search envelope
учитывает JSON-escaping: worst case ≤6 символов на code point
(`\uXXXX` для control/lone surrogate), 20 результатов
(URL 2048 + title 300 + snippet 400 + metadata), query 2000, error/pending
поля и структурную обвязку; 400000 — документированная граница с запасом.

## Расход бюджета

- `search` потребляет вызов после валидации входов/config и проверок task,
  перед первым browser-действием. Ошибки валидации и конфига не расходуют.
- Открытие источника потребляет попытку в момент начала browser-перехода;
  неуспешная начатая попытка расходует счётчик. Cursor и resume не
  потребляют попытку повторно.
- `resume` не сбрасывает и не перерасходует счётчики; повтор сохранённого
  результата расходует выводимый текст, если он есть. Достаточность
  текстового бюджета проверяется до списания: при нехватке возвращается
  `failed`/`budget_exhausted` с пустым `text`, остаток не списывается, а
  сохранённый успешный результат не перезаписывается.
- Текстовый лимит включает все возвращённые фрагменты. При 0 остатке новый
  open/cursor возвращает `failed`/`budget_exhausted` до browser-действия.
  Фрагмент, не влезающий в остаток, обрезается; следующий курсор укажет
  продолжение, но при исчерпанном лимите чтение вернёт `budget_exhausted`.
- Активное время считается по длительности вызовов с browser-работой;
  ожидание пользователя не входит. Остаток работы = 180 − 10 −
  израсходованное. Остаток проверяется перед каждым engine/reader/resume
  вызовом и после `await`; адаптер получает `remainingMs` и `deadlineAtMs`
  для ограничения собственного browser-timeout. При исчерпании следующие
  стадии не начинаются, уже полученные данные сохраняются, а статус —
  `partial`/`failed` с `budget_exhausted` (см. агрегацию search). Read после
  `await` с исчерпанным временем текст не возвращает и лимит текста не
  расходует.
- TTL паузы проверяется при каждой операции и уборке; фоновое закрытие в
  остановленном runtime не обещается.

## Browser lifecycle (этап 02)

- Один task владеет не более чем двумя именованными вкладками; имя —
  `ompbs-<facade-nonce>-<task-hex>-<slot>-<seq>`. Перед `browser.open`
  проверяется отсутствие имени в `browser.tabs()`; после open хранится
  `targetId`. Повторный вызов не захватывает чужую вкладку: имя с чужим
  `targetId` не используется, а закрытие выполняется только при совпадении
  имени и `targetId`. Если при замене адреса старая вкладка не закрылась
  (retryable error), новая не открывается, запись и `targetId` сохраняются;
  повторный cleanup разрешён, cap не обходится.
- Запуск — managed Chromium (`app:"chromium"`), `headed` по умолчанию
  `true` (решение 01), `persist:true` на время ручного ожидания. `argv` не
  используется: отключение GPU в managed-режиме недоступно (UNAVAILABLE,
  `01-visible-gpu.md`); фактический режим — аппаратный GPU. `insecure` и
  отключение TLS не применяются.
- До первого внешнего перехода `assessUrl` отклоняет `file:`, `data:`,
  `javascript:`, credentials и literal private/loopback/link-local адреса.
  Вкладка открывается с `allowed_domains` проверенного хоста; переход на
  хост вне списка отклоняется до `goto`. Redirect на другой хост
  блокируется сетевой политикой до доставки, если отказал **main
  document**; вкладка получает `navigation_blocked` с origin назначения.
  Блокировка подресурса или iframe-document не считается redirect:
  загруженный main document (2xx, 4xx, 5xx или 304) сохраняется, а
  заблокированные origin/resourceType возвращаются в
  `navigation.blockedSubresources` (≤5). HTTP 403/429/503 — это DOM для
  классификации challenge/access, а не отказ навигации; 3xx и отсутствие
  ответа остаются redirect/ошибкой. Анализ идёт по
  request log текущей навигации (`clearRequests`/baseline); старые записи
  не доказывают отказ нового перехода. Новые page-target закрываются
  только при `openerId === targetId` своей вкладки; target без
  доказанного ownership не закрывается.
- Остаточные пределы (приняты решением 02): `allowed_domains` проверяет
  имена хостов, а не DNS; DNS rebinding разрешённого hostname, запросы
  подресурсов на разрешённые хосты и popup без `openerId` не покрываются
  полной изоляцией. CAPTCHA/согласие не обходятся; нераспознанный экран —
  диагностическая ошибка, не автоматический клик.
- Состояние операции: `running → waiting_user → running → done`.
  `needs_user_action` сохраняет вкладку, `pending` (operationId, phase,
  reason, instruction, expiresAt) и ограниченное `pendingState`. На task
  одна ожидающая операция; search/read/resume того же task до
  resume/close → `operation_pending`, параллельная операция →
  `operation_in_progress`. Отклонённый вызов не закрывает pending-вкладку
  и не снимает busy-lock владельца: cleanup и unlock выполняет только
  вызов, действительно получивший lock. Пауза не держит Eval-вызов и не
  расходует пользовательское время.
- `resume` проверяет task/operation/срок, наличие своей вкладки по
  targetId и повторно читает текущую страницу. Никакого submit/reload:
  если challenge остался — та же пауза; после действия —
  сохранённый/новый результат с тем же operationId. Потерянная вкладка →
  `stale_tab`; смена документа → `page_changed`; неизвестный id →
  `unknown_operation`; истёкший срок → `expired_operation`.
- Детекторы ручного действия используют явные DOM-признаки
  (challenge/consent iframe, `g-recaptcha`/`h-captcha`/turnstile поля,
  форма логина с паролем). Слово «captcha» в тексте статьи не является
  признаком. Нераспознанный заблокированный экран → `unrecognized_page`,
  без клика; автоматическое «Отклонить всё» не входит в этап 02.
- Закрытие (`close`, TTL, финал операции) освобождает только свои
  вкладки; ошибка закрытия сохраняется как безопасная диагностика
  (`lastCleanupError`) и не заменяет исходную ошибку операции. `close`
  идемпотентен; при неудачном закрытии повторная попытка разрешена.
  TTL проверяется при операциях и уборке, а не фоновым таймером:
  остановленный runtime не гарантирует закрытие вкладок.

## Машинные коды ошибок

`invalid_config`, `invalid_input`, `task_active`, `unknown_task`,
`task_closed`, `unknown_source`, `invalid_source`, `stale_source`,
`unknown_operation`, `expired_operation`, `operation_pending`,
`operation_in_progress`, `budget_exhausted`, `stale_tab`,
`tab_capacity`, `navigation_blocked`, `unrecognized_page`,
`page_changed`, `close_failed`, `adapter_unavailable`,
`engines_failed`, `empty_content`, `cancelled`, `runtime_error`.

Для неуспешного `read` после разрешения источника `error.code` равен
`contentStatus` (`blocked`, `timeout`, `navigation_error`,
`unsupported_content`, `access_required`, `extraction_error`,
`invalid_source`, `stale_source`, `budget_exhausted`), кроме
`adapter_unavailable`/`runtime_error`.

## URL policy

Разрешены только абсолютные `http`/`https` URL без credentials и без
literal loopback/private/link-local/reserved адресов, включая numeric-формы
IPv4 (`127.1`, `2130706433`, hex/octal), `localhost`/`*.localhost`,
`::1`, IPv4-mapped, ULA, link-local и multicast IPv6. `javascript:`,
`file:`, `data:` и неизвестные схемы отклоняются. Предел 2048 code points
применяется и к входной строке, и к нормализованному `parsed.href`
(percent-encoding/IDNA могут удлинить адрес). URL длиннее отклоняется
целиком (`url=null`/`unresolved` с ограниченной диагностикой; для read —
`invalid_source`), а не обрезается и не используется как адрес. Это
относится и к `requestedUrl`/`observedUrl`, возвращённым
reader-адаптером. Возвращаемый `url` нормализуется стандартным parser.
Это проверка URL, а не резолвер: DNS rebinding разрешённого hostname не
покрывается; адаптеры обязаны повторно применять `assessUrl` перед
навигацией.

## Идентификаторы и provenance

`taskId`/`operationId`/`sourceId`/cursor — случайные `t_`/`o_`/`s_`/`c_`
+ 16 hex. Они не содержат query и не исполняются как код. `sourceId`
разрешается только через реестр своего task; чужой/неизвестный source →
`unknown_source` без раскрытия существования. Task хранит config snapshot,
бюджет, sources с occurrences, snapshots и ограниченный набор операций.

## Граница адаптеров (для 02–06)

Ядро передаёт адаптерам `{taskId, task, browser, browserAdapter, nowMs,
remainingMs, deadlineAtMs}`; `browserAdapter` — общий lifecycle-адаптер
контракта 02 (`openTab`, `readPage`, `waitForPage`, `navigate`,
`verifyRecord`, `closeSlot`, `releaseTabs`, `closeOwnedPopups`), а
`remainingMs` /
`deadlineAtMs` — остаток активного времени операции для ограничения
собственного browser-timeout. `openTab` возвращает
`navigation.blockedSubresources` (origin/resourceType, ≤5) для
заблокированных подресурсов/iframe; это диагностика, не ошибка main
document. Engine adapter: `{engine, search(ctx), resume(ctx)}`,
ctx дополняется `{query, limit}`; результат — engine status, органические
`results` в порядке выдачи, `pending`/`pendingState`, `error`. Reader
adapter: `{open(ctx), resume(ctx)}`, ctx дополняется
`{source, requestedUrl, diagnosticHref}`; результат — поля read
(`contentStatus`, `text`, `title`, `requestedUrl`, `observedUrl`,
`extractionMethod`, `sourceTruncated`, `pending`, `pendingState`).
Отсутствующий адаптер → `adapter_unavailable`; ядро не подменяет его
фиктивным результатом.

## Вне области этапа

Фильтры даты/языка/региона, PDF-reader, краулер, автоматическое
обнаружение skill, поиск/чтение через HTTP-клиент или сторонний движок не
поддерживаются и не обещаются. Неподдержанные поля входов отклоняются.
