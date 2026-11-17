import { createFacade } from "../src/facade.js";
import { detectManualAction } from "../src/detectors.js";

const manualHtml = `<!doctype html><html><head><title>CONTRACT02 manual fixture</title></head><body>
<h1>Manual action fixture</h1>
<form id="f">
  <label>Marker <input id="marker" name="marker" autocomplete="off"></label>
  <button id="go" type="submit">Send</button>
</form>
<div id="status">waiting</div>
<div class="g-recaptcha" data-sitekey="fixture-key"></div>
<script>
window.__fixtureLoadedAt = new Date().toISOString();
document.getElementById("f").addEventListener("submit", function (event) {
  event.preventDefault();
  document.getElementById("status").textContent = "submitted";
  var widget = document.querySelector(".g-recaptcha");
  if (widget) widget.remove();
});
</script>
</body></html>`;

function makeEngine(slot, url) {
  return {
    engine: "duckduckgo",
    searchCalls: 0,
    resumeCalls: 0,
    pendingSnapshot: null,
    lastMarker: null,
    lastDocumentKey: null,
    lastTimeOrigin: null,
    lastText: null,
    lastState: null,
    lastReturn: null,
    async search(context) {
      this.searchCalls += 1;
      const opened = await context.browserAdapter.openTab(context.task, {
        slot,
        url,
        allowedHosts: ["fixture.test"],
        timeoutMs: Math.min(context.remainingMs, 15000),
        headed: true,
        routes: [
          {
            pattern: "https://fixture.test/manual",
            options: { status: 200, contentType: "text/html", body: manualHtml },
          },
        ],
      });
      if (!opened.ok) {
        return { status: "navigation_error", error: opened.error };
      }
      const page = await context.browserAdapter.readPage(opened.record, {
        timeoutMs: Math.min(context.remainingMs, 5000),
      });
      if (!page.ok) {
        return { status: "navigation_error", error: page.error };
      }
      const detected = detectManualAction(page.snapshot);
      if (detected.state !== "challenge") {
        return {
          status: "markup_changed",
          error: { code: "unrecognized_page", message: "manual fixture has no explicit challenge" },
        };
      }
      this.pendingSnapshot = {
        slot,
        targetId: opened.record.targetId,
        documentKey: page.documentKey,
        timeOrigin: page.snapshot.timeOrigin,
      };
      return {
        status: "needs_user_action",
        pending: {
          reason: "explicit_challenge_widget",
          instruction:
            "In the visible browser window type V4X9Q into Marker, then press Send.",
        },
        pendingState: this.pendingSnapshot,
      };
    },
    async resume(context) {
      this.resumeCalls += 1;
      this.lastState = context.state ?? null;
      const record = context.task.browser.tabs.get(slot);
      const page = await context.browserAdapter.readPage(record, {
        timeoutMs: Math.min(context.remainingMs, 5000),
      });
      if (!page.ok) {
        return { status: "navigation_error", error: page.error };
      }
      this.lastDocumentKey = page.documentKey;
      this.lastTimeOrigin = page.snapshot.timeOrigin;
      this.lastText = page.snapshot.text.slice(0, 200);
      const markerTab = page.tab;
      try {
        this.lastMarker = await markerTab.evaluate(
          () => (document.getElementById("marker")?.value ?? "").slice(0, 32),
        );
      } catch {
        this.lastMarker = null;
      }
      if (context.state && context.state.documentKey !== page.documentKey) {
        return {
          status: "navigation_error",
          error: {
            code: "page_changed",
            message: `document changed during the pause (${String(context.state.documentKey).slice(-16)} != ${String(page.documentKey).slice(-16)})`,
          },
        };
      }
      const detected = detectManualAction(page.snapshot);
      if (detected.state === "challenge") {
        return {
          status: "needs_user_action",
          pending: {
            reason: detected.reason,
            instruction:
              "In the visible browser window type V4X9Q into Marker, then press Send.",
          },
          pendingState: this.pendingSnapshot ?? context.state,
        };
      }
      if (page.snapshot.text.includes("submitted") || this.lastMarker === "V4X9Q") {
        return { status: "ok", results: [] };
      }
      return {
        status: "markup_changed",
        error: { code: "unrecognized_page", message: "manual fixture state was not recognized" },
      };
    },
  };
}

export async function startManual({ browser, headed = true } = {}) {
  const engine = makeEngine("search:0", "https://fixture.test/manual");
  const controlName = "c02-manual-control";
  await browser.open({
    name: controlName,
    app: "chromium",
    url: "about:blank",
    wait_until: "load",
    timeout: 30,
    headed: false,
  });
  const controlId = (await browser.tabs()).find((tab) => tab.name === controlName)?.targetId;
  const facade = createFacade({
    configSource: () => '{"engineMode":"duckduckgo"}',
    engines: [engine],
    browser,
    clock: { now: () => Date.now() },
    randomHex: () => "c02a1b2c3d4e5f67",
  });
  const result = await facade.search({ query: "fixture" });
  return {
    facade,
    engine,
    browser,
    controlName,
    controlId,
    taskId: result.taskId,
    operationId: result.operationId,
    pending: result.pending ?? null,
    first: result,
    stats: { ...result },
  };
}

export async function resumeManual(harness) {
  const beforeTabs = await harness.browser.tabs();
  const result = await harness.facade.resume({
    taskId: harness.taskId,
    operationId: harness.operationId,
  });
  const afterTabs = await harness.browser.tabs();
  return { result, beforeTabs, afterTabs };
}


