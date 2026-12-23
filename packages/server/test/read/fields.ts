// SPDX-License-Identifier: AGPL-3.0-only

// Every string of an answer together with what the contract says about its text: how it was cleaned and who wrote it.
// Read from docs/api/openapi.yaml, because the generated contract leaves annotations out.

import { readOpenapi } from "../../scripts/contract-source.ts";

type Json = any;
export interface Field {
  readonly path: string;
  readonly value: string;
  readonly text?: "display" | "verbatim";
  readonly origin?: string;
  /** Only a few values are allowed here, so a foreign text cannot be one of them. */
  readonly closed: boolean;
  /** Style of the segment, when the string is its text. */
  readonly style?: string;
}

const openapi: Json = readOpenapi();
const named = (ref: string): Json => openapi.components.schemas[ref.split("/").at(-1)!];

export function answerSchema(operation: string): Json {
  const found = Object.values<Json>(openapi.paths).flatMap((item) => Object.values<Json>(item)).find((op) => op?.operationId === operation);
  return found.responses["200"].content["application/json"].schema;
}

/** All schemas that describe this place: the reference, what stands beside it, and the variant that fits. */
function* partsOf(schema: Json, value: Json): Generator<Json> {
  yield schema;
  if (schema.$ref) yield* partsOf(named(schema.$ref), value);
  for (const part of schema.allOf ?? []) yield* partsOf(part, value);
  for (const variant of schema.oneOf ?? []) if (fits(variant, value)) yield* partsOf(variant, value);
}

function fits(schema: Json, value: Json): boolean {
  return [...partsWithoutChoice(schema)].every((part) => {
    if ("const" in part) return value === part.const;
    if (part.enum) return part.enum.includes(value);
    if (part.type === "null") return value === null;
    if (part.type === "string") return typeof value === "string";
    if (part.type === "object" && (typeof value !== "object" || value === null)) return false;
    if (typeof value !== "object" || value === null) return true;
    return (part.required ?? []).every((name: string) => name in value) && Object.entries<Json>(part.properties ?? {}).every(([name, inner]) => !(name in value) || !("const" in inner || inner.enum) || fits(inner, value[name]));
  });
}
function* partsWithoutChoice(schema: Json): Generator<Json> {
  yield schema;
  if (schema.$ref) yield* partsWithoutChoice(named(schema.$ref));
  for (const part of schema.allOf ?? []) yield* partsWithoutChoice(part);
}

export function* fieldsOf(schema: Json, value: Json, path = "", above: Pick<Field, "text" | "origin"> = {}, style?: string): Generator<Field> {
  const parts = [...partsOf(schema, value)];
  // What stands beside a reference is closer to the place than what it refers to.
  const text = parts.find((part) => part["x-keraia-text"])?.["x-keraia-text"] ?? above.text;
  const origin = parts.find((part) => part["x-keraia-origin"])?.["x-keraia-origin"] ?? above.origin;
  if (typeof value === "string") {
    yield { path, value, text, origin, closed: parts.some((part) => part.enum || "const" in part || part.pattern), ...(style !== undefined && { style }) };
  } else if (Array.isArray(value)) {
    const items = parts.find((part) => part.items)?.items ?? {};
    for (const [i, item] of value.entries()) yield* fieldsOf(items, item, `${path}/${i}`, { text, origin });
  } else if (typeof value === "object" && value !== null) {
    for (const [name, inner] of Object.entries<Json>(value)) {
      const known = parts.find((part) => part.properties?.[name])?.properties[name];
      if (!known) throw new Error(`${path}/${name} is not in the contract`);
      yield* fieldsOf(known, inner, `${path}/${name}`, {}, name === "text" && typeof value.style === "string" ? value.style : undefined);
    }
  }
}
