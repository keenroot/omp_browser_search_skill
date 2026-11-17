import { readFile } from "node:fs/promises";
import { createFacade } from "../src/facade.js";
import { createBrowserAdapter } from "../src/browser.js";
import { createDuckDuckGoAdapter } from "../src/duckduckgo.js";
import { createTask } from "../src/state.js";
import { LIMITS } from "../src/version.js";

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

export function ddgFacade(browser, browserAdapter = undefined) {
  return createFacade({ browser, browserAdapter,
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [createDuckDuckGoAdapter()],
  });
}

// Consume the RU search page opened by the diagnostic observation. The wrapper
// records the exact targetId of that test-owned tab before production openTab
// reuses it. This does not issue another query or adopt an unrelated tab.
export async function checkObservedRu({ browser, name = "c03-observe-ru" }) {
  const info = (await browser.tabs()).find((tab) => tab.name === name);
  assert(info, "RU observation tab is missing");
  const adapter = createBrowserAdapter({ browser });
  const open = adapter.openTab;
  adapter.openTab = async (task, options) => {
    if (!task.browser.tabs.size) {
      task.browser.tabs.set(options.slot, { name, targetId: info.targetId,
        slot: options.slot, url: await browser.tab(name).url(),
        allowedHosts: ["duckduckgo.com"], kind: "search", createdAtMs: Date.now() });
    }
    return open(task, options);
  };
  const api = ddgFacade(browser, adapter);
  const result = await api.search({ query: "документация Python", limitPerEngine: 3 });
  if (result.status !== "needs_user_action") await api.close({ taskId: result.taskId });
  return { result, ownTabPresent: (await browser.tabs()).some((t) => t.targetId === info.targetId), api };
}

// Real Chromium, routed local HTML fixtures. No DDG request is delivered.
// The DOM extractor and engine/facade are the production code unchanged.
export async function runDdgFixtures({ browser }) {
  const output = {};
  const names = ["organic", "empty", "unknown", "consent", "challenge"];
  for (const name of names) {
    const body = await readFile(new URL(`../test/fixtures/ddg/${name}.html`, import.meta.url), "utf8");
    const adapter = createBrowserAdapter({ browser, headedDefault: false });
    const open = adapter.openTab;
    let ownedTask;
    adapter.openTab = (task, options) => {
      ownedTask = task;
      return open(task, { ...options, routes: [{
        pattern: "https://duckduckgo.com/**", options: { status: 200, contentType: "text/html", body },
      }] });
    };
    const api = ddgFacade(browser, adapter);
    const query = "'\");globalThis.__c03_injected=true;// Я 😀 &?#";
    const result = await api.search({ query, limitPerEngine: 3 });
    const expected = { organic: "ok", empty: "empty", unknown: "markup_changed", consent: "needs_user_action", challenge: "needs_user_action" }[name];
    assert(result.engines[0].status === expected, `${name}: unexpected ${result.engines[0].status}`);
    assert(globalThis.__c03_injected === undefined, "query executed in Eval");
    if (name === "organic") {
      assert(result.results.length === 3, "organic count");
      assert(result.results[0].title === "First & Unicode Я 😀", "Unicode fixture title");
      assert(result.results[0].snippet === "Only first snippet", "first snippet boundary");
      assert(!result.results[1].snippet, "missing snippet");
      assert(result.results[2].snippet === "Only third snippet", "third snippet boundary");
      assert(result.results[1].urlStatus === "decoded", "wrapper decoder");
      assert(result.results[2].url === null, "opaque href must remain unresolved");
      assert(result.results.every((r, index) => r.occurrences[0].rank === index + 1), "rank");
    }
    output[name] = { status: result.status, engineStatus: result.engines[0].status,
      count: result.results.length, results: name === "organic" ? result.results : undefined,
      reason: result.pending?.reason, queryRoundtrip: result.query === query };
    // Fixture-only simulated user action. No CAPTCHA or consent is clicked.
    if (result.status === "needs_user_action") {
      const owned = (await browser.tabs()).filter((t) => t.name.startsWith(`ompbs-${adapter.sessionNonce}-`));
      assert(owned.length === 1, "pause did not retain exactly one owned tab");
      const tab = browser.tab(owned[0].name);
      const before = await tab.evaluate(() => ({ href: location.href, timeOrigin: performance.timeOrigin }));
      const again = await api.resume({ taskId: result.taskId, operationId: result.operationId });
      assert(again.status === "needs_user_action", "unchanged challenge did not stay paused");
      const after = await tab.evaluate(() => ({ href: location.href, timeOrigin: performance.timeOrigin }));
      assert(before.href === after.href && before.timeOrigin === after.timeOrigin, "resume reloaded fixture");
      assert(ownedTask.browser.stats.goto === 1, "challenge caused another navigation");
      output[name].sameDocument = true;
      output[name].goto = ownedTask.browser.stats.goto;
    }
    await api.close({ taskId: result.taskId });
    assert(!(await browser.tabs()).some((t) => t.name.startsWith(`ompbs-${adapter.sessionNonce}-`)), "fixture cleanup failed");
    output[name].cleanup = true;
  }
  const timeoutAdapter = createBrowserAdapter({ browser, headedDefault: false });
  const originalOpen = timeoutAdapter.openTab;
  timeoutAdapter.openTab = (task, options) => originalOpen(task, { ...options, routes: [{
    pattern: "https://duckduckgo.com/**",
    options: { status: 200, contentType: "text/html", body: "slow fixture", delay: 5000 },
  }] });
  const task = createTask({ id: "t_0000000000000305", config: { engineMode: "duckduckgo" }, limits: LIMITS, createdAtMs: Date.now() });
  const start = Date.now();
  const timed = await createDuckDuckGoAdapter().search({ task, browser, browserAdapter: timeoutAdapter,
    query: "slow fixture", limit: 3, remainingMs: 1500, deadlineAtMs: start + 1500 });
  assert(timed.status === "timeout", `slow fixture: ${timed.status}`);
  assert(Date.now() - start < 4000, "timeout exceeded bound");
  assert(task.browser.tabs.size === 0, "timeout tab was not cleaned up");
  output.timeout = { status: timed.status, elapsedMs: Date.now() - start, cleanup: true, goto: task.browser.stats.goto };
  return output;
}

// Reproduction only: exactly two ordinary live queries; never call as an
// automatic retry. If either query pauses, return its API for explicit resume.
export async function runDdgLive({ browser }) {
  const name = "c03-observe-ru";
  assert(!(await browser.tabs()).some((t) => t.name === name), "observation name is already in use");
  await browser.open({ name, app: "chromium", headed: true, persist: true,
    allowed_domains: ["duckduckgo.com"],
    url: "https://duckduckgo.com/?q=" + encodeURIComponent("документация Python"),
    timeout: 30, wait_until: "domcontentloaded" });
  const ru = await checkObservedRu({ browser, name });
  if (ru.result.status === "needs_user_action") return { ru: ru.result, api: ru.api };
  const api = ddgFacade(browser);
  const en = await api.search({ query: 'Python "documentation"', limitPerEngine: 3 });
  if (en.status !== "needs_user_action") await api.close({ taskId: en.taskId });
  return { ru: ru.result, en, api, tabs: await browser.tabs() };
}
