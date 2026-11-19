// browser-search/testing/live-reader.js
// CONTRACT_05 (READER): browser-level fixture runner, redirect re-check
// (destinationUrl, CONTRACT_02 additive change) and the single live read.
//
// Fixture runner: the production extractor program (extractReaderDocument)
// and the host classifier (classifyReaderDocument) run in real managed
// Chromium against fixture HTML served at https://fixture.test/<case> via
// tab.route. No engine search response is received; the DOM models the
// page classes the reader must classify.
//
// Redirect re-check: the real createBrowserAdapter.openTab drives a 302 to
// an allowed_domains-blocked host (http://127.0.0.1:1) and a self-redirect
// cycle, asserting the additive destinationUrl field and that loops end
// with a finite outcome.
//
// Live: exactly ONE ordinary live search (engineMode both) through the
// installed facade path; reads are bounded by the task budget. If any
// stage pauses (consent/CAPTCHA), the facade API is returned for explicit
// user-driven resume — never an automatic retry.

import { readFile } from "node:fs/promises";
import { createFacade } from "../src/facade.js";
import { createBrowserAdapter } from "../src/browser.js";
import { createDuckDuckGoAdapter } from "../src/duckduckgo.js";
import { createGoogleAdapter } from "../src/google.js";
import {
  createReaderAdapter,
  extractReaderDocument,
  classifyReaderDocument,
} from "../src/reader.js";
import { createTask } from "../src/state.js";
import { LIMITS } from "../src/version.js";

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

export function readerFacade(browser, browserAdapter = undefined) {
  return createFacade({
    browser,
    browserAdapter,
    configSource: () => '{"engineMode":"both"}',
    engines: [createDuckDuckGoAdapter(), createGoogleAdapter()],
    reader: createReaderAdapter(),
    clock: { now: () => Date.now() },
  });
}

function fingerprint(query) {
  const points = Array.from(String(query));
  return { len: points.length, sum: points.reduce((acc, ch) => acc + ch.codePointAt(0), 0) };
}

// Real Chromium, production extractor + classifier, fixture DOM.
export async function runReaderFixtures({ browser }) {
  const output = {
    note: "browser-level fixture: production extractor + classifier in real managed Chromium; fixture HTML at https://fixture.test/<case> via tab.route; no live page is fetched",
  };
  const tab = await browser.open({
    name: "c05-fixtures", app: "chromium", url: "about:blank", wait_until: "load", timeout: 30,
  });
  // [name, url, fixtureFile, status, expectedContentStatus, expectedMethod, expectedPendingReason]
  const cases = [
    ["article", "https://fixture.test/article", "article", 200, "ok", "article", null],
    ["main", "https://fixture.test/main", "main", 200, "ok", "main", null],
    ["body-fallback", "https://fixture.test/body-fallback", "body-fallback", 200, "ok", "body", null],
    ["menu-only", "https://fixture.test/menu-only", "menu-only", 200, "empty", null, null],
    ["captcha", "https://fixture.test/captcha", "captcha", 200, "needs_user_action", null, "source_challenge"],
    ["consent", "https://fixture.test/consent", "consent", 200, "needs_user_action", null, "source_consent"],
    ["login", "https://fixture.test/login", "login", 200, "access_required", null, null],
    ["paywall", "https://fixture.test/paywall", "paywall", 200, "access_required", null, null],
    ["error-404", "https://fixture.test/error-404", "error-404", 404, "empty", null, null],
    // Review C05-R1: long error pages and long login walls must not clear
    // the article threshold before the status/login classification. The
    // extractor still sees body-level text (method "body"); the classifier
    // must refuse to publish it.
    ["error-404-long", "https://fixture.test/error-404-long", "error-404-long", 404, "empty", "body", null],
    ["soft-error", "https://fixture.test/soft-error", "soft-error", 200, "empty", "body", null],
    ["login-long", "https://fixture.test/login-long", "login-long", 200, "access_required", "body", null],
    // Review C05-R2: excluded descendants (button, aria-hidden) inside a
    // paragraph must not reappear through their parent.
    ["inline-excluded", "https://fixture.test/inline-excluded", "inline-excluded", 200, "ok", "article", null],
    ["injection", "https://fixture.test/injection", "injection", 200, "ok", "article", null],
    // pdf: body is irrelevant — the contentType gate must fire before any
    // HTML parsing; the article markup proves it is never interpreted.
    ["pdf", "https://fixture.test/doc.pdf", "article", 200, "unsupported_content", null, null],
  ];
  for (const [name, url, fixtureFile, status, expectedStatus, expectedMethod, expectedReason] of cases) {
    const body = await readFile(new URL(`../test/fixtures/reader/${fixtureFile}.html`, import.meta.url), "utf8");
    await tab.route(url, {
      status,
      contentType: name === "pdf" ? "application/pdf" : "text/html",
      body,
    });
    await tab.run(async ({ tab }, u) => { await tab.goto(u, { timeout: 30 }); }, { timeout: 45, args: [url] });
    const page = await tab.evaluate(extractReaderDocument);
    const outcome = classifyReaderDocument(page, { status });
    assert(outcome.contentStatus === expectedStatus,
      `${name}: ${outcome.contentStatus} !== ${expectedStatus}`);
    assert(outcome.method === expectedMethod,
      `${name}: method ${String(outcome.method)} !== ${String(expectedMethod)}`);
    if (expectedReason) {
      assert(outcome.pending && outcome.pending.reason === expectedReason,
        `${name}: pending reason ${outcome.pending?.reason} !== ${expectedReason}`);
    }
    output[name] = {
      contentStatus: outcome.contentStatus,
      method: outcome.method,
      paragraphCount: page.paragraphCount,
      textLen: page.text.length,
      href: page.href,
      title: page.title,
    };
    if (name === "injection") {
      const marker = "HIDDEN-C05";
      assert(page.text.includes(marker) === false,
        "hidden instruction block must not be extracted (R07)");
      assert(outcome.text.includes("rm -rf /") === true,
        "visible instruction-like text is returned as inert data (R07)");
      output[name].hiddenMarkerExcluded = true;
      output[name].inertTextIncluded = true;
    }
    if (name === "error-404-long" || name === "soft-error") {
      // The extractor may still see text above the threshold; the classifier
      // must refuse to publish it as an article.
      assert(page.paragraphCount >= 2 && page.text.length >= 300,
        `${name}: fixture must clear the article threshold to prove the gate`);
      assert(outcome.text === "", `${name}: error text is never published`);
      output[name].thresholdCleared = true;
      output[name].textNotPublished = true;
    }
    if (name === "login-long") {
      assert(page.paragraphCount >= 2 && page.text.length >= 300,
        "login-long: fixture must clear the article threshold to prove the gate");
      assert(page.hasContentLoginForm === true,
        "login-long: the password form is in the main content, not a nav region");
      assert(outcome.text === "", "login-long: wall text is never published");
      output[name].thresholdCleared = true;
      output[name].contentLoginForm = true;
    }
    if (name === "inline-excluded") {
      assert(page.text.includes("FORM_MARKER") === false,
        "button text inside a paragraph must be excluded at depth (C05-R2)");
      assert(page.text.includes("ARIA_HIDDEN_MARKER") === false,
        "aria-hidden text inside a paragraph must be excluded at depth (C05-R2)");
      assert(outcome.text.includes("bold markup") === true,
        "ordinary inline markup stays in the paragraph (C05-R2)");
      assert(outcome.text.includes("survive extraction intact") === true,
        "text around excluded descendants survives (C05-R2)");
      assert(outcome.text.includes("Read Node.js and @scope/pkg") === true,
        "punctuation joins across inline markup are not altered (C05-R2)");
      assert(outcome.text.includes("Node .js") === false,
        "no invented space before punctuation (C05-R2)");
      assert(outcome.text.includes("@ scope") === false,
        "no invented space before a slash path (C05-R2)");
      assert(page.paragraphCount === 6,
        "excluded descendants and inline markup do not split paragraphs (C05-R2)");
      assert(outcome.text.includes("readFile") === true,
        "intra-word split across a tag stays adjacent (C05-R2 round 3)");
      assert(outcome.text.includes("read File") === false,
        "no invented space inside a split word (C05-R2 round 3)");
      assert(outcome.text.includes("OpenAI") === true,
        "camel-case name across a tag stays adjacent (C05-R2 round 3)");
      assert(outcome.text.includes("Open AI") === false,
        "no invented space inside a split name (C05-R2 round 3)");
      assert(outcome.text.includes("学習内容。") === true,
        "CJK text across a tag keeps source adjacency (C05-R2 round 3)");
      output[name].inlineMarkersExcluded = true;
      output[name].inlineMarkupKept = true;
      output[name].inlineJoinsKept = true;
      output[name].intraWordJoinsKept = true;
    }
    if (name === "pdf") {
      assert(page.contentType === "application/pdf", "contentType gate sees the routed content type");
    }
    await tab.unroute();
  }
  await browser.close({ name: "c05-fixtures" });
  output.cleanup = (await browser.tabs()).filter((t) => t.name === "c05-fixtures").length === 0;
  return output;
}

// CONTRACT_02 re-check after the additive destinationUrl field: a 302 to an
// allowed_domains-blocked host must surface the full destination URL from
// the request log, and a self-redirect cycle must end with a finite result.
export async function runReaderRedirectChecks({ browser, headed = false } = {}) {
  const out = {};
  const adapter = createBrowserAdapter({
    browser,
    limits: LIMITS,
    nowMs: () => Date.now(),
    randomHex: () => "c05f1a2b3c4d5e6f",
    headedDefault: headed,
  });
  let seq = 0;
  const taskFor = () => createTask({
    id: `t_${String(++seq).padStart(16, "0")}`,
    config: { engineMode: "both" },
    limits: LIMITS,
    createdAtMs: Date.now(),
  });

  const blockedTask = taskFor();
  const blocked = await adapter.openTab(blockedTask, {
    slot: "read:main",
    url: "https://fixture.test/redir",
    allowedHosts: ["fixture.test"],
    timeoutMs: 15000,
    headed,
    routes: [
      {
        pattern: "https://fixture.test/redir",
        options: { status: 302, headers: { location: "http://127.0.0.1:1/secret" } },
      },
    ],
  });
  out.blockedRedirect = {
    ok: blocked.ok,
    code: blocked.code,
    stage: blocked.stage,
    destination: blocked.destination,
    destinationUrl: blocked.destinationUrl,
    blockedRequests: blocked.blockedRequests,
    tabsAfter: (await browser.tabs()).filter((t) => String(t.name).startsWith("ompbs-")).length,
  };
  assert(blocked.ok === false && blocked.code === "navigation_blocked" && blocked.stage === "redirect",
    `blocked redirect: ${blocked.code}/${blocked.stage}`);
  assert(blocked.destination === "http://127.0.0.1:1", `destination origin: ${blocked.destination}`);
  assert(blocked.destinationUrl === "http://127.0.0.1:1/secret",
    `destinationUrl: ${blocked.destinationUrl}`);
  assert(blocked.blockedRequests === 1, `blockedRequests: ${blocked.blockedRequests}`);

  const cycleTask = taskFor();
  const cycle = await adapter.openTab(cycleTask, {
    slot: "read:main",
    url: "https://fixture.test/cycle",
    allowedHosts: ["fixture.test"],
    timeoutMs: 15000,
    headed,
    routes: [
      {
        pattern: "https://fixture.test/cycle",
        options: { status: 302, headers: { location: "https://fixture.test/cycle" } },
      },
    ],
  });
  out.selfRedirectCycle = {
    ok: cycle.ok,
    code: cycle.code,
    timeout: cycle.timeout,
    error: cycle.error?.code ?? null,
    tabsAfter: (await browser.tabs()).filter((t) => String(t.name).startsWith("ompbs-")).length,
  };
  assert(cycle.ok === false, "a self-redirect cycle must not succeed");
  assert(cycle.code === "timeout" || cycle.code === "runtime_error" || cycle.code === "navigation_blocked",
    `cycle ends with a finite, mapped outcome: ${cycle.code}`);

  return out;
}

// Reproduction only: exactly one ordinary live search (both engines); reads
// follow within the task budget. If any stage pauses (consent/CAPTCHA), the
// facade API plus the pending context is returned for explicit
// user-driven resume — never call this as an automatic retry.
//
// Flow: search(both) -> read one direct result (R00) -> optionally read an
// unresolved /goto result (probe path) -> cursor fragment from the first
// successful read (R03, no new tab) -> close.
export async function runReaderLive({ browser, query, limitPerEngine = 5 }) {
  const api = readerFacade(browser);
  const out = {
    queryFingerprint: fingerprint(query),
    stage: "search",
  };

  const search = await api.search({ query, limitPerEngine });
  out.search = search;
  if (search.status === "needs_user_action") {
    out.pending = search.pending ?? null;
    out.note = "search paused for manual action; act in the visible tab, then resume via the returned API";
    return { ...out, api };
  }
  if (search.status !== "ok" && search.status !== "partial") {
    await api.close({ taskId: search.taskId });
    return { ...out, api: null };
  }

  const results = search.results ?? [];
  const direct = results.find((r) => r.urlStatus === "direct" && r.sourceId);
  const unresolved = results.find((r) => r.urlStatus === "unresolved" && r.sourceId);
  out.resultsSummary = results.map((r) => ({
    rank: r.rank,
    engine: r.engine,
    title: r.title,
    urlStatus: r.urlStatus,
  }));

  let primary = null;
  if (direct) {
    const read = await api.read({ taskId: search.taskId, sourceId: direct.sourceId });
    out.directRead = {
      status: read.status,
      contentStatus: read.contentStatus ?? null,
      extractionMethod: read.extractionMethod ?? null,
      title: read.title ?? null,
      requestedUrl: read.requestedUrl ?? null,
      observedUrl: read.observedUrl ?? null,
      textLen: typeof read.text === "string" ? read.text.length : 0,
      textHead: typeof read.text === "string" ? read.text.slice(0, 160) : "",
      nextCursor: read.nextCursor ?? null,
      error: read.error ? { code: read.error.code, message: read.error.message } : null,
    };
    if (read.status === "needs_user_action") {
      out.stage = "read-direct";
      out.pending = read.pending ?? null;
      out.note = "read paused for manual action (challenge/consent); act in the visible tab, then resume via the returned API";
      return { ...out, api };
    }
    if (read.status === "ok" && typeof read.text === "string") {
      primary = { sourceId: direct.sourceId, text: read.text, nextCursor: read.nextCursor ?? null };
    }
  } else {
    out.directRead = null;
    out.note = "no direct result in the live search; only the probe path was attempted";
  }

  if (unresolved) {
    const read = await api.read({ taskId: search.taskId, sourceId: unresolved.sourceId });
    out.probeRead = {
      status: read.status,
      contentStatus: read.contentStatus ?? null,
      extractionMethod: read.extractionMethod ?? null,
      title: read.title ?? null,
      requestedUrl: read.requestedUrl ?? null,
      observedUrl: read.observedUrl ?? null,
      textLen: typeof read.text === "string" ? read.text.length : 0,
      textHead: typeof read.text === "string" ? read.text.slice(0, 160) : "",
      error: read.error ? { code: read.error.code, message: read.error.message } : null,
    };
    if (read.status === "needs_user_action") {
      out.stage = "read-probe";
      out.pending = read.pending ?? null;
      out.note = "probe read paused for manual action; act in the visible tab, then resume via the returned API";
      return { ...out, api };
    }
  } else {
    out.probeRead = null;
  }

  // R03: a cursor fragment of the first successful read — no new tab, no
  // new goto; the tab count must not change.
  if (primary && primary.nextCursor) {
    const tabsBefore = (await browser.tabs()).length;
    const fragment = await api.read({
      taskId: search.taskId,
      sourceId: primary.sourceId,
      cursor: primary.nextCursor,
    });
    const tabsAfter = (await browser.tabs()).length;
    out.cursorFragment = {
      status: fragment.status,
      contentStatus: fragment.contentStatus ?? null,
      textLen: typeof fragment.text === "string" ? fragment.text.length : 0,
      nextCursor: fragment.nextCursor ?? null,
      tabsUnchanged: tabsBefore === tabsAfter,
    };
    if (fragment.status === "needs_user_action") {
      out.stage = "read-cursor";
      out.pending = fragment.pending ?? null;
      out.note = "cursor read paused for manual action; resume via the returned API";
      return { ...out, api };
    }
  } else {
    out.cursorFragment = primary ? null : "no successful primary read to fragment";
  }

  const closeResult = await api.close({ taskId: search.taskId });
  out.close = { status: closeResult.status, cleanup: closeResult.cleanup ?? null };
  out.api = null;
  return out;
}
