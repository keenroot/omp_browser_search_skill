# Отчёт CONTRACT_00

Статус: BLOCKED
Дата: 2026-11-16
Среда: OMP 18.21.0 (бинарь `~/.local/bin/omp`); JS-ядро Eval — bundled Bun 1.4.4 (node-совместимость v26.3.0); managed Chromium — Chrome for Testing 150.0.7871.24 (`~/.omp/puppeteer/chrome/linux-150.0.7871.24`); ОС Ubuntu, x86_64, графический дисплей. Модель для поведенческих проверок: Qwen 3.8 27B Q5 (локальная, в этой же сессии OMP). Ручное участие пользователя: да (S03, подтверждено).

Источники: документация, встроенная в установленную версию (omp://tools/eval.md, omp://tools/browser.md); исходники версии — тег `v18.21.0` (коммит 6f03614d) в `github.com/can1357/oh-my-pi`, доступен. Подмена main не применялась. Отличие от плана v2: план фиксировал локальную версию 18.20.2; фактически установлена 18.21.0.

## Результат

Минимальный путь «локальный JS-файл → JS Eval → Chromium OMP → структурированный результат» работает: `%load` файла вне cwd с относительными импортами, managed Chromium (headless и visible), точная передача строк/структур, сохранение вкладки и состояния между вызовами Eval с ручным вводом пользователя, безопасные ошибки и cleanup, живые наблюдения Google и DuckDuckGo, проверенная сеть-политика `allowed_domains`. Единственная непройденная проверка — S04: у managed Chromium на Linux нет поддерживаемого способа скрыть окно живой вкладки без сброса страницы (видимый и скрытый shared-браузеры — разные экземпляры с разными профилями), поэтому «показать окно, сохранив challenge-страницу headless-вкладки» невозможно; требуется проектное решение (см. «Решения и ограничения»).

## Изменённые файлы

- `spikes/omp-browser-search/bootstrap.js` — минимальный проверенный bootstrap (facade `globalThis.__spike`), шаблон загрузчика скила.
- `spikes/omp-browser-search/spike-lib/lib.js` — доверенный хелпер; доказательство относительного импорта от каталога скрипта.
- `spikes/omp-browser-search/fixtures/manual-pause.html` — управляемый тестовый экран для ручного ввода (S03/S04).
- `spikes/omp-browser-search/fixtures/popup.html`, `download.html`, `spike-payload.txt` — экраны для проверки новых окон и скачиваний (S07).
- `spikes/omp-browser-search/runbook.md` — точная последовательность вызовов OMP для S00–S05 с фактическими результатами.
- `spikes/omp-browser-search/observations/observations.json` — обезличенные признаки (query — только отпечаток; без cookies, DOM, токенов).
- `spikes/omp-browser-search/observations/downloads/spike-download.txt` — артефакт проверки скачивания.
- `/tmp/<trace>/` — копия bootstrap+lib вне cwd для S00 (временная).
- `implementation_reports/STATE.md` — создан (не существовал).

## Проверки

| ID | Команда/действие | Фактический результат | PASS/FAIL/NOT_RUN |
|---|---|---|---|
| S00 | `eval{reset:true, "%load /tmp/<trace>/bootstrap.js"}` + вызов facade в следующей ячейке | `{"ok":true,"lib":"00.1"}`; `./spike-lib/lib.js` разрешён от каталога скрипта (в cwd `spike-lib/` нет — проверено `fs.existsSync`); facade жив в следующей ячейке | PASS |
| S01 | `browser.open({name:"spike01", app:"chromium", url:"https://example.com"})`; `tab.title()`, `tab.url()`, `tab.evaluate(ua)`; `browser.close` | `Opened ... on headless browser (hidden, shared)`; title `Example Domain`; url `https://example.com/`; UA `Chrome/150` = установленный Chrome for Testing 150.0.7871.24; после close — `[]` | PASS |
| S02 | Строки (кавычки 2 вида, Unicode/emoji/CJK, `\n`, backtick, `${}`, `\`) через `tab.evaluate(fn, arg)` и `tab.run(fn,{args})`; структурированный объект; зондирование границ | Точный roundtrip (len 83, eq:true) в обоих каналах; объект без искажений; tab.run имеет полный Bun/Node runtime; глобальные eval-ячейки в run не видны; страница Bun не видит; code-string+args бросает до запуска. **Расхождение с доками**: `page.evaluate` и `tab.evaluate` делят main world (глобалы видны в обе стороны), а не «isolated world» | PASS |
| S03 | Вызов A: open `manual-pause.html` с `headed:true`, маркер в localStorage, возврат pause-результата; **пользователь ввёл `K3R7Q` и отправил форму** (координация через `ask`); вызов B: чтение полей | Вызов A завершился, вкладка сохранилась (`visible, shared`); пользователь подтвердил ввод; вызов B прочитал `marker:"K3R7Q"`, `status:"true"`, маркер openedAt из вызова A на месте. Это не live-проверка CAPTCHA | PASS |
| S04 | Показать окно (работает, S03); скрыть: `browser.open({name, headed:false})`; close+reopen той же страницы | Скрыть живую вкладку нельзя: `Tab "spike03" is bound to a different browser (headless visible). Close it first.` Close+reopen: форма сброслена, **localStorage потерян** (разные профили visible/hidden экземпляров). Поддерживаемого live-скрытия нет (подтверждено чтением исходников бинарника: `ZNt` — только webkit; `nDt` — закрывает только headless-kind; changelog «Chromium tabs still change mode with the next open») | FAIL |
| S05 | throw в `evaluate` на своей вкладке при чужой открытой; timeout 1 s на sleep 5 s; `browser.close` своих вкладок | Throw: обе вкладки живы. Timeout: ошибка «reattached the tab to a new worker without reloading its page»; чужая вкладка цела; `window.__preError==="alive"` — страница не перезагружалась. Свои вкладки освобождены, `tabs()==[]` | PASS |
| S06 | Google: `google.com/search?q=…` (отпечаток запроса: len 28, sum 905); DDG: `duckduckgo.com/?q=…`; чтение публичной страницы | Google (DE-регион): consent-экран («Alle ablehnen»/«Alle akzeptieren»), автоматически нажат «Alle ablehnen» (однозначный reject-all); органика: 10 h3, `div.g` не существует в layout 2026; ссылки — `https://www.google.com/goto?url=<opaquetoken>` (URL в href нет); follow одного goto → `https://www.selenium.dev/` (title «Selenium», 2998 символов текста — публичная страница прочитана). DDG: 1-я попытка `net::ERR_TIMED_OUT` (60 s), 2-я — успех (90 s, domcontentloaded+3 s): 10 ссылок `a.result__a`, 7 h3, контейнер `.result` не найден; блокировок/consent нет. Живое наблюдение обоих движков есть | PASS |
| S07 | `allowed_domains:["example.com","www.example.com"]`: fetch на чужой хост, на 127.0.0.1:1, на разрешённый; top-level goto на недопустимый хост; goto `javascript:`/`data:`/`file:`; top-level redirect; `window.open`/`target=_blank`; downloads-dir | Проверено: fetch httpbin.org → abort; fetch 127.0.0.1:1 → abort **до отправки (реальный локальный сервис не затрагивался)**; fetch example.com → 200; top-level goto google.com с allowed_domains → `ERR_BLOCKED_BY_CLIENT`; `javascript:` → `ERR_ABORTED`; `data:` и `file:` (даже при allowed_domains) → разрешены; `google.com` → `www.google.com/` (финальный URL наблюдается); popup не создаёт управляемых вкладок (`browser.tabs()` не меняется); download лёг в указанный каталог (16 B, содержимое совпало); `waitForDownload` возвращает объект с `suggestedFilename: string`. Private-network защита — сетевая (network manager), не строковый фильтр; scheme-проверка `file:`/`data:` нужна **сверх** неё, а не вместо | PASS |

Live-проверки: запрос — нейтральный технический (текст не публикуется; отпечаток в observations.json), оба движка, наблюдаемые URL — `www.google.com/search` и `duckduckgo.com/?q=…`, существенные результаты — выше; факт ручного участия — пользователь ввёл маркер `K3R7Q` в показанном окне и подтвердил через `ask`. Доменные секреты, cookies и полный DOM не публикуются.

## Решения и ограничения

### Проверенное (выполнено)
- Загрузчик: `%load <абс путь>`; относительные импорты разрешаются от каталога скрипта; состояние сохраняется между ячейками; `reset:true` = свежее ядро.
- Подписи: `browser.open({name, app:"chromium", url, wait_until, timeout, headed, allowed_domains, downloads})`; `browser.tabs()` → `[{name,url,title,targetId,kind,persist}]`; `browser.close({name})` / `tab.close()`; `tab.title()`, `tab.url()`, `tab.goto(url,{timeout})`, `tab.evaluate(fn,...args)` (main world), `tab.run(fnOrCode,{args,timeout})` (первый аргумент `{tab,page,browser,wait,assert}`; args только для функций; code-string поддерживает top-level await), `tab.observe()` + `tab.id(n).click()`, `tab.click('text/…')` (Puppeteer-синтаксис + `text/`; Playwright `:has-text` **не** поддерживается).
- Границы: eval-ядро (Bun, нет `window`) ≠ runtime tab.run (полный Bun/Node, «API isolation, not a security sandbox») ≠ страница (нет Bun). `tab.evaluate` и `page.evaluate` — один main world.
- Ошибки/жизненный цикл: throw не закрывает вкладки; timeout → reattach к новому worker **без перезагрузки страницы** (document-состояние живо; routes/emulation/init-scripts/element-ids/run-globals сбрасываются); `browser.close` освобождает только свои.

### Документировано, но не выполнено live
- Отмена (user-interrupt) вызова и cleanup при ней; crash renderer (worker пересоздаётся, страница перезагружается); idle-close 1800 s; freeze at turn settle; abort WebSocket через allowed_domains (тот же network manager, проверялся только HTTP fetch); действие `/browser headless|visible` на Linux (проверено по исходникам: webkit-only live-переключение; Chromium — «next open»). Не исполнялось, потому что требует прерывания пользователя/смены сессионной настройки.

### Расхождения «документировано» vs «проверено»
1. Доки: прочие Puppeteer evaluations на Chromium — isolated world. Проверено: main world общий с `tab.evaluate`.
2. Доки: `headed` — «override browser.headless for this open». Проверено: повторный open живой вкладки с другим `headed` отклоняется (вкладка привязана к экземпляру браузера).
3. Plan v2: версия 18.20.2; фактически 18.21.0 (тег исходников доступен).

### Блокер S04 (факты + варианты)
Факты: (а) показать окно — можно только при open (`headed:true`); (б) скрыть живое окно managed Chromium на Linux — нет поддерживаемого механизма; (в) close+reopen теряет и в-документное состояние, и localStorage (visible/hidden — разные профили); (г) headless-страница с challenge не может быть «показана» без потери challenge.
Минимальный следующий шаг — проектное решение (не выбираю сам):
1. Принять поток «показать → пользователь действует → закрыть вкладку (окно исчезает вместе с ней)»: окно остаётся открытым на всё ручное ожидание (до 10 мин по бюджету), страница не сбрасывается; S04 пересчитать под это решение.
2. Запросить в oh-my-pi live show/hide для managed Chromium (на macOS WebKit уже есть).
3. Другой движок (WebKit/ABKit) — вне контракта (там show/hide на Linux не заявлен), требует отдельного решения.

### Ограничения, передаваемые дальше
- Google 2026: href органики — `google.com/goto?url=<opaquetoken>`; URL результата разрешается только navigation (→ `urlStatus: navigation_confirmed`); `div.g` отсутствует — адаптер строить по h3 + parent-поиску ссылки (конкретный селектор оставить непроверенным до live-успеха этапа 04).
- DDG: первый load может требовать ~90 s (`domcontentloaded` + settle); контейнер `.result` отсутствует, ссылки — `a.result__a`.
- DE-регион: немецкий consent Google; «Alle ablehnen» = однозначный reject-all.
- `allowed_domains` не покрывает `file:`/`data:` — scheme-политика доменного слоя обязательна сверх сетевого.
- Popups (`window.open`, `target=_blank`) не отслеживаются `browser.tabs()`.
- Ожидание пользователя не держит Eval-вызов: пауза = завершённый вызов + сохранённая вкладка (S03) — совпадает с договорённостью INTERFACES.

## Передача следующему этапу

Прочитать: этот отчёт (разделы «Решения и ограничения», «Проверки»), `spikes/omp-browser-search/runbook.md` (вызовы S00–S05), `spikes/omp-browser-search/observations/observations.json` (признаки движков и сети-политики). Доступны: bootstrap `spikes/omp-browser-search/bootstrap.js` (загрузчик + facade), fixtures для ручных пауз. Требование к пользователю: проектное решение по S04 (варианты выше); до решения контракт 01 может начаться, если блокер S04 считается принимаемым для этапа 01 (схема/конфиг/бюджеты от него не зависят), — решение за пользователем. `implementation_reports/STATE.md` обновлён.
