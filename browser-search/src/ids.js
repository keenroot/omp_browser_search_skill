// Identifiers are opaque random tokens. They never contain the query or any
// other user text and are validated by an exact pattern before lookup.
const HEX16 = /^[0-9a-f]{16}$/;

const PREFIX = Object.freeze({
  task: "t",
  operation: "o",
  source: "s",
  cursor: "c",
});

export function createIdGenerator(randomHex) {
  if (typeof randomHex !== "function") {
    throw new Error("createIdGenerator requires a randomHex function");
  }
  function next(prefix) {
    const raw = String(randomHex());
    if (!HEX16.test(raw)) {
      throw new Error("randomHex must return 16 lowercase hex characters");
    }
    return `${prefix}_${raw}`;
  }
  return {
    taskId: () => next(PREFIX.task),
    operationId: () => next(PREFIX.operation),
    sourceId: () => next(PREFIX.source),
    cursorToken: () => next(PREFIX.cursor),
  };
}

export function isValidTaskId(value) {
  return typeof value === "string" && value.startsWith("t_") && HEX16.test(value.slice(2));
}

export function isValidOperationId(value) {
  return typeof value === "string" && value.startsWith("o_") && HEX16.test(value.slice(2));
}

export function isValidSourceId(value) {
  return typeof value === "string" && value.startsWith("s_") && HEX16.test(value.slice(2));
}

export function isValidCursorToken(value) {
  return typeof value === "string" && value.startsWith("c_") && HEX16.test(value.slice(2));
}

// Default source of randomness available in both Bun (OMP Eval) and Node.
export function cryptoRandomHex() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}
