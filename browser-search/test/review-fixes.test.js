import test from "node:test";
import assert from "node:assert/strict";
import {
  engineStub,
  makeClock,
  makeFacade,
  readerStub,
} from "../testing/helpers.js";
import { LIMITS } from "../src/version.js";
import { assessUrl } from "../src/url_policy.js";
import { makeError } from "../src/errors.js";

const emptyOutcome = () => ({ status: "empty", results: [] });

test("C01-R1 deadline stops the second engine and keeps partial data", async () => {
  const clock = makeClock();
  const ddg = engineStub("duckduckgo", () => {
    clock.advance(171_000);
    return { status: "ok", results: [{ title: "kept", url: "https://example.com/kept" }] };
  });
  const google = engineStub("google", emptyOutcome);
  const { facade } = makeFacade({ engines: [ddg, google], clock });

  const result = await facade.search({ query: "q" });
  assert.equal(result.status, "partial");
  assert.equal(result.error.code, "budget_exhausted");
  assert.match(result.error.message, /active time/);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].title, "kept");
  assert.equal(result.engines[0].status, "ok");
  assert.equal(result.engines[1].status, "not_attempted");
  assert.equal(result.engines[1].error.code, "budget_exhausted");
  assert.equal(ddg.calls, 1);
  assert.equal(google.calls, 0);
  assert.ok(ddg.lastContext.remainingMs > 0);
  assert.ok(ddg.lastContext.deadlineAtMs > 0);
});

test("C01-R1 single engine overrun is reported, not unconditional ok", async () => {
  const clock = makeClock();
  const engine = engineStub("duckduckgo", () => {
    clock.advance(171_000);
    return { status: "ok", results: [{ title: "only", url: "https://example.com/only" }] };
  });
  const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo", clock });

  const first = await facade.search({ query: "q1" });
  assert.equal(first.status, "partial");
  assert.equal(first.error.code, "budget_exhausted");
  assert.equal(first.results.length, 1);
  assert.equal(engine.calls, 1);

  const second = await facade.search({ query: "q2", taskId: first.taskId });
  assert.equal(second.status, "failed");
  assert.equal(second.error.code, "budget_exhausted");
  assert.equal(engine.calls, 1);
});

test("C01-R1 reader overrun returns budget_exhausted without text", async () => {
  const clock = makeClock();
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "a", url: "https://example.com/a" }],
  }));
  const reader = readerStub(() => {
    clock.advance(171_000);
    return {
      contentStatus: "ok",
      text: "hello",
      title: "a",
      observedUrl: "https://example.com/a",
      extractionMethod: "dom",
    };
  });
  const { facade } = makeFacade({ engines: [engine], reader, engineMode: "duckduckgo", clock });
  const search = await facade.search({ query: "q" });
  const sourceId = search.results[0].sourceId;

  const read = await facade.read({ taskId: search.taskId, sourceId });
  assert.equal(read.status, "failed");
  assert.equal(read.error.code, "budget_exhausted");
  assert.equal(read.contentStatus, "budget_exhausted");
  assert.equal(read.text, "");
  assert.equal(reader.openCalls, 1);
  assert.ok(reader.lastContext.remainingMs > 0);

  const next = await facade.read({ taskId: search.taskId, sourceId });
  assert.equal(next.status, "failed");
  assert.equal(next.error.code, "budget_exhausted");
  assert.equal(reader.openCalls, 1);
});

test("C01-R1 resumed search cannot start the next engine after overrun", async () => {
  const clock = makeClock();
  const ddg = engineStub("duckduckgo", () => ({
    status: "needs_user_action",
    pending: { reason: "captcha", instruction: "Solve" },
    pendingState: {},
  }));
  ddg.resumeHandler = () => {
    clock.advance(171_000);
    return { status: "ok", results: [{ title: "after", url: "https://example.com/after" }] };
  };
  const google = engineStub("google", emptyOutcome);
  const { facade } = makeFacade({ engines: [ddg, google], clock });

  const paused = await facade.search({ query: "q" });
  assert.equal(paused.status, "needs_user_action");
  const resumed = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(resumed.status, "partial");
  assert.equal(resumed.error.code, "budget_exhausted");
  assert.equal(resumed.results.length, 1);
  assert.equal(resumed.engines[1].status, "not_attempted");
  assert.equal(ddg.resumeCalls, 1);
  assert.equal(google.calls, 0);
});

test("C01-R1 resumed read overrun fails without text", async () => {
  const clock = makeClock();
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "a", url: "https://example.com/a" }],
  }));
  const reader = readerStub(() => ({
    contentStatus: "needs_user_action",
    pending: { reason: "challenge", instruction: "Solve" },
    pendingState: {},
  }));
  reader.resumeHandler = () => {
    clock.advance(171_000);
    return {
      contentStatus: "ok",
      text: "hello",
      title: "a",
      observedUrl: "https://example.com/a",
      extractionMethod: "dom",
    };
  };
  const { facade } = makeFacade({ engines: [engine], reader, engineMode: "duckduckgo", clock });
  const search = await facade.search({ query: "q" });
  const paused = await facade.read({
    taskId: search.taskId,
    sourceId: search.results[0].sourceId,
  });
  assert.equal(paused.status, "needs_user_action");

  const resumed = await facade.resume({
    taskId: search.taskId,
    operationId: paused.operationId,
  });
  assert.equal(resumed.status, "failed");
  assert.equal(resumed.error.code, "budget_exhausted");
  assert.equal(resumed.text, "");
  assert.equal(reader.openCalls, 1);
  assert.equal(reader.resumeCalls, 1);
});

test("C01-R2 cancellation stops the second engine", async () => {
  const ddg = engineStub("duckduckgo", () => ({ status: "cancelled", results: [] }));
  const google = engineStub("google", emptyOutcome);
  const { facade } = makeFacade({ engines: [ddg, google] });

  const result = await facade.search({ query: "q" });
  assert.equal(result.status, "cancelled");
  assert.equal(ddg.calls, 1);
  assert.equal(google.calls, 0);
  assert.equal(result.engines[1].status, "not_attempted");
});

test("C01-R2 cancellation during resume stops the remaining engine", async () => {
  const ddg = engineStub("duckduckgo", () => ({
    status: "needs_user_action",
    pending: { reason: "captcha", instruction: "Solve" },
    pendingState: {},
  }));
  ddg.resumeHandler = () => ({ status: "cancelled", results: [] });
  const google = engineStub("google", emptyOutcome);
  const { facade } = makeFacade({ engines: [ddg, google] });

  const paused = await facade.search({ query: "q" });
  const resumed = await facade.resume({
    taskId: paused.taskId,
    operationId: paused.operationId,
  });
  assert.equal(resumed.status, "cancelled");
  assert.equal(ddg.resumeCalls, 1);
  assert.equal(google.calls, 0);
  assert.equal(resumed.engines[1].status, "not_attempted");
});

test("C01-R3 oversized URL is unusable and response size is bounded", async () => {
  const hugeUrl = "https://example.com/?q=" + "x".repeat(100_000);
  const huge = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "long URL", url: hugeUrl }],
  }));
  const { facade } = makeFacade({ engines: [huge], engineMode: "duckduckgo" });
  const result = await facade.search({ query: "q" });
  assert.equal(result.status, "ok");
  assert.equal(result.results[0].url, null);
  assert.equal(result.results[0].urlStatus, "unresolved");
  assert.equal(Array.from(result.results[0].diagnosticHref).length, LIMITS.diagnosticMaxChars);
  assert.ok(JSON.stringify(result).length < LIMITS.searchResponseMaxChars);
});

test("C01-R3 Unicode URL growth after normalisation is rejected", async () => {
  const raw = "https://example.com/" + "я".repeat(1900);
  const assessed = assessUrl(raw);
  assert.equal(assessed.ok, false);
  assert.equal(assessed.code, "invalid_source");

  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "unicode", url: raw }],
  }));
  const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });
  const result = await facade.search({ query: "q" });
  assert.equal(result.results[0].url, null);
  assert.equal(result.results[0].urlStatus, "unresolved");
  assert.equal(Array.from(result.results[0].diagnosticHref).length, LIMITS.diagnosticMaxChars);
  assert.ok(JSON.stringify(result).length < LIMITS.searchResponseMaxChars);
});

test("C01-R3 error fallback always obeys message and code limits", () => {
  const empty = makeError("c".repeat(100_000), "");
  assert.equal(empty.code.length, LIMITS.errorCodeMaxChars);
  assert.equal(empty.message.length, LIMITS.errorCodeMaxChars);

  const spaces = makeError("c".repeat(100_000), "   ");
  assert.equal(spaces.message.length, LIMITS.errorCodeMaxChars);

  const missing = makeError("x", undefined);
  assert.equal(missing.message, "x");

  const both = makeError("c".repeat(100_000), "m".repeat(100_000));
  assert.equal(both.code.length, LIMITS.errorCodeMaxChars);
  assert.equal(both.message.length, LIMITS.errorMessageMaxChars);
});

test("C01-R3 worst-case escaped search envelope stays under the documented limit", async () => {
  function longUrl(index) {
    const prefix = `https://example.com/${index}?q=`;
    return prefix + "x".repeat(LIMITS.urlMaxChars - prefix.length);
  }
  function engineResults(engine) {
    return Array.from({ length: LIMITS.limitPerEngineMax }, (_, index) => ({
      title: "\u0000".repeat(LIMITS.titleMaxChars),
      snippet: "\u0000".repeat(LIMITS.snippetMaxChars),
      url: longUrl(`${engine}-${index}`),
    }));
  }
  const ddg = engineStub("duckduckgo", () => ({ status: "ok", results: engineResults("d") }));
  const google = engineStub("google", () => ({ status: "ok", results: engineResults("g") }));
  const { facade } = makeFacade({ engines: [ddg, google] });
  const query = "\u0000".repeat(LIMITS.queryMaxChars);
  const result = await facade.search({ query, limitPerEngine: 10 });

  assert.equal(result.results.length, 20);
  for (const item of result.results) {
    assert.equal(Array.from(item.url).length, LIMITS.urlMaxChars);
  }
  assert.equal(Array.from(result.query).length, LIMITS.queryMaxChars);
  assert.ok(JSON.stringify(result).length < LIMITS.searchResponseMaxChars);
});

test("C01-R3 escaped pending metadata stays under the documented limit", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "needs_user_action",
    pending: {
      reason: "\u0000".repeat(LIMITS.diagnosticMaxChars),
      instruction: "\u0000".repeat(LIMITS.diagnosticMaxChars),
    },
    pendingState: {},
  }));
  const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });
  const query = "\u0000".repeat(LIMITS.queryMaxChars);
  const paused = await facade.search({ query });
  assert.equal(paused.status, "needs_user_action");
  assert.ok(JSON.stringify(paused).length < LIMITS.searchResponseMaxChars);
});

test("C01-R3 long URLs from the reader and long machine codes are bounded", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "a", url: "https://example.com/a" }],
  }));
  const hugeUrl = "https://example.com/?q=" + "x".repeat(100_000);
  const reader = readerStub(() => ({
    contentStatus: "ok",
    text: "should not be returned",
    requestedUrl: hugeUrl,
    observedUrl: hugeUrl,
    extractionMethod: "dom",
  }));
  const { facade } = makeFacade({ engines: [engine], reader, engineMode: "duckduckgo" });
  const search = await facade.search({ query: "q" });
  const read = await facade.read({
    taskId: search.taskId,
    sourceId: search.results[0].sourceId,
  });
  assert.equal(read.status, "failed");
  assert.equal(read.error.code, "invalid_source");
  assert.equal(read.text, "");

  const longCode = engineStub("duckduckgo", () => ({
    status: "navigation_error",
    error: { code: "c".repeat(1000), message: "m" },
  }));
  const second = makeFacade({ engines: [longCode], engineMode: "duckduckgo" });
  const failed = await second.facade.search({ query: "q" });
  assert.equal(Array.from(failed.engines[0].error.code).length, LIMITS.errorCodeMaxChars);
});

test("C01-R4 insufficient replay budget is not consumed", async () => {
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "a", url: "https://example.com/a" }],
  }));
  let open = 0;
  const reader = readerStub(() => {
    open += 1;
    return {
      contentStatus: "ok",
      text: "a".repeat(open <= 5 ? 8000 : 1),
      title: "a",
      observedUrl: "https://example.com/a",
      extractionMethod: "dom",
    };
  });
  const { facade } = makeFacade({ engines: [engine], reader, engineMode: "duckduckgo" });
  const search = await facade.search({ query: "q" });
  const sourceId = search.results[0].sourceId;

  let fifth;
  for (let index = 1; index <= 6; index += 1) {
    const read = await facade.read({ taskId: search.taskId, sourceId });
    assert.equal(read.status, "ok");
    if (index === 5) {
      fifth = read;
    }
  }
  assert.equal(reader.openCalls, 6);
  assert.equal(fifth.budget.remainingTextChars, 8000);
  assert.equal(fifth.text.length, 8000);

  const blocked = await facade.resume({
    taskId: search.taskId,
    operationId: fifth.operationId,
  });
  assert.equal(blocked.status, "failed");
  assert.equal(blocked.error.code, "budget_exhausted");
  assert.equal(blocked.text, "");
  assert.equal(blocked.budget.remainingTextChars, 7999);
  assert.equal(reader.openCalls, 6);

  const repeated = await facade.resume({
    taskId: search.taskId,
    operationId: fifth.operationId,
  });
  assert.equal(repeated.status, "failed");
  assert.equal(repeated.error.code, "budget_exhausted");
  assert.equal(repeated.budget.remainingTextChars, 7999);
});
