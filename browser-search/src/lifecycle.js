import { CODES, exceptionText, makeError } from "./errors.js";

// Per-task browser ownership. Names are unique for this facade/task pair; a
// tab record is only ever closed when its live targetId still matches.
export function createBrowserState() {
  return {
    tabs: new Map(),
    nextSeq: 0,
    released: false,
    lastCleanupError: null,
    stats: { open: 0, goto: 0, read: 0, close: 0, targets: 0, popupsClosed: 0 },
  };
}

// Operation state machine: running -> waiting_user -> running -> done.
const TRANSITIONS = Object.freeze({
  running: new Set(["waiting_user", "done"]),
  waiting_user: new Set(["running", "done"]),
  done: new Set([]),
});

export function transitionOperation(operation, next) {
  if (!operation) {
    return false;
  }
  const allowed = TRANSITIONS[operation.state];
  if (!allowed || !allowed.has(next)) {
    return false;
  }
  operation.state = next;
  return true;
}

export function rememberCleanupError(task, cause) {
  if (!task || !task.browser) {
    return null;
  }
  // A cleanup exception's text is untrusted (C06-R2): controlled fallback.
  const message = exceptionText(cause, "cleanup failed");
  task.browser.lastCleanupError = makeError(CODES.RUNTIME_ERROR, message);
  return task.browser.lastCleanupError;
}
