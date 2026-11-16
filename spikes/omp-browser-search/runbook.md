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

```js
const tab = await browser.open({ name: "spike02", app: "chromium", url: "https://example.com", wait_until: "load", timeout: 60 });
const weird = 'кошки "двойные" \'одиночные\' `бэктики` ${7*7} \\n \\t \\r \\ \n новая\n ещё\n и emoji 🦊 中文';
const viaEvaluate = await tab.evaluate((s) => ({ len: s.length, eq: s === 'кошки "двойные" \'одиночные\' `бэктики` ${7*7} \\n \\t \\r \\ \n новая\n ещё\n и emoji 🦊 中文' }), weird);
const viaRunArgs  = await tab.run(async ({ tab }, s) => ({ len: s.length, eq: s === 'кошки "двойные" \'одиночные\' `бэктики` ${7*7} \\n \\t \\r \\ \n новая\n ещё\n и emoji 🦊 中文' }), { args: [weird], timeout: 30 });
const struct = { a: [1,2,3], b: { c: "двойка" }, d: true, e: null, f: 1.5 };
const retEval = await tab.evaluate((s) => s, struct);
const retRun  = await tab.run(async ({ tab }, s) => s, { args: [struct], timeout: 30 });
const boundary = await tab.run(async ({ tab, page }) => {
  await tab.evaluate(() => { window.__mainWorldProbe = "main"; });
  return {
    runSide: { bun: typeof Bun, fs: typeof fs, fetch: typeof fetch, process: typeof process },
    cellProbeVisibleInRun: typeof globalThis.__cellProbe, // задавать globalThis.__cellProbe в ячейке ДО run
    mainWorldViaTabEvaluate: await tab.evaluate(() => window.__mainWorldProbe),
    mainWorldViaPageEvaluate: await page.evaluate(() => window.__mainWorldProbe),
    pageSeesBun: await tab.evaluate(() => typeof Bun),
  };
}, { timeout: 30 });
let codeWithArgsErr = null;
try { await tab.run("return 1;", { args: ["x"], timeout: 10 }); } catch (e) { codeWithArgsErr = String(e.message || e).slice(0,160); }
print(JSON.stringify({ viaEvaluate, viaRunArgs, retEval, retRun, boundary, codeWithArgsErr }, null, 1));
```
Фактические результаты: `eq:true` (len 83) в обоих каналах; структурированные объекты возвращаются без искажений;
`runSide` = `{bun:"object", fs:"object", fetch:"function", process:"object"}` (полный Bun/Node runtime в tab.run);
`cellProbeVisibleInRun:"undefined"` (ядро eval и runtime tab.run изолированы);
`mainWorldViaTabEvaluate` и `mainWorldViaPageEvaluate` оба = `"main"` → **tab.evaluate и page.evaluate делят main world
страницы (проверено; расходится с доковым описанием «isolated world» для «прочих Puppeteer evaluations»)**;
`pageSeesBun:"undefined"`; ошибка code-string+args: `"tab.run() passes args only to a function; a code string receives none"`.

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

## S04 — видимость (результат: частичный, см. отчёт)

- Показать: работает (S03, `headed: true` при open).
- Скрыть живую вставку: `browser.open({ name, headed: false })` → ошибка
  `Tab "spike03" is bound to a different browser (headless visible). Close it first.`
  Поддерживаемого live-скрытия окна managed Chromium на Linux нет (проверено по исходникам бинарника:
  `ZNt` обрабатывает только webkit-вкладки; `nDt` закрывает только вкладки `kindTag==="headless"`;
  changelog: «Chromium tabs still change mode with the next open»).
- Close + reopen той же страницы: в-документное состояние формы сбрасывается, **и localStorage не
  сохраняется** — видимый и скрытый shared-браузеры — разные экземпляры с разными профилями
  (проверено: `spike.openedAt` после close+reopen = `null`).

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
