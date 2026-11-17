import { createTask } from "../src/state.js";
import { createBrowserAdapter } from "../src/browser.js";
import { LIMITS } from "../src/version.js";

const formHtml = `<!doctype html><html><head><title>Fixture form</title></head><body>
<form id="f"><input id="marker" name="marker" autocomplete="off">
<button id="go" type="submit">Send</button></form><div id="status"></div>
<script>window.__fixtureLoadedAt = new Date().toISOString();</script>
</body></html>`;

const popupHtml = `<!doctype html><html><head><title>Popup fixture</title></head><body>
<a id="win" target="_blank" href="http://127.0.0.1:1/pop">pop</a>
</body></html>`;

const subresourceHtml = `<!doctype html><html><head><title>Subresource fixture</title>
<link rel="stylesheet" href="https://cdn.example.net/style.css">
</head><body><iframe src="http://127.0.0.1:1/frame"></iframe><p>main document</p></body></html>`;

const challengeHtml = `<!doctype html><html><head><title>Access verification</title></head>
<body><div class="g-recaptcha" data-sitekey="fixture-key"></div>
<iframe src="http://127.0.0.1:1/frame"></iframe><p>Verify you are human</p></body></html>`;

function taskFor(seq) {
  return createTask({
    id: `t_${String(seq).padStart(16, "0")}`,
    config: { engineMode: "duckduckgo" },
    limits: LIMITS,
    createdAtMs: Date.now(),
  });
}

export async function runAdapterChecks({ browser, headed = false } = {}) {
  const out = { headed, checks: {} };
  let seq = 0;
  const adapter = createBrowserAdapter({
    browser,
    limits: LIMITS,
    headedDefault: headed,
    randomHex: () => "c02f1a2b3c4d5e6f",
  });

  const control = await browser.open({
    name: "c02-control",
    app: "chromium",
    url: "about:blank",
    wait_until: "load",
    timeout: 30,
    headed: false,
  });
  const controlId = (await browser.tabs()).find((tab) => tab.name === "c02-control")?.targetId;

  try {
    const task = taskFor((seq += 1));
    const opened = await adapter.openTab(task, {
      slot: "search:0",
      url: "https://fixture.test/form",
      allowedHosts: ["fixture.test"],
      timeoutMs: 15000,
      headed,
      routes: [{ pattern: "https://fixture.test/**", options: { status: 200, contentType: "text/html", body: formHtml } }],
    });
    const tabsAfterOpen = await browser.tabs();
    out.checks.B00 = {
      ok: opened.ok,
      name: opened.record?.name,
      targetId: opened.record?.targetId,
      kind: tabsAfterOpen.find((tab) => tab.name === opened.record?.name)?.kind,
      controlAlive: tabsAfterOpen.some((tab) => tab.name === "c02-control" && tab.targetId === controlId),
      ownTabCount: tabsAfterOpen.filter((tab) => String(tab.name).startsWith("ompbs-")).length,
    };
    if (opened.ok) {
      const page = await adapter.readPage(opened.record, { timeoutMs: 5000 });
      out.checks.B00.page = page.ok ? { href: page.snapshot.href, title: page.snapshot.title } : page;
    }
    await adapter.releaseTabs(task, { reason: "b00_done" });

    const forbiddenBefore = (await browser.tabs()).map((tab) => tab.name).sort();
    out.checks.B06 = { forbidden: {}, offAllowlist: null };
    for (const url of [
      "file:///etc/passwd",
      "data:text/html,<b>x</b>",
      "javascript:alert(1)",
      "http://127.0.0.1:1/",
      "http://localhost/",
    ]) {
      const result = await adapter.openTab(task, {
        slot: "search:1",
        url,
        allowedHosts: ["fixture.test"],
        timeoutMs: 3000,
        headed: false,
      });
      out.checks.B06.forbidden[url] = { ok: result.ok, code: result.code };
    }
    const off = await adapter.openTab(task, {
      slot: "search:1",
      url: "https://fixture.test/form",
      allowedHosts: ["other.test"],
      timeoutMs: 3000,
      headed: false,
    });
    out.checks.B06.offAllowlist = { ok: off.ok, code: off.code };
    const forbiddenAfter = (await browser.tabs()).map((tab) => tab.name).sort();
    out.checks.B06.tabsUnchanged = JSON.stringify(forbiddenBefore) === JSON.stringify(forbiddenAfter);

    const redirectTask = taskFor((seq += 1));
    const redirect = await adapter.openTab(redirectTask, {
      slot: "search:0",
      url: "https://fixture.test/redir",
      allowedHosts: ["fixture.test"],
      timeoutMs: 15000,
      routes: [
        {
          pattern: "https://fixture.test/redir",
          options: { status: 302, headers: { location: "http://127.0.0.1:1/secret" } },
        },
      ],
    });
    out.checks.B06.redirect = {
      ok: redirect.ok,
      code: redirect.code,
      stage: redirect.stage,
      destination: redirect.destination,
      blockedRequests: redirect.blockedRequests,
      tabsAfter: (await browser.tabs()).map((tab) => tab.name).sort(),
    };

    const subTask = taskFor((seq += 1));
    const sub = await adapter.openTab(subTask, {
      slot: "search:0",
      url: "https://fixture.test/subresources",
      allowedHosts: ["fixture.test"],
      timeoutMs: 15000,
      routes: [
        {
          pattern: "https://fixture.test/subresources",
          options: { status: 200, contentType: "text/html", body: subresourceHtml },
        },
      ],
    });
    out.checks.R3subresources = {
      ok: sub.ok,
      code: sub.code ?? null,
      blockedSubresources: sub.navigation?.blockedSubresources ?? null,
      tabsAfter: (await browser.tabs()).map((tab) => tab.name).sort(),
    };
    if (sub.ok) {
      const page = await adapter.readPage(sub.record, { timeoutMs: 5000 });
      out.checks.R3subresources.mainText = page.ok
        ? page.snapshot.text.slice(0, 80)
        : page.error?.code ?? null;
    }
    await adapter.releaseTabs(subTask, { reason: "test" });

    const challengeTask = taskFor((seq += 1));
    const challenge = await adapter.openTab(challengeTask, {
      slot: "search:0",
      url: "https://fixture.test/challenge",
      allowedHosts: ["fixture.test"],
      timeoutMs: 15000,
      routes: [
        {
          pattern: "https://fixture.test/challenge",
          options: { status: 403, contentType: "text/html", body: challengeHtml },
        },
      ],
    });
    out.checks.R3main403 = {
      ok: challenge.ok,
      code: challenge.code ?? null,
      blockedSubresources: challenge.navigation?.blockedSubresources ?? null,
      tabsAfter: (await browser.tabs()).map((tab) => tab.name).sort(),
    };
    if (challenge.ok) {
      const page = await adapter.readPage(challenge.record, { timeoutMs: 5000 });
      out.checks.R3main403.page = page.ok
        ? {
            hasChallengeWidget: page.snapshot.hasChallengeWidget,
            text: page.snapshot.text.slice(0, 80),
          }
        : page.error?.code ?? null;
    }
    await adapter.releaseTabs(challengeTask, { reason: "test" });

    const popupTask = taskFor((seq += 1));
    const popup = await adapter.openTab(popupTask, {
      slot: "search:0",
      url: "https://fixture.test/popup",
      allowedHosts: ["fixture.test"],
      timeoutMs: 15000,
      routes: [
        { pattern: "https://fixture.test/popup", options: { status: 200, contentType: "text/html", body: popupHtml } },
      ],
    });
    let popupClick = null;
    if (popup.ok) {
      await popup.browserTab.click("#win");
      await new Promise((resolve) => setTimeout(resolve, 800));
      popupClick = await adapter.closeOwnedPopups(popupTask, popup.record, 5000);
    }
    out.checks.B06.popup = {
      ok: popup.ok,
      popups: popup.navigation?.popups ?? null,
      click: popupClick,
      tabsAfter: (await browser.tabs()).map((tab) => tab.name).sort(),
    };
    await adapter.releaseTabs(popupTask, { reason: "test" });

    const closeTask = taskFor((seq += 1));
    const closeOpened = await adapter.openTab(closeTask, {
      slot: "search:0",
      url: "https://fixture.test/form",
      allowedHosts: ["fixture.test"],
      timeoutMs: 15000,
      routes: [{ pattern: "https://fixture.test/**", options: { status: 200, contentType: "text/html", body: formHtml } }],
    });
    const closed = await adapter.closeSlot(closeTask, "search:0");
    const afterClose = await browser.tabs();
    const closedAgain = await adapter.closeSlot(closeTask, "search:0");
    out.checks.B05 = {
      opened: closeOpened.ok,
      closed: closed.closed,
      closedAgain: closedAgain.closed,
      controlAlive: afterClose.some((tab) => tab.name === "c02-control" && tab.targetId === controlId),
    };
  } finally {
    try {
      await browser.close({ name: "c02-control" });
    } catch {
      // The check may have failed before the control tab was opened.
    }
  }
  out.finalTabs = await browser.tabs();
  return out;
}
