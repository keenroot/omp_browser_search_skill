import { detectManualAction, isManualPause } from "./detectors.js";
import { resolveDdgHref } from "./duckduckgo-url.js";
import { normalizeDisplayText } from "./text.js";
import { LIMITS } from "./version.js";

export function ddgSearchUrl(query) {
  const url = new URL("https://duckduckgo.com/");
  url.searchParams.set("q", query);
  return url.href;
}

// A fixed, closure-free DOM program, used unchanged on live and fixture pages.
// Never harvest all links: sitelinks, menus, ads and related searches are not
// organic cards. Text is bounded before crossing the browser boundary.
export function extractDdgDocument() {
  const has = (selector) => document.querySelector(selector) !== null;
  const bounded = (value, size) => Array.from(String(value ?? "")).slice(0, size).join("");
  const cards = [];
  let malformedCards = 0;
  const containers = Array.from(document.querySelectorAll('article[data-testid="result"]')).slice(0, 64);
  for (const card of containers) {
    if (card.closest('[data-testid="ad"], [data-testid="ad-result"], .result--ad') ||
        card.querySelector('a[href*="duckduckgo.com/y.js?"]')) continue;
    const title = card.querySelector('h2 a[data-testid="result-title-a"]');
    if (!title || !title.textContent?.trim() || !title.hasAttribute("href")) {
      malformedCards += 1;
      continue;
    }
    const href = title.getAttribute("href");
    // Do not truncate an overlong URL into a usable destination.
    cards.push({
      title: bounded(title.textContent, 300),
      href: bounded(href, 2049),
      snippet: bounded(card.querySelector('[data-result="snippet"]')?.textContent, 400),
    });
  }
  const empty = document.querySelector(".no-results");
  return {
    href: bounded(location.href, 12000),
    timeOrigin: performance.timeOrigin,
    readyState: document.readyState,
    cards, malformedCards,
    empty: Boolean(empty && /^No results (?:found for|\.)/i.test(empty.textContent.trim())),
    hasChallengeWidget: has('#challenge-form, #anomaly-modal, .anomaly-modal, .g-recaptcha, .h-captcha, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], input[name="cf-turnstile-response"]'),
    hasChallengeForm: has('form[action*="challenge"], form[action*="anomaly"]'),
    hasConsentWidget: has('form[action*="consent"], [data-consent], iframe[src*="consent"], [role="dialog"][aria-label*="consent" i]'),
    hasBlockedMarker: /access denied|unusual traffic|checking your browser/i.test(document.title),
  };
}

export function classifyDdgDocument(page, limit) {
  const manual = detectManualAction(page);
  if (isManualPause(manual.state)) {
    return { status: "needs_user_action", results: [], pending: {
      reason: manual.reason, instruction: manual.instruction,
    } };
  }
  if (manual.state === "unrecognized") {
    return { status: "blocked", results: [], error: {
      code: "unrecognized_page", message: "DuckDuckGo returned an unrecognized blocked page",
    } };
  }
  if (page.cards?.length) {
    return { status: "ok", extractedCount: page.cards.length,
      results: page.cards.slice(0, limit).map((card, index) => ({
        title: normalizeDisplayText(card.title, LIMITS.titleMaxChars).text,
        snippet: normalizeDisplayText(card.snippet, LIMITS.snippetMaxChars).text,
        ...resolveDdgHref(card.href), rank: index + 1,
      })),
    };
  }
  if (page.empty === true && !page.malformedCards) {
    return { status: "empty", extractedCount: 0, results: [] };
  }
  return { status: "markup_changed", results: [], error: {
    code: "markup_changed", message: "DuckDuckGo organic cards or explicit empty state were not found",
  } };
}

function failure(code) {
  const status = code === "timeout" || code === "budget_exhausted" ? code : "navigation_error";
  return { status, results: [], error: { code, message: `DuckDuckGo ${status}` } };
}

function deadlineCall(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), Math.max(1, ms));
  })]).finally(() => clearTimeout(timer));
}

export function createDuckDuckGoAdapter() {
  const slot = "search:duckduckgo";
  async function execute(ctx, resume) {
    const adapter = ctx.browserAdapter;
    if (!adapter?.available || !ctx.browser) return failure("adapter_unavailable");
    const deadline = Math.min(Date.now() + Math.max(0, ctx.remainingMs ?? 0),
      Number.isFinite(ctx.deadlineAtMs) ? ctx.deadlineAtMs : Infinity);
    const remaining = () => Math.max(0, deadline - Date.now());
    let keep = false;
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
          slot, url: ddgSearchUrl(ctx.query), allowedHosts: ["duckduckgo.com"],
          kind: "search", timeoutMs: Math.min(30000, remaining()),
        });
        if (!opened.ok) return failure(opened.code);
        record = opened.record;
      }
      const waitDeadline = Math.min(deadline, Date.now() + 10000);
      while (true) {
        if (remaining() < 1) return failure("timeout");
        const page = await deadlineCall(
          ctx.browser.tab(record.name).evaluate(extractDdgDocument),
          Math.min(10000, remaining()),
        );
        const url = new URL(page.href);
        if (url.origin !== "https://duckduckgo.com") {
          return failure("page_changed");
        }
        const documentKey = `${page.href}|${page.timeOrigin}`;
        // Challenge completion may itself navigate; the engine host and search
        // query still have to belong to this operation. Never submit on resume.
        const query = resume ? ctx.state?.query : ctx.query;
        if (remaining() < 1) return failure("timeout");
        const outcome = classifyDdgDocument(page, limit);
        if (outcome.status === "needs_user_action") {
          keep = true;
          return { ...outcome, pendingState: { slot, documentKey, limit, query } };
        }
        if (url.pathname !== "/" || url.searchParams.get("q") !== query) return failure("page_changed");
        if (outcome.status !== "markup_changed" || Date.now() >= waitDeadline) return outcome;
        await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(0, waitDeadline - Date.now()))));
      }
    } catch (cause) {
      return failure(/timeout|timed out/i.test(String(cause?.message ?? cause)) ? "timeout" : "runtime_error");
    } finally {
      if (!keep) await adapter.closeSlot(ctx.task, slot);
    }
  }
  return { engine: "duckduckgo", search: (ctx) => execute(ctx, false), resume: (ctx) => execute(ctx, true) };
}
