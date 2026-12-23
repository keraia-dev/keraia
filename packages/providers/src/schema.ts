// SPDX-License-Identifier: AGPL-3.0-only

// Schemas as the vendors' constrained decoders accept them. Each vendor takes another subset of
// JSON Schema and refuses the rest, so constraints go into the description for the model to read,
// and the full schema is always checked here, after the answer (role.ts, or the gate of a tool).

import { ProviderConfigError } from "./failure.ts";
import type { JsonSchema } from "./types.ts";

const CONSTRAINTS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "pattern", "format", "minItems", "maxItems", "uniqueItems"];
/** Keys that may stand anywhere: they say something about a value without choosing between forms of it. */
const REMARKS = new Set([...CONSTRAINTS, "description", "title", "default", "$schema", "$id", "$comment"]);
const SCALARS = new Set(["string", "integer", "number", "boolean", "null"]);

const properties = (schema: JsonSchema) => (schema["properties"] ?? {}) as Record<string, JsonSchema>;
const required = (schema: JsonSchema) => (schema["required"] ?? []) as string[];
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Of two conditions on one value a decoder would follow one and forget the other. */
function only(schema: JsonSchema, ...keys: string[]): void {
  const foreign = Object.keys(schema).filter((key) => !REMARKS.has(key) && !keys.includes(key));
  if (foreign.length > 0) throw new ProviderConfigError(`a schema for a model must not use ${foreign.join(", ")}${keys.length > 0 ? ` together with ${keys[0]}` : ""}`);
}

/** The part of a schema every vendor understands. Refuses what it cannot express instead of loosening it. */
export function wireSchema(schema: JsonSchema): JsonSchema {
  const limits = CONSTRAINTS.filter((key) => key in schema).map((key) => `${key}: ${JSON.stringify(schema[key])}`);
  const description = [schema["description"], limits.length > 0 && `(${limits.join(", ")})`].filter(Boolean).join(" ");
  const described = description === "" ? {} : { description };

  if (Array.isArray(schema["anyOf"]) && schema["anyOf"].length > 0) {
    only(schema, "anyOf");
    const options = (schema["anyOf"] as JsonSchema[]).map(wireSchema);
    // A closed set of strings arrives from TypeBox as a union of constants.
    if (options.every((option) => option["type"] === "string" && Array.isArray(option["enum"]) && !option["description"])) {
      return { type: "string", enum: options.flatMap((option) => option["enum"] as string[]), ...described };
    }
    return { anyOf: options, ...described };
  }
  const type = schema["type"];
  const values = "const" in schema ? [schema["const"]] : schema["enum"];
  if (Array.isArray(values) && values.length > 0) {
    only(schema, "const" in schema ? "const" : "enum", "type");
    const found = commonType(values);
    if (type !== undefined && type !== found && !(type === "number" && found === "integer")) throw new ProviderConfigError(`a schema for a model must not list values that are not of type ${JSON.stringify(type)}`);
    return { type: type ?? found, enum: values, ...described };
  }
  if (type === "object") {
    only(schema, "type", "properties", "required", "additionalProperties");
    if (schema["additionalProperties"] !== false || required(schema).some((key) => !Object.hasOwn(properties(schema), key))) throw new ProviderConfigError("an object in a schema for a model must list all its keys (additionalProperties: false)");
    return {
      type, properties: Object.fromEntries(Object.entries(properties(schema)).map(([key, value]) => [key, wireSchema(value)])),
      required: required(schema), additionalProperties: false, ...described,
    };
  }
  only(schema, "type", ...(type === "array" ? ["items"] : []));
  if (type === "array" && isObject(schema["items"])) return { type, items: wireSchema(schema["items"]), ...described };
  if (typeof type === "string" && SCALARS.has(type)) return { type, ...described };
  throw new ProviderConfigError(`a schema for a model must not use type ${JSON.stringify(type)}`);
}

function commonType(values: readonly unknown[]): string {
  const types = new Set(values.map(scalarType));
  if (types.size === 2 && types.has("integer") && types.has("number")) return "number";
  if (types.size !== 1) throw new ProviderConfigError("the values listed in a schema for a model must be of one type");
  return [...types][0]!;
}

function scalarType(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return typeof value;
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  throw new ProviderConfigError("a constant in a schema for a model must be a string, a number, a boolean or null");
}

const allowsNull = (schema: JsonSchema): boolean => schema["type"] === "null" || ((schema["anyOf"] as JsonSchema[] | undefined) ?? []).some(allowsNull);

/** Strict decoding wants every key present, so an optional key becomes one that may be null. */
export function requireAll(wire: JsonSchema): JsonSchema {
  if (Array.isArray(wire["anyOf"])) return { ...wire, anyOf: (wire["anyOf"] as JsonSchema[]).map(requireAll) };
  if (wire["type"] === "array") return { ...wire, items: requireAll(wire["items"] as JsonSchema) };
  if (wire["type"] !== "object") return wire;
  const present = new Set(required(wire));
  const all = Object.entries(properties(wire)).map(([key, value]) => {
    const inner = requireAll(value);
    return [key, present.has(key) || allowsNull(inner) ? inner : { anyOf: [inner, { type: "null" }] }] as const;
  });
  return { ...wire, properties: Object.fromEntries(all), required: all.map(([key]) => key) };
}

/** Undoes `requireAll`: a null under a key that was optional means the key is absent. */
export function dropNulls(value: unknown, wire: JsonSchema): unknown {
  if (Array.isArray(wire["anyOf"])) {
    const options = wire["anyOf"] as JsonSchema[];
    return dropNulls(value, options.find((option) => fits(value, option)) ?? {});
  }
  if (Array.isArray(value)) return wire["type"] === "array" ? value.map((item) => dropNulls(item, wire["items"] as JsonSchema)) : value;
  if (!isObject(value) || wire["type"] !== "object") return value;
  const known = properties(wire);
  const present = new Set(required(wire));
  return Object.fromEntries(Object.entries(value).flatMap(([key, inner]) => {
    if (!Object.hasOwn(known, key)) return [[key, inner]];
    if (inner === null && !present.has(key) && !allowsNull(known[key]!)) return [];
    return [[key, dropNulls(inner, known[key]!)]];
  }));
}

/** Whether a decoder could have written the value for this schema, with null for an absent key. */
function fits(value: unknown, wire: JsonSchema): boolean {
  if (Array.isArray(wire["anyOf"])) return (wire["anyOf"] as JsonSchema[]).some((option) => fits(value, option));
  if (Array.isArray(wire["enum"])) return wire["enum"].includes(value);
  if (wire["type"] === "array") return Array.isArray(value) && value.every((item) => fits(item, wire["items"] as JsonSchema));
  if (wire["type"] === "object") {
    const present = new Set(required(wire));
    return isObject(value) && Object.keys(value).every((key) => Object.hasOwn(properties(wire), key)) && Object.entries(properties(wire)).every(([key, inner]) => {
      const optional = !present.has(key);
      return Object.hasOwn(value, key) ? (optional && value[key] === null) || fits(value[key], inner) : optional;
    });
  }
  if (wire["type"] === "null") return value === null;
  return wire["type"] === "integer" ? Number.isInteger(value) : typeof value === wire["type"];
}

export type Parsed = { ok: true; value: unknown } | { ok: false };

/**
 * Complete JSON with one meaning, or nothing: the lenient parsers of the SDKs turn a cut-off answer into a plausible
 * object, and `JSON.parse` keeps the last of two equal keys without a word.
 */
export function parseJson(text: string): Parsed {
  try {
    const value = JSON.parse(text) as unknown;
    JSON.stringify(value); // overflows the stack when values are nested too deeply for anyone to record them
    return hasEqualKeys(text) ? { ok: false } : { ok: true, value };
  } catch {
    return { ok: false };
  }
}

/** For valid JSON only: there a string before a colon is a key. */
function hasEqualKeys(json: string): boolean {
  const open: Set<string>[] = [];
  for (let at = 0; at < json.length; at += 1) {
    const sign = json[at];
    if (sign === "{") open.push(new Set());
    else if (sign === "}") open.pop();
    else if (sign === '"') {
      const start = at;
      for (at += 1; json[at] !== '"'; at += 1) if (json[at] === "\\") at += 1;
      let next = at + 1;
      while (next < json.length && json[next]!.trim() === "") next += 1;
      if (json[next] !== ":") continue;
      const key = JSON.parse(json.slice(start, at + 1)) as string;
      if (open.at(-1)!.has(key)) return true;
      open.at(-1)!.add(key);
    }
  }
  return false;
}
