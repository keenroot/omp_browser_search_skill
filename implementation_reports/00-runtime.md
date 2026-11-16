# Отчёт CONTRACT_00

Статус: BLOCKED
Дата: 2026-11-17 (первая версия 2026-11-16; переработан по ревью `00-review.md`, замечания R1–R4)
Среда: OMP 18.21.0 (бинарь `~/.local/bin/omp`); JS-ядро Eval — bundled Bun 1.4.4; managed Chromium — Chrome for Testing 150.0.7871.24 (`~/.omp/puppeteer/chrome/linux-150.0.7871.24`); ОС Ubuntu, x86_64, графический дисплей. Модель для поведенческих проверок: Qwen 3.8 27B Q5 (локальная, в этой же сессии OMP). Ручное участие пользователя: да (S03, подтверждено).

Источники: документация установленной версии (omp://tools/eval.md, omp://tools/browser.md); исходники — тег `v18.21.0` (6f03614d) в `github.com/can1357/oh-my-pi`. Отличие от плана v2: план фиксировал локальную версию 18.20.2; фактически 18.21.0.

## Ответ на ревью (R1–R4)

| Замечание | Как закрыто | Где |
|---|---|---|
| R1 (private-network, redirect, popup, reader-policy) | A/B-контроль через documentированный request log `tab.requests()`: тот же URL `127.0.0.1:45671` (порт вне bad-ports, на loopback ничего не слушало — проверено `ss`) без политики → `failureText: net::ERR_CONNECTION_REFUSED` (запрос реально вышел), с `allowed_domains` → `failureText: blocked by allowed_domains` (policy-аборт, различим по тексту, не CORS/не bad-port). Чужой хост: без политики → 200, с политикой → `blocked by allowed_domains`. Redirect с разрешённого хоста на запрещённое назначение (httpbin 302 → example.com): назначение → `blocked by allowed_domains`, `goto` бросает `ERR_BLOCKED_BY_CLIENT`. Popup: точный diff CDP `Target.getTargets` до/после кликов — `target=_blank` создал новый page-target; `window.open` с именем при повторе нового target не создал (переиспользование именованного окна — правдоподобно, не подтверждено); попапы не регистрируются в `browser.tabs()`. Минимальная reader-policy описана в разделе «Решения и ограничения» (варианты с верификацией). | раздел S07, «Проверенное» |
| R2 (hidden → visible) | Отдельно воспроизведён основной продуктовый случай: hidden-вкладка с challenge-состоянием (in-document + форма + localStorage). Показ живую вкладку — ошибка `Tab "spike11" is bound to a different browser (headless hidden). Close it first.`; единственный поддерживаемый путь — close+reopen `headed:true` — теряет in-document маркер, содержимое формы и localStorage. Варианты переписаны: для каждого указано, откуда берётся видимая страница, что сохраняется и какое требование меняется. «Показать → закрыть» как решение снят. | раздел S04 |
| R3 (main world) | Ложное расхождение убрано из отчёта, runbook и STATE. Документация 18.21.0 прямо говорит: код, переданный в `tab.run` в `page.evaluate`/`page.$$eval`/и т.д., выполняется в main world, где работает `tab.evaluate`; isolated world — для `frame.evaluate`, `elementHandle.evaluate` и прочих `Page`-объектов. Проверено оба задокументированных пути: main-world-совпадение `page.evaluate`↔`tab.evaluate` (в обе стороны) и изоляция `frame.evaluate` (глобал main world фрейма видна из main world — положительный контроль — но невидима для `frame.evaluate`; DOM общий). | раздел S02, «Проверенное» |
| R4 (positive control) | В runbook S02 добавлено явное присвоение уникального маркера во внешней Eval-ячейке, чтение его в той же ячейке как положительного контроля, затем чтение в `tab.run` и на странице; маркер удалён после проверки. Факт: маркер в ячейке = `PROBE-POSITIVE-42`, в run = `undefined`, на странице = `undefined`. Roundtrip строки len 83 замечанием не оспорен и повторён без изменений. | runbook S02 |

## Результат

Минимальный путь «локальный JS-файл → JS Eval → Chromium OMP → структурированный результат» работает: `%load` файла вне cwd с относительными импортами, managed Chromium (headless и visible), точная передача строк/структур, сохранение вкладки и состояния между вызовами Eval с ручным вводом пользователя, безопасные ошибки и cleanup, живые наблюдения Google и DuckDuckGo, проверенная сетевая политика `allowed_domains` (A/B с различимыми failure-текстами).

Единственная непройденная проверка — **S04, FAIL**: в managed Chromium на Linux нет поддерживаемого способа показать окно живой hidden-вкладки; единственный путь (close+reopen `headed:true`) сбрасывает document и теряет storage, то есть исходную headless-страницу с CAPTCHA показать, сохранив challenge, нельзя. Требует проектного решения (варианты в разделе S04). S07 по механизмам закрыт; выбор конкретной reader-policy — решение этапа 01/02, варианты и верификация ниже.

## Изменённые файлы

- `spikes/omp-browser-search/bootstrap.js`, `spike-lib/lib.js` — загрузчик и доверенный хелпер (шаблон скила).
- `spikes/omp-browser-search/fixtures/manual-pause.html`, `popup.html`, `download.html`, `spike-payload.txt` — тестовые экраны.
- `spikes/omp-browser-search/runbook.md` — точная последовательность вызовов S00–S05 + повторные проверки R1–R4.
- `spikes/omp-browser-search/observations/observations.json` — обезличенные признаки (query — только отпечаток).
- `spikes/omp-browser-search/observations/downloads/spike-download.txt` — артефакт проверки скачивания.
- `implementation_reports/STATE.md` — обновлён.

## Проверки

| ID | Команда/действие | Фактический результат | PASS/FAIL/NOT_RUN |
|---|---|---|---|
| S00 | `eval{reset:true, "%load /tmp/<trace>/bootstrap.js"}` + вызов facade в следующей ячейке | `{"ok":true,"lib":"00.1"}`; `./spike-lib/lib.js` разрешён от каталога скрипта (в cwd его нет — проверено `fs.existsSync`); facade жив в следующей ячейке | PASS |
| S01 | `browser.open({name, app:"chromium", url:"https://example.com"})`; `tab.title()`, `tab.url()`, `tab.evaluate(ua)`; close | `Opened ... on headless browser (hidden, shared)`; title `Example Domain`; UA `HeadlessChrome/150.0.0.0` = установленный Chrome for Testing 150.0.7871.24; после close — `[]` | PASS |
| S02 | Строки (кавычки 2 вида, Unicode/emoji/CJK, `\n`, backtick, `${}`, `\`) через `tab.evaluate(fn, arg)` и `tab.run(fn,{args})`; структурированный объект; границы с положительным контролем | Roundtrip точен (len 83, eq:true) в обоих каналах; объект без искажений. Границы: маркер `globalThis.__cellProbe="PROBE-POSITIVE-42"` — в Eval-ячейке читается (положительный контроль), в `tab.run` — `undefined`, на странице — `undefined`; удалён после проверки. `tab.run` имеет полный Bun/Node runtime; код-строка+args запрещён до запуска. **Документировано и проверено**: `page.evaluate` внутри `tab.run` и `tab.evaluate` — один main world (глобалы видны в обе стороны); `frame.evaluate` — isolated world (глобал main world фрейма, установленный через `contentWindow` и прочитанный из main world как «frame-main», для `frame.evaluate` невидим; DOM-мутация из `frame.evaluate` видна из main world). | PASS |
| S03 | Вызов A: open `manual-pause.html` `headed:true`, маркер в localStorage, возврат pause-результата; **пользователь ввёл `K3R7Q` и отправил форму** (координация через `ask`); вызов B: чтение полей | Вызов A завершился, вкладка сохранилась (`visible, shared`); пользователь подтвердил ввод; вызов B прочитал `marker:"K3R7Q"`, `status:"true"`, openedAt из вызова A. Не live-проверка CAPTCHA | PASS |
| S04 | **Основной случай (R2)**: hidden-вкладка на `manual-pause.html` (default), state: `window.__challenge="CHL-SECRET-11"` + поле формы + localStorage (все три проверены). (1) показать живую: `browser.open({name, headed:true})`; (2) close + reopen `headed:true`, чтение тех же маркеров | (1) `Tab "spike11" is bound to a different browser (headless hidden). Close it first.` — live-показ невозможен. (2) после close+reopen: `window.__challenge` — `undefined`, поле — `""`, localStorage — `null`: document и storage утеряны (видимый/скрытый shared-браузеры — разные профили). Поддерживаемого live show/hide для managed Chromium на Linux нет (подтверждено исходниками бинарника: `ZNt` — только webkit; `nDt` — закрывает только headless-kind; changelog «Chromium tabs still change mode with the next open»). Раннее наблюдение (visible→hidden, S04 v1) остаётся валидным, но не заменяет этого воспроизведения | FAIL |
| S05 | throw в `evaluate` при открытой чужой вкладке; timeout 1 s на sleep 5 s; `browser.close` своих вкладок | Throw: обе вкладки живы. Timeout: «reattached the tab to a new worker without reloading its page»; чужая вкладка цела; `window.__preError==="alive"` — страница не перезагружалась. Cleanup: `tabs()==[]`. Дополнительно (вне S05): live-наблюдение reattach при падении worker (unhandled rejection в CDP-обработчике) — та же механика, без перезагрузки страницы, с сбросом request log/HAR/run-globals (сообщение OMP зафиксировано) | PASS |
| S06 | Google: `google.com/search?q=…` (отпечаток запроса: len 28, sum 2899 — сумма code points; текст не публикуется); DDG: `duckduckgo.com/?q=…`; чтение публичной страницы | Google (DE): consent-экран, автоматически «Alle ablehnen» (однозначный reject-all); cookie consent сохраняется в shared-профиле (при повторных открытиях экрана нет — проверено дважды). Органика: 10 h3, `div.g` отсутствует (layout 2026); ссылки — `google.com/goto?url=<opaquetoken>` (URL в href нет); follow одного goto → `https://www.selenium.dev/` (title «Selenium», 2998 символов текста — публичная страница прочитана). DDG: 1-я попытка `net::ERR_TIMED_OUT` (60 s), 2-я успех (90 s, domcontentloaded+3 s): 10 `a.result__a`, 7 h3, контейнер `.result` не найден; блокировок/consent нет. Живое наблюдение обоих движков есть | PASS |
| S07 | `allowed_domains` A/B через `tab.requests()`; redirect с разрешённого на запрещённое; popup-diff через CDP `Target.getTargets`; клик по `/goto` под строгим allowlist; попытки разрешения opaque-токена; scheme/redirect/downloads (v1) | См. ниже, «Проверенное» (S07) | PASS |

Live-проверки: запрос — нейтральный технический (только отпечаток), движки — Google и DDG, наблюдаемые URL — `www.google.com/search` и `duckduckgo.com/?q=…`; факт ручного участия — пользователь ввёл маркер `K3R7Q` и подтвердил через `ask`. Cookies, DOM, challenge-токены и доменные секреты не публикуются.

## Проверки S07 (подробно, R1)

**Метод.** Request log `tab.requests()` (documentирован; на Chromium-вкладках возвращает `{id, seq, ts, method, url, resourceType, status?, ok?, failureText?, durationMs, requestHeaders, responseHeaders?, sizes}`). Ключевое: `failureText` различает policy-аборт и сетевую ошибку. Целевой loopback-адрес — `127.0.0.1:45671`: порт вне браузерного bad-port списка, на loopback на этом порту ничего не слушало (проверено `ss -tlnp` до тестов); при отказе без политики запрос доходит до loopback и получает connection refused — реальные внутренние сервисы не затрагивались ни в одном из тестов.

**A/B (тот же URL, разная политика):**

| Запрос (из страницы, `page.evaluate`+`fetch`) | Без `allowed_domains` | С `allowed_domains:["example.com","www.example.com"]` |
|---|---|---|
| `http://127.0.0.1:45671/` | fetch ERR; log: `net::ERR_CONNECTION_REFUSED` (запрос вышел на loopback) | fetch ERR; log: `blocked by allowed_domains` (аборт политикой) |
| `https://httpbin.org/ip` | fetch 200 (запрос вышел наружу) | fetch ERR; log: `blocked by allowed_domains` |
| `https://example.com/` | — | fetch 200 basic (разрешённый хост) |

Вывод: отказ при `allowed_domains` — именно policy-аборт (отличимый текст, а не bad-port и не CORS: контроль без политики для тех же URL показывает успешное/уходящее выполнение).

**Redirect с разрешённого на запрещённое:** вкладка с `allowed_domains:["httpbin.org"]`, `goto https://httpbin.org/redirect-to?url=https%3A%2F%2Fexample.com%2F&status_code=302` → log: httpbin `302 ok`, затем `https://example.com/` → `blocked by allowed_domains`; `goto` бросает `net::ERR_BLOCKED_BY_CLIENT`, вкладка остаётся на `about:blank`. Назначение redirect покрывается политикой.

**Popup (точные наблюдаемые факты):** fixture `popup.html` (`window.open("data:…","spikechild")` и `<a target="_blank" href="data:…">`). Diff CDP `Target.getTargets` (page-targets) до/после: клик `_blank`-ссылки → +1 новый page-target (url пусто в CDP-info); повторный клик `window.open` с тем же именем → нового target не появилось (совпадает с переиспользованием именованного окна, существующего с раннего прогона; не подтверждено как факт). Ни один popup-target не появляется в `browser.tabs()` (managed-список). `browser.targets()` существует (возвращает Target-объекты; сериализуемая проекция ограничена `_targetId`). Содержимое data:-попапов из списка target не читается. Вывод: попапы **создаются, не блокируются и не отслеживаются** managed-списком; cleanup через `browser.close` их не закрывает (не проверено, что закрывает).

**Google `/goto` под строгим allowlist (реальный случай):** вкладка с `allowed_domains:["google.com","www.google.com"]` на странице поиска: (а) ядро результатов работает (10 h3, `www.google.com/async/folsrch` — 200), но под-ресурсы чужих хостов блокируются: `fonts.gstatic.com` (font), `www.gstatic.com` (script/stylesheet, много), `googleadservices.com` (image), `googletagmanager.com` (script), `ep1.adtrafficquality.google` (xhr) — полный набор хостов Google не перечислен (наблюдено, не исчерпано); (б) клик по organic-ссылке `/goto` → **навигации не произошло** (URL не изменился, в log нет нового document-запроса); (в) разрешение opaque-токена из страницы без навигации невозможно: `fetch(redirect:"manual")` → `status 0, type opaqueredirect`, `Location` не читается (спецификация Fetch прячет заголовки для manual 3xx); `fetch(redirect:"follow", mode:"no-cors")` → `type opaque, r.url=""`; `XMLHttpRequest` → onerror, `responseURL=""`. → Токен разрешается **только топ-левел навигацией** (S06: follow goto → `tab.url()` = `https://www.selenium.dev/`).

**Scheme/redirect/downloads (из v1, не оспорены):** `javascript:` goto → `ERR_ABORTED` (заблокировано); `data:` и `file:` goto → разрешены (в т.ч. `file:` при установленном `allowed_domains` — сеть-политика `file:` не покрывает); `https://google.com` → `https://www.google.com/` (финальный URL наблюдается); download лёг в указанный каталог (16 B, содержимое совпало); результат `waitForDownload` — объект с `suggestedFilename: string`.

**Не подтверждено (NOT_RUN):** отмена (user-interrupt) вызова; crash renderer по внешнему событию (live был только induced unhandled rejection); idle-close 1800 s; WebSocket-abort (тот же network manager, проверялся HTTP); действие `/browser headless|visible` на Linux (по исходникам: webkit-only live, Chromium — next open).

## Решения и ограничения

### Проверенное (выполнено)
- Загрузчик: `%load <абс путь>`; относительные импорты — от каталога скрипта; состояние между ячейками; `reset:true` = свежее ядро.
- Подписи: `browser.open({name, app:"chromium", url, wait_until, timeout, headed, allowed_domains, downloads})`; `browser.tabs()` → `[{name,url,title,targetId,kind,persist}]`; `browser.close({name})`/`tab.close()`; `browser.targets()` (существует, проекция ограничена); `tab.title()/url()/goto/evaluate(fn,...args)` (main world); `tab.run(fn|code,{args,timeout})` (первый аргумент `{tab,page,browser,wait,assert}`; args только для функций; code-string поддерживает top-level await; raw-методы `page.*` внутри run принимают timeout в **мс**); `tab.observe()` + `tab.id(n).click()`; `tab.click('text/…')` (Puppeteer-синтаксис; Playwright `:has-text` не поддерживается).
- Границы: eval-ядро (Bun, нет `window`) ≠ runtime `tab.run` (полный Bun/Node, «API isolation, not a security sandbox»; `fetch` в теле run — **fetch хоста Bun, не страницы** — проверено: CDP-событий от него нет, ECONNREFUSED приходит от процесса) ≠ страница. `tab.requests()` — request log вкладки (и на Chromium); `page.on('request'/'requestfailed'/'response')` внутри run **не срабатывают** (проверено: 0 событий) — использовать `tab.requests()` или CDP-сессию (`page.createCDPSession()` работает; события Network.* приходят; `Target.getTargets`/`Target.closeTarget` доступны).
- Ошибки/жизненный цикл: throw не закрывает вкладки; timeout и падение worker → reattach к новому worker **без перезагрузки страницы** (document-состояние живо; routes/emulation/init-scripts/element-ids/request log/HAR/run-globals сбрасываются — live-сообщение зафиксировано); cleanup — `browser.close` только своих.

### Документировано, но не выполнено live
- Отмена (user-interrupt) вызова; idle-close 1800 s; freeze at turn settle; WebSocket-abort через `allowed_domains`; `/browser`-переключатель на Linux.

### Расхождения «документировано» vs «проверено»
- Версия: план v2 — 18.20.2, фактически 18.21.0 (тег исходников доступен).
- Доки о main world для `page.*` в `tab.run` подтверждены проверкой (ранее ошибочно заявлено как расхождение — исправлено по R3).

### Блокер S04 (факты + варианты; «показать → закрыть» снят)
Факты: (а) показать окно — только при open (`headed:true`); (б) live-скрытие/показ окна managed Chromium на Linux отсутствует; (в) close+reopen теряет document, форму и localStorage (разные профили visible/hidden) — воспроизведено для основного случая «hidden-вкладка с challenge → показать» (раздел S04).
Варианты (для каждого: откуда берётся видимая страница / что сохраняется / что меняется):
1. **Старт сразу `headed:true`** (видимое окно с начала операции): видимая страница — та, что открыта (нет перехода hidden→visible); challenge/document/cookies сохраняются до close; требование «по умолчанию headless, показать при паузе» **меняется** на «окно открыто всё время ручной фазы»; окно остаётся перед пользователем до close (до 10 мин по бюджету). Работоспособность пути подтверждена (S03), но это изменение продукта — решение пользователя.
2. **Feature-request в oh-my-pi**: live show/hide для managed Chromium (на macOS WebKit есть: «an open of a live tab with `headed` set shows or hides it»). Видимая страница — исходная hidden-вкладка; сохраняется всё; требования не меняются, но зависит от внешнего проекта и срока.
3. **Двойной запуск (перезапуск challenge в видимом окне)**: видимая страница — новая (open `headed:true` той же URL); исходный document/challenge **не сохраняются** (страница заново, CAPTCHA заново); требуется изменение требования «сохранить challenge при показе» + гарантируемость повторного challenge (не для всех CAPTCHA). Требует отдельного решения пользователя.
4. **Другой движок (WebKit/ABKit)**: show/hide на Linux не заявлен (viewer — macOS), вне контракта (там — Chromium), отдельное решение.
Минимальный следующий шаг — проектное решение по S04 (без самостоятельного выбора IMPLEMENTER).

### Минимальная предлагаемая reader-policy (передача этапу 01/02; варианты проверены)
Уровни (сетевой не заменяется строковым — оба остаются):
- **Доменный слой (скил)**: scheme-политика — в `open`/`goto` попадают только `https:` URL, собранные скилом (разрешённый движок; разрешённый результат); `file:`/`data:`/`javascript:` не доходят до навигации (проверено, что сеть-слой их НЕ блокирует).
- **Сетевой слой (`allowed_domains`, проверено)**: абортирует subresource и top-level navigation к чужим хостам, включая назначения redirect; запросы на private-network адреса прерываются до отправки (контроль: без политики тот же запрос выходит).
- **Вкладка-поиск**: либо без allowlist (страница — инфраструктура движка, навигацию запускает только скил), либо с полным набором хостов движка; строгий `[google.com, www.google.com]` проверен: ядро результатов работает, теряются шрифты/JS/CSS/ads/telemetry (наблюдаемые хосты: `*.gstatic.com`, `googletagmanager.com`, `googleadservices.com`, `ep1.adtrafficquality.google`); полный набор хостов перечислить — задача этапа 04.
- **Вкладка-результат (недоверенное содержимое), два проверенных варианта:**
  - A: навигация без allowlist (URL задаёт скил после разрешения); защита от cross-host exfiltration страницы-результата отсутствует.
  - B: разрешить токен навигацией-пробой (чтение `tab.url()` после navigation — единственный проверенный способ, т.к. fetch/XHR Location/responseURL не читаются), затем открыть вкладку-результат с `allowed_domains=[хост результата (+www)]` и повторить навигацию на разрешённый URL; subresource exfiltration блокируется сетевым слоем (механизм проверен), цена — двойная навигация.
  - Не покрывается ни A ни B: exfiltration на разрешённый хост, DNS rebinding, untracked попапы (создаются, не в `browser.tabs()`), downloads (изолируются в каталог, не блокируются). Выбор A/B и состав allowlist — решение этапа 01/02.

### Ограничения, передаваемые дальше
- Google 2026: href органики — opaque `/goto?url=<token>`; разрешение только навигацией → `urlStatus: navigation_confirmed`; `div.g` отсутствует (адаптер по h3 + parent-ссылке; точный селектор — в 04).
- DDG: первый load до ~90 s (`domcontentloaded`+settle); контейнер `.result` отсутствует (`a.result__a` — 10).
- DE-регион: немецкий consent Google; cookie consent живёт в shared-профиле managed Chromium (повторный экран не показывается).
- Raw-методы `page.*` в `tab.run`: timeout в мс; `fetch` в теле run — хостовый; `page.on`-события не приходят — лог запросов через `tab.requests()`/CDP.
- Worker reattach сбрасывает request log/HAR — снимать log до операций, которые могут его сбросить.

## Передача следующему этапу

Прочитать: этот отчёт (S07-детали, S04-варианты, reader-policy), `spikes/omp-browser-search/runbook.md` (S00–S05 + повторные проверки R1–R4), `spikes/omp-browser-search/observations/observations.json` (признаки движков, failure-тексты, хосты). Доступны: bootstrap `spikes/omp-browser-search/bootstrap.js` (загрузчик + facade), fixtures. Требование к пользователю: проектное решение по S04 (варианты 1–4) и выбор reader-policy-варианта A/B — оба не зависят от друг друга; контракт 01 не начат.
