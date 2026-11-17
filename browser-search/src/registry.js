import { CODES, makeError } from "./errors.js";
import { closeTaskState, createTask } from "./state.js";

// Bounded in-memory registry. At most one live task; recently closed tasks are
// retained for idempotent close but never used to evict a pending task.
export function createRegistry({ limits, nowMs, makeTaskId, onRelease = null }) {
  const tasks = new Map();

  async function release(task, reason) {
    if (typeof onRelease !== "function") {
      return;
    }
    try {
      await onRelease(task, reason);
    } catch {
      // Expiry cleanup is best effort; the original task state stays intact.
    }
  }

  function pruneClosed() {
    const closed = [...tasks.values()]
      .filter((task) => task.status === "closed")
      .sort((a, b) => (a.closedAtMs ?? 0) - (b.closedAtMs ?? 0));
    while (closed.length > limits.maxRetainedClosedTasks) {
      const oldest = closed.shift();
      tasks.delete(oldest.id);
    }
  }

  async function sweep(now = nowMs()) {
    for (const task of tasks.values()) {
      if (task.pending && now >= task.pending.expiresAtMs) {
        const operation = task.operations.get(task.pending.operationId);
        if (operation) {
          operation.state = "done";
          operation.resumeState = null;
          operation.result = {
            status: "failed",
            error: makeError(CODES.EXPIRED_OPERATION, "manual action expired"),
            payload: null,
          };
        }
        task.pending = null;
        if (task.status === "pending") {
          task.status = "active";
        }
        await release(task, "expired");
      }
    }
    pruneClosed();
  }

  function liveTask() {
    for (const task of tasks.values()) {
      if (task.status !== "closed") {
        return task;
      }
    }
    return null;
  }

  function enforceEntries() {
    while (tasks.size > limits.maxRegistryEntries) {
      let removed = false;
      for (const task of tasks.values()) {
        if (task.status === "closed") {
          tasks.delete(task.id);
          removed = true;
          break;
        }
      }
      if (!removed) {
        break;
      }
    }
  }

  async function create(config) {
    await sweep();
    if (liveTask()) {
      return {
        ok: false,
        error: makeError(CODES.TASK_ACTIVE, "another task is active; close it first"),
      };
    }
    const task = createTask({
      id: makeTaskId(),
      config,
      limits,
      createdAtMs: nowMs(),
    });
    tasks.set(task.id, task);
    pruneClosed();
    enforceEntries();
    return { ok: true, task };
  }

  function get(id) {
    return tasks.get(id) ?? null;
  }

  function close(task) {
    const summary = closeTaskState(task, nowMs());
    pruneClosed();
    enforceEntries();
    return summary;
  }

  function stats() {
    let live = 0;
    let closed = 0;
    for (const task of tasks.values()) {
      if (task.status === "closed") {
        closed += 1;
      } else {
        live += 1;
      }
    }
    return { entries: tasks.size, live, closed };
  }

  return { create, get, liveTask, sweep, close, stats };
}
