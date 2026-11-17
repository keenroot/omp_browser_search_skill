// Minimal in-memory browser facade for lifecycle tests. It models the parts of
// OMP's browser surface used by src/browser.js: named tabs, goto/url, request
// log, evaluate, route, close, and CDP target listing through run().
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createFakeBrowser(options = {}) {
  const records = new Map();
  const state = {
    page: {
      href: "about:blank",
      title: "",
      readyState: "complete",
      timeOrigin: 1,
      text: "",
      hasPassword: false,
      hasChallengeWidget: false,
      hasChallengeForm: false,
      hasConsentWidget: false,
      hasLoginForm: false,
      hasBlockedMarker: false,
      interactiveCount: 0,
    },
    requests: [],
    requestsOnGoto: [],
    targets: [],
    closedTargets: [],
    gotoError: null,
    gotoDelayMs: 0,
    evaluateError: null,
    closeError: null,
    openError: null,
    runs: 0,
  };
  const calls = {
    open: 0,
    close: 0,
    goto: 0,
    evaluate: 0,
    route: 0,
    run: 0,
    tabs: 0,
    clearRequests: 0,
  };
  let targetSeq = 0;

  function handleFor(name) {
    const record = records.get(name);
    if (!record) {
      throw new Error(`fake browser: no tab ${name}`);
    }
    return record.handle;
  }

  function makeTab(record, options) {
    const tab = {
      name: record.name,
      async goto(url) {
        calls.goto += 1;
        if (state.gotoDelayMs > 0) {
          await sleep(state.gotoDelayMs);
        }
        if (state.gotoError) {
          throw state.gotoError;
        }
        record.url = url;
        for (const request of state.requestsOnGoto) {
          state.requests.push({ ...request });
        }
        const blockedDocument = state.requests.find(
          (request) =>
            request.resourceType === "document" &&
            typeof request.failureText === "string" &&
            request.failureText.includes("blocked by allowed_domains"),
        );
        const successfulMain = state.requests.some(
          (request) =>
            request.resourceType === "document" &&
            !request.failureText &&
            request.url === url &&
            typeof request.status === "number" &&
            request.status >= 200 &&
            request.status < 300,
        );
        if (blockedDocument && !successfulMain) {
          record.url = "chrome-error://chromewebdata/";
        }
      },
      async url() {
        return record.url;
      },
      async requests() {
        return state.requests.map((request) => ({ ...request }));
      },
      async clearRequests() {
        calls.clearRequests += 1;
        state.requests = [];
      },
      async evaluate() {
        calls.evaluate += 1;
        if (state.evaluateError) {
          throw state.evaluateError;
        }
        return { ...state.page, href: state.page.href || record.url };
      },
      async route(pattern, routeOptions) {
        calls.route += 1;
        record.routes.push({ pattern, options: routeOptions });
      },
      async run(fn, runOptions) {
        calls.run += 1;
        state.runs += 1;
        const args = runOptions && Array.isArray(runOptions.args) ? runOptions.args : null;
        if (args && args.length > 0 && typeof args[0] === "string") {
          const targetId = args[0];
          state.closedTargets.push(targetId);
          state.targets = state.targets.filter((target) => target.targetId !== targetId);
          return { success: true };
        }
        if (args && args.length > 0 && args[0] && typeof args[0] === "object" && args[0].url) {
          return fn({ tab: tab }, ...args);
        }
        return state.targets.map((target) => ({ ...target }));
      },
      async close() {
        records.delete(record.name);
      },
    };
    return tab;
  }

  const browser = {
    calls,
    state,
    async open(openOptions = {}) {
      calls.open += 1;
      if (state.openError) {
        throw state.openError;
      }
      const name = openOptions.name ?? `tab-${calls.open}`;
      if (records.has(name)) {
        return records.get(name).handle;
      }
      targetSeq += 1;
      const record = {
        name,
        url: openOptions.url ?? "about:blank",
        title: "",
        targetId: `T${String(targetSeq).padStart(6, "0")}`,
        kind: openOptions.headed ? "headed" : "headless",
        persist: Boolean(openOptions.persist),
        options: { ...openOptions },
        routes: [],
      };
      record.handle = makeTab(record, openOptions);
      records.set(name, record);
      return record.handle;
    },
    async tabs() {
      calls.tabs += 1;
      return [...records.values()].map((record) => ({
        name: record.name,
        url: record.url,
        title: record.title,
        targetId: record.targetId,
        kind: record.kind,
        persist: record.persist,
      }));
    },
    tab(name) {
      return handleFor(name);
    },
    async close(closeOptions = {}) {
      calls.close += 1;
      if (state.closeError) {
        throw state.closeError;
      }
      if (closeOptions.name) {
        if (!records.has(closeOptions.name)) {
          throw new Error(`fake browser: no tab ${closeOptions.name}`);
        }
        records.delete(closeOptions.name);
      }
    },
  };

  return {
    browser,
    calls,
    state,
    records,
    names: () => [...records.keys()],
    addForeignTab(name, url = "about:blank") {
      targetSeq += 1;
      const record = {
        name,
        url,
        title: "",
        targetId: `T${String(targetSeq).padStart(6, "0")}`,
        kind: "headless",
        persist: false,
        options: {},
        routes: [],
      };
      record.handle = makeTab(record);
      records.set(name, record);
      return record;
    },
  };
}
