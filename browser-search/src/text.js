// Text limits are measured in Unicode code points, not UTF-16 units.
export function truncateText(value, maxChars) {
  const source = typeof value === "string" ? value : "";
  const points = Array.from(source);
  if (points.length <= maxChars) {
    return { text: source, truncated: false };
  }
  return { text: points.slice(0, maxChars).join(""), truncated: true };
}

export function normalizeDisplayText(value, maxChars) {
  if (typeof value !== "string") {
    return { text: "", truncated: false };
  }
  const collapsed = value.replace(/\s+/gu, " ").trim();
  return truncateText(collapsed, maxChars);
}

// Short single-line safe message for machine errors and diagnostics.
export function collapseSingleLine(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.replace(/\s+/gu, " ").trim();
}
