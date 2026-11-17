import { SCHEMA_VERSION } from "./version.js";

export function isoUtc(ms) {
  return new Date(ms).toISOString();
}

// Common result envelope. Budget is null-valued before a task exists; payload
// fields (query/results/read data/cleanup) are merged after the budget.
export function buildEnvelope({
  task = null,
  operationId = null,
  startedAtMs,
  finishedAtMs,
  status,
  error = null,
  pending = null,
  payload = null,
}) {
  const budget = task
    ? task.budget.snapshot()
    : { remainingSearches: null, remainingReads: null, remainingTextChars: null };

  return {
    schemaVersion: SCHEMA_VERSION,
    taskId: task ? task.id : null,
    operationId,
    startedAt: isoUtc(startedAtMs),
    finishedAt: isoUtc(finishedAtMs),
    status,
    ...(error ? { error } : {}),
    ...(pending ? { pending } : {}),
    budget,
    ...(payload ?? {}),
  };
}
