import test from "node:test";
import assert from "node:assert/strict";
import {
  browserCounter,
  engineStub,
  hexSequence,
  makeClock,
  makeFacade,
  readerStub,
} from "../testing/helpers.js";
import { createRegistry } from "../src/registry.js";
import { LIMITS } from "../src/version.js";

const emptyOutcome = () => ({ status: "empty", results: [] });

test("K04 unknown/foreign sources and closed tasks cannot be read or revived", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "a", url: "https://example.com/a" }],
  }));
  const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });

  const first = await facade.search({ query: "q" });
  const firstSource = first.results[0].sourceId;
  const closed = await facade.close({ taskId: first.taskId });
  assert.equal(closed.status, "ok");
  assert.equal(closed.cleanup.closed, true);
  assert.equal(closed.cleanup.releasedSources, 1);

  const readClosed = await facade.read({ taskId: first.taskId, sourceId: firstSource });
  assert.equal(readClosed.status, "failed");
  assert.equal(readClosed.error.code, "task_closed");

  const searchClosed = await facade.search({ query: "q2", taskId: first.taskId });
  assert.equal(searchClosed.error.code, "task_closed");
  assert.equal(engine.calls, 1);

  const resumeClosed = await facade.resume({
    taskId: first.taskId,
    operationId: "o_" + "0".repeat(16),
  });
  assert.equal(resumeClosed.error.code, "task_closed");

  const closedAgain = await facade.close({ taskId: first.taskId });
  assert.equal(closedAgain.status, "ok");
  assert.equal(closedAgain.cleanup.closed, false);

  const second = await facade.search({ query: "q3" });
  assert.notEqual(second.taskId, first.taskId);
  assert.equal(second.status, "ok");

  const foreign = await facade.read({ taskId: second.taskId, sourceId: firstSource });
  assert.equal(foreign.error.code, "unknown_source");

  const unknownSource = await facade.read({
    taskId: second.taskId,
    sourceId: "s_" + "f".repeat(16),
  });
  assert.equal(unknownSource.error.code, "unknown_source");

  const unknownTask = await facade.search({
    query: "q",
    taskId: "t_" + "a".repeat(16),
  });
  assert.equal(unknownTask.error.code, "unknown_task");

  const unknownOperation = await facade.resume({
    taskId: second.taskId,
    operationId: "o_" + "b".repeat(16),
  });
  assert.equal(unknownOperation.error.code, "unknown_operation");

  const closeUnknown = await facade.close({ taskId: "t_" + "c".repeat(16) });
  assert.equal(closeUnknown.error.code, "unknown_task");
});

test("K05 repeated search does not reset budgets and exhaustion has exact status", async () => {
  const engine = engineStub("duckduckgo", emptyOutcome);
  const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });

  const first = await facade.search({ query: "q1" });
  assert.equal(first.budget.remainingSearches, 2);

  const second = await facade.search({ query: "q2", taskId: first.taskId });
  assert.equal(second.budget.remainingSearches, 1);

  const third = await facade.search({ query: "q3", taskId: first.taskId });
  assert.equal(third.budget.remainingSearches, 0);

  const fourth = await facade.search({ query: "q4", taskId: first.taskId });
  assert.equal(fourth.status, "failed");
  assert.equal(fourth.error.code, "budget_exhausted");
  assert.equal(fourth.budget.remainingSearches, 0);
  assert.equal(engine.calls, 3);
});

test("K05 active task time is bounded and checked with a controllable clock", async () => {
  const clock = makeClock();
  const engine = engineStub("duckduckgo", () => {
    clock.advance(171_000);
    return emptyOutcome();
  });
  const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo", clock });

  const first = await facade.search({ query: "q1" });
  assert.equal(first.status, "partial");
  assert.equal(first.error.code, "budget_exhausted");
  assert.match(first.error.message, /active time/);
  assert.equal(first.engines[0].status, "empty");
  const second = await facade.search({ query: "q2", taskId: first.taskId });
  assert.equal(second.status, "failed");
  assert.equal(second.error.code, "budget_exhausted");
  assert.match(second.error.message, /active time/);
  assert.equal(second.budget.remainingSearches, 2);
  assert.equal(engine.calls, 1);
});

function textReader() {
  const texts = {
    "https://example.com/a": "a".repeat(24_000),
    "https://example.com/b": "b".repeat(24_000),
    "https://example.com/c": "c".repeat(24_000),
  };
  return readerStub((context) => ({
    contentStatus: "ok",
    text: texts[context.requestedUrl] ?? "",
    title: context.source.title,
    observedUrl: context.requestedUrl,
    extractionMethod: "dom",
  }));
}

test("K05 cursor does not reopen the page but text consumes budget; exhaustion is exact", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [
      { title: "a", url: "https://example.com/a" },
      { title: "b", url: "https://example.com/b" },
      { title: "c", url: "https://example.com/c" },
    ],
  }));
  const reader = textReader();
  const { facade } = makeFacade({ engines: [engine], reader, engineMode: "duckduckgo" });
  const search = await facade.search({ query: "q" });
  const [sourceA, sourceB, sourceC] = search.results;

  const a1 = await facade.read({ taskId: search.taskId, sourceId: sourceA.sourceId });
  assert.equal(a1.status, "ok");
  assert.equal(Array.from(a1.text).length, 8000);
  assert.equal(a1.budget.remainingTextChars, 40_000);
  assert.equal(a1.budget.remainingReads, 5);
  assert.ok(a1.nextCursor);

  const a2 = await facade.read({
    taskId: search.taskId,
    sourceId: sourceA.sourceId,
    cursor: a1.nextCursor,
  });
  assert.equal(a2.status, "ok");
  assert.equal(Array.from(a2.text).length, 8000);
  assert.equal(a2.budget.remainingTextChars, 32_000);
  assert.equal(a2.budget.remainingReads, 5);
  assert.equal(reader.openCalls, 1);

  const a3 = await facade.read({
    taskId: search.taskId,
    sourceId: sourceA.sourceId,
    cursor: a2.nextCursor,
  });
  assert.equal(a3.status, "ok");
  assert.equal(Array.from(a3.text).length, 8000);
  assert.equal(a3.nextCursor, null);
  assert.equal(a3.budget.remainingTextChars, 24_000);

  const stale = await facade.read({
    taskId: search.taskId,
    sourceId: sourceB.sourceId,
    cursor: a1.nextCursor,
  });
  assert.equal(stale.status, "failed");
  assert.equal(stale.error.code, "stale_source");

  const b1 = await facade.read({ taskId: search.taskId, sourceId: sourceB.sourceId });
  const b2 = await facade.read({
    taskId: search.taskId,
    sourceId: sourceB.sourceId,
    cursor: b1.nextCursor,
  });
  const b3 = await facade.read({
    taskId: search.taskId,
    sourceId: sourceB.sourceId,
    cursor: b2.nextCursor,
  });
  assert.equal(b3.budget.remainingTextChars, 0);
  assert.equal(reader.openCalls, 2);
  assert.equal(b3.budget.remainingReads, 4);

  const c = await facade.read({ taskId: search.taskId, sourceId: sourceC.sourceId });
  assert.equal(c.status, "failed");
  assert.equal(c.error.code, "budget_exhausted");
  assert.equal(c.contentStatus, "budget_exhausted");
  assert.equal(reader.openCalls, 2);
  assert.equal(c.budget.remainingReads, 4);
});

test("K05 failed source-open attempts consume the read counter", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "a", url: "https://example.com/a" }],
  }));
  const reader = readerStub(() => ({
    contentStatus: "navigation_error",
    text: "",
  }));
  const { facade } = makeFacade({ engines: [engine], reader, engineMode: "duckduckgo" });
  const search = await facade.search({ query: "q" });
  const sourceId = search.results[0].sourceId;

  for (let attempt = 6; attempt >= 1; attempt -= 1) {
    const read = await facade.read({ taskId: search.taskId, sourceId });
    assert.equal(read.status, "failed");
    assert.equal(read.budget.remainingReads, attempt - 1);
  }
  assert.equal(reader.openCalls, 6);

  const seventh = await facade.read({ taskId: search.taskId, sourceId });
  assert.equal(seventh.status, "failed");
  assert.equal(seventh.error.code, "budget_exhausted");
  assert.equal(seventh.budget.remainingReads, 0);
  assert.equal(reader.openCalls, 6);
});

test("K05 repeated resume of a saved read consumes returned text again", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "a", url: "https://example.com/a" }],
  }));
  const reader = readerStub(() => ({
    contentStatus: "ok",
    text: "abcdef",
    title: "a",
    observedUrl: "https://example.com/a",
    extractionMethod: "dom",
  }));
  const { facade } = makeFacade({ engines: [engine], reader, engineMode: "duckduckgo" });
  const search = await facade.search({ query: "q" });
  const read = await facade.read({ taskId: search.taskId, sourceId: search.results[0].sourceId });
  assert.equal(read.text, "abcdef");
  assert.equal(read.budget.remainingTextChars, 47_994);

  const replayed = await facade.resume({
    taskId: search.taskId,
    operationId: read.operationId,
  });
  assert.equal(replayed.status, "ok");
  assert.equal(replayed.text, "abcdef");
  assert.equal(replayed.operationId, read.operationId);
  assert.equal(replayed.budget.remainingTextChars, 47_988);
  assert.equal(reader.openCalls, 1);
});

test("K06 one engine succeeds and the other fails: partial", async () => {
  const ddg = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "d", url: "https://example.com/d" }],
  }));
  const google = engineStub("google", () => ({
    status: "navigation_error",
    error: { code: "navigation_error", message: "blocked" },
  }));
  const { facade } = makeFacade({ engines: [ddg, google] });
  const result = await facade.search({ query: "q" });
  assert.equal(result.status, "partial");
  assert.equal(result.error, undefined);
  assert.equal(result.results.length, 1);
  assert.deepEqual(
    result.engines.map((engine) => engine.status),
    ["ok", "navigation_error"],
  );
});

test("K06 both engines empty: ok without results", async () => {
  const ddg = engineStub("duckduckgo", emptyOutcome);
  const google = engineStub("google", emptyOutcome);
  const { facade } = makeFacade({ engines: [ddg, google] });
  const result = await facade.search({ query: "q" });
  assert.equal(result.status, "ok");
  assert.deepEqual(result.results, []);
  assert.deepEqual(
    result.engines.map((engine) => engine.status),
    ["empty", "empty"],
  );
});

test("K06 manual pause, operation_pending, resume and replay keep budget and operationId", async () => {
  const clock = makeClock();
  const ddg = engineStub("duckduckgo", () => ({
    status: "needs_user_action",
    pending: { reason: "captcha", instruction: "Solve the captcha" },
    pendingState: { step: 1 },
  }));
  ddg.resumeHandler = () => ({
    status: "ok",
    results: [{ title: "after", url: "https://example.com/after" }],
  });
  const google = engineStub("google", emptyOutcome);
  const { facade } = makeFacade({ engines: [ddg, google], clock });

  const paused = await facade.search({ query: "q" });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(paused.pending.operationId, paused.operationId);
  assert.equal(paused.pending.phase, "search");
  assert.equal(paused.pending.reason, "captcha");
  assert.equal(paused.pending.instruction, "Solve the captcha");
  assert.equal(
    paused.pending.expiresAt,
    new Date(clock.now() + 600_000).toISOString(),
  );
  assert.deepEqual(
    paused.engines.map((engine) => engine.status),
    ["needs_user_action", "not_attempted"],
  );
  assert.equal(paused.budget.remainingSearches, 2);

  const blocked = await facade.search({ query: "q2", taskId: paused.taskId });
  assert.equal(blocked.error.code, "operation_pending");
  assert.equal(ddg.calls, 1);

  const resumed = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.operationId, paused.operationId);
  assert.equal(resumed.pending, undefined);
  assert.equal(resumed.results.length, 1);
  assert.equal(resumed.budget.remainingSearches, 2);
  assert.equal(ddg.resumeCalls, 1);
  assert.equal(ddg.calls, 1);
  assert.equal(google.calls, 1);

  const replay = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(replay.status, "ok");
  assert.equal(replay.results.length, 1);
  assert.equal(ddg.resumeCalls, 1);
});

test("K06 pause preserves already available results", async () => {
  const ddg = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "kept", url: "https://example.com/kept" }],
  }));
  const google = engineStub("google", () => ({
    status: "needs_user_action",
    pending: { reason: "challenge", instruction: "Solve" },
    pendingState: {},
  }));
  google.resumeHandler = () => ({ status: "empty", results: [] });
  const { facade } = makeFacade({ engines: [ddg, google] });

  const paused = await facade.search({ query: "q" });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(paused.results.length, 1);
  assert.equal(paused.results[0].title, "kept");
  assert.deepEqual(
    paused.engines.map((engine) => engine.status),
    ["ok", "needs_user_action"],
  );
});

test("K06 expired manual action cannot resume and creates no new action", async () => {
  const clock = makeClock();
  const ddg = engineStub("duckduckgo", () => ({
    status: "needs_user_action",
    pending: { reason: "captcha", instruction: "Solve" },
    pendingState: {},
  }));
  ddg.resumeHandler = () => ({ status: "ok", results: [] });
  const { facade } = makeFacade({ engines: [ddg], engineMode: "duckduckgo", clock });

  const paused = await facade.search({ query: "q" });
  clock.advance(600_001);
  const expired = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(expired.status, "failed");
  assert.equal(expired.error.code, "expired_operation");
  assert.equal(ddg.resumeCalls, 0);
});

test("K06 read pause and resume reuse the same open attempt", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "a", url: "https://example.com/a" }],
  }));
  const reader = readerStub(() => ({
    contentStatus: "needs_user_action",
    pending: { reason: "challenge", instruction: "Solve the challenge" },
    pendingState: { page: 1 },
  }));
  reader.resumeHandler = () => ({
    contentStatus: "ok",
    text: "hello",
    title: "a",
    observedUrl: "https://example.com/a",
    extractionMethod: "dom",
  });
  const { facade } = makeFacade({ engines: [engine], reader, engineMode: "duckduckgo" });
  const search = await facade.search({ query: "q" });
  const sourceId = search.results[0].sourceId;

  const paused = await facade.read({ taskId: search.taskId, sourceId });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(paused.pending.phase, "read");
  assert.equal(paused.pending.operationId, paused.operationId);
  assert.equal(paused.budget.remainingReads, 5);

  const blocked = await facade.read({ taskId: search.taskId, sourceId });
  assert.equal(blocked.error.code, "operation_pending");

  const resumed = await facade.resume({
    taskId: search.taskId,
    operationId: paused.operationId,
  });
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.text, "hello");
  assert.equal(resumed.operationId, paused.operationId);
  assert.equal(resumed.budget.remainingReads, 5);
  assert.equal(reader.openCalls, 1);
  assert.equal(reader.resumeCalls, 1);
});

test("K07 text fields and socket-adapter errors are bounded", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [
      {
        title: "t".repeat(1000),
        snippet: "s".repeat(1000),
        url: "javascript:" + "z".repeat(1000),
      },
    ],
  }));
  const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });
  const result = await facade.search({ query: "q" });
  const item = result.results[0];
  assert.equal(Array.from(item.title).length, LIMITS.titleMaxChars);
  assert.equal(Array.from(item.snippet).length, LIMITS.snippetMaxChars);
  assert.equal(Array.from(item.diagnosticHref).length, LIMITS.diagnosticMaxChars);

  const failing = engineStub("duckduckgo", () => ({
    status: "navigation_error",
    error: { code: "navigation_error", message: "e".repeat(2000) },
  }));
  const second = makeFacade({ engines: [failing], engineMode: "duckduckgo" });
  const failed = await second.facade.search({ query: "q" });
  assert.equal(failed.status, "failed");
  assert.equal(failed.engines[0].error.code, "navigation_error");
  assert.equal(Array.from(failed.engines[0].error.message).length, LIMITS.errorMessageMaxChars);
  assert.ok(Array.from(failed.error.message).length <= LIMITS.errorMessageMaxChars);
});

test("K07 registry entries are bounded and pending tasks are never evicted", async () => {
  const clock = makeClock();
  const registry = createRegistry({
    limits: LIMITS,
    nowMs: clock.now,
    makeTaskId: hexSequence(),
  });
  for (let index = 0; index < 20; index += 1) {
    const created = await registry.create({ engineMode: "both" });
    assert.equal(created.ok, true);
    registry.close(created.task);
    clock.advance(10);
  }
  const stats = registry.stats();
  assert.ok(stats.entries <= LIMITS.maxRegistryEntries);
  assert.ok(stats.closed <= LIMITS.maxRetainedClosedTasks);

  const ddg = engineStub("duckduckgo", () => ({
    status: "needs_user_action",
    pending: { reason: "captcha", instruction: "Solve" },
    pendingState: {},
  }));
  ddg.resumeHandler = () => ({ status: "empty", results: [] });
  const { facade, browser } = makeFacade({
    engines: [ddg],
    engineMode: "duckduckgo",
    browser: browserCounter(),
  });
  const paused = await facade.search({ query: "q" });
  const second = await facade.search({ query: "q2" });
  assert.equal(second.error.code, "task_active");
  const resumed = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(resumed.status, "ok");
  assert.ok(browser.calls >= 1);
});
