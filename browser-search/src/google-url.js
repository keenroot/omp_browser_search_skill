import { assessUrl } from "./url_policy.js";
import { normalizeDisplayText } from "./text.js";
import { LIMITS } from "./version.js";

// Google 2026 organic links are opaque `https://www.google.com/goto?url=<token>`
// wrappers: the token is not a URL and must never be decoded or treated as a
// destination. The only confirmed decoded wrapper is the classic
// `/url?q=<percent-encoded destination>` redirect form. Everything else on
// Google hosts stays unresolved; the destination of an unresolved href is
// resolved by navigation only in the read stage (CONTRACT_05).
export function resolveGoogleHref(href) {
  const unresolved = () => ({
    url: null,
    urlStatus: "unresolved",
    diagnosticHref: normalizeDisplayText(href, LIMITS.diagnosticMaxChars).text,
  });
  if (typeof href !== "string" || Array.from(href).length > LIMITS.urlMaxChars) {
    return unresolved();
  }
  let parsed;
  try {
    parsed = new URL(href, "https://www.google.com/");
  } catch {
    return unresolved();
  }
  const googleHost =
    parsed.hostname === "google.com" || parsed.hostname === "www.google.com";
  if (googleHost) {
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
      return unresolved();
    }
    // Confirmed opaque token wrapper (observed 2026-11-17/18). One decode of
    // the token as a URL is never performed.
    if (parsed.pathname === "/goto" || parsed.pathname === "/goto/") {
      return unresolved();
    }
    // Classic documented redirect form: the single q parameter carries the
    // percent-encoded destination. One decode, full URL policy on the result,
    // and Google-host results are rejected (wrapper cycle protection).
    if (parsed.pathname === "/url" && parsed.searchParams.getAll("q").length === 1) {
      const target = assessUrl(parsed.searchParams.get("q"));
      if (!target.ok) {
        return unresolved();
      }
      const host = new URL(target.url).hostname;
      if (host === "google.com" || host === "www.google.com" || host.endsWith(".google.com")) {
        return unresolved();
      }
      return { url: target.url, urlStatus: "decoded" };
    }
    return unresolved();
  }
  const target = assessUrl(parsed.href);
  return target.ok ? { url: target.url, urlStatus: "direct" } : unresolved();
}
