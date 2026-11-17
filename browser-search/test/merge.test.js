import test from "node:test";
import assert from "node:assert/strict";
import { makeFacade, engineStub, readerStub } from "../testing/helpers.js";
import { assessUrl } from "../src/url_policy.js";

const DDG = {
  status: "ok",
  results: [
    { title: "A ddg", url: "https://example.com/path?q=1#frag", snippet: "  s1\n snippet " },
    { title: "Null one", url: null },
    { title: "Http x", url: "http://example.com/x" },
  ],
};

const GOOGLE = {
  status: "ok",
  results: [
    { title: "A google", url: "https://example.com/path?q=1#frag", snippet: "google snippet" },
    { title: "Null two", url: null },
    { title: "Query two", url: "https://example.com/path?q=2#frag" },
    { title: "Www", url: "https://www.example.com/path?q=1#frag" },
    { title: "Http x duplicate", url: "http://example.com/x" },
  ],
};

test("K02 merge keeps both engine ranks, first-seen order, query/fragment URLs and nulls apart", async () => {
  const ddg = engineStub("duckduckgo", () => DDG);
  const google = engineStub("google", () => GOOGLE);
  const { facade } = makeFacade({ engines: [ddg, google] });

  const result = await facade.search({ query: "q", limitPerEngine: 10 });
  assert.equal(result.status, "ok");
  assert.deepEqual(
    result.engines.map((engine) => engine.engine),
    ["duckduckgo", "google"],
  );
  assert.equal(result.results.length, 6);

  const byTitle = new Map(result.results.map((item) => [item.title, item]));
  const first = byTitle.get("A ddg");
  assert.equal(first.url, "https://example.com/path?q=1#frag");
  assert.equal(first.urlStatus, "direct");
  assert.equal(first.snippet, "s1 snippet");
  assert.deepEqual(first.occurrences, [
    { engine: "duckduckgo", rank: 1 },
    { engine: "google", rank: 1 },
  ]);

  const httpX = byTitle.get("Http x");
  assert.equal(httpX.url, "http://example.com/x");
  assert.deepEqual(httpX.occurrences, [
    { engine: "duckduckgo", rank: 3 },
    { engine: "google", rank: 5 },
  ]);

  assert.deepEqual(byTitle.get("Query two").occurrences, [{ engine: "google", rank: 3 }]);
  assert.deepEqual(byTitle.get("Www").occurrences, [{ engine: "google", rank: 4 }]);
  assert.notEqual(byTitle.get("Www").url, first.url);

  const nulls = result.results.filter((item) => item.url === null);
  assert.equal(nulls.length, 2);
  assert.deepEqual(
    nulls.map((item) => item.occurrences[0]),
    [
      { engine: "duckduckgo", rank: 2 },
      { engine: "google", rank: 2 },
    ],
  );

  assert.deepEqual(
    result.results.map((item) => item.title),
    ["A ddg", "Null one", "Http x", "Null two", "Query two", "Www"],
  );
  assert.equal(new Set(result.results.map((item) => item.sourceId)).size, 6);

  const ddgEngine = result.engines[0];
  assert.equal(ddgEngine.extractedCount, 3);
  assert.equal(ddgEngine.returnedCount, 3);
  const googleEngine = result.engines[1];
  assert.equal(googleEngine.extractedCount, 5);
  assert.equal(googleEngine.returnedCount, 5);
});

test("K03 unsafe URLs never become readable navigation or a source URL", async () => {
  const rejected = [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,<b>x</b>",
    "http://user:pass@example.com/",
    "http://user@example.com/",
    "http://localhost/",
    "http://localhost./",
    "http://127.0.0.1/",
    "http://127.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://017700000001/",
    "http://0x7f.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://10.0.0.5/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://169.254.169.254/",
    "http://0.0.0.0/",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://[ff02::1]/",
  ];
  for (const url of rejected) {
    const assessed = assessUrl(url);
    assert.equal(assessed.ok, false, url);
    assert.equal(assessed.code, "invalid_source");
    assert.equal(assessed.error.code, "invalid_source");
  }

  for (const url of [
    "https://example.com/a?b=1#c",
    "http://example.org/",
    "https://sub.example.com:8443/x",
  ]) {
    const assessed = assessUrl(url);
    assert.equal(assessed.ok, true, url);
    assert.equal(assessed.url, url);
  }

  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [
      { title: "script", url: "javascript:alert(1)" },
      { title: "private", url: "http://127.0.0.1/secret" },
      { title: "credentials", url: "http://user:pass@example.com/" },
    ],
  }));
  const reader = readerStub(() => ({
    contentStatus: "navigation_error",
    text: "",
  }));
  const { facade, browser } = makeFacade({
    engines: [engine],
    reader,
    engineMode: "duckduckgo",
  });

  const search = await facade.search({ query: "q" });
  assert.equal(search.status, "ok");
  for (const result of search.results) {
    assert.equal(result.url, null);
    assert.equal(result.urlStatus, "unresolved");
    assert.equal(typeof result.diagnosticHref, "string");
  }
  const privateResult = search.results.find((item) => item.title === "private");
  assert.equal(privateResult.diagnosticHref, "http://127.0.0.1/secret");

  const read = await facade.read({ taskId: search.taskId, sourceId: privateResult.sourceId });
  assert.equal(read.status, "failed");
  assert.equal(read.contentStatus, "navigation_error");
  assert.equal(reader.lastContext.requestedUrl, null);
  assert.equal(browser.calls, 1);
});

test("K03 diagnostic href is bounded and never stored as url", async () => {
  const longHref = "javascript:" + "x".repeat(2000);
  const engine = engineStub("duckduckgo", () => ({
    status: "ok",
    results: [{ title: "long", url: longHref }],
  }));
  const { facade } = makeFacade({ engines: [engine], engineMode: "duckduckgo" });
  const result = await facade.search({ query: "q" });
  const item = result.results[0];
  assert.equal(item.url, null);
  assert.equal(item.urlStatus, "unresolved");
  assert.equal(Array.from(item.diagnosticHref).length, 500);
});
