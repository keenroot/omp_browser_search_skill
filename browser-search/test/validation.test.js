import test from "node:test";
import assert from "node:assert/strict";
import { makeFacade, engineStub, configText } from "../testing/helpers.js";

const EMPTY = { status: "empty", results: [] };

test("K00 bad or missing config fails before any browser call", async () => {
  const engine = engineStub("duckduckgo", () => EMPTY);
  const { facade, browser } = makeFacade({
    engines: [engine],
    engineMode: "duckduckgo",
    configSource: () => {
      throw new Error("ENOENT: config.json");
    },
  });

  const missing = await facade.search({ query: "example" });
  assert.equal(missing.status, "failed");
  assert.equal(missing.error.code, "invalid_config");
  assert.equal(missing.taskId, null);
  assert.deepEqual(missing.budget, {
    remainingSearches: null,
    remainingReads: null,
    remainingTextChars: null,
  });

  const broken = makeFacade({
    engines: [engineStub("duckduckgo", () => EMPTY)],
    configSource: () => "{not json",
  });
  assert.equal((await broken.facade.search({ query: "example" })).error.code, "invalid_config");

  const badMode = makeFacade({
    engines: [engineStub("duckduckgo", () => EMPTY)],
    configSource: () => configText("bing"),
  });
  assert.equal((await badMode.facade.search({ query: "example" })).error.code, "invalid_config");

  const unknownField = makeFacade({
    engines: [engineStub("duckduckgo", () => EMPTY)],
    configSource: () => JSON.stringify({ engineMode: "both", filters: {} }),
  });
  assert.equal(
    (await unknownField.facade.search({ query: "example" })).error.code,
    "invalid_config",
  );

  assert.equal(engine.calls, 0);
  assert.equal(browser.calls, 0);
  assert.equal(missing.schemaVersion, 1);
  assert.match(missing.startedAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
});

test("K00 invalid inputs and unsupported fields are rejected before the browser", async () => {
  const engine = engineStub("duckduckgo", () => EMPTY);
  const { facade, browser } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });

  const cases = [
    [{ query: "   " }, "invalid_input", /empty/],
    [{ query: 42 }, "invalid_input", /query must be a string/],
    [{ query: "x", limitPerEngine: "5" }, "invalid_input", /integer/],
    [{ query: "x", taskId: 7 }, "invalid_input", /taskId/],
    [{ query: "x", filters: { safeSearch: true } }, "invalid_input", /unknown field "filters"/],
    [null, "invalid_input", /plain object/],
  ];

  for (const [input, code, message] of cases) {
    const result = await facade.search(input);
    assert.equal(result.status, "failed");
    assert.equal(result.error.code, code);
    assert.match(result.error.message, message);
    assert.equal(result.operationId, null);
  }

  assert.equal(engine.calls, 0);
  assert.equal(browser.calls, 0);

  const noAdapters = makeFacade({ engines: [] });
  const result = await noAdapters.facade.search({ query: "x" });
  assert.equal(result.status, "failed");
  assert.equal(result.error.code, "adapter_unavailable");
  assert.equal(noAdapters.browser.calls, 0);
});

test("K01 integer limitPerEngine 1/5/10 is valid, 0/11/fraction is not", async () => {
  const defaults = engineStub("duckduckgo", () => EMPTY);
  const defaultFacade = makeFacade({ engines: [defaults], engineMode: "duckduckgo" });
  assert.equal((await defaultFacade.facade.search({ query: "query" })).status, "ok");
  assert.equal(defaults.lastContext.limit, 5);

  for (const limit of [1, 5, 10]) {
    const engine = engineStub("duckduckgo", () => EMPTY);
    const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });
    const result = await facade.search({ query: "query", limitPerEngine: limit });
    assert.equal(result.status, "ok");
    assert.equal(engine.lastContext.limit, limit);
  }

  for (const limit of [0, 11, 1.5, -1, Number.NaN]) {
    const engine = engineStub("duckduckgo", () => EMPTY);
    const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });
    const result = await facade.search({ query: "query", limitPerEngine: limit });
    assert.equal(result.status, "failed");
    assert.equal(result.error.code, "invalid_input");
    assert.equal(engine.calls, 0);
  }
});
