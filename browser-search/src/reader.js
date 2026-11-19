// CONTRACT_05 — page reader. Reads the public HTML DOM of a source from its
// own task registry through the shared browser adapter and its policy.
//
// - A source with a resolved URL is read in its own tab whose allowlist is
//   the verified host (plus its www/apex pair). Off-allowlist redirects are
//   blocked before delivery (adapter mechanism, CONTRACT_02) and become a
//   diagnostic navigation_error, never a guess.
// - A source without a URL (urlStatus "unresolved", e.g. a Google /goto
//   wrapper) is resolved with ONE bounded browser probe under the search
//   engine's allowlist (DECISION_02 item 2): the external redirect is
//   blocked before delivery and the destination address is taken from the
//   adapter's request-log result (destinationUrl). Unknown or unusable
//   destinations give a diagnostic result; nothing is invented.
// - Before extraction the DOM is classified: challenge, consent, paywall,
//   login, non-HTML content, HTTP status. A blocking page's text is never
//   declared the article; an ambiguous paywall is not bypassed.
// - The extractor is one fixed closure-free program. Page data crosses the
//   browser boundary only as bounded return values and is never executed.

import { makeError } from "./errors.js";
import { assessUrl } from "./url_policy.js";
import { LIMITS } from "./version.js";

const READ_SLOT = "read:main";
const PROBE_SLOT = "read:probe";

// Bounded DOM wait for thin content on an otherwise loaded document.
const DEFAULT_EMPTY_WAIT_MS = 5000;
const EXTRACTION_TIMEOUT_MS = 10000;
const NAVIGATION_TIMEOUT_MS = 30000;

// Search-engine probe contexts for opaque wrappers (DECISION_02 item 2).
const ENGINE_PROBE = Object.freeze({
  google: Object.freeze({
    hosts: ["google.com", "www.google.com", "consent.google.com"],
    base: "https://www.google.com/",
    isEngineHost: (host) => host === "google.com" || host.endsWith(".google.com"),
  }),
  duckduckgo: Object.freeze({
    hosts: ["duckduckgo.com", "www.duckduckgo.com"],
    base: "https://duckduckgo.com/",
    isEngineHost: (host) => host === "duckduckgo.com" || host.endsWith(".duckduckgo.com"),
  }),
});

// Documents, media and downloads are not HTML articles. The check runs
// before navigation (deterministic); the post-load contentType check is the
// backstop for served content without an extension.
const UNSUPPORTED_PATH = /\.(pdf|epub|mobi|azw3?|zip|rar|7z|tar|gz|bz2|xz|zst|doc|docx|xls|xlsx|ppt|pptx|odt|ods|odp|rtf|exe|msi|apk|dmg|iso|deb|rpm|bin|mp3|wav|ogg|oga|flac|m4a|aac|opus|mp4|m4v|webm|avi|mov|mkv|wmv|flv|3gp|3g2|jpg|jpeg|png|gif|webp|svg|bmp|tiff?|heic|heif|avif|ico|css|js|mjs|json|xml|csv|tsv|yaml|yml|md|markdown|txt|log|sh|bash|zsh|bat|cmd|ps1|jar|war|class)$/i;

export function isUnsupportedPath(url) {
  try {
    return UNSUPPORTED_PATH.test(new URL(String(url)).pathname);
  } catch {
    return false;
  }
}

// Fixed, closure-free DOM program. Executed unchanged on live pages and on
// fixture HTML in the same managed Chromium. Every selector and limit is a
// constant; page data is only ever read and returned as bounded values —
// never spliced into code, never executed.
export function extractReaderDocument() {
  const MAX_TEXT_CHARS = 24000; // task snapshot limit
  const MAX_PARAGRAPHS = 500;
  const MAX_PARAGRAPH_CHARS = 8000;
  const MIN_PARAGRAPHS = 2;
  const MIN_TEXT_CHARS = 300;

  // Never part of article text: executable, embedded and form content.
  const EXCLUDED_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME", "FRAME", "OBJECT",
    "EMBED", "VIDEO", "AUDIO", "SOURCE", "TRACK", "CANVAS", "MAP", "FORM",
    "INPUT", "TEXTAREA", "SELECT", "OPTION", "BUTTON", "DIALOG", "SVG", "MATH",
  ]);
  // Marked non-content regions, excluded even from the body fallback.
  const NON_CONTENT_TAGS = new Set(["NAV", "HEADER", "FOOTER", "ASIDE"]);
  const BLOCK_TAGS = new Set([
    "P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE", "PRE",
    "DD", "DT", "DL", "FIGCAPTION", "TD", "TH", "CAPTION", "SECTION",
    "ARTICLE", "MAIN", "DETAILS", "SUMMARY", "DIV", "UL", "OL", "TABLE",
    "THEAD", "TBODY", "TFOOT", "TR", "FIGURE", "ADDRESS",
  ]);

  const bounded = (value, size) => Array.from(String(value ?? "")).slice(0, size).join("");
  const collapse = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();

  const has = (selector) => {
    try {
      return document.querySelector(selector) !== null;
    } catch {
      return false;
    }
  };

  // Block classification, taken before any extraction.
  const hasChallengeWidget = has(
    'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], ' +
    'iframe[src*="arkose"], iframe[src*="challenges.cloudflare.com"], div.g-recaptcha, ' +
    'input[name="g-recaptcha-response"], input[name="h-captcha-response"], ' +
    'input[name="cf-turnstile-response"], [id^="cf-challenge"]',
  );
  const hasChallengeForm = has('form[action*="challenge"], form[action*="captcha"], #challenge-form, #captcha-form');
  const hasConsent = has(
    'iframe[src*="consent"], form[action*="consent"], [data-consent], ' +
    '[role="dialog"][aria-label*="consent" i], [role="dialog"][aria-label*="privacy" i], ' +
    '[id*="onetrust"], [class*="cookie-banner" i]',
  );
  let hasLoginForm = false;
  try {
    const password = document.querySelector('input[type="password"]');
    const form = password && password.closest ? password.closest("form") : null;
    hasLoginForm = Boolean(form && form.querySelector('button, input[type="submit"]'));
  } catch {
    hasLoginForm = false;
  }
  // A visible password form in the main content (not inside nav/header/
  // footer/aside) is an access wall even when the page carries a lot of
  // text; a form in a non-content region does not block a real article.
  let hasContentLoginForm = false;
  try {
    const password = document.querySelector('input[type="password"]');
    const form = password && password.closest ? password.closest("form") : null;
    if (form && isVisible(form)) {
      const shell = form.closest ? form.closest("nav, header, footer, aside") : null;
      hasContentLoginForm = shell === null;
    }
  } catch {
    hasContentLoginForm = false;
  }
  let paywallMarker = false;
  try {
    paywallMarker = document.querySelectorAll('[id*="paywall" i], [class*="paywall" i], [data-paywall]').length > 0;
  } catch {
    paywallMarker = false;
  }
  let paywallPhrase = false;
  try {
    const head = bounded(document.body ? (document.body.innerText ?? document.body.textContent) : "", 1000);
    paywallPhrase = /paywall|subscribe to continue|subscribe to read|you['’]?ve reached your (?:limit|article)|log in to continue|registration required/i.test(head);
  } catch {
    paywallPhrase = false;
  }
  let errorTitle = false;
  try {
    const title = collapse(document.title).toLowerCase();
    errorTitle =
      /^(40[0-9]|50[0-9])\b\s*[-_:—]?\s*(not found|page not found|page cannot be found|error|internal server error|service unavailable|bad request|forbidden|method not allowed|not acceptable|too many requests|gateway time-?out|ошибка|не найдено)/.test(title) ||
      /^(not found|page not found|access denied|error 40[0-9]|error 50[0-9])/.test(title);
  } catch {
    errorTitle = false;
  }

  let contentType = "";
  try {
    contentType = String(document.contentType || "");
  } catch {
    contentType = "";
  }

  function isVisible(el) {
    try {
      if (el && typeof el.checkVisibility === "function") {
        return el.checkVisibility() === true;
      }
    } catch {
      // A DOM without the signal is treated as visible (CONTRACT_04 rule).
    }
    return true;
  }

  function skipSubtree(el) {
    const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
    if (EXCLUDED_TAGS.has(tag) || NON_CONTENT_TAGS.has(tag)) {
      return true;
    }
    try {
      if (el.getAttribute && el.getAttribute("aria-hidden") === "true") {
        return true;
      }
    } catch {
      // Ignore attribute access failures.
    }
    return !isVisible(el);
  }

  // Paragraph collection: a "text leaf" (no visible block-level element
  // children) contributes its rendered text as one paragraph — inline markup
  // stays joined. Elements with block children are walked in document order:
  // direct text nodes flush at block boundaries. renderedText applies the
  // exclusion rules (form controls, marked non-content, aria-hidden,
  // display:none) at every nesting level, so excluded descendants never
  // reappear through their parents, and script/style content never
  // contributes.
  function collect(root) {
    const paragraphs = [];
    let total = 0;
    let truncated = false;

    function push(raw) {
      const text = collapse(raw);
      if (text === "") {
        return;
      }
      let piece = text;
      if (Array.from(piece).length > MAX_PARAGRAPH_CHARS) {
        piece = Array.from(piece).slice(0, MAX_PARAGRAPH_CHARS).join("");
        truncated = true;
      }
      paragraphs.push(piece);
      total += piece.length;
      if (paragraphs.length >= MAX_PARAGRAPHS || total > MAX_TEXT_CHARS) {
        truncated = true;
      }
    }

    // Segments are joined exactly as rendered: a space is added only at a
    // real word boundary (letter/digit on both sides). Punctuation joins
    // ("Node" + ".js", "@scope" + "/pkg") and the text nodes' own
    // whitespace are preserved, so excluding a neighbour never alters names
    // or documentation fragments.
    const WORD_CHAR = /[\p{L}\p{N}]/u;
    function joinSegment(acc, seg) {
      if (acc === "" || seg === "") {
        return acc + seg;
      }
      const tail = Array.from(acc).pop();
      const head = Array.from(seg)[0];
      return WORD_CHAR.test(tail) && WORD_CHAR.test(head) ? `${acc} ${seg}` : acc + seg;
    }

    function renderedText(el) {
      let out = "";
      const kids = el.childNodes;
      if (!kids || typeof kids[Symbol.iterator] !== "function") {
        return out;
      }
      for (const child of kids) {
        if (child.nodeType === 3) {
          out = joinSegment(out, String(child.nodeValue ?? ""));
          continue;
        }
        if (child.nodeType !== 1) {
          continue;
        }
        if (skipSubtree(child)) {
          continue;
        }
        out = joinSegment(out, renderedText(child));
      }
      return out;
    }

    function walk(el) {
      if (truncated) {
        return;
      }
      let hasBlockChild = false;
      for (const child of el.children) {
        if (skipSubtree(child)) {
          continue;
        }
        if (BLOCK_TAGS.has(String(child.tagName).toUpperCase())) {
          hasBlockChild = true;
          break;
        }
      }
      if (!hasBlockChild) {
        push(renderedText(el));
        return;
      }
      let buffer = "";
      for (const child of el.childNodes) {
        if (truncated) {
          return;
        }
        if (child.nodeType === 3) {
          buffer = joinSegment(buffer, String(child.nodeValue ?? ""));
          continue;
        }
        if (child.nodeType !== 1) {
          continue;
        }
        if (skipSubtree(child)) {
          continue;
        }
        const tag = String(child.tagName).toUpperCase();
        if (BLOCK_TAGS.has(tag)) {
          if (buffer !== "") {
            push(buffer);
            buffer = "";
          }
          walk(child);
        } else {
          buffer = joinSegment(buffer, renderedText(child));
        }
      }
      if (buffer !== "") {
        push(buffer);
      }
    }

    // childNodes is a NodeList in the real DOM (an Array in unit stubs);
    // only iterability is required for the walk.
    if (root && root.childNodes && typeof root.childNodes[Symbol.iterator] === "function") {
      walk(root);
    }
    return { paragraphs, truncated };
  }

  function totalOf(result) {
    let n = 0;
    for (const paragraph of result.paragraphs) {
      n += paragraph.length;
    }
    return n;
  }

  // Main content selection in fixed priority order; the first candidate that
  // holds real article text wins, otherwise the marked body fallback
  // (body without nav/header/footer/aside and without form content).
  const CANDIDATES = [
    ["article", "article"],
    ["main", "main"],
    ['[role="main"]', "main"],
    ['[role="article"]', "article"],
    ['[itemprop="articleBody"]', "article"],
  ];

  let method = null;
  let paragraphs = [];
  let textTruncated = false;
  for (const [selector, kind] of CANDIDATES) {
    let el = null;
    try {
      el = document.querySelector(selector);
    } catch {
      el = null;
    }
    if (!el || skipSubtree(el)) {
      continue;
    }
    const result = collect(el);
    if (result.paragraphs.length >= MIN_PARAGRAPHS && totalOf(result) >= MIN_TEXT_CHARS) {
      method = kind;
      paragraphs = result.paragraphs;
      textTruncated = result.truncated;
      break;
    }
  }
  if (method === null && document.body) {
    const result = collect(document.body);
    if (result.paragraphs.length >= MIN_PARAGRAPHS && totalOf(result) >= MIN_TEXT_CHARS) {
      method = "body";
      paragraphs = result.paragraphs;
      textTruncated = result.truncated;
    }
  }

  let text = "";
  try {
    text = paragraphs.join("\n\n");
    if (Array.from(text).length > MAX_TEXT_CHARS) {
      text = Array.from(text).slice(0, MAX_TEXT_CHARS).join("");
      textTruncated = true;
    }
  } catch {
    text = "";
  }

  let href = "";
  let hrefOverflow = false;
  try {
    const rawHref = String(location.href ?? "");
    hrefOverflow = Array.from(rawHref).length > 2048;
    href = hrefOverflow ? "" : rawHref;
  } catch {
    href = "";
  }

  return {
    // The exact DOM address when it fits the URL limit. An over-limit
    // address (written by history.replaceState after the load) is reported
    // via hrefOverflow, never truncated into an address the page never had.
    href,
    hrefOverflow,
    title: bounded(document.title || "", 300),
    readyState: String(document.readyState || ""),
    timeOrigin: Number(performance.timeOrigin) || 0,
    contentType: bounded(contentType, 128),
    bodyPresent: Boolean(document.body),
    hasChallengeWidget,
    hasChallengeForm,
    hasConsent,
    hasLoginForm,
    hasContentLoginForm,
    paywallMarker,
    paywallPhrase,
    errorTitle,
    method,
    paragraphCount: paragraphs.length,
    text,
    textTruncated,
  };
}

const CHALLENGE_INSTRUCTION =
  "Solve the challenge in the visible browser tab, then call resume with the pending operationId.";
const CONSENT_INSTRUCTION =
  "Dismiss the consent screen in the visible browser tab, then call resume with the pending operationId.";

const READABLE_METHODS = new Set(["article", "main", "body"]);

// Article threshold (mirrored by the in-page fallback logic): at least two
// paragraphs and 300 characters of visible main text. Menu/link-only pages
// fall short and are never declared articles.
export function isReaderArticle(page) {
  const p = page !== null && typeof page === "object" ? page : {};
  const paragraphs = Number.isInteger(p.paragraphCount) ? Math.max(0, p.paragraphCount) : 0;
  const text = typeof p.text === "string" ? p.text : "";
  return paragraphs >= 2 && text.length >= 300;
}

// Host-side classification. Order matters: non-HTML content, then the manual
// actions (challenge, consent — they keep their priority even on 403/503),
// then the paywall, then HTTP errors (401, 403/429, any other >= 400), then
// recognized error pages by title, then an access wall in the main content,
// then the article threshold. A thin page whose only form sits in a
// non-content region is an access wall; a long error page is never an
// article; a real article with a nav/aside login form stays readable.
export function classifyReaderDocument(page, context = {}) {
  const p = page !== null && typeof page === "object" ? page : {};
  const status = Number.isFinite(context.status) ? Math.floor(context.status) : null;
  const method = typeof p.method === "string" && READABLE_METHODS.has(p.method) ? p.method : null;
  const base = { text: "", method };

  if (p.bodyPresent === false) {
    return {
      contentStatus: "extraction_error",
      ...base,
      error: makeError("extraction_error", "the page has no readable DOM body"),
    };
  }
  if (typeof p.contentType === "string" && p.contentType !== "" && p.contentType !== "text/html") {
    return {
      contentStatus: "unsupported_content",
      ...base,
      error: makeError(
        "unsupported_content",
        `the document is not HTML (${p.contentType.slice(0, 64)})`,
      ),
    };
  }
  if (p.hasChallengeWidget === true || p.hasChallengeForm === true) {
    return {
      contentStatus: "needs_user_action",
      ...base,
      pending: { reason: "source_challenge", instruction: CHALLENGE_INSTRUCTION },
    };
  }
  if (p.hasConsent === true) {
    return {
      contentStatus: "needs_user_action",
      ...base,
      pending: { reason: "source_consent", instruction: CONSENT_INSTRUCTION },
    };
  }
  if (p.paywallMarker === true || p.paywallPhrase === true) {
    return {
      contentStatus: "access_required",
      ...base,
      error: makeError("access_required", "the page presents a paywall; access is not bypassed"),
    };
  }
  if (status === 401) {
    return {
      contentStatus: "access_required",
      ...base,
      error: makeError("access_required", "the server requires authentication"),
    };
  }
  if (status === 403 || status === 429) {
    return {
      contentStatus: "blocked",
      ...base,
      error: makeError("blocked", `the server refused the request (HTTP ${status})`),
    };
  }
  // HTTP errors are classified before any success text: a long 404/503 page
  // is an error page, not an article.
  if (status !== null && status >= 400) {
    return {
      contentStatus: "empty",
      ...base,
      error: makeError("empty", `no article text on the error page (HTTP ${status})`),
    };
  }
  // A recognized error page (title like "404 - Page not found") served with
  // a 2xx status is an error, not an article, whatever its length.
  if (p.errorTitle === true) {
    return {
      contentStatus: "empty",
      ...base,
      error: makeError("empty", "the page presents an error title and no article is declared"),
    };
  }
  // A visible password form in the main content is an access wall even when
  // the page carries a lot of text.
  if (p.hasContentLoginForm === true) {
    return {
      contentStatus: "access_required",
      ...base,
      error: makeError("access_required", "the page requires login to continue"),
    };
  }
  if (isReaderArticle(p)) {
    return { contentStatus: "ok", ...base, text: typeof p.text === "string" ? p.text : "" };
  }
  if (p.hasLoginForm === true) {
    return {
      contentStatus: "access_required",
      ...base,
      error: makeError("access_required", "the page shows a login form and no article text"),
    };
  }
  return {
    contentStatus: "empty",
    ...base,
    error: makeError("empty", "the page has no main content text"),
  };
}

function isTimeoutCause(cause) {
  if (!cause) {
    return false;
  }
  const text = `${cause.name ?? ""} ${cause.message ?? cause}`;
  return /timeout|timed out|TimeoutError/i.test(text);
}

function deadlineCall(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("reader stage timed out")), Math.max(1, ms));
    }),
  ]).finally(() => clearTimeout(timer));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function boundedString(value, size) {
  const points = Array.from(typeof value === "string" ? value : "");
  if (points.length === 0) {
    return null;
  }
  return points.length > size ? points.slice(0, size).join("") : points.join("");
}

function sameDocumentUrl(raw, finalUrl) {
  try {
    const a = new URL(String(raw ?? ""));
    const b = new URL(String(finalUrl ?? ""));
    a.hash = "";
    b.hash = "";
    return a.href === b.href;
  } catch {
    return false;
  }
}

export function createReaderAdapter(options = {}) {
  const emptyWaitMs = Number.isFinite(options.emptyWaitMs)
    ? Math.max(0, Math.min(10000, Math.floor(options.emptyWaitMs)))
    : DEFAULT_EMPTY_WAIT_MS;

  function outcome(contentStatus, fields = {}) {
    const result = {
      contentStatus,
      text: typeof fields.text === "string" ? fields.text : "",
      title: typeof fields.title === "string" ? fields.title : "",
      requestedUrl: typeof fields.requestedUrl === "string" ? fields.requestedUrl : null,
      observedUrl: typeof fields.observedUrl === "string" ? fields.observedUrl : null,
      extractionMethod: typeof fields.extractionMethod === "string" ? fields.extractionMethod : "none",
      sourceTruncated: fields.sourceTruncated === true,
      error: fields.error ?? null,
    };
    if (contentStatus === "needs_user_action") {
      result.pending = fields.pending ?? null;
      result.pendingState = fields.pendingState ?? null;
    }
    return result;
  }

  function stageContext(ctx) {
    const deadline = Math.min(
      Date.now() + Math.max(0, Number(ctx.remainingMs) || 0),
      Number.isFinite(ctx.deadlineAtMs) ? ctx.deadlineAtMs : Infinity,
    );
    return {
      deadline,
      remaining: () => Math.max(0, deadline - Date.now()),
    };
  }

  // The main document status of the current navigation, from the tab's
  // request log. The adapter treats 4xx/5xx documents as loaded DOM; the
  // status still distinguishes an error page from a normal one.
  //
  // The wait is bounded by the remaining stage budget (CONTRACT_05 review
  // C05-R4): a request log that does not answer in time is a finite
  // timeout, never a reason to keep the operation — and its tab — alive.
  // A log that resolves after the deadline is discarded; content read past
  // the budget is not published.
  async function mainDocumentStatus(ctx, stage, record, finalUrl) {
    const { remaining } = stage;
    const waitMs = remaining();
    if (waitMs <= 0) {
      return { status: null, overdue: true };
    }
    let requests;
    try {
      requests = await deadlineCall(ctx.browser.tab(record.name).requests(), waitMs);
    } catch {
      return { status: null, overdue: true };
    }
    if (remaining() <= 0) {
      return { status: null, overdue: true };
    }
    for (let i = requests.length - 1; i >= 0; i -= 1) {
      const request = requests[i];
      if (!request || request.resourceType !== "document") {
        continue;
      }
      if (typeof request.status !== "number") {
        continue;
      }
      if (sameDocumentUrl(request.url, finalUrl)) {
        return { status: request.status, overdue: false };
      }
    }
    return { status: null, overdue: false };
  }

  // Bounded settle: a 2xx document without article text may still be
  // rendering (late JS). Re-read at 250 ms intervals up to emptyWaitMs.
  // Error pages (status >= 400) and login walls are terminal immediately.
  // setKeep marks a pause so the caller keeps its slot open.
  async function extractSettled(ctx, record, targetUrl, stage, setKeep) {
    const { deadline, remaining } = stage;
    const settleDeadline = Math.min(deadline, Date.now() + emptyWaitMs);
    let page = null;
    let status = null;
    let cls = null;
    let sawPause = false;
    while (true) {
      if (remaining() < 500) {
        return outcome("timeout", {
          requestedUrl: targetUrl,
          observedUrl: record.url ?? null,
          error: makeError("timeout", "no browser time remains for the page read"),
        });
      }
      try {
        page = await deadlineCall(
          ctx.browser.tab(record.name).evaluate(extractReaderDocument),
          Math.min(EXTRACTION_TIMEOUT_MS, remaining()),
        );
      } catch (cause) {
        if (isTimeoutCause(cause)) {
          return outcome("timeout", {
            requestedUrl: targetUrl,
            observedUrl: record.url ?? null,
            error: makeError("timeout", "the page read timed out"),
          });
        }
        return outcome("extraction_error", {
          requestedUrl: targetUrl,
          observedUrl: record.url ?? null,
          error: makeError("extraction_error", "the page could not be read"),
        });
      }
      if (!page || typeof page !== "object") {
        return outcome("extraction_error", {
          requestedUrl: targetUrl,
          observedUrl: record.url ?? null,
          error: makeError("extraction_error", "the page read returned no DOM snapshot"),
        });
      }
      if (page.hrefOverflow === true) {
        // The page changed its own address to a value beyond the URL limit
        // after the load (e.g. history.replaceState). Its prefix was never
        // the page's address: it is neither published as observedUrl nor
        // used for anything — the read ends diagnostic.
        return outcome("navigation_error", {
          requestedUrl: targetUrl,
          observedUrl: null,
          error: makeError(
            "navigation_error",
            "the page address exceeds the URL limit and cannot be verified",
          ),
        });
      }
      if (status === null) {
        const probeStatus = await mainDocumentStatus(ctx, stage, record, page.href);
        if (probeStatus.overdue) {
          return outcome("timeout", {
            requestedUrl: targetUrl,
            observedUrl: typeof page.href === "string" ? page.href : null,
            error: makeError("timeout", "browser time ran out while reading the page request log"),
          });
        }
        status = probeStatus.status;
      }
      cls = classifyReaderDocument(page, { status });
      const base = {
        requestedUrl: targetUrl,
        observedUrl: typeof page.href === "string" ? page.href : null,
        title: typeof page.title === "string" ? page.title : "",
        extractionMethod: cls.method ? `dom:${cls.method}` : "none",
        sourceTruncated: page.textTruncated === true,
      };
      if (cls.contentStatus === "needs_user_action") {
        sawPause = true;
        setKeep(true);
        return outcome("needs_user_action", {
          ...base,
          pending: cls.pending,
          pendingState: {
            slot: READ_SLOT,
            documentKey: `${page.href}|${page.timeOrigin}`,
            requestedUrl: targetUrl,
          },
        });
      }
      const canSettle =
        cls.contentStatus === "empty" &&
        page.hasLoginForm !== true &&
        (status === null || status === 304 || (status >= 200 && status < 400));
      if (!canSettle || sawPause || Date.now() >= settleDeadline) {
        return outcome(cls.contentStatus, cls.contentStatus === "ok" ? { ...base, text: cls.text } : { ...base, error: cls.error });
      }
      await sleep(Math.min(250, Math.max(0, settleDeadline - Date.now())));
    }
  }

  // Resolve an unresolved source (url null + diagnosticHref) with one bounded
  // probe navigation under the search engine's allowlist. The external
  // redirect is blocked before delivery by the adapter; the destination
  // address comes from the adapter's request-log result (destinationUrl,
  // passed whole by the adapter — truncated prefixes are never navigated).
  // The probe reference itself (probeHref, the full un-truncated href) must
  // pass assessUrl before any browser work: an over-limit reference stays
  // unresolvable.
  async function probeUnresolved(ctx, stage) {
    const { remaining } = stage;
    const source = ctx.source ?? {};
    const occurrences = Array.isArray(source.occurrences) ? source.occurrences : [];
    const engine = occurrences.length > 0 && typeof occurrences[0].engine === "string" ? occurrences[0].engine : null;
    const probe = engine ? ENGINE_PROBE[engine] : null;
    const href = typeof ctx.probeHref === "string" ? ctx.probeHref.trim() : "";
    if (!probe || href === "") {
      return { status: "unresolvable", detail: "no engine-internal reference to probe" };
    }
    let absolute;
    try {
      const url = new URL(href, probe.base);
      absolute = url.href;
      if (url.origin !== new URL(probe.base).origin) {
        // An absolute reference that is not on the engine host is not an
        // engine-internal wrapper. It is already known to be unusable (that
        // is why the source is unresolved) and must not be navigated to.
        return { status: "unresolvable", detail: "the reference is not an engine-internal wrapper" };
      }
    } catch {
      return { status: "unresolvable", detail: "the reference is not parsable" };
    }
    const assessedReference = assessUrl(absolute);
    if (!assessedReference.ok) {
      // A reference beyond the URL limit is never truncated into a new
      // address; it stays unresolvable without a browser call.
      return { status: "unresolvable", detail: "the engine reference does not pass the URL limit" };
    }
    if (remaining() < 1000) {
      return { status: "timeout" };
    }
    const opened = await ctx.browserAdapter.openTab(ctx.task, {
      slot: PROBE_SLOT,
      url: assessedReference.url,
      allowedHosts: probe.hosts,
      kind: "probe",
      timeoutMs: Math.min(NAVIGATION_TIMEOUT_MS, remaining()),
    });
    if (opened.ok) {
      // The wrapper page loaded on the engine host: no external redirect
      // happened (expired or invalid link). It is engine content, not the
      // article, and is never read as one.
      await ctx.browserAdapter.closeSlot(ctx.task, PROBE_SLOT);
      return { status: "unresolvable", detail: "the wrapper did not redirect to an external destination" };
    }
    if (opened.code === "timeout") {
      return { status: "timeout" };
    }
    if (opened.code === "budget_exhausted") {
      return { status: "budget_exhausted" };
    }
    if (
      opened.code === "navigation_blocked" &&
      opened.stage === "redirect" &&
      typeof opened.destinationUrl === "string" &&
      opened.destinationUrl !== ""
    ) {
      const assessed = assessUrl(opened.destinationUrl);
      if (!assessed.ok) {
        const destination = ctx.browserAdapter.hostOf(opened.destinationUrl);
        return {
          status: "blocked_destination",
          destination: destination ?? null,
        };
      }
      const destinationHost = ctx.browserAdapter.hostOf(assessed.url);
      if (destinationHost !== null && probe.isEngineHost(destinationHost)) {
        return { status: "unresolvable", detail: "the destination is on the engine host" };
      }
      return { status: "resolved", url: assessed.url };
    }
    return { status: "failed", code: typeof opened.code === "string" ? opened.code : "navigation_error" };
  }

  function probeFailure(probe, requestedUrl) {
    if (probe.status === "timeout") {
      return outcome("timeout", {
        requestedUrl,
        error: makeError("timeout", "the opaque link probe timed out"),
      });
    }
    if (probe.status === "budget_exhausted") {
      return outcome("budget_exhausted", {
        requestedUrl,
        error: makeError("budget_exhausted", "no browser time remains for the opaque link probe"),
      });
    }
    if (probe.status === "blocked_destination") {
      return outcome("navigation_error", {
        requestedUrl,
        error: makeError(
          "navigation_error",
          probe.destination
            ? `the redirect destination ${probe.destination} is not a usable http(s) address`
            : "the redirect destination is not a usable http(s) address",
        ),
      });
    }
    if (probe.status === "unresolvable") {
      return outcome("navigation_error", {
        requestedUrl,
        error: makeError("navigation_error", `the opaque link did not resolve: ${probe.detail}`),
      });
    }
    return outcome("navigation_error", {
      requestedUrl,
      error: makeError("navigation_error", "the opaque link probe failed"),
    });
  }

  function openFailure(opened, targetUrl) {
    const base = { requestedUrl: targetUrl, observedUrl: null };
    if (opened.code === "timeout") {
      return outcome("timeout", {
        ...base,
        error: opened.error ?? makeError("timeout", "the source navigation timed out"),
      });
    }
    if (opened.code === "budget_exhausted") {
      return outcome("budget_exhausted", {
        ...base,
        error: opened.error ?? makeError("budget_exhausted", "no browser time remains"),
      });
    }
    if (opened.code === "policy" || opened.code === "invalid_source") {
      return outcome("invalid_source", {
        ...base,
        error: opened.error ?? makeError("invalid_source", "the source address is not usable"),
      });
    }
    return outcome("navigation_error", {
      ...base,
      error: opened.error ?? makeError("navigation_error", "the source could not be opened"),
    });
  }

  async function openSource(ctx) {
    const adapter = ctx.browserAdapter;
    const requestedUrl = typeof ctx.requestedUrl === "string" ? ctx.requestedUrl : null;
    if (!adapter || adapter.available === false || !ctx.browser) {
      return outcome("extraction_error", {
        requestedUrl,
        error: makeError("adapter_unavailable", "the browser adapter is not available"),
      });
    }
    const stage = stageContext(ctx);
    if (stage.remaining() < 1000) {
      return outcome("budget_exhausted", {
        requestedUrl,
        error: makeError("budget_exhausted", "no browser time remains for the source read"),
      });
    }
    let keep = false;
    try {
      // 1. Resolve the target address.
      let targetUrl = requestedUrl;
      if (targetUrl === null) {
        const probe = await probeUnresolved(ctx, stage);
        if (probe.status !== "resolved") {
          return probeFailure(probe, requestedUrl);
        }
        targetUrl = probe.url;
      } else {
        const assessed = assessUrl(targetUrl);
        if (!assessed.ok) {
          return outcome("invalid_source", { requestedUrl, error: assessed.error });
        }
        targetUrl = assessed.url;
      }
      // 2. Documents/media/downloads are not readable articles: decided
      //    before any navigation.
      if (isUnsupportedPath(targetUrl)) {
        return outcome("unsupported_content", {
          requestedUrl: targetUrl,
          error: makeError("unsupported_content", "the source is a document, media or download, not an HTML page"),
        });
      }
      // 3. Own tab on the verified host (www/apex pair), adapter policy applies.
      const host = adapter.hostOf(targetUrl);
      const allowedHosts =
        host === null ? [] : host.startsWith("www.") ? [host, host.slice(4)] : [host, `www.${host}`];
      if (allowedHosts.length === 0) {
        return outcome("invalid_source", {
          requestedUrl: targetUrl,
          error: makeError("invalid_source", "the source address has no usable host"),
        });
      }
      const opened = await adapter.openTab(ctx.task, {
        slot: READ_SLOT,
        url: targetUrl,
        allowedHosts,
        kind: "read",
        timeoutMs: Math.min(NAVIGATION_TIMEOUT_MS, stage.remaining()),
      });
      if (!opened.ok) {
        return openFailure(opened, targetUrl);
      }
      // 4. Read the DOM; the navigation commit is not the content check.
      const result = await extractSettled(ctx, opened.record, targetUrl, stage, (paused) => {
        keep = paused;
      });
      return result;
    } catch (cause) {
      return outcome(isTimeoutCause(cause) ? "timeout" : "navigation_error", {
        requestedUrl,
        error: makeError(
          isTimeoutCause(cause) ? "timeout" : "navigation_error",
          cause && cause.message ? String(cause.message) : "the source read failed",
        ),
      });
    } finally {
      if (!keep) {
        await adapter.closeSlot(ctx.task, READ_SLOT);
      }
    }
  }

  async function resumeSource(ctx) {
    const adapter = ctx.browserAdapter;
    if (!adapter || adapter.available === false || !ctx.browser) {
      return outcome("extraction_error", {
        error: makeError("adapter_unavailable", "the browser adapter is not available"),
      });
    }
    const state = ctx.state !== null && typeof ctx.state === "object" ? ctx.state : {};
    const slot = typeof state.slot === "string" ? state.slot : READ_SLOT;
    const requestedUrl =
      typeof state.requestedUrl === "string"
        ? state.requestedUrl
        : typeof ctx.requestedUrl === "string"
          ? ctx.requestedUrl
          : null;
    const record = ctx.task && ctx.task.browser && ctx.task.browser.tabs ? ctx.task.browser.tabs.get(slot) ?? null : null;
    const checked = await adapter.verifyRecord(ctx.task, record);
    if (!checked.ok) {
      return outcome("stale_source", {
        requestedUrl,
        error: makeError("stale_source", "the paused browser tab is no longer available"),
      });
    }
    const stage = stageContext(ctx);
    if (stage.remaining() < 500) {
      return outcome("timeout", {
        requestedUrl,
        observedUrl: record.url ?? null,
        error: makeError("timeout", "no browser time remains for the page re-read"),
      });
    }
    let keep = false;
    try {
      // Re-read the current document: no reload, no submit, no navigation.
      // After a manual action the document may have legitimately changed
      // (a solved challenge redirects); it must still be on the tab's
      // verified hosts.
      let page = null;
      try {
        page = await deadlineCall(
          ctx.browser.tab(record.name).evaluate(extractReaderDocument),
          Math.min(EXTRACTION_TIMEOUT_MS, stage.remaining()),
        );
      } catch (cause) {
        if (isTimeoutCause(cause)) {
          return outcome("timeout", {
            requestedUrl,
            observedUrl: record.url ?? null,
            error: makeError("timeout", "the page re-read timed out"),
          });
        }
        return outcome("extraction_error", {
          requestedUrl,
          observedUrl: record.url ?? null,
          error: makeError("extraction_error", "the page could not be re-read"),
        });
      }
      if (!page || typeof page !== "object") {
        return outcome("extraction_error", {
          requestedUrl,
          observedUrl: record.url ?? null,
          error: makeError("extraction_error", "the page re-read returned no DOM snapshot"),
        });
      }
      if (page.hrefOverflow === true) {
        // Same rule as after navigation: an over-limit DOM address is
        // reported, never published or matched as a truncated prefix.
        return outcome("navigation_error", {
          requestedUrl,
          observedUrl: null,
          error: makeError(
            "navigation_error",
            "the page address exceeds the URL limit and cannot be verified",
          ),
        });
      }
      const href = typeof page.href === "string" ? page.href : "";
      if (!adapter.isHostAllowedInList(href, record.allowedHosts) && !href.startsWith("chrome-error:")) {
        return outcome("navigation_error", {
          requestedUrl,
          error: makeError("navigation_error", "the page left the tab's allowed hosts"),
        });
      }
      const probeStatus = await mainDocumentStatus(ctx, stage, record, href);
      if (probeStatus.overdue) {
        return outcome("timeout", {
          requestedUrl,
          observedUrl: href !== "" ? href : null,
          error: makeError("timeout", "browser time ran out while reading the page request log"),
        });
      }
      const status = probeStatus.status;
      const cls = classifyReaderDocument(page, { status });
      const base = {
        requestedUrl,
        observedUrl: href !== "" ? href : null,
        title: typeof page.title === "string" ? page.title : "",
        extractionMethod: cls.method ? `dom:${cls.method}` : "none",
        sourceTruncated: page.textTruncated === true,
      };
      if (cls.contentStatus === "needs_user_action") {
        // The manual action is not complete: the same pause, nothing new is
        // submitted or reloaded.
        keep = true;
        return outcome("needs_user_action", {
          ...base,
          pending: cls.pending,
          pendingState: {
            slot,
            documentKey: `${page.href}|${page.timeOrigin}`,
            requestedUrl,
          },
        });
      }
      return outcome(cls.contentStatus, cls.contentStatus === "ok" ? { ...base, text: cls.text } : { ...base, error: cls.error });
    } catch (cause) {
      return outcome(isTimeoutCause(cause) ? "timeout" : "navigation_error", {
        requestedUrl,
        error: makeError(
          isTimeoutCause(cause) ? "timeout" : "navigation_error",
          cause && cause.message ? String(cause.message) : "the source resume failed",
        ),
      });
    } finally {
      if (!keep) {
        await adapter.closeSlot(ctx.task, slot);
      }
    }
  }

  return {
    open: (ctx) => openSource(ctx),
    resume: (ctx) => resumeSource(ctx),
  };
}
