import test from "node:test";
import assert from "node:assert/strict";
import { createDuckDuckGoAdapter, ddgSearchUrl, classifyDdgDocument } from "../src/duckduckgo.js";
import { resolveDdgHref } from "../src/duckduckgo-url.js";
import { createFacade } from "../src/facade.js";
import { createBrowserAdapter } from "../src/browser.js";
import { createFakeBrowser } from "../testing/fake-browser.js";

const query = "'\");globalThis.__c03_injected = true;// Я 😀 & ? #";
const cards = [
  { title: "One", href: "https://example.org/one?q=1#part", snippet: "First only" },
  { title: "Two", href: "/l/?uddg=https%3A%2F%2Fexample.net%2Ftwo", snippet: "" },
  { title: "Three", href: "/opaque?token=fixture", snippet: "Third only" },
];

function setup(page = {}, overrides = {}) {
  const { browser, state, calls } = createFakeBrowser();
  browser.state = state;
  browser.calls = calls;
  const base = createBrowserAdapter({ browser, headedDefault: false });
  const originalOpen = base.openTab;
  base.openTab = async (task, options) => {
    const opened = await originalOpen(task, options);
    if (opened.ok) {
      const tab = browser.tab(opened.record.name);
      const generic = tab.evaluate;
      tab.evaluate = async (fn) => {
        if (fn.name !== "extractDdgDocument") return generic(fn);
        if (overrides.evaluate) return overrides.evaluate();
        return { href: await tab.url(), timeOrigin: 1, readyState: "complete", cards: [], ...page };
      };
    }
    return opened;
  };
  const facade = createFacade({
    browser, browserAdapter: base,
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [createDuckDuckGoAdapter()],
  });
  return { browser, facade };
}

test("D01/D03 adapter preserves query data, limits, snippet boundaries and provenance", async () => {
  const { browser, facade } = setup({ cards });
  const result = await facade.search({ query, limitPerEngine: 2 });
  assert.equal(new URL(ddgSearchUrl(query)).searchParams.get("q"), query);
  assert.equal(globalThis.__c03_injected, undefined);
  assert.equal(result.status, "ok");
  assert.equal(result.results.length, 2);
  assert.equal(result.engines[0].extractedCount, 3);
  assert.equal(result.engines[0].returnedCount, 2);
  assert.equal(result.results[0].snippet, "First only");
  assert.equal(result.results[1].snippet, undefined);
  assert.equal(result.results[1].urlStatus, "decoded");
  assert.match(result.results[0].sourceId, /^s_[0-9a-f]{16}$/);
  assert.deepEqual(result.results.map((r) => r.occurrences), [
    [{ engine: "duckduckgo", rank: 1 }], [{ engine: "duckduckgo", rank: 2 }],
  ]);
  assert.equal(browser.calls.goto, 1);
  assert.equal((await browser.tabs()).length, 0);
  await facade.close({ taskId: result.taskId });
});

test("D02 empty requires explicit evidence; malformed cards and unknown DOM are markup_changed", () => {
  assert.equal(classifyDdgDocument({ empty: true, cards: [] }, 5).status, "empty");
  assert.equal(classifyDdgDocument({ cards: [] }, 5).status, "markup_changed");
  assert.equal(classifyDdgDocument({ empty: true, malformedCards: 1, cards: [] }, 5).status, "markup_changed");
});

test("D04/D05 consent/challenge pause once, keep tab, resume reads without submit/reload", async () => {
  for (const marker of ["hasConsentWidget", "hasChallengeForm"]) {
    const page = { [marker]: true, href: "https://duckduckgo.com/anomaly" };
    const { browser, facade } = setup(page);
    const first = await facade.search({ query: "fixture" });
    assert.equal(first.status, "needs_user_action");
    assert.equal(first.pending.phase, "search");
    assert.equal((await browser.tabs()).length, 1);
    // Deterministic simulation of explicit user continuation, not live action.
    const again = await facade.resume({ taskId: first.taskId, operationId: first.operationId });
    assert.deepEqual(again.pending, first.pending);
    assert.equal(browser.calls.goto, 1);
    page[marker] = false;
    delete page.href;
    page.cards = cards;
    const done = await facade.resume({ taskId: first.taskId, operationId: first.operationId });
    assert.equal(done.status, "ok");
    assert.equal(done.operationId, first.operationId);
    assert.equal(browser.calls.goto, 1);
    assert.equal(done.results[2].url, null);
    assert.equal(done.results[2].diagnosticHref, "/opaque?token=fixture");
    assert.equal((await browser.tabs()).length, 0);
    const evaluations = browser.calls.evaluate;
    await facade.resume({ taskId: first.taskId, operationId: first.operationId });
    assert.equal(browser.calls.evaluate, evaluations);
    await facade.close({ taskId: first.taskId });
  }
});

test("D05 bounded extraction timeout and navigation error close owned tabs without retry", async () => {
  const { browser, facade } = setup({}, { evaluate: () => { throw new Error("Timed out"); } });
  const result = await facade.search({ query: "fixture" });
  assert.equal(result.engines[0].status, "timeout");
  assert.equal(browser.calls.goto, 1);
  assert.equal((await browser.tabs()).length, 0);
  await facade.close({ taskId: result.taskId });
  const second = setup();
  second.browser.state.gotoError = new Error("network failed");
  const failed = await second.facade.search({ query: "fixture" });
  assert.equal(failed.engines[0].status, "navigation_error");
  assert.equal(second.browser.calls.goto, 1);
  assert.equal((await second.browser.tabs()).length, 0);
});

test("D05 an unresolved DOM evaluation is bounded by the remaining deadline", async () => {
  const { browser } = createFakeBrowser();
  const base = createBrowserAdapter({ browser });
  const open = base.openTab;
  base.openTab = async (...args) => {
    const result = await open(...args);
    browser.tab(result.record.name).evaluate = () => new Promise(() => {});
    return result;
  };
  const { createTask } = await import("../src/state.js");
  const { LIMITS } = await import("../src/version.js");
  const task = createTask({ id: "t_0000000000000305", config: { engineMode: "duckduckgo" }, limits: LIMITS, createdAtMs: Date.now() });
  const start = Date.now();
  const result = await createDuckDuckGoAdapter().search({ task, browser, browserAdapter: base, query: "fixture", limit: 5, remainingMs: 1100, deadlineAtMs: start + 1100 });
  assert.equal(result.status, "timeout");
  assert.ok(Date.now() - start < 2000);
  assert.equal((await browser.tabs()).length, 0);
});

test("D01 DDG decoder is narrow and preserves unsafe/opaque hrefs unresolved", () => {
  for (const href of ["/opaque?t=1", "/?q=related", "javascript:alert(1)", "http://127.0.0.1/", "/l/?uddg=not-a-url", "/l/?uddg=https%3A%2F%2Fexample.org&uddg=https%3A%2F%2Fexample.net", "https://duckduckgo.com/y.js?u=fixture", "https://user:pass@duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org", "x".repeat(2050)]) {
    const result = resolveDdgHref(href);
    assert.equal(result.url, null, href);
    assert.equal(result.urlStatus, "unresolved");
    assert.ok(Array.from(result.diagnosticHref).length <= 500);
  }
  assert.deepEqual(resolveDdgHref("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2F%3Fa%3D1%23part"), { url: "https://example.org/?a=1#part", urlStatus: "decoded" });
});
