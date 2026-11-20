import test from "node:test";
import assert from "node:assert/strict";
import {
  createGoogleAdapter,
  googleSearchUrl,
  classifyGoogleDocument,
  extractGoogleDocument,
  findRejectAllLabel,
  isExpectedConsentPage,
  isBoundSearchPage,
  clickConsentReject,
} from "../src/google.js";
import { resolveGoogleHref } from "../src/google-url.js";
import { createDuckDuckGoAdapter } from "../src/duckduckgo.js";
import { createFacade } from "../src/facade.js";
import { createBrowserAdapter } from "../src/browser.js";
import { createFakeBrowser } from "../testing/fake-browser.js";
import { createTask } from "../src/state.js";
import { LIMITS } from "../src/version.js";

const query = "'\");globalThis.__c04_injected = true;// Я 😀 & ? #";
const cards = [
  { title: "One", href: "/goto?url=fixture-token-1", snippet: "First only" },
  { title: "Two", href: "https://example.org/one?q=1#part", snippet: "" },
  { title: "Three", href: "/url?q=https%3A%2F%2Fexample.net%2Ftwo", snippet: "Third only" },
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
      tab.evaluate = async (fn, ...args) => {
        if (fn.name === "clickConsentReject") {
          return overrides.click ? overrides.click() : { found: 0, clicked: false, reason: "not_found" };
        }
        if (fn.name !== "extractGoogleDocument") {
          return generic(fn, ...args);
        }
        const base = { href: await tab.url(), timeOrigin: 1, readyState: "complete", cards: [], hasRso: false };
        return { ...base, ...(overrides.evaluate ? overrides.evaluate() : page) };
      };
    }
    return opened;
  };
  const facade = createFacade({
    browser, browserAdapter: base,
    configSource: () => '{"engineMode":"google"}',
    engines: [createGoogleAdapter()],
  });
  return { browser, facade, base };
}

test("G00/G05 adapter preserves query data, limits, snippet boundaries, urlStatus and provenance", async () => {
  const { browser, facade } = setup({ cards, hasRso: true });
  const result = await facade.search({ query, limitPerEngine: 2 });
  assert.equal(new URL(googleSearchUrl(query)).searchParams.get("q"), query);
  assert.equal(globalThis.__c04_injected, undefined);
  assert.equal(result.status, "ok");
  assert.equal(result.results.length, 2);
  assert.equal(result.engines[0].extractedCount, 3);
  assert.equal(result.engines[0].returnedCount, 2);
  assert.equal(result.results[0].snippet, "First only");
  assert.equal(result.results[1].snippet, undefined);
  // Unresolved /goto token: never fills url, stays bounded diagnostics.
  assert.equal(result.results[0].url, null);
  assert.equal(result.results[0].urlStatus, "unresolved");
  assert.ok(Array.from(result.results[0].diagnosticHref).length <= 500);
  assert.equal(result.results[1].url, "https://example.org/one?q=1#part");
  assert.equal(result.results[1].urlStatus, "direct");
  assert.match(result.results[0].sourceId, /^s_[0-9a-f]{16}$/);
  assert.deepEqual(result.results.map((r) => r.occurrences), [
    [{ engine: "google", rank: 1 }], [{ engine: "google", rank: 2 }],
  ]);
  // One search navigation only: results are never visited by the search.
  assert.equal(browser.calls.goto, 1);
  assert.equal((await browser.tabs()).length, 0);
  await facade.close({ taskId: result.taskId });
});

test("G02 decoder classifies known/unknown wrappers, encoded, malformed, forbidden schemes and cycles honestly", () => {
  for (const href of [
    "/goto?url=fixture-token",
    "/goto?url=",
    "/goto?url=a&url=b",
    "/url?q=not-a-url",
    "/url?q=javascript:alert(1)",
    "/url?q=https%3A%2F%2F127.0.0.1%2F",
    "/url?q=https%3A%2F%2Fwww.google.com%2Furl%3Fq%3Dhttps%253A%252F%252Fexample.org%252F",
    "/url?q=a&url=q",
    "/maps/place/fixture",
    "javascript:alert(1)",
    "data:text/html,fixture",
    "file:///tmp/fixture",
    "http://127.0.0.1/",
    "https://user:pass@example.org/",
    `https://example.org/${"x".repeat(2100)}`,
    "",
    42,
    // C04-R4: internal Google hosts beyond the two confirmed wrapper hosts —
    // subdomains and the trailing-dot FQDN form — are never published as
    // direct article URLs, and decoding happens only on the confirmed hosts.
    "https://consent.google.com/goto?url=fixture",
    "https://www.google.com./goto?url=fixture",
    "https://accounts.google.com/o/oauth2",
    "https://consent.google.com/url?q=https%3A%2F%2Fexample.org%2Fx",
    "https://www.google.com/url?q=https%3A%2F%2Fwww.google.com.%2F",
    "http://www.google.com/url?q=https%3A%2F%2Fexample.org%2Fx",
    "https://user:pass@consent.google.com/x",
  ]) {
    const result = resolveGoogleHref(href);
    assert.equal(result.url, null, String(href));
    assert.equal(result.urlStatus, "unresolved", String(href));
    assert.ok(Array.from(result.diagnosticHref).length <= 500, String(href));
  }
  // A lookalike external host is not an internal Google host.
  assert.deepEqual(resolveGoogleHref("https://google.com.evil.org/"),
    { url: "https://google.com.evil.org/", urlStatus: "direct" });
  // The trailing-dot form of a confirmed host still resolves the wrapper.
  assert.deepEqual(resolveGoogleHref("https://www.google.com./url?q=https%3A%2F%2Fexample.net%2Fdot"),
    { url: "https://example.net/dot", urlStatus: "decoded" });
  assert.deepEqual(resolveGoogleHref("https://example.org/one?q=1#part"),
    { url: "https://example.org/one?q=1#part", urlStatus: "direct" });
  assert.deepEqual(resolveGoogleHref("//example.org/x"),
    { url: "https://example.org/x", urlStatus: "direct" });
  assert.deepEqual(resolveGoogleHref("/url?q=https%3A%2F%2Fexample.net%2Ftwo%3Fx%3D1%23f"),
    { url: "https://example.net/two?x=1#f", urlStatus: "decoded" });
});

test("G03 unresolved href never becomes the article URL and direct is not declared visited", async () => {
  const { browser, facade } = setup({ cards, hasRso: true });
  const result = await facade.search({ query: "fixture" });
  const byStatus = Object.fromEntries(result.results.map((r) => [r.urlStatus, r]));
  assert.equal(byStatus.unresolved.url, null);
  assert.equal(byStatus.unresolved.diagnosticHref, "/goto?url=fixture-token-1");
  // No navigation_confirmed exists at search time; search performs exactly
  // one navigation (the engine page) and never opens a result source.
  assert.ok(!result.results.some((r) => r.urlStatus === "navigation_confirmed"));
  assert.equal(browser.calls.goto, 1);
  await facade.close({ taskId: result.taskId });
});

const boundHref = "https://www.google.com/search?q=fixture";

test("G04 empty, challenge, changed DOM and consent classify to different outcomes", () => {
  // Empty requires the positive documented marker (verified by the extractor
  // inside a visible dedicated empty-state block — never the title, hidden
  // text, or result cards), zero rows of any shape, and the search page of
  // the original query (C04-R2).
  assert.equal(classifyGoogleDocument({ cards: [], hasEmptyMarker: true, rowsTotal: 0, href: boundHref }, 5, "fixture").status, "empty");
  assert.equal(classifyGoogleDocument({ cards: [], hasEmptyMarker: true, href: boundHref }, 5, "fixture").status, "empty");
  // C04-R2 combined: the marker phrase plus unrecognized rows is changed
  // markup, never an empty result set.
  assert.equal(classifyGoogleDocument({ cards: [], hasEmptyMarker: true, hasRso: true, rowsTotal: 1, href: boundHref }, 5, "fixture").status, "markup_changed");
  assert.equal(classifyGoogleDocument({ cards: [], hasEmptyMarker: true, hasRso: true, rowsTotal: 0, divCardsTotal: 1, href: boundHref }, 5, "fixture").status, "markup_changed");
  // C04-R2: the marker on a page that is not the bound search page is not empty.
  assert.equal(classifyGoogleDocument({ cards: [], hasEmptyMarker: true, rowsTotal: 0,
    href: "https://www.google.com/fixture/empty" }, 5, "fixture").status, "markup_changed");
  // A bare empty container or a missing container is markup_changed.
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, rowsTotal: 0, href: boundHref }, 5, "fixture").status, "markup_changed");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: false, href: boundHref }, 5, "fixture").status, "markup_changed");
  const changedRows = classifyGoogleDocument({ cards: [], hasRso: true, rowsTotal: 2, href: boundHref }, 5, "fixture");
  assert.match(changedRows.error?.message ?? "", /rows exist but none matched/);
  const oneChangedRow = classifyGoogleDocument({ cards: [], hasRso: true, rowsTotal: 1, href: boundHref }, 5, "fixture");
  assert.match(oneChangedRow.error?.message ?? "", /rows exist but none matched/);
  // Recognized cards win over the marker text (a result quoting the phrase).
  assert.equal(classifyGoogleDocument({ cards, hasEmptyMarker: true, href: boundHref }, 2, "fixture").status, "ok");
  // C04-R1: cards on a page that is not the bound search page are never a
  // terminal search result.
  const unboundCards = classifyGoogleDocument({ cards, href: "https://www.google.com/fixture/organic" }, 2, "fixture");
  assert.equal(unboundCards.status, "markup_changed");
  assert.match(unboundCards.error?.message ?? "", /not the search page of the original query/);
  // The apex host of the bound search page is accepted; extra parameters
  // (e.g. &sei=<token>, observed live) do not break the binding.
  assert.equal(classifyGoogleDocument({ cards, href: "https://google.com/search?q=fixture&sei=fixture-token" }, 2, "fixture").status, "ok");
  assert.equal(classifyGoogleDocument({ cards, hasRso: true, href: boundHref }, 2, "fixture").extractedCount, 3);
  const sorry = classifyGoogleDocument({ cards: [], hasRso: true, onSorryPath: true, href: boundHref }, 5, "fixture");
  assert.equal(sorry.status, "needs_user_action");
  assert.equal(sorry.pending.reason, "google_sorry_challenge");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, hasChallengeWidget: true, href: boundHref }, 5, "fixture").pending.reason,
    "explicit_challenge_widget");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, hasUnusualTraffic: true, href: boundHref }, 5, "fixture").status,
    "needs_user_action");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, hasConsentWidget: true, href: boundHref }, 5, "fixture").pending.reason,
    "explicit_consent_widget");
  // A challenge always wins over a consent on the same page.
  assert.equal(classifyGoogleDocument({ hasChallengeWidget: true, hasConsentWidget: true, href: boundHref }, 5, "fixture").pending.reason,
    "explicit_challenge_widget");
  // The consent page itself is never classified as a SERP, and the
  // consent-dedicated host is a consent screen on ANY of its pages — with
  // or without rendered result rows (C04-R1): results found there are not
  // a terminal search outcome.
  assert.equal(classifyGoogleDocument({ cards: [], hasConsentWidget: true, href: boundHref }, 5, "fixture").results.length, 0);
  assert.equal(classifyGoogleDocument({ cards, consentOrigin: true,
    href: "https://consent.google.com/fixture/consent" }, 3, "fixture").status, "needs_user_action");
  assert.equal(classifyGoogleDocument({ cards, consentOrigin: true,
    href: "https://consent.google.com/fixture/consent" }, 3, "fixture").pending.reason, "explicit_consent_widget");
  assert.equal(classifyGoogleDocument({ cards: [], consentOrigin: true, href: "https://consent.google.com/x" }, 3, "fixture").pending.reason,
    "explicit_consent_widget");
});

test("G04 a stage budget shorter than the wait window ends in timeout with cleanup, DDG-compatible", async () => {
  // The same loop skeleton as DDG: when the stage deadline lands inside the
  // 10 s wait window, the bounded wait ends with timeout, not a guess.
  for (const [page, id] of [
    [{ hasRso: true, cards: [] }, "t_0000000000000307"],
    [{ hasRso: false, cards: [] }, "t_0000000000000308"],
  ]) {
    const { browser, base } = setup(page);
    const task = createTask({ id, config: { engineMode: "google" }, limits: LIMITS, createdAtMs: Date.now() });
    const start = Date.now();
    const result = await createGoogleAdapter().search({
      task, browser, browserAdapter: base, query: "fixture", limit: 3,
      remainingMs: 2500, deadlineAtMs: start + 2500,
    });
    assert.equal(result.status, "timeout");
    assert.ok(Date.now() - start < 4000, "bounded wait exceeded");
    assert.equal(task.browser.tabs.size, 0, "owned tab was not cleaned up");
  }
  // The empty/changed-DOM distinction itself is positive, not time-based.
  assert.equal(classifyGoogleDocument({ hasEmptyMarker: true, cards: [], rowsTotal: 0, href: boundHref }, 5, "fixture").status, "empty");
  assert.equal(classifyGoogleDocument({ hasRso: true, cards: [], rowsTotal: 0, href: boundHref }, 5, "fixture").status, "markup_changed");
  assert.equal(classifyGoogleDocument({ hasRso: false, cards: [], href: boundHref }, 5, "fixture").status, "markup_changed");
});

// CONTRACT_05 review (round 2), the reviewer's controlled-time repro pinned
// as a regression: with a budget shorter than the 10 s wait window, the wait
// deadline IS the operation deadline. An evaluate that returns exactly on
// that boundary must not publish its classification — the stage budget is
// spent, the outcome is timeout. Deterministic: setTimeout never fires early,
// so the evaluate resolves at or after the deadline on every path.
test("G04 evaluate returning exactly at the operation deadline ends in timeout, not a published classification (round-2 review)", async () => {
  const budget = 1200;
  const deadline = Date.now() + budget;
  const { browser, base } = setup({}, {});
  // Delay the FIRST page read so it returns exactly at the operation
  // deadline (the wait deadline is the same moment: budget < 10 s window).
  const innerOpen = base.openTab;
  let firstRead = true;
  base.openTab = async (task, options) => {
    const opened = await innerOpen(task, options);
    if (opened.ok) {
      const tab = browser.tab(opened.record.name);
      const inner = tab.evaluate;
      tab.evaluate = async (fn, ...args) => {
        if (fn.name === "extractGoogleDocument" && firstRead) {
          firstRead = false;
          await new Promise((resolve) =>
            setTimeout(resolve, Math.max(0, deadline - Date.now())),
          );
        }
        return inner(fn, ...args);
      };
    }
    return opened;
  };
  const task = createTask({ id: "t_0000000000000309", config: { engineMode: "google" }, limits: LIMITS, createdAtMs: Date.now() });
  const result = await createGoogleAdapter().search({
    task, browser, browserAdapter: base, query: "fixture", limit: 3,
    remainingMs: budget, deadlineAtMs: deadline,
  });
  assert.equal(result.status, "timeout", "a classification produced on the boundary is not published");
  assert.equal(task.browser.tabs.size, 0, "owned tab was cleaned up");
});

test("G01 consent: unambiguous reject-all clicked once, then SERP; accept-only pauses without any click", async () => {
  let consentVisible = true;
  let clickCount = 0;
  const consentPage = () => (consentVisible
    ? { hasConsentWidget: true, buttonTexts: ["Reject all", "Accept all"], hasRso: true, cards: [] }
    : { hasRso: true, cards });
  const { browser, facade } = setup({}, {
    evaluate: () => consentPage(),
    click: () => {
      clickCount += 1;
      const dismissed = consentVisible;
      consentVisible = false;
      return { found: dismissed ? 1 : 0, clicked: dismissed, reason: dismissed ? "ok" : "not_found" };
    },
  });
  const first = await facade.search({ query: "fixture", limitPerEngine: 3 });
  assert.equal(first.status, "ok");
  assert.equal(clickCount, 1, "reject-all must be clicked exactly once");
  assert.equal(first.results.length, 3);
  assert.equal(browser.calls.goto, 1, "consent flow must not add a navigation");
  await facade.close({ taskId: first.taskId });

  const second = setup({}, {
    evaluate: () => ({ hasConsentWidget: true, buttonTexts: ["Accept all"], hasRso: true, cards: [] }),
    click: () => { throw new Error("click must not be attempted without reject-all"); },
  });
  const paused = await second.facade.search({ query: "fixture" });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(paused.pending.phase, "search");
  assert.equal(paused.pending.reason, "explicit_consent_widget");
  assert.equal((await second.browser.tabs()).length, 1, "pause retains exactly one owned tab");
  // Deterministic simulation of an unchanged page: resume stays paused,
  // re-reads the same document, adds no navigation.
  const again = await second.facade.resume({ taskId: paused.taskId, operationId: paused.operationId });
  assert.equal(again.status, "needs_user_action");
  assert.deepEqual(again.pending, paused.pending);
  assert.equal(second.browser.calls.goto, 1);
  assert.equal((await second.browser.tabs()).length, 1, "re-pause keeps the tab for the user");
  await second.facade.close({ taskId: paused.taskId });
  assert.equal((await second.browser.tabs()).length, 0);
});

test("G01 reject-all recognition is exact and unique; anything ambiguous is not clicked", () => {
  assert.equal(findRejectAllLabel(["Reject all", "Accept all"]), "Reject all");
  assert.equal(findRejectAllLabel(["Alle ablehnen", "Alle akzeptieren", "Weitere Optionen"]), "Alle ablehnen");
  assert.equal(findRejectAllLabel([" Accept all "]), null);
  assert.equal(findRejectAllLabel(["Reject all", "Reject all"]), null, "two matches are ambiguous");
  // C04-R1: two DIFFERENT recognized labels are also ambiguous — exactly one
  // recognized target across the whole set is required.
  assert.equal(findRejectAllLabel(["Alle ablehnen", "Reject all"]), null,
    "two different recognized labels are ambiguous");
  assert.equal(findRejectAllLabel(["Reject all now"]), null, "partial text is not exact");
  assert.equal(findRejectAllLabel([]), null);
  assert.equal(findRejectAllLabel(undefined), null);
});

test("G05 challenge pause keeps the tab, resume re-classifies the same document without a new navigation", async () => {
  const { browser, facade } = setup({
    cards: [], hasRso: true, hasChallengeWidget: true, onSorryPath: true, hasUnusualTraffic: true,
  });
  const first = await facade.search({ query: "fixture" });
  assert.equal(first.status, "needs_user_action");
  assert.equal(first.pending.reason, "google_sorry_challenge");
  assert.equal((await browser.tabs()).length, 1);
  const again = await facade.resume({ taskId: first.taskId, operationId: first.operationId });
  assert.equal(again.status, "needs_user_action");
  assert.equal(again.pending.reason, "google_sorry_challenge");
  assert.equal(browser.calls.goto, 1, "resume must not re-submit the search");
  assert.equal((await browser.tabs()).length, 1, "re-pause keeps the tab for the user");
  await facade.close({ taskId: first.taskId });
  assert.equal((await browser.tabs()).length, 0);
});

test("G05 both mode keeps the fixed DDG->Google order, merges provenance and shares the lifecycle", async () => {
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
      tab.evaluate = async (fn, ...args) => {
        if (fn.name === "extractDdgDocument") {
          return { href: await tab.url(), timeOrigin: 1, readyState: "complete", cards: [
            { title: "DDG shared", href: "https://example.org/shared", snippet: "from ddg" },
            { title: "DDG only", href: "https://example.org/ddg", snippet: "" },
          ], empty: false };
        }
        if (fn.name === "extractGoogleDocument") {
          return { href: await tab.url(), timeOrigin: 1, readyState: "complete", hasRso: true, cards: [
            { title: "Google shared", href: "https://example.org/shared", snippet: "from google" },
            { title: "Google only", href: "/goto?url=fixture-both-token", snippet: "" },
          ] };
        }
        return generic(fn, ...args);
      };
    }
    return opened;
  };
  const facade = createFacade({
    browser, browserAdapter: base,
    configSource: () => '{"engineMode":"both"}',
    engines: [createDuckDuckGoAdapter(), createGoogleAdapter()],
  });
  const result = await facade.search({ query: "fixture both", limitPerEngine: 5 });
  assert.equal(result.status, "ok");
  assert.deepEqual(result.engines.map((e) => e.engine), ["duckduckgo", "google"]);
  assert.equal(result.results.length, 3, "shared URL merges into one source");
  const shared = result.results.find((r) => r.url === "https://example.org/shared");
  assert.deepEqual(shared.occurrences, [
    { engine: "duckduckgo", rank: 1 }, { engine: "google", rank: 1 },
  ]);
  assert.equal(shared.title, "DDG shared", "first engine wins the title");
  const googleOnly = result.results.find((r) => r.title === "Google only");
  assert.equal(googleOnly.url, null);
  assert.equal(googleOnly.urlStatus, "unresolved");
  assert.deepEqual(googleOnly.occurrences, [{ engine: "google", rank: 2 }]);
  assert.equal(calls.goto, 2, "one navigation per engine");
  assert.equal((await browser.tabs()).length, 0);
  await facade.close({ taskId: result.taskId });
});

test("C04-R1 a consent persisting after the click pauses and resume never re-clicks", async () => {
  let clickCount = 0;
  const { browser, facade } = setup({}, {
    // The click reports success, but the consent DOM stays — the adapter
    // must pause, and resume must only re-read state.
    evaluate: () => ({ hasConsentWidget: true, buttonTexts: ["Reject all", "Accept all"], hasRso: true, cards: [] }),
    click: () => {
      clickCount += 1;
      return { found: 1, clicked: true, reason: "ok" };
    },
  });
  const first = await facade.search({ query: "fixture", limitPerEngine: 3 });
  assert.equal(first.status, "needs_user_action");
  assert.equal(first.pending.reason, "explicit_consent_widget");
  assert.equal(clickCount, 1, "one auto-click for the operation");
  assert.equal((await browser.tabs()).length, 1);
  const again = await facade.resume({ taskId: first.taskId, operationId: first.operationId });
  assert.equal(again.status, "needs_user_action");
  assert.equal(again.pending.reason, "explicit_consent_widget");
  assert.equal(clickCount, 1, "first resume after a performed auto-click must not re-click");
  assert.equal((await browser.tabs()).length, 1, "re-pause keeps the tab for the user");
  // C04-R1 (2nd review): the flag must be monotonic — the FIRST resume's
  // re-pause carries it forward, so a SECOND resume still must not re-click.
  const third = await facade.resume({ taskId: again.taskId, operationId: again.operationId });
  assert.equal(third.status, "needs_user_action");
  assert.equal(third.pending.reason, "explicit_consent_widget");
  assert.equal(clickCount, 1, "second resume must not re-click either (monotonic flag)");
  assert.equal((await browser.tabs()).length, 1, "re-pause keeps the tab for the user");
  await facade.close({ taskId: first.taskId });
  assert.equal((await browser.tabs()).length, 0);
});

// C04-R1 (2nd review): the production in-page click program verified by
// direct invocation on DOM stubs, exactly as the reviewer reproduces it.
function withDomPage({ href, timeOrigin = 1, buttons = [], consentMarker = true }, fn) {
  const prev = {
    location: globalThis.location,
    document: globalThis.document,
    performance: globalThis.performance,
  };
  const url = new URL(href);
  const clicked = [];
  globalThis.location = { href: url.href, origin: url.origin, pathname: url.pathname, search: url.search };
  globalThis.performance = { timeOrigin };
  globalThis.document = {
    querySelector: () => (consentMarker ? { tagName: "DIALOG" } : null),
    querySelectorAll: () => buttons.map((text) => ({ textContent: text, click: () => clicked.push(text) })),
  };
  try {
    return fn(clicked);
  } finally {
    globalThis.location = prev.location;
    globalThis.document = prev.document;
    globalThis.performance = prev.performance;
  }
}

test("C04-R1 click program: document identity, search binding and the full candidate set", () => {
  // The verified document is still current and bound: exactly one target, click.
  let result;
  withDomPage({ href: "https://www.google.com/search?q=fixture", timeOrigin: 7,
    buttons: ["Reject all", "Accept all"] }, (clicked) => {
    result = clickConsentReject("fixture", "https://www.google.com/search?q=fixture", 7);
    assert.deepEqual(clicked, ["Reject all"]);
  });
  assert.deepEqual(result, { found: 1, clicked: true, reason: "ok" });
  // An in-page URL swap between the snapshot and the action is not the
  // verified document: no click (covers /search?q=original -> ?q=current).
  withDomPage({ href: "https://www.google.com/search?q=current", timeOrigin: 7,
    buttons: ["Reject all"] }, (clicked) => {
    result = clickConsentReject("original", "https://www.google.com/search?q=original", 7);
    assert.deepEqual(clicked, []);
  });
  assert.equal(result.reason, "document_changed");
  // Same document, but the operation's query differs from the page's q:
  // the search binding fails at the moment of the action.
  withDomPage({ href: "https://www.google.com/search?q=current", timeOrigin: 7,
    buttons: ["Reject all"] }, (clicked) => {
    result = clickConsentReject("original", "https://www.google.com/search?q=current", 7);
    assert.deepEqual(clicked, []);
  });
  assert.equal(result.reason, "query_mismatch");
  // A different timeOrigin is a different document even with the same href.
  withDomPage({ href: "https://www.google.com/search?q=fixture", timeOrigin: 8,
    buttons: ["Reject all"] }, (clicked) => {
    result = clickConsentReject("fixture", "https://www.google.com/search?q=fixture", 7);
    assert.deepEqual(clicked, []);
  });
  assert.equal(result.reason, "document_changed");
  // The consent-dedicated host carries no q parameter; the host is the
  // binding and the click proceeds.
  withDomPage({ href: "https://consent.google.com/consent/x", timeOrigin: 3,
    buttons: ["Alle ablehnen", "Alle akzeptieren"] }, (clicked) => {
    result = clickConsentReject("fixture", "https://consent.google.com/consent/x", 3);
    assert.deepEqual(clicked, ["Alle ablehnen"]);
  });
  assert.deepEqual(result, { found: 1, clicked: true, reason: "ok" });
  // The reviewer's repro: two recognized targets at positions 1 and 17.
  // The old 16-element cap saw only the first and clicked; the FULL set is
  // verified, so the action is ambiguous and is not clicked.
  const farButtons = ["Reject all", ...Array.from({ length: 15 }, (_, i) => `Button ${i + 2}`), "Alle ablehnen"];
  assert.equal(farButtons.length, 17);
  withDomPage({ href: "https://www.google.com/search?q=fixture", timeOrigin: 7,
    buttons: farButtons }, (clicked) => {
    result = clickConsentReject("fixture", "https://www.google.com/search?q=fixture", 7);
    assert.deepEqual(clicked, []);
  });
  assert.equal(result.reason, "ambiguous");
  assert.equal(result.found, 2);
  // Duplicated label anywhere in the full set: ambiguous.
  withDomPage({ href: "https://www.google.com/search?q=fixture", timeOrigin: 7,
    buttons: ["Reject all", "Settings", "Reject all"] }, (clicked) => {
    result = clickConsentReject("fixture", "https://www.google.com/search?q=fixture", 7);
    assert.deepEqual(clicked, []);
  });
  assert.equal(result.reason, "ambiguous");
  // Non-consent page and missing consent structure are refused.
  withDomPage({ href: "https://www.google.com/preferences", timeOrigin: 7,
    buttons: ["Reject all"] }, (clicked) => {
    result = clickConsentReject("fixture", "https://www.google.com/preferences", 7);
    assert.deepEqual(clicked, []);
  });
  assert.equal(result.reason, "wrong_page");
  withDomPage({ href: "https://www.google.com/search?q=fixture", timeOrigin: 7,
    buttons: ["Reject all"], consentMarker: false }, (clicked) => {
    result = clickConsentReject("fixture", "https://www.google.com/search?q=fixture", 7);
    assert.deepEqual(clicked, []);
  });
  assert.equal(result.reason, "no_consent_marker");
});

test("C04-R1 bound search page binding rules", () => {
  assert.equal(isBoundSearchPage("https://www.google.com/search?q=fixture", "fixture"), true);
  assert.equal(isBoundSearchPage("https://google.com/search?q=fixture&sei=fixture-token", "fixture"), true,
    "apex host and extra parameters are allowed");
  assert.equal(isBoundSearchPage("https://www.google.com/search?q=other", "fixture"), false, "another query");
  assert.equal(isBoundSearchPage("https://www.google.com/search", "fixture"), false, "missing q");
  assert.equal(isBoundSearchPage("https://www.google.com/preferences", "fixture"), false, "other path");
  assert.equal(isBoundSearchPage("https://consent.google.com/search?q=fixture", "fixture"), false,
    "the consent host is not the search page of the query");
  assert.equal(isBoundSearchPage("http://www.google.com/search?q=fixture", "fixture"), false, "http");
  assert.equal(isBoundSearchPage("https://user:pass@www.google.com/search?q=fixture", "fixture"), false,
    "credentials");
  assert.equal(isBoundSearchPage("https://www.google.com:8443/search?q=fixture", "fixture"), false, "port");
  assert.equal(isBoundSearchPage("https://google.com.evil.org/search?q=fixture", "fixture"), false,
    "lookalike host");
  assert.equal(isBoundSearchPage("not a url", "fixture"), false);
  assert.equal(isBoundSearchPage("https://www.google.com/search?q=fixture", ""), false, "empty query");
});

test("C04-R1 two different reject-all labels are ambiguous and are not clicked", async () => {
  let clickCount = 0;
  const { browser, facade } = setup({}, {
    evaluate: () => ({
      hasConsentWidget: true, buttonTexts: ["Alle ablehnen", "Reject all", "Accept all"],
      hasRso: true, cards: [],
    }),
    click: () => {
      clickCount += 1;
      return { found: 1, clicked: true, reason: "ok" };
    },
  });
  const paused = await facade.search({ query: "fixture" });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(paused.pending.reason, "explicit_consent_widget");
  assert.equal(clickCount, 0, "ambiguous labels: no automatic click");
  assert.equal((await browser.tabs()).length, 1);
  await facade.close({ taskId: paused.taskId });
  assert.equal((await browser.tabs()).length, 0);
});

test("C04-R1 a consent snapshot on an unexpected page is not clicked", async () => {
  let clickCount = 0;
  const { browser, facade } = setup({}, {
    // A consent widget and a recognized label on a non-consent page (the
    // operation's search URL and the consent host are the only expected
    // pages). The page binding is checked before any dispatch.
    evaluate: () => ({
      href: "https://www.google.com/preferences",
      hasConsentWidget: true, buttonTexts: ["Reject all"], hasRso: true, cards: [],
    }),
    click: () => {
      clickCount += 1;
      return { found: 1, clicked: true, reason: "ok" };
    },
  });
  const paused = await facade.search({ query: "fixture" });
  assert.equal(paused.status, "needs_user_action");
  assert.equal(paused.pending.reason, "explicit_consent_widget");
  assert.equal(clickCount, 0, "page binding is verified before the auto-click");
  await facade.close({ taskId: paused.taskId });
  assert.equal((await browser.tabs()).length, 0);
});

test("C04-R1 consent on the consent host is clicked once and ends on the SERP", async () => {
  let consentVisible = true;
  let clickCount = 0;
  const { browser, facade } = setup({}, {
    evaluate: () => consentVisible
      ? {
          href: "https://consent.google.com/consent/fixture",
          consentOrigin: true, buttonTexts: ["Reject all", "Accept all"],
          hasRso: false, cards: [],
        }
      : { href: "https://www.google.com/search?q=fixture", hasRso: true, cards },
    click: () => {
      clickCount += 1;
      consentVisible = false;
      return { found: 1, clicked: true, reason: "ok" };
    },
  });
  const result = await facade.search({ query: "fixture", limitPerEngine: 3 });
  assert.equal(result.status, "ok");
  assert.equal(clickCount, 1, "one auto-click on the consent host");
  assert.equal(result.results.length, 3);
  assert.equal(browser.calls.goto, 1, "no extra navigation");
  await facade.close({ taskId: result.taskId });
  assert.equal((await browser.tabs()).length, 0);
});

test("C04-R1 expected-consent-page binding rules", () => {
  const query = "fixture query";
  assert.equal(isExpectedConsentPage("https://consent.google.com/consent/x", query), true,
    "consent host, any path");
  assert.equal(isExpectedConsentPage("https://www.google.com/search?q=" + encodeURIComponent(query), query), true,
    "search page bound to the operation query");
  assert.equal(isExpectedConsentPage("https://www.google.com/search?q=other", query), false,
    "another query is not this operation");
  assert.equal(isExpectedConsentPage("https://www.google.com/preferences", query), false,
    "settings page is not a consent page");
  assert.equal(isExpectedConsentPage("https://www.google.com/", query), false);
  assert.equal(isExpectedConsentPage("http://consent.google.com/x", query), false,
    "http is not accepted");
  assert.equal(isExpectedConsentPage("https://user:pass@consent.google.com/x", query), false,
    "credentials are not accepted");
  assert.equal(isExpectedConsentPage("https://consent.google.com.evil.org/x", query), false,
    "lookalike host is not the consent host");
  assert.equal(isExpectedConsentPage("not a url", query), false);
});

// C04-R2 (3rd+4th reviews): the production extractor's structural empty
// marker, verified by direct invocation on DOM stubs, exactly as the
// reviewer reproduces it: the classic phrase counts only as VISIBLE text
// inside a visible dedicated empty-state block — never the page title,
// hidden text (including a hidden descendant inside a visible block), or
// result markup.
function withExtractorDom({ href = boundHref, timeOrigin = 1, title = "", bodyText = "", blocks = [] }, fn) {
  const prev = {
    location: globalThis.location,
    document: globalThis.document,
    performance: globalThis.performance,
  };
  const url = new URL(href);
  globalThis.location = { href: url.href, origin: url.origin, pathname: url.pathname, search: url.search };
  globalThis.performance = { timeOrigin };
  globalThis.document = {
    title,
    readyState: "complete",
    body: { innerText: bodyText },
    querySelector: () => null,
    querySelectorAll: (selector) => {
      if (selector === "#rso tr") return [];
      if (selector.includes("#noarticles") || selector.includes("no-results")) return blocks;
      return [];
    },
  };
  try {
    return fn();
  } finally {
    globalThis.location = prev.location;
    globalThis.document = prev.document;
    globalThis.performance = prev.performance;
  }
}

test("C04-R2 extraction program: the empty marker is visible text in a visible structural block only", () => {
  // The classic message as VISIBLE text inside the dedicated visible block
  // (Chromium: innerText reflects rendered text): the only path to empty.
  let page;
  withExtractorDom({
    blocks: [{
      innerText: "Your search - fixture - did not match any documents.",
      textContent: "Your search - fixture - did not match any documents.",
      checkVisibility: () => true,
    }],
  }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, true, "phrase inside the visible no-results block");
  assert.equal(page.rowsTotal, 0);
  assert.equal(classifyGoogleDocument(page, 5, "fixture").status, "empty");
  // 4th review repro: the block is visible (checkVisibility true), but the
  // phrase lives only in a display:none descendant — innerText carries the
  // visible message only, textContent carries both. The marker must NOT fire.
  withExtractorDom({
    blocks: [{
      innerText: "Loading search results…",
      textContent: "Loading search results… Your search - fixture - did not match any documents.",
      checkVisibility: () => true,
    }],
  }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, false, "hidden descendant inside a visible block is not a marker");
  assert.equal(page.rowsTotal, 0);
  assert.equal(classifyGoogleDocument(page, 5, "fixture").status, "markup_changed");
  // 4th review contrast: the same message after display (innerText carries
  // it now) is the marker again.
  withExtractorDom({
    blocks: [{
      innerText: "Loading search results… Your search - fixture - did not match any documents.",
      textContent: "Loading search results… Your search - fixture - did not match any documents.",
      checkVisibility: () => true,
    }],
  }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, true, "the same message after display is the marker");
  assert.equal(classifyGoogleDocument(page, 5, "fixture").status, "empty");
  // Walk fallback (a DOM without innerText but with per-element
  // checkVisibility): visible child elements contribute their text.
  withExtractorDom({
    blocks: [{
      checkVisibility: () => true,
      childNodes: [
        { nodeType: 3, nodeValue: "Loading search results… " },
        {
          nodeType: 1,
          checkVisibility: () => true,
          childNodes: [{ nodeType: 3, nodeValue: "Your search - fixture - did not match any documents." }],
        },
      ],
    }],
  }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, true, "visible descendant text via the walk fallback");
  // Walk fallback: a hidden descendant (checkVisibility false) is skipped.
  withExtractorDom({
    blocks: [{
      checkVisibility: () => true,
      childNodes: [
        { nodeType: 3, nodeValue: "Loading search results… " },
        {
          nodeType: 1,
          checkVisibility: () => false,
          childNodes: [{ nodeType: 3, nodeValue: "Your search - fixture - did not match any documents." }],
        },
      ],
    }],
  }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, false, "hidden descendant skipped by the walk fallback");
  assert.equal(classifyGoogleDocument(page, 5, "fixture").status, "markup_changed");
  // A no-results semantic class variant with the RU phrase; a DOM without a
  // visibility API carries no signal and is treated as visible.
  withExtractorDom({
    blocks: [{ textContent: "Ваш поиск - fixture - не найдено ни одного документа." }],
  }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, true, "RU phrase in a class-based block");
  // Reviewer repro: the phrase in a div card (no table rows, no block) is
  // arbitrary result markup, not the empty screen's marker.
  withExtractorDom({
    bodyText: 'A div card quotes "did not match any documents" in a changed feed.',
  }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, false, "phrase in a div card is not a marker");
  assert.equal(page.rowsTotal, 0);
  assert.equal(classifyGoogleDocument(page, 5, "fixture").status, "markup_changed");
  // Reviewer repro: the phrase only in the title (the container is still
  // empty) is not a marker.
  withExtractorDom({ title: "fixture did not match any documents - Google Search" }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, false, "title text is not a marker");
  assert.equal(classifyGoogleDocument(page, 5, "fixture").status, "markup_changed");
  // Reviewer repro: the phrase only in hidden text — script body text and a
  // display:none block (checkVisibility false) — is not a marker.
  withExtractorDom({
    bodyText: "did not match any documents",
    blocks: [{ textContent: "did not match any documents", checkVisibility: () => false }],
  }, () => {
    page = extractGoogleDocument();
  });
  assert.equal(page.hasEmptyMarker, false, "hidden text is not a marker");
  assert.equal(classifyGoogleDocument(page, 5, "fixture").status, "markup_changed");
});
