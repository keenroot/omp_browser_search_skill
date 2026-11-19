// Public facade installer (CONTRACT_06).
// The %load bootstrap (bootstrap.js) calls installBrowserSearchFacade once per
// OMP session. Reloading the same lib version reuses the already installed
// facade: no second registry, no lost task, pending tab and pending operation
// stay intact (the facade object IS the registry holder). A version mismatch
// is reported and the existing facade is kept — never silently replaced,
// because replacing it would drop the old task and its pending tab.
import { createFacade } from "./facade.js";
import { createDuckDuckGoAdapter } from "./duckduckgo.js";
import { createGoogleAdapter } from "./google.js";
import { createReaderAdapter } from "./reader.js";
import { createSkillConfigSource } from "./config.js";
import { LIB_VERSION, SCHEMA_VERSION } from "./version.js";

export const GLOBAL_KEY = "__ompBrowserSearch";
export const INSTALL_NOTE = "DuckDuckGo, Google and reader installed";

export function installBrowserSearchFacade(options = {}) {
  const globalScope = options.globalScope ?? globalThis;
  const browser = options.browser ?? null;
  const log = typeof options.log === "function" ? options.log : null;
  const clock = options.clock ?? { now: () => Date.now() };
  const report = (payload) => {
    if (log) log(JSON.stringify(payload));
  };

  const existing = globalScope[GLOBAL_KEY];
  if (existing && typeof existing === "object" && typeof existing.search === "function") {
    if (existing.libVersion === LIB_VERSION) {
      report({
        ok: true,
        lib: LIB_VERSION,
        schemaVersion: SCHEMA_VERSION,
        capabilities: existing.capabilities,
        note: INSTALL_NOTE,
        reused: true,
      });
      return { facade: existing, reused: true };
    }
    report({
      ok: false,
      reason: "version_mismatch",
      existingLib: existing.libVersion,
      bootstrapLib: LIB_VERSION,
      note: "existing facade kept; its task and pending tab are preserved",
    });
    return { facade: existing, reused: false, mismatch: true };
  }

  const facade = createFacade({
    configSource: createSkillConfigSource(),
    engines: [createDuckDuckGoAdapter(), createGoogleAdapter()],
    reader: createReaderAdapter(),
    browser,
    clock,
  });
  globalScope[GLOBAL_KEY] = facade;
  report({
    ok: true,
    lib: LIB_VERSION,
    schemaVersion: SCHEMA_VERSION,
    capabilities: facade.capabilities,
    note: INSTALL_NOTE,
    reused: false,
  });
  return { facade, reused: false };
}
