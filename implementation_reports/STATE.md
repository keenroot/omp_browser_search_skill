# STATE — OMP browser-search

Обновлено: 2026-11-17, переработка CONTRACT_00 по ревью `00-review.md` (R1–R4 закрыты проверками, отчёт `implementation_reports/00-runtime.md`).

## Последний завершённый контракт
- 00 — не завершён полностью: S00, S01, S02, S03, S05, S06, S07 = PASS; **S04 = FAIL**.
- S04 воспроизведён для основного случая (R2): hidden-вкладка с challenge (in-document + форма + localStorage) → live-показ невозможен (`bound to a different browser`), close+reopen `headed:true` теряет document/форму/storage. «Показать → закрыть» как решение **снят** (не решает показ исходной headless-страницы).
- S07 усилен (R1): policy-аборт `allowed_domains` доказан A/B через `tab.requests()` (failureText `blocked by allowed_domains` vs `net::ERR_CONNECTION_REFUSED`/200 без политики; loopback 127.0.0.1:45671, порт не bad, ничего не слушало — реальные внутренние сервисы не затрагивались); назначения redirect покрываются; попапы: `_blank` создаёт target (CDP-diff), не в `browser.tabs()`; opaque-токены Google разрешаются только навигацией; reader-policy A/B описана с верификацией.

## Текущий статус
- Реализации продукта ещё нет (`browser-search/` не создавался — контракт 00 ограничивается spikes).
- Контракт 01 не принят к старту: требуется проектное решение пользователя (S04-варианты + reader-policy A/B).

## Среда
- OMP 18.21.0 (`~/.local/bin/omp`); Eval JS = bundled Bun 1.4.4; managed Chromium = Chrome for Testing 150.0.7871.24 (`~/.omp/puppeteer/chrome/linux-150.0.7871.24`); Ubuntu, графический дисплей; модель — Qwen 3.8 27B Q5 (локальная).
- Исходники версии: github.com/can1357/oh-my-pi, тег v18.21.0. Доки версии: omp://tools/eval.md, omp://tools/browser.md.

## Проверенные команды/вызовы (воспроизводимо)
- `spikes/omp-browser-search/runbook.md` — точные Eval-вызовы S00–S05 + повторные проверки R1–R4 (A/B сеть, redirect, popup-diff, goto-разрешение) с фактическими результатами.
- Быстрая smoke: `eval{js, reset:true, code:'%load spikes/omp-browser-search/bootstrap.js'}` → `{"ok":true,"lib":"00.1"}`; `browser.open({name:"s", app:"chromium", url:"https://example.com"})` → `tab.title()/tab.url()`.

## Публичный интерфейс (фиксировано 00)
- Загрузчик: один `%load` bootstrap-файла skill; facade — `globalThis.__spike` (шаблон; в 01 заменится на facade INTERFACES: search/read/resume/close).
- Browser: managed Chromium (`app:"chromium"`), headless по умолчанию; `headed:true` — только при open; вкладка сохраняется между вызовами; пауза = завершённый вызов + живая вкладка; cleanup = `browser.close({name})`/`tab.close()`; timeout и падение worker → reattach **без перезагрузки страницы** (document жив; request log/HAR/routes/emulation/run-globals сбрасываются).
- Данные: `tab.evaluate(fn,...args)` / `tab.run(fn,{args})` — точная передача строк и структур; `page.evaluate` в run и `tab.evaluate` — main world (задокументировано, проверено); `frame.evaluate` — isolated world (задокументировано, проверено с положительным контролем).
- Сеть: request log — `tab.requests()` (`failureText` различает policy-аборт и сетевую ошибку); CDP-сессия в run доступна (`page.createCDPSession`; Network.*/Target.*); `page.on`-события и `fetch` в теле run — не страницы (не использовать).

## Нерешённые вопросы (решения пользователя)
1. **S04** (блокер контракта 00): (1) старт сразу `headed:true` — меняет требование «headless по умолчанию, показать при паузе»; (2) feature-request live show/hide в oh-my-pi; (3) перезапуск challenge в видимом окне — меняет требование «сохранить challenge» и не для всех CAPTCHA гарантируем; (4) WebKit — show/hide на Linux не заявлен, вне контракта.
2. **Reader-policy** (этап 01/02): A — вкладка-результат без allowlist vs B — разрешение навигацией-пробой + allowlist хоста результата (двойная навигация); вкладка-поиск — без allowlist либо полный набор хостов движка (Google: наблюдаемые `*.gstatic.com`, `googletagmanager.com`, `googleadservices.com`, `ep1.adtrafficquality.google`; полный набор — этап 04).
3. Google 2026: href = opaque `goto?url=<token>` → разрешение только навигацией (`urlStatus: navigation_confirmed`); селектор органики (h3-основной) — в 04.
4. DDG: первый load до 90 s; контейнер `.result` отсутствует (`a.result__a`).
5. Попапы untracked (создаются, не в `browser.tabs()`, cleanup не закрывает) — учесть в 01/02.
6. DE-регион: немецкий consent Google; cookie consent живёт в shared-профиле.
