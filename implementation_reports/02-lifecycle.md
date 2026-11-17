# Отчёт CONTRACT_02

Статус: PASS IMPLEMENTER (C02-R1–R3 исправлены; ожидает повторного ревью)
Дата: 2026-11-18
Среда: OMP 18.22.0, JS Eval — bundled Bun 1.4.4; managed Chromium (Chrome for Testing), графический дисплей; Ubuntu, x86_64; unit-тесты — Node v24.13.0. Модель для поведенческих проверок — Qwen 3.8 27B Q5 в этой же сессии OMP.

## Результат

Реализованы общий browser adapter и lifecycle: собственные именованные вкладки (не более двух на task), проверка ownership по имени и `targetId`, `allowed_domains` для каждого хоста, отказ от `file:`/`data:`/`javascript:`/credentials/private-адресов до первого перехода, обработка redirect/new-window через проверенные механизмы 00, ограниченное ожидание страницы и чтение DOM готовым скриптом. Пауза `needs_user_action` сохраняет вкладку и ограниченное состояние операции; `resume` проверяет срок, вкладку и документ, не делает submit/reload, а повтор завершённой операции возвращает сохранённый итог. `close`, cancel, TTL и timeout освобождают только свои вкладки; ошибка закрытия сохраняется как диагностика и не заменяет исходную ошибку.

Live-проверки B00–B07 пройдены на итоговом коде. B01/B02/B03 выполнены с реальной паузой между Eval-вызовами и ручным вводом `V4X9Q`/Send в видимом окне. Поисковые парсеры, reader и продуктовые engine-адаптеры не реализовывались; bootstrap по-прежнему честно возвращает `adapter_unavailable` для `search`/`read`.

## Изменённые файлы

- `browser-search/src/browser.js` — browser adapter: политика URL/host allowlist, открытие и закрытие собственных вкладок, `tab.run`-навигация с deadline, чтение ограниченного DOM-снимка, ожидание состояния, redirect/popup-проверки, stale-tab, TTL/cleanup.
- `browser-search/src/lifecycle.js` — per-task browser state, переходы операции `running/waiting_user/done`, безопасная запись cleanup-ошибки.
- `browser-search/src/detectors.js` — детекторы ручного действия по явным DOM-признакам; слово «captcha» в тексте не считается признаком; нераспознанный экран не кликается.
- `browser-search/src/facade.js` — владение task/browser-ресурсами, busy-lock, `operation_in_progress`, stale-tab проверка при resume, cleanup после операции, async TTL-sweep с освобождением вкладок, close при ошибке cleanup.
- `browser-search/src/state.js`, `src/registry.js`, `src/errors.js`, `src/version.js` — browser state в task, async sweep/create с `onRelease`, новые машинные коды, лимиты вкладок/таймаутов, `LIB_VERSION=02.0`.
- `browser-search/bootstrap.js` — передаёт `globalThis.browser` в facade; capabilities `["core","browser"]` без engine/reader.
- `browser-search/references/interface.md` — lifecycle, ownership, сетевые пределы, детекторы, лимиты, коды, `browserAdapter` в контексте адаптеров.
- `browser-search/test/browser.test.js`, `testing/fake-browser.js` — unit-проверки B00/B04–B07, ownership, policy, timeout, TTL, close.
- `browser-search/testing/live-adapter.js`, `live-manual.js`, `live-b04.js` — воспроизводимые live-сценарии B00/B01–B06.
- `implementation_reports/02-lifecycle.md`, `implementation_reports/STATE.md`.

## Проверки

Команда unit/lifecycle-проверок: `cd browser-search && node --test` → `tests 59`, `pass 59`, `fail 0` (добавлены регрессии C02-R1–R3).

| ID | Команда/действие | Фактический результат | PASS/FAIL/NOT_RUN |
|---|---|---|---|
| B00 | Unit: `B00 adapter opens…`, `B00 a pre-existing name…`; live `runAdapterChecks` (managed Chromium, `allowed_domains:["fixture.test"]`, control tab `c02-control`) | Unit: `app:"chromium"`, `headed:false`, `allowed_domains:["fixture.test"]`, `persist:true`, имя `ompbs-…`; занятое имя не захватывается (взят суффикс `-2`). Live: own tab открыт, `page.href=https://fixture.test/form`; control `c02-control` жив с тем же `targetId`; own tab закрыт, control остался; `finalTabs=[]` после cleanup | PASS |
| B01 | Live `live-manual.js`: headed start → `needs_user_action`; пользователь ввёл `V4X9Q` и нажал Send в видимом окне; `resume` | `resume` → `status:"ok"`, тот же `operationId`; `lastMarker:"V4X9Q"`, текст страницы содержит `submitted`; `documentKey` и `timeOrigin` совпадают с паузой (без reload); own вкладка закрыта, control `c02-manual-control` жив; после отдельного закрытия control `browser.tabs()` — `[]` | PASS |
| B02 | Live: `resume` до действия пользователя (после первого pause) | `status:"needs_user_action"`, `operationId` тот же, `pending` тот же; `lastMarker:""`; `documentKey`/`timeOrigin` те же; обе вкладки на месте; `resumeCalls=1` | PASS |
| B03 | Live: повторный `resume` уже завершённой операции; unit replay | `status:"ok"`, тот же `operationId`; `engine.resumeCalls` не изменился (2→2), вкладки не менялись; budget не сброшен | PASS |
| B04 | Live `live-b04.js`: неверный `o_…`, TTL +601 s, внешнее закрытие вкладки, route delay с timeout; unit timeout | Неверный id → `unknown_operation`; TTL → `expired_operation`, engine resume 0, tabs `[]`; потерянная вкладка → `stale_tab`, tabs `[]`; timeout → `code:"timeout"`, `timeout:true`, elapsed ≈0.2 s, tabs `[]` | PASS |
| B05 | Live close + повтор; unit close при pending, close failure, foreign target | Live: `close` → `ok`, повторный `close` → `ok`/`closed:false`, control жив. Unit: pending close → `pendingCancelled:true`, своя вкладка закрыта; ошибка close → `retryable`, повтор успешен; чужой `targetId` не закрывается; ошибка cleanup не меняет `navigation_error: original failure` | PASS |
| B06 | Live `runAdapterChecks`; raw redirect probe; unit policy/redirect/popup | `file:`, `data:`, `javascript:`, `http://127.0.0.1:1/`, `http://localhost/` → `policy`, `browser.tabs()` не изменился; хост вне allowlist → `navigation_blocked`; redirect на `http://127.0.0.1:1` → `navigation_blocked`, `stage:"redirect"`, `blockedRequests:1`, вкладка закрыта; raw log: `…/redir` 302, назначение `http://127.0.0.1:1/secret` — `blocked by allowed_domains` (document, без status), `goto` → `net::ERR_BLOCKED_BY_CLIENT`; popup по клику закрыт только по `openerId`, control жив | PASS |
| B07 | Unit: concurrent same-task search, two-tab cap, budget pause/resume; live budget после resume | Второй вызов того же task → `operation_in_progress`, первый не прерван; третья вкладка → `tab_capacity`; budget после pause/resume: `remainingSearches:2`, `remainingReads:6`, `remainingTextChars:48000` (тот же, что до pause) | PASS |

Live-команды (OMP JS Eval, `reset:true` для чистого ядра):

```js
// bootstrap
%load <repo>/browser-search/bootstrap.js
// {"ok":true,"lib":"02.0","schemaVersion":1,"capabilities":["core","browser"],...}

// B00/B05/B06
const m = await import("file://<repo>/browser-search/testing/live-adapter.js");
await m.runAdapterChecks({ browser, headed: false });

// B01/B02/B03 — startManual, resumeManual (пауза между Eval-вызовами),
// затем resume после подтверждения пользователя и повторный resume.
// B04
const b = await import("file://<repo>/browser-search/testing/live-b04.js");
await b.runB04({ browser });
```

Ключевые live-наблюдения:

- B00: `{ok:true, name:"ompbs-c02f1a2b-…-search0-1", controlAlive:true, ownTabCount:1}`; `page.href=https://fixture.test/form`.
- B02: `{status:"needs_user_action", sameOperation:true, sameDocumentKey:true, sameTimeOrigin:true, lastMarker:"", resumeCalls:1}`.
- B01: `{status:"ok", sameOperation:true, lastMarker:"V4X9Q", lastText:"…submitted", sameDocumentKey:true, sameTimeOrigin:true, tabsAfter:["c02-manual-control"]}`.
- B03: `{status:"ok", sameOperation:true, resumeUnchanged:true, close.status:"ok", finalTabs:[]}`.
- B04: `unknown_operation` → `expired_operation` (tabs `[]`) → `stale_tab` (tabs `[]`) → `timeout` (tabs `[]`).
- B06: `tabsUnchanged:true`; redirect `{code:"navigation_blocked", stage:"redirect", destination:"http://127.0.0.1:1", blockedRequests:1}`; popup click `{closed:[{target:"http://127.0.0.1:1",blocked:true}], blocked:["http://127.0.0.1:1"]}`; control `c02-control` жив.
- Bootstrap без движков: `search({query:"x"})` → `failed/adapter_unavailable`, `taskId:null`, `tabsBefore=0`, `tabsAfter=0`.

## Исправления по ревью C02-R1–R3

- **C02-R1 (lock/pending cleanup).** `search` теперь запоминает, приобрёл ли он `task.busy`, и выполняет `releaseExceptPending`/`endOperation` только при владении. `releaseExceptPending` сохраняет slot операции, записанной в `task.pending`, даже если cleanup вызван без operation-объекта. Отказ `operation_pending` и `operation_in_progress` не меняет вкладки и не снимает чужой lock. Регрессии: `C02-R1 a rejected search preserves the pending tab and resume` (вкладка 1→1, resume возвращает ту же паузу, не `stale_tab`) и `C02-R1 a rejected concurrent search does not clear the owner lock or tabs` (busy остаётся true, третий вызов тоже `operation_in_progress`, после release первый завершается и закрывает свою вкладку).
- **C02-R2 (failed replacement).** При замене адреса `openTab` больше не игнорирует результат `closeSlot`: retryable/error закрытия возвращает `close_failed`/`stage:"replace"`, не открывает новую вкладку и не перезаписывает запись. Старый `targetId` сохраняется для повторного cleanup; повторный отказ не обходит cap. Регрессии: `C02-R2 a failed replacement keeps the old tab tracked for cleanup` (2 отказа, `browser.tabs=1`, `task.browser.tabs=1`, после снятия ошибки `releaseTabs` закрывает и оставляет 0) и `C02-R2 replacement never closes a foreign target with a reused name` (чужой `targetId` не закрывается, новая запись открывается отдельно; `releaseTabs` закрывает только свою вкладку).
- **C02-R3 (blocked subresource ≠ redirect).** `navigate` очищает request log текущей навигации (`tab.clearRequests`, fallback — baseline), определяет **загруженный** main document по ответу с URL финального документа и статусом 2xx/4xx/5xx/304 (fragment не отправляется), а `navigation_blocked/stage:"redirect"` возвращает только при отсутствии такого ответа/заблокированном main document. HTTP 403/429/503 — загруженная страница, а не отказ навигации: вкладка остаётся, `readPage`/детектор доступны, `challenge DOM` классифицируется как пауза. Блокировки CSS/script/iframe сохраняются как `navigation.blockedSubresources` (origin + resourceType, ≤5), allowlist не ослабляется. Fake больше не выводит финальный URL из production-эвристики: `gotoFinalUrl` задаёт результат навигации независимо, а `requestsOnGoto` — текущий request log. Регрессии: stylesheet, iframe-document, загруженные main 403/429/503 с blocked iframe и challenge DOM (вкладка 1, `readPage.ok`, детектор challenge), 403 без iframe, старая запись до навигации, существующий main-redirect; live managed Chromium: main 200 + CSS/iframe `ok:true`/`blockedSubresources`, main 403 + iframe `ok:true`/`hasChallengeWidget:true`, отдельный redirect по-прежнему `navigation_blocked`/`destination:"http://127.0.0.1:1"`.

R1/R2 воспроизведены детерминированно через `createFakeBrowser` и fake clock (живой browser для этих веток не требуется). R3 дополнительно проверен live на контролируемой странице; внутренние службы не затрагивались.

## Решения и ограничения

- **Запуск и GPU.** Вкладки открываются через managed Chromium `app:"chromium"`, `headed` по умолчанию `true`, `persist:true`; `argv` не передаётся. По `DECISION_01_VISIBLE_GPU.md` отключение GPU в managed-режиме — **UNAVAILABLE** (доказательства в `01-visible-gpu.md`); фактический режим — аппаратный GPU. Заявление «GPU отключён» не делается. Live show/hide не используется: headed с начала задачи.
- **Сетевой контроль.** `assessUrl` отклоняет запрещённые схемы/адреса до `browser.open`/`goto`; вкладка получает `allowed_domains` проверенного хоста; redirect на другой хост блокируется сетевым manager до доставки, назначение читается из request log. Это host allowlist, не sandbox: DNS rebinding разрешённого hostname, запросы подресурсов на разрешённые хосты и popup без `openerId` не покрываются полностью. `window.open` при загрузке дал target без `openerId`; такой target не закрывается (правило 00: без ownership не трогать). TLS validation не отключалась (`insecure` не передаётся).
- **Владение и вкладки.** Имя включает facade nonce, полный task hex, slot и seq; перед open проверяется отсутствие имени, после open хранится `targetId`. Закрытие только при совпадении name+targetId. Task имеет не более двух вкладок и одну ожидающую операцию; параллельная операция того же task отклоняется `operation_in_progress`.
- **Пауза/resume.** `resume` не делает submit/reload; проверяет срок, ownership вкладки и текущий документ, затем повторно классифицирует страницу. Если действие не завершено — та же пауза; если завершено — результат с тем же `operationId`. `page_changed` — честный диагностический исход. В одном промежуточном прогоне B02 был получен `page_changed` на старом ядре/кэше модуля; после чистого `reset:true` и итогового кода B02 PASS. Причина промежуточного случая не воспроизведена; защита от blind-действия оставлена намеренно.
- **Детекторы.** Challenge/consent/login распознаются по явным DOM-элементам (challenge iframe, `g-recaptcha`/`h-captcha`/turnstile поля, форма логина с паролем). Слово «captcha» в статье не даёт паузы. Нераспознанный экран → `unrecognized_page`, без клика; автоматическое «Отклонить всё» в этап 02 не входит.
- **Cleanup.** `close`, cancel и TTL освобождают только свои вкладки; ошибка закрытия сохраняется в `task.browser.lastCleanupError`, исходная ошибка операции не подменяется. TTL проверяется при операциях/уборке; остановленный runtime не гарантирует фоновое закрытие. `close` идемпотентен; неудачное закрытие можно повторить.
- **Не входит в этап.** Поисковые движки, reader, извлечение выдачи и публичный `search`/`read` не реализованы; без адаптеров они возвращают `adapter_unavailable`. Reader-policy (DECISION_02) остаётся в силе для этапов 03–06. Новых runtime-зависимостей нет.

## Передача следующему этапу

Читать `browser-search/src/browser.js`, `src/lifecycle.js`, `src/detectors.js`, `references/interface.md` (разделы «Browser lifecycle», «Лимиты», «Граница адаптеров»), этот отчёт и `implementation_reports/STATE.md`. Engine/reader-адаптеры получают `browserAdapter` и `remainingMs`/`deadlineAtMs`; используют `openTab`/`readPage`/`waitForPage`/`verifyRecord`/`closeSlot`/`releaseTabs`, `pendingState` с `slot`/`documentKey`. Следующий контракт — только по назначению; самостоятельно не начат. Пользователь для следующих этапов не требуется, кроме ручного участия при challenge.
