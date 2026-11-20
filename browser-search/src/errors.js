import { LIMITS } from "./version.js";
import { collapseSingleLine, truncateText } from "./text.js";

// Public error text must not carry runtime diagnostics (C06-R2): stack
// frames, file:// URIs, Windows/POSIX paths (segments may contain spaces,
// be relative, or follow a network URL) and module paths (node:internal/…)
// are internal data. Two layers:
// 1. Boundary rule (primary): exception text is replaced by a controlled
//    fallback at every catch site via `exceptionText` — only errors the
//    library itself created carry the private origin marker (makeError) and
//    pass their (already sanitized) text. Runtime exception text is never
//    published verbatim: a runtime exception may carry any code (including
//    a library code such as runtime_error) and any message, so trust is by
//    provenance, not by code match (C06-R2 round 5).
// 2. Sanitizer (defense in depth): makeError replaces a message wholesale
//    with the controlled description "runtime error" when it detects an
//    internal path, URI, or stack frame. Controlled project diagnostics
//    (including a blocked redirect destination with a network URL) pass
//    unchanged; the only URLs they embed are network addresses. Page/article
//    content never passes through makeError.
const RUNTIME_ERROR_TEXT = "runtime error";
const FILE_URI = /file:\/\//i;
// a drive letter (C:\) that is not the tail of a word like "http://"
const WINDOWS_PATH = /(?<![A-Za-z0-9])[A-Za-z]:[\\/]/;
// scheme:segment/… without the :// of a network URL (node:internal/…)
const SCHEME_PATH = /[A-Za-z][A-Za-z0-9._+-]*:\S*\//;
// two slash-separated segments (a path); network URLs are stripped first
const POSIX_PATH = /\/\S+\/\S+/;
const STACK_FRAME = /\bat\s+(?:async\s+)?[A-Za-z_$][\w$]*/;
const NETWORK_URL = /[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g;

export function sanitizeDiagnosticText(value) {
  if (typeof value !== "string" || value === "") {
    return "";
  }
  const first = value.split("\n").find((line) => line.trim() !== "") ?? "";
  const collapsed = first.replace(/\s+/gu, " ").trim();
  if (collapsed === "") {
    return "";
  }
  // Network URLs are stripped from the space-separated line, where the \S+
  // token stops at whitespace: an internal path that follows the URL stays
  // detectable. Compacting first would let the URL token swallow the rest
  // of the line, including the path (C06-R2 round 3).
  const withoutUrls = collapsed.replace(NETWORK_URL, " ");
  const compact = withoutUrls.replace(/\s+/gu, "");
  const internal =
    FILE_URI.test(collapsed) ||
    WINDOWS_PATH.test(compact) ||
    SCHEME_PATH.test(compact) ||
    POSIX_PATH.test(compact) ||
    STACK_FRAME.test(collapsed);
  return internal ? RUNTIME_ERROR_TEXT : collapsed;
}

export const CODES = Object.freeze({
  INVALID_CONFIG: "invalid_config",
  INVALID_INPUT: "invalid_input",
  TASK_ACTIVE: "task_active",
  UNKNOWN_TASK: "unknown_task",
  TASK_CLOSED: "task_closed",
  UNKNOWN_SOURCE: "unknown_source",
  INVALID_SOURCE: "invalid_source",
  STALE_SOURCE: "stale_source",
  UNKNOWN_OPERATION: "unknown_operation",
  EXPIRED_OPERATION: "expired_operation",
  OPERATION_PENDING: "operation_pending",
  OPERATION_IN_PROGRESS: "operation_in_progress",
  BUDGET_EXHAUSTED: "budget_exhausted",
  STALE_TAB: "stale_tab",
  TAB_CAPACITY: "tab_capacity",
  NAVIGATION_BLOCKED: "navigation_blocked",
  UNRECOGNIZED_PAGE: "unrecognized_page",
  PAGE_CHANGED: "page_changed",
  CLOSE_FAILED: "close_failed",
  ADAPTER_UNAVAILABLE: "adapter_unavailable",
  ENGINES_FAILED: "engines_failed",
  EMPTY_CONTENT: "empty_content",
  CANCELLED: "cancelled",
  RUNTIME_ERROR: "runtime_error",
});

export const ENGINE_STATUS = Object.freeze({
  OK: "ok",
  EMPTY: "empty",
  BLOCKED: "blocked",
  NEEDS_USER_ACTION: "needs_user_action",
  TIMEOUT: "timeout",
  MARKUP_CHANGED: "markup_changed",
  NAVIGATION_ERROR: "navigation_error",
  BUDGET_EXHAUSTED: "budget_exhausted",
  CANCELLED: "cancelled",
  NOT_ATTEMPTED: "not_attempted",
});

export const CONTENT_STATUS = Object.freeze({
  OK: "ok",
  EMPTY: "empty",
  UNSUPPORTED_CONTENT: "unsupported_content",
  ACCESS_REQUIRED: "access_required",
  BLOCKED: "blocked",
  NEEDS_USER_ACTION: "needs_user_action",
  TIMEOUT: "timeout",
  NAVIGATION_ERROR: "navigation_error",
  EXTRACTION_ERROR: "extraction_error",
  INVALID_SOURCE: "invalid_source",
  STALE_SOURCE: "stale_source",
  BUDGET_EXHAUSTED: "budget_exhausted",
});

export const URL_STATUS = Object.freeze({
  DIRECT: "direct",
  DECODED: "decoded",
  NAVIGATION_CONFIRMED: "navigation_confirmed",
  UNRESOLVED: "unresolved",
});

export const RESULT_STATUS = Object.freeze({
  OK: "ok",
  PARTIAL: "partial",
  FAILED: "failed",
  NEEDS_USER_ACTION: "needs_user_action",
  CANCELLED: "cancelled",
});

const ENGINE_STATUS_VALUES = new Set(Object.values(ENGINE_STATUS));
const CONTENT_STATUS_VALUES = new Set(Object.values(CONTENT_STATUS));
const URL_STATUS_VALUES = new Set(Object.values(URL_STATUS));

export function isEngineStatus(value) {
  return ENGINE_STATUS_VALUES.has(value);
}

export function isContentStatus(value) {
  return CONTENT_STATUS_VALUES.has(value);
}

export function isUrlStatus(value) {
  return URL_STATUS_VALUES.has(value);
}

// Origin marker for errors created by the library itself (C06-R2 round 5).
// A plain Symbol is module-private: nothing outside errors.js can set or
// read it, and objects from the OMP browser kernel or a page never carry
// it. Trust is therefore determined by provenance, not by a code value a
// runtime exception may happen to carry (e.g. code "runtime_error").
const LIBRARY_ERROR = Symbol("ompBrowserSearch.libraryError");

export function makeError(code, message) {
  const boundedMessage = truncateText(sanitizeDiagnosticText(message), LIMITS.errorMessageMaxChars);
  const boundedCode = truncateText(collapseSingleLine(String(code)), LIMITS.errorCodeMaxChars);
  const safeCode = boundedCode.text || "error";
  return { code: safeCode, message: boundedMessage.text || safeCode, [LIBRARY_ERROR]: true };
}

// Trust by origin: only objects the library created through makeError carry
// the private marker. A caught runtime exception may have any shape —
// including a "code" property that matches a library code — and is
// untrusted regardless (C06-R2 rounds 4–5).
export function isLibraryError(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    value[LIBRARY_ERROR] === true &&
    typeof value.message === "string"
  );
}

// The single rule for exception messages: an exception's own text is
// replaced by the caller's controlled fallback before it can reach a public
// envelope. Runtime exceptions may carry internal paths and stack frames in
// shapes that cannot be recognized exhaustively, so their text is never
// published verbatim. Only errors the library itself created pass through
// with their (already sanitized) message.
export function exceptionText(cause, fallback) {
  return isLibraryError(cause) ? cause.message : fallback;
}
