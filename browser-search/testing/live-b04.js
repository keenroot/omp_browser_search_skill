import { createTask } from "../src/state.js";
import { createBrowserAdapter } from "../src/browser.js";
import { createFacade } from "../src/facade.js";
import { LIMITS } from "../src/version.js";
import { makeClock } from "./helpers.js";

const formHtml = `<!doctype html><html><head><title>B04 fixture</title></head><body>
<form><input name="q"><button type="submit">Go</button></form></body></html>`;

function pauseEngine() {
  return {
    engine: "duckduckgo",
    searchCalls: 0,
    resumeCalls: 0,
    record: null,
    async search(context) {
      this.searchCalls += 1;
      const opened = await context.browserAdapter.openTab(context.task, {
        slot: "search:0",
        url: "https://fixture.test/form",
        allowedHosts: ["fixture.test"],
        timeoutMs: 10000,
        headed: false,
        routes: [
          {
            pattern: "https://fixture.test/**",
            options: { status: 200, contentType: "text/html", body: formHtml },
          },
        ],
      });
      if (!opened.ok) {
        return { status: "navigation_error", error: opened.error };
      }
      this.record = opened.record;
      return {
        status: "needs_user_action",
        pending: { reason: "manual", instruction: "act" },
        pendingState: { slot: "search:0", targetId: opened.record.targetId, documentKey: "d" },
      };
    },
    async resume() {
      this.resumeCalls += 1;
      return { status: "empty", results: [] };
    },
  };
}

export async function runB04({ browser } = {}) {
  const out = { checks: {} };
  const fakeClock = makeClock();
  const engine = pauseEngine();
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    browser,
    clock: fakeClock,
    randomHex: () => "b04a1b2c3d4e5f67",
  });

  const paused = await facade.search({ query: "q" });
  out.checks.pause = {
    status: paused.status,
    taskId: paused.taskId,
    operationId: paused.operationId,
    tabs: (await browser.tabs()).map((tab) => tab.name),
  };

  const unknown = await facade.resume({
    taskId: paused.taskId,
    operationId: `o_${"f".repeat(16)}`,
  });
  out.checks.unknownId = { status: unknown.status, code: unknown.error?.code ?? null };

  fakeClock.advance((LIMITS.manualWaitSeconds + 1) * 1000);
  const expired = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  out.checks.ttl = {
    status: expired.status,
    code: expired.error?.code ?? null,
    engineResumeCalls: engine.resumeCalls,
    tabsAfter: (await browser.tabs()).map((tab) => tab.name),
  };

  const closed = await facade.close({ taskId: paused.taskId });
  out.checks.closeAfterTtl = { status: closed.status, cleanup: closed.cleanup };

  const engine2 = pauseEngine();
  const facade2 = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine2],
    browser,
    clock: makeClock(),
    randomHex: () => "b04a1b2c3d4e5f68",
  });
  const paused2 = await facade2.search({ query: "q2" });
  out.checks.pause2 = {
    status: paused2.status,
    tabs: (await browser.tabs()).map((tab) => tab.name),
  };
  if (engine2.record) {
    await browser.close({ name: engine2.record.name });
  }
  const lost = await facade2.resume({
    taskId: paused2.taskId,
    operationId: paused2.operationId,
  });
  out.checks.lostTab = {
    status: lost.status,
    code: lost.error?.code ?? null,
    engineResumeCalls: engine2.resumeCalls,
    tabsAfter: (await browser.tabs()).map((tab) => tab.name),
  };
  await facade2.close({ taskId: paused2.taskId });

  const timeoutAdapter = createBrowserAdapter({
    browser,
    limits: LIMITS,
    headedDefault: false,
    randomHex: () => "b04a1b2c3d4e5f69",
  });
  const timeoutTask = createTask({
    id: "t_b04a1b2c3d4e5f69",
    config: { engineMode: "duckduckgo" },
    limits: LIMITS,
    createdAtMs: Date.now(),
  });
  const timeout = await timeoutAdapter.openTab(timeoutTask, {
    slot: "search:0",
    url: "https://fixture.test/slow",
    allowedHosts: ["fixture.test"],
    timeoutMs: 1200,
    headed: false,
    routes: [
      {
        pattern: "https://fixture.test/slow",
        options: { status: 200, contentType: "text/html", body: "slow", delay: 5000 },
      },
    ],
  });
  out.checks.timeout = {
    ok: timeout.ok,
    code: timeout.code ?? null,
    timeout: timeout.timeout === true,
    error: timeout.error?.code ?? null,
    tabsAfter: (await browser.tabs()).map((tab) => tab.name),
  };
  return out;
}
