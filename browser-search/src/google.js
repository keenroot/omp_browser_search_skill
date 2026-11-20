import { resolveGoogleHref } from "./google-url.js";
import { normalizeDisplayText } from "./text.js";
import { LIMITS } from "./version.js";

export function googleSearchUrl(query) {
  const url = new URL("https://www.google.com/search");
  url.searchParams.set("q", query);
  return url.href;
}

// The only automatic consent action is a single, unambiguous "reject all"
// click. The label set is observation-based: German was observed live in
// CONTRACT_00 (buttons "Alle ablehnen"/"Alle akzeptieren"), English is the
// documented Google label for the same action. Recognition requires the exact
// trimmed text to appear exactly once among the candidate buttons; anything
// else is a manual pause. "Accept all" is never clicked.
export const GOOGLE_REJECT_ALL_LABELS = Object.freeze(["Alle ablehnen", "Reject all"]);

// Unambiguous means exactly ONE recognized reject-all target among ALL
// candidate buttons: two different recognized labels (e.g. a localized and
// an English clone), or any label appearing twice, is a manual pause.
export function findRejectAllLabel(buttonTexts) {
  if (!Array.isArray(buttonTexts)) {
    return null;
  }
  const recognized = buttonTexts
    .map((text) => Array.from(String(text ?? "").trim()).join(""))
    .filter((text) => GOOGLE_REJECT_ALL_LABELS.includes(text));
  return recognized.length === 1 ? recognized[0] : null;
}

// Fixed in-page program. Arguments (all primitives, serialized by evaluate):
// the operation's query and the document key captured by the snapshot
// (href + timeOrigin). At the moment of the action it re-confirms, in this
// order, using the same candidate set, normalization and label set as the
// snapshot: (1) the verified document is still the current one, (2) the page
// is still the expected consent page for the operation, (3) on a /search page
// it is still bound to the operation's exact query, (4) the consent structure
// is still present, (5) exactly one recognized reject-all target exists
// across the FULL candidate set (no cap: an unverifiable set is a manual
// pause, never a click on a partial view). Clicks at most one button.
export function clickConsentReject(expectedQuery, snapshotHref, snapshotTimeOrigin) {
  // Closure-free: this program is serialized into the page, so the label set
  // is inlined here (the same fixed constants as GOOGLE_REJECT_ALL_LABELS).
  const norm = (value) => Array.from(String(value ?? "").trim()).join("");
  const labels = new Set(["Alle ablehnen", "Reject all"]);
  // (1) Document identity: an in-page URL swap (e.g. pushState between the
  // snapshot and this action) must not inherit the snapshot's approval.
  if (location.href !== snapshotHref || performance.timeOrigin !== snapshotTimeOrigin) {
    return { found: 0, clicked: false, reason: "document_changed" };
  }
  const onConsentPage =
    location.origin === "https://consent.google.com" ||
    ((location.origin === "https://www.google.com" || location.origin === "https://google.com") &&
      location.pathname === "/search");
  if (!onConsentPage) {
    return { found: 0, clicked: false, reason: "wrong_page" };
  }
  // (3) Search binding: on a /search page the query must still be the
  // operation's. The consent-dedicated host carries no q parameter; its
  // binding is the host itself (verified against the operation before the
  // click was dispatched).
  if (location.origin !== "https://consent.google.com") {
    let q = null;
    try {
      q = new URLSearchParams(location.search).get("q");
    } catch {
      q = null;
    }
    if (q !== expectedQuery) {
      return { found: 0, clicked: false, reason: "query_mismatch" };
    }
  }
  let hasConsentMarker = false;
  try {
    hasConsentMarker = document.querySelector(
      'iframe[src*="consent"], form[action*="consent"], [data-consent], [role="dialog"][aria-label*="consent" i], [role="dialog"][aria-label*="privacy" i]',
    ) !== null;
  } catch {
    hasConsentMarker = false;
  }
  if (!hasConsentMarker) {
    return { found: 0, clicked: false, reason: "no_consent_marker" };
  }
  // (5) Full candidate set: uniqueness is verified over every candidate
  // element in the document, so a second recognized target beyond any cap
  // makes the action ambiguous.
  const candidates = Array.from(
    document.querySelectorAll('button, a[role="button"], [role="button"], input[type="submit"]'),
  );
  const recognized = candidates.filter((el) => labels.has(norm(el.textContent || el.value)));
  if (recognized.length !== 1) {
    return { found: recognized.length, clicked: false, reason: recognized.length ? "ambiguous" : "not_found" };
  }
  recognized[0].click();
  return { found: 1, clicked: true, reason: "ok" };
}

// The search page of the operation's original query: the only page on which
// a successful result ("ok") or a confirmed empty result may be declared.
// https without credentials or port, the engine host (www or apex), the
// /search path, and the exact query. Extra parameters (e.g. &sei=<token>,
// observed live) are allowed.
export function isBoundSearchPage(href, query) {
  if (typeof query !== "string" || query.length === 0) return false;
  let url;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (url.hostname !== "www.google.com" && url.hostname !== "google.com") return false;
  return url.pathname === "/search" && url.searchParams.get("q") === query;
}

// Expected pages for the consent auto-action, checked before the click is
// dispatched: the consent-dedicated host (any path) or the engine search
// page bound to this operation's exact query. Anything else — settings,
// other paths, another query — gets no automatic click.
export function isExpectedConsentPage(href, query) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (url.hostname === "consent.google.com") return true;
  return isBoundSearchPage(href, query);
}

// A fixed, closure-free DOM program, used unchanged on live and fixture pages.
// Organic results use result-table rows or the observed div-card title
// structure within #rso. Text is bounded before the browser boundary.
export function extractGoogleDocument() {
  const has = (selector) => {
    try {
      return document.querySelector(selector) !== null;
    } catch {
      return false;
    }
  };
  const bounded = (value, size) => Array.from(String(value ?? "")).slice(0, size).join("");
  const AD_LABELS = new Set(["Реклама", "Реклама.", "Ad", "Sponsored", "Anzeige", "Annonce"]);
  const adLabelIn = (node) => Array.from(node.querySelectorAll("span, div, a")).some(
    (el) => el.children.length === 0 && AD_LABELS.has((el.textContent || "").trim()),
  );
  const cards = [];
  let malformedCards = 0;
  // Total row count (uncapped) is a structure signal: rows that exist but
  // yield no card mean the card markup changed, not an empty result set.
  const tableRows = document.querySelectorAll("#rso tr");
  const rowsTotal = tableRows.length;
  const rows = Array.from(tableRows).slice(0, 64);
  for (const row of rows) {
    if (row.closest('[aria-hidden="true"], [data-text-ad="true"]')) continue;
    if (adLabelIn(row)) continue;
    const heading = row.querySelector("h3");
    if (!heading) continue;
    const title = heading.querySelector("a[href]");
    if (!title || !title.textContent?.trim()) {
      malformedCards += 1;
      continue;
    }
    const href = title.getAttribute("href");
    // Snippet is structural, not class-based: the first following sibling of
    // the heading that holds text and no links.
    let snippet = "";
    let sibling = heading.nextElementSibling;
    while (sibling) {
      const text = (sibling.textContent || "").trim();
      if (text && !sibling.querySelector("a")) {
        snippet = text;
        break;
      }
      sibling = sibling.nextElementSibling;
    }
    cards.push({
      title: bounded(title.textContent, 300),
      href: bounded(href, 2049),
      snippet: bounded(snippet, 400),
    });
  }
  const divCards = document.querySelectorAll("#rso .MjjYud");
  if (rowsTotal === 0) {
    // Live 2026-11-21: the anchor wraps the heading inside the card's
    // .yuRUbf title block. Generic div headings and carousel items are
    // insufficient evidence of an organic result.
    for (const card of Array.from(divCards).slice(0, 64)) {
      if (card.closest('[aria-hidden="true"], [data-text-ad="true"], #tads, #tadsb, g-scrolling-carousel')) continue;
      if (adLabelIn(card)) continue;
      const titleBlock = card.querySelector(".yuRUbf");
      if (titleBlock?.closest(".MjjYud") !== card) continue;
      const heading = titleBlock.querySelector("a[href] h3");
      const link = heading?.closest("a[href]");
      const title = heading?.innerText?.trim() ?? "";
      const href = link?.getAttribute("href")?.trim() ?? "";
      if (!link || !titleBlock.contains(link) || !href || !title ||
          heading.closest('[aria-hidden="true"]') ||
          (typeof heading.checkVisibility === "function" && !heading.checkVisibility())) {
        malformedCards += 1;
        continue;
      }
      cards.push({ title: bounded(title, 300), href: bounded(href, 2049), snippet: "" });
    }
  }
  const bodyText =
    document.body && typeof document.body.innerText === "string" ? document.body.innerText : "";
  // Full candidate set (no cap), identical to the in-page click program:
  // reject-all uniqueness must be verifiable over every button on the page.
  const buttonTexts = Array.from(
    document.querySelectorAll('button, a[role="button"], [role="button"], input[type="submit"]'),
  )
    .map((el) => bounded((el.textContent || el.value || "").trim(), 40))
    .filter(Boolean);
  const hasRso = has("#rso");
  const hasChallengeWidget = has(
    '#captcha-form, form[action*="/sorry"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .g-recaptcha, #recaptcha, [data-sitekey], #challenge-form, form[action*="challenge"], form[action*="anomaly"], input[name="g-recaptcha-response"], input[name="cf-turnstile-response"]',
  );
  const hasConsentWidget = has(
    'iframe[src*="consent"], form[action*="consent"], [data-consent], [role="dialog"][aria-label*="consent" i], [role="dialog"][aria-label*="privacy" i]',
  );
  const consentOrigin = location.origin === "https://consent.google.com";
  // Text heuristics for a challenge screen apply only where the text IS the
  // page: not on a SERP (organic snippets may quote such phrases) and not on
  // a consent screen. Route (/sorry) and structural widget signals stay
  // authoritative everywhere.
  const hasUnusualTraffic =
    !hasRso && !hasConsentWidget && !consentOrigin &&
    /unusual traffic|checking your browser|access denied|verify you are human/i.test(
      (document.title || "") + "\n" + bodyText.slice(0, 2000),
    );
  // Positive empty-state sign, STRUCTURAL (C04-R2, 3rd+4th reviews): the
  // documented classic no-results phrasing must be VISIBLE text INSIDE a
  // visible dedicated empty-state block — the classic #noarticles container
  // or a no-results semantic id/class. Container visibility does not prove
  // message visibility: a hidden descendant (display:none) inside a visible
  // block is not a marker. Visible text: Chromium's innerText (rendered
  // text, display:none descendants excluded); a DOM without innerText falls
  // back to a subtree walk that keeps only elements passing checkVisibility()
  // (no signal = visible); a DOM with neither signal uses textContent (no
  // visibility information, treated as visible). The phrase is never taken
  // from the page title, hidden text (scripts, display:none), or arbitrary
  // result markup (table rows or div cards, whatever their container shape):
  // cards and snippets quote arbitrary text and must never mark the page
  // empty. The classifier additionally requires rowsTotal === 0. The 2026
  // layout live-probed 2026-11-18 (RU and EN) shows neither this text nor
  // such a block, so a real empty on that layout degrades to markup_changed
  // instead of a guess; a language or structure miss never produces a false
  // empty.
  const EMPTY_BLOCK_SELECTOR =
    '#noarticles, [id*="no-results"], [class*="no-results"], [id*="no_results"], [class*="no_results"]';
  const EMPTY_PHRASE =
    /did not match any documents|не найдено ни одного документа|keine Dokumente gefunden|n'a correspondu à aucun document|no coincidía con ningún documento|non corrispondeva a nessun documento/i;
  function collectVisibleText(el, out) {
    const children = el.childNodes;
    for (let i = 0; children && i < children.length; i += 1) {
      const child = children[i];
      if (!child) continue;
      if (child.nodeType === 3) { // text node
        const t = (child.nodeValue || "").trim();
        if (t) out.push(t);
      } else if (child.nodeType === 1) { // element node
        const visible = typeof child.checkVisibility === "function" ? child.checkVisibility() : true;
        if (visible) collectVisibleText(child, out);
      }
    }
  }
  function blockVisibleText(block) {
    if (typeof block.innerText === "string") return block.innerText;
    if (block.childNodes && block.childNodes.length > 0) {
      const parts = [];
      collectVisibleText(block, parts);
      return parts.join(" ");
    }
    return block.textContent || "";
  }
  let hasEmptyMarker = false;
  for (const block of Array.from(document.querySelectorAll(EMPTY_BLOCK_SELECTOR))) {
    const visible = typeof block.checkVisibility === "function" ? block.checkVisibility() : true;
    if (!visible) continue;
    if (EMPTY_PHRASE.test(blockVisibleText(block).replace(/\s+/g, " "))) {
      hasEmptyMarker = true;
      break;
    }
  }
  return {
    href: bounded(location.href, 12000),
    timeOrigin: performance.timeOrigin,
    readyState: document.readyState,
    cards,
    malformedCards,
    rowsTotal,
    divCardsTotal: divCards.length,
    hasRso,
    onSorryPath: location.pathname.startsWith("/sorry"),
    hasChallengeWidget,
    hasUnusualTraffic,
    hasConsentWidget,
    consentOrigin,
    hasEmptyMarker,
    buttonTexts,
  };
}

const CHALLENGE_INSTRUCTION =
  "Complete the reCAPTCHA challenge in the visible browser tab, then call resume with the pending operationId.";
const CONSENT_INSTRUCTION =
  "Choose the required consent option in the visible browser tab, then call resume with the pending operationId.";

// Successful output ("ok") and confirmed empty output are restricted to the
// search page of the operation's original query (isBoundSearchPage). A page
// that is only suitable for consent handling — e.g. a rendered SERP on the
// consent-dedicated host — is never accepted as a terminal search result.
export function classifyGoogleDocument(page, limit, query) {
  const p = page !== null && typeof page === "object" ? page : {};
  const boundSearchPage = isBoundSearchPage(p.href, query);
  if (p.onSorryPath === true || p.hasUnusualTraffic === true || p.hasChallengeWidget === true) {
    return { status: "needs_user_action", results: [], pending: {
      reason: p.onSorryPath === true ? "google_sorry_challenge" : "explicit_challenge_widget",
      instruction: CHALLENGE_INSTRUCTION,
    } };
  }
  // The consent-dedicated host is a consent screen on any of its pages,
  // with or without rendered result rows: it is not the search page of the
  // original query, so results found there are not a terminal outcome.
  if (p.hasConsentWidget === true || p.consentOrigin === true) {
    return { status: "needs_user_action", results: [], pending: {
      reason: "explicit_consent_widget",
      instruction: CONSENT_INSTRUCTION,
    } };
  }
  if (p.cards?.length) {
    if (!boundSearchPage) {
      return { status: "markup_changed", results: [], error: {
        code: "markup_changed",
        message: "Google result cards were found, but the page is not the search page of the original query",
      } };
    }
    return { status: "ok", extractedCount: p.cards.length,
      results: p.cards.slice(0, limit).map((card, index) => ({
        title: normalizeDisplayText(card.title, LIMITS.titleMaxChars).text,
        snippet: normalizeDisplayText(card.snippet, LIMITS.snippetMaxChars).text,
        ...resolveGoogleHref(card.href),
        rank: index + 1,
      })),
    };
  }
  // Empty requires: the positive documented no-results marker (verified by
  // the extractor inside a VISIBLE dedicated empty-state block — never the
  // page title, hidden text, or result cards), no result rows or div cards, and
  // the search page of the original query. An empty/underloaded container
  // or a missing container is a markup change, never a guess of "empty".
  if (p.hasEmptyMarker === true && (p.rowsTotal ?? 0) === 0 &&
      (p.divCardsTotal ?? 0) === 0 && boundSearchPage) {
    return { status: "empty", extractedCount: 0, results: [] };
  }
  return { status: "markup_changed", results: [], error: {
    code: "markup_changed",
    message:
      (p.hasRso === true && p.rowsTotal > 0
        ? "Google result rows exist but none matched the expected card structure"
        : "Google organic result rows, the result container, or a confirmed empty-state marker were not found"),
  } };
}

function failure(code) {
  const status = code === "timeout" || code === "budget_exhausted" ? code : "navigation_error";
  return { status, results: [], error: { code, message: `Google ${status}` } };
}

function deadlineCall(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), Math.max(1, ms));
  })]).finally(() => clearTimeout(timer));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function createGoogleAdapter() {
  const slot = "search:google";
  async function execute(ctx, resume) {
    const adapter = ctx.browserAdapter;
    if (!adapter?.available || !ctx.browser) return failure("adapter_unavailable");
    const deadline = Math.min(Date.now() + Math.max(0, ctx.remainingMs ?? 0),
      Number.isFinite(ctx.deadlineAtMs) ? ctx.deadlineAtMs : Infinity);
    const remaining = () => Math.max(0, deadline - Date.now());
    let keep = false;
    // Monotonic across the whole operation: the flag is initialized from
    // the persisted pendingState and, once set, every subsequent pause
    // carries it forward, so a resume after a performed auto-click can
    // only re-read state, never re-click.
    let consentClicked = resume && ctx.state?.consentClicked === true;
    try {
      if (remaining() < 1000) return failure("budget_exhausted");
      let record;
      const limit = resume ? ctx.state?.limit : ctx.limit;
      if (resume) {
        record = ctx.task.browser.tabs.get(slot);
        const checked = await adapter.verifyRecord(ctx.task, record);
        if (!checked.ok) return failure(checked.code);
      } else {
        const opened = await adapter.openTab(ctx.task, {
          slot, url: googleSearchUrl(ctx.query),
          allowedHosts: ["google.com", "www.google.com", "consent.google.com"],
          kind: "search", timeoutMs: Math.min(30000, remaining()),
        });
        if (!opened.ok) return failure(opened.code);
        record = opened.record;
      }
      const waitDeadline = Math.min(deadline, Date.now() + 10000);
      // After a manual continuation the challenge/consent may have navigated;
      // the engine host and the search query still have to belong to this
      // operation. Never submit or re-click on resume.
      const query = resume ? ctx.state?.query : ctx.query;
      while (true) {
        if (remaining() < 1) return failure("timeout");
        const page = await deadlineCall(
          ctx.browser.tab(record.name).evaluate(extractGoogleDocument),
          Math.min(10000, remaining()),
        );
        const documentKey = `${page.href}|${page.timeOrigin}`;
        const outcome = classifyGoogleDocument(page, limit, query);
        if (outcome.status === "needs_user_action") {
          const isConsent = outcome.pending.reason === "explicit_consent_widget";
          // Before dispatching the auto-click: the page must still be the
          // expected one for this operation (its search URL or the consent
          // host) and the snapshot must carry exactly one recognized
          // reject-all target across its full candidate set. The in-page
          // program re-confirms the document identity, the page, the search
          // binding, the consent marker and the unique target at the moment
          // of the action. Any miss is a manual pause, never a click.
          if (isConsent && !consentClicked) {
            const label = findRejectAllLabel(page.buttonTexts);
            if (label && isExpectedConsentPage(page.href, query)) {
              let clicked = false;
              try {
                const result = await deadlineCall(
                  ctx.browser.tab(record.name).evaluate(
                    clickConsentReject, query, page.href, page.timeOrigin,
                  ),
                  Math.min(10000, remaining()),
                );
                clicked = result && result.clicked === true;
              } catch {
                // The click call ended without a result: either the click
                // executed and destroyed the evaluation context, or it failed
                // for an unknown reason. Both are indeterminate — record the
                // click as performed so the same operation can never
                // auto-retry, and let the loop re-read the page state.
                clicked = true;
              }
              if (clicked) {
                consentClicked = true;
                await sleep(Math.min(700, Math.max(0, remaining())));
                continue;
              }
            }
          }
          keep = true;
          return { ...outcome, pendingState: { slot, documentKey, limit, query, consentClicked } };
        }
        // The wait window can cover an in-flight consent redirect: the
        // consent host is an expected page for this operation as well. A
        // terminal outcome is only reached on the search page of the
        // original query (apex or www); anything else is a page change.
        if (!isBoundSearchPage(page.href, query) && !isExpectedConsentPage(page.href, query)) {
          return failure("page_changed");
        }
        if (outcome.status === "ok") return outcome;
        // Zero rows may be transient (async rendering); confirm at the
        // bounded wait deadline before declaring empty or markup_changed.
        // When the wait deadline is the operation deadline (waitDeadline =
        // min(deadline, now + 10s)), a classification produced exactly on
        // the boundary is not published: the stage budget is spent and the
        // outcome is timeout (CONTRACT_05 review, google boundary).
        if (Date.now() >= waitDeadline) {
          return remaining() <= 0 ? failure("timeout") : outcome;
        }
        await sleep(Math.min(250, Math.max(0, waitDeadline - Date.now())));
      }
    } catch (cause) {
      return failure(/timeout|timed out/i.test(String(cause?.message ?? cause)) ? "timeout" : "runtime_error");
    } finally {
      if (!keep) await adapter.closeSlot(ctx.task, slot);
    }
  }
  return { engine: "google", search: (ctx) => execute(ctx, false), resume: (ctx) => execute(ctx, true) };
}
