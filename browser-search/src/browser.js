import { CODES, makeError } from "./errors.js";
import { assessUrl } from "./url_policy.js";
import { LIMITS } from "./version.js";
import { truncateText } from "./text.js";
import { cryptoRandomHex } from "./ids.js";
import { rememberCleanupError } from "./lifecycle.js";

const BLOCKED_BY_POLICY = "blocked by allowed_domains";
const PAGE_READ_MAX_CHARS = 2000;
// Transport cap for the blocked-redirect destinationUrl: far above
// LIMITS.urlMaxChars, so a capped value can never pass assessUrl and is
// therefore never navigated to (an over-limit destination stays unresolved).
const DESTINATION_URL_TRANSPORT_MAX = 65536;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function seconds(ms) {
  return Math.max(1, Math.min(300, Math.floor(Math.max(0, Number(ms) || 0) / 1000)));
}

function isTimeout(cause) {
  if (!cause) {
    return false;
  }
  const text = `${cause.name ?? ""} ${cause.message ?? cause}`;
  return /timeout|timed out|TimeoutError/i.test(text);
}

function hostOf(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

function originOf(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function wildcardIncludes(pattern, host) {
  if (!pattern.startsWith("*.")) {
    return pattern === host;
  }
  const base = pattern.slice(2);
  return host === base || host.endsWith(`.${base}`);
}

export function normalizeAllowedHosts(hosts) {
  if (!Array.isArray(hosts)) {
    return [];
  }
  const out = [];
  for (const value of hosts) {
    if (typeof value !== "string") {
      continue;
    }
    let host = value.trim().toLowerCase();
    if (!host) {
      continue;
    }
    while (host.endsWith(".")) {
      host = host.slice(0, -1);
    }
    if (host.startsWith("*.")) {
      const base = host.slice(2);
      if (base && !base.includes("/") && !base.includes(":")) {
        out.push(`*.${base}`);
      }
      continue;
    }
    if (!host.includes("/") && !host.includes(":") && !host.includes("*")) {
      out.push(host);
    }
  }
  return [...new Set(out)];
}

export function isHostAllowedInList(url, hosts) {
  const host = hostOf(url);
  if (!host) {
    return false;
  }
  return normalizeAllowedHosts(hosts).some((pattern) => wildcardIncludes(pattern, host));
}

// A navigation is not failed merely because the server returned an error
// page: 4xx/5xx documents are loaded DOM that may hold a challenge. Only a
// redirect (3xx) or a response-less failure leaves the final document unknown.
function isLoadedDocumentStatus(status) {
  if (typeof status !== "number") {
    return false;
  }
  return (
    (status >= 200 && status < 300) ||
    status === 304 ||
    (status >= 400 && status < 600)
  );
}

function sameNormalizedUrl(raw, normalized) {
  const assessed = assessUrl(String(raw ?? ""));
  if (!assessed.ok) {
    return false;
  }
  try {
    const requestUrl = new URL(assessed.url);
    const documentUrl = new URL(normalized);
    // Fragments are not sent with the document request.
    requestUrl.hash = "";
    documentUrl.hash = "";
    return requestUrl.href === documentUrl.href;
  } catch {
    return false;
  }
}

function withTimeout(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${label} timed out`);
      error.name = "TimeoutError";
      reject(error);
    }, Math.max(1, timeoutMs));
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Fixed page read. It runs in the page's main world but is not influenced by
// page data: every selector and limit is constant. No page text is executed.
function pageSnapshot() {
  const text = document.body && typeof document.body.innerText === "string"
    ? document.body.innerText
    : "";
  const boundedText = text.slice(0, 2000);
  const challengeSelectors = [
    'iframe[src*="recaptcha"]',
    'iframe[src*="hcaptcha"]',
    'iframe[src*="turnstile"]',
    'iframe[src*="arkose"]',
    'iframe[src*="challenges.cloudflare.com"]',
    "div.g-recaptcha",
    'input[name="g-recaptcha-response"]',
    'input[name="h-captcha-response"]',
    'input[name="cf-turnstile-response"]',
    '[id^="cf-challenge"]',
    "#challenge-form",
    'form[action*="challenge"]',
  ];
  const consentSelectors = [
    'iframe[src*="consent"]',
    'form[action*="consent"]',
    "[data-consent]",
    "[role=dialog][aria-label*=consent i]",
    "[aria-label*=privacy i]",
  ];
  const has = (selectors) => selectors.some((selector) => {
    try {
      return document.querySelector(selector) !== null;
    } catch {
      return false;
    }
  });
  const password = document.querySelector('input[type="password"]');
  const loginForm = password && password.closest ? password.closest("form") : null;
  const blockedPattern = /unusual traffic|access denied|attention required|checking your browser|cf-error-details|verify you are human/i;
  return {
    href: String(location.href),
    title: String(document.title || ""),
    readyState: String(document.readyState || ""),
    timeOrigin: Number(performance.timeOrigin) || 0,
    text: boundedText,
    hasPassword: Boolean(password),
    hasChallengeWidget: has(challengeSelectors),
    hasChallengeForm: document.querySelector('form[action*="challenge"]') !== null,
    hasConsentWidget: has(consentSelectors),
    hasLoginForm: Boolean(loginForm && loginForm.querySelector('button, input[type="submit"]')),
    hasBlockedMarker: blockedPattern.test(`${document.title || ""}\n${boundedText}`),
    interactiveCount: document.querySelectorAll("a[href], button, input, textarea, select").length,
  };
}

function normalizeSnapshot(raw) {
  if (raw === null || typeof raw !== "object") {
    return null;
  }
  const href = typeof raw.href === "string" ? raw.href : "";
  const title = typeof raw.title === "string" ? raw.title : "";
  const text = typeof raw.text === "string" ? raw.text : "";
  return {
    href: truncateText(href, LIMITS.urlMaxChars).text,
    title: truncateText(title, LIMITS.titleMaxChars).text,
    readyState: typeof raw.readyState === "string" ? raw.readyState.slice(0, 32) : "",
    timeOrigin: Number.isFinite(raw.timeOrigin) ? raw.timeOrigin : 0,
    text: truncateText(text, PAGE_READ_MAX_CHARS).text,
    hasPassword: raw.hasPassword === true,
    hasChallengeWidget: raw.hasChallengeWidget === true,
    hasChallengeForm: raw.hasChallengeForm === true,
    hasConsentWidget: raw.hasConsentWidget === true,
    hasLoginForm: raw.hasLoginForm === true,
    hasBlockedMarker: raw.hasBlockedMarker === true,
    interactiveCount: Math.max(0, Math.min(100000, Math.floor(Number(raw.interactiveCount) || 0))),
  };
}

export function createBrowserAdapter(options = {}) {
  const browser = options.browser ?? null;
  const limits = options.limits ?? LIMITS;
  const nowMs = typeof options.nowMs === "function" ? options.nowMs : () => Date.now();
  const randomHex = typeof options.randomHex === "function" ? options.randomHex : cryptoRandomHex;
  const headedDefault = options.headedDefault !== false;
  const available =
    Boolean(browser) &&
    typeof browser.open === "function" &&
    typeof browser.tabs === "function" &&
    typeof browser.tab === "function";
  const nonce = String(randomHex()).slice(0, 8);

  function unavailable() {
    return {
      ok: false,
      code: CODES.ADAPTER_UNAVAILABLE,
      error: makeError(CODES.ADAPTER_UNAVAILABLE, "OMP browser facade is not available"),
    };
  }

  async function tabsInfo() {
    if (!available) {
      return unavailable();
    }
    try {
      const tabs = await browser.tabs();
      if (!Array.isArray(tabs)) {
        return {
          ok: false,
          code: CODES.RUNTIME_ERROR,
          error: makeError(CODES.RUNTIME_ERROR, "browser.tabs() returned a non-array"),
        };
      }
      return { ok: true, tabs };
    } catch (cause) {
      return {
        ok: false,
        code: CODES.RUNTIME_ERROR,
        error: makeError(
          CODES.RUNTIME_ERROR,
          cause && cause.message ? String(cause.message) : "browser.tabs() failed",
        ),
      };
    }
  }

  function slotPart(slot) {
    return String(slot).replace(/[^a-z0-9_-]/gi, "").slice(0, 18) || "tab";
  }

  async function chooseName(task, slot) {
    const info = await tabsInfo();
    if (!info.ok) {
      return info;
    }
    const known = new Set(info.tabs.map((tab) => tab && tab.name).filter(Boolean));
    for (let attempt = 0; attempt < 16; attempt += 1) {
      task.browser.nextSeq += 1;
      const seq = task.browser.nextSeq.toString(36);
      const name = `ompbs-${nonce}-${task.id.slice(2)}-${slotPart(slot)}-${seq}`;
      if (!known.has(name)) {
        return { ok: true, name };
      }
    }
    return {
      ok: false,
      code: CODES.TAB_CAPACITY,
      error: makeError(CODES.TAB_CAPACITY, "could not allocate a unique browser tab name"),
    };
  }

  async function verifyRecord(task, record) {
    if (!record) {
      return {
        ok: false,
        code: CODES.STALE_TAB,
        error: makeError(CODES.STALE_TAB, "browser tab record is gone"),
      };
    }
    const info = await tabsInfo();
    if (!info.ok) {
      return info;
    }
    const found = info.tabs.find((tab) => tab && tab.name === record.name);
    if (!found || found.targetId !== record.targetId) {
      return {
        ok: false,
        code: CODES.STALE_TAB,
        error: makeError(CODES.STALE_TAB, "owned browser tab is no longer present"),
      };
    }
    return { ok: true, info: found };
  }

  async function listTargets(tab, timeoutMs) {
    const runTimeout = seconds(timeoutMs);
    try {
      const targets = await withTimeout(
        tab.run(
          async ({ page }) => {
            const cdp = await page.createCDPSession();
            try {
              const { targetInfos } = await cdp.send("Target.getTargets");
              return targetInfos.map((target) => ({
                targetId: target.targetId,
                type: target.type,
                url: typeof target.url === "string" ? target.url.slice(0, 2048) : "",
                openerId: target.openerId ?? null,
              }));
            } finally {
              try {
                await cdp.detach();
              } catch {
                // The session may already be gone after a closed target.
              }
            }
          },
          { timeout: runTimeout },
        ),
        Math.max(1000, Math.min(15000, timeoutMs)),
        "target listing",
      );
      return { ok: true, targets };
    } catch (cause) {
      return {
        ok: false,
        error: makeError(
          CODES.RUNTIME_ERROR,
          cause && cause.message ? String(cause.message) : "target listing failed",
        ),
      };
    }
  }

  async function closeTarget(tab, targetId, timeoutMs) {
    const runTimeout = seconds(timeoutMs);
    try {
      await withTimeout(
        tab.run(
          async ({ page }, id) => {
            const cdp = await page.createCDPSession();
            try {
              const result = await cdp.send("Target.closeTarget", { targetId: id });
              return { success: result && result.success === true };
            } finally {
              try {
                await cdp.detach();
              } catch {
                // Ignore a session that the closed target already detached.
              }
            }
          },
          { args: [targetId], timeout: runTimeout },
        ),
        Math.max(1000, Math.min(15000, timeoutMs)),
        "target close",
      );
      return { ok: true };
    } catch (cause) {
      return {
        ok: false,
        error: makeError(
          CODES.RUNTIME_ERROR,
          cause && cause.message ? String(cause.message) : "target close failed",
        ),
      };
    }
  }

  // Only targets whose openerId is this tab's own targetId are touched. A
  // foreign popup has no such proof and is left alone.
  async function closeOwnedPopups(task, record, timeoutMs) {
    const tab = browser.tab(record.name);
    const listed = await listTargets(tab, timeoutMs);
    if (!listed.ok) {
      return { ok: false, error: listed.error };
    }
    const owned = listed.targets.filter(
      (target) => target.type === "page" && target.openerId === record.targetId,
    );
    const closed = [];
    const blocked = [];
    for (const target of owned) {
      const destination = originOf(target.url);
      if (destination && !isHostAllowedInList(target.url, record.allowedHosts)) {
        blocked.push(destination);
      }
      const result = await closeTarget(tab, target.targetId, timeoutMs);
      if (result.ok) {
        closed.push({ target: destination ?? "owned_page", blocked: destination !== null && !isHostAllowedInList(target.url, record.allowedHosts) });
        task.browser.stats.popupsClosed += 1;
      }
    }
    return { ok: true, closed, blocked };
  }

  async function navigate(task, record, url, timeoutMs) {
    const assessed = assessUrl(url);
    if (!assessed.ok) {
      return { ok: false, code: "policy", error: assessed.error };
    }
    if (!isHostAllowedInList(assessed.url, record.allowedHosts)) {
      return {
        ok: false,
        code: CODES.NAVIGATION_BLOCKED,
        error: makeError(CODES.NAVIGATION_BLOCKED, "navigation host is not in the tab allowlist"),
      };
    }
    const tab = browser.tab(record.name);
    // CONTRACT_05 review C05-R4: every request-log operation inside the
    // shared transition is bounded by the navigation budget (timeoutMs is
    // the stage-remaining time, clamped by openTab). A log that does not
    // answer ends the transition with a finite timeout — it never holds the
    // tab past the budget.
    const navDeadline = Date.now() + Math.max(0, timeoutMs);
    const navRemaining = () => Math.max(0, navDeadline - Date.now());
    const prepTimeout = () => ({
      ok: false,
      code: "timeout",
      timeout: true,
      error: makeError("timeout", "request log preparation timed out"),
    });
    // Request history must describe this navigation, not an earlier one.
    // After every preparation wait the current remainder is checked: at the
    // deadline the transition stops without fallback and without goto — a
    // preparation that spent the budget never launches a navigation
    // (CONTRACT_05 review C05-R4, rounds 2-3).
    let requestBaseline = 0;
    try {
      if (typeof tab.clearRequests === "function") {
        await withTimeout(tab.clearRequests(), navRemaining(), "request log preparation");
      } else {
        requestBaseline = (await withTimeout(tab.requests(), navRemaining(), "request log preparation")).length;
      }
    } catch (cause) {
      if (navRemaining() <= 0) {
        return prepTimeout();
      }
      // Fast non-timeout failure: fall back to a baseline read within the
      // remaining budget.
      try {
        requestBaseline = (await withTimeout(tab.requests(), navRemaining(), "request log preparation")).length;
      } catch (cause2) {
        if (isTimeout(cause2) || navRemaining() <= 0) {
          return prepTimeout();
        }
        requestBaseline = 0;
      }
    }
    if (navRemaining() <= 0) {
      return prepTimeout();
    }
    const gotoBudgetMs = navRemaining();
    if (gotoBudgetMs < 1000) {
      // The worker/goto timeout granularity is one second; a sub-second
      // remainder cannot be bounded by it, so the transition is not
      // started (same convention as openTab with less than one second).
      return {
        ok: false,
        code: "timeout",
        timeout: true,
        error: makeError("timeout", "navigation budget is below the supported timeout granularity"),
      };
    }
    let navError = null;
    try {
      // tab.run carries a worker-side deadline in whole seconds; the floor
      // never exceeds the remaining budget, so the worker and goto are
      // bounded by the remainder, not the original timeout.
      const gotoTimeoutSec = seconds(gotoBudgetMs);
      await tab.run(
        async ({ tab: workerTab }, args) => {
          await workerTab.goto(args.url, { timeout: args.gotoTimeout });
        },
        {
          args: [{ url: assessed.url, gotoTimeout: gotoTimeoutSec }],
          timeout: gotoTimeoutSec,
        },
      );
      task.browser.stats.goto += 1;
    } catch (cause) {
      navError = cause;
    }
    if (navError && isTimeout(navError)) {
      return {
        ok: false,
        code: "timeout",
        timeout: true,
        error: makeError("timeout", causeMessage(navError, "navigation timed out")),
      };
    }

    // Let the request log settle; a blocked redirect is already recorded.
    await sleep(Math.min(120, navRemaining()));
    if (navRemaining() <= 0) {
      return {
        ok: false,
        code: "timeout",
        timeout: true,
        error: makeError("timeout", "request log read timed out"),
      };
    }

    let requests = [];
    try {
      requests = await withTimeout(tab.requests(), navRemaining(), "request log read");
      if (requestBaseline > 0) {
        requests = requests.slice(requestBaseline);
      }
    } catch (cause) {
      if (isTimeout(cause)) {
        return {
          ok: false,
          code: "timeout",
          timeout: true,
          error: makeError("timeout", "request log read timed out"),
        };
      }
      return {
        ok: false,
        code: CODES.RUNTIME_ERROR,
        error: makeError(
          CODES.RUNTIME_ERROR,
          cause && cause.message ? String(cause.message) : "request log unavailable",
        ),
      };
    }

    let finalUrl = null;
    try {
      finalUrl = await tab.url();
    } catch (cause) {
      return {
        ok: false,
        code: CODES.STALE_TAB,
        error: makeError(CODES.STALE_TAB, "tab disappeared during navigation"),
      };
    }

    const finalAssessed = assessUrl(finalUrl ?? "");
    const finalAllowed =
      finalAssessed.ok && isHostAllowedInList(finalAssessed.url, record.allowedHosts);
    const policyBlocks = requests.filter(
      (request) =>
        request &&
        typeof request.failureText === "string" &&
        request.failureText.includes(BLOCKED_BY_POLICY),
    );
    const blockedDocuments = policyBlocks.filter(
      (request) => request.resourceType === "document",
    );
    // A blocked stylesheet/script/frame does not invalidate a successfully
    // loaded main document. Only a failed main navigation is a redirect error.
    const loadedMain =
      finalAllowed &&
      requests.some(
        (request) =>
          request &&
          request.resourceType === "document" &&
          !request.failureText &&
          isLoadedDocumentStatus(request.status) &&
          sameNormalizedUrl(request.url, finalAssessed.url),
      );
    const blockedDocument =
      !loadedMain && blockedDocuments.length > 0
        ? blockedDocuments[blockedDocuments.length - 1]
        : null;
    if (blockedDocument) {
      const destination = originOf(String(blockedDocument.url ?? ""));
      const rawDestinationUrl = String(blockedDocument.url ?? "");
      return {
        ok: false,
        code: CODES.NAVIGATION_BLOCKED,
        stage: "redirect",
        destination,
        // CONTRACT_05 additive: the full blocked document request URL (path
        // and query included) from the request log, so a caller can resolve
        // an opaque wrapper (e.g. a search-engine /goto link) instead of
        // guessing. The transport cap sits far above LIMITS.urlMaxChars, so
        // a capped value can never be a navigation target: assessUrl rejects
        // anything longer than urlMaxChars, and an over-limit destination
        // stays unresolved. Display diagnostics use the origin-only
        // `destination`. Additive: existing fields unchanged.
        destinationUrl:
          rawDestinationUrl === ""
            ? null
            : rawDestinationUrl.slice(0, DESTINATION_URL_TRANSPORT_MAX),
        blockedRequests: blockedDocuments.length,
        error: makeError(
          CODES.NAVIGATION_BLOCKED,
          destination
            ? `redirect destination ${destination} was blocked before delivery`
            : "a redirect destination was blocked before delivery",
        ),
      };
    }

    if (navError) {
      const timedOut = isTimeout(navError);
      return {
        ok: false,
        code: timedOut ? "timeout" : CODES.RUNTIME_ERROR,
        timeout: timedOut,
        error: makeError(
          timedOut ? "timeout" : CODES.RUNTIME_ERROR,
          causeMessage(navError, "navigation failed"),
        ),
      };
    }

    if (!finalAssessed.ok) {
      return {
        ok: false,
        code: CODES.RUNTIME_ERROR,
        error: makeError(CODES.RUNTIME_ERROR, "navigation ended on an unusable page"),
      };
    }
    if (!finalAllowed) {
      return {
        ok: false,
        code: CODES.NAVIGATION_BLOCKED,
        error: makeError(CODES.NAVIGATION_BLOCKED, "navigation left the tab allowlist"),
      };
    }
    const mainDocumentFailure = requests.find(
      (request) =>
        request &&
        request.resourceType === "document" &&
        typeof request.failureText === "string" &&
        request.failureText !== "" &&
        sameNormalizedUrl(request.url, finalAssessed.url),
    );
    if (mainDocumentFailure) {
      return {
        ok: false,
        code: CODES.RUNTIME_ERROR,
        error: makeError(
          CODES.RUNTIME_ERROR,
          `document request failed: ${causeMessage(mainDocumentFailure.failureText, "network error")}`,
        ),
      };
    }

    const blockedSubresources = policyBlocks
      .filter((request) => request !== blockedDocument)
      .map((request) => ({
        origin: originOf(String(request.url ?? "")),
        resourceType:
          typeof request.resourceType === "string" ? request.resourceType : "other",
      }))
      .filter((entry) => entry.origin)
      .slice(0, 5);

    record.url = finalAssessed.url;
    const popups = await closeOwnedPopups(task, record, timeoutMs);
    return { ok: true, url: finalAssessed.url, popups, blockedSubresources };
  }

  async function settleTab(tab, timeoutMs) {
    const deadline = Date.now() + Math.max(100, Math.min(300, timeoutMs));
    while (Date.now() < deadline) {
      try {
        // A worker run proves the tab is free; tab.url() may answer while the
        // worker that owns a just-opened page is still settling.
        await tab.run(async () => true, { timeout: 1 });
        return;
      } catch (cause) {
        if (!/busy/i.test(String(cause && cause.message ? cause.message : cause))) {
          return;
        }
        await sleep(100);
      }
    }
  }

  async function openTab(task, options = {}) {
    if (!available) {
      return unavailable();
    }
    if (!task || !task.browser) {
      return {
        ok: false,
        code: CODES.RUNTIME_ERROR,
        error: makeError(CODES.RUNTIME_ERROR, "task browser state is missing"),
      };
    }
    const slot = typeof options.slot === "string" ? options.slot : "main";
    const assessed = assessUrl(options.url);
    if (!assessed.ok) {
      return { ok: false, code: "policy", error: assessed.error };
    }
    const allowedHosts = normalizeAllowedHosts(
      Array.isArray(options.allowedHosts) && options.allowedHosts.length > 0
        ? options.allowedHosts
        : [hostOf(assessed.url)],
    );
    if (!isHostAllowedInList(assessed.url, allowedHosts)) {
      return {
        ok: false,
        code: CODES.NAVIGATION_BLOCKED,
        error: makeError(CODES.NAVIGATION_BLOCKED, "navigation host is not in the tab allowlist"),
      };
    }
    const requestedTimeout = Number.isFinite(options.timeoutMs)
      ? options.timeoutMs
      : limits.browserNavigationTimeoutMs;
    if (requestedTimeout < 1000) {
      return {
        ok: false,
        code: CODES.BUDGET_EXHAUSTED,
        error: makeError(
          CODES.BUDGET_EXHAUSTED,
          "less than one second of browser work remains",
        ),
      };
    }
    const timeoutMs = Math.max(
      1000,
      Math.min(limits.browserNavigationTimeoutMs, requestedTimeout),
    );

    let record = task.browser.tabs.get(slot) ?? null;
    if (record) {
      const check = await verifyRecord(task, record);
      if (!check.ok) {
        task.browser.tabs.delete(slot);
        record = null;
      }
    }
    if (record && record.url === assessed.url) {
      return { ok: true, record, browserTab: browser.tab(record.name), reused: true };
    }
    if (record) {
      const replaced = await closeSlot(task, slot);
      if (!replaced.closed && replaced.retryable) {
        // Keep the old record and tab: overwriting the slot would lose the only
        // ownership proof and leave an untracked live tab behind.
        return {
          ok: false,
          stage: "replace",
          retryable: true,
          code: replaced.error?.code ?? CODES.CLOSE_FAILED,
          error:
            replaced.error ??
            makeError(CODES.CLOSE_FAILED, "could not close the previous tab"),
        };
      }
      record = null;
    }
    if (task.browser.tabs.size >= limits.maxBrowserTabsPerTask) {
      return {
        ok: false,
        code: CODES.TAB_CAPACITY,
        error: makeError(
          CODES.TAB_CAPACITY,
          `task already owns ${limits.maxBrowserTabsPerTask} browser tabs`,
        ),
      };
    }

    const chosen = await chooseName(task, slot);
    if (!chosen.ok) {
      return chosen;
    }
    const name = chosen.name;
    const headed = options.headed === undefined ? headedDefault : options.headed !== false;
    let handle;
    try {
      handle = await browser.open({
        name,
        app: "chromium",
        url: "about:blank",
        wait_until: "load",
        headed,
        allowed_domains: allowedHosts,
        timeout: seconds(timeoutMs),
        persist: options.persist !== false,
      });
      task.browser.stats.open += 1;
    } catch (cause) {
      await safeCloseName(name);
      return {
        ok: false,
        stage: "open",
        code: CODES.RUNTIME_ERROR,
        error: makeError(CODES.RUNTIME_ERROR, causeMessage(cause, "browser.open failed")),
      };
    }

    let info = null;
    for (let attempt = 0; attempt < 5 && !info; attempt += 1) {
      const listed = await tabsInfo();
      if (!listed.ok) {
        await safeCloseName(name);
        return listed;
      }
      info = listed.tabs.find((tab) => tab && tab.name === name) ?? null;
      if (!info) {
        await sleep(100);
      }
    }
    if (!info) {
      await safeCloseName(name);
      return {
        ok: false,
        code: CODES.RUNTIME_ERROR,
        error: makeError(CODES.RUNTIME_ERROR, "opened tab did not appear in browser.tabs()"),
      };
    }

    record = {
      name,
      targetId: info.targetId,
      slot,
      url: "about:blank",
      allowedHosts,
      createdAtMs: nowMs(),
      kind: typeof options.kind === "string" ? options.kind : "page",
    };
    task.browser.tabs.set(slot, record);
    await settleTab(browser.tab(name), timeoutMs);

    if (Array.isArray(options.routes)) {
      const tab = browser.tab(name);
      for (const route of options.routes) {
        if (!route || typeof route.pattern !== "string" || !route.options || typeof route.options !== "object") {
          continue;
        }
        try {
          await tab.route(route.pattern, route.options);
        } catch (cause) {
          await closeSlot(task, slot);
          return {
            ok: false,
            stage: "route",
            code: CODES.RUNTIME_ERROR,
            error: makeError(CODES.RUNTIME_ERROR, causeMessage(cause, "route setup failed")),
          };
        }
      }
    }

    const navigation = await navigate(task, record, assessed.url, timeoutMs);
    if (!navigation.ok) {
      await closeSlot(task, slot);
      return { ...navigation, stage: navigation.stage ?? "navigate" };
    }
    return { ok: true, record, browserTab: browser.tab(name), navigation };
  }

  async function readPage(record, options = {}) {
    if (!available) {
      return unavailable();
    }
    const check = await verifyRecord(null, record);
    if (!check.ok) {
      return check;
    }
    const requestedTimeout = Number.isFinite(options.timeoutMs)
      ? options.timeoutMs
      : limits.browserPageReadTimeoutMs;
    if (requestedTimeout < 500) {
      return {
        ok: false,
        code: CODES.BUDGET_EXHAUSTED,
        error: makeError(CODES.BUDGET_EXHAUSTED, "less than half a second of browser work remains"),
      };
    }
    const timeoutMs = Math.max(
      500,
      Math.min(limits.browserPageReadTimeoutMs, requestedTimeout),
    );
    const tab = browser.tab(record.name);
    let raw;
    try {
      raw = await withTimeout(tab.evaluate(pageSnapshot), timeoutMs, "page read");
    } catch (cause) {
      return {
        ok: false,
        code: isTimeout(cause) ? "timeout" : CODES.RUNTIME_ERROR,
        error: makeError(
          CODES.RUNTIME_ERROR,
          causeMessage(cause, "page read failed"),
        ),
      };
    }
    const snapshot = normalizeSnapshot(raw);
    if (!snapshot) {
      return {
        ok: false,
        code: CODES.RUNTIME_ERROR,
        error: makeError(CODES.RUNTIME_ERROR, "page read returned no snapshot"),
      };
    }
    if (!isHostAllowedInList(snapshot.href, record.allowedHosts) && !snapshot.href.startsWith("chrome-error:")) {
      return {
        ok: false,
        code: CODES.NAVIGATION_BLOCKED,
        error: makeError(CODES.NAVIGATION_BLOCKED, "page left the tab allowlist"),
      };
    }
    return {
      ok: true,
      snapshot,
      documentKey: `${snapshot.href}|${snapshot.timeOrigin}`,
      tab,
    };
  }

  async function waitForPage(record, predicate, options = {}) {
    if (typeof predicate !== "function") {
      return {
        ok: false,
        code: CODES.RUNTIME_ERROR,
        error: makeError(CODES.RUNTIME_ERROR, "wait predicate must be a function"),
      };
    }
    const timeoutMs = Math.max(
      100,
      Math.min(
        limits.browserNavigationTimeoutMs,
        Number.isFinite(options.timeoutMs) ? options.timeoutMs : limits.browserNavigationTimeoutMs,
      ),
    );
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      const read = await readPage(record, { timeoutMs: Math.max(250, remaining) });
      if (!read.ok) {
        return read;
      }
      let matched = false;
      try {
        matched = predicate(read) === true;
      } catch (cause) {
        return {
          ok: false,
          code: CODES.RUNTIME_ERROR,
          error: makeError(CODES.RUNTIME_ERROR, causeMessage(cause, "wait predicate threw")),
        };
      }
      if (matched) {
        return read;
      }
      if (Date.now() >= deadline) {
        return {
          ok: false,
          code: "timeout",
          error: makeError("timeout", "page state wait timed out"),
        };
      }
      await sleep(Math.min(limits.browserWaitIntervalMs, Math.max(0, deadline - Date.now())));
    }
  }

  async function closeSlot(task, slot) {
    if (!task || !task.browser) {
      return { closed: false, stale: false };
    }
    const record = task.browser.tabs.get(slot);
    if (!record) {
      return { closed: false, stale: false };
    }
    const info = await tabsInfo();
    if (!info.ok) {
      rememberCleanupError(task, info.error);
      return { closed: false, error: info.error, retryable: true };
    }
    const found = info.tabs.find((tab) => tab && tab.name === record.name);
    if (!found) {
      task.browser.tabs.delete(slot);
      return { closed: false, stale: true };
    }
    if (found.targetId !== record.targetId) {
      // The name is now used by a tab this task cannot prove it owns.
      task.browser.tabs.delete(slot);
      return { closed: false, stale: true, foreign: true };
    }
    try {
      await browser.close({ name: record.name });
      task.browser.tabs.delete(slot);
      task.browser.stats.close += 1;
      return { closed: true };
    } catch (cause) {
      rememberCleanupError(task, cause);
      return {
        closed: false,
        error: makeError(CODES.CLOSE_FAILED, causeMessage(cause, "tab close failed")),
        retryable: true,
      };
    }
  }

  async function releaseTabs(task, options = {}) {
    const except = typeof options.except === "string" ? options.except : null;
    const result = { closed: 0, stale: 0, failed: 0 };
    if (!task || !task.browser) {
      return result;
    }
    for (const slot of [...task.browser.tabs.keys()]) {
      if (slot === except) {
        continue;
      }
      const closed = await closeSlot(task, slot);
      if (closed.closed) {
        result.closed += 1;
      } else if (closed.retryable) {
        result.failed += 1;
      } else {
        result.stale += 1;
      }
    }
    task.browser.released = task.browser.tabs.size === 0;
    return result;
  }

  async function safeCloseName(name) {
    try {
      await browser.close({ name });
    } catch {
      // The open may already have removed the tab.
    }
  }

  function causeMessage(cause, fallback) {
    if (typeof cause === "string" && cause) {
      return cause.length > 300 ? cause.slice(0, 300) : cause;
    }
    if (cause && cause.message) {
      const text = String(cause.message);
      return text.length > 300 ? text.slice(0, 300) : text;
    }
    return fallback;
  }

  return {
    available,
    headedDefault,
    sessionNonce: nonce,
    openTab,
    navigate,
    readPage,
    waitForPage,
    verifyRecord,
    verifySlot: async (task, slot) => verifyRecord(task, task?.browser?.tabs.get(slot)),
    closeSlot,
    releaseTabs,
    closeOwnedPopups,
    hostOf,
    isHostAllowedInList,
    normalizeAllowedHosts,
  };
}
