import test from "node:test";
import assert from "node:assert/strict";
import {
  createGoogleAdapter,
  googleSearchUrl,
  classifyGoogleDocument,
  findRejectAllLabel,
  isExpectedConsentPage,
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

test("G04 empty, challenge, changed DOM and consent classify to different outcomes", () => {
  // Empty requires the positive documented marker; a bare empty container or
  // unrecognized rows are markup_changed, never a guess (C04-R2).
  assert.equal(classifyGoogleDocument({ cards: [], hasEmptyMarker: true }, 5).status, "empty");
  assert.equal(classifyGoogleDocument({ cards: [], hasEmptyMarker: true, hasRso: true, rowsTotal: 0 }, 5).status, "empty");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, rowsTotal: 0 }, 5).status, "markup_changed");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: false }, 5).status, "markup_changed");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, rowsTotal: 2 }, 5).status, "markup_changed");
  const changedRows = classifyGoogleDocument({ cards: [], hasRso: true, rowsTotal: 1 }, 5);
  assert.match(changedRows.error?.message ?? "", /rows exist but none matched/);
  // Recognized cards win over the marker text (a result quoting the phrase).
  assert.equal(classifyGoogleDocument({ cards, hasEmptyMarker: true }, 2).status, "ok");
  assert.equal(classifyGoogleDocument({ cards, hasRso: true }, 2).status, "ok");
  assert.equal(classifyGoogleDocument({ cards, hasRso: true }, 2).extractedCount, 3);
  const sorry = classifyGoogleDocument({ cards: [], hasRso: true, onSorryPath: true }, 5);
  assert.equal(sorry.status, "needs_user_action");
  assert.equal(sorry.pending.reason, "google_sorry_challenge");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, hasChallengeWidget: true }, 5).pending.reason,
    "explicit_challenge_widget");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, hasUnusualTraffic: true }, 5).status,
    "needs_user_action");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, hasConsentWidget: true }, 5).pending.reason,
    "explicit_consent_widget");
  assert.equal(classifyGoogleDocument({ cards: [], hasRso: true, consentOrigin: true }, 5).pending.reason,
    "explicit_consent_widget");
  // A challenge always wins over a consent on the same page.
  assert.equal(classifyGoogleDocument({ hasChallengeWidget: true, hasConsentWidget: true }, 5).pending.reason,
    "explicit_challenge_widget");
  // The consent page itself is never classified as a SERP.
  assert.equal(classifyGoogleDocument({ cards: [], hasConsentWidget: true }, 5).results.length, 0);
  // A rendered SERP on the consent host is the continuation, not a consent
  // screen (inline-resolution layout / fixture model).
  assert.equal(classifyGoogleDocument({ cards, consentOrigin: true }, 3).status, "ok");
  assert.equal(classifyGoogleDocument({ cards: [], consentOrigin: true }, 3).pending.reason,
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
  assert.equal(classifyGoogleDocument({ hasEmptyMarker: true, cards: [] }, 5).status, "empty");
  assert.equal(classifyGoogleDocument({ hasRso: true, cards: [], rowsTotal: 0 }, 5).status, "markup_changed");
  assert.equal(classifyGoogleDocument({ hasRso: false, cards: [] }, 5).status, "markup_changed");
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
  assert.equal(clickCount, 1, "resume after a performed auto-click must not re-click");
  assert.equal((await browser.tabs()).length, 1, "re-pause keeps the tab for the user");
  await facade.close({ taskId: first.taskId });
  assert.equal((await browser.tabs()).length, 0);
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
