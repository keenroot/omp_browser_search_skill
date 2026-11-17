# STATE — OMP browser-search

## Актуальное решение пользователя (17 ноября 2026, после проверки 18.22.0)

- Видимый Chromium на время поисковой задачи разрешён при необходимости; допустим headed с начала задачи для сохранения страницы при ручном участии. GPU-ускорение отключить, если это возможно поддерживаемым способом.
- Применять `implementation_contracts/DECISION_01_VISIBLE_GPU.md`: закрыть R7, проверить новый S04 (headed → пауза → ручное действие → resume → cleanup), установить и доказать GPU-режим либо обоснованную недоступность отключения. Эти проверки пока НЕ выполнены.
- Старые результаты S04 ниже остаются историей прежнего требования live show/hide, а не блокером этого способа запуска. Контракт 00 автоматически не принят; ограничения reader-policy пользователь этим решением не принимал.

Обновлено: 2026-11-17, повторная проверка на **OMP 18.22.0** (бинарь обновлён 19:24): S00/S01 PASS, S04 — **та же FAIL дословно** (live-показ hidden-вкладки невозможен, close+reopen теряет state), redirect-проба под `allowed_domains` подтверждена (контролируемая страница); отчёт `implementation_reports/00-runtime.md` (раздел по версиям). Ранее: повторное ревью R1/R5/R6 закрыто повторными live-проверками.

## Последний завершённый контракт
- 00 — не завершён полностью: S00, S01, S02, S03, S05, S06, S07 = PASS; **S04 = FAIL** (и на 18.21.0, и на 18.22.0).
- 18.22.0 (повтор, 2026-11-17): S00/S01 PASS; S04 — live `browser.open({name, headed:true})` на живой hidden-вкладке → та же ошибка `bound to a different browser (headless hidden)`; close+reopen `headed:true` → `undefined`/`""`/`null` (document/форма/storage утеряны); два отдельных shared-процесса (`omp.browser.headless.profile` / `<profile>`); API show/hide отсутствует (browser: close/open/tab/tabs/targets; у вкладки 111 методов). Redirect-проба (Bun-сервер на 127.0.0.1:45672, 302 → example.com): назначение → `blocked by allowed_domains` до доставки, в request log; `net::ERR_BLOCKED_BY_CLIENT`. Статус контракта не изменился.
- S04 воспроизведён для основного случая (R2): hidden-вкладка с challenge (in-document + форма + localStorage) → live-показ невозможен (`bound to a different browser`), close+reopen `headed:true` теряет document/форму/storage. «Показать → закрыть» как решение **снят**.
- S07 (повторный раунд по R1/R5/R6): A/B переисполнена полной исполняемой ячейкой (failureText `blocked by allowed_domains` vs `net::ERR_CONNECTION_REFUSED`/200; loopback 127.0.0.1:45671 — порт не bad, ничего не слушало); **проба opaque Google `/goto` под строгим allowlist**: document-запрос только на хост движка, 302-назначение блокируется **до доставки** (содержимое не загружается), назначение читается из request log; проба потребляет страницу поиска (`chrome-error://chromewebdata/`); popup-ownership доказан по CDP `openerId` (scoped-close + контроль посторонней вкладки сохранилась); утверждение о private-network сужено: покрываются запросы к хостам **вне** `allowed_domains`, DNS rebinding разрешённых hostnames **не** покрывается (hostname-based, «not a sandbox», NOT_RUN).

## Текущий статус
- Реализации продукта ещё нет (`browser-search/` не создавался — контракт 00 ограничивается spikes).
- Контракт 01 не принят к старту: требуется дополнительная проверка по решению 01 (R7, новый S04, GPU) и отдельное решение по ограничениям reader-policy.

## Среда
- OMP **18.22.0** (`~/.local/bin/omp`; первоначальный прогон S00–S07 — 18.21.0, результаты по версиям разделены в отчёте); Eval JS = bundled Bun 1.4.4; managed Chromium = Chrome for Testing 150.0.7871.24 (`~/.omp/puppeteer/chrome/linux-150.0.7871.24`); Ubuntu, графический дисплей; модель — Qwen 3.8 27B Q5 (локальная).
- Исходники версии 18.21.0: github.com/can1357/oh-my-pi, тег v18.21.0 (исходники 18.22.0 не анализировались). Доки версии: omp://tools/eval.md, omp://tools/browser.md (параграф Managed Chromium в 18.22.0 сокращён; live show/hide для Chromium не заявлен, для WebKit — да).

## Проверенные команды/вызовы (воспроизводимо)
- `spikes/omp-browser-search/runbook.md` — точные Eval-вызовы S00–S05 + S07.1–S07.5 (исполняемые ячейки повторного раунда: A/B, redirect, /goto-проба, popup+openerId; все 14 JS-блоков проходят синтаксический разбор, блоки подписаны «исполняемая ячейка»/«фрагмент»).
- Быстрая smoke: `eval{js, reset:true, code:'%load <root>/spikes/omp-browser-search/bootstrap.js'}` → `{"ok":true,"lib":"00.1"}`; `browser.open({name:"s", app:"chromium", url:"https://example.com"})` → `tab.title()/tab.url()`.

## Публичный интерфейс (фиксировано 00)
- Загрузчик: один `%load` bootstrap-файла skill; facade — `globalThis.__spike` (шаблон; в 01 заменится на facade INTERFACES: search/read/resume/close).
- Browser: managed Chromium (`app:"chromium"`), headless по умолчанию; `headed:true` — только при open; вкладка сохраняется между вызовами; пауза = завершённый вызов + живая вкладка; cleanup = `browser.close({name})`/`tab.close()`; timeout и падение worker → reattach **без перезагрузки страницы** (document жив; request log/HAR/routes/emulation/run-globals сбрасываются).
- Данные: `tab.evaluate(fn,...args)` / `tab.run(fn,{args})` — точная передача строк и структур; `page.evaluate` в run и `tab.evaluate` — main world (задокументировано, проверено); `frame.evaluate` — isolated world (задокументировано, проверено с положительным контролем); тело `tab.run` не видит замыкание ячейки — данные через `{args:[…]}`; шаги после `browser.open` — в одном `tab.run` (иначе `Tab … is busy`).
- Сеть: request log — `tab.requests()` (`failureText` различает policy-аборт и сетевую ошибку; запись заблокированного redirect-назначения содержит полный URL); CDP-сессия в run доступна (`page.createCDPSession`; Network.*/Target.*); `TargetInfo.openerId` — ownership попапа; `page.on`-события и `fetch` в теле run — не страницы (не использовать).

## Нерешённые вопросы (решения пользователя)
1. **Новый S04/GPU:** пользователь разрешил headed на время задачи при необходимости. Проверить workflow и отключение GPU по решению 01; live show/hide больше не обязательно, автоматический перезапуск challenge не разрешён. Отдельно закрыть R7 загрузчика.
2. **Reader-policy** (этап 01/02): цепочка разрешения ссылок проверена (строгий allowlist движка → проба `tab.goto(opaque)` с блокировкой назначения до доставки → чтение назначения из log → вкладка-результат с allowlist хоста назначения). Принять остаточные риски: DNS rebinding разрешённых hostnames (hostname-based, «not a sandbox»), exfiltration на разрешённый хост, untracked попапы (JS из страницы-результата — NOT_RUN), downloads; состав allowlist вкладки-поиска (строгий [google.com, www.google.com] проверен: ядро работает, теряются шрифты/JS/CSS/ads; полный набор хостов — этап 04).
3. Google 2026: href = opaque `goto?url=<token>` (без `target=_blank`) → разрешение пробной навигацией + чтение назначения из request log; селектор органики (h3-основной) — в 04.
4. DDG: первый load до 90 s; контейнер `.result` отсутствует (`a.result__a`).
5. Попапы: не в `browser.tabs()`; cleanup — только по доказанному `openerId` (проверено с контролем).
6. DE-регион: немецкий consent Google; cookie consent живёт в shared-профиле.
