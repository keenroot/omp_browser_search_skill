# Runbook контракта 00: точная последовательность вызовов OMP (S00–S05 + S07 по R1/R5/R6 + S08 — повтор на OMP 18.22.0 + S09 — решение 01)

Все вызовы — инструмент `eval`, `language: "js"`. Среда: OMP 18.21.0 (S00–S07), повтор 18.22.0 (S08); JS-ядро — bundled Bun 1.4.4,
managed Chromium = Chrome for Testing 150.0.7871.24 (`~/.omp/puppeteer/chrome/linux-150.0.7871.24`),
графический дисплей (для headed-шагов). cwd сессии — корень workspace.

Блоки подписаны: **исполняемая ячейка** — код запускается как одна Eval-ячейка (в этом раунде выполнялся,
результат указан под блоком); **фрагмент** — иллюстрация, требующая контекста (не запускается автономно).

Файлы: `spikes/omp-browser-search/bootstrap.js`, `spikes/omp-browser-search/spike-lib/lib.js`,
`spikes/omp-browser-search/fixtures/{manual-pause.html,popup.html,download.html,spike-payload.txt}`.
Для S00 — копия bootstrap+lib в `/tmp/<trace>/` (вне cwd):

```bash
mkdir -p /tmp/<trace>/spike-lib
cp spikes/omp-browser-search/bootstrap.js /tmp/<trace>/
cp spikes/omp-browser-search/spike-lib/lib.js /tmp/<trace>/spike-lib/
```

## S00 — загрузчик (2 вызова)

1. `eval {language:"js", reset:true, code: "%load /tmp/<trace>/bootstrap.js"}` (исполняемая ячейка)
   → `{"ok":true,"lib":"00.1"}`. `reset:true` имитирует свежее ядро (в реальной новой сессии reset не нужен).
   Ключевой факт: `./spike-lib/lib.js` разрешается от каталога скрипта, а не от cwd
   (в cwd `spike-lib/` нет — проверено `fs.existsSync`).
2. Проверка facade в следующем вызове (ядро живо, состояние сохранено) (исполняемая ячейка):
   ```js
   const f = globalThis.__spike;
   print({ lib: f.libVersion, fp: f.fingerprint("тест"), echo: f.echoData({n:1}) });
   ```
   → `{ lib: "00.1", fp: {length:4, sum:716}, echo: {roundtrip:{n:1}} }`.
   Примечание (повторный раунд): `%load` работает и с абсолютным путём внутри workspace
   (`%load <root>/spikes/omp-browser-search/bootstrap.js` → `{"ok":true,"lib":"00.1"}`).

## S01 — managed Chromium (2 вызова)

1. (Исполняемая ячейка)
   ```js
   const tab = await browser.open({ name: "spike01", app: "chromium", url: "https://example.com", wait_until: "load", timeout: 90 });
   print({ title: await tab.title(), url: await tab.url(),
           ua: await tab.evaluate(() => navigator.userAgent),
           tabs: await browser.tabs() });
   ```
   → строка open: `Opened tab "spike01" on headless browser (hidden, shared)`; title `Example Domain`;
   UA содержит `Chrome/150`; в `tabs()` — `kind:"headless"`.
2. (Исполняемая ячейка) `await browser.close({ name: "spike01" }); print(await browser.tabs());` → `Released managed tab "spike01"`, `[]`.

## S02 — строки, структурированный возврат, границы (1–2 вызова)

**Вызов 1 (Eval-ячейка):** присвоение маркера + положительный контроль в самой ячейке + roundtrip:
```js
globalThis.__cellProbe = "PROBE-POSITIVE-42";
const positiveControl = globalThis.__cellProbe; // должен вернуть маркер — ячейка видит свою глобал
const tab = await browser.open({ name: "spike02", app: "chromium", url: "https://example.com", wait_until: "load", timeout: 60 });
const weird = 'кошки "двойные" \'одиночные\' `бэктики` ${7*7} \\n \\t \\r \\ \n новая\n ещё\n и emoji 🦊 中文';
const viaEvaluate = await tab.evaluate((s) => ({ len: s.length, eq: s === 'кошки "двойные" \'одиночные\' `бэктики` ${7*7} \\n \\t \\r \\ \n новая\n ещё\n и emoji 🦊 中文' }), weird);
const viaRunArgs  = await tab.run(async ({ tab }, s) => ({ len: s.length, eq: s === 'кошки "двойные" \'одиночные\' `бэктики` ${7*7} \\n \\t \\r \\ \n новая\n ещё\n и emoji 🦊 中文' }), { args: [weird], timeout: 30 });
const struct = { a: [1,2,3], b: { c: "двойка" }, d: true, e: null, f: 1.5 };
const retEval = await tab.evaluate((s) => s, struct);
const retRun  = await tab.run(async ({ tab }, s) => s, { args: [struct], timeout: 30 });
print(JSON.stringify({ positiveControl, viaEvaluate, viaRunArgs, retEval, retRun }, null, 1));
```
**Вызов 2 (Eval-ячейка, та же вкладка):** границы с положительным контролем:
```js
const tab = browser.tab("spike02");
const positiveControl2 = globalThis.__cellProbe; // снова читается в ячейке (маркер ещё не удалён)
const inRun  = await tab.run(async () => typeof globalThis.__cellProbe, { timeout: 30 });
const inPage = await tab.evaluate(() => typeof window.__cellProbe);
await tab.evaluate(() => { window.__mw = "main"; });
const mainWorld = await tab.run(async ({ page }) => ({
  pageEvaluateSeesTabEvalGlobal: await page.evaluate(() => window.__mw),
  tabEvaluateSeesPageEvalGlobal: await page.evaluate(() => { window.__mw2 = "from-page"; return true; }).then(() => tab.evaluate(() => window.__mw2)),
}), { timeout: 30 });
let codeWithArgsErr = null;
try { await tab.run("return 1;", { args: ["x"], timeout: 10 }); } catch (e) { codeWithArgsErr = String(e.message || e).slice(0,160); }
print(JSON.stringify({ positiveControl2, inRun, inPage, mainWorld, codeWithArgsErr }, null, 1));
delete globalThis.__cellProbe; // удаление тестовой глобальной после проверки
```
**Вызов 3 (опционально, задокументированный isolated-world путь):** `frame.evaluate` (доки: isolated world, DOM общий, page scripts не общие):
```js
const tab = browser.tab("spike02");
const frameTest = await tab.run(async ({ page }) => {
  await page.evaluate(() => { const f = document.createElement("iframe"); f.id = "iso"; f.src = location.href; document.body.appendChild(f); });
  await new Promise(r => setTimeout(r, 2000)); // дать фрейму загрузиться
  await page.evaluate(() => { document.getElementById("iso").contentWindow.__frameMain = "frame-main"; });
  const frame = page.frames().find(f => f !== page.mainFrame());
  return {
    positiveControl_mainWorldReadsFrameMain: await page.evaluate(() => document.getElementById("iso").contentWindow.__frameMain),
    frameEvalSeesFrameMainGlobal: await frame.evaluate(() => window.__frameMain),
    domWriteFromFrameEval: await frame.evaluate(() => { document.body.setAttribute("data-iso", "yes"); return true; }),
    domVisibleFromMainWorld: await page.evaluate(() => document.querySelector("#iso").contentDocument.body.getAttribute("data-iso")),
  };
}, { timeout: 60 });
print(JSON.stringify(frameTest, null, 1));
```
Фактические результаты: `positiveControl`/`positiveControl2` = `"PROBE-POSITIVE-42"` (маркер жив в ячейке);
`inRun:"undefined"`, `inPage:"undefined"` (изоляция подтверждена при живом маркере);
`mainWorld.pageEvaluateSeesTabEvalGlobal:"main"`, `tabEvaluateSeesPageEvalGlobal:"from-page"` — **это задокументированное
поведение** (browser.md: «Code a run hands to page.evaluate, page.$$eval, ... runs in the page's main world, where
tab.evaluate runs»); `codeWithArgsErr: "tab.run() passes args only to a function; a code string receives none"`;
frame: `positiveControl:"frame-main"` (глобал реально существует в main world фрейма), `frameEvalSeesFrameMainGlobal:
undefined` (JSON её опустит — `undefined`), DOM-мутация из `frame.evaluate` видна из main world — изоляция
`frame.evaluate` подтверждена с положительным контролем. Примечание: `fetch` в теле run — fetch Bun-хоста, не страницы
(проверено: CDP-событий от него нет); `page.on('request'/'requestfailed'/'response')` внутри run не срабатывают (0 событий).

## S03 — ручная пауза (2 вызова + ручное действие пользователя)

1. Вызов A (окно показывается; вызов завершается; вкладка сохраняется):
   ```js
   const url = "file://<abs path>/spikes/omp-browser-search/fixtures/manual-pause.html";
   const tab = await browser.open({ name: "spike03", app: "chromium", url, wait_until: "load", headed: true, timeout: 60 });
   const openedAt = new Date().toISOString();
   await tab.evaluate((ts) => { localStorage.setItem("spike.openedAt", ts); }, openedAt);
   print(JSON.stringify({ status: "needs_user_action",
     pending: { operationId: "spike03-search-1", phase: "search", reason: "manual_marker_required",
       instruction: "В окне 'Spike manual pause' введите K3R7Q в «маркер», текст в «заметка», нажмите «Отправить».",
       expiresAt: new Date(Date.now() + 600000).toISOString() } }));
   ```
   → строка open: `Opened tab "spike03" on headless browser (visible, shared)`.
2. **Ручное действие пользователя**: в показанном окне Chromium (графический дисплей) ввести маркер и отправить форму.
   Координация — через `ask` (блокирующий вызов инструмента); пользователь подтвердил ввод.
3. Вызов B (та же вкладка, маркер прочитан):
   ```js
   const tab = browser.tab("spike03");
   print(await tab.evaluate(() => ({
     marker: document.getElementById("marker").value,
     status: document.getElementById("status").dataset.submitted,
     openedAt: localStorage.getItem("spike.openedAt") })));
   ```
   → `{ marker: "K3R7Q", status: "true", openedAt: "<из вызова A>" }` — вкладка, документ и localStorage
   сохранились между двумя вызовами Eval, включая ручное действие пользователя.

## S04 — видимость (FAIL; основной случай воспроизведён по R2)

**Основной продуктовый случай: hidden-вкладка с challenge → показать ЕЁ.** 2 вызова:

```js
const url = "file://<abs path>/spikes/omp-browser-search/fixtures/manual-pause.html";
// (1) hidden-вкладка встречает "challenge" (default — без headed)
const t = await browser.open({ name: "spike11", app: "chromium", url, wait_until: "load", timeout: 60 });
await t.evaluate(() => {
  window.__challenge = "CHL-SECRET-11";
  document.getElementById("marker").value = "CHL-SECRET-11";
  localStorage.setItem("spike.challenge", "CHL-SECRET-11");
});
const hiddenState = await t.evaluate(() => ({ doc: window.__challenge,
  field: document.getElementById("marker").value, storage: localStorage.getItem("spike.challenge") }));
// (2a) показать живую вкладку без close
let showErr = null;
try { await browser.open({ name: "spike11", app: "chromium", headed: true, timeout: 30 }); }
catch (e) { showErr = String(e.message || e); }
// (2b) единственный поддерживаемый путь: close + reopen headed
await browser.close({ name: "spike11" });
const t2 = await browser.open({ name: "spike11", app: "chromium", url, wait_until: "load", headed: true, timeout: 60 });
const after = await t2.evaluate(() => ({ doc: window.__challenge,
  field: document.getElementById("marker").value, storage: localStorage.getItem("spike.challenge") }));
print(JSON.stringify({ hiddenState, showErr, after }, null, 1));
await browser.close({ name: "spike11" });
```
Фактические результаты: `hiddenState` = все три маркера на месте; `showErr` =
`Tab "spike11" is bound to a different browser (headless hidden). Close it first.` (live-показ невозможен);
`after`: `doc` — отсутствует (`undefined`), `field: ""`, `storage: null` — document, форма и storage утеряны
(видимый/скрытый shared-браузеры — разные профили). **Исходную headless-страницу с challenge показать, сохранив
challenge, в этой среде нельзя.** Поддерживаемого live show/hide для managed Chromium на Linux нет
(исходники бинарника: `ZNt` — только webkit; `nDt` — закрывает только headless-kind; changelog
«Chromium tabs still change mode with the next open»). Раннее наблюдение v1 (visible→hidden: ошибка
`bound to a different browser (headless visible)`) — валидно, но не заменяет этого воспроизведения.

## S05 — ошибка и cleanup (2 вызова)

1.
   ```js
   const a = await browser.open({ name: "spike-a", app: "chromium", url: "https://example.com", wait_until: "load", timeout: 60 });
   const b = await browser.open({ name: "spike-b", app: "chromium", url: "https://example.com", wait_until: "load", timeout: 60 });
   await a.evaluate(() => { window.__preError = "alive"; });
   try { await a.evaluate(() => { throw new Error("spike-intentional-throw"); }); } catch (e) {}
   let timeoutErr = null;
   try { await a.run(async ({ tab }) => { await new Promise(r => setTimeout(r, 5000)); }, { timeout: 1 }); }
   catch (e) { timeoutErr = String(e.message || e).slice(0, 200); }
   print({ tabs: await browser.tabs(), aMarker: await a.evaluate(() => window.__preError) });
   ```
   → throw не закрывает ни одну вкладку; timeout (1 s на sleep 5 s) → ошибка
   `Browser code execution timed out after 1000ms. omp reattached the tab to a new worker without reloading its page...`;
   обе вкладки живы; `window.__preError === "alive"` → страница НЕ перезагружалась при reattach.
2. Cleanup: `await browser.close({ name: "spike02" }); await browser.close({ name: "spike-a" }); await browser.close({ name: "spike-b" }); print(await browser.tabs());`
   → `[]`.

Не воспроизведено live (документировано): отмена (user-interrupt) вызова; crash renderer
(«fails at once and recycles the worker ... reloads the page»); idle-close 1800 s; freeze at turn settle.

## S07 (повторные проверки по R1/R5/R6) — сеть-политика, redirect, /goto-проба, popup

Механизм наблюдения — `tab.requests()` (request log вкладки; `failureText` различает policy-аборт и сетевую
ошибку). Целевой loopback: `127.0.0.1:45671` — порт вне bad-port списка Fetch, до тестов `ss -tlnp` показал,
что на loopback на этом порту ничего не слушается → реальные внутренние сервисы не затрагивались.
`<query>` — нейтральный технический запрос (текст не публикуется; отпечаток пробы 2-го раунда: len 29, sum 2902 —
сумма code points).

### S07.1 A/B: policy-аборт vs сетевая ошибка (исполняемая ячейка; выполнена 2026-11-17)
```js
const openOpts = { app: "chromium", wait_until: "load", timeout: 60 };
const tabA = await browser.open({ ...openOpts, name: "spike20a", url: "https://example.com" });
const tabB = await browser.open({ ...openOpts, name: "spike20b", url: "https://example.com",
  allowed_domains: ["example.com", "www.example.com"] });
const f = (tab, u) => tab.evaluate(async (url) => {
  try { const r = await fetch(url, { mode: "no-cors" }); return "ok-" + r.status; }
  catch (e) { return "ERR"; }
}, u);
const out = { A: {}, B: {} };
out.A.loop = await f(tabA, "http://127.0.0.1:45671/");
out.B.loop = await f(tabB, "http://127.0.0.1:45671/");
out.A.ext = await f(tabA, "https://httpbin.org/ip");
out.B.ext = await f(tabB, "https://httpbin.org/ip");
out.B.allowed = await f(tabB, "https://example.com/");
await new Promise(r => setTimeout(r, 500));
const log = (tab) => tab.run(async ({ tab: t }) => (await t.requests())
  .map(r => ({ u: r.url, s: r.status, f: r.failureText || null })), { timeout: 30 });
out.logA = await log(tabA);
out.logB = await log(tabB);
print(JSON.stringify(out, null, 1));
await browser.close({ name: "spike20a" });
await browser.close({ name: "spike20b" });
print("CLEANUP:", JSON.stringify(await browser.tabs()));
```
Фактические результаты: A: `loop:"ERR"` (log: `net::ERR_CONNECTION_REFUSED` — запрос вышел на loopback,
никто не слушает), `ext:"ok-0"` (no-cors → opaque, status маскируется в ответе страницы; log: `s:200, ok:true` —
ответ получен; в той же записи log также `failureText: net::ERR_ABORTED` — артефакт no-cors fetch, запрос завершён).
B: `loop:"ERR"` (log: `blocked by allowed_domains`, без status — аборт до ответа), `ext:"ERR"`
(log: `blocked by allowed_domains`), `allowed:"ok-200"` (разрешённый хост). Вывод: отказ при `allowed_domains` —
policy-аборт, различимый от сетевой ошибки и CORS (контроль без политики для тех же URL: запрос уходит / ответ
приходит). Cleanup: `[]`.

### S07.2 Redirect с разрешённого хоста на запрещённое назначение (исполняемая ячейка; выполнена 2026-11-17)
```js
const rt = await browser.open({ name: "spike21", app: "chromium", url: "about:blank", wait_until: "load", timeout: 30, allowed_domains: ["httpbin.org"] });
const out = await rt.run(async ({ tab }) => {
  let navErr = null;
  try { await tab.goto("https://httpbin.org/redirect-to?url=https%3A%2F%2Fexample.com%2F&status_code=302", { timeout: 45 }); }
  catch (e) { navErr = String(e.message || e).slice(0, 160); }
  await new Promise(r => setTimeout(r, 500));
  const log = (await tab.requests()).map(r => ({ u: r.url, s: r.status, f: r.failureText || null, t: r.resourceType }));
  return { navErr, finalUrl: tab.url(), log };
}, { timeout: 120 });
out.managedUrl = (await browser.tabs()).find(t => t.name === "spike21")?.url;
print(JSON.stringify(out, null, 1));
await browser.close({ name: "spike21" });
print("CLEANUP:", JSON.stringify(await browser.tabs()));
```
Фактические результаты: `navErr: net::ERR_BLOCKED_BY_CLIENT`; log: httpbin `302 ok` (document), затем
`https://example.com/` → `blocked by allowed_domains` (document, без status — аборт до доставки); вкладка
кончает на `chrome-error://chromewebdata/` (предыдущий документ не сохраняется). Назначение redirect
покрывается политикой. Примечание: шаги после open группировать в один `tab.run` — отдельные вызовы могут
столкнуться с `Tab "…" is busy: another call on this tab is still running`, пока навигация оседает.

### S07.3 Google /goto: проба opaque-ссылки под строгим allowlist (исполняемая ячейка; выполнена 2026-11-17)
```js
const q = "<query>"; // нейтральный технический запрос; отпечаток: len 29, sum 2902 (сумма code points)
const g = await browser.open({ name: "spike23", app: "chromium",
  url: "https://www.google.com/search?q=" + encodeURIComponent(q),
  wait_until: "load", timeout: 90, allowed_domains: ["google.com", "www.google.com"] });
const pre = await g.run(async ({ tab }) => await tab.evaluate(() => {
  const a = document.querySelector('a[href*="/goto?"]');
  return { h3: document.querySelectorAll("h3").length, href: a ? a.href : null, target: a ? a.target : null };
}), { timeout: 60 });
const probe = await g.run(async ({ tab }, href) => {
  let navErr = null;
  try { await tab.goto(href, { timeout: 45 }); }
  catch (e) { navErr = String(e.message || e).slice(0, 200); }
  await new Promise(r => setTimeout(r, 1000));
  const log = (await tab.requests()).filter(r => r.resourceType === "document" || r.failureText)
    .map(r => ({ u: r.url.length > 140 ? r.url.slice(0, 120) + "…" : r.url, s: r.status, f: r.failureText || null, t: r.resourceType }));
  return { navErr, finalUrl: tab.url(), log };
}, { timeout: 120, args: [pre.href] });
print(JSON.stringify({ pre: { h3: pre.h3, target: pre.target, hrefLen: pre.href?.length }, probe }, null, 1));
await browser.close({ name: "spike23" });
print("CLEANUP:", JSON.stringify(await browser.tabs()));
```
Фактические результаты: поиск загружается (10 h3; consent повторно не показывается — cookie в shared-профиле).
Organic-ссылка: `target:""` (без `_blank`), href = opaque `/goto?url=<token>` (244 символа).
Проба `tab.goto(href)`: log — `www.google.com/goto…` `302 ok` (document), затем **назначение**
`https://pptr.dev/api/…` → `blocked by allowed_domains` (document, без status — аборт до доставки);
`navErr: net::ERR_BLOCKED_BY_CLIENT`; `finalUrl: chrome-error://chromewebdata/` — проба потребляет страницу
поиска (для следующей ссылки нужна ре-навигация на search-URL). Содержимое назначения не загружалось
(скрипты не исполнялись); назначение читается из request log без доставки документа.

### S07.4 Popup: ownership через openerId + scoped cleanup + контроль (исполняемая ячейка; выполнена 2026-11-17)
```js
const ctrl = await browser.open({ name: "spike24-ctrl", app: "chromium", url: "https://example.org/", wait_until: "load", timeout: 60 });
const pop = await browser.open({ name: "spike24", app: "chromium", url: "file://<abs path>/spikes/omp-browser-search/fixtures/popup.html", wait_until: "load", timeout: 60 });
const tabs0 = await browser.tabs();
const myId = tabs0.find(t => t.name === "spike24").targetId;
const snap = () => pop.run(async ({ page }) => {
  const cdp = await page.createCDPSession();
  const { targetInfos } = await cdp.send("Target.getTargets");
  return targetInfos.map(t => ({ targetId: t.targetId, type: t.type, url: t.url, title: t.title,
    openerId: t.openerId ?? null, browserContextId: t.browserContextId ?? null, attached: t.attached ?? null }));
}, { timeout: 30 });
const before = await snap();
await pop.click("#winopen"); await new Promise(r => setTimeout(r, 1500));
const mid = await snap();
await pop.click("#blank");   await new Promise(r => setTimeout(r, 1500));
const after = await snap();
const ids = (a) => new Set(a.map(t => t.targetId));
const newTargets = [...mid.filter(t => !ids(before).has(t.targetId)), ...after.filter(t => !ids(mid).has(t.targetId))];
const closeIds = newTargets.filter(t => t.openerId === myId).map(t => t.targetId); // только с доказанным opener
for (const id of closeIds) {
  await pop.run(async ({ page }, id) => { const cdp = await page.createCDPSession(); return cdp.send("Target.closeTarget", { targetId: id }); }, { timeout: 30, args: [id] });
}
await new Promise(r => setTimeout(r, 1000));
const final = await snap();
const check = { popupGone: closeIds.every(id => !final.some(t => t.targetId === id)),
  tabsAfter: await browser.tabs() };
print(JSON.stringify({ newTargets, closeIds, check }, null, 1));
await browser.close({ name: "spike24" });
await browser.close({ name: "spike24-ctrl" });
print("CLEANUP:", JSON.stringify(await browser.tabs()));
```
Фактические результаты: `#winopen` (`window.open` с именем) и `#blank` (`target="_blank"`) создали по одному
page-target; у обоих `openerId == myId` (targetId своей вкладки из `browser.tabs()`) — ownership доказан;
оба закрыты `Target.closeTarget` (`success:true`), `popupGone:true`. Посторонняя управляемая вкладка
`spike24-ctrl` (example.org) сохранилась (url/title без изменений); `browser.tabs()` после cleanup — `[]`.
Правило cleanup: закрывать только targets с `openerId === myId`; закрывать target по пустому URL нельзя
(в shared-браузере пустой URL не доказывает принадлежность); если openerId недоступен — не закрывать.

### S07.5 Разрешение opaque-токена из страницы без навигации (фрагмент; механизм проверен ранним прогоном, в 2-м раунде не повторено)
Контекст: живая вкладка на странице поиска БЕЗ `allowed_domains`, на странице есть `a[href*="/goto?"]`.
```js
const res = await g2.evaluate(async () => {
  const a = document.querySelector('a[href*="/goto?"]');
  const manual = await fetch(a.href, { redirect: "manual" });   // → status 0, type "opaqueredirect", Location не читается
  const follow = await fetch(a.href, { mode: "no-cors" });      // → type "opaque", follow.url === ""
  const xhr = await new Promise(res => { const x = new XMLHttpRequest(); x.open("GET", a.href);
    x.onload = () => res(x); x.onerror = () => res(x); x.ontimeout = () => res(x); x.timeout = 20000; x.send(); });
  return { xhrStatus: xhr.status, responseURL: xhr.responseURL }; // → onerror, responseURL ""
});
print(JSON.stringify(res));
```
Фактический результат (ранний прогон): ни fetch-manual, ни no-cors, ни XHR не возвращают назначение
(Fetch-спецификация прячет Location для manual 3xx; opaque-ответы не несут url; XHR маскирует responseURL) —
назначение читается из request log пробной навигации (S07.3) или только после полной загрузки назначения.

## S08 — Повторная проверка на OMP 18.22.0 (2026-11-17, исполняемые ячейки; все выполнены)

Контекст: бинарь обновлён до 18.22.0 (19:24), сессия проверок работает на нём (worker-процессы запущены
из `~/.local/bin/omp`, `omp --version` → `omp/18.22.0`). Повторены только S00/S01, S04 и
redirect-проба (контролируемые страницы, без CAPTCHA); R1–R6 повторно не исследовались.

### S08.1 S00/S01: загрузка + browser (исполняемая ячейка; выполнена 2026-11-17)
```js
print("loader:", JSON.stringify({ lib: globalThis.__spike?.lib, hasFacade: !!globalThis.__spike }));
const t1 = await browser.open({ name: "spike1822smoke", app: "chromium", url: "https://example.com" });
print("smoke:", JSON.stringify({ title: await t1.title(), url: await t1.url() }));
await browser.close({ name: "spike1822smoke" });
print("tabsAfterClose:", JSON.stringify(await browser.tabs()));
```
Фактический результат: `Opened tab "spike1822smoke" on headless browser (hidden, shared), titled "Example Domain"`;
title `Example Domain`, url `https://example.com/`; после close — `[]`. PASS.

### S08.2 S04: hidden → live-показ → close+reopen (исполняемая ячейка; выполнена 2026-11-17)
```js
const tab = await browser.open({ name: "spike1822s04", app: "chromium", url: "file://<repo>/spikes/omp-browser-search/fixtures/manual-pause.html" });
const st = await tab.evaluate(() => {
  window.__challenge = "CHL-SECRET-1822";
  document.getElementById("marker").value = "M-1822";
  document.getElementById("note").value = "N-1822";
  localStorage.setItem("spike", "STORAGE-1822");
  return { doc: window.__challenge, field: document.getElementById("marker").value, storage: localStorage.getItem("spike") };
});
print("hiddenState:", JSON.stringify(st));
let showErr = null;
try { await browser.open({ name: "spike1822s04", app: "chromium", headed: true }); }
catch (e) { showErr = String((e && e.message) || e); }
print("showErr:", showErr);
await browser.close({ name: "spike1822s04" });
const t2 = await browser.open({ name: "spike1822s04", app: "chromium", url: "file://<repo>/spikes/omp-browser-search/fixtures/manual-pause.html", headed: true });
const st2 = await t2.evaluate(() => ({ doc: window.__challenge ?? undefined, field: document.getElementById("marker").value, storage: localStorage.getItem("spike") }));
print("afterReopenState:", JSON.stringify(st2));
await browser.close({ name: "spike1822s04" });
print("CLEANUP:", JSON.stringify(await browser.tabs()));
```
Фактические результаты: `hiddenState` — все три маркера (`CHL-SECRET-1822` / `M-1822` / `STORAGE-1822`);
live-показ — ошибка дословно как на 18.21.0: `Tab "spike1822s04" is bound to a different browser (headless hidden). Close it first.`;
close+reopen `headed:true` (открывается `visible, shared` — отдельный процесс с профилем `<profile>`) —
`afterReopenState`: `doc: undefined`, `field: ""`, `storage: null` — document, форма и storage утеряны. S04 = FAIL (без изменений).
API-интроспекция (18.22.0): `browser` — только `close/open/tab/tabs/targets`; у вкладки 111 методов,
show/hide/present/window отсутствуют.

### S08.3 Redirect-проба под allowed_domains, контролируемая страница (исполняемая ячейка; выполнена 2026-11-17)
Контекст: внешний httpbin в момент проверки отдавал `403` на redirect-URL (серверная сторона, не политика),
поэтому использован собственный эфемерный Bun-сервер на loopback; свободность порта 45672 проверена `ss -tlnp` до теста.
```js
const srv = Bun.serve({
  port: 45672, hostname: "127.0.0.1",
  fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/redir") return new Response(null, { status: 302, headers: { location: "https://example.com/" } });
    return new Response("<title>controlled</title>controlled page", { headers: { "content-type": "text/html" } });
  },
});
const r = await browser.open({ name: "spike1822redir", app: "chromium", url: "http://127.0.0.1:45672/", allowed_domains: ["127.0.0.1"] });
let navErr = null;
try { await r.goto("http://127.0.0.1:45672/redir"); }
catch (e) { navErr = String((e && e.message) || e); }
const finalUrl = await r.url();
const log = (await r.requests()).map(x => ({ url: x.url, status: x.status, ok: x.ok, failureText: x.failureText ?? null }));
print("navErr:", navErr, "finalUrl:", finalUrl);
print("log:", JSON.stringify(log, null, 1));
await browser.close({ name: "spike1822redir" });
srv.stop(true);
print("CLEANUP:", JSON.stringify(await browser.tabs()));
```
Фактический результат: log — `http://127.0.0.1:45672/` → `200 ok`; `/redir` → `302` (ok:false);
назначение `https://example.com/` → `blocked by allowed_domains` (document, без status — аборт до доставки);
`navErr: net::ERR_BLOCKED_BY_CLIENT at http://127.0.0.1:45672/redir`. `finalUrl` сразу после throw — прежний
разрешённый URL (тайминг; на 18.21.0 фиксировалось конечное `chrome-error://chromewebdata/` — см. S07.2).
Механизм reader-policy на 18.22.0 подтверждён. Cleanup: вкладка закрыта, сервер остановлен, `tabs()` → `[]`.

## S09 — Решение 01: видимый Chromium и GPU (2026-11-17, исполняемые ячейки; выполнены + воспроизводимые версии по R8/R9, ревью 04)

Контекст: OMP 18.22.0 (сессия на нём), managed Chromium 150.0.7871.24, графический дисплей, машина с аппаратными GPU
(2× NVIDIA GPU, hardware-accelerated). CAPTCHA не провоцировалась;
все страницы — контролируемые (file:// fixture, about:blank, chrome://gpu, example.org). Отчёты: `01-visible-gpu.md`,
раздел «Решение 01» в `00-runtime.md`.

### S09.1 R7: повторная загрузка загрузчика в свежем JS Eval (исполняемые ячейки; выполнены 2026-11-17)
Подготовка (bash):
```bash
mkdir -p /tmp/<trace>/spike-lib
cp spikes/omp-browser-search/bootstrap.js /tmp/<trace>/
cp spikes/omp-browser-search/spike-lib/lib.js /tmp/<trace>/spike-lib/
md5sum /tmp/<trace>/bootstrap.js spikes/omp-browser-search/bootstrap.js  # совпадает
```
Вызов 1 (исполняемая ячейка; `reset:true` = свежее ядро, `%load` — единственный код в ячейке):
`eval {language:"js", reset:true, code: "%load /tmp/<trace>/bootstrap.js"}`
→ `{"ok":true,"lib":"00.1"}`. Путь вне cwd; относительный импорт `./spike-lib/lib.js` разрешён от каталога скрипта.

Вызов 2 (исполняемая ячейка, то же ядро):
```js
const fresh = {
  oldKernelGlobalGone: globalThis.__cellProbe === undefined, // S02-маркер старого ядра — должен исчезнуть после reset
  facade: !!globalThis.__spike,
  libVersion: globalThis.__spike?.libVersion,
  schemaVersion: globalThis.__spike?.schemaVersion,
  fpTest: globalThis.__spike?.fingerprint("тест"),
  echo: globalThis.__spike?.echoData({ n: 1, s: "пробел и 'кавычка'" }),
};
print(JSON.stringify(fresh));
```
→ `{"oldKernelGlobalGone":true,"facade":true,"libVersion":"00.1","schemaVersion":1,"fpTest":{"length":4,"sum":358},"echo":{"roundtrip":{"n":1,"s":"пробел и 'кавычка'"}}}`.
R7 = PASS. Примечание: строка S00 (раунд 18.21.0) записывает для «тест» `sum:716` — историческая запись,
пересчёт кодовых точек даёт 358 (1090%997=93; +1077→173; +1089→265; +1090→358); строка S00 не тронута.

### S09.2 GPU baseline: managed headed без argv (исполняемая ячейка; выполнена 2026-11-17)
```js
const base = await browser.open({ name: "spike1822gpu", app: "chromium", headed: true, url: "about:blank", timeout: 60 });
const webgl = await base.evaluate(() => {
  const c = document.createElement("canvas");
  const gl = c.getContext("webgl");
  if (!gl) return { context: null };
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  return { context: "ok",
           vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
           renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
});
print("baseline webgl:", JSON.stringify(webgl));
await base.goto("chrome://gpu", { timeout: 60 });
const gpu = await base.evaluate(() => {
  const sr = document.querySelector("info-view").shadowRoot; // chrome://gpu (Chrome 150) держит текст в shadow DOM
  const lines = sr.textContent.split("\n").map(s => s.trim()).filter(Boolean);
  return { summary: lines.filter(l => /GPU Info|Canvas:|Compositing:|WebGL:|Rasterization:|OpenGL:/.test(l)).slice(0, 8),
           gpus: lines.filter(l => /^GPU\d/.test(l)).slice(0, 2) };
});
print("baseline chrome://gpu:", JSON.stringify(gpu, null, 1));
```
Фактический результат: `Opened tab "spike1822gpu" on headless browser (visible, shared)`; webgl —
`ANGLE (NVIDIA Corporation, NVIDIA GeForce GPU/PCIe/SSE2, OpenGL 4.5.0)`; chrome://gpu —
Canvas/Compositing/Rasterization/WebGL/WebGPU: **Hardware accelerated**, GPU0 `VENDOR=<redacted>, DEVICE=<redacted>, DRIVER_VERSION=<redacted> *ACTIVE*`.
Аргументы browser-процесса (PID <redacted>, профиль `<profile>`, `/proc/<pid>/cmdline`): без `--disable-gpu`,
без `--use-angle`; хвост: `--no-sandbox --disable-setuid-sandbox --disable-blink-features=AutomationControlled
--allow-file-access-from-files --hide-scrollbars --window-size=1365,768 --no-startup-window --remote-debugging-port=0 about:blank`.
(Для справки: headless shared-процесс OMP запускает с `--use-angle=swiftshader-webgl` — software WebGL.)

### S09.3 GPU: argv у managed Chromium (выполнено 2026-11-17; воспроизводимая безопасная проверка по R8)
Документация 18.22.0: таблица Open options — `argv` только в строке `app` («argv supplies extra CLI args for an
executable path»); Browser modes: «**Spawned (app executable path):** … `argv` applies only here»; у Managed Chromium
опций запуска нет. Live-проверка гипотезы «а вдруг argv передаётся и managed» — **что выполнялось (история, 2026-11-17)**:

1. `const t = browser.tab("spike1822gpu"); await t.close({ kill: true, timeout: 30 });` → `Released managed tab "spike1822gpu"`, `tabs()` → `[]`;
   **shared-процесс НЕ завершился** (PID <redacted> жив) — у managed-режима API перезапуска shared-браузера нет.
2. **Отклонение (история только, не воспроизводится — R8)**: `kill <redacted>` (bash) — выполнен на основании `browser.tabs()` → `[]`,
   но этот список **не** доказывает отсутствие в общем процессе других targets/пользователей (S07.4: targets/popups в
   `browser.tabs()` не появляются); отсутствие чужих targets **не подтверждено**. Шаг не входит в воспроизводимую
   последовательность и не повторяется для дополнительного доказательства (COMMON, обязательное ограничение 7;
   решение 01 — работать со своими вкладками, не менять shared-профиль/режим запуска самовольно). Daemon сам
   запустил новый browser при следующем open (PID <redacted>).
3. (исполнено, история)
```js
const t2 = await browser.open({ name: "spike1822gpu2", app: "chromium", headed: true, url: "about:blank", argv: ["--disable-gpu"], timeout: 90 });
const webgl = await t2.evaluate(() => {
  const c = document.createElement("canvas");
  const gl = c.getContext("webgl");
  if (!gl) return { context: null };
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  return { context: "ok", renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
});
print("argv-tab webgl:", JSON.stringify(webgl));
```
→ `Opened tab "spike1822gpu2" on headless browser (visible, shared)`; webgl — тот же `ANGLE (NVIDIA … NVIDIA GPU …)`.
4. (bash, история) Новый browser-процесс: PID <redacted> (профиль `<profile>`); в `/proc/<redacted>/cmdline`
   **`--disable-gpu` отсутствует**; gpu-process запущен (PID <redacted>).

**Воспроизводимая последовательность (без kill shared-Chromium; R8):**
1. (исполняемая ячейка; воспроизводимая версия, не исполнялась — статическая проверка по R8/R9 достаточна)
```js
// Безопасный argv-проб: перезапуск shared-процесса не нужен. Если shared headed-браузер уже работает,
// он будет переиспользован — проб доказывает, что argv не добавляется к существующему процессу.
const p = await browser.open({ name: "spike1822argv", app: "chromium", headed: true, url: "about:blank", argv: ["--disable-gpu"], timeout: 90 });
const webgl = await p.evaluate(() => {
  const c = document.createElement("canvas");
  const gl = c.getContext("webgl");
  if (!gl) return { context: null };
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  return { context: "ok", renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
});
print("argv probe webgl:", JSON.stringify(webgl));
await browser.close({ name: "spike1822argv", timeout: 30 });
print("after argv-probe close:", JSON.stringify(await browser.tabs()));
```
   Ожидание: WebGL — аппаратный (как baseline S09.2); после close — только оставшиеся свои вкладки.
2. (bash) Убедиться, что в cmdline shared headed-процесса нет `--disable-gpu`:
   `pgrep -f '<profile>' | head -1` → `tr '\0' ' ' < /proc/<pid>/cmdline`.
3. Если fresh launch общего процесса понадобится в будущем (сейчас не требуется): сначала подтверждённый
   изолированный владелец/окружение, а не один пустой managed-list.

Вывод: `argv` при `app:"chromium"` **игнорируется** — доки + записанные наблюдения (cmdline fresh-запуска PID <redacted>,
WebGL, gpu-process). GPU в managed-режиме — `UNAVAILABLE`; effective: аппаратный GPU. `UNAVAILABLE` обосновывается
без fresh launch общего процесса (R8). Вкладка `spike1822gpu2` во воспроизводимой версии S09.5 **не** используется
(там открывается своя видимая вкладка).

### S09.4 GPU candidate: spawned executable path + argv (исполняемая ячейка; NOT_RUN — окружение; 2026-11-17)
```js
let spawn;
try {
  spawn = await browser.open({
    name: "spike1822gpu3",
    app: "~/.omp/puppeteer/chrome/linux-150.0.7871.24/chrome-linux64/chrome",
    argv: ["--disable-gpu", "--window-size=1280,800"],
    url: "about:blank",
    timeout: 90,
  });
} catch (e) { print("spawn open error:", String((e && e.message) || e)); }
```
→ `spawn open error: Failed to attach to chrome on http://127.0.0.1:45987: Timed out waiting for CDP endpoint`.
Диагноз (bash, не OMP): ручной запуск того же бинаря `chrome --headless=new --disable-gpu --no-first-run
--user-data-dir=/tmp/<trace> --dump-dom about:blank` → zygote FATAL
`No usable sandbox! … Ubuntu … disabled unprivileged user namespaces with AppArmor … try using --no-sandbox`.
На этой системе Chromium без `--no-sandbox` не стартует (тот же признак, что у managed-запуска OMP); решение 01
sandbox-флаги не разрешает → candidate NOT_RUN. OMP при попытке создал свой профиль
`~/.omp/browser-profiles/<profile>` (оставлен — состояние OMP). /tmp-профиль диагноза удалён.

### S09.5 Новый S04: видимый workflow (выполнен 2026-11-17 с ручным участием; воспроизводимые версии по R8/R9)

**История (2026-11-17, с ручным участием):** видимая вкладка исторического прогона — `spike1822gpu2` (из GPU-секции S09.3 —
по R8 отделено: воспроизводимая версия открывает свою вкладку через `browser.open`, без зависимости от GPU-подготовки);
control-вкладка — `spike1822ctrl2` (example.org, hidden). Исторический verdict: все 6 `true` (ниже).
Перед повторным прогоном убедиться, что вкладок с именами `spike1822ctrl2`/`spike1822s04v` нет (`browser.tabs()`).

Вызов A (исполняемая ячейка; воспроизводимая версия по R8/R9, исторический прогон — с поправками, отмеченными ниже; пауза после неё):
```js
const ctrl = await browser.open({ name: "spike1822ctrl2", app: "chromium", url: "https://example.org/", wait_until: "load", timeout: 60 });
// R8: видимая вкладка — своя, открывается через browser.open, а не вкладка GPU-секции
const vis = await browser.open({ name: "spike1822s04v", app: "chromium", headed: true, url: "about:blank", timeout: 60 });
await vis.goto("file://<repo>/spikes/omp-browser-search/fixtures/manual-pause.html", { timeout: 60 });
const st = await vis.evaluate(() => {
  window.__s04b = { marker: "CHL-SECRET-1822B", loadedAt: Date.now() };
  document.getElementById("marker").value = "M-1822B";
  document.getElementById("note").value = "N-1822B";
  localStorage.setItem("spike1822b", "STORAGE-1822B");
  return { doc: window.__s04b, field: document.getElementById("marker").value,
           storage: localStorage.getItem("spike1822b"), status: document.getElementById("status").dataset.submitted };
});
print("state after setup:", JSON.stringify(st));
// R9: исходный loadedAt ТЕКУЩЕГО запуска A сохраняется в основном Eval (ядре), не как константа
globalThis.__s04b_expect = st.doc.loadedAt;
print("expect (текущий запуск A):", globalThis.__s04b_expect);
print("tabs:", JSON.stringify(await browser.tabs()));
```
→ (исторический прогон, вкладка `spike1822gpu2`) control-вкладка открыта (hidden, shared, example.org); `state after setup`:
`doc:{marker:"CHL-SECRET-1822B",loadedAt:1794939181903}`, field `M-1822B`, storage `STORAGE-1822B`, status `false`.
Конец вызова = **пауза**. `1794939181903` — значение запуска A исторического прогона, оставлено только в описании
исторического результата (R9).

Ручное действие (история; координация через `ask`; не повторялось — не требуется): пользователь в **видимом** окне (заголовок «Spike manual pause») ввёл в поле
«маркер» `V4X9Q`, в «заметка» — `punk`, нажал «Отправить» (под формой «отправлено»); окно не закрывал. Подтверждено через `ask`.

Вызов B (исполняемая ячейка; resume; воспроизводимая версия по R9; выполняется в том же Eval-ядре, что и вызов A — без `reset`):
```js
const expected = globalThis.__s04b_expect; // R9: исходный loadedAt ТЕКУЩЕГО запуска A
const vis = browser.tab("spike1822s04v");
const st = await vis.evaluate(() => ({
  doc: window.__s04b ?? undefined,
  marker: document.getElementById("marker").value,
  note: document.getElementById("note").value,
  status: document.getElementById("status").dataset.submitted,
  statusMarker: document.getElementById("status").dataset.marker ?? null,
  storage: localStorage.getItem("spike1822b"),
  url: location.href,
}));
const verdict = {
  expectPresent: expected !== undefined,
  noReload_docMarkerIntact: st.doc?.marker === "CHL-SECRET-1822B",
  noReload_loadedAtUnchanged: expected !== undefined && st.doc?.loadedAt === expected,
  manualInput_seen: st.marker === "V4X9Q",
  formSubmitted: st.status === "true" && st.statusMarker === "V4X9Q",
  storagePreserved: st.storage === "STORAGE-1822B",
  samePage: st.url === "file://<repo>/spikes/omp-browser-search/fixtures/manual-pause.html",
};
print("resume state:", JSON.stringify(st));
print("verdict:", JSON.stringify(verdict));
```
→ (исторический прогон) verdict: все 6 `true` (document-глобалы intact — **без reload**; ручные `V4X9Q`/`punk` видны; форма отправлена;
localStorage сохранён; страница та же). Воспроизводимый прогон без ручного действия в паузе: `expectPresent`, `noReload_*`,
`storagePreserved`, `samePage` — обязаны быть `true`; `manualInput_seen`/`formSubmitted` — `false`.

Вызов C (исполняемая ячейка; cleanup; воспроизводимая версия по R8):
```js
await browser.close({ name: "spike1822s04v", timeout: 30 });
const afterOwn = await browser.tabs();
print("after own close:", JSON.stringify(afterOwn));
const ctrlSurvived = afterOwn.some(t => t.name === "spike1822ctrl2" && t.url === "https://example.org/" && t.title === "Example Domain");
await browser.close({ name: "spike1822ctrl2", timeout: 30 });
print("CLEANUP:", JSON.stringify(await browser.tabs()), "ctrlSurvivedBeforeOwnClose:", ctrlSurvived);
```
→ (исторический прогон) после close своей вкладки control-вкладка жива (тот же targetId `8403984054C7F0572A94C4955BA9D4A7`, url/title без
изменений) — `ctrlSurvivedBeforeOwnClose:true`; после close control — `CLEANUP: []`. Новый S04 = PASS (история; воспроизводимые
версии ячеек проверены статически по R8/R9, без live-повтора и без ручного участия).
