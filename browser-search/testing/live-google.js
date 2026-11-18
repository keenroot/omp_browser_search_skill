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
// fixture therefore runs the unchanged production programs
// (extractGoogleDocument, classifyGoogleDocument, clickConsentReject) on
// fixture HTML served at routable fixture URLs. No Google search response
// is ever received. The fixture DOM models the live layout observed
// 2026-11-18; /goto tokens in hrefs are synthetic.
//
// Consent fixtures are served on https://consent.google.com/fixture/<name> —
// an expected consent page class for the production in-page page-binding
// check (the consent-dedicated host, any path). The negative
// consent-wrongpage case serves the same consent body on a non-search path
// of www.google.com to prove the binding refuses the click.
export async function runGoogleFixtures({ browser }) {
  const output = {
    note: "browser-level fixture: production DOM programs + classifier in real Chromium; adapter-level navigation/URL-check covered by unit tests and the live run",
  };
  const tab = await browser.open({
    name: "c04-fixtures", app: "chromium", url: "about:blank", wait_until: "load", timeout: 30,
  });
  const cases = [
    ["organic", "https://www.google.com/fixture/organic", "ok"],
    ["empty", "https://www.google.com/fixture/empty", "empty"],
    ["unknown", "https://www.google.com/fixture/unknown", "markup_changed"],
    ["rso-changed", "https://www.google.com/fixture/rso-changed", "markup_changed"],
    ["rso-underloaded", "https://www.google.com/fixture/rso-underloaded", "markup_changed"],
    ["organic-access-denied", "https://www.google.com/fixture/organic-access-denied", "ok"],
    ["consent", "https://consent.google.com/fixture/consent", "needs_user_action"],
    ["consent-accept-only", "https://consent.google.com/fixture/consent-accept-only", "needs_user_action"],
    ["consent-ambiguous", "https://consent.google.com/fixture/consent-ambiguous", "needs_user_action"],
    ["consent-no-marker", "https://consent.google.com/fixture/consent-no-marker", "needs_user_action"],
    ["consent-wrongpage", "https://www.google.com/fixture/consent-wrongpage", "needs_user_action"],
    ["challenge", "https://www.google.com/fixture/challenge", "needs_user_action"],
  ];
  for (const [name, url, expectedEngine] of cases) {
    const fixtureFile = name === "consent-wrongpage" ? "consent.html" : `${name}.html`;
    const body = await readFile(new URL(`../test/fixtures/google/${fixtureFile}`, import.meta.url), "utf8");
    await tab.route(url, { status: 200, contentType: "text/html", body });
    await tab.run(async ({ tab }, u) => { await tab.goto(u, { timeout: 30 }); }, { timeout: 45, args: [url] });
    const page = await tab.evaluate(extractGoogleDocument);
    const outcome = classifyGoogleDocument(page, 3);
    assert(outcome.status === expectedEngine, `${name}: ${outcome.status} !== ${expectedEngine}`);
    output[name] = { engineStatus: outcome.status, count: outcome.results.length, href: url };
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
      if (name === "consent") {
        assert(label === "Reject all", "unambiguous reject-all label");
        // The adapter's exact production click (no arguments: the in-page
        // program re-confirms page, consent marker and the unique target).
        const clicked = await tab.evaluate(clickConsentReject);
        assert(clicked.clicked === true && clicked.found === 1 && clicked.reason === "ok",
          `reject-all click: ${JSON.stringify(clicked)}`);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const after = classifyGoogleDocument(await tab.evaluate(extractGoogleDocument), 3);
        assert(after.status === "ok" && after.results.length === 1, "consent must end on the SERP");
        assert(after.results[0].title === "Consent SERP result", "consent SERP title");
        assert(after.results[0].urlStatus === "unresolved", "consent SERP link unresolved");
        output[name].afterConsent = { status: after.status, count: after.results.length, click: clicked };
      }
      if (name === "consent-accept-only") {
        assert(label === null, "no reject-all label");
        const refused = await tab.evaluate(clickConsentReject);
        assert(refused.clicked === false && refused.found === 0 && refused.reason === "not_found",
          `no click without a recognized target: ${JSON.stringify(refused)}`);
        output[name].clickRefused = refused;
      }
      if (name === "consent-ambiguous") {
        assert(label === null, "two recognized labels are ambiguous");
        const refused = await tab.evaluate(clickConsentReject);
        assert(refused.clicked === false && refused.found === 2 && refused.reason === "ambiguous",
          `no click with ambiguous targets: ${JSON.stringify(refused)}`);
        output[name].clickRefused = refused;
      }
      if (name === "consent-no-marker") {
        assert(label === "Reject all", "snapshot carries a recognized label");
        const refused = await tab.evaluate(clickConsentReject);
        assert(refused.clicked === false && refused.reason === "no_consent_marker",
          `in-page re-verification refuses without a consent marker: ${JSON.stringify(refused)}`);
        output[name].clickRefused = refused;
      }
      if (name === "consent-wrongpage") {
        assert(label === "Reject all", "snapshot carries a recognized label");
        const refused = await tab.evaluate(clickConsentReject);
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
