// SPDX-License-Identifier: AGPL-3.0-only

/** Deep enough for every schema; mainly turns a cyclic value into a clear error. */
const MAX_DEPTH = 100;

export class JcsError extends Error {
  constructor(path: string, problem: string) {
    super(`not representable in canonical JSON at ${path || "/"}: ${problem}`);
    this.name = "JcsError";
  }
}

/**
 * Canonical JSON (RFC 8785) for the subset the ledger allows: integers only.
 *
 * Values that `JSON.stringify` would drop or convert (`undefined`, dates, maps, typed arrays,
 * `toJSON`) are errors here: what is hashed must be exactly what the caller passed.
 */
export function jcs(value: unknown): string {
  return write(value, "", 0);
}

function write(value: unknown, path: string, depth: number): string {
  switch (typeof value) {
    case "string":
      if (!value.isWellFormed()) throw new JcsError(path, "lone surrogate");
      return JSON.stringify(value);
    case "number":
      // Integers up to 2^53-1 print the same in every language; floats are where implementations diverge.
      if (!Number.isSafeInteger(value)) throw new JcsError(path, `${value} is not a safe integer`);
      return String(value);
    case "boolean":
      return value ? "true" : "false";
    case "object":
      if (value === null) return "null";
      if (depth >= MAX_DEPTH) throw new JcsError(path, `nested deeper than ${MAX_DEPTH} levels, or cyclic`);
      return Array.isArray(value) ? writeArray(value, path, depth) : writeObject(value, path, depth);
    default:
      throw new JcsError(path, `a ${typeof value} has no JSON form`);
  }
}

function writeArray(value: unknown[], path: string, depth: number): string {
  if (Object.keys(value).length !== value.length) throw new JcsError(path, "sparse array or array with extra properties");
  return `[${value.map((item, i) => write(item, `${path}/${i}`, depth + 1)).join(",")}]`;
}

function writeObject(value: object, path: string, depth: number): string {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new JcsError(path, "not a plain object");
  const keys = Object.keys(value);
  if (Reflect.ownKeys(value).length !== keys.length) throw new JcsError(path, "symbol or non-enumerable property");
  // The default sort compares UTF-16 code units, which is the order RFC 8785 asks for.
  const members = keys.sort().map((key) => `${write(key, path, depth)}:${write((value as Record<string, unknown>)[key], `${path}/${key}`, depth + 1)}`);
  return `{${members.join(",")}}`;
}
