import { createBudget } from "./budget.js";
import { createBrowserState } from "./lifecycle.js";

export function createTask({ id, config, limits, createdAtMs }) {
  return {
    id,
    config,
    limits,
    createdAtMs,
    closedAtMs: null,
    lastActivityMs: createdAtMs,
    activeMs: 0,
    status: "active",
    busy: false,
    pending: null,
    browser: createBrowserState(),
    budget: createBudget(limits),
    sources: new Map(),
    snapshots: new Map(),
    snapshotSeq: 0,
    cursors: new Map(),
    operations: new Map(),
  };
}

function dropCursorsForSnapshot(task, snapshotId) {
  for (const [token, cursor] of task.cursors) {
    if (cursor.snapshotId === snapshotId) {
      task.cursors.delete(token);
    }
  }
}

export function dropSource(task, sourceId) {
  const source = task.sources.get(sourceId);
  if (!source) {
    return;
  }
  if (source.snapshotId && task.snapshots.has(source.snapshotId)) {
    dropCursorsForSnapshot(task, source.snapshotId);
    task.snapshots.delete(source.snapshotId);
  }
  task.sources.delete(sourceId);
}

export function addSource(task, doc) {
  task.sources.set(doc.sourceId, doc);
  while (task.sources.size > task.limits.maxSourcesPerTask) {
    const oldest = task.sources.keys().next().value;
    dropSource(task, oldest);
  }
}

export function storeSnapshot(task, source, text, context) {
  if (source.snapshotId && task.snapshots.has(source.snapshotId)) {
    dropCursorsForSnapshot(task, source.snapshotId);
    task.snapshots.delete(source.snapshotId);
  }
  task.snapshotSeq += 1;
  const snapshotId = `${source.sourceId}:${task.snapshotSeq}`;
  const snapshot = {
    snapshotId,
    sourceId: source.sourceId,
    text,
    requestedUrl: context.requestedUrl ?? null,
    observedUrl: context.observedUrl ?? null,
    title: context.title ?? source.title,
    retrievedAt: context.retrievedAt ?? null,
    extractionMethod: context.extractionMethod ?? "none",
    sourceTruncated: Boolean(context.sourceTruncated),
    createdAtMs: context.nowMs,
  };
  task.snapshots.set(snapshotId, snapshot);
  source.snapshotId = snapshotId;

  while (task.snapshots.size > task.limits.maxSnapshotsPerTask) {
    const oldestId = task.snapshots.keys().next().value;
    dropCursorsForSnapshot(task, oldestId);
    const oldest = task.snapshots.get(oldestId);
    const owner = oldest ? task.sources.get(oldest.sourceId) : null;
    if (owner && owner.snapshotId === oldestId) {
      owner.snapshotId = null;
    }
    task.snapshots.delete(oldestId);
  }
  return snapshot;
}

export function putCursor(task, cursor) {
  task.cursors.set(cursor.token, cursor);
  while (task.cursors.size > task.limits.maxCursorsPerTask) {
    const oldest = task.cursors.keys().next().value;
    task.cursors.delete(oldest);
  }
}

export function resolveCursor(task, token, sourceId) {
  const cursor = task.cursors.get(token);
  if (!cursor || cursor.sourceId !== sourceId) {
    return null;
  }
  if (!task.snapshots.has(cursor.snapshotId)) {
    return null;
  }
  return cursor;
}

export function recordOperation(task, operation) {
  task.operations.set(operation.id, operation);
  for (const [id, record] of task.operations) {
    if (task.operations.size <= task.limits.maxOperationsPerTask) {
      break;
    }
    if (record.state === "done" && id !== operation.id) {
      task.operations.delete(id);
    }
  }
}

export function clearPending(task) {
  task.pending = null;
  if (task.status === "pending") {
    task.status = "active";
  }
}

export function closeTaskState(task, nowMs) {
  if (task.status === "closed") {
    return {
      closed: false,
      pendingCancelled: false,
      releasedSources: 0,
      releasedSnapshots: 0,
      releasedCursors: 0,
    };
  }
  const summary = {
    closed: true,
    pendingCancelled: Boolean(task.pending),
    releasedSources: task.sources.size,
    releasedSnapshots: task.snapshots.size,
    releasedCursors: task.cursors.size,
  };
  task.pending = null;
  task.sources.clear();
  task.snapshots.clear();
  task.cursors.clear();
  task.operations.clear();
  task.status = "closed";
  task.closedAtMs = nowMs;
  return summary;
}
