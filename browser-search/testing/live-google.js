import { readFile } from "node:fs/promises";
import { createFacade } from "../src/facade.js";
import { createBrowserAdapter } from "../src/browser.js";
import {
  createGoogleAdapter,
  extractGoogleDocument,
  classifyGoogleDocument,
  clickConsentReject,
  findRejectAllLabel,
} from "../src/google.js";

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

export function googleFacade(browser, browserAdapter = undefined) {
  return createFacade({ browser, browserAdapter,
    configSource: () => '{"engineMode":"google"}',
    engines: [createGoogleAdapter()],
  });
}

// Real Chromium with the production DOM programs on fixture HTML.
//
// OMP 18.22.0 refuses to route the main document to
// https://www.google.com/search?q=<non-empty> (anti-SERP-spoofing guard: the
// registration is accepted and listed by tab.routes(), but the document is
// never fulfilled; no CDP Fetch session sees that document request). The
// APEX form https://google.com/search?q=<non-empty> is NOT guarded (verified
// by probe 2026-11-18), so the SERP cases are served at the bound search URL
// of each case (apex host, exact q) — the classifier's bound-search-page
// rule (ok/empty only on the search page of the original query) is thus
// exercised in a real browser. No Google search response is ever received;
// the fixture DOM models the live layout observed 2026-11-18 and /goto
// tokens in hrefs are synthetic.
//
// Consent fixtures are served on https://consent.google.com/fixture/<name> —
// an expected consent page class for the production in-page page-binding
// check (the consent-dedicated host, any path). After a successful reject
// click the continuation is MODELED as a navigation to the bound search URL
// (apex host) served with the post-consent SERP body, because the fixture
// button does not navigate. The same-document re-read after the click must
// NOT be a terminal result: the consent-dedicated host is never the search
// page of the original query. The negative consent-wrongpage case serves the
// same consent body on a non-search path of www.google.com to prove the
// in-page binding refuses the click.
export async function runGoogleFixtures({ browser }) {
  const output = {
    note: "browser-level fixture: production DOM programs + classifier in real Chromium; SERP cases at the bound search URL (apex host, routable; www is guard-locked); adapter-level navigation/URL-check covered by unit tests and the live run",
  };
  const tab = await browser.open({
    name: "c04-fixtures", app: "chromium", url: "about:blank", wait_until: "load", timeout: 30,
  });
  const cases = [
    ["organic", "https://google.com/search?q=organic", "organic", "ok"],
    ["organic-div", "https://google.com/search?q=organic-div", "organic-div", "ok"],
    ["empty", "https://google.com/search?q=empty", "empty", "empty"],
    ["unknown", "https://google.com/search?q=unknown", "unknown", "markup_changed"],
    ["rso-changed", "https://google.com/search?q=rso-changed", "rso-changed", "markup_changed"],
    ["rso-underloaded", "https://google.com/search?q=rso-underloaded", "rso-underloaded", "markup_changed"],
    ["rso-empty-quote", "https://google.com/search?q=rso-empty-quote", "rso-empty-quote", "markup_changed"],
    ["empty-quote-divcard", "https://google.com/search?q=empty-quote-divcard", "empty-quote-divcard", "markup_changed"],
    ["empty-quote-title", "https://google.com/search?q=empty-quote-title", "empty-quote-title", "markup_changed"],
    ["empty-quote-hidden", "https://google.com/search?q=empty-quote-hidden", "empty-quote-hidden", "markup_changed"],
    ["empty-hidden-inside", "https://google.com/search?q=empty-hidden-inside", "empty-hidden-inside", "markup_changed"],
    ["empty-shown-inside", "https://google.com/search?q=empty-shown-inside", "empty-shown-inside", "empty"],
    ["organic-access-denied", "https://google.com/search?q=organic-access-denied", "organic-access-denied", "ok"],
    ["challenge", "https://google.com/search?q=challenge", "challenge", "needs_user_action"],
    ["consent", "https://consent.google.com/fixture/consent", "consent", "needs_user_action"],
    ["consent-accept-only", "https://consent.google.com/fixture/consent-accept-only", "consent-accept-only", "needs_user_action"],
    ["consent-ambiguous", "https://consent.google.com/fixture/consent-ambiguous", "consent-ambiguous", "needs_user_action"],
    ["consent-no-marker", "https://consent.google.com/fixture/consent-no-marker", "consent-no-marker", "needs_user_action"],
    ["consent-wrongpage", "https://www.google.com/fixture/consent-wrongpage", "consent", "needs_user_action"],
  ];
  for (const [name, url, fixtureFile, expectedEngine] of cases) {
    const caseQuery = name; // operation query the bound URL is checked against
    const body = await readFile(new URL(`../test/fixtures/google/${fixtureFile}.html`, import.meta.url), "utf8");
    await tab.route(url, { status: 200, contentType: "text/html", body });
    await tab.run(async ({ tab }, u) => { await tab.goto(u, { timeout: 30 }); }, { timeout: 45, args: [url] });
    const page = await tab.evaluate(extractGoogleDocument);
    const outcome = classifyGoogleDocument(page, 3, caseQuery);
    assert(outcome.status === expectedEngine, `${name}: ${outcome.status} !== ${expectedEngine}`);
    output[name] = { engineStatus: outcome.status, count: outcome.results.length, href: url, query: caseQuery };
    if (name === "organic-div") {
      assert(page.rowsTotal === 0 && page.divCardsTotal === 7, "fixture uses the div layout only");
      assert(outcome.results.length === 2, "only recognized visible organic div cards");
      assert(outcome.results[0].title === "First div title" && outcome.results[0].rank === 1,
        "first title and rank");
      assert(outcome.results[0].urlStatus === "unresolved" && outcome.results[0].url === null,
        "opaque /goto is not an observed source URL");
      assert(outcome.results[1].title === "Second div title" && outcome.results[1].rank === 2,
        "second title and rank");
      assert(outcome.results[1].url === "https://example.org/div", "direct div-card URL");
    }
    if (name === "organic") {
      assert(outcome.results.length === 3, "organic count");
      assert(outcome.results[0].title === "First & Unicode Я 😀", "Unicode fixture title");
      assert(outcome.results[0].snippet === "Only first snippet", "first snippet boundary");
      assert(!outcome.results[1].snippet, "missing snippet");
      assert(outcome.results[2].snippet === "Only third snippet", "third snippet boundary");
      assert(outcome.extractedCount === 3, "extractedCount before limit");
      assert(outcome.results[0].url === null && outcome.results[0].urlStatus === "unresolved",
        "goto token must remain unresolved");
      assert(outcome.results[1].url === "https://example.org/one?q=1#part" && outcome.results[1].urlStatus === "direct",
        "direct href");
      assert(outcome.results[2].url === "https://example.net/two?x=1#f" && outcome.results[2].urlStatus === "decoded",
        "url wrapper decoder");
      assert(outcome.results.every((r, index) => r.rank === index + 1), "rank");
      output[name].urlStatuses = outcome.results.map((r) => r.urlStatus);
    }
    if (name === "empty") {
      assert(page.hasEmptyMarker === true, "documented empty marker must fire");
      assert(page.rowsTotal === 0, "empty container: no rows");
    }
    if (name === "rso-changed") {
      assert(page.rowsTotal >= 1, "rows exist in the changed markup");
      assert(page.cards.length === 0, "none of the changed rows is recognized");
      assert(page.hasEmptyMarker === false, "no empty marker");
      assert(/rows exist but none matched/.test(outcome.error?.message ?? ""), "changed-rows message");
    }
    if (name === "rso-underloaded") {
      assert(page.hasRso === true && page.rowsTotal === 0, "underloaded container");
      assert(page.hasEmptyMarker === false, "no empty marker");
    }
    if (name === "rso-empty-quote") {
      // C04-R2 combined regression: one changed row (no h3) whose text
      // QUOTES the classic empty phrasing. The quote lives inside a result
      // row, so it is not the empty screen's marker, and rows exist — the
      // page must be markup_changed, never empty.
      assert(page.rowsTotal === 1, "one changed row exists");
      assert(page.cards.length === 0, "the changed row is not recognized");
      assert(page.hasEmptyMarker === false,
        "a phrase quoted inside a result row must not set the empty marker");
      assert(/rows exist but none matched/.test(outcome.error?.message ?? ""), "changed-rows message");
    }
    if (name === "empty-quote-divcard" || name === "empty-quote-title" || name === "empty-quote-hidden" ||
        name === "empty-hidden-inside") {
      // C04-R2 (3rd+4th reviews): the classic phrase outside VISIBLE text of
      // the dedicated empty-state block (div card / page title / hidden text
      // / hidden descendant inside a visible block) is not the empty
      // screen's marker — never empty, even with zero rows.
      assert(page.hasEmptyMarker === false,
        `the phrase outside visible block text must not set the marker (${name})`);
      assert(page.rowsTotal === 0, "no table rows");
      assert(page.cards.length === 0, "no recognized cards");
    }
    if (name === "empty-shown-inside") {
      // C04-R2 (4th review) contrast: the same message after display is
      // visible text inside the dedicated block — the marker must fire.
      assert(page.hasEmptyMarker === true, "visible message inside the block must set the marker");
      assert(page.rowsTotal === 0, "empty container: no rows");
    }
    if (name === "organic-access-denied") {
      assert(outcome.results.length === 1, "one organic result");
      assert(/access denied/i.test(outcome.results[0].title), "heuristic phrase in the organic title");
      assert(page.hasUnusualTraffic === false,
        "text heuristic must not fire on a SERP (C04-R3)");
    }
    if (name === "consent" || name === "consent-accept-only" || name === "consent-ambiguous" ||
        name === "consent-no-marker" || name === "consent-wrongpage") {
      assert(outcome.results.length === 0, "consent page must not be classified as a SERP");
      assert(outcome.pending.reason === "explicit_consent_widget", "consent reason");
      const label = findRejectAllLabel(page.buttonTexts);
      output[name].rejectLabel = label;
      // The adapter's exact production click: the in-page program receives
      // the operation query and the snapshot document key (href +
      // timeOrigin) and re-confirms document identity, page, search
      // binding, consent marker and the unique target at the moment of the
      // action.
      const clickArgs = [caseQuery, page.href, page.timeOrigin];
      if (name === "consent") {
        assert(label === "Reject all", "unambiguous reject-all label");
        const clicked = await tab.evaluate(clickConsentReject, ...clickArgs);
        assert(clicked.clicked === true && clicked.found === 1 && clicked.reason === "ok",
          `reject-all click: ${JSON.stringify(clicked)}`);
        await new Promise((resolve) => setTimeout(resolve, 300));
        // C04-R1: the same-document re-read after the click shows the
        // rendered SERP on the consent-dedicated host — that is NOT the
        // search page of the original query, so it must stay a consent
        // pause, never a terminal result.
        const sameDoc = classifyGoogleDocument(await tab.evaluate(extractGoogleDocument), 3, caseQuery);
        assert(sameDoc.status === "needs_user_action",
          `consent origin with rendered rows must not be terminal: ${sameDoc.status}`);
        assert(sameDoc.pending.reason === "explicit_consent_widget", "consent origin reason");
        // The post-reject continuation is modeled as a navigation to the
        // bound search URL of the case (apex host, routable), served with
        // the post-consent SERP body: only there may "ok" be declared.
        const afterUrl = `https://google.com/search?q=${caseQuery}`;
        const afterBody = await readFile(new URL("../test/fixtures/google/consent-serp.html", import.meta.url), "utf8");
        await tab.route(afterUrl, { status: 200, contentType: "text/html", body: afterBody });
        await tab.run(async ({ tab }, u) => { await tab.goto(u, { timeout: 30 }); }, { timeout: 45, args: [afterUrl] });
        const after = classifyGoogleDocument(await tab.evaluate(extractGoogleDocument), 3, caseQuery);
        assert(after.status === "ok" && after.results.length === 1,
          `consent continuation must end ok on the bound search page: ${after.status}`);
        assert(after.results[0].title === "Consent SERP result", "consent SERP title");
        assert(after.results[0].urlStatus === "unresolved", "consent SERP link unresolved");
        output[name].afterConsent = {
          sameDocument: { status: sameDoc.status, reason: sameDoc.pending.reason },
          afterNavigation: { status: after.status, count: after.results.length, href: afterUrl },
          click: clicked,
        };
      }
      if (name === "consent-accept-only") {
        assert(label === null, "no reject-all label");
        const refused = await tab.evaluate(clickConsentReject, ...clickArgs);
        assert(refused.clicked === false && refused.found === 0 && refused.reason === "not_found",
          `no click without a recognized target: ${JSON.stringify(refused)}`);
        output[name].clickRefused = refused;
      }
      if (name === "consent-ambiguous") {
        assert(label === null, "two recognized labels are ambiguous");
        const refused = await tab.evaluate(clickConsentReject, ...clickArgs);
        assert(refused.clicked === false && refused.found === 2 && refused.reason === "ambiguous",
          `no click with ambiguous targets: ${JSON.stringify(refused)}`);
        output[name].clickRefused = refused;
      }
      if (name === "consent-no-marker") {
        assert(label === "Reject all", "snapshot carries a recognized label");
        const refused = await tab.evaluate(clickConsentReject, ...clickArgs);
        assert(refused.clicked === false && refused.reason === "no_consent_marker",
          `in-page re-verification refuses without a consent marker: ${JSON.stringify(refused)}`);
        output[name].clickRefused = refused;
      }
      if (name === "consent-wrongpage") {
        assert(label === "Reject all", "snapshot carries a recognized label");
        const refused = await tab.evaluate(clickConsentReject, ...clickArgs);
        assert(refused.clicked === false && refused.reason === "wrong_page",
          `in-page re-verification refuses on a non-consent page: ${JSON.stringify(refused)}`);
        output[name].clickRefused = refused;
      }
    }
    if (name === "challenge") {
      output[name].reason = outcome.pending.reason;
      output[name].instruction = Boolean(outcome.pending.instruction);
      assert(page.hasUnusualTraffic === true,
        "text heuristic still works on a non-SERP challenge page");
    }
    await tab.unroute();
  }
  await browser.close({ name: "c04-fixtures" });
  output.cleanup = (await browser.tabs()).filter((t) => t.name === "c04-fixtures").length === 0;
  return output;
}

// Reproduction only: exactly one ordinary live query; never call as an
// automatic retry. If the query pauses (consent/CAPTCHA), return its API for
// explicit user-driven resume.
export async function runGoogleLive({ browser }) {
  const api = googleFacade(browser);
  const result = await api.search({ query: "Python documentation", limitPerEngine: 3 });
  if (result.status !== "needs_user_action") await api.close({ taskId: result.taskId });
  return { result, api, tabs: await browser.tabs() };
}
