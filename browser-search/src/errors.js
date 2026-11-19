import { LIMITS } from "./version.js";
import { collapseSingleLine, truncateText } from "./text.js";

// Public error text must not carry runtime diagnostics (C06-R2): stack
// frames live on lines after the first (or as inline "at <frame>" tokens),
// and internal file paths appear as file:// URIs, POSIX paths or Windows
// paths with an optional :line:col suffix. Error messages in this library
// are controlled phrases and never contain such tokens legitimately, so the
// stripping applies to every makeError message; page/article content never
// passes through makeError.
const INTERNAL_PATH =
  /file:\/\/[^\s"'`)\]]*|(?:\/[A-Za-z0-9._~-]+){2,}(?::\d+(?::\d+)?)?|[A-Za-z]:\\[^\s"'`)\]]*/g;
const STACK_FRAME = /\bat\s+(?:async\s+)?[A-Za-z_$][\w$]*(?:\.[\w$]+)*(?:\s*\([^)]*\))?/g;

export function sanitizeDiagnosticText(value) {
  if (typeof value !== "string" || value === "") {
    return "";
  }
  const first = value.split("\n").find((line) => line.trim() !== "") ?? "";
  return first
    .replace(INTERNAL_PATH, " ")
    .replace(STACK_FRAME, " ")
    .replace(/\s+/gu, " ")
    .trim();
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

export function makeError(code, message) {
  const boundedMessage = truncateText(sanitizeDiagnosticText(message), LIMITS.errorMessageMaxChars);
  const boundedCode = truncateText(collapseSingleLine(String(code)), LIMITS.errorCodeMaxChars);
  const safeCode = boundedCode.text || "error";
  return { code: safeCode, message: boundedMessage.text || safeCode };
}
