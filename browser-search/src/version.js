export const SCHEMA_VERSION = 1;
export const LIB_VERSION = "01.0";

// Final limits fixed by CONTRACT_01 (INTERFACES table, no measured data in 00
// justified a change). Character limits count Unicode code points.
export const LIMITS = Object.freeze({
  queryMinChars: 1,
  queryMaxChars: 2000,
  limitPerEngineDefault: 5,
  limitPerEngineMin: 1,
  limitPerEngineMax: 10,

  titleMaxChars: 300,
  snippetMaxChars: 400,
  diagnosticMaxChars: 500,
  errorMessageMaxChars: 500,
  errorCodeMaxChars: 64,
  extractionMethodMaxChars: 100,
  // Absolute http(s) URLs longer than this are not usable for navigation.
  urlMaxChars: 2048,
  // Derived upper bound of one search envelope: 2 engines × 10 results with
  // bounded title/snippet/url/diagnostic plus envelope metadata.
  searchResponseMaxChars: 100000,

  searchesPerTask: 3,
  sourceOpenAttemptsPerTask: 6,
  snapshotMaxChars: 24000,
  fragmentMaxChars: 8000,
  returnedTextMaxChars: 48000,

  activeTaskSeconds: 180,
  cleanupReserveSeconds: 10,
  manualWaitSeconds: 600,
  autoRetriesPerStage: 1,

  maxLiveTasks: 1,
  maxRetainedClosedTasks: 4,
  maxRegistryEntries: 8,
  maxSourcesPerTask: 64,
  maxCursorsPerTask: 64,
  maxSnapshotsPerTask: 8,
  maxOperationsPerTask: 8,
});
