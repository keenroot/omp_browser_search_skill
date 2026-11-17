import { CODES, makeError } from "./errors.js";
import {
  isValidCursorToken,
  isValidOperationId,
  isValidSourceId,
  isValidTaskId,
} from "./ids.js";

function fail(message) {
  return { ok: false, error: makeError(CODES.INVALID_INPUT, message) };
}

function asObject(input, operation) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return fail(`${operation}: input must be a plain object`);
  }
  return null;
}

function rejectUnknownFields(input, allowed, operation) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      return fail(`${operation}: unknown field "${key}"`);
    }
  }
  return null;
}

function checkTaskId(value, required, operation) {
  if (value === undefined) {
    return required ? fail(`${operation}: taskId is required`) : null;
  }
  if (!isValidTaskId(value)) {
    return fail(`${operation}: taskId must be a string matching t_<16 hex>`);
  }
  return null;
}

function checkOperationId(value, operation) {
  if (!isValidOperationId(value)) {
    return fail(`${operation}: operationId must be a string matching o_<16 hex>`);
  }
  return null;
}

function checkSourceId(value, operation) {
  if (!isValidSourceId(value)) {
    return fail(`${operation}: sourceId must be a string matching s_<16 hex>`);
  }
  return null;
}

export function validateSearchInput(input, limits) {
  const shapeError = asObject(input, "search");
  if (shapeError) {
    return shapeError;
  }
  const unknown = rejectUnknownFields(input, ["query", "taskId", "limitPerEngine"], "search");
  if (unknown) {
    return unknown;
  }

  if (typeof input.query !== "string") {
    return fail("search: query must be a string");
  }
  const query = input.query.trim();
  const queryLength = Array.from(query).length;
  if (queryLength < limits.queryMinChars) {
    return fail("search: query is empty after trim");
  }
  if (queryLength > limits.queryMaxChars) {
    return fail(`search: query exceeds ${limits.queryMaxChars} characters`);
  }

  const taskIdError = checkTaskId(input.taskId, false, "search");
  if (taskIdError) {
    return taskIdError;
  }

  let limitPerEngine = limits.limitPerEngineDefault;
  if (input.limitPerEngine !== undefined) {
    if (
      typeof input.limitPerEngine !== "number" ||
      !Number.isInteger(input.limitPerEngine)
    ) {
      return fail("search: limitPerEngine must be an integer");
    }
    if (
      input.limitPerEngine < limits.limitPerEngineMin ||
      input.limitPerEngine > limits.limitPerEngineMax
    ) {
      return fail(
        `search: limitPerEngine must be between ${limits.limitPerEngineMin} and ${limits.limitPerEngineMax}`,
      );
    }
    limitPerEngine = input.limitPerEngine;
  }

  return {
    ok: true,
    value: { query, taskId: input.taskId, limitPerEngine },
  };
}

export function validateReadInput(input, limits) {
  const shapeError = asObject(input, "read");
  if (shapeError) {
    return shapeError;
  }
  const unknown = rejectUnknownFields(input, ["taskId", "sourceId", "cursor"], "read");
  if (unknown) {
    return unknown;
  }
  const taskIdError = checkTaskId(input.taskId, true, "read");
  if (taskIdError) {
    return taskIdError;
  }
  const sourceIdError = checkSourceId(input.sourceId, "read");
  if (sourceIdError) {
    return sourceIdError;
  }
  if (input.cursor !== undefined && !isValidCursorToken(input.cursor)) {
    return fail("read: cursor must be an opaque c_<16 hex> token");
  }
  return {
    ok: true,
    value: { taskId: input.taskId, sourceId: input.sourceId, cursor: input.cursor },
  };
}

export function validateResumeInput(input) {
  const shapeError = asObject(input, "resume");
  if (shapeError) {
    return shapeError;
  }
  const unknown = rejectUnknownFields(input, ["taskId", "operationId"], "resume");
  if (unknown) {
    return unknown;
  }
  const taskIdError = checkTaskId(input.taskId, true, "resume");
  if (taskIdError) {
    return taskIdError;
  }
  const operationIdError = checkOperationId(input.operationId, "resume");
  if (operationIdError) {
    return operationIdError;
  }
  return {
    ok: true,
    value: { taskId: input.taskId, operationId: input.operationId },
  };
}

export function validateCloseInput(input) {
  const shapeError = asObject(input, "close");
  if (shapeError) {
    return shapeError;
  }
  const unknown = rejectUnknownFields(input, ["taskId"], "close");
  if (unknown) {
    return unknown;
  }
  const taskIdError = checkTaskId(input.taskId, true, "close");
  if (taskIdError) {
    return taskIdError;
  }
  return { ok: true, value: { taskId: input.taskId } };
}
