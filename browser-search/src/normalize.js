import { LIMITS } from "./version.js";
import { URL_STATUS, isUrlStatus } from "./errors.js";
import { normalizeDisplayText } from "./text.js";
import { assessUrl, probeHrefOf } from "./url_policy.js";

// Conservative per-result normalisation. URL is kept only when it passes the
// reading policy; an unusable raw href is retained as bounded diagnostics.
export function normalizeResultItem(raw) {
  const item = raw !== null && typeof raw === "object" ? raw : {};

  const title = normalizeDisplayText(item.title, LIMITS.titleMaxChars).text;
  const snippet = normalizeDisplayText(item.snippet, LIMITS.snippetMaxChars);

  let url = null;
  let urlStatus = URL_STATUS.UNRESOLVED;
  let diagnosticHref;
  let probeHref;

  const rawUrl = typeof item.url === "string" && item.url.trim() !== "" ? item.url : null;
  if (rawUrl !== null) {
    const assessed = assessUrl(rawUrl);
    if (assessed.ok) {
      url = assessed.url;
      urlStatus = isUrlStatus(item.urlStatus) ? item.urlStatus : URL_STATUS.DIRECT;
    } else {
      diagnosticHref = normalizeDisplayText(rawUrl, LIMITS.diagnosticMaxChars).text;
      probeHref = probeHrefOf(rawUrl);
    }
  } else if (typeof item.diagnosticHref === "string" && item.diagnosticHref.trim() !== "") {
    diagnosticHref = normalizeDisplayText(item.diagnosticHref, LIMITS.diagnosticMaxChars).text;
    // The engine adapters pass the full reference separately; the display
    // diagnosticHref is truncated and must never be a navigation basis.
    probeHref = probeHrefOf(item.probeHref);
  }

  const result = { title, url, urlStatus };
  if (snippet.text !== "") {
    result.snippet = snippet.text;
  }
  if (diagnosticHref !== undefined) {
    result.diagnosticHref = diagnosticHref;
  }
  if (probeHref !== null) {
    result.probeHref = probeHref;
  }
  return result;
}

export function createMergeAccumulator() {
  return { byKey: new Map(), results: [] };
}

// Merges one engine outcome into the accumulator. Returns documents that were
// created (the facade registers them as task sources); duplicates only append
// an occurrence. `url === null` entries are never collapsed with each other.
export function mergeEngineOutcome(acc, outcome, limitPerEngine, makeSourceId) {
  const created = [];
  if (outcome.status !== "ok" && outcome.status !== "empty") {
    return created;
  }
  const list = Array.isArray(outcome.results) ? outcome.results : [];
  let rank = 0;
  for (const raw of list) {
    if (rank >= limitPerEngine) {
      break;
    }
    rank += 1;
    const item = normalizeResultItem(raw);
    const occurrence = { engine: outcome.engine, rank };

    if (item.url !== null) {
      const existing = acc.byKey.get(item.url);
      if (existing) {
        existing.occurrences.push(occurrence);
        continue;
      }
    }

    const doc = {
      sourceId: makeSourceId(),
      title: item.title,
      url: item.url,
      urlStatus: item.urlStatus,
      occurrences: [occurrence],
    };
    if (item.snippet !== undefined) {
      doc.snippet = item.snippet;
    }
    if (item.diagnosticHref !== undefined) {
      doc.diagnosticHref = item.diagnosticHref;
    }
    if (item.probeHref !== undefined) {
      // Internal probe reference only; publicResult never publishes it.
      doc.probeHref = item.probeHref;
    }
    if (item.url !== null) {
      acc.byKey.set(item.url, doc);
    }
    acc.results.push(doc);
    created.push(doc);
  }
  return created;
}

export function countReturnedForEngine(acc, engine) {
  return acc.results.filter((doc) => doc.occurrences.some((occ) => occ.engine === engine)).length;
}

export function publicResult(doc) {
  const result = {
    sourceId: doc.sourceId,
    title: doc.title,
    url: doc.url,
    urlStatus: doc.urlStatus,
    occurrences: doc.occurrences.map((occ) => ({ engine: occ.engine, rank: occ.rank })),
  };
  if (doc.snippet !== undefined) {
    result.snippet = doc.snippet;
  }
  if (doc.diagnosticHref !== undefined) {
    result.diagnosticHref = doc.diagnosticHref;
  }
  return result;
}
