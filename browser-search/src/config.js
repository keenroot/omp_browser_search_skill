import { readFileSync } from "node:fs";
import { CODES, exceptionText, makeError } from "./errors.js";

export const ENGINE_MODES = Object.freeze(["google", "duckduckgo", "both"]);
export const CONFIG_FIELDS = Object.freeze(["engineMode"]);

export function createFileConfigSource(pathOrUrl) {
  return () => readFileSync(pathOrUrl, "utf8");
}

// Path is resolved relative to this module (the skill), never the caller's cwd.
export function createSkillConfigSource() {
  return createFileConfigSource(new URL("../config.json", import.meta.url));
}

function configError(message) {
  return { ok: false, error: makeError(CODES.INVALID_CONFIG, message) };
}

export function validateConfigData(data) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return configError("config root must be a JSON object");
  }
  const keys = Object.keys(data);
  for (const key of keys) {
    if (!CONFIG_FIELDS.includes(key)) {
      return configError(`config: unknown field "${key}"`);
    }
  }
  if (!keys.includes("engineMode")) {
    return configError("config: missing engineMode");
  }
  const mode = data.engineMode;
  if (typeof mode !== "string" || !ENGINE_MODES.includes(mode)) {
    return configError('config: engineMode must be "google", "duckduckgo" or "both"');
  }
  return { ok: true, config: Object.freeze({ engineMode: mode }) };
}

// Reads and validates config text. Missing, unreadable, malformed and unknown
// data are all invalid_config before any browser action.
export function loadConfig(configSource) {
  if (typeof configSource !== "function") {
    return configError("config source is not available");
  }
  let text;
  try {
    text = configSource();
  } catch (cause) {
    // A file-read exception carries the config path: untrusted (C06-R2).
    const reason = exceptionText(cause, "unreadable");
    return configError(`config cannot be read: ${reason}`);
  }
  if (typeof text !== "string") {
    return configError("config source did not return text");
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return configError("config is not valid JSON");
  }
  return validateConfigData(parsed);
}
