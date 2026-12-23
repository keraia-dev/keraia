// SPDX-License-Identifier: AGPL-3.0-only

import type { Schema } from "./schema.ts";

export interface Problem {
  /** JSON pointer to the value, `""` for the whole. */
  path: string;
  problem: string;
}

export interface CheckOptions {
  /**
   * Also refuses fields the contract does not name. Clients must tolerate them, so the server does not look for
   * them in its own answers; tests do, because such a field is either missing in the contract or leaked.
   */
  closed?: boolean;
}

/** Names of the fields that some schema at this place has described. Compositions share one set. */
type Described = Set<string>;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const show = (value: unknown): string => JSON.stringify(value);

/** JSON Schema as far as the contract uses it. Strict: nothing is converted, filled in or removed. */
export class Validator {
  readonly #schemas: Readonly<Record<string, Schema>>;
  readonly #patterns = new Map<string, RegExp>();

  constructor(schemas: Readonly<Record<string, Schema>>) {
    this.#schemas = schemas;
  }

  resolve(name: string): Schema {
    const schema = Object.hasOwn(this.#schemas, name) ? this.#schemas[name] : undefined;
    if (!schema) throw new Error(`the contract has no schema ${name}`);
    return schema;
  }

  problems(schema: string | Schema, value: unknown, { closed = false }: CheckOptions = {}): Problem[] {
    const found: Problem[] = [];
    this.#visit(typeof schema === "string" ? this.resolve(schema) : schema, value, "", found, closed);
    return found;
  }

  #visit(schema: Schema, value: unknown, path: string, found: Problem[], closed: boolean): void {
    const described: Described = new Set();
    this.#check(schema, value, path, found, closed, described);
    if (closed && described.size > 0 && isObject(value)) {
      for (const key of Object.keys(value)) if (!described.has(key)) found.push({ path: `${path}/${key}`, problem: "is not in the contract" });
    }
  }

  #check(schema: Schema, value: unknown, path: string, found: Problem[], closed: boolean, described: Described): void {
    const fail = (problem: string) => { found.push({ path, problem }); };
    if (schema.$ref) this.#check(this.resolve(schema.$ref), value, path, found, closed, described);
    if (schema.type !== undefined && !(typeof schema.type === "string" ? [schema.type] : schema.type).some((type) => hasType(type, value))) return fail(`must be ${show(schema.type)}`);
    if ("const" in schema && value !== schema.const) fail(`must be ${show(schema.const)}`);
    if (schema.enum && !schema.enum.includes(value)) fail(`must be one of ${schema.enum.map(show).join(", ")}`);
    if (typeof value === "string") this.#string(schema, value, fail);
    if (typeof value === "number") {
      if (schema.minimum !== undefined && value < schema.minimum) fail(`must be at least ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) fail(`must be at most ${schema.maximum}`);
    }
    if (Array.isArray(value)) this.#array(schema, value, path, found, closed, fail);
    if (isObject(value)) this.#object(schema, value, path, found, closed, described, fail);
    for (const member of schema.allOf ?? []) this.#check(member, value, path, found, closed, described);
    if (schema.oneOf) this.#oneOf(schema.oneOf, value, path, found, closed, described, fail);
    if (schema.not && this.problems(schema.not, value).length === 0) fail("is not allowed here");
  }

  #string(schema: Schema, value: string, fail: (problem: string) => void): void {
    // Lengths count code points. The number of UTF-16 units is never smaller, so most strings need no counting.
    if (schema.maxLength !== undefined && value.length > schema.maxLength && codePoints(value) > schema.maxLength) fail(`must have at most ${schema.maxLength} characters`);
    if (schema.minLength !== undefined && codePoints(value) < schema.minLength) fail(`must have at least ${schema.minLength} characters`);
    if (schema.pattern !== undefined && !this.#pattern(schema.pattern).test(value)) fail("does not have the required form");
  }

  #array(schema: Schema, value: readonly unknown[], path: string, found: Problem[], closed: boolean, fail: (problem: string) => void): void {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(`must have at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return fail(`must have at most ${schema.maxItems} items`);
    if (schema.uniqueItems && new Set(value.map(show)).size !== value.length) fail("must not repeat an item");
    if (schema.items) for (const [index, item] of value.entries()) this.#visit(schema.items, item, `${path}/${index}`, found, closed);
  }

  #object(schema: Schema, value: Record<string, unknown>, path: string, found: Problem[], closed: boolean, described: Described, fail: (problem: string) => void): void {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) found.push({ path: `${path}/${key}`, problem: "is missing" });
    const properties = schema.properties ?? {};
    for (const [key, property] of Object.entries(properties)) {
      described.add(key);
      if (Object.hasOwn(value, key)) this.#visit(property, value[key], `${path}/${key}`, found, closed);
    }
    if (schema.additionalProperties === false) {
      const unknown = Object.keys(value).filter((key) => !Object.hasOwn(properties, key));
      // The name comes from outside and may be of any length; the count and a few names are enough to find the mistake.
      if (unknown.length > 0) fail(`has unknown fields: ${unknown.slice(0, 5).map((key) => show(key.slice(0, 40))).join(", ")}`);
    }
  }

  #oneOf(members: readonly Schema[], value: unknown, path: string, found: Problem[], closed: boolean, described: Described, fail: (problem: string) => void): void {
    // A field such as `kind` or `type` already names the member. Reporting the others would hide the real problem.
    const candidates = members.filter((member) => !this.#contradicts(member, value));
    const results = candidates.map((member) => {
      const own: Described = new Set();
      const problems: Problem[] = [];
      this.#check(member, value, path, problems, closed, own);
      return { own, problems };
    });
    const fitting = results.filter(({ problems }) => problems.length === 0);
    // `{source}` with an optional `snapshot` and `{snapshot}` both fit an object with the two; only the first describes it.
    const most = Math.max(...fitting.map(({ own }) => own.size));
    const matching = closed ? fitting.filter(({ own }) => own.size === most) : fitting;
    if (matching.length === 1) for (const key of matching[0]!.own) described.add(key);
    else if (matching.length > 1) fail("fits several alternatives");
    else if (results.length === 1) found.push(...results[0]!.problems);
    else fail("fits none of the alternatives");
  }

  #contradicts(schema: Schema, value: unknown): boolean {
    if (schema.$ref && this.#contradicts(this.resolve(schema.$ref), value)) return true;
    return isObject(value) && Object.entries(schema.properties ?? {}).some(([key, property]) => ("const" in property || property.not) && Object.hasOwn(value, key) && this.problems(property, value[key]).length > 0);
  }

  #pattern(source: string): RegExp {
    let pattern = this.#patterns.get(source);
    if (!pattern) this.#patterns.set(source, pattern = new RegExp(source, "u"));
    return pattern;
  }

  /** Puts in the values the contract names as defaults. Only for requests, and only after they were found valid. */
  withDefaults(schema: Schema, value: unknown): unknown {
    if (schema.$ref) return this.withDefaults(this.resolve(schema.$ref), value);
    if (!schema.properties || !isObject(value)) return value;
    const filled = Object.entries(schema.properties).flatMap(([key, property]): [string, unknown][] => (Object.hasOwn(value, key) ? [[key, this.withDefaults(property, value[key])]] : "default" in property ? [[key, property.default]] : []));
    return { ...value, ...Object.fromEntries(filled) };
  }
}

function hasType(type: string, value: unknown): boolean {
  switch (type) {
    case "null": return value === null;
    case "array": return Array.isArray(value);
    case "object": return isObject(value);
    case "integer": return Number.isSafeInteger(value);
    default: return typeof value === type;
  }
}

function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}
