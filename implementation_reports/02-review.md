# Итоговое REVIEW CONTRACT_02_BROWSER_LIFECYCLE

Дата: 2026-11-18.
Коммит: `9e93767f92d25767120edbab242d59944c97e5a3`.
Вердикт: **ACCEPTED**.
Роль: REVIEWER. Реализация и отчёт IMPLEMENTER не изменялись; обновлены это ревью и STATE.

## Закрытие замечаний

| Замечание | Итог |
|---|---|
| C02-R1 | **CLOSED**, без регрессии. Отклонённый search сохраняет pending-вкладку и lock действующей операции. Обе регрессии проходят, включая третий конкурентный вызов. |
| C02-R2 | **CLOSED**, без регрессии. Ошибка закрытия при replacement сохраняет прежнюю запись/targetId и не создаёт новую вкладку. Повторный cleanup и сохранение чужого target проверены. |
| C02-R3 | **CLOSED**. Загруженный main document определяется с учётом 4xx/5xx и 304; блокировка iframe не превращается в main redirect. Fake независимо задаёт финальный URL через `gotoFinalUrl`, прежняя эвристика из него удалена. DOM non-2xx остаётся доступным для детектора и ручной паузы; настоящая блокировка main redirect сохранена. |

## Независимые проверки REVIEWER

- Рабочее дерево до ревью чистое, HEAD соответствует указанному коммиту. Проверены diff, production-код, fixtures, `02-lifecycle.md`, интерфейс и предыдущие замечания.
- `node --test --test-isolation=none browser-search/test/*.test.js`: **59 tests, 59 pass, 0 fail**. Включены прежние проверки 01, B00/B04–B07 и регрессии C02-R1–R3.
- Дополнительный прогон без сети через production adapter: main status **200, 304, 403, 404, 429, 500, 503** с заблокированным iframe. Во всех семи случаях `openTab.ok=true`, одна собственная вкладка, iframe присутствует только в `blockedSubresources`; cleanup оставляет ноль собственных вкладок.
- Дополнительный прогон через production facade и тестовый engine для **403, 429, 503**: `search → needs_user_action → ранний resume с той же паузой → изменение challenge DOM в fake → resume ok → replay ok`. OperationId/documentKey сохранены, `goto=1`, повтор результата не меняет счётчики browser-вызовов, чужая вкладка переживает завершение и close. Это детерминированная модель ручного действия, не live CAPTCHA и не ввод пользователя.
- Настоящий по модели main **302 → blocked destination** проверен с финальным `chrome-error://chromewebdata/` и с сохранённым исходным URL. Оба варианта дают `navigation_blocked`, `stage:redirect`, точное origin назначения и cleanup. Allowlist не расширялась.
- `git diff 9e93767^ 9e93767 --check`: PASS.
- Граф обновлён до SHA коммита; вызов `navigate → isLoadedDocumentStatus` подтверждён графом и чтением исходников.

## Live-свидетельства и ограничения принятия

Изучены live-скрипты и отчёт IMPLEMENTER: B00–B07, реальная пауза между Eval-вызовами, ручной ввод и resume без reload; в исправлениях — main 200 с blocked CSS/iframe и main 403 с blocked iframe, `ok:true`, `hasChallengeWidget:true`, отдельный запрещённый main redirect. Обязательные результаты контракта подтверждены отчётом и контролируемыми сценариями; обнаруженные отказные ветки закрыты независимыми проверками выше.

Независимый live-прогон OMP/Chromium/Qwen и ручной ввод в этом ревью — **NOT_RUN**. Их не подменяют unit/mocks. Принятие опирается на live-свидетельства IMPLEMENTER и независимую проверку кода/детерминированных сценариев REVIEWER.

Согласованные ограничения сохраняются: managed headed workflow на время задачи; GPU hardware, отключение в managed-режиме UNAVAILABLE по решению 01; host allowlist не гарантирует защиту от DNS rebinding, popup без доказанного opener ownership не закрывается; TTL проверяется при операциях, cleanup после разрушения runtime — best effort. Это не приёмка live-поиска или reader: engine/reader ещё отсутствуют.

Следующий этап — `implementation_contracts/CONTRACT_03_DUCKDUCKGO.md`, по отдельному назначению IMPLEMENTER. Контракт 03 в рамках этого ревью не начат.

---

# История: повторное REVIEW CONTRACT_02_BROWSER_LIFECYCLE

Дата: 2026-11-18.
Коммит: `98e27b061227894013d272259614082b06f8390b`.
Вердикт: **CHANGES_REQUIRED**.
Роль: REVIEWER. Реализация и отчёт IMPLEMENTER не изменялись.

## Закрытие предыдущих замечаний

| Замечание | Итог повторного ревью |
|---|---|
| C02-R1 | **CLOSED**. `search` выполняет cleanup/unlock только после приобретения lock; pending slot берётся из действующей операции task. Регрессии подтверждают сохранение вкладки при `operation_pending`, resume без `stale_tab`, сохранение busy и отказ третьему вызову до завершения владельца. |
| C02-R2 | **CLOSED**. Failed replacement возвращает `close_failed`, `retryable:true`, `stage:replace`; старый record сохраняется, новая вкладка не открывается. Две неуспешные замены, последующий cleanup и чужой target проверены тестами. |
| C02-R3 | **PARTIALLY FIXED / OPEN**. CSS, iframe при main 200 и старые записи log теперь обработаны правильно; live-свидетельство для main 200 добавлено. Но разграничение iframe/main по-прежнему ошибочно для загруженного main document с HTTP 403/429/503. |

## C02-R3 — P1: iframe на загруженной странице с HTTP-ошибкой всё ещё считается redirect

Место: `browser-search/src/browser.js:499–514`; тестовая модель: `browser-search/testing/fake-browser.js:77–87`; покрытие только main 200: `browser-search/test/browser.test.js:719–742`.

`successfulMain` требует HTTP 2xx. Если основной документ загрузился с 403, 429 или 503 и сохранил разрешённый финальный URL, наличие любого заблокированного iframe-document делает `successfulMain=false`, а iframe назначается `blockedDocument`. `navigate` возвращает `navigation_blocked/stage:redirect` с origin iframe; `openTab` закрывает загруженную основную страницу. HTTP-статус ответа сам по себе не доказывает отказ основной навигации. Этот путь должен оставлять DOM доступным для классификации challenge/access/ошибки, а не объявлять iframe основным redirect.

Независимое воспроизведение REVIEWER без сети: createFakeBrowser, createBrowserAdapter, createTask с обычными LIMITS; slot `search:0`, URL `https://example.com/a`, allowedHosts `['example.com']`. В fake заменён **только goto**: записывает разрешённый URL в record, добавляет main response `{url,resourceType:'document',status,failureText:null}` и при необходимости child request `{url:'https://challenge.example.net/frame',resourceType:'document',failureText:'blocked by allowed_domains'}`. Исключения навигации нет. Остальные open/url/requests/ownership/close и реальная production-функция navigate не заменялись.

| Main status | Заблокирован iframe | Фактический результат | Собственных вкладок после openTab |
|---|---|---|---:|
| 200 | Да | `ok:true` | 1 |
| 403 | Нет | `ok:true` | 1 |
| 403 | Да | `navigation_blocked`, `stage:redirect`, destination iframe | 0 |
| 429 | Да | То же | 0 |
| 503 | Да | То же | 0 |

Заменить goto в воспроизведении необходимо, потому что текущий fake сам повторяет эвристику production-кода: при main не-2xx и blocked iframe он искусственно меняет URL на `chrome-error://chromewebdata/`. Поэтому простая подстановка status=403 в существующий fixture не моделирует загруженный документ и может скрыть проблему даже после исправления production-кода. Fake должен независимо задавать результат основной навигации и блокировки дочерних запросов.

Нарушенное требование: п. 2, 4–5, 7 контракта 02 и B01/B02/B06; предыдущее условие C02-R3 требовало отличать текущую основную навигацию от iframe. Пригодность DOM для ручной паузы не ограничена HTTP 2xx.

Условие исправления:

- Определять отказ основной навигации отдельно от HTTP-статуса загруженной страницы и блокировки iframe. Не расширять allowlist и не разрешать child host автоматически.
- Добавить сценарии с загруженным разрешённым main 403/429/503, заблокированным iframe и явным challenge DOM: вкладка остаётся доступной для readPage/детектора и ручного pause/resume. Не возвращать ложный `stage:redirect` с адресом iframe.
- Сохранить существующую блокировку настоящего main redirect до доставки назначения, его диагностику, CSS/iframe-200 и изоляцию request history. Исправить fake, чтобы он не выводил результат основной навигации из проверяемой эвристики.
- Проверить изменённую классификацию контролируемым OMP fixture, если live-среда доступна; достаточно route с нужным status и iframe. Новое ручное прохождение CAPTCHA, исследование GPU и работа по другим контрактам не нужны.

## Выполненные проверки и ограничения

- HEAD совпадает с указанным коммитом; рабочее дерево перед ревью чистое.
- `node --test --test-isolation=none browser-search/test/*.test.js`: **58 tests, 58 pass, 0 fail**. Включены все прежние регрессии 01 и новые проверки R1–R3.
- Пять независимых вариантов main/iframe выше выполнены REVIEWER; каждый собственный ресурс после проверки освобождён. Никаких сетевых запросов или изменений production-кода.
- `git diff 98e27b0^ 98e27b0 --check`: PASS.
- Граф обновлён до `98e27b0`, связи navigate с URL-policy и helper-функциями проверены через graph и чтение исходников; diff, отчёт и live-fixture изучены.
- Live OMP/Chromium и ручной ввод REVIEWER не повторял (**NOT_RUN**). IMPLEMENTER сообщил live main-200 + blocked CSS/iframe и прежний main redirect; эти свидетельства не покрывают найденный non-2xx случай.

Следующий шаг: точечный fix **C02-R3**, обновление `02-lifecycle.md`/STATE, повторное ревью 02. Контракт 03 пока не начинать.

---

# История: первичное REVIEW CONTRACT_02_BROWSER_LIFECYCLE

Дата: 2026-11-18.
Коммит: `10c73972bf539d329599b98353acecf94fcc79c0`.
Вердикт: **CHANGES_REQUIRED**.
Роль: REVIEWER. Код и отчёт IMPLEMENTER не изменялись.

## Итог

Все 51 unit-тест проходят; live-свидетельства IMPLEMENTER покрывают ручную паузу, resume, ownership, timeout и policy на контролируемых страницах. Но дополнительные независимые проверки выявили три дефекта в обычных ветках отказа/конкуренции. Они нарушают сохранение pending-страницы, bounded ownership и работу allowlist, поэтому контракт 02 пока не принят.

Все дополнительные воспроизведения REVIEWER — без сети, с createFakeBrowser и fake clock. Live OMP/browser/ручной ввод независимо не повторялись; это предел ревью, а не заявление, что live-прогон IMPLEMENTER отсутствует.

## C02-R1 — P1: отклонённый search освобождает чужой для него lock и вкладки

Место: `browser-search/src/facade.js:576–595,637–639`; `releaseExceptPending` на строках 143–150.

Весь search обёрнут в finally, который всегда вызывает releaseExceptPending и endOperation, даже когда текущий вызов не приобрёл busy-lock и не создал operation. При отказе operation=null, поэтому releaseExceptPending не сохраняет slot действующей pending-операции и закрывает все вкладки task. endOperation снимает busy-флаг, даже если он принадлежит другому продолжающемуся вызову.

Независимо воспроизведены две ветки:

1. Engine открывает свою вкладку и возвращает needs_user_action с pendingState.slot. Второй валидный search с тем же taskId получает operation_pending, **но число вкладок меняется 1 → 0**. Последующий resume исходной операции получает stale_tab вместо сохранённой CAPTCHA/формы.
2. Engine открывает вкладку, затем ждёт управляемый Promise. Во время ожидания task.busy=true, вкладок 1. Второй search получает operation_in_progress, **но после его возврата busy=false и вкладок 0**, хотя первый engine всё ещё ждёт Promise. Третий вызов уже может пройти защиту от конфликта.

Требование: B01/B02/B07 и п. 3–4 контракта 02 — одна ожидающая операция, сохранённая вкладка, отсутствие конфликтующих операций. Имеющийся B07-тест использует engine без browser-ресурсов и проверяет только код второго ответа, поэтому пропускает побочный cleanup/unlock.

Условие исправления: cleanup и unlock выполняет только вызов, действительно владеющий lock/операцией. Отказы operation_pending/operation_in_progress не должны закрывать вкладки или менять состояние действующей операции. Добавить обе проверки с настоящими записями fake-browser, включая третий вызов до завершения первого и успешный resume после отклонённого search. Повтор ручной CAPTCHA для этой логики не нужен.

## C02-R2 — P1: неуспешное закрытие при замене slot теряет ownership старой вкладки

Место: `browser-search/src/browser.js:600–602,665–674`.

openTab вызывает closeSlot для прежнего адреса, но игнорирует его результат. При исключении browser.close closeSlot намеренно оставляет запись как retryable. Затем openTab всё равно создаёт новую вкладку и перезаписывает этот slot новой записью. Старая живая вкладка становится недоступной для releaseTabs; cap в две записи больше не ограничивает реальное число собственных вкладок.

Независимое воспроизведение: openTab(slot='search:0', url='https://example.com/a'); затем fake.state.closeError=new Error('close failed'); openTab того же slot с URL /b. Факт: replacement.ok=true, browser tabs=2, task.browser.tabs.size=1, старая вкладка жива, но не отслеживается. После снятия closeError и releaseTabs: browser tabs=1, records=0 — старая вкладка утекла.

Требование: п. 3 и 6 контракта 02, B05/B07 — не более двух собственных вкладок, retryable cleanup без потери ownership, освобождение своих ресурсов. Проверка одиночного close failure этого сценария замены не покрывает.

Условие исправления: при retryable/error от closeSlot не открывать замену и не перезаписывать существующую запись; вернуть точную ошибку/признак повторимости, сохранив возможность повторного cleanup. Отдельно обработать stale/foreign без закрытия чужого target. Добавить проверку failed replace, неизменного количества записей/вкладок и последующего успешного release; при повторных отказах cap не обходится.

## C02-R3 — P1: блокировка подресурса ошибочно считается запрещённым redirect

Место: `browser-search/src/browser.js:439–461`, особенно fallback `?? policyBlocks[0]` на строке 446.

navigate просматривает request log и при отсутствии заблокированного document использует **любой** policy-block. Поэтому нормальная блокировка стороннего stylesheet/script/image считается top-level redirect: возвращается navigation_blocked со stage=redirect, а openTab закрывает успешно загруженную страницу.

Независимое воспроизведение: page/goto на `https://example.com/a` успешны; единственная запись log — `{url:'https://cdn.example.net/style.css',resourceType:'stylesheet',failureText:'blocked by allowed_domains'}`. Факт: openTab.ok=false, code=navigation_blocked, stage=redirect, destination=https://cdn.example.net, собственных вкладок 0.

Требование: п. 2 и B06, принятая reader-policy. Allowlist намеренно блокирует часть сторонних ресурсов; это не равнозначно ошибке основного документа. Spike уже наблюдал такое поведение со сторонними ресурсами Google, поэтому дефект мешает следующему этапу движков, а не является только искусственным fixture.

Условие исправления: различать отказ текущей основной навигации и блокировку подресурсов/iframe. Блокировку subresource сохранять как диагностику, не закрывать пригодный основной документ только из-за неё. Не ослаблять allowlist и не разрешать чужой хост автоматически. Ошибки top-level redirect по-прежнему должны возвращаться до доставки назначения. Не использовать старые записи предыдущих переходов как доказательство отказа нового перехода; ограничить анализ текущей навигацией. Добавить успешный main document с заблокированным CSS/script и отдельный запрещённый main redirect; проверить отсутствие регрессии сценария извлечения redirect-назначения.

## Минимальная подготовка воспроизведений

Использовались реальные экспортированные функции проекта; никаких внешних browser-компонентов:

```js
import {createBrowserAdapter} from './browser-search/src/browser.js';
import {createFacade} from './browser-search/src/facade.js';
import {createTask} from './browser-search/src/state.js';
import {createFakeBrowser} from './browser-search/testing/fake-browser.js';
import {LIMITS} from './browser-search/src/version.js';
import {hexSequence, makeClock} from './browser-search/testing/helpers.js';
const fake = createFakeBrowser();
const task = createTask({id:'t_0011223344556677',
  config:{engineMode:'duckduckgo'}, limits:LIMITS, createdAtMs:Date.now()});
const adapter = createBrowserAdapter({browser:fake.browser, randomHex:hexSequence()});
const opts = {slot:'search:0', url:'https://example.com/a',
  allowedHosts:['example.com'], timeoutMs:2000, headed:false};
```

Для R2 выполнить openTab(task,opts), установить closeError, затем openTab с `{...opts,url:'https://example.com/b'}`; снять ошибку и вызвать releaseTabs. Для R3 в новом fake задать state.requests одной записью stylesheet из замечания до openTab. Для R1 использовать createFacade с этим fake.browser и engine, который открывает slot через context.browserAdapter; первая ветка возвращает pending, вторая задерживается на управляемом Promise после open. Все четыре фактических сценария (две ветки R1, R2, R3) выполнены REVIEWER.

## Проверки и пределы ревью

- HEAD соответствует коммиту; рабочее дерево до ревью чистое.
- `node --test --test-isolation=none browser-search/test/*.test.js`: **51 tests, 51 pass, 0 fail**, включая регрессии контракта 01.
- Четыре независимых сценария выше воспроизвели дефекты. Новые файлы тестов REVIEWER в код не добавлял.
- Граф обновлён до SHA коммита; связи closeSlot → tabsInfo/rememberCleanupError и обработка lifecycle проверялись через graph и чтение исходников.
- `git diff 10c7397^ 10c7397 --check`: предупреждение о новой пустой строке в EOF `testing/live-manual.js:178`; косметика, не причина CHANGES_REQUIRED.
- Live-свидетельства из `02-lifecycle.md` и `testing/live-*.js` изучены, но независимо не повторены. Они не закрывают перечисленные отказные ветки. Новых решений пользователя и повторного GPU/CAPTCHA-исследования для исправлений не требуется.

## Следующий шаг

IMPLEMENTER исправляет C02-R1–R3 в рамках 02, добавляет целевые regression tests и обновляет 02-lifecycle.md/STATE. Повторять все исследования контракта 00 не нужно. При изменении только lock/cleanup достаточно детерминированных проверок этих отказных веток; поведение навигации при блокировке подресурсов проверить контролируемым fixture через существующий OMP, если live-среда доступна. Не начинать контракт 03 до повторного принятия 02.
