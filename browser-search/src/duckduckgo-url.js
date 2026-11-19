import { assessUrl, probeHrefOf } from "./url_policy.js";
import { normalizeDisplayText } from "./text.js";
import { LIMITS } from "./version.js";

// Only DDG's explicit /l/?uddg=<percent-encoded HTTP(S) URL> wrapper is
// decoded, once. Opaque tokens and all other DDG paths remain unresolved.
export function resolveDdgHref(href) {
  // diagnosticHref is the bounded display value; probeHref carries the full
  // reference for the read-stage probe (CONTRACT_05). A truncated display
  // value is never a navigation basis.
  const unresolved = () => ({
    url: null,
    urlStatus: "unresolved",
    diagnosticHref: normalizeDisplayText(href, LIMITS.diagnosticMaxChars).text,
    probeHref: probeHrefOf(href),
  });
  if (typeof href !== "string" || Array.from(href).length > LIMITS.urlMaxChars) {
    return unresolved();
  }
  let parsed;
  try {
    parsed = new URL(href, "https://duckduckgo.com/");
  } catch {
    return unresolved();
  }
  const ddg = parsed.hostname === "duckduckgo.com" || parsed.hostname.endsWith(".duckduckgo.com");
  if (ddg) {
    if (!["duckduckgo.com", "www.duckduckgo.com"].includes(parsed.hostname) ||
        parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port ||
        parsed.pathname !== "/l/" || parsed.searchParams.getAll("uddg").length !== 1) {
      return unresolved();
    }
    const target = assessUrl(parsed.searchParams.get("uddg"));
    if (!target.ok) {
      return unresolved();
    }
    const host = new URL(target.url).hostname;
    if (host === "duckduckgo.com" || host.endsWith(".duckduckgo.com")) return unresolved();
    return { url: target.url, urlStatus: "decoded" };
  }
  const target = assessUrl(parsed.href);
  return target.ok ? { url: target.url, urlStatus: "direct" } : unresolved();
}
