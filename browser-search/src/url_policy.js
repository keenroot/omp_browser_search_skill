import { CODES, makeError } from "./errors.js";
import { LIMITS } from "./version.js";

// Conservative URL policy for reading/navigation. It rejects credentials,
// non-HTTP(S) schemes and literal loopback/private/link-local hosts (including
// numeric IPv4 variants normalised by the WHATWG URL parser). It is not a DNS
// resolver and therefore does not stop DNS rebinding of an allowed hostname.
const BLOCKED_V4 = Object.freeze([
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]);

const BLOCKED_V4_RANGES = BLOCKED_V4.map(([base, bits]) => ({
  base: ipv4ToInt(base),
  mask: bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0,
}));

function ipv4ToInt(host) {
  const parts = host.split(".").map((part) => Number(part));
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function isBlockedIpv4Int(value) {
  return BLOCKED_V4_RANGES.some((range) => (value & range.mask) === (range.base & range.mask));
}

function expandIpv6(host) {
  const halves = host.split("::");
  if (halves.length > 2) {
    return null;
  }
  const parse = (part) => (part === "" ? [] : part.split(":").map((piece) => Number.parseInt(piece, 16)));
  const head = parse(halves[0]);
  if (halves.length === 1) {
    return head.length === 8 && head.every(Number.isFinite) ? head : null;
  }
  const tail = parse(halves[1]);
  const zeros = 8 - head.length - tail.length;
  if (zeros < 0) {
    return null;
  }
  const parts = [...head, ...new Array(zeros).fill(0), ...tail];
  return parts.length === 8 && parts.every(Number.isFinite) ? parts : null;
}

function ipv6Reason(host) {
  const parts = expandIpv6(host);
  if (!parts) {
    return "unparseable IPv6 literal";
  }
  const [a, b, c, d, e, f, g, h] = parts;
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0 && g === 0 && h === 0) {
    return "unspecified address";
  }
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0 && g === 0 && h === 1) {
    return "IPv6 loopback";
  }
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) {
    return isBlockedIpv4Int(((g << 16) | h) >>> 0) ? "IPv4-mapped private address" : null;
  }
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0) {
    return isBlockedIpv4Int(((g << 16) | h) >>> 0) ? "IPv4-compatible private address" : null;
  }
  if ((a & 0xfe00) === 0xfc00) {
    return "IPv6 unique-local address";
  }
  if ((a & 0xffc0) === 0xfe80) {
    return "IPv6 link-local address";
  }
  if ((a & 0xff00) === 0xff00) {
    return "IPv6 multicast address";
  }
  return null;
}

// Returns { ok: true, url } with a standard-parsed absolute URL or
// { ok: false, code, error } where error is a safe machine error object.
export function assessUrl(raw) {
  function reject(reason) {
    return {
      ok: false,
      code: CODES.INVALID_SOURCE,
      error: makeError(CODES.INVALID_SOURCE, `url rejected: ${reason}`),
    };
  }

  if (typeof raw !== "string") {
    return reject("not a string");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return reject("empty");
  }
  if (Array.from(trimmed).length > LIMITS.urlMaxChars) {
    return reject(`longer than ${LIMITS.urlMaxChars} characters`);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return reject("not an absolute URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return reject(`scheme ${parsed.protocol} is not allowed`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return reject("credentials in URL are not allowed");
  }

  let host = parsed.hostname.toLowerCase();
  while (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  if (!host) {
    return reject("missing host");
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return reject("loopback hostname");
  }

  if (host.startsWith("[") && host.endsWith("]")) {
    const reason = ipv6Reason(host.slice(1, -1));
    if (reason) {
      return reject(reason);
    }
  } else if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    if (isBlockedIpv4Int(ipv4ToInt(host))) {
      return reject("private, loopback or reserved IPv4 address");
    }
  } else if (/^[\d.]+$/.test(host)) {
    return reject("unparseable numeric host");
  }

  // Percent-encoding and IDNA can expand the input, so the normalised href
  // itself must also fit the limit. An oversized address is rejected whole.
  if (Array.from(parsed.href).length > LIMITS.urlMaxChars) {
    return reject(`normalised URL longer than ${LIMITS.urlMaxChars} characters`);
  }

  return { ok: true, url: parsed.href };
}

// The full reference for the read-stage probe of an unresolved source
// (CONTRACT_05): the un-truncated href exactly as observed. The cap sits
// far above LIMITS.urlMaxChars, so a capped value can never be a navigation
// target — assessUrl rejects anything above the limit, and an over-limit
// reference stays unresolvable. Display diagnostics use the separately
// bounded diagnosticHref (LIMITS.diagnosticMaxChars) instead.
const PROBE_HREF_TRANSPORT_MAX = 65536;

export function probeHrefOf(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  const points = Array.from(trimmed);
  if (points.length === 0 || points.length > PROBE_HREF_TRANSPORT_MAX) {
    return null;
  }
  return points.join("");
}
