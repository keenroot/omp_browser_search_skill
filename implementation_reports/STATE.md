# STATE — OMP browser-search

Обновлено: 2026-11-16, после CONTRACT_00 (отчёт `implementation_reports/00-runtime.md`, статус BLOCKED по S04).

## Последний завершённый контракт
- 00 — не завершён полностью: S00, S01, S02, S03, S05, S06, S07 = PASS; S04 = FAIL (нет live-скрытия окна managed Chromium на Linux; challenge headless-вкладки при показе окна не сохраняется — разные профили visible/hidden). Требует проектного решения пользователя (варианты в отчёте 00, «Блокер S04»).

## Текущий статус
- Реализации продукта ещё нет (`browser-search/` не создавался — контракт 00 ограничивается spikes).
- Следующий контракт: 01, но старт — после решения пользователя по S04 (или явного разрешения начать 01, если блокер S04 к этапу 01 не относится).

## Среда
- OMP 18.21.0 (`~/.local/bin/omp`); Eval JS = bundled Bun 1.4.4; managed Chromium = Chrome for Testing 150.0.7871.24 (`~/.omp/puppeteer/chrome/linux-150.0.7871.24`); Ubuntu, графический дисплей; модель — Qwen 3.8 27B Q5 (локальная).
- Исходники версии: github.com/can1357/oh-my-pi, тег v18.21.0. Доки версии: omp://tools/eval.md, omp://tools/browser.md.

## Проверенные команды/вызовы (воспроизводимо)
- `spikes/omp-browser-search/runbook.md` — точная последовательность Eval-вызовов S00–S05 с фактическими результатами.
- Быстрая smoke: `eval{js, reset:true, code:'%load spikes/omp-browser-search/bootstrap.js'}` → `{"ok":true,"lib":"00.1"}`; `browser.open({name:"s", app:"chromium", url:"https://example.com"})` → title/url через `tab.title()/tab.url()`.

## Публичный интерфейс (фиксировано 00)
- Загрузчик: один `%load` bootstrap-файла skill; facade — `globalThis.__spike` (шаблон; в 01 заменится на facade INTERFACES: search/read/resume/close).
- Browser: managed Chromium (`app:"chromium"`), headless по умолчанию; `headed:true` — только при open; вкладка сохраняется между вызовами; пауза = завершённый вызов + живая вкладка; cleanup = `browser.close({name})` / `tab.close()`; timeout → reattach без перезагрузки страницы.
- Данные: `tab.evaluate(fn,...args)` / `tab.run(fn,{args})` — точная передача строк и структур; code-string + args запрещён.

## Нерешённые вопросы
1. S04: выбор варианта (show→close как поток / feature-request в oh-my-pi / другой движок) — решение пользователя.
2. Google 2026: href = `google.com/goto?url=<opaquetoken>` → URL разрешается только navigation; селектор органики (h3-основной) проверить в 04.
3. DDG: первый load до 90 s; контейнер `.result` отсутствует (ссылки `a.result__a`).
4. `allowed_domains` не покрывает `file:`/`data:` — scheme-политика доменного слоя обязательна (01/02).
5. Расхождение док: `page.evaluate` и `tab.evaluate` — один main world (доки: isolated world); popup не отслеживается `browser.tabs()`.
