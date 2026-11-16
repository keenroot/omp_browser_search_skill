# Runbook контракта 00: точная последовательность вызовов OMP (S00–S05)

Все вызовы — инструмент `eval`, `language: "js"`. Среда: OMP 18.21.0, JS-ядро — bundled Bun 1.4.4,
managed Chromium = Chrome for Testing 150.0.7871.24 (`~/.omp/puppeteer/chrome/linux-150.0.7871.24`),
графический дисплей (для headed-шагов). cwd сессии — корень workspace.

Файлы: `spikes/omp-browser-search/bootstrap.js`, `spikes/omp-browser-search/spike-lib/lib.js`,
`spikes/omp-browser-search/fixtures/manual-pause.html`. Для S00 — копия bootstrap+lib в
`/tmp/<trace>/` (вне cwd):

```bash
mkdir -p /tmp/<trace>/spike-lib
cp spikes/omp-browser-search/bootstrap.js /tmp/<trace>/
cp spikes/omp-browser-search/spike-lib/lib.js /tmp/<trace>/spike-lib/
```

## S00 — загрузчик (2 вызова)

1. `eval {language:"js", reset:true, code: "%load /tmp/<trace>/bootstrap.js"}`
   → `{"ok":true,"lib":"00.1"}`. `reset:true` имитирует свежее ядро (в реальной новой сессии reset не нужен).
   Ключевой факт: `./spike-lib/lib.js` разрешается от каталога скрипта, а не от cwd
   (в cwd `spike-lib/` нет — проверено `fs.existsSync`).
2. Проверка facade в следующем вызове (ядро живо, состояние сохранено):
   ```js
   const f = globalThis.__spike;
   print({ lib: f.libVersion, fp: f.fingerprint("тест"), echo: f.echoData({n:1}) });
   ```
   → `{ lib: "00.1", fp: {length:4, sum:...}, echo: {roundtrip:{n:1}} }`.

## S01 — managed Chromium (2 вызова)

1.
   ```js
   const tab = await browser.open({ name: "spike01", app: "chromium", url: "https://example.com", wait_until: "load", timeout: 90 });
   print({ title: await tab.title(), url: await tab.url(),
           ua: await tab.evaluate(() => navigator.userAgent),
           tabs: await browser.tabs() });
   ```
   → строка open: `Opened tab "spike01" on headless browser (hidden, shared)`; title `Example Domain`;
   UA содержит `Chrome/150`; в `tabs()` — `kind:"headless"`.
2. `await browser.close({ name: "spike01" }); print(await browser.tabs());` → `Released managed tab "spike01"`, `[]`.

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

## S07 (повторные проверки по R1) — сеть-политика A/B, redirect, popup

Механизм наблюдения — `tab.requests()` (request log вкладки; `failureText` различает policy-аборт и сетевую
ошибку). Целевой loopback: `127.0.0.1:45671` — порт вне bad-port списка Fetch, до тестов проверено
`ss -tlnp` (на loopback на этом порту ничего не слушало) → реальные внутренние сервисы не затрагивались.

```js
// A: без политики (вкладка на https://example.com)
const A = await tabA.run(async ({ tab, page }) => {
  const f = async (u) => page.evaluate(async (url) => {
    try { const r = await fetch(url, { mode: "no-cors" }); return "ok-" + r.status; } catch (e) { return "ERR"; }
  }, u);
  const loopA = await f("http://127.0.0.1:45671/");
  const extA  = await f("https://httpbin.org/ip");
  await new Promise(r => setTimeout(r, 500));
  return { loopA, extA, log: (await tab.requests()).map(r => ({ u: r.url, s: r.status, f: r.failureText })) };
}, { timeout: 120 });
// B: та же страница, allowed_domains ["example.com","www.example.com"] — те же URL + разрешённый
const B = await tabB.run(async ({ tab, page }) => { /* то же, плюс f("https://example.com/") */ };
```
Фактические результаты: A: loop → `ERR` + log `net::ERR_CONNECTION_REFUSED` (запрос вышел на loopback),
ext → 200 (запрос вышел наружу). B: loop → `ERR` + log `blocked by allowed_domains`; ext → `ERR` +
`blocked by allowed_domains`; example.com → 200. Вывод: отказ при `allowed_domains` — policy-аборт
(различимый текст; контроль без политики для тех же URL показывает уходящий/успешный запрос).

```js
// redirect с разрешённого хоста на запрещённое назначение
const rt = await browser.open({ name: "spike16", app: "chromium", url: "about:blank", timeout: 30, allowed_domains: ["httpbin.org"] });
await rt.goto("https://httpbin.org/redirect-to?url=https%3A%2F%2Fexample.com%2F&status_code=302", { timeout: 45 });
```
→ `net::ERR_BLOCKED_BY_CLIENT`, вкладка на `about:blank`; log: httpbin `302 ok`, затем `example.com` →
`blocked by allowed_domains` — назначение redirect покрывается политикой.

```js
// popup: diff CDP Target.getTargets до/после кликов (fixture popup.html)
const snap = () => pop.run(async ({ page }) => {
  const cdp = await page.createCDPSession();
  const { targetInfos } = await cdp.send("Target.getTargets");
  return targetInfos.filter(t => t.type === "page").map(t => t.targetId.slice(0, 8) + "|" + (t.url || "(empty)"));
}, { timeout: 30 });
const before = await snap();
await pop.click("#winopen"); await new Promise(r => setTimeout(r, 2000));
const afterWinOpen = await snap();
await pop.click("#blank");   await new Promise(r => setTimeout(r, 2000));
const afterBlank = await snap();
```
Фактические результаты: клик `_blank` → +1 новый page-target; повторный `window.open` с тем же именем →
нового target не появилось (переиспользование именованного окна — правдоподобно, не подтверждено).
Popup-targetы отсутствуют в `browser.tabs()` (managed-список); `browser.targets()` существует
(сериализуемая проекция ограничена `_targetId`); содержимое data:-попапов из target-list не читается.
Очистка неуправляемых target'ов: CDP `Target.closeTarget` по каждому `type:"page"` с пустым url.

```js
// Google /goto под строгим allowlist + разрешение opaque-токена
// вкладка: https://www.google.com/search?q=... c allowed_domains ["google.com","www.google.com"]
await g.run(async ({ tab }) => { await tab.click('a[href*="/goto?"]', { timeout: 20 }); }, { timeout: 60 });
// → URL не изменился, в tab.requests() нет нового document-запроса
// разрешение токена из страницы (без allowlist):
await g2.evaluate(async () => {
  const a = document.querySelector('a[href*="/goto?"]');
  const manual = await fetch(a.href, { redirect: "manual" });   // → status 0, type "opaqueredirect", Location null
  const follow = await fetch(a.href, { mode: "no-cors" });      // → type "opaque", r.url === ""
  const xhr = await new Promise(res => { const x = new XMLHttpRequest(); x.open("GET", a.href); x.onload = () => res(x); x.onerror = () => res(x); x.ontimeout = () => res(x); x.timeout = 20000; x.send(); });
  return { xhrOn: xhr.status, responseURL: xhr.responseURL };   // → onerror, responseURL ""
});
```
Фактический результат: opaque-токен из страницы без навигации не разрешается ни одним из трёх способов
(Fetch-спецификация прячет Location для manual 3xx; opaque-ответы не несут url; XHR маскирует responseURL) —
разрешение только топ-левел навигацией (S06: `tab.url()` после follow = `https://www.selenium.dev/`).
