import { assessUrl, probeHrefOf } from "./url_policy.js";
import { normalizeDisplayText } from "./text.js";
import { LIMITS } from "./version.js";

// Google 2026 organic links are opaque `https://www.google.com/goto?url=<token>`
// wrappers: the token is not a URL and must never be decoded or treated as a
// destination. The only confirmed decoded wrapper is the classic
// `/url?q=<percent-encoded destination>` redirect form. Everything else on
// Google hosts stays unresolved; the destination of an unresolved href is
// resolved by navigation only in the read stage (CONTRACT_05).
// Conservative internal-host check, applied identically to the original href
// and to any decoded destination. Covers subdomains (consent.google.com,
// accounts.google.com, ...) and the trailing-dot FQDN form (www.google.com.);
// lookalikes such as google.com.evil.org are external.
export function isInternalGoogleHost(host) {
  const h = String(host ?? "").toLowerCase().replace(/\.$/, "");
  return h === "google.com" || h.endsWith(".google.com");
}

export function resolveGoogleHref(href) {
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
    parsed = new URL(href, "https://www.google.com/");
  } catch {
    return unresolved();
  }
  if (isInternalGoogleHost(parsed.hostname)) {
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
      return unresolved();
    }
    // Decoding happens only on the confirmed wrapper hosts. Any other URL on
    // an internal Google host — unknown wrappers included — is never
    // published as an article URL.
    const normalizedHost = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (normalizedHost !== "google.com" && normalizedHost !== "www.google.com") {
      return unresolved();
    }
    // Confirmed opaque token wrapper (observed 2026-11-17/18). One decode of
    // the token as a URL is never performed.
    if (parsed.pathname === "/goto" || parsed.pathname === "/goto/") {
      return unresolved();
    }
    // Classic documented redirect form: the single q parameter carries the
    // percent-encoded destination. One decode, full URL policy on the result,
    // and internal Google destinations are rejected (wrapper cycle
    // protection, same conservative host check).
    if (parsed.pathname === "/url" && parsed.searchParams.getAll("q").length === 1) {
      const target = assessUrl(parsed.searchParams.get("q"));
      if (!target.ok) {
        return unresolved();
      }
      if (isInternalGoogleHost(new URL(target.url).hostname)) {
        return unresolved();
      }
      return { url: target.url, urlStatus: "decoded" };
    }
    return unresolved();
  }
  const target = assessUrl(parsed.href);
  return target.ok ? { url: target.url, urlStatus: "direct" } : unresolved();
}
