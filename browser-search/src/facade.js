import { LIMITS, SCHEMA_VERSION, LIB_VERSION } from "./version.js";
import {
  CODES,
  CONTENT_STATUS,
  ENGINE_STATUS,
  RESULT_STATUS,
  exceptionText,
  isContentStatus,
  isEngineStatus,
  makeError,
} from "./errors.js";
import { createIdGenerator, cryptoRandomHex } from "./ids.js";
import { createFileConfigSource, loadConfig } from "./config.js";
import {
  validateCloseInput,
  validateReadInput,
  validateResumeInput,
  validateSearchInput,
} from "./inputs.js";
import { assessUrl } from "./url_policy.js";
import {
  countReturnedForEngine,
  createMergeAccumulator,
  mergeEngineOutcome,
  publicResult,
} from "./normalize.js";
import { remainingWorkMs } from "./budget.js";
import { createBrowserAdapter } from "./browser.js";
import { transitionOperation } from "./lifecycle.js";
import { createRegistry } from "./registry.js";
import {
  addSource,
  clearPending,
  putCursor,
  recordOperation,
  resolveCursor,
  storeSnapshot,
} from "./state.js";
import { buildEnvelope, isoUtc } from "./envelope.js";
import { normalizeDisplayText, truncateText } from "./text.js";

export function createFacade(options = {}) {
  const limits = LIMITS;
  const clock =
    options.clock && typeof options.clock.now === "function"
      ? options.clock
      : { now: () => Date.now() };
  function nowMs() {
    return Number(clock.now());
  }

  const ids = createIdGenerator(options.randomHex ?? cryptoRandomHex);
  const configSource =
    typeof options.configSource === "string"
      ? createFileConfigSource(options.configSource)
      : (options.configSource ?? null);
  const engines = Array.isArray(options.engines)
    ? options.engines.filter((adapter) => adapter && typeof adapter.engine === "string")
    : [];
  const reader = options.reader ?? null;
  const browser = options.browser ?? null;
  const browserAdapter =
    options.browserAdapter ??
    (browser
      ? createBrowserAdapter({
          browser,
          limits,
          nowMs,
          randomHex: options.randomHex ?? cryptoRandomHex,
          headedDefault: options.headedDefault !== false,
        })
      : null);
  const registry = createRegistry({
    limits,
    nowMs,
    makeTaskId: ids.taskId,
    onRelease: async (task, reason) => {
      if (browserAdapter) {
        await browserAdapter.releaseTabs(task, { reason });
      }
    },
  });

  function engineNamesForMode(mode) {
    if (mode === "duckduckgo") {
      return ["duckduckgo"];
    }
    if (mode === "google") {
      return ["google"];
    }
    return ["duckduckgo", "google"];
  }

  function adapterFor(engine) {
    return engines.find((adapter) => adapter.engine === engine) ?? null;
  }

  function hasAnyAdapter(engineNames) {
    return engineNames.some((engine) => adapterFor(engine) !== null);
  }

  // Remaining browser work for the current invocation, counting time already
  // spent in this call but not wall time spent waiting for the user.
  function remainingOperationMs(task, startedAtMs) {
    const now = nowMs();
    const elapsed = Math.max(0, now - startedAtMs);
    return remainingWorkMs(task.activeMs + elapsed, limits);
  }

  function stageBudget(task, startedAtMs) {
    const now = nowMs();
    const remainingMs = remainingWorkMs(task.activeMs + Math.max(0, now - startedAtMs), limits);
    return { remainingMs, deadlineAtMs: now + remainingMs };
  }

  function noteActivity(task, startedAtMs) {
    const finishedAtMs = nowMs();
    if (task) {
      task.activeMs += Math.max(0, finishedAtMs - startedAtMs);
      task.lastActivityMs = finishedAtMs;
    }
    return finishedAtMs;
  }

  function beginOperation(task) {
    if (!task) {
      return true;
    }
    if (task.busy) {
      return false;
    }
    task.busy = true;
    return true;
  }

  function endOperation(task) {
    if (task) {
      task.busy = false;
    }
  }

  // Close tabs that no longer serve a pending manual action. Cleanup failures
  // are recorded on the task and never replace the operation's own result.
  async function releaseExceptPending(task) {
    if (!browserAdapter || !task || !task.browser) {
      return null;
    }
    const pendingOperation = task.pending
      ? task.operations.get(task.pending.operationId)
      : null;
    const keep = pendingOperation && pendingOperation.pendingSlot
      ? pendingOperation.pendingSlot
      : null;
    try {
      return await browserAdapter.releaseTabs(task, { except: keep, reason: "operation_end" });
    } catch (cause) {
      return null;
    }
  }

  async function failBusy(task, startedAtMs) {
    return failNow(
      task,
      null,
      startedAtMs,
      makeError(CODES.OPERATION_IN_PROGRESS, "another operation is running for this task"),
    );
  }

  function failNow(task, operationId, startedAtMs, error, payload = null) {
    const finishedAtMs = noteActivity(task, startedAtMs);
    return buildEnvelope({
      task,
      operationId,
      startedAtMs,
      finishedAtMs,
      status: RESULT_STATUS.FAILED,
      error,
      payload,
    });
  }

  function finalize(task, operation, startedAtMs, status, context = {}) {
    let error = context.error ?? null;
    let payload = context.payload ?? null;
    const pending = context.pending ?? null;
    const finishedAtMs = noteActivity(task, startedAtMs);
    let effectiveStatus = status;
    let effectivePending = pending;
    if (task && task.status === "closed" && status !== RESULT_STATUS.CANCELLED) {
      effectiveStatus = RESULT_STATUS.CANCELLED;
      effectivePending = null;
      error = makeError(CODES.CANCELLED, "task was closed");
      payload = null;
    }
    if (effectivePending) {
      transitionOperation(operation, "waiting_user");
      operation.result = null;
    } else {
      transitionOperation(operation, "done");
      operation.pendingSlot = null;
      operation.result = { status: effectiveStatus, error, payload };
      operation.resumeState = null;
    }
    return buildEnvelope({
      task,
      operationId: operation.id,
      startedAtMs,
      finishedAtMs,
      status: effectiveStatus,
      error,
      pending: effectivePending,
      payload,
    });
  }

  function notAttemptedOutcome(engine, message = null, code = CODES.ADAPTER_UNAVAILABLE) {
    return {
      engine,
      status: ENGINE_STATUS.NOT_ATTEMPTED,
      extractedCount: 0,
      returnedCount: 0,
      durationMs: 0,
      results: [],
      error: message ? makeError(code, message) : null,
      pending: null,
      pendingState: null,
    };
  }

  function normalizeAdapterError(rawError) {
    if (!rawError) {
      return null;
    }
    // Structured adapter output (not a caught exception): the code and
    // message pass through bounded, and makeError's sanitizer is the
    // protection against internal paths. Caught-exception text is replaced
    // at the catch sites via exceptionText (C06-R2).
    if (typeof rawError === "string") {
      return makeError(CODES.RUNTIME_ERROR, rawError);
    }
    if (typeof rawError === "object") {
      return makeError(rawError.code ?? CODES.RUNTIME_ERROR, rawError.message ?? String(rawError.code ?? "error"));
    }
    return makeError(CODES.RUNTIME_ERROR, "adapter error");
  }

  function normalizePendingPayload(value) {
    if (value === null || typeof value !== "object") {
      return null;
    }
    const reason = normalizeDisplayText(value.reason, limits.diagnosticMaxChars).text;
    const instruction = normalizeDisplayText(value.instruction, limits.diagnosticMaxChars).text;
    if (!reason && !instruction) {
      return null;
    }
    return {
      reason: reason || "manual_action_required",
      instruction: instruction || "Complete the browser prompt, then call resume.",
    };
  }

  function normalizeEngineOutcome(engine, raw, durationMs, limitPerEngine) {
    const source = raw !== null && typeof raw === "object" ? raw : {};
    let status = isEngineStatus(source.status) ? source.status : ENGINE_STATUS.NAVIGATION_ERROR;
    let error = normalizeAdapterError(source.error);
    const results = Array.isArray(source.results) ? source.results.slice(0, limitPerEngine) : [];
    const pending = normalizePendingPayload(source.pending);

    if (status === ENGINE_STATUS.NEEDS_USER_ACTION && pending === null) {
      status = ENGINE_STATUS.NAVIGATION_ERROR;
      error = makeError(
        CODES.RUNTIME_ERROR,
        "adapter reported needs_user_action without pending data",
      );
    }

    return {
      engine,
      status,
      extractedCount: Number.isInteger(source.extractedCount)
        ? Math.max(results.length, Math.min(limits.maxSourcesPerTask, source.extractedCount))
        : results.length,
      returnedCount: 0,
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      results,
      error,
      pending,
      pendingState: source.pendingState ?? null,
    };
  }

  async function runEngineSearch(engine, query, limitPerEngine, task, operationStartedAtMs) {
    const adapter = adapterFor(engine);
    if (!adapter) {
      return notAttemptedOutcome(engine, `no adapter installed for ${engine}`);
    }
    const budget = stageBudget(task, operationStartedAtMs);
    if (budget.remainingMs <= 0) {
      return notAttemptedOutcome(
        engine,
        "task active time is exhausted",
        CODES.BUDGET_EXHAUSTED,
      );
    }
    const adapterStartedAtMs = nowMs();
    let raw;
    try {
      raw = await adapter.search({
        taskId: task.id,
        task,
        browser,
        browserAdapter,
        query,
        limit: limitPerEngine,
        nowMs,
        remainingMs: budget.remainingMs,
        deadlineAtMs: budget.deadlineAtMs,
      });
    } catch (cause) {
      raw = {
        status: ENGINE_STATUS.NAVIGATION_ERROR,
        error: {
          code: CODES.RUNTIME_ERROR,
          message: exceptionText(cause, "adapter threw"),
        },
      };
    }
    return normalizeEngineOutcome(engine, raw, nowMs() - adapterStartedAtMs, limitPerEngine);
  }

  function aggregateSearch(outcomes, timeExhausted = false) {
    if (outcomes.length === 0) {
      return {
        status: RESULT_STATUS.FAILED,
        error: makeError(CODES.ENGINES_FAILED, "no engines configured"),
      };
    }
    if (outcomes.some((outcome) => outcome.status === ENGINE_STATUS.NEEDS_USER_ACTION)) {
      return { status: RESULT_STATUS.NEEDS_USER_ACTION };
    }
    if (outcomes.some((outcome) => outcome.status === ENGINE_STATUS.CANCELLED)) {
      return {
        status: RESULT_STATUS.CANCELLED,
        error: makeError(CODES.CANCELLED, "search was cancelled"),
      };
    }
    const succeeded = outcomes.filter(
      (outcome) =>
        outcome.status === ENGINE_STATUS.OK || outcome.status === ENGINE_STATUS.EMPTY,
    );
    if (timeExhausted) {
      return {
        status: succeeded.length > 0 ? RESULT_STATUS.PARTIAL : RESULT_STATUS.FAILED,
        error: makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted"),
      };
    }
    if (succeeded.length === outcomes.length) {
      return { status: RESULT_STATUS.OK };
    }
    if (succeeded.length > 0) {
      return { status: RESULT_STATUS.PARTIAL };
    }
    if (outcomes.every((outcome) => outcome.status === ENGINE_STATUS.BUDGET_EXHAUSTED)) {
      return {
        status: RESULT_STATUS.FAILED,
        error: makeError(CODES.BUDGET_EXHAUSTED, "search budget is exhausted"),
      };
    }
    if (outcomes.every((outcome) => outcome.status === ENGINE_STATUS.NOT_ATTEMPTED)) {
      return {
        status: RESULT_STATUS.FAILED,
        error: makeError(CODES.ADAPTER_UNAVAILABLE, "no engine adapters are installed"),
      };
    }
    const detail = outcomes.map((outcome) => `${outcome.engine}=${outcome.status}`).join(", ");
    return {
      status: RESULT_STATUS.FAILED,
      error: makeError(CODES.ENGINES_FAILED, `search failed: ${detail}`),
    };
  }

  function publicEngine(outcome, acc) {
    const engine = {
      engine: outcome.engine,
      status: outcome.status,
      extractedCount: outcome.extractedCount,
      returnedCount: countReturnedForEngine(acc, outcome.engine),
      durationMs: outcome.durationMs,
    };
    if (outcome.error) {
      engine.error = outcome.error;
    }
    return engine;
  }

  function searchPayload(query, displayOutcomes, acc) {
    return {
      query,
      engines: displayOutcomes.map((outcome) => publicEngine(outcome, acc)),
      results: acc.results.map(publicResult),
    };
  }

  function pauseSearch(task, operation, startedAtMs, resumeState, expiresAtMs = null) {
    const paused = resumeState.outcomes[resumeState.pausedIndex];
    const pendingData =
      (paused && paused.pending) ?? {
        reason: "manual_action_required",
        instruction: "Complete the browser prompt, then call resume.",
      };
    const expiry = expiresAtMs ?? nowMs() + limits.manualWaitSeconds * 1000;
    task.pending = {
      operationId: operation.id,
      phase: "search",
      reason: pendingData.reason,
      instruction: pendingData.instruction,
      expiresAtMs: expiry,
    };
    task.status = "pending";
    transitionOperation(operation, "waiting_user");
    operation.pendingSlot =
      paused && paused.pendingState && typeof paused.pendingState.slot === "string"
        ? paused.pendingState.slot
        : null;
    operation.resumeState = resumeState;

    const displayOutcomes = resumeState.engineNames.map(
      (engine, index) => resumeState.outcomes[index] ?? notAttemptedOutcome(engine),
    );
    const payload = searchPayload(resumeState.query, displayOutcomes, resumeState.acc);
    return finalize(task, operation, startedAtMs, RESULT_STATUS.NEEDS_USER_ACTION, {
      pending: {
        operationId: operation.id,
        phase: "search",
        reason: pendingData.reason,
        instruction: pendingData.instruction,
        expiresAt: isoUtc(expiry),
      },
      payload,
    });
  }

  function appendNotAttempted(state, message = null, code = null) {
    for (let index = state.outcomes.length; index < state.engineNames.length; index += 1) {
      state.outcomes.push(
        notAttemptedOutcome(
          state.engineNames[index],
          message,
          code ?? CODES.ADAPTER_UNAVAILABLE,
        ),
      );
    }
    state.nextIndex = state.engineNames.length;
  }

  async function runSearchLoop(task, operation, startedAtMs, resumeState, expiresAtMs) {
    if (resumeState.timeExhausted !== true) {
      resumeState.timeExhausted = false;
    }
    for (let index = resumeState.nextIndex; index < resumeState.engineNames.length; index += 1) {
      if (task.status === "closed") {
        // A public close that returned before this engine starts stops the
        // orchestration: no remaining engine is attempted (C06-R1).
        appendNotAttempted(resumeState, "task was closed", CODES.CANCELLED);
        break;
      }
      if (remainingOperationMs(task, startedAtMs) <= 0) {
        appendNotAttempted(
          resumeState,
          "task active time is exhausted",
          CODES.BUDGET_EXHAUSTED,
        );
        resumeState.timeExhausted = true;
        break;
      }

      const engine = resumeState.engineNames[index];
      const outcome = await runEngineSearch(
        engine,
        resumeState.query,
        resumeState.limitPerEngine,
        task,
        startedAtMs,
      );
      resumeState.outcomes.push(outcome);
      resumeState.nextIndex = index + 1;

      if (task.status === "closed") {
        // A public close that returned while this engine was running stops
        // the orchestration: the late outcome creates no pause, no merged
        // sources and no further engine (C06-R1).
        appendNotAttempted(resumeState, "task was closed", CODES.CANCELLED);
        break;
      }

      if (outcome.status === ENGINE_STATUS.CANCELLED) {
        // User cancellation stops the whole operation; remaining engines are
        // not attempted.
        appendNotAttempted(resumeState);
        break;
      }

      if (remainingOperationMs(task, startedAtMs) <= 0) {
        if (outcome.status === ENGINE_STATUS.NEEDS_USER_ACTION) {
          outcome.status = ENGINE_STATUS.BUDGET_EXHAUSTED;
          outcome.error = makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted");
          outcome.pending = null;
          outcome.pendingState = null;
        }
        const created = mergeEngineOutcome(
          resumeState.acc,
          outcome,
          resumeState.limitPerEngine,
          () => ids.sourceId(),
        );
        for (const doc of created) {
          addSource(task, doc);
        }
        appendNotAttempted(
          resumeState,
          "task active time is exhausted",
          CODES.BUDGET_EXHAUSTED,
        );
        resumeState.timeExhausted = true;
        break;
      }

      if (outcome.status === ENGINE_STATUS.NEEDS_USER_ACTION) {
        resumeState.pausedIndex = resumeState.outcomes.length - 1;
        return pauseSearch(task, operation, startedAtMs, resumeState, expiresAtMs);
      }

      const created = mergeEngineOutcome(
        resumeState.acc,
        outcome,
        resumeState.limitPerEngine,
        () => ids.sourceId(),
      );
      for (const doc of created) {
        addSource(task, doc);
      }
    }

    clearPending(task);
    const aggregate = aggregateSearch(resumeState.outcomes, resumeState.timeExhausted);
    const payload = searchPayload(resumeState.query, resumeState.outcomes, resumeState.acc);
    return finalize(task, operation, startedAtMs, aggregate.status, {
      error: aggregate.error,
      payload,
    });
  }

  async function search(input) {
    const startedAtMs = nowMs();
    const validation = validateSearchInput(input, limits);
    if (!validation.ok) {
      return failNow(null, null, startedAtMs, validation.error);
    }
    const { query, taskId, limitPerEngine } = validation.value;
    await registry.sweep();

    let task;
    let operation = null;
    let ownsLock = false;
    try {
      if (taskId === undefined) {
        if (registry.liveTask()) {
          return failNow(
            null,
            null,
            startedAtMs,
            makeError(CODES.TASK_ACTIVE, "another task is active; close it first"),
          );
        }
        const loaded = loadConfig(configSource);
        if (!loaded.ok) {
          return failNow(null, null, startedAtMs, loaded.error);
        }
        const plannedEngines = engineNamesForMode(loaded.config.engineMode);
        if (!hasAnyAdapter(plannedEngines)) {
          return failNow(
            null,
            null,
            startedAtMs,
            makeError(CODES.ADAPTER_UNAVAILABLE, "no engine adapters are installed"),
          );
        }
        const created = await registry.create(loaded.config);
        if (!created.ok) {
          return failNow(null, null, startedAtMs, created.error);
        }
        task = created.task;
      } else {
        task = registry.get(taskId);
        if (!task) {
          return failNow(null, null, startedAtMs, makeError(CODES.UNKNOWN_TASK, `unknown task ${taskId}`));
        }
        if (task.status === "closed") {
          return failNow(task, null, startedAtMs, makeError(CODES.TASK_CLOSED, "task is closed"));
        }
        if (task.pending) {
          return failNow(
            task,
            null,
            startedAtMs,
            makeError(CODES.OPERATION_PENDING, "a manual action is pending for this task"),
          );
        }
        if (!hasAnyAdapter(engineNamesForMode(task.config.engineMode))) {
          return failNow(
            task,
            null,
            startedAtMs,
            makeError(CODES.ADAPTER_UNAVAILABLE, "no engine adapters are installed"),
          );
        }
      }

      if (!beginOperation(task)) {
        return failBusy(task, startedAtMs);
      }
      ownsLock = true;

      if (remainingWorkMs(task.activeMs, limits) <= 0) {
        return failNow(
          task,
          null,
          startedAtMs,
          makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted"),
        );
      }
      if (!task.budget.canSearch()) {
        return failNow(
          task,
          null,
          startedAtMs,
          makeError(CODES.BUDGET_EXHAUSTED, "search budget is exhausted"),
        );
      }
      task.budget.consumeSearch();

      operation = {
        id: ids.operationId(),
        phase: "search",
        state: "running",
        result: null,
        resumeState: null,
        pendingSlot: null,
      };
      recordOperation(task, operation);

      const resumeState = {
        query,
        limitPerEngine,
        engineNames: engineNamesForMode(task.config.engineMode),
        nextIndex: 0,
        outcomes: [],
        acc: createMergeAccumulator(),
        pausedIndex: -1,
        timeExhausted: false,
      };
      return await runSearchLoop(task, operation, startedAtMs, resumeState, null);
    } finally {
      if (ownsLock) {
        await releaseExceptPending(task);
        endOperation(task);
      }
    }
  }

  function readPayload(source, fields) {
    const payload = {
      sourceId: source.sourceId,
      occurrences: source.occurrences.map((occurrence) => ({
        engine: occurrence.engine,
        rank: occurrence.rank,
      })),
      requestedUrl: fields.requestedUrl === undefined ? source.url : fields.requestedUrl,
      observedUrl: fields.observedUrl ?? null,
      title: fields.title === undefined ? source.title : fields.title,
      retrievedAt: fields.retrievedAt ?? null,
      contentStatus: fields.contentStatus,
      text: fields.text ?? "",
      extractionMethod: fields.extractionMethod ?? "none",
      truncated: Boolean(fields.truncated),
      sourceTruncated: Boolean(fields.sourceTruncated),
      nextCursor: fields.nextCursor ?? null,
    };
    return payload;
  }

  function failedReadPayload(source, contentStatus, requestedUrl = source.url) {
    return readPayload(source, {
      contentStatus,
      requestedUrl,
      observedUrl: null,
      title: source.title,
      retrievedAt: null,
      extractionMethod: "none",
      text: "",
      truncated: false,
      sourceTruncated: false,
      nextCursor: null,
    });
  }

  function normalizeReaderOutcome(raw) {
    const source = raw !== null && typeof raw === "object" ? raw : {};
    const contentStatus = isContentStatus(source.contentStatus)
      ? source.contentStatus
      : CONTENT_STATUS.EXTRACTION_ERROR;
    return {
      contentStatus,
      text: typeof source.text === "string" ? source.text : "",
      title: normalizeDisplayText(source.title, limits.titleMaxChars).text,
      requestedUrl: typeof source.requestedUrl === "string" ? source.requestedUrl : null,
      observedUrl: typeof source.observedUrl === "string" ? source.observedUrl : null,
      extractionMethod:
        normalizeDisplayText(source.extractionMethod, limits.extractionMethodMaxChars).text ||
        "none",
      sourceTruncated: source.sourceTruncated === true,
      pending: normalizePendingPayload(source.pending),
      pendingState: source.pendingState ?? null,
      error: normalizeAdapterError(source.error),
    };
  }

  function invalidSourcePayload(source, requestedUrl, observedUrl, retrievedAt) {
    return readPayload(source, {
      contentStatus: CONTENT_STATUS.INVALID_SOURCE,
      requestedUrl,
      observedUrl,
      title: source.title,
      retrievedAt,
      extractionMethod: "none",
      text: "",
      truncated: false,
      sourceTruncated: false,
      nextCursor: null,
    });
  }

  function buildTextFragment(task, source, outcome, context) {
    const snapshotText = truncateText(outcome.text, limits.snapshotMaxChars);
    const sourceTruncated = outcome.sourceTruncated || snapshotText.truncated;
    const snapshot = storeSnapshot(task, source, snapshotText.text, {
      requestedUrl: context.requestedUrl,
      observedUrl: context.observedUrl,
      title: outcome.title || source.title,
      retrievedAt: context.retrievedAt,
      extractionMethod: outcome.extractionMethod,
      sourceTruncated,
      nowMs: nowMs(),
    });

    const points = Array.from(snapshot.text);
    const take = Math.min(limits.fragmentMaxChars, points.length, task.budget.remainingTextChars());
    const fragmentPoints = points.slice(0, take);
    task.budget.consumeText(fragmentPoints.length);
    const text = fragmentPoints.join("");

    let nextCursor = null;
    if (take < points.length) {
      const token = ids.cursorToken();
      putCursor(task, {
        token,
        sourceId: source.sourceId,
        snapshotId: snapshot.snapshotId,
        offset: take,
      });
      nextCursor = token;
    }

    return readPayload(source, {
      requestedUrl: snapshot.requestedUrl,
      observedUrl: snapshot.observedUrl,
      title: snapshot.title,
      retrievedAt: snapshot.retrievedAt,
      contentStatus: CONTENT_STATUS.OK,
      text,
      extractionMethod: snapshot.extractionMethod,
      truncated: nextCursor !== null || sourceTruncated,
      sourceTruncated,
      nextCursor,
    });
  }

  function completeReaderOutcome(task, operation, startedAtMs, source, outcome, context) {
    let requestedUrl = context.requestedUrl ?? source.url ?? null;
    if (outcome.requestedUrl) {
      const assessed = assessUrl(outcome.requestedUrl);
      if (!assessed.ok) {
        return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
          error: assessed.error,
          payload: invalidSourcePayload(source, null, null, context.retrievedAt),
        });
      }
      if (requestedUrl === null) {
        requestedUrl = assessed.url;
      }
    }

    let observedUrl = null;
    if (outcome.observedUrl) {
      const assessed = assessUrl(outcome.observedUrl);
      if (!assessed.ok) {
        return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
          error: assessed.error,
          payload: invalidSourcePayload(source, requestedUrl, null, context.retrievedAt),
        });
      }
      observedUrl = assessed.url;
    }

    const retrievedAt = context.retrievedAt ?? isoUtc(nowMs());

    if (outcome.contentStatus === CONTENT_STATUS.NEEDS_USER_ACTION) {
      const pendingData =
        outcome.pending ?? {
          reason: "manual_action_required",
          instruction: "Complete the browser prompt, then call resume.",
        };
      const expiry = context.previousExpiry ?? nowMs() + limits.manualWaitSeconds * 1000;
      const resumeState = {
        sourceId: source.sourceId,
        requestedUrl,
        pendingState: outcome.pendingState,
      };
      task.pending = {
        operationId: operation.id,
        phase: "read",
        reason: pendingData.reason,
        instruction: pendingData.instruction,
        expiresAtMs: expiry,
      };
      task.status = "pending";
      transitionOperation(operation, "waiting_user");
      operation.pendingSlot =
        outcome.pendingState && typeof outcome.pendingState.slot === "string"
          ? outcome.pendingState.slot
          : null;
      operation.resumeState = resumeState;

      const payload = readPayload(source, {
        requestedUrl,
        observedUrl,
        title: source.title,
        retrievedAt,
        contentStatus: CONTENT_STATUS.NEEDS_USER_ACTION,
        text: "",
        extractionMethod: "none",
        truncated: false,
        sourceTruncated: false,
        nextCursor: null,
      });
      return finalize(task, operation, startedAtMs, RESULT_STATUS.NEEDS_USER_ACTION, {
        pending: {
          operationId: operation.id,
          phase: "read",
          reason: pendingData.reason,
          instruction: pendingData.instruction,
          expiresAt: isoUtc(expiry),
        },
        payload,
      });
    }

    if (outcome.contentStatus === CONTENT_STATUS.OK) {
      if (outcome.text.trim() === "") {
        return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
          error: makeError(CODES.EMPTY_CONTENT, "page has no main content text"),
          payload: readPayload(source, {
            contentStatus: CONTENT_STATUS.EMPTY,
            requestedUrl,
            observedUrl,
            title: outcome.title || source.title,
            retrievedAt,
            extractionMethod: outcome.extractionMethod,
            text: "",
            truncated: false,
            sourceTruncated: outcome.sourceTruncated,
            nextCursor: null,
          }),
        });
      }
      const payload = buildTextFragment(task, source, outcome, {
        requestedUrl,
        observedUrl,
        retrievedAt,
      });
      return finalize(task, operation, startedAtMs, RESULT_STATUS.OK, { payload });
    }

    const error =
      context.adapterError ??
      outcome.error ??
      makeError(outcome.contentStatus, `read finished with contentStatus ${outcome.contentStatus}`);
    return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
      error,
      payload: readPayload(source, {
        contentStatus: outcome.contentStatus,
        requestedUrl,
        observedUrl,
        title: outcome.title || source.title,
        retrievedAt,
        extractionMethod: outcome.extractionMethod,
        text: "",
        truncated: false,
        sourceTruncated: outcome.sourceTruncated,
        nextCursor: null,
      }),
    });
  }

  function buildCursorFragment(task, source, cursor) {
    const snapshot = task.snapshots.get(cursor.snapshotId);
    const points = Array.from(snapshot.text);
    if (cursor.offset >= points.length) {
      return null;
    }
    const allowed = Math.min(
      limits.fragmentMaxChars,
      points.length - cursor.offset,
      task.budget.remainingTextChars(),
    );
    if (allowed <= 0) {
      return null;
    }
    const fragmentPoints = points.slice(cursor.offset, cursor.offset + allowed);
    task.budget.consumeText(fragmentPoints.length);
    const nextOffset = cursor.offset + allowed;

    let nextCursor = null;
    if (nextOffset < points.length) {
      const token = ids.cursorToken();
      putCursor(task, {
        token,
        sourceId: source.sourceId,
        snapshotId: snapshot.snapshotId,
        offset: nextOffset,
      });
      nextCursor = token;
    }

    return readPayload(source, {
      requestedUrl: snapshot.requestedUrl,
      observedUrl: snapshot.observedUrl,
      title: snapshot.title,
      retrievedAt: snapshot.retrievedAt,
      contentStatus: CONTENT_STATUS.OK,
      text: fragmentPoints.join(""),
      extractionMethod: snapshot.extractionMethod,
      truncated: nextCursor !== null || snapshot.sourceTruncated,
      sourceTruncated: snapshot.sourceTruncated,
      nextCursor,
    });
  }

  async function read(input) {
    const startedAtMs = nowMs();
    const validation = validateReadInput(input, limits);
    if (!validation.ok) {
      return failNow(null, null, startedAtMs, validation.error);
    }
    const { taskId, sourceId, cursor } = validation.value;
    await registry.sweep();

    const task = registry.get(taskId);
    if (!task) {
      return failNow(null, null, startedAtMs, makeError(CODES.UNKNOWN_TASK, `unknown task ${taskId}`));
    }
    if (task.status === "closed") {
      return failNow(task, null, startedAtMs, makeError(CODES.TASK_CLOSED, "task is closed"));
    }
    if (task.pending) {
      return failNow(
        task,
        null,
        startedAtMs,
        makeError(CODES.OPERATION_PENDING, "a manual action is pending for this task"),
      );
    }
    const source = task.sources.get(sourceId);
    if (!source) {
      return failNow(
        task,
        null,
        startedAtMs,
        makeError(CODES.UNKNOWN_SOURCE, `unknown source ${sourceId}`),
      );
    }

    if (!beginOperation(task)) {
      return failBusy(task, startedAtMs);
    }

    const operation = {
      id: ids.operationId(),
      phase: "read",
      state: "running",
      result: null,
      resumeState: null,
      pendingSlot: null,
    };
    try {
      recordOperation(task, operation);

    if (cursor !== undefined) {
      const resolved = resolveCursor(task, cursor, sourceId);
      if (!resolved) {
        return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
          error: makeError(
            CODES.STALE_SOURCE,
            "cursor does not belong to this source or its snapshot is gone",
          ),
          payload: readPayload(source, {
            contentStatus: CONTENT_STATUS.STALE_SOURCE,
            requestedUrl: source.url,
            observedUrl: null,
            title: source.title,
            retrievedAt: null,
            extractionMethod: "none",
            text: "",
            truncated: false,
            sourceTruncated: false,
            nextCursor: null,
          }),
        });
      }
      if (task.budget.remainingTextChars() <= 0) {
        return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
          error: makeError(CODES.BUDGET_EXHAUSTED, "text budget is exhausted"),
          payload: failedReadPayload(source, CONTENT_STATUS.BUDGET_EXHAUSTED),
        });
      }
      const payload = buildCursorFragment(task, source, resolved);
      if (payload === null) {
        return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
          error: makeError(
            CODES.BUDGET_EXHAUSTED,
            "no text can be returned within the remaining budget",
          ),
          payload: failedReadPayload(source, CONTENT_STATUS.BUDGET_EXHAUSTED),
        });
      }
      return finalize(task, operation, startedAtMs, RESULT_STATUS.OK, { payload });
    }

    if (source.url !== null) {
      const assessed = assessUrl(source.url);
      if (!assessed.ok) {
        return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
          error: assessed.error,
          payload: invalidSourcePayload(source, null, null, null),
        });
      }
    }

    const budget = stageBudget(task, startedAtMs);
    if (budget.remainingMs <= 0) {
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted"),
        payload: failedReadPayload(source, CONTENT_STATUS.BUDGET_EXHAUSTED),
      });
    }
    if (task.budget.remainingTextChars() <= 0) {
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.BUDGET_EXHAUSTED, "text budget is exhausted"),
        payload: failedReadPayload(source, CONTENT_STATUS.BUDGET_EXHAUSTED),
      });
    }
    if (!task.budget.canOpenSource()) {
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.BUDGET_EXHAUSTED, "source open budget is exhausted"),
        payload: failedReadPayload(source, CONTENT_STATUS.BUDGET_EXHAUSTED),
      });
    }
    if (!reader || typeof reader.open !== "function") {
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.ADAPTER_UNAVAILABLE, "no reader adapter is installed"),
        payload: failedReadPayload(source, CONTENT_STATUS.EXTRACTION_ERROR),
      });
    }

    task.budget.consumeOpenSource();
    let raw;
    let adapterError = null;
    try {
      raw = await reader.open({
        taskId: task.id,
        task,
        browser,
        browserAdapter,
        source,
        requestedUrl: source.url,
        diagnosticHref: source.diagnosticHref ?? null,
        // Full un-truncated reference for the probe; diagnosticHref is the
        // bounded display value and must never be a navigation basis.
        probeHref: source.probeHref ?? null,
        nowMs,
        remainingMs: budget.remainingMs,
        deadlineAtMs: budget.deadlineAtMs,
      });
    } catch (cause) {
      adapterError = makeError(
        CODES.RUNTIME_ERROR,
        exceptionText(cause, "reader adapter threw"),
      );
      raw = { contentStatus: CONTENT_STATUS.NAVIGATION_ERROR };
    }

    if (remainingOperationMs(task, startedAtMs) <= 0) {
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted"),
        payload: failedReadPayload(source, CONTENT_STATUS.BUDGET_EXHAUSTED),
      });
    }

    if (task.status === "closed") {
      // A public close that returned while the reader was running must not
      // be undone by the late outcome: no pause, snapshot or cursor is
      // written and the closed task stays closed (C06-R1).
      return finalize(task, operation, startedAtMs, RESULT_STATUS.CANCELLED, {
        error: makeError(CODES.CANCELLED, "task was closed"),
      });
    }

    return completeReaderOutcome(task, operation, startedAtMs, source, normalizeReaderOutcome(raw), {
      requestedUrl: source.url,
      retrievedAt: isoUtc(nowMs()),
      previousExpiry: null,
      adapterError,
    });
    } finally {
      await releaseExceptPending(task);
      endOperation(task);
    }
  }

  function markPendingFailed(task, operation, code, message) {
    task.pending = null;
    // An error handler must never reactivate a closed task (C06-R1): a
    // public close that returned before this branch keeps the status, and
    // finalize reports the late outcome as cancelled.
    if (task.status !== "closed") {
      task.status = "active";
    }
    transitionOperation(operation, "done");
    operation.pendingSlot = null;
    operation.resumeState = null;
    operation.result = {
      status: RESULT_STATUS.FAILED,
      error: makeError(code, message),
      payload: null,
    };
  }

  function replay(task, operation, startedAtMs) {
    const stored = operation.result;
    if (!stored) {
      return failNow(
        task,
        operation.id,
        startedAtMs,
        makeError(CODES.RUNTIME_ERROR, "saved operation result is unavailable"),
      );
    }
    let payload = stored.payload;
    if (payload && typeof payload.text === "string" && payload.text !== "") {
      const requested = Array.from(payload.text).length;
      if (task.budget.remainingTextChars() < requested) {
        return failNow(
          task,
          operation.id,
          startedAtMs,
          makeError(CODES.BUDGET_EXHAUSTED, "text budget is exhausted"),
          {
            ...payload,
            contentStatus: CONTENT_STATUS.BUDGET_EXHAUSTED,
            text: "",
            truncated: false,
            nextCursor: null,
          },
        );
      }
      task.budget.consumeText(requested);
    }
    return finalize(task, operation, startedAtMs, stored.status, {
      error: stored.error,
      payload,
    });
  }

  async function resumeRead(task, operation, startedAtMs) {
    const resumeState = operation.resumeState;
    const source = task.sources.get(resumeState?.sourceId);
    if (!resumeState || !source) {
      markPendingFailed(task, operation, CODES.UNKNOWN_SOURCE, "pending source is gone");
      return failNow(
        task,
        operation.id,
        startedAtMs,
        makeError(CODES.UNKNOWN_SOURCE, "pending source is gone"),
      );
    }
    const previousExpiry = task.pending ? task.pending.expiresAtMs : null;

    if (task.budget.remainingTextChars() <= 0) {
      markPendingFailed(task, operation, CODES.BUDGET_EXHAUSTED, "text budget is exhausted");
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.BUDGET_EXHAUSTED, "text budget is exhausted"),
        payload: failedReadPayload(
          source,
          CONTENT_STATUS.BUDGET_EXHAUSTED,
          resumeState.requestedUrl,
        ),
      });
    }
    if (!reader || typeof reader.resume !== "function") {
      markPendingFailed(
        task,
        operation,
        CODES.ADAPTER_UNAVAILABLE,
        "reader adapter cannot resume",
      );
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.ADAPTER_UNAVAILABLE, "reader adapter cannot resume"),
        payload: failedReadPayload(
          source,
          CONTENT_STATUS.EXTRACTION_ERROR,
          resumeState.requestedUrl,
        ),
      });
    }

    const budget = stageBudget(task, startedAtMs);
    if (budget.remainingMs <= 0) {
      markPendingFailed(
        task,
        operation,
        CODES.BUDGET_EXHAUSTED,
        "task active time is exhausted",
      );
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted"),
        payload: failedReadPayload(
          source,
          CONTENT_STATUS.BUDGET_EXHAUSTED,
          resumeState.requestedUrl,
        ),
      });
    }

    let raw;
    let adapterError = null;
    try {
      raw = await reader.resume({
        taskId: task.id,
        task,
        browser,
        browserAdapter,
        source,
        state: resumeState.pendingState,
        requestedUrl: resumeState.requestedUrl,
        nowMs,
        remainingMs: budget.remainingMs,
        deadlineAtMs: budget.deadlineAtMs,
      });
    } catch (cause) {
      adapterError = makeError(
        CODES.RUNTIME_ERROR,
        exceptionText(cause, "reader adapter threw"),
      );
      raw = { contentStatus: CONTENT_STATUS.NAVIGATION_ERROR };
    }

    if (task.status === "closed") {
      // Cancellation takes priority over the budget branch after the
      // asynchronous reader: a public close that returned while the reader
      // resume was running wins even when the budget also expired (C06-R1).
      return finalize(task, operation, startedAtMs, RESULT_STATUS.CANCELLED, {
        error: makeError(CODES.CANCELLED, "task was closed"),
      });
    }

    if (remainingOperationMs(task, startedAtMs) <= 0) {
      markPendingFailed(
        task,
        operation,
        CODES.BUDGET_EXHAUSTED,
        "task active time is exhausted",
      );
      return finalize(task, operation, startedAtMs, RESULT_STATUS.FAILED, {
        error: makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted"),
        payload: failedReadPayload(
          source,
          CONTENT_STATUS.BUDGET_EXHAUSTED,
          resumeState.requestedUrl,
        ),
      });
    }

    task.pending = null;
    task.status = "active";
    return completeReaderOutcome(task, operation, startedAtMs, source, normalizeReaderOutcome(raw), {
      requestedUrl: resumeState.requestedUrl,
      retrievedAt: isoUtc(nowMs()),
      previousExpiry,
      adapterError,
    });
  }

  async function resumeSearch(task, operation, startedAtMs) {
    const resumeState = operation.resumeState;
    if (!resumeState || !Array.isArray(resumeState.engineNames)) {
      markPendingFailed(task, operation, CODES.RUNTIME_ERROR, "pending search state is unavailable");
      return failNow(
        task,
        operation.id,
        startedAtMs,
        makeError(CODES.RUNTIME_ERROR, "pending search state is unavailable"),
      );
    }
    const previousExpiry = task.pending ? task.pending.expiresAtMs : null;

    if (resumeState.pausedIndex >= 0) {
      const paused = resumeState.outcomes[resumeState.pausedIndex];
      const adapter = adapterFor(paused.engine);
      if (!adapter || typeof adapter.resume !== "function") {
        resumeState.outcomes[resumeState.pausedIndex] = notAttemptedOutcome(
          paused.engine,
          `adapter cannot resume ${paused.engine}`,
        );
      } else {
        const budget = stageBudget(task, startedAtMs);
        if (budget.remainingMs <= 0) {
          markPendingFailed(
            task,
            operation,
            CODES.BUDGET_EXHAUSTED,
            "task active time is exhausted",
          );
          return failNow(
            task,
            operation.id,
            startedAtMs,
            makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted"),
          );
        }
        const startedEngineAtMs = nowMs();
        let raw;
        try {
          raw = await adapter.resume({
            taskId: task.id,
            task,
            browser,
            browserAdapter,
            state: paused.pendingState,
            nowMs,
            remainingMs: budget.remainingMs,
            deadlineAtMs: budget.deadlineAtMs,
          });
        } catch (cause) {
          raw = {
            status: ENGINE_STATUS.NAVIGATION_ERROR,
            error: {
              code: CODES.RUNTIME_ERROR,
              message: exceptionText(cause, "adapter threw"),
            },
          };
        }
        const normalized = normalizeEngineOutcome(
          paused.engine,
          raw,
          nowMs() - startedEngineAtMs,
          resumeState.limitPerEngine,
        );
        resumeState.outcomes[resumeState.pausedIndex] = normalized;

        if (task.status === "closed") {
          // A public close that returned while the paused engine was being
          // resumed stops the orchestration: no pause, no merged sources
          // and no remaining engine (C06-R1).
          resumeState.pausedIndex = -1;
          return runSearchLoop(task, operation, startedAtMs, resumeState, previousExpiry);
        }

        if (normalized.status === ENGINE_STATUS.CANCELLED) {
          appendNotAttempted(resumeState);
          resumeState.pausedIndex = -1;
          return runSearchLoop(task, operation, startedAtMs, resumeState, previousExpiry);
        }

        if (remainingOperationMs(task, startedAtMs) <= 0) {
          if (normalized.status === ENGINE_STATUS.NEEDS_USER_ACTION) {
            normalized.status = ENGINE_STATUS.BUDGET_EXHAUSTED;
            normalized.error = makeError(
              CODES.BUDGET_EXHAUSTED,
              "task active time is exhausted",
            );
            normalized.pending = null;
            normalized.pendingState = null;
          }
          const created = mergeEngineOutcome(
            resumeState.acc,
            normalized,
            resumeState.limitPerEngine,
            () => ids.sourceId(),
          );
          for (const doc of created) {
            addSource(task, doc);
          }
          appendNotAttempted(
            resumeState,
            "task active time is exhausted",
            CODES.BUDGET_EXHAUSTED,
          );
          resumeState.timeExhausted = true;
          resumeState.pausedIndex = -1;
          return runSearchLoop(task, operation, startedAtMs, resumeState, previousExpiry);
        }

        if (normalized.status === ENGINE_STATUS.NEEDS_USER_ACTION) {
          return pauseSearch(task, operation, startedAtMs, resumeState, previousExpiry);
        }
        const created = mergeEngineOutcome(
          resumeState.acc,
          normalized,
          resumeState.limitPerEngine,
          () => ids.sourceId(),
        );
        for (const doc of created) {
          addSource(task, doc);
        }
      }
      resumeState.pausedIndex = -1;
    }

    return runSearchLoop(task, operation, startedAtMs, resumeState, previousExpiry);
  }

  async function resume(input) {
    const startedAtMs = nowMs();
    const validation = validateResumeInput(input);
    if (!validation.ok) {
      return failNow(null, null, startedAtMs, validation.error);
    }
    const { taskId, operationId } = validation.value;
    await registry.sweep();

    const task = registry.get(taskId);
    if (!task) {
      return failNow(null, null, startedAtMs, makeError(CODES.UNKNOWN_TASK, `unknown task ${taskId}`));
    }
    if (task.status === "closed") {
      return failNow(task, operationId, startedAtMs, makeError(CODES.TASK_CLOSED, "task is closed"));
    }
    const operation = task.operations.get(operationId);
    if (!operation) {
      return failNow(
        task,
        operationId,
        startedAtMs,
        makeError(CODES.UNKNOWN_OPERATION, `unknown operation ${operationId}`),
      );
    }
    if (operation.state === "done") {
      return replay(task, operation, startedAtMs);
    }
    if (
      operation.state !== "waiting_user" ||
      !task.pending ||
      task.pending.operationId !== operationId
    ) {
      return failNow(
        task,
        operationId,
        startedAtMs,
        makeError(CODES.OPERATION_PENDING, "operation is not waiting for manual action"),
      );
    }
    if (!beginOperation(task)) {
      return failBusy(task, startedAtMs);
    }
    try {
      if (nowMs() >= task.pending.expiresAtMs) {
        markPendingFailed(task, operation, CODES.EXPIRED_OPERATION, "manual action expired");
        return failNow(
          task,
          operationId,
          startedAtMs,
          makeError(CODES.EXPIRED_OPERATION, "manual action expired"),
        );
      }

      if (remainingWorkMs(task.activeMs, limits) <= 0) {
        markPendingFailed(task, operation, CODES.BUDGET_EXHAUSTED, "task active time is exhausted");
        return failNow(
          task,
          operationId,
          startedAtMs,
          makeError(CODES.BUDGET_EXHAUSTED, "task active time is exhausted"),
        );
      }

      if (operation.pendingSlot && browserAdapter) {
        const record = task.browser.tabs.get(operation.pendingSlot);
        const check = await browserAdapter.verifyRecord(task, record);
        if (!check.ok) {
          markPendingFailed(
            task,
            operation,
            CODES.STALE_TAB,
            "the paused browser tab is no longer available",
          );
          return failNow(
            task,
            operationId,
            startedAtMs,
            makeError(CODES.STALE_TAB, "the paused browser tab is no longer available"),
          );
        }
      }

      if (operation.phase === "read") {
        return await resumeRead(task, operation, startedAtMs);
      }
      return await resumeSearch(task, operation, startedAtMs);
    } finally {
      await releaseExceptPending(task);
      endOperation(task);
    }
  }

  async function close(input) {
    const startedAtMs = nowMs();
    const validation = validateCloseInput(input);
    if (!validation.ok) {
      return failNow(null, null, startedAtMs, validation.error);
    }
    const { taskId } = validation.value;
    await registry.sweep();

    const task = registry.get(taskId);
    if (!task) {
      return failNow(null, null, startedAtMs, makeError(CODES.UNKNOWN_TASK, `unknown task ${taskId}`));
    }
    const operationId = ids.operationId();
    const release = browserAdapter
      ? await browserAdapter.releaseTabs(task, { reason: "task_close" })
      : { closed: 0, stale: 0, failed: 0 };
    const cleanup = registry.close(task);
    const finishedAtMs = noteActivity(task, startedAtMs);
    if (release.failed > 0) {
      return buildEnvelope({
        task,
        operationId,
        startedAtMs,
        finishedAtMs,
        status: RESULT_STATUS.FAILED,
        error: makeError(
          CODES.CLOSE_FAILED,
          "task closed with browser tab cleanup failures",
        ),
        payload: { cleanup },
      });
    }
    return buildEnvelope({
      task,
      operationId,
      startedAtMs,
      finishedAtMs,
      status: RESULT_STATUS.OK,
      payload: { cleanup },
    });
  }

  return {
    libVersion: LIB_VERSION,
    schemaVersion: SCHEMA_VERSION,
    capabilities: Object.freeze(
      browserAdapter && browserAdapter.available ? ["core", "browser"] : ["core"],
    ),
    limits,
    browserAdapter,
    search,
    read,
    resume,
    close,
  };
}
