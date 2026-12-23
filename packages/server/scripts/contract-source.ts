// SPDX-License-Identifier: AGPL-3.0-only

// Turns docs/api/openapi.yaml into the two files of src/contract that everything else uses. Pure, so that a test can
// compare the result with what is committed. Only this module and tests read the YAML; the server does not.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Operation, Schema } from "../src/contract/schema.ts";

export const OPENAPI = join(import.meta.dirname, "../../../docs/api/openapi.yaml");

/** A parsed document. The generator stops wherever it is not what the code below expects. */
type Json = any;

export const readOpenapi = (): Json => Bun.YAML.parse(readFileSync(OPENAPI, "utf8"));

/** Keywords that only explain. Everything else either has a meaning in src/contract/validate.ts or stops the generator. */
const ANNOTATIONS = new Set(["description", "title", "examples", "example", "discriminator", "format"]);
const KEYWORDS = new Set([
  "$ref", "type", "const", "enum", "pattern", "minLength", "maxLength", "minimum", "maximum", "items", "minItems", "maxItems", "uniqueItems",
  "properties", "required", "additionalProperties", "allOf", "oneOf", "not", "default",
]);

const nameOf = (ref: string): string => {
  const name = /^#\/components\/schemas\/(\w+)$/.exec(ref)?.[1];
  if (!name) throw new Error(`unexpected reference ${ref}`);
  return name;
};

function strip(schema: Json): Schema {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries<Json>(schema)) {
    if (key.startsWith("x-") || ANNOTATIONS.has(key)) continue;
    // An unquoted comma in a description of a `{…}` line ends up here as well.
    if (!KEYWORDS.has(key)) throw new Error(`"${key}" is no keyword that src/contract/validate.ts knows, in ${JSON.stringify(schema).slice(0, 300)}`);
    if (key === "$ref") out[key] = nameOf(value);
    else if (key === "properties") out[key] = Object.fromEntries(Object.entries<Json>(value).map(([name, property]) => [name, strip(property)]));
    else if (key === "allOf" || key === "oneOf") out[key] = value.map(strip);
    else if (key === "items" || key === "not") out[key] = strip(value);
    else if (key === "additionalProperties" && value !== false) throw new Error("additionalProperties can only be false");
    else out[key] = value;
  }
  return out as Schema;
}

function operationsOf(api: Json): Operation[] {
  const deref = (node: Json): Json => (node?.$ref ? node.$ref.slice(2).split("/").reduce((at: Json, key: string) => at[key], api) : node);
  return Object.entries<Json>(api.paths).flatMap(([path, item]) => Object.entries<Json>(item).map(([method, op]): Operation => {
    const answers = Object.entries<Json>(op.responses).map(([status, answer]) => [Number(status), deref(answer)] as const);
    const [ok, ...others] = answers.filter(([status]) => status < 300 && status !== 206);
    if (!ok || others.length > 0) throw new Error(`${op.operationId}: one successful status expected`);
    const [media, content] = Object.entries<Json>(ok[1].content)[0]!;
    return {
      id: op.operationId, method: method.toUpperCase(), path,
      actsAsHuman: op["x-keraia-acts-as"] === "human", reserved: op["x-keraia-reserved"] === true, etag: answers.some(([status]) => status === 304),
      params: (op.parameters ?? []).map(deref).filter((param: Json) => param.in !== "header").map((param: Json) => ({ name: param.name, in: param.in, required: param.required === true, schema: strip(param.schema) })),
      body: op.requestBody ? nameOf(op.requestBody.content["application/json"].schema.$ref) : null,
      ok: { status: ok[0], media, schema: content.schema.$ref ? nameOf(content.schema.$ref) : null },
      // The contract names the codes of a status in its description, in backticks.
      errors: Object.fromEntries(answers.filter(([status]) => status >= 400).flatMap(([status, answer]) => [...answer.description.matchAll(/`([a-z_]+)`/g)].map(([, code]) => [code!, status]))),
      events: ((events) => (events ? [...events.always, ...events.maybe, ...events.job] : []))(op["x-keraia-events"]),
    };
  }));
}

/** Parts of the contract that are the same for every operation. */
const headersOf = (api: Json): Record<"client" | "key" | "cursor", Schema> => {
  const schema = (name: string) => strip(api.components.parameters[name].schema);
  return { client: schema("Client"), key: schema("IdempotencyKey"), cursor: schema("Seen") };
};

// ---- types

const comment = (text: string | undefined, indent = ""): string => (text ? `${indent}/** ${text.replace(/\s+/g, " ").replaceAll("*/", "* /").trim()} */\n` : "");
const quoted = (name: string): string => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));

function typeOf(schema: Json, indent = ""): string {
  if (schema.$ref) return nameOf(schema.$ref);
  const parts: string[] = [];
  if (schema.properties) parts.push(objectType(schema, indent));
  if (schema.oneOf) parts.push(`(${schema.oneOf.map((member: Json) => typeOf(member, indent)).join(" | ")})`);
  if (schema.allOf) parts.push(...schema.allOf.map((member: Json) => typeOf(member, indent)));
  if (parts.length > 0) return parts.join(" & ");
  if ("const" in schema) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value: unknown) => JSON.stringify(value)).join(" | ");
  if (Array.isArray(schema.type)) return schema.type.map((type: string) => typeOf({ ...schema, type }, indent)).join(" | ");
  switch (schema.type) {
    case "string": return "string";
    case "integer": return "number";
    case "boolean": return "boolean";
    case "null": return "null";
    case "array": return `readonly (${typeOf(schema.items, indent)})[]`;
    case "object": return schema.additionalProperties === false ? "Record<string, never>" : "object";
    default: throw new Error(`no type for ${JSON.stringify(schema)}`);
  }
}

function objectType(schema: Json, indent: string): string {
  const inner = `${indent}  `;
  const required = new Set<string>(schema.required ?? []);
  const fields = Object.entries<Json>(schema.properties).map(([name, property]) => {
    // The decoder fills in defaults, so whoever reads the request finds a value.
    const present = required.has(name) || "default" in property;
    return `${comment(property.description, inner)}${inner}${quoted(name)}${present ? "" : "?"}: ${typeOf(property, inner)};\n`;
  });
  return `{\n${fields.join("")}${indent}}`;
}

function paramsType(operation: Json, api: Json): string {
  const params = (operation.parameters ?? []).map((param: Json) => (param.$ref ? api.components.parameters[param.$ref.split("/").pop()!] : param)).filter((param: Json) => param.in !== "header");
  if (params.length === 0) return "Record<string, never>";
  return `{ ${params.map((param: Json) => `${quoted(param.name)}${param.required || "default" in param.schema ? "" : "?"}: ${typeOf(param.schema)}`).join("; ")} }`;
}

const HEADER = `// SPDX-License-Identifier: AGPL-3.0-only
// Generated from docs/api/openapi.yaml by "bun run generate" in packages/server. Do not edit.

import type * as Shared from "@keraia/schema";

declare const clean: unique symbol;
`;

/** Strings the contract copies from packages/schema (`tools/api-contract` compares the two) keep the type they have there, such as `sha256:${string}`. */
const sharedName = (schema: Json): string | undefined => (schema.type === "string" && /^\w+$/.test(schema["x-keraia-schema"] ?? "") ? schema["x-keraia-schema"] : undefined);

function types(api: Json): string {
  const schemas = Object.entries<Json>(api.components.schemas).map(([name, schema]) => {
    // Only displayText() in src/text.ts makes one, so the compiler finds every foreign string that was not cleaned.
    const shared = sharedName(schema);
    const body = schema["x-keraia-text"] === "display" ? "string & { readonly [clean]: true }" : shared ? `Shared.${shared}` : typeOf(schema);
    return `${comment(schema.description)}export type ${name} = ${body};\n`;
  });
  const lines = (api.components.schemas.LedgerEvent.oneOf as Json[]).filter((line) => line.properties.type.const).map((line) => `  ${JSON.stringify(line.properties.type.const)}: ${typeOf(line.properties.data)};\n`);
  const operations = Object.values<Json>(api.paths).flatMap((item) => Object.values<Json>(item)).map((op) => {
    const body = op.requestBody ? `Raw<${nameOf(op.requestBody.content["application/json"].schema.$ref)}>` : "undefined";
    const answer = Object.entries<Json>(op.responses).find(([status]) => status.startsWith("2"))![1];
    const json = answer.content["application/json"]?.schema;
    return `  ${op.operationId}: { kind: ${op.requestBody ? '"command"' : '"query"'}; params: ${paramsType(op, api)}; body: ${body}; ok: ${json ? typeOf(json) : "Response"} };\n`;
  });
  return `${HEADER}
/** What a client sends has not been cleaned, whatever type the contract gives it in answers. */
export type Raw<T> = T extends DisplayText ? string : T extends object ? { [K in keyof T]: Raw<T[K]> } : T;

${schemas.join("\n")}
/** \`data\` of the client view of each event type. */
export interface EventViews {
${lines.join("")}}

/** Per operation: path and query parameters after decoding, the body of the request, and the body of the successful answer. */
export interface Operations {
${operations.join("")}}
`;
}

/** File name relative to src/contract, and its text. */
export function generateContract(): Map<string, string> {
  const api = readOpenapi();
  const contract = {
    api: api.info.version, headers: headersOf(api), operations: operationsOf(api),
    schemas: Object.fromEntries(Object.entries<Json>(api.components.schemas).map(([name, schema]) => [name, strip(schema)])),
  };
  return new Map([["types.ts", types(api)], ["contract.json", `${JSON.stringify(contract, null, 1)}\n`]]);
}
