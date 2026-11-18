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

export function findRejectAllLabel(buttonTexts) {
  if (!Array.isArray(buttonTexts)) {
    return null;
  }
  const exact = (label) =>
    buttonTexts.filter((text) => String(text ?? "").trim() === label).length === 1;
  for (const label of GOOGLE_REJECT_ALL_LABELS) {
    if (exact(label)) {
      return label;
    }
  }
  return null;
}

// Fixed in-page program. The label argument is a constant from the observed
// set above, never page data. Clicks at most one uniquely identified button.
export function clickConsentReject(label) {
  const norm = (value) => Array.from(String(value ?? "")).join("");
  const wanted = norm(label);
  const candidates = Array.from(
    document.querySelectorAll('button, a[role="button"], [role="button"], input[type="submit"]'),
  );
  const matches = candidates.filter(
    (el) => norm(el.textContent) === wanted || norm(el.value) === wanted,
  );
  if (matches.length !== 1) {
    return { found: matches.length, clicked: false };
  }
  matches[0].click();
  return { found: 1, clicked: true };
}

// A fixed, closure-free DOM program, used unchanged on live and fixture pages.
// Organic results are the result-table rows of #rso whose heading carries the
// result link. The AI answer, related/suggestion blocks, carousels, maps and
// ads are not table rows (live-observed 2026-11-18) and are never harvested.
// Ad rows are excluded by explicit ad markers. Text is bounded before the
// browser boundary.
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
  const cards = [];
  let malformedCards = 0;
  const rows = Array.from(document.querySelectorAll("#rso tr")).slice(0, 64);
  for (const row of rows) {
    if (row.closest('[aria-hidden="true"], [data-text-ad="true"]')) continue;
    const adLabel = Array.from(row.querySelectorAll("span, div, a")).some(
      (el) => el.children.length === 0 && AD_LABELS.has((el.textContent || "").trim()),
    );
    if (adLabel) continue;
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
  const bodyText =
    document.body && typeof document.body.innerText === "string" ? document.body.innerText : "";
  const buttonTexts = Array.from(
    document.querySelectorAll('button, a[role="button"], [role="button"], input[type="submit"]'),
  )
    .slice(0, 16)
    .map((el) => bounded(el.textContent || el.value, 40))
    .filter(Boolean);
  return {
    href: bounded(location.href, 12000),
    timeOrigin: performance.timeOrigin,
    readyState: document.readyState,
    cards,
    malformedCards,
    hasRso: has("#rso"),
    onSorryPath: location.pathname.startsWith("/sorry"),
    hasChallengeWidget: has(
      '#captcha-form, form[action*="/sorry"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .g-recaptcha, #recaptcha, [data-sitekey], #challenge-form, form[action*="challenge"], form[action*="anomaly"], input[name="g-recaptcha-response"], input[name="cf-turnstile-response"]',
    ),
    hasUnusualTraffic: /unusual traffic|checking your browser|access denied|verify you are human/i.test(
      (document.title || "") + "\n" + bodyText.slice(0, 2000),
    ),
    hasConsentWidget: has(
      'iframe[src*="consent"], form[action*="consent"], [data-consent], [role="dialog"][aria-label*="consent" i], [role="dialog"][aria-label*="privacy" i]',
    ),
    consentOrigin: location.origin === "https://consent.google.com",
    buttonTexts,
  };
}

const CHALLENGE_INSTRUCTION =
  "Complete the reCAPTCHA challenge in the visible browser tab, then call resume with the pending operationId.";
const CONSENT_INSTRUCTION =
  "Choose the required consent option in the visible browser tab, then call resume with the pending operationId.";

export function classifyGoogleDocument(page, limit) {
  const p = page !== null && typeof page === "object" ? page : {};
  if (p.onSorryPath === true || p.hasUnusualTraffic === true || p.hasChallengeWidget === true) {
    return { status: "needs_user_action", results: [], pending: {
      reason: p.onSorryPath === true ? "google_sorry_challenge" : "explicit_challenge_widget",
      instruction: CHALLENGE_INSTRUCTION,
    } };
  }
  if (p.consentOrigin === true || p.hasConsentWidget === true) {
    return { status: "needs_user_action", results: [], pending: {
      reason: "explicit_consent_widget",
      instruction: CONSENT_INSTRUCTION,
    } };
  }
  if (p.cards?.length) {
    return { status: "ok", extractedCount: p.cards.length,
      results: p.cards.slice(0, limit).map((card, index) => ({
        title: normalizeDisplayText(card.title, LIMITS.titleMaxChars).text,
        snippet: normalizeDisplayText(card.snippet, LIMITS.snippetMaxChars).text,
        ...resolveGoogleHref(card.href),
        rank: index + 1,
      })),
    };
  }
  // A validated SERP without any result row (live-observed zero-results
  // shape: AI/suggestion blocks only) is empty. A missing container or rows
  // whose shape is not the expected one is markup change, not empty.
  if (p.hasRso === true && !(p.malformedCards > 0)) {
    return { status: "empty", extractedCount: 0, results: [] };
  }
  return { status: "markup_changed", results: [], error: {
    code: "markup_changed",
    message: "Google organic result rows or the result container were not found",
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
    let consentClicked = false;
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
        const outcome = classifyGoogleDocument(page, limit);
        if (outcome.status === "needs_user_action") {
          const isConsent = outcome.pending.reason === "explicit_consent_widget";
          if (isConsent && !consentClicked) {
            const label = findRejectAllLabel(page.buttonTexts);
            if (label) {
              consentClicked = true;
              let clicked = false;
              try {
                const result = await deadlineCall(
                  ctx.browser.tab(record.name).evaluate(clickConsentReject, label),
                  Math.min(10000, remaining()),
                );
                clicked = result && result.clicked === true;
              } catch (cause) {
                // A successful reject click usually navigates away and
                // destroys the evaluation context.
                clicked = /context|navigat|destroyed/i.test(String(cause?.message ?? cause));
              }
              if (clicked) {
                await sleep(Math.min(700, Math.max(0, remaining())));
                continue;
              }
            }
          }
          keep = true;
          return { ...outcome, pendingState: { slot, documentKey, limit, query } };
        }
        const url = new URL(page.href);
        if (url.origin !== "https://www.google.com" || url.pathname !== "/search" ||
            url.searchParams.get("q") !== query) {
          return failure("page_changed");
        }
        if (outcome.status === "ok") return outcome;
        // Zero rows may be transient (async rendering); confirm at the
        // bounded wait deadline before declaring empty or markup_changed.
        if (Date.now() >= waitDeadline) return outcome;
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
