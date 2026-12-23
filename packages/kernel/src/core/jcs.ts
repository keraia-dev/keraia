// SPDX-License-Identifier: AGPL-3.0-only

/** Deep enough for every schema; mainly turns a cyclic value into a clear error. */
const MAX_DEPTH = 100;
/** Printable ASCII without the quote and the backslash: such a string is its own JSON form. */
const PLAIN = /^[ !#-[\]-~]*$/;

export class JcsError extends Error {
  readonly #path: string;
  readonly #problem: string;

  constructor(path: string, problem: string) {
    super(`not representable in canonical JSON at ${path || "/"}: ${problem}`);
    this.name = "JcsError";
    this.#path = path;
    this.#problem = problem;
  }

  /** The same error as seen from the parent of the value. */
  inside(key: string | number): JcsError {
    return new JcsError(`/${key}${this.#path}`, this.#problem);
  }
}

/**
 * Canonical JSON (RFC 8785) for the subset the ledger allows: integers only.
 *
 * Values that `JSON.stringify` would drop or convert (`undefined`, dates, maps, typed arrays,
 * `toJSON`) are errors here: what is hashed must be exactly what the caller passed.
 */
export function jcs(value: unknown): string {
  return write(value, 0);
}

function write(value: unknown, depth: number): string {
  switch (typeof value) {
    case "string":
      if (PLAIN.test(value)) return `"${value}"`;
      if (!value.isWellFormed()) throw new JcsError("", "lone surrogate");
      return JSON.stringify(value);
    case "number":
      // Integers up to 2^53-1 print the same in every language; floats are where implementations diverge.
      if (!Number.isSafeInteger(value)) throw new JcsError("", `${value} is not a safe integer`);
      return String(value);
    case "boolean":
      return value ? "true" : "false";
    case "object":
      if (value === null) return "null";
      if (depth >= MAX_DEPTH) throw new JcsError("", `nested deeper than ${MAX_DEPTH} levels, or cyclic`);
      return Array.isArray(value) ? writeArray(value, depth) : writeObject(value, depth);
    default:
      throw new JcsError("", `a ${typeof value} has no JSON form`);
  }
}

function writeArray(value: unknown[], depth: number): string {
  if (Object.keys(value).length !== value.length) throw new JcsError("", "sparse array or array with extra properties");
  let out = "[";
  for (let i = 0; i < value.length; i++) out += (i > 0 ? "," : "") + writeMember(value[i], i, depth);
  return `${out}]`;
}

function writeObject(value: object, depth: number): string {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new JcsError("", "not a plain object");
  const keys = Object.keys(value);
  if (Reflect.ownKeys(value).length !== keys.length) throw new JcsError("", "symbol or non-enumerable property");
  // Both the comparison and the default sort go by UTF-16 code units, the order RFC 8785 asks for.
  // A parsed ledger line is already in order, and looking is cheaper than sorting.
  if (keys.some((key, i) => i > 0 && keys[i - 1]! > key)) keys.sort();
  let out = "{";
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    out += `${i > 0 ? "," : ""}${write(key, depth)}:${writeMember((value as Record<string, unknown>)[key], key, depth)}`;
  }
  return `${out}}`;
}

/** The path is put together only when an error passes by; building it for every value would cost more than writing. */
function writeMember(value: unknown, key: string | number, depth: number): string {
  try {
    return write(value, depth + 1);
  } catch (error) {
    throw error instanceof JcsError ? error.inside(key) : error;
  }
}
