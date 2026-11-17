// browser-search/bootstrap.js
// Loaded through %load from the installed skill directory. Relative imports
// resolve against this file, not the caller's cwd (verified in CONTRACT_00).
// CONTRACT_01 installs only the core facade: no engine or reader adapters are
// registered, so search/read fail honestly with adapter_unavailable instead of
// pretending that live search works.
import { createFacade } from "./src/facade.js";
import { createSkillConfigSource } from "./src/config.js";
import { LIB_VERSION, SCHEMA_VERSION } from "./src/version.js";

const facade = createFacade({
  configSource: createSkillConfigSource(),
  engines: [],
  reader: null,
  browser: globalThis.browser ?? null,
  clock: { now: () => Date.now() },
});

globalThis.__ompBrowserSearch = facade;

print(
  JSON.stringify({
    ok: true,
    lib: LIB_VERSION,
    schemaVersion: SCHEMA_VERSION,
    capabilities: facade.capabilities,
    note: "core and browser lifecycle; engine and reader adapters are not installed",
  }),
);
