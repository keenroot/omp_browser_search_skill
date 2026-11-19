// browser-search/bootstrap.js
// Loaded through %load from the installed skill directory. Relative imports
// resolve against this file, not the caller's cwd (verified in CONTRACT_00).
// CONTRACT_06 makes the load idempotent inside one OMP session: a reload
// reuses the installed facade (same registry, task and pending tab) and
// reports reused:true; a lib version mismatch keeps the existing facade and
// reports it instead of silently creating a second registry.
import { installBrowserSearchFacade } from "./src/install.js";

installBrowserSearchFacade({
  browser: globalThis.browser ?? null,
  globalScope: globalThis,
  log: print,
});
