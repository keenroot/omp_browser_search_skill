// CONTRACT_06 — deterministic integration checks (O00–O05, O07).
//
// Level: production facade + production browser adapter + the REAL engine
// adapters (DuckDuckGo, Google) and the REAL reader, driven by the fake
// in-memory browser. The fake browser returns the documented extractor output
// shapes (see extractDdgDocument / extractGoogleDocument /
// extractReaderDocument), so every classification, merge, pause/resume,
// budget and envelope path in the production code is exercised end to end
// without a network. Page state is selected per tab by its slot name
// (search:duckduckgo / search:google / read:main), so one search can serve
// different pages to different engines.
//
// O06 (fresh-Eval bootstrap, reload without state loss) is verified live in
// OMP (testing/live-orchestration.js) and at the installer level by the
// final test in this file (same facade instance, pending task survives).

import test from "node:test";
import assert from "node:assert/strict";
import { createFakeBrowser } from "../testing/fake-browser.js";
import { createBrowserAdapter } from "../src/browser.js";
import { createFacade } from "../src/facade.js";
import { createDuckDuckGoAdapter } from "../src/duckduckgo.js";
import { createGoogleAdapter } from "../src/google.js";
import { createReaderAdapter } from "../src/reader.js";
import { installBrowserSearchFacade } from "../src/install.js";
import { exceptionText, makeError, sanitizeDiagnosticText } from "../src/errors.js";
import { makeClock, hexSequence } from "../testing/helpers.js";
import { LIMITS, LIB_VERSION } from "../src/version.js";

// Tab names sanitize the slot: "search:duckduckgo" -> "searchduckduckgo"
// (browser.js slotPart). Page selection and tab assertions use these parts.
const DDG_SLOT = "searchduckduckgo";
const GOOGLE_SLOT = "searchgoogle";
const READ_SLOT = "readmain";

// ---------------------------------------------------------------------------
// Page shapes (documented extractor outputs)
// ---------------------------------------------------------------------------

function card(title, href, snippet = "snippet") {
  return { title, href, snippet };
}

// extractDdgDocument output. No href: the fake browser falls back to the
// record's goto URL, which is exactly ddgSearchUrl(query).
function ddgPage({ cards = [], empty = false, challenge = false } = {}) {
  return {
    title: "DuckDuckGo",
    timeOrigin: 101,
    readyState: "complete",
    cards,
    malformedCards: 0,
    empty,
    hasChallengeWidget: challenge,
    hasChallengeForm: false,
    hasConsentWidget: false,
    hasBlockedMarker: false,
  };
}

// extractGoogleDocument output. No href: record.url is googleSearchUrl(query),
// the bound search page.
function googlePage({ cards = [], rowsTotal = null, empty = false, challenge = false } = {}) {
  return {
    title: "Google",
    timeOrigin: 202,
    readyState: "complete",
    cards,
    malformedCards: rowsTotal === null ? 0 : Math.max(0, rowsTotal - cards.length),
    rowsTotal: rowsTotal === null ? cards.length : rowsTotal,
    hasRso: true,
    onSorryPath: false,
    hasChallengeWidget: challenge,
    hasUnusualTraffic: false,
    hasConsentWidget: false,
    consentOrigin: false,
    hasEmptyMarker: empty,
    buttonTexts: [],
  };
}

// extractReaderDocument output.
function makeText(len, prefix = "block") {
  const blocks = [];
  let i = 0;
  while (blocks.join("").length < len) {
    blocks.push(`${prefix}-${String(i).padStart(4, "0")}-x `);
    i += 1;
  }
  return blocks.join("").slice(0, len);
}

function readerPage({ url, text = makeText(20000), title = "Integration article", ...overrides } = {}) {
  return {
    href: url,
    hrefOverflow: false,
    title,
    readyState: "complete",
    timeOrigin: 303,
    contentType: "text/html",
    bodyPresent: true,
    hasChallengeWidget: false,
    hasChallengeForm: false,
    hasConsent: false,
    hasLoginForm: false,
    hasContentLoginForm: false,
    paywallMarker: false,
    paywallPhrase: false,
    errorTitle: false,
    method: "article",
    paragraphCount: 40,
    text,
    textTruncated: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Orchestration setup: production facade + production browser adapter +
// real engine/reader adapters over the fake browser.
// ---------------------------------------------------------------------------

function setupOrchestrator(options = {}) {
  const { browser, state, calls, names, addForeignTab } = createFakeBrowser();

  // Mutable per-slot pages; the wrapper re-reads the map on every evaluate,
  // so a test can model a manual action by swapping the page of a paused tab.
  const pages = Object.create(null);
  for (const [match, page] of Object.entries(options.pages ?? {})) pages[match] = page;
  const pageErrors = options.pageErrors ?? null;

  const gotoLog = [];
  const origTab = browser.tab.bind(browser);
  browser.tab = (name) => {
    const tab = origTab(name);
    const origGoto = tab.goto.bind(tab);
    tab.goto = async (url) => {
      gotoLog.push(String(url));
      return origGoto(url);
    };
    const origEvaluate = tab.evaluate.bind(tab);
    tab.evaluate = async (fn, ...args) => {
      let matchKey = null;
      for (const [match, page] of Object.entries(pages)) {
        if (String(tab.name).includes(match)) {
          matchKey = match;
          state.page = { ...page };
          break;
        }
      }
      if (pageErrors) {
        state.evaluateError = (matchKey && pageErrors[matchKey]) || null;
      }
      return origEvaluate(fn, ...args);
    };
    return tab;
  };

  const clock = options.clock ?? makeClock(Date.now());
  const base = createBrowserAdapter({
    browser,
    limits: LIMITS,
    nowMs: () => clock.now(),
    randomHex: hexSequence(),
    headedDefault: false,
  });
  const verifyLog = [];
  const origVerify = base.verifyRecord.bind(base);
  base.verifyRecord = async (task, record) => {
    const result = await origVerify(task, record);
    verifyLog.push(record && record.name ? record.name : null);
    return result;
  };

  const stats = {
    duckduckgo: { searchCalls: 0, resumeCalls: 0 },
    google: { searchCalls: 0, resumeCalls: 0 },
  };
  const realAdapters = {
    duckduckgo: createDuckDuckGoAdapter(),
    google: createGoogleAdapter(),
  };
  const wanted = Array.isArray(options.engines) ? options.engines : ["duckduckgo", "google"];
  const engines = wanted.map((name) => {
    const adapter = realAdapters[name];
    return {
      engine: adapter.engine,
      search: async (ctx) => {
        if (options.searchOverride && options.searchOverride[name]) {
          return options.searchOverride[name](ctx);
        }
        stats[name].searchCalls += 1;
        return adapter.search(ctx);
      },
      resume: async (ctx) => {
        stats[name].resumeCalls += 1;
        return adapter.resume(ctx);
      },
    };
  });

  const configText = () => {
    if (typeof options.config === "function") return options.config();
    if (typeof options.config === "string") return options.config;
    return JSON.stringify({ engineMode: options.engineMode ?? "both" });
  };

  const facade = createFacade({
    browser,
    browserAdapter: base,
    configSource: configText,
    engines,
    reader: options.noReader ? null : createReaderAdapter({ emptyWaitMs: options.emptyWaitMs ?? 300 }),
    clock,
    randomHex: hexSequence(),
  });

  return {
    facade,
    base,
    browser,
    state,
    calls,
    names,
    addForeignTab,
    pages,
    gotoLog,
    verifyLog,
    stats,
    clock,
  };
}

// Hold the first post-navigation evaluate on a tab whose name includes
// `slot` (the tab must have left about:blank) until the test releases it.
// Models an in-flight engine/read whose DOM work is paused while the public
// close runs, after its navigation already happened (C06-R1).
function holdEvaluate(s, slot) {
  const gate = { hit: false, release: null };
  const prevTab = s.browser.tab.bind(s.browser);
  s.browser.tab = (name) => {
    const tab = prevTab(name);
    const prevEvaluate = tab.evaluate.bind(tab);
    tab.evaluate = async (fn, ...args) => {
      if (!gate.hit && String(name).includes(slot)) {
        const url = await tab.url();
        if (url !== "about:blank") {
          gate.hit = true;
          await new Promise((resolve) => {
            gate.release = resolve;
          });
        }
      }
      return prevEvaluate(fn, ...args);
    };
    return tab;
  };
  return gate;
}

// Poll until the predicate holds (real timers drive the fake-browser flow).
async function waitUntil(predicate, what, timeoutMs = 10000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// Capture the task object the browser adapter opens a tab for, so a test can
// read internal state (sources, pending) after a public close (C06-R1).
function captureTask(s) {
  const ref = { task: null };
  const prevOpenTab = s.base.openTab.bind(s.base);
  s.base.openTab = (task, options) => {
    if (!ref.task) ref.task = task;
    return prevOpenTab(task, options);
  };
  return ref;
}

// Hold the first post-navigation request-log read (requests()) that happens
// AFTER the slot tab's first DOM evaluate, until the test releases it. The
// reader runs its status probe (requests()) after the DOM read, so this
// models a reader whose classification and late outcome land after a
// successful public close (C06-R1 round 2).
function holdRequestsAfterEvaluate(s, slot) {
  const gate = { hit: false, release: null };
  let evaluated = false;
  const prevTab = s.browser.tab.bind(s.browser);
  s.browser.tab = (name) => {
    const tab = prevTab(name);
    const prevEvaluate = tab.evaluate.bind(tab);
    tab.evaluate = async (fn, ...args) => {
      const result = await prevEvaluate(fn, ...args);
      if (String(name).includes(slot)) {
        evaluated = true;
      }
      return result;
    };
    const prevRequests = tab.requests.bind(tab);
    tab.requests = async (...args) => {
      if (!gate.hit && evaluated && String(name).includes(slot)) {
        gate.hit = true;
        await new Promise((resolve) => {
          gate.release = resolve;
        });
      }
      return prevRequests(...args);
    };
    return tab;
  };
  return gate;
}

// ---------------------------------------------------------------------------
// O00 — config selects exactly the expected engines; bad config never opens
// the browser.
// ---------------------------------------------------------------------------

test("O00 engineMode duckduckgo runs only DuckDuckGo", async () => {
  const s = setupOrchestrator({
    engineMode: "duckduckgo",
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
    },
  });
  const out = await s.facade.search({ query: "config duck" });
  assert.equal(out.status, "ok");
  assert.deepEqual(
    out.engines.map((e) => e.engine),
    ["duckduckgo"],
  );
  assert.equal(out.engines[0].status, "ok");
  assert.equal(s.stats.google.searchCalls, 0, "google adapter must not be called");
  assert.ok(!s.names().some((n) => n.includes(GOOGLE_SLOT)));
  assert.equal(s.gotoLog.filter((u) => u.includes("google.com")).length, 0);
});

test("O00 engineMode google runs only Google", async () => {
  const s = setupOrchestrator({
    engineMode: "google",
    engines: ["google"],
    pages: {
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
    },
  });
  const out = await s.facade.search({ query: "config google" });
  assert.equal(out.status, "ok");
  assert.deepEqual(
    out.engines.map((e) => e.engine),
    ["google"],
  );
  assert.equal(out.engines[0].status, "ok");
  assert.equal(s.stats.duckduckgo.searchCalls, 0, "duckduckgo adapter must not be called");
  assert.equal(s.gotoLog.filter((u) => u.includes("duckduckgo.com")).length, 0);
});

test("O00 engineMode both runs DuckDuckGo first, then Google", async () => {
  const s = setupOrchestrator({
    engineMode: "both",
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
    },
  });
  const out = await s.facade.search({ query: "config both" });
  assert.equal(out.status, "ok");
  assert.deepEqual(
    out.engines.map((e) => e.engine),
    ["duckduckgo", "google"],
  );
  assert.equal(out.results.length, 2);
  const firstDdg = s.gotoLog.findIndex((u) => u.includes("duckduckgo.com"));
  const firstGoogle = s.gotoLog.findIndex((u) => u.includes("google.com"));
  assert.ok(firstDdg !== -1 && firstGoogle !== -1, "both engines navigated");
  assert.ok(firstDdg < firstGoogle, "DuckDuckGo is navigated before Google");
  assert.equal(s.gotoLog[firstDdg], "https://duckduckgo.com/?q=config+both");
  assert.equal(s.gotoLog[firstGoogle], "https://www.google.com/search?q=config+both");
});

test("O00 a bad config is invalid_config before any browser action", async () => {
  const badConfigs = [
    "not json",
    "",
    JSON.stringify({ engineMode: "bing" }),
    JSON.stringify({}),
    JSON.stringify({ engineMode: "both", extra: 1 }),
    JSON.stringify(["both"]),
  ];
  for (const configText of badConfigs) {
    const s = setupOrchestrator({
      config: configText,
      pages: {
        [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
        [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
      },
    });
    const out = await s.facade.search({ query: "config bad" });
    assert.equal(out.status, "failed", `config ${JSON.stringify(configText)}`);
    assert.equal(out.error.code, "invalid_config");
    assert.equal(out.taskId, null);
    assert.equal(s.calls.open, 0, "browser must not be opened for a bad config");
    assert.equal(s.calls.goto, 0);
    assert.equal(s.stats.duckduckgo.searchCalls, 0);
    assert.equal(s.stats.google.searchCalls, 0);
  }
});

// ---------------------------------------------------------------------------
// O01 — same URL after both: one entry, two occurrences with original ranks.
// ---------------------------------------------------------------------------

test("O01 a URL match after both merges into one entry with two occurrences", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({
        cards: [
          card("Other", "https://example.org/other"),
          card("Shared", "https://example.org/shared"),
        ],
      }),
      [GOOGLE_SLOT]: googlePage({
        cards: [
          card("Shared google title", "https://example.org/shared"),
          card("Only google", "https://example.org/onlygoogle"),
        ],
      }),
    },
  });
  const out = await s.facade.search({ query: "merge query" });
  assert.equal(out.status, "ok");
  assert.equal(out.results.length, 3);
  const shared = out.results.find((r) => r.url === "https://example.org/shared");
  assert.ok(shared, "shared URL must be present");
  assert.deepEqual(shared.occurrences, [
    { engine: "duckduckgo", rank: 2 },
    { engine: "google", rank: 1 },
  ]);
  // Title/snippet come from the first occurrence in the fixed engine order.
  assert.equal(shared.title, "Shared");
  assert.equal(out.engines.find((e) => e.engine === "duckduckgo").returnedCount, 2);
  assert.equal(out.engines.find((e) => e.engine === "google").returnedCount, 2);
});

// ---------------------------------------------------------------------------
// O02 — one engine terminal, the other ok: partial with data; both empty:
// ok without fabricated links.
// ---------------------------------------------------------------------------

test("O02 one engine fails terminally, the other succeeds: partial with data", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      // Rows exist but none match the card structure: markup_changed, not empty.
      [GOOGLE_SLOT]: googlePage({ cards: [], rowsTotal: 3 }),
    },
  });
  const out = await s.facade.search({ query: "partial query" });
  assert.equal(out.status, "partial");
  assert.equal(out.engines.find((e) => e.engine === "duckduckgo").status, "ok");
  const google = out.engines.find((e) => e.engine === "google");
  assert.equal(google.status, "markup_changed");
  assert.ok(google.error);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].url, "https://example.org/a");
  assert.equal(out.results[0].title, "A");
});

test("O02 both engines empty: ok with no results", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ empty: true }),
      [GOOGLE_SLOT]: googlePage({ empty: true }),
    },
  });
  const out = await s.facade.search({ query: "empty query" });
  assert.equal(out.status, "ok");
  assert.equal(out.results.length, 0);
  assert.equal(out.engines.find((e) => e.engine === "duckduckgo").status, "empty");
  assert.equal(out.engines.find((e) => e.engine === "google").status, "empty");
});

// ---------------------------------------------------------------------------
// O03 — manual pause/resume keeps the first engine and does not repeat its
// navigation.
// ---------------------------------------------------------------------------

test("O03 pause on the second engine keeps the first engine's data; resume re-reads the same tab", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ challenge: true }),
    },
  });
  const out = await s.facade.search({ query: "pause query" });
  assert.equal(out.status, "needs_user_action");
  assert.equal(out.pending.phase, "search");
  assert.equal(out.pending.operationId, out.operationId);
  assert.equal(typeof out.pending.expiresAt, "string");
  // First engine already succeeded: its data is preserved in the pause.
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].title, "A");
  assert.equal(out.engines[0].status, "ok");
  assert.equal(out.engines[1].status, "needs_user_action");
  const pausedTab = s.names().find((n) => n.includes(GOOGLE_SLOT));
  assert.ok(pausedTab, "the paused engine keeps its tab");

  // While the manual action is pending, same-task operations are rejected.
  const busyRead = await s.facade.read({ taskId: out.taskId, sourceId: out.results[0].sourceId });
  assert.equal(busyRead.error.code, "operation_pending");

  const gotoBefore = s.gotoLog.length;
  // The user completed the challenge in the visible tab: the same tab now
  // shows the SERP. No new navigation may happen on resume.
  s.pages[GOOGLE_SLOT] = googlePage({ cards: [card("G", "https://example.org/g")] });
  const resumed = await s.facade.resume({ taskId: out.taskId, operationId: out.operationId });
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.operationId, out.operationId, "same operation id");
  assert.equal(resumed.results.length, 2);
  assert.equal(resumed.results.find((r) => r.title === "A").url, "https://example.org/a");
  assert.equal(resumed.results.find((r) => r.title === "G").url, "https://example.org/g");
  // First engine: never re-searched, never re-navigated.
  assert.equal(s.stats.duckduckgo.searchCalls, 1);
  assert.equal(s.stats.duckduckgo.resumeCalls, 0);
  // Second engine: one search, one resume (re-read of the same tab).
  assert.equal(s.stats.google.searchCalls, 1);
  assert.equal(s.stats.google.resumeCalls, 1);
  assert.equal(s.gotoLog.length, gotoBefore, "resume performs no new navigation");
  assert.ok(
    s.verifyLog.includes(pausedTab),
    "resume verified the very paused tab",
  );
});

// ---------------------------------------------------------------------------
// O04 — search -> read -> next chunk -> follow-up search share one budget.
// ---------------------------------------------------------------------------

test("O04 search, read, cursor fragment and follow-up search consume one task budget", async () => {
  const articleUrl = "https://example.org/article";
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({
        cards: [card("Article", articleUrl), card("Other", "https://example.org/b")],
      }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
      [READ_SLOT]: readerPage({ url: articleUrl, text: makeText(20000) }),
    },
  });

  const q1 = await s.facade.search({ query: "first query" });
  assert.equal(q1.status, "ok");
  assert.deepEqual(q1.budget, { remainingSearches: 2, remainingReads: 6, remainingTextChars: 48000 });

  const source = q1.results.find((r) => r.url === articleUrl);
  const r1 = await s.facade.read({ taskId: q1.taskId, sourceId: source.sourceId });
  assert.equal(r1.status, "ok");
  assert.equal(r1.contentStatus, "ok");
  assert.equal(Array.from(r1.text).length, 8000);
  assert.ok(r1.nextCursor, "20000 cp of text must produce a cursor");
  assert.deepEqual(r1.budget, { remainingSearches: 2, remainingReads: 5, remainingTextChars: 40000 });

  const tabsBefore = s.names().length;
  const gotoBefore = s.gotoLog.length;
  const r2 = await s.facade.read({ taskId: q1.taskId, sourceId: source.sourceId, cursor: r1.nextCursor });
  assert.equal(r2.status, "ok");
  assert.equal(Array.from(r2.text).length, 8000);
  assert.ok(r2.nextCursor, "4000 cp remain in the snapshot");
  assert.equal(s.names().length, tabsBefore, "a cursor fragment opens no tab");
  assert.equal(s.gotoLog.length, gotoBefore, "a cursor fragment performs no navigation");
  assert.deepEqual(r2.budget, { remainingSearches: 2, remainingReads: 5, remainingTextChars: 32000 });

  const q2 = await s.facade.search({ taskId: q1.taskId, query: "follow-up query" });
  assert.equal(q2.status, "ok");
  // One shared budget: the follow-up search consumed exactly one search;
  // it did not touch the read or text counters.
  assert.deepEqual(q2.budget, { remainingSearches: 1, remainingReads: 5, remainingTextChars: 32000 });
});

test("O04 a config change does not change a started task", async () => {
  let mode = "both";
  const s = setupOrchestrator({
    config: () => JSON.stringify({ engineMode: mode }),
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
    },
  });
  const q1 = await s.facade.search({ query: "snapshot query" });
  assert.equal(q1.status, "ok");
  mode = "google"; // config change after the task started
  const q2 = await s.facade.search({ taskId: q1.taskId, query: "snapshot follow-up" });
  assert.equal(q2.status, "ok");
  assert.deepEqual(
    q2.engines.map((e) => e.engine),
    ["duckduckgo", "google"],
    "the task keeps its config snapshot",
  );
});

test("O04 a failed read does not rewrite the successful search", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({
        cards: [
          card("Article", "https://example.org/article"),
          card("Thin", "https://example.org/thin"),
        ],
      }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
      // Thin page: below the article threshold -> empty, no text published.
      [READ_SLOT]: readerPage({
        url: "https://example.org/thin",
        text: "short",
        paragraphCount: 1,
      }),
    },
  });
  const q1 = await s.facade.search({ query: "read fail query" });
  assert.equal(q1.status, "ok");
  assert.equal(q1.results.length, 3);

  const thin = q1.results.find((r) => r.url === "https://example.org/thin");
  const read = await s.facade.read({ taskId: q1.taskId, sourceId: thin.sourceId });
  assert.equal(read.status, "failed");
  assert.equal(read.contentStatus, "empty");
  assert.equal(read.text, "");

  // The search operation is finished: replaying it returns the saved ok
  // result, unchanged, with the same operationId.
  const replay = await s.facade.resume({ taskId: q1.taskId, operationId: q1.operationId });
  assert.equal(replay.status, "ok");
  assert.equal(replay.operationId, q1.operationId);
  assert.equal(replay.results.length, 3);
  assert.deepEqual(
    replay.results.map((r) => r.url).sort(),
    q1.results.map((r) => r.url).sort(),
  );
});

// ---------------------------------------------------------------------------
// O05 — close, repeated close, TTL and cancellation never touch a foreign tab.
// ---------------------------------------------------------------------------

test("O05 close and repeated close release only the task's own tabs", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ challenge: true }),
    },
  });
  const foreignName = "foreign-tab-1";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const out = await s.facade.search({ query: "close query" });
  assert.equal(out.status, "needs_user_action");
  const pendingTab = s.names().find((n) => n.includes(GOOGLE_SLOT));
  assert.ok(pendingTab);

  const c1 = await s.facade.close({ taskId: out.taskId });
  assert.equal(c1.status, "ok");
  assert.equal(c1.cleanup.closed, true);
  assert.ok(!s.names().includes(pendingTab), "the task's pending tab is released");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives close");

  const c2 = await s.facade.close({ taskId: out.taskId });
  assert.equal(c2.status, "ok");
  assert.equal(c2.cleanup.closed, false, "close is idempotent");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives a repeated close");

  const c3 = await s.facade.close({ taskId: `t_${"0".repeat(16)}` });
  assert.equal(c3.error.code, "unknown_task");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives an unknown close");
});

test("O05 TTL expiry releases the paused tab and never touches a foreign tab", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ challenge: true }),
    },
  });
  const foreignName = "foreign-ttl";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const out = await s.facade.search({ query: "ttl query" });
  assert.equal(out.status, "needs_user_action");
  const pendingTab = s.names().find((n) => n.includes(GOOGLE_SLOT));
  assert.ok(pendingTab);

  s.clock.advance(LIMITS.manualWaitSeconds * 1000 + 1000);
  // Any operation sweeps expired pending tasks first. The expired task stays
  // live (no longer pending), so the new search reports task_active.
  const after = await s.facade.search({ query: "ttl follow-up" });
  assert.equal(after.error.code, "task_active");
  assert.ok(!s.names().includes(pendingTab), "the expired pending tab is released");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives TTL cleanup");
});

test("O05 a global cancel stops the whole operation and the remaining engines", async () => {
  const s = setupOrchestrator({
    pages: {
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
    },
    searchOverride: {
      duckduckgo: async () => ({ status: "cancelled" }),
    },
  });
  const foreignName = "foreign-cancel";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const out = await s.facade.search({ query: "cancel query" });
  assert.equal(out.status, "cancelled");
  assert.equal(out.engines[0].status, "cancelled");
  assert.equal(out.engines[1].status, "not_attempted");
  assert.equal(s.stats.google.searchCalls, 0, "the remaining engine is not attempted");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives cancellation");
});

test("C06-R1 a close while the first engine is running stops the remaining engines", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
    },
  });
  const foreignName = "foreign-close-mid-run";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const held = holdEvaluate(s, DDG_SLOT);
  const ref = captureTask(s);

  const searchPromise = s.facade.search({ query: "close mid run" });
  await waitUntil(() => ref.task !== null && held.hit, "the held DuckDuckGo evaluate");
  assert.ok(s.gotoLog.some((u) => u.includes("duckduckgo.com")), "the DDG navigation ran");

  const closeResult = await s.facade.close({ taskId: ref.task.id });
  assert.equal(closeResult.status, "ok", "the public close returns ok");
  const gotosAfterClose = s.gotoLog.length;

  held.release();
  const out = await searchPromise;
  assert.equal(out.status, "cancelled", "the in-flight search ends cancelled");
  assert.equal(out.error.code, "cancelled");
  assert.ok(!out.pending, "a late result creates no new pause");
  assert.equal(out.results, undefined, "a late result is not merged");
  assert.equal(s.gotoLog.length, gotosAfterClose, "no navigation starts after the close");
  assert.equal(s.stats.google.searchCalls, 0, "the remaining engine is not attempted");
  assert.equal(ref.task.sources.size, 0, "no late source is stored on the closed task");
  assert.equal(ref.task.status, "closed", "the registry entry is not restored");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives the mid-run close");
});

test("C06-R1 a close while a paused engine is resumed stops the remaining engines", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ challenge: true }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
    },
  });
  const foreignName = "foreign-close-resume";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const out = await s.facade.search({ query: "close during resume" });
  assert.equal(out.status, "needs_user_action");
  assert.equal(out.engines[0].status, "needs_user_action");

  // The manual action is done (page swap), the resume starts and its
  // evaluate is held; the public close returns while it is held.
  s.pages[DDG_SLOT] = ddgPage({ cards: [card("A", "https://example.org/a")] });
  const held = holdEvaluate(s, DDG_SLOT);
  const resumePromise = s.facade.resume({ taskId: out.taskId, operationId: out.operationId });
  await waitUntil(() => held.hit, "the held resume evaluate");

  const closeResult = await s.facade.close({ taskId: out.taskId });
  assert.equal(closeResult.status, "ok", "the public close returns ok");
  const gotosAfterClose = s.gotoLog.length;

  held.release();
  const resumed = await resumePromise;
  assert.equal(resumed.status, "cancelled", "the in-flight resume ends cancelled");
  assert.ok(!resumed.pending, "a late result creates no new pause");
  assert.equal(s.gotoLog.length, gotosAfterClose, "no navigation starts after the close");
  assert.equal(s.stats.google.searchCalls, 0, "the remaining engine is not attempted");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives the mid-resume close");
});

// ---------------------------------------------------------------------------
// C06-R1 round 2 — a late read/resume result after a successful close writes
// nothing: no pause, no snapshot, no cursor, no reactivation of the task.
// ---------------------------------------------------------------------------

test("C06-R1 a late challenge read creates no pause after a successful close", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
      [READ_SLOT]: readerPage({ url: "https://example.org/a", hasChallengeWidget: true, text: "" }),
    },
  });
  const foreignName = "foreign-close-late-read";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const ref = captureTask(s);
  const found = await s.facade.search({ query: "late read query" });
  assert.equal(found.status, "ok");
  const source = found.results.find((r) => r.urlStatus === "direct" && r.url === "https://example.org/a");
  assert.ok(source);

  // The read's request-log probe (after its DOM read) is held; the public
  // close returns ok and releases the read tab while it is pending, so the
  // challenge classification lands after the close.
  const held = holdRequestsAfterEvaluate(s, READ_SLOT);
  const readPromise = s.facade.read({ taskId: found.taskId, sourceId: source.sourceId });
  await waitUntil(() => held.hit, "the held read request-log probe");
  const closeResult = await s.facade.close({ taskId: found.taskId });
  assert.equal(closeResult.status, "ok", "the public close returns ok");

  held.release();
  const out = await readPromise;
  assert.equal(out.status, "cancelled", "a late read result is cancelled");
  assert.equal(out.error.code, "cancelled");
  assert.ok(!out.pending, "a late challenge result creates no new pause");
  assert.equal(out.text, undefined, "a late result returns no text");
  assert.equal(ref.task.status, "closed", "the closed task is not re-paused");
  assert.equal(ref.task.pending, null);
  assert.equal(ref.task.snapshots.size, 0, "a late result stores no snapshot");
  assert.equal(ref.task.cursors.size, 0, "a late result stores no cursor");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives the close");
});

test("C06-R1 a late article read stores no snapshot on a closed task", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
      [READ_SLOT]: readerPage({ url: "https://example.org/a" }),
    },
  });
  const foreignName = "foreign-close-late-article";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const ref = captureTask(s);
  const found = await s.facade.search({ query: "late article query" });
  assert.equal(found.status, "ok");
  const source = found.results.find((r) => r.urlStatus === "direct" && r.url === "https://example.org/a");
  assert.ok(source);

  const held = holdRequestsAfterEvaluate(s, READ_SLOT);
  const readPromise = s.facade.read({ taskId: found.taskId, sourceId: source.sourceId });
  await waitUntil(() => held.hit, "the held read request-log probe");
  const closeResult = await s.facade.close({ taskId: found.taskId });
  assert.equal(closeResult.status, "ok", "the public close returns ok");

  held.release();
  const out = await readPromise;
  assert.equal(out.status, "cancelled", "a late article read is cancelled");
  assert.ok(!out.pending, "a late article read creates no pause");
  assert.equal(out.text, undefined, "a late article read returns no text");
  assert.equal(ref.task.status, "closed", "the closed task stays closed");
  assert.equal(ref.task.snapshots.size, 0, "a late article read stores no snapshot");
  assert.equal(ref.task.cursors.size, 0, "a late article read stores no cursor");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives the close");
});

test("C06-R1 a late reader resume does not reactivate a closed task", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
      [READ_SLOT]: readerPage({ url: "https://example.org/a", hasChallengeWidget: true, text: "" }),
    },
  });
  const foreignName = "foreign-close-late-resume";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const ref = captureTask(s);
  const found = await s.facade.search({ query: "late resume query" });
  assert.equal(found.status, "ok");
  const source = found.results.find((r) => r.urlStatus === "direct" && r.url === "https://example.org/a");
  assert.ok(source);

  const paused = await s.facade.read({ taskId: found.taskId, sourceId: source.sourceId });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(ref.task.status, "pending");

  // The manual action is done (page swap); the resume's request-log probe
  // (after its DOM read) is held and the public close returns ok while it
  // is held, so the article classification lands after the close.
  s.pages[READ_SLOT] = readerPage({ url: "https://example.org/a" });
  const held = holdRequestsAfterEvaluate(s, READ_SLOT);
  const resumePromise = s.facade.resume({ taskId: found.taskId, operationId: paused.operationId });
  await waitUntil(() => held.hit, "the held resume request-log probe");
  const closeResult = await s.facade.close({ taskId: found.taskId });
  assert.equal(closeResult.status, "ok", "the public close returns ok");

  held.release();
  const out = await resumePromise;
  assert.equal(out.status, "cancelled", "a late resume result is cancelled");
  assert.equal(out.error.code, "cancelled");
  assert.ok(!out.pending, "a late resume result creates no new pause");
  assert.equal(out.text, undefined, "a late resume result returns no text");
  assert.equal(ref.task.status, "closed", "the closed task is not reactivated");
  assert.equal(ref.task.pending, null);
  assert.equal(ref.task.snapshots.size, 0, "a late resume stores no snapshot");
  assert.equal(ref.task.cursors.size, 0, "a late resume stores no cursor");
  assert.ok(s.names().includes(foreignName), "the foreign tab survives the close");
});

test("C06-R1 a budget expiry after close does not reactivate a closed task", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
      [READ_SLOT]: readerPage({ url: "https://example.org/a", hasChallengeWidget: true, text: "" }),
    },
  });
  const foreignName = "foreign-close-budget-race";
  s.addForeignTab(foreignName, "https://example.org/foreign");
  const ref = captureTask(s);
  const found = await s.facade.search({ query: "budget race query" });
  assert.equal(found.status, "ok");
  const source = found.results.find(
    (r) => r.urlStatus === "direct" && r.url === "https://example.org/a",
  );
  assert.ok(source);

  const paused = await s.facade.read({ taskId: found.taskId, sourceId: source.sourceId });
  assert.equal(paused.status, "needs_user_action");

  // Resume starts (manual action done), its request-log probe is held,
  // close returns ok, and the controlled clock moves past the task active
  // budget before the probe is released (the review's race: budget expiry
  // after a successful close).
  s.pages[READ_SLOT] = readerPage({ url: "https://example.org/a" });
  const held = holdRequestsAfterEvaluate(s, READ_SLOT);
  const resumePromise = s.facade.resume({ taskId: found.taskId, operationId: paused.operationId });
  await waitUntil(() => held.hit, "the held resume request-log probe");
  const closeResult = await s.facade.close({ taskId: found.taskId });
  assert.equal(closeResult.status, "ok");
  s.clock.advance(190 * 1000); // past activeTaskSeconds (180) + reserve
  held.release();
  const out = await resumePromise;
  assert.equal(out.status, "cancelled", "cancellation wins over the expired budget");
  assert.equal(out.error.code, "cancelled");
  assert.equal(out.text, undefined);
  assert.equal(ref.task.status, "closed", "a late budget expiry does not reactivate the task");
  assert.equal(ref.task.pending, null);
  assert.equal(ref.task.snapshots.size, 0);
  assert.equal(ref.task.cursors.size, 0);
  assert.ok(s.names().includes(foreignName), "the foreign tab survives the late budget expiry");
  // The closed task does not block a new search: the slot is free.
  const next = await s.facade.search({ query: "next task query" });
  assert.equal(next.status, "ok");
  assert.notEqual(next.taskId, found.taskId, "a new task is created");
  const nextClose = await s.facade.close({ taskId: next.taskId });
  assert.equal(nextClose.status, "ok");
});

// ---------------------------------------------------------------------------
// O07 — JSON volume is bounded; raw DOM and internal stacks never enter a
// normal result.
// ---------------------------------------------------------------------------

function longUrl(index) {
  const base = "https://example.org/p/";
  const suffix = `r${index}`;
  const fill = 2048 - base.length - suffix.length;
  return `${base}${"a".repeat(fill)}${suffix}`;
}

test("O07 a worst-case search envelope stays under the JSON bound and fields are bounded", async () => {
  const longTitle = "t".repeat(1000);
  const longSnippet = "s".repeat(3000);
  const ddgCards = Array.from({ length: 10 }, (_, i) => card(longTitle, longUrl(i), longSnippet));
  const googleCards = Array.from({ length: 10 }, (_, i) => card(longTitle, longUrl(100 + i), longSnippet));
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: ddgCards }),
      [GOOGLE_SLOT]: googlePage({ cards: googleCards }),
    },
  });
  const query = "q".repeat(2000);
  const out = await s.facade.search({ query, limitPerEngine: 10 });
  assert.equal(out.status, "ok");
  assert.equal(out.results.length, 20);
  const json = JSON.stringify(out);
  assert.ok(
    json.length <= LIMITS.searchResponseMaxChars,
    `envelope ${json.length} > ${LIMITS.searchResponseMaxChars}`,
  );
  for (const result of out.results) {
    assert.ok(Array.from(result.title).length <= LIMITS.titleMaxChars);
    assert.ok(Array.from(result.url).length <= LIMITS.urlMaxChars);
    if (result.snippet !== undefined) {
      assert.ok(Array.from(result.snippet).length <= LIMITS.snippetMaxChars);
    }
  }
  assert.equal(Array.from(out.results[0].title).length, LIMITS.titleMaxChars);
  assert.equal(Array.from(out.results[0].snippet).length, LIMITS.snippetMaxChars);
});

test("O07 internal stacks and raw DOM never enter a normal result", async () => {
  const stackError = new Error(
    "boom at Object.search (file:///x/adapter.js:1:1)\n" +
      "    at async execute (file:///x/adapter.js:2:2)\n" +
      "    at async search (file:///x/facade.js:3:3)",
  );
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [] }),
    },
    pageErrors: { [GOOGLE_SLOT]: stackError },
  });
  const out = await s.facade.search({ query: "stack query" });
  // DuckDuckGo succeeded, Google died inside evaluate: honest partial.
  assert.equal(out.status, "partial");
  assert.equal(out.engines.find((e) => e.engine === "duckduckgo").status, "ok");
  assert.equal(out.engines.find((e) => e.engine === "google").status, "navigation_error");
  assert.ok(out.results.length === 1);
  const json = JSON.stringify(out);
  assert.ok(!json.includes("file:///x/adapter.js"), "no internal stack frames");
  assert.ok(!json.includes("at async"), "no stack trace syntax");
  assert.ok(!json.includes("childNodes"), "no raw DOM structure");
  assert.ok(!json.includes("querySelector"), "no raw DOM structure");
  assert.ok(!json.includes("innerHTML"), "no raw DOM structure");
  for (const engine of out.engines) {
    if (engine.error) {
      assert.ok(Array.from(engine.error.message).length <= LIMITS.errorMessageMaxChars);
      assert.ok(Array.from(engine.error.code).length <= LIMITS.errorCodeMaxChars);
    }
  }
});

test("C06-R2 a goto exception does not leak stack lines or internal paths", async () => {
  // Direct checks of the shared sanitizer: a first line carrying runtime
  // diagnostics (stack frames, file:// URIs, Windows paths, POSIX paths
  // with spaces, node: module paths) is replaced wholesale with the
  // controlled description "runtime error"; a safe first line and controlled
  // phrases pass through unchanged (C06-R2 round 2: partial stripping of a
  // spaced path leaked its tail, so detection now replaces the message).
  assert.equal(
    sanitizeDiagnosticText(
      "navigation failed\n" +
        "    at async navigate (file:///fixture/adapter.js:8:1)\n" +
        "    at async read (file:///fixture/facade.js:9:1)",
    ),
    "navigation failed",
  );
  assert.equal(
    sanitizeDiagnosticText(
      "boom at Object.run (file:///x/y.js:1:2)\n    at async z (C:\\proj\\src\\a.js:3:4)",
    ),
    "runtime error",
  );
  // The round-2 review's exact single-line shapes.
  assert.equal(
    sanitizeDiagnosticText("Runtime error in /tmp/Private Project/reader.js:8:1"),
    "runtime error",
  );
  assert.equal(
    sanitizeDiagnosticText("Error loading node:internal/modules/esm/loader:42:4"),
    "runtime error",
  );
  // The round-3 review's exact shape: a network URL must not mask the
  // internal path that follows it.
  assert.equal(
    sanitizeDiagnosticText(
      "Network request https://example.org/fixture failed in /tmp/Private Project/reader.js:8:1",
    ),
    "runtime error",
  );
  // The round-4 review's exact shapes: a relative one-slash path and a
  // Windows path glued to a preceding word are not recognized by the
  // sanitizer — the boundary rule (exceptionText) is what replaces them
  // with a controlled diagnostic before any public envelope.
  assert.equal(
    exceptionText(new Error("Runtime exception in src/reader.js:8:1"), "navigation failed"),
    "navigation failed",
  );
  assert.equal(
    exceptionText(
      new Error("Runtime exception in C:\\Private Project\\reader.js:8:1"),
      "navigation failed",
    ),
    "navigation failed",
  );
  // The round-5 review's exact shape: a browser exception that already
  // carries a library code — trust is by origin, not by code match.
  assert.equal(
    exceptionText(
      Object.assign(new Error("Runtime exception in src/reader.js:8:1"), { code: "runtime_error" }),
      "navigation failed",
    ),
    "navigation failed",
  );
  // Only errors the library itself created (private origin marker,
  // controlled message) pass their text through the boundary.
  const controlled = makeError(
    "navigation_blocked",
    "redirect destination http://127.0.0.1:1 was blocked before delivery",
  );
  assert.equal(
    exceptionText(controlled, "navigation failed"),
    "redirect destination http://127.0.0.1:1 was blocked before delivery",
  );
  assert.equal(sanitizeDiagnosticText("the page has no main content text"), "the page has no main content text");
  assert.equal(sanitizeDiagnosticText("url rejected: scheme file: is not allowed"), "url rejected: scheme file: is not allowed");

  // End to end: reads whose navigation throws runtime exceptions; only a
  // controlled public description reaches the envelope.
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ cards: [card("G", "https://example.org/g")] }),
      [READ_SLOT]: readerPage({ url: "https://example.org/a" }),
    },
  });
  const found = await s.facade.search({ query: "goto error query" });
  assert.equal(found.status, "ok");
  const sources = found.results.filter((r) => r.urlStatus === "direct");
  assert.equal(sources.length, 2);

  const cases = [
    [
      new Error(
        "navigation failed\n" +
          "    at async navigate (file:///fixture/adapter.js:8:1)\n" +
          "    at async read (file:///fixture/facade.js:9:1)",
      ),
      ["at async", "file://", "fixture", "adapter.js"],
    ],
    [
      new Error("Runtime error in /tmp/Private Project/reader.js:8:1"),
      ["/tmp", "Private Project", "Project/reader.js", "reader.js:8:1"],
    ],
    [
      new Error("Error loading node:internal/modules/esm/loader:42:4"),
      ["node:internal", "esm/loader"],
    ],
    [
      new Error("Network request https://example.org/fixture failed in /tmp/Private Project/reader.js:8:1"),
      ["/tmp", "Private Project", "Project/reader.js", "reader.js:8:1"],
    ],
    // The round-4 review's exact shapes: a relative one-slash path and a
    // Windows path with a space glued to a preceding word.
    [
      new Error("Runtime exception in src/reader.js:8:1"),
      ["src/reader.js", "reader.js:8:1"],
    ],
    [
      new Error("Runtime exception in C:\\Private Project\\reader.js:8:1"),
      ["Private Project", "reader.js:8:1"],
    ],
    // The round-5 review's exact shape: the thrown browser exception already
    // carries the library code runtime_error.
    [
      Object.assign(new Error("Runtime exception in src/reader.js:8:1"), { code: "runtime_error" }),
      ["src/reader.js", "reader.js:8:1"],
    ],
  ];
  // The per-task source-open budget (LIMITS.sourceOpenAttemptsPerTask) is
  // exhausted by the first six failed reads; a second search opens a fresh
  // task with a fresh budget for the remaining cases.
  let taskId = found.taskId;
  let source = sources[0];
  for (let i = 0; i < cases.length; i++) {
    const [cause, banned] = cases[i];
    if (i === LIMITS.sourceOpenAttemptsPerTask) {
      // The facade allows one active task at a time; close the first one
      // (its failed reads released nothing that close could not release).
      const closed = await s.facade.close({ taskId });
      assert.equal(closed.status, "ok");
      const found2 = await s.facade.search({ query: "goto error query 2" });
      assert.equal(found2.status, "ok");
      taskId = found2.taskId;
      source = found2.results.filter((r) => r.urlStatus === "direct")[0];
    }
    s.state.gotoError = cause;
    const read = await s.facade.read({ taskId, sourceId: source.sourceId });
    assert.equal(read.status, "failed");
    assert.ok(read.error, "the failure carries an error");
    assert.equal(read.error.code, "runtime_error");
    assert.equal(read.requestedUrl, source.url, "provenance (requestedUrl) is preserved");
    assert.ok(Array.from(read.error.message).length > 0, "a safe diagnostic remains");
    assert.ok(Array.from(read.error.message).length <= LIMITS.errorMessageMaxChars);
    const json = JSON.stringify(read);
    for (const token of banned) {
      assert.ok(!json.includes(token), `no ${token} in the public envelope`);
    }
    s.state.gotoError = null;
  }
});

// ---------------------------------------------------------------------------
// O06 (installer level) — re-loading the bootstrap does not create a second
// registry and does not lose a pending task/tab. The fresh-Eval and
// live-search parts of O06 run in OMP (testing/live-orchestration.js).
// ---------------------------------------------------------------------------

test("O06 re-install reuses the facade and a pending task survives the reload", async () => {
  const s = setupOrchestrator({
    pages: {
      [DDG_SLOT]: ddgPage({ cards: [card("A", "https://example.org/a")] }),
      [GOOGLE_SLOT]: googlePage({ challenge: true }),
    },
  });
  const scope = { __ompBrowserSearch: s.facade };

  // The pending state is created BEFORE the reload: a search pauses on the
  // Google challenge with DDG data already collected.
  const out = await s.facade.search({ query: "reload query" });
  assert.equal(out.status, "needs_user_action");
  const pausedTab = s.names().find((n) => n.includes(GOOGLE_SLOT));
  assert.ok(pausedTab);

  const logs = [];
  const log = (text) => logs.push(text);
  const reloaded = installBrowserSearchFacade({ globalScope: scope, log });
  assert.equal(reloaded.reused, true);
  assert.equal(reloaded.facade, s.facade, "no second facade/registry is created");
  const printed = JSON.parse(logs[logs.length - 1]);
  assert.equal(printed.ok, true);
  assert.equal(printed.reused, true);
  assert.equal(printed.lib, LIB_VERSION);

  // The task pending before the reload is still resumable through the
  // "reloaded" facade: the pending tab and operation are intact.
  s.pages[GOOGLE_SLOT] = googlePage({ cards: [card("G", "https://example.org/g")] });
  const resumed = await reloaded.facade.resume({ taskId: out.taskId, operationId: out.operationId });
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.operationId, out.operationId);
  assert.ok(s.verifyLog.includes(pausedTab), "the pending tab is still owned and verified");
});

test("O06 a version mismatch keeps the existing facade and is reported, not silent", async () => {
  const scope = {
    __ompBrowserSearch: { libVersion: "99.9", capabilities: ["core"], search: () => {} },
  };
  const logs = [];
  const result = installBrowserSearchFacade({ globalScope: scope, log: (t) => logs.push(t) });
  assert.equal(result.reused, false);
  assert.equal(result.mismatch, true);
  assert.equal(scope.__ompBrowserSearch.libVersion, "99.9", "the existing facade is kept");
  const printed = JSON.parse(logs[0]);
  assert.equal(printed.ok, false);
  assert.equal(printed.reason, "version_mismatch");
  assert.equal(printed.existingLib, "99.9");
  assert.equal(printed.bootstrapLib, LIB_VERSION);
});
