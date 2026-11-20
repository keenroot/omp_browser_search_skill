// browser-search/testing/live-orchestration.js
// CONTRACT_06 (ORCHESTRATION): the public facade end to end in real OMP.
//
// O06 is verified live in two parts:
//   1. the bootstrap is %load-ed in a FRESH JS Eval from outside the cwd
//      (absolute path, no session history) and reports the loaded lib version;
//   2. re-loading the bootstrap while a task is still active returns the
//      installed facade (reused:true) — no second registry, no lost task.
//
// Full run (one task, shared budget):
//   search(both) -> read one direct result (probe path if none is direct)
//   -> cursor fragment (no new tab) -> follow-up search with the SAME
//   taskId -> close.
// The run is split so the bootstrap can be reloaded between the two halves:
//   runOrchestrationStart({browser, query, limitPerEngine})
//     -> returns taskId; the task stays open
//   runOrchestrationFinish({browser, taskId, followUpQuery})
//     -> follow-up search on the same task + close
// If any stage pauses (consent/CAPTCHA), the facade API plus the pending
// context is returned for explicit user-driven resume — never an automatic
// retry (CAPTCHA policy). Queries are never published, only fingerprints.

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

function api() {
  const facade = globalThis.__ompBrowserSearch;
  assert(facade && typeof facade.search === "function", "bootstrap facade is not installed");
  return facade;
}

function fingerprint(query) {
  const points = Array.from(String(query ?? ""));
  return { len: points.length, sum: points.reduce((acc, ch) => acc + ch.codePointAt(0), 0) };
}

function summarizeSearch(out) {
  return {
    status: out.status,
    operationId: out.operationId,
    budget: out.budget,
    engines: (out.engines ?? []).map((e) => ({
      engine: e.engine,
      status: e.status,
      extractedCount: e.extractedCount,
      returnedCount: e.returnedCount,
      errorCode: e.error ? e.error.code : null,
    })),
    resultsCount: (out.results ?? []).length,
    results: (out.results ?? []).map((r) => ({
      title: r.title,
      urlStatus: r.urlStatus,
      sourceId: r.sourceId,
    })),
    error: out.error ? { code: out.error.code, message: out.error.message } : null,
  };
}

function summarizeRead(out) {
  return {
    status: out.status,
    contentStatus: out.contentStatus ?? null,
    extractionMethod: out.extractionMethod ?? null,
    title: out.title ?? null,
    requestedUrl: out.requestedUrl ?? null,
    observedUrl: out.observedUrl ?? null,
    textLen: typeof out.text === "string" ? Array.from(out.text).length : 0,
    textHead: typeof out.text === "string" ? out.text.slice(0, 160) : "",
    nextCursor: out.nextCursor ?? null,
    budget: out.budget,
    error: out.error ? { code: out.error.code, message: out.error.message } : null,
  };
}

function taskTabs(browser) {
  return (
    browser
      ? (async () => (await browser.tabs()).filter((t) => String(t.name).startsWith("ompbs-")).length)()
      : Promise.resolve(null)
  );
}

// First half of the run: one search (both engines) + one read + one cursor
// fragment. The task is left OPEN so the bootstrap can be re-loaded before
// the follow-up search proves the registry survived.
export async function runOrchestrationStart({ browser, query, limitPerEngine = 5 }) {
  const facade = api();
  const out = {
    lib: facade.libVersion ?? null,
    queryFingerprint: fingerprint(query),
    stage: "search",
  };
  out.taskTabsBefore = await taskTabs(browser);

  const search = await facade.search({ query, limitPerEngine });
  out.search = summarizeSearch(search);
  out.taskId = search.taskId;
  if (search.status === "needs_user_action") {
    out.pending = search.pending ?? null;
    out.note = "search paused for manual action; act in the visible tab, then resume via the returned API";
    return { ...out, api: facade };
  }
  if (search.status !== "ok" && search.status !== "partial") {
    const closeResult = await facade.close({ taskId: search.taskId });
    out.close = { status: closeResult.status, cleanup: closeResult.cleanup ?? null };
    out.taskId = null;
    out.note = "search did not produce a usable task; closed";
    return { ...out, api: null };
  }

  const results = search.results ?? [];
  const direct = results.find((r) => r.urlStatus === "direct" && r.sourceId);
  const unresolved = results.find((r) => r.urlStatus === "unresolved" && r.sourceId);
  out.readTarget = direct ? { sourceId: direct.sourceId, urlStatus: "direct" }
    : unresolved ? { sourceId: unresolved.sourceId, urlStatus: "unresolved" }
    : null;

  if (out.readTarget) {
    const read = await facade.read({ taskId: search.taskId, sourceId: out.readTarget.sourceId });
    out.read = summarizeRead(read);
    if (read.status === "needs_user_action") {
      out.stage = "read";
      out.pending = read.pending ?? null;
      out.note = "read paused for manual action (challenge/consent); act in the visible tab, then resume via the returned API; the task stays open";
      return { ...out, api: facade };
    }
    if (read.status === "ok" && read.nextCursor) {
      const tabsBefore = browser ? await browser.tabs() : [];
      const fragment = await facade.read({
        taskId: search.taskId,
        sourceId: out.readTarget.sourceId,
        cursor: read.nextCursor,
      });
      const tabsAfter = browser ? await browser.tabs() : [];
      out.cursorFragment = {
        status: fragment.status,
        textLen: typeof fragment.text === "string" ? Array.from(fragment.text).length : 0,
        nextCursor: fragment.nextCursor ?? null,
        tabsUnchanged:
          tabsBefore.filter((t) => String(t.name).startsWith("ompbs-")).length ===
          tabsAfter.filter((t) => String(t.name).startsWith("ompbs-")).length,
        budget: fragment.budget,
      };
      if (fragment.status === "needs_user_action") {
        out.stage = "read-cursor";
        out.pending = fragment.pending ?? null;
        out.note = "cursor read paused for manual action; resume via the returned API; the task stays open";
        return { ...out, api: facade };
      }
    } else {
      out.cursorFragment = read.status === "ok" ? "no next cursor" : "no successful primary read";
    }
  } else {
    out.read = null;
    out.cursorFragment = "no readable result in the live search";
  }

  out.taskTabsAfter = await taskTabs(browser);
  out.note = "task left open; reload the bootstrap, then call runOrchestrationFinish";
  return { ...out, api: null };
}

// Second half: the follow-up search on the SAME taskId (one shared budget —
// a second registry would answer unknown_task) and the close.
export async function runOrchestrationFinish({ browser, taskId, followUpQuery }) {
  const facade = api();
  const out = {
    lib: facade.libVersion ?? null,
    taskId,
    followUpFingerprint: fingerprint(followUpQuery),
    stage: "follow-up-search",
  };

  const followUp = await facade.search({ taskId, query: followUpQuery });
  out.followUpSearch = summarizeSearch(followUp);
  if (followUp.status === "needs_user_action") {
    out.pending = followUp.pending ?? null;
    out.note = "follow-up search paused for manual action; resume via the returned API; the task stays open";
    return { ...out, api: facade };
  }

  const closeResult = await facade.close({ taskId });
  out.close = { status: closeResult.status, cleanup: closeResult.cleanup ?? null };
  out.taskTabsAfter = await taskTabs(browser);
  out.note = "task closed; resources released";
  return { ...out, api: null };
}
