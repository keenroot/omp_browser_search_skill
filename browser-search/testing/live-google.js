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
// fixture HTML served at a routable fixture URL. No Google search response
// is ever received. The fixture DOM models the live layout observed
// 2026-11-18; /goto tokens in hrefs are synthetic.
export async function runGoogleFixtures({ browser }) {
  const output = {
    note: "browser-level fixture: production DOM programs + classifier in real Chromium; adapter-level navigation/URL-check covered by unit tests and the live run",
  };
  const tab = await browser.open({
    name: "c04-fixtures", app: "chromium", url: "about:blank", wait_until: "load", timeout: 30,
  });
  const cases = [
    ["organic", "ok"],
    ["empty", "empty"],
    ["unknown", "markup_changed"],
    ["consent", "needs_user_action"],
    ["consent-accept-only", "needs_user_action"],
    ["challenge", "needs_user_action"],
  ];
  for (const [name, expectedEngine] of cases) {
    const body = await readFile(new URL(`../test/fixtures/google/${name}.html`, import.meta.url), "utf8");
    const url = `https://www.google.com/fixture/${name}`;
    await tab.route(url, { status: 200, contentType: "text/html", body });
    await tab.run(async ({ tab }, u) => { await tab.goto(u, { timeout: 30 }); }, { timeout: 45, args: [url] });
    const page = await tab.evaluate(extractGoogleDocument);
    const outcome = classifyGoogleDocument(page, 3);
    assert(outcome.status === expectedEngine, `${name}: ${outcome.status} !== ${expectedEngine}`);
    output[name] = { engineStatus: outcome.status, count: outcome.results.length };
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
    if (name === "consent" || name === "consent-accept-only") {
      assert(outcome.results.length === 0, "consent page must not be classified as a SERP");
      assert(outcome.pending.reason === "explicit_consent_widget", "consent reason");
      const label = findRejectAllLabel(page.buttonTexts);
      output[name].rejectLabel = label;
      if (name === "consent") {
        // The adapter's exact production click: one unambiguous reject-all.
        const clicked = await tab.evaluate(clickConsentReject, label);
        assert(clicked.clicked === true && clicked.found === 1, "reject-all click");
        await new Promise((resolve) => setTimeout(resolve, 300));
        const after = classifyGoogleDocument(await tab.evaluate(extractGoogleDocument), 3);
        assert(after.status === "ok" && after.results.length === 1, "consent must end on the SERP");
        assert(after.results[0].title === "Consent SERP result", "consent SERP title");
        assert(after.results[0].urlStatus === "unresolved", "consent SERP link unresolved");
        output[name].afterConsent = { status: after.status, count: after.results.length, click: clicked };
      }
    }
    if (name === "challenge") {
      output[name].reason = outcome.pending.reason;
      output[name].instruction = Boolean(outcome.pending.instruction);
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
