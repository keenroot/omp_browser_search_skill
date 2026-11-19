// browser-search/bootstrap.js
// Loaded through %load from the installed skill directory. Relative imports
// resolve against this file, not the caller's cwd (verified in CONTRACT_00).
// CONTRACT_04 installs DuckDuckGo and Google; CONTRACT_05 adds the reader.
import { createFacade } from "./src/facade.js";
import { createDuckDuckGoAdapter } from "./src/duckduckgo.js";
import { createGoogleAdapter } from "./src/google.js";
import { createReaderAdapter } from "./src/reader.js";
import { createSkillConfigSource } from "./src/config.js";
import { LIB_VERSION, SCHEMA_VERSION } from "./src/version.js";

const facade = createFacade({
  configSource: createSkillConfigSource(),
  engines: [createDuckDuckGoAdapter(), createGoogleAdapter()],
  reader: createReaderAdapter(),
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
    note: "DuckDuckGo, Google and reader installed",
  }),
);
