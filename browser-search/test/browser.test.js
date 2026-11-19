import test from "node:test";
import assert from "node:assert/strict";
import { createTask } from "../src/state.js";
import { createBrowserAdapter } from "../src/browser.js";
import { createFacade } from "../src/facade.js";
import { detectManualAction } from "../src/detectors.js";
import { LIMITS } from "../src/version.js";
import { createFakeBrowser } from "../testing/fake-browser.js";
import { makeClock } from "../testing/helpers.js";

function makeTask(id = "t_0011223344556677") {
  return createTask({
    id,
    config: { engineMode: "duckduckgo" },
    limits: LIMITS,
    createdAtMs: 1_700_000_000_000,
  });
}

function adapterFor(fake, overrides = {}) {
  return createBrowserAdapter({
    browser: fake.browser,
    limits: LIMITS,
    nowMs: () => Date.now(),
    randomHex: () => "0123456789abcdef",
    headedDefault: false,
    ...overrides,
  });
}

async function openExample(adapter, task, overrides = {}) {
  return adapter.openTab(task, {
    slot: "search:0",
    url: "https://example.com/a",
    allowedHosts: ["example.com"],
    timeoutMs: 2000,
    headed: false,
    ...overrides,
  });
}

test("B00 adapter opens a uniquely named chromium tab and never touches a foreign tab", async () => {
  const fake = createFakeBrowser();
  const foreign = fake.addForeignTab("control", "https://example.com/control");
  const foreignTarget = foreign.targetId;
  const adapter = adapterFor(fake);
  const task = makeTask();

  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  assert.equal(fake.calls.open, 1);
  assert.equal(task.browser.tabs.size, 1);
  const record = task.browser.tabs.get("search:0");
  assert.match(record.name, /^ompbs-01234567-0011223344556677-search0-/);
  assert.match(opened.record.name, /^ompbs-/);

  const openOptions = fake.records.get(record.name).options;
  assert.equal(openOptions.app, "chromium");
  assert.equal(openOptions.headed, false);
  assert.deepEqual(openOptions.allowed_domains, ["example.com"]);
  assert.equal(openOptions.url, "about:blank");
  assert.equal(openOptions.persist, true);

  assert.equal(fake.records.get("control").targetId, foreignTarget);
  const closed = await adapter.closeSlot(task, "search:0");
  assert.equal(closed.closed, true);
  assert.equal(fake.records.has("control"), true);
  assert.equal(fake.records.get("control").targetId, foreignTarget);
  assert.equal((await adapter.closeSlot(task, "search:0")).closed, false);
});

test("B00 a pre-existing name is not captured; the adapter allocates a new name", async () => {
  const fake = createFakeBrowser();
  const foreign = fake.addForeignTab("ompbs-01234567-0011223344556677-search0-1");
  const adapter = adapterFor(fake);
  const task = makeTask();

  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  assert.notEqual(opened.record.name, "ompbs-01234567-0011223344556677-search0-1");
  assert.match(opened.record.name, /-2$/);
  assert.equal(fake.records.get("ompbs-01234567-0011223344556677-search0-1").targetId, foreign.targetId);
});

test("B06 forbidden schemes, private hosts and credentials fail before browser.open", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  const forbidden = [
    "file:///etc/passwd",
    "data:text/html,<b>x</b>",
    "javascript:alert(1)",
    "http://127.0.0.1/",
    "http://localhost/",
    "http://[::1]/",
    "http://169.254.169.254/latest/meta-data",
    "https://user:pass@example.com/",
  ];
  for (const url of forbidden) {
    const result = await adapter.openTab(task, {
      slot: "search:0",
      url,
      allowedHosts: ["example.com"],
      timeoutMs: 2000,
      headed: false,
    });
    assert.equal(result.ok, false, url);
    assert.equal(result.code, "policy", url);
  }
  assert.equal(fake.calls.open, 0);
  assert.equal(fake.calls.goto, 0);

  const wrongHost = await adapter.openTab(task, {
    slot: "search:0",
    url: "https://example.com/",
    allowedHosts: ["example.net"],
    timeoutMs: 2000,
    headed: false,
  });
  assert.equal(wrongHost.ok, false);
  assert.equal(wrongHost.code, "navigation_blocked");
  assert.equal(fake.calls.open, 0);
});

test("B06 an off-allowlist navigate is refused before goto", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  const gotoCalls = fake.calls.goto;
  const denied = await adapter.navigate(task, opened.record, "https://evil.test/", 2000);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "navigation_blocked");
  assert.equal(fake.calls.goto, gotoCalls);
});

test("B06 a redirect to a private destination is blocked by allowed_domains", async () => {
  const fake = createFakeBrowser();
  fake.state.gotoFinalUrl = "chrome-error://chromewebdata/";
  fake.state.requestsOnGoto = [
    {
      url: "https://example.com/a",
      resourceType: "document",
      status: 302,
      failureText: null,
    },
    {
      url: "http://127.0.0.1:1/secret",
      resourceType: "document",
      failureText: "blocked by allowed_domains",
    },
  ];
  const adapter = adapterFor(fake);
  const task = makeTask();
  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, false);
  assert.equal(opened.code, "navigation_blocked");
  assert.equal(opened.stage, "redirect");
  assert.equal(opened.destination, "http://127.0.0.1:1");
  assert.equal(opened.blockedRequests, 1);
  assert.equal(fake.calls.open, 1);
  assert.equal(task.browser.tabs.size, 0);
  assert.deepEqual(fake.names(), []);
});

test("B06 a popup is closed only with openerId ownership; a foreign target survives", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  fake.state.targets = [
    { targetId: "T000002", type: "page", url: "http://127.0.0.1:1/pop", openerId: "T000001" },
    { targetId: "T000003", type: "page", url: "https://evil.test/x", openerId: "T999999" },
  ];
  const task = makeTask();
  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  assert.deepEqual(fake.state.closedTargets, ["T000002"]);
  assert.equal(fake.state.targets.length, 1);
  assert.equal(fake.state.targets[0].targetId, "T000003");
  assert.equal(task.browser.stats.popupsClosed, 1);
  assert.deepEqual(opened.navigation.popups.blocked, ["http://127.0.0.1:1"]);
});

test("B04 a lost tab is a finite stale_tab result", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  fake.records.delete(opened.record.name);

  const read = await adapter.readPage(opened.record, { timeoutMs: 1000 });
  assert.equal(read.ok, false);
  assert.equal(read.code, "stale_tab");
  const closed = await adapter.closeSlot(task, "search:0");
  assert.equal(closed.closed, false);
  assert.equal(closed.stale, true);
  assert.equal(fake.calls.close, 0);
});

test("B05 close failure is reported, retried, and never closes a foreign target", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  const foreign = fake.addForeignTab("control", "https://example.com/control");
  fake.state.closeError = new Error("close failed");

  const failed = await adapter.closeSlot(task, "search:0");
  assert.equal(failed.closed, false);
  assert.equal(failed.retryable, true);
  assert.equal(task.browser.tabs.size, 1);
  assert.equal(task.browser.lastCleanupError.code, "runtime_error");

  fake.state.closeError = null;
  const retried = await adapter.closeSlot(task, "search:0");
  assert.equal(retried.closed, true);
  assert.equal(fake.records.has("control"), true);
  assert.equal(fake.records.get("control").targetId, foreign.targetId);

  const foreignRecord = {
    name: "control",
    targetId: "NOT-THE-SAME",
    slot: "search:1",
    url: "https://example.com/control",
    allowedHosts: ["example.com"],
  };
  task.browser.tabs.set("search:1", foreignRecord);
  const closedForeign = await adapter.closeSlot(task, "search:1");
  assert.equal(closedForeign.closed, false);
  assert.equal(closedForeign.foreign, true);
  assert.equal(fake.records.has("control"), true);
});

test("B04 TTL expiry releases the paused tab and replay returns expired_operation", async () => {
  const fake = createFakeBrowser();
  const clock = makeClock();
  const engine = {
    engine: "duckduckgo",
    searchCalls: 0,
    resumeCalls: 0,
    async search(context) {
      engine.searchCalls += 1;
      const opened = await context.browserAdapter.openTab(context.task, {
        slot: "search:0",
        url: "https://example.com/a",
        allowedHosts: ["example.com"],
        timeoutMs: 2000,
        headed: false,
      });
      if (!opened.ok) {
        return { status: "navigation_error", error: opened.error };
      }
      return {
        status: "needs_user_action",
        pending: { reason: "manual", instruction: "act" },
        pendingState: { slot: "search:0", documentKey: "d" },
      };
    },
    async resume() {
      engine.resumeCalls += 1;
      return { status: "empty", results: [] };
    },
  };
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    browser: fake.browser,
    clock,
    randomHex: () => "0123456789abcdef",
  });
  const paused = await facade.search({ query: "q" });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(fake.names().length, 1);
  const operationId = paused.operationId;

  clock.advance(LIMITS.manualWaitSeconds * 1000 + 1000);
  const expired = await facade.resume({ taskId: paused.taskId, operationId });
  assert.equal(expired.status, "failed");
  assert.equal(expired.error.code, "expired_operation");
  assert.equal(fake.names().length, 0);
  assert.equal(engine.resumeCalls, 0);

  const closed = await facade.close({ taskId: paused.taskId });
  assert.equal(closed.status, "ok");
  assert.equal(closed.cleanup.closed, true);
});

test("B07 concurrent operations on one task are rejected", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const engine = {
    engine: "duckduckgo",
    calls: 0,
    taskId: null,
    async search(context) {
      engine.calls += 1;
      engine.taskId = context.taskId;
      await gate;
      return { status: "empty", results: [] };
    },
  };
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    clock: makeClock(),
    randomHex: () => "0123456789abcdef",
  });
  const first = facade.search({ query: "q" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(engine.taskId);
  const second = await facade.search({ query: "q2", taskId: engine.taskId });
  assert.equal(second.status, "failed");
  assert.equal(second.error.code, "operation_in_progress");
  release();
  const done = await first;
  assert.equal(done.status, "ok");
  assert.equal(engine.calls, 1);
});

test("B07 budget is not reset by pause and resume", async () => {
  const fake = createFakeBrowser();
  const engine = {
    engine: "duckduckgo",
    async search(context) {
      await context.browserAdapter.openTab(context.task, {
        slot: "search:0",
        url: "https://example.com/a",
        allowedHosts: ["example.com"],
        timeoutMs: 2000,
        headed: false,
      });
      return {
        status: "needs_user_action",
        pending: { reason: "manual", instruction: "act" },
        pendingState: { slot: "search:0", documentKey: "d" },
      };
    },
    async resume() {
      return { status: "empty", results: [] };
    },
  };
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    browser: fake.browser,
    clock: makeClock(),
    randomHex: () => "0123456789abcdef",
  });
  const paused = await facade.search({ query: "q" });
  assert.equal(paused.status, "needs_user_action");
  const resumed = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.operationId, paused.operationId);
  assert.equal(resumed.budget.remainingSearches, paused.budget.remainingSearches);
  assert.equal(resumed.budget.remainingReads, paused.budget.remainingReads);
  await facade.close({ taskId: paused.taskId });
});

test("B04 a navigation timeout is finite and closes the owned tab", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  fake.state.gotoError = Object.assign(new Error("navigation timed out"), {
    name: "TimeoutError",
  });
  const result = await openExample(adapter, task, { timeoutMs: 1500 });
  assert.equal(result.ok, false);
  assert.equal(result.code, "timeout");
  assert.equal(result.timeout, true);
  assert.equal(task.browser.tabs.size, 0);
  assert.equal(fake.calls.close, 1);
});

// CONTRACT_05 review C05-R4 (round 2): the hang is in the first
// request-log read of the shared transition (inside navigate), not in a
// caller-side log read. The transition must still end with a finite
// timeout inside the budget and the owned tab must be closed.
test("B04 a hung first request-log read inside navigate is a finite timeout and closes the owned tab (C05-R4)", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  fake.state.requestsHang = true;
  fake.state.requestsHangFrom = 1; // the post-goto log read (call 1) hangs
  const started = Date.now();
  const result = await openExample(adapter, task, { timeoutMs: 1500 });
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.code, "timeout");
  assert.equal(result.timeout, true);
  assert.ok(elapsed >= 1300, `the wait runs to the budget boundary: ${elapsed}ms`);
  assert.ok(elapsed < 5000, `finite outcome, no unbounded wait: ${elapsed}ms`);
  assert.equal(task.browser.tabs.size, 0, "the owned tab is closed");
});

// CONTRACT_05 review C05-R4 (round 3): journal preparation that spends the
// whole budget — resolving exactly at the deadline or timing out there —
// must stop the transition before any goto, without a fallback read.
test("B04 journal preparation finishing exactly at the deadline stops the transition before any goto (C05-R4 round 3)", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  fake.state.clearRequestsDelayMs = 1100; // resolves at the deadline (timers never fire early)
  const started = Date.now();
  const result = await openExample(adapter, task, { timeoutMs: 1100 });
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.code, "timeout");
  assert.equal(result.timeout, true);
  assert.ok(elapsed >= 1100, `preparation runs to the deadline: ${elapsed}ms`);
  assert.ok(elapsed < 4000, `finite outcome: ${elapsed}ms`);
  assert.equal(fake.calls.goto, 0, "no goto was launched");
  assert.equal(fake.state.runTimeouts.filter((entry) => entry.kind === "goto").length, 0, "no goto transition was started");
  assert.equal(task.browser.tabs.size, 0, "the owned tab is released");
});

test("B04 a clearRequests timeout at the deadline stops the transition without fallback or goto (C05-R4 round 3)", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  fake.state.clearRequestsHang = true; // can only end by the navigation deadline
  const started = Date.now();
  const result = await openExample(adapter, task, { timeoutMs: 1100 });
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.code, "timeout");
  assert.equal(result.timeout, true);
  assert.ok(elapsed >= 1100 && elapsed < 4000, `bounded by the deadline: ${elapsed}ms`);
  assert.equal(fake.calls.requests, 0, "the fallback read is not attempted at the deadline");
  assert.equal(fake.calls.goto, 0, "no goto was launched");
  assert.equal(fake.state.runTimeouts.filter((entry) => entry.kind === "goto").length, 0, "no goto transition was started");
  assert.equal(task.browser.tabs.size, 0, "the owned tab is released");
});

test("B04 goto is bounded by the remaining budget, not the original timeout (C05-R4 round 3)", async () => {
  // Remainder at least one second: worker and goto receive the floored
  // remainder (1 s here), not the whole original budget.
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  fake.state.clearRequestsDelayMs = 1000; // ~1.5 s of the 2.5 s budget left
  const result = await openExample(adapter, task, { timeoutMs: 2500 });
  assert.equal(result.ok, true);
  const gotoRuns = fake.state.runTimeouts.filter((entry) => entry.kind === "goto");
  assert.equal(gotoRuns.length, 1, "the transition ran once");
  assert.equal(gotoRuns[0].timeout, 1, "worker timeout is seconds(remainder), not seconds(original)");
  await adapter.releaseTabs(task, { reason: "test" });

  // Remainder below the one-second granularity: the transition is not
  // started at all.
  const fake2 = createFakeBrowser();
  const adapter2 = adapterFor(fake2);
  const task2 = makeTask();
  fake2.state.clearRequestsDelayMs = 1000; // ~100 ms of the 1.1 s budget left
  const result2 = await openExample(adapter2, task2, { timeoutMs: 1100 });
  assert.equal(result2.ok, false);
  assert.equal(result2.code, "timeout");
  assert.equal(result2.timeout, true);
  assert.equal(fake2.calls.goto, 0, "no goto below the supported timeout granularity");
  assert.equal(fake2.state.runTimeouts.filter((entry) => entry.kind === "goto").length, 0, "no goto transition was started");
  assert.equal(task2.browser.tabs.size, 0, "the owned tab is released");
});

test("B07 browser work is not started with less than one second left", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  const result = await openExample(adapter, task, { timeoutMs: 500 });
  assert.equal(result.ok, false);
  assert.equal(result.code, "budget_exhausted");
  assert.equal(fake.calls.open, 0);
  assert.equal(fake.calls.goto, 0);
});

test("B07 a task owns at most two browser tabs", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  const first = await openExample(adapter, task, { slot: "search:0" });
  assert.equal(first.ok, true);
  const second = await adapter.openTab(task, {
    slot: "search:1",
    url: "https://example.com/b",
    allowedHosts: ["example.com"],
    timeoutMs: 2000,
    headed: false,
  });
  assert.equal(second.ok, true);
  const third = await adapter.openTab(task, {
    slot: "read:0",
    url: "https://example.com/c",
    allowedHosts: ["example.com"],
    timeoutMs: 2000,
    headed: false,
  });
  assert.equal(third.ok, false);
  assert.equal(third.code, "tab_capacity");
  assert.equal(fake.calls.open, 2);
  assert.equal(task.browser.tabs.size, 2);
  await adapter.releaseTabs(task, { reason: "test" });
  assert.equal(task.browser.tabs.size, 0);
});

test("B05 close cancels a pending operation and releases its tab", async () => {
  const fake = createFakeBrowser();
  const engine = {
    engine: "duckduckgo",
    async search(context) {
      const opened = await context.browserAdapter.openTab(context.task, {
        slot: "search:0",
        url: "https://example.com/a",
        allowedHosts: ["example.com"],
        timeoutMs: 2000,
        headed: false,
      });
      assert.equal(opened.ok, true);
      return {
        status: "needs_user_action",
        pending: { reason: "manual", instruction: "act" },
        pendingState: { slot: "search:0" },
      };
    },
    async resume() {
      return { status: "empty", results: [] };
    },
  };
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    browser: fake.browser,
    clock: makeClock(),
    randomHex: () => "0123456789abcdef",
  });
  const paused = await facade.search({ query: "q" });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(fake.names().length, 1);
  const closed = await facade.close({ taskId: paused.taskId });
  assert.equal(closed.status, "ok");
  assert.equal(closed.cleanup.pendingCancelled, true);
  assert.deepEqual(fake.names(), []);
  const after = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(after.error.code, "task_closed");
});

test("B05 a cleanup close failure does not replace the operation error", async () => {
  const fake = createFakeBrowser();
  const engine = {
    engine: "duckduckgo",
    lastContext: null,
    async search(context) {
      this.lastContext = context;
      const opened = await context.browserAdapter.openTab(context.task, {
        slot: "search:0",
        url: "https://example.com/a",
        allowedHosts: ["example.com"],
        timeoutMs: 2000,
        headed: false,
      });
      assert.equal(opened.ok, true);
      return {
        status: "navigation_error",
        error: { code: "navigation_error", message: "original failure" },
      };
    },
  };
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    browser: fake.browser,
    clock: makeClock(),
    randomHex: () => "0123456789abcdef",
  });
  fake.state.closeError = new Error("close failed");
  const result = await facade.search({ query: "q" });
  assert.equal(result.status, "failed");
  assert.equal(result.engines[0].status, "navigation_error");
  assert.equal(result.engines[0].error.message, "original failure");
  assert.equal(engine.lastContext.task.browser.lastCleanupError.code, "runtime_error");

  fake.state.closeError = null;
  const closed = await facade.close({ taskId: result.taskId });
  assert.equal(closed.status, "ok");
  assert.deepEqual(fake.names(), []);
});

test("C02-R1 a rejected search preserves the pending tab and resume", async () => {
  const fake = createFakeBrowser();
  const engine = {
    engine: "duckduckgo",
    async search(context) {
      const opened = await context.browserAdapter.openTab(context.task, {
        slot: "search:0",
        url: "https://example.com/a",
        allowedHosts: ["example.com"],
        timeoutMs: 2000,
        headed: false,
      });
      assert.equal(opened.ok, true);
      return {
        status: "needs_user_action",
        pending: { reason: "manual", instruction: "act" },
        pendingState: { slot: "search:0" },
      };
    },
    async resume() {
      return {
        status: "needs_user_action",
        pending: { reason: "manual", instruction: "act" },
        pendingState: { slot: "search:0" },
      };
    },
  };
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    browser: fake.browser,
    clock: makeClock(),
    randomHex: () => "0123456789abcdef",
  });
  const paused = await facade.search({ query: "q" });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(fake.names().length, 1);

  const rejected = await facade.search({ query: "q2", taskId: paused.taskId });
  assert.equal(rejected.status, "failed");
  assert.equal(rejected.error.code, "operation_pending");
  assert.equal(fake.names().length, 1);

  const resumed = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(resumed.status, "needs_user_action");
  assert.equal(resumed.error, undefined);
  assert.equal(fake.names().length, 1);

  const closed = await facade.close({ taskId: paused.taskId });
  assert.equal(closed.status, "ok");
  assert.deepEqual(fake.names(), []);
});

test("C02-R1 a rejected concurrent search does not clear the owner lock or tabs", async () => {
  const fake = createFakeBrowser();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const engine = {
    engine: "duckduckgo",
    task: null,
    async search(context) {
      engine.task = context.task;
      const opened = await context.browserAdapter.openTab(context.task, {
        slot: "search:0",
        url: "https://example.com/a",
        allowedHosts: ["example.com"],
        timeoutMs: 2000,
        headed: false,
      });
      assert.equal(opened.ok, true);
      await gate;
      return { status: "empty", results: [] };
    },
  };
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    browser: fake.browser,
    clock: makeClock(),
    randomHex: () => "0123456789abcdef",
  });
  const first = facade.search({ query: "q" });
  for (let attempt = 0; attempt < 100 && !(engine.task && engine.task.busy); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(engine.task);
  assert.equal(engine.task.busy, true);
  assert.equal(fake.names().length, 1);

  const second = await facade.search({ query: "q2", taskId: engine.task.id });
  assert.equal(second.status, "failed");
  assert.equal(second.error.code, "operation_in_progress");
  assert.equal(engine.task.busy, true);
  assert.equal(fake.names().length, 1);

  const third = await facade.search({ query: "q3", taskId: engine.task.id });
  assert.equal(third.error.code, "operation_in_progress");
  assert.equal(engine.task.busy, true);

  release();
  const done = await first;
  assert.equal(done.status, "ok");
  assert.equal(engine.task.busy, false);
  assert.deepEqual(fake.names(), []);
});

test("C02-R2 a failed replacement keeps the old tab tracked for cleanup", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  const first = await openExample(adapter, task);
  assert.equal(first.ok, true);
  assert.equal(fake.calls.open, 1);
  const oldRecord = task.browser.tabs.get("search:0");
  assert.equal(oldRecord.url, "https://example.com/a");

  fake.state.closeError = new Error("close failed");
  const replacement = await adapter.openTab(task, {
    slot: "search:0",
    url: "https://example.com/b",
    allowedHosts: ["example.com"],
    timeoutMs: 2000,
    headed: false,
  });
  assert.equal(replacement.ok, false);
  assert.equal(replacement.code, "close_failed");
  assert.equal(replacement.stage, "replace");
  assert.equal(replacement.retryable, true);
  assert.equal(fake.calls.open, 1);
  assert.equal(fake.names().length, 1);
  assert.equal(task.browser.tabs.size, 1);
  assert.equal(task.browser.tabs.get("search:0").url, "https://example.com/a");

  const replacementAgain = await adapter.openTab(task, {
    slot: "search:0",
    url: "https://example.com/b",
    allowedHosts: ["example.com"],
    timeoutMs: 2000,
    headed: false,
  });
  assert.equal(replacementAgain.ok, false);
  assert.equal(replacementAgain.code, "close_failed");
  assert.equal(fake.calls.open, 1);
  assert.equal(fake.names().length, 1);
  assert.equal(task.browser.tabs.size, 1);

  fake.state.closeError = null;
  const released = await adapter.releaseTabs(task, { reason: "retry" });
  assert.equal(released.failed, 0);
  assert.deepEqual(fake.names(), []);
  assert.equal(task.browser.tabs.size, 0);
});

test("C02-R2 replacement never closes a foreign target with a reused name", async () => {
  const fake = createFakeBrowser();
  const adapter = adapterFor(fake);
  const task = makeTask();
  const first = await openExample(adapter, task);
  assert.equal(first.ok, true);
  const record = task.browser.tabs.get("search:0");
  fake.records.get(record.name).targetId = "FOREIGN-TARGET";

  const replaced = await adapter.openTab(task, {
    slot: "search:0",
    url: "https://example.com/b",
    allowedHosts: ["example.com"],
    timeoutMs: 2000,
    headed: false,
  });
  assert.equal(replaced.ok, true);
  assert.equal(fake.calls.close, 0);
  assert.equal(fake.names().length, 2);
  assert.equal(fake.records.get(record.name).targetId, "FOREIGN-TARGET");

  const released = await adapter.releaseTabs(task, { reason: "test" });
  assert.equal(released.closed, 1);
  assert.equal(fake.records.has(record.name), true);
  fake.records.delete(record.name);
});

test("C02-R3 a blocked stylesheet does not invalidate the main document", async () => {
  const fake = createFakeBrowser();
  fake.state.requestsOnGoto = [
    {
      url: "https://example.com/a",
      resourceType: "document",
      status: 200,
      failureText: null,
    },
    {
      url: "https://cdn.example.net/style.css",
      resourceType: "stylesheet",
      failureText: "blocked by allowed_domains",
    },
  ];
  const adapter = adapterFor(fake);
  const task = makeTask();
  const opened = await openExample(adapter, task, { url: "https://example.com/a#frag" });
  assert.equal(opened.ok, true);
  assert.equal(fake.calls.clearRequests, 1);
  assert.deepEqual(opened.navigation.blockedSubresources, [
    { origin: "https://cdn.example.net", resourceType: "stylesheet" },
  ]);
  assert.equal(fake.names().length, 1);
  assert.equal(task.browser.tabs.size, 1);
  await adapter.releaseTabs(task, { reason: "test" });
  assert.deepEqual(fake.names(), []);
});

test("C02-R3 a blocked iframe document does not invalidate the main document", async () => {
  const fake = createFakeBrowser();
  fake.state.requestsOnGoto = [
    {
      url: "https://example.com/a",
      resourceType: "document",
      status: 200,
      failureText: null,
    },
    {
      url: "http://127.0.0.1:1/frame",
      resourceType: "document",
      failureText: "blocked by allowed_domains",
    },
  ];
  const adapter = adapterFor(fake);
  const task = makeTask();
  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  assert.deepEqual(opened.navigation.blockedSubresources, [
    { origin: "http://127.0.0.1:1", resourceType: "document" },
  ]);
  assert.equal(task.browser.tabs.size, 1);
  await adapter.releaseTabs(task, { reason: "test" });
});

test("C02-R3 loaded 403/429/503 with a blocked iframe stays readable", async () => {
  for (const status of [403, 429, 503]) {
    const fake = createFakeBrowser();
    fake.state.requestsOnGoto = [
      {
        url: "https://example.com/a",
        resourceType: "document",
        status,
        failureText: null,
      },
      {
        url: "https://challenge.example.net/frame",
        resourceType: "document",
        failureText: "blocked by allowed_domains",
      },
    ];
    fake.state.page = {
      href: "https://example.com/a",
      title: "Access verification",
      readyState: "complete",
      timeOrigin: 1,
      text: "Verify you are human",
      hasPassword: false,
      hasChallengeWidget: true,
      hasChallengeForm: false,
      hasConsentWidget: false,
      hasLoginForm: false,
      hasBlockedMarker: false,
      interactiveCount: 4,
    };
    const adapter = adapterFor(fake);
    const task = makeTask();
    const opened = await openExample(adapter, task);
    assert.equal(opened.ok, true, `status ${status}`);
    assert.deepEqual(opened.navigation.blockedSubresources, [
      { origin: "https://challenge.example.net", resourceType: "document" },
    ]);
    assert.equal(task.browser.tabs.size, 1);
    const page = await adapter.readPage(opened.record, { timeoutMs: 1000 });
    assert.equal(page.ok, true);
    assert.equal(page.snapshot.hasChallengeWidget, true);
    assert.equal(detectManualAction(page.snapshot).state, "challenge");
    await adapter.releaseTabs(task, { reason: "test" });
  }

  const fake = createFakeBrowser();
  fake.state.requestsOnGoto = [
    {
      url: "https://example.com/a",
      resourceType: "document",
      status: 403,
      failureText: null,
    },
  ];
  const adapter = adapterFor(fake);
  const task = makeTask();
  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  assert.deepEqual(opened.navigation.blockedSubresources, []);
  assert.equal(task.browser.tabs.size, 1);
  await adapter.releaseTabs(task, { reason: "test" });
});

test("C02-R3 request history from before the navigation is ignored", async () => {
  const fake = createFakeBrowser();
  fake.state.requests = [
    {
      url: "http://127.0.0.1:1/old",
      resourceType: "document",
      failureText: "blocked by allowed_domains",
    },
  ];
  fake.state.requestsOnGoto = [
    {
      url: "https://example.com/a",
      resourceType: "document",
      status: 200,
      failureText: null,
    },
  ];
  const adapter = adapterFor(fake);
  const task = makeTask();
  const opened = await openExample(adapter, task);
  assert.equal(opened.ok, true);
  assert.deepEqual(opened.navigation.blockedSubresources, []);
  assert.equal(fake.calls.clearRequests, 1);
  await adapter.releaseTabs(task, { reason: "test" });
});

test("manual detectors use DOM widgets, not a word from article text", () => {
  const article = detectManualAction({
    text: "This article explains captcha and not a robot checks.",
    hasChallengeWidget: false,
    hasChallengeForm: false,
    hasConsentWidget: false,
    hasLoginForm: false,
    hasPassword: false,
    hasBlockedMarker: false,
  });
  assert.equal(article.state, "none");

  assert.equal(detectManualAction({ hasChallengeWidget: true }).state, "challenge");
  assert.equal(detectManualAction({ hasConsentWidget: true }).state, "consent");
  assert.equal(
    detectManualAction({ hasPassword: true, hasLoginForm: true }).state,
    "login",
  );
  assert.equal(detectManualAction({ hasBlockedMarker: true }).state, "unrecognized");
  assert.equal(
    detectManualAction({ hasChallengeWidget: true }).autoActionAllowed,
    false,
  );
});
