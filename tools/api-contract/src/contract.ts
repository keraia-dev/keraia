// SPDX-License-Identifier: AGPL-3.0-only

// Loads docs/api/openapi.yaml and validates data against it. Validation is stricter than the contract asks of clients:
// a field the contract does not name is an error, so that no example shows something undocumented.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv from "ajv/dist/2020.js";
import YAML from "yaml";

export const DOCS = join(import.meta.dirname, "../../../docs/api");
export const readDoc = (name: string): string => readFileSync(join(DOCS, name), "utf8");

export const api: any = YAML.parse(readDoc("openapi.yaml"));
export const schemas: Record<string, any> = api.components.schemas;
export const refName = (node: any): string | undefined => node?.$ref?.split("/").pop();
export const deref = (node: any): any => (node?.$ref ? node.$ref.split("/").slice(1).reduce((at: any, key: string) => at[key], api) : node);

// ---- operations

export interface Route { path: string; method: string; op: any; pattern: RegExp }

export const routes: Route[] = Object.entries<any>(api.paths).flatMap(([path, item]) =>
  Object.entries<any>(item).map(([method, op]) => ({ path, method, op, pattern: new RegExp(`^${path.replace(/\{\w+\}/g, "([^/]+)")}$`) })),
);
export const operationIds: string[] = routes.map(({ op }) => op.operationId);

export function route(method: string, target: string): Route | undefined {
  const path = target.split("?")[0]!;
  const found = routes.filter((r) => r.method === method.toLowerCase() && r.pattern.test(path));
  return found.find((r) => !r.path.includes("{")) ?? found[0];
}

// ---- views of ledger events

const viewOf = new Map<string, any>(schemas.LedgerEvent.oneOf.filter((line: any) => line.properties.type.const).map((line: any) => [line.properties.type.const, schemas[refName(line.properties.data)!]]));
export const viewTypes: string[] = [...viewOf.keys()];
/** Schema of `data` in the client view of an event type. */
export const viewSchema = (type: string): any => viewOf.get(type);
export const viewFields = (type: string): string[] | undefined => viewOf.has(type) ? Object.keys(viewOf.get(type).properties ?? {}) : undefined;

// ---- validation

const isObject = (value: any): boolean => value !== null && typeof value === "object" && !Array.isArray(value);
const VERBATIM = new Set(["enum", "const", "required", "default"]);
const IGNORED = new Set(["description", "title", "examples", "example", "discriminator"]);

/** Closes every object. Members of a composition stay open, because the composition as a whole is closed. */
function close(schema: any, open: boolean): any {
  if (!isObject(schema)) return schema;
  if (schema.$ref) return { $ref: `contract#/$defs/${refName(schema)}${open ? "__open" : ""}` };
  const composed = schema.properties !== undefined || schema.allOf !== undefined;
  const out: any = {};
  for (const [key, value] of Object.entries<any>(schema)) {
    if (key.startsWith("x-") || IGNORED.has(key)) continue;
    if (VERBATIM.has(key)) out[key] = value;
    else if (key === "properties") out[key] = Object.fromEntries(Object.entries(value).map(([name, property]) => [name, close(property, false)]));
    else if (key === "allOf" || key === "oneOf" || key === "anyOf") out[key] = value.map((member: any) => close(member, open || composed));
    else out[key] = close(value, key === "not");
  }
  if (!open && composed && schema.additionalProperties === undefined) out.unevaluatedProperties = false;
  return out;
}

const ajv = new Ajv({ strict: false });
ajv.addSchema({ $id: "contract", $defs: Object.fromEntries(Object.entries(schemas).flatMap(([name, schema]) => [[name, close(schema, false)], [`${name}__open`, close(schema, true)]])) });
const compiled = new Map<string, any>();

/** What is wrong with `data`, or null. */
export function mismatch(schema: any, data: unknown): string | null {
  const key = JSON.stringify(schema);
  const validate = compiled.get(key) ?? compiled.set(key, ajv.compile(close(schema, false))).get(key);
  if (validate(data)) return null;
  return validate.errors.slice(0, 4).map((e: any) => `${e.instancePath || "/"} ${e.message} ${JSON.stringify(e.params)}`).join("; ");
}
export const FRAME = { $ref: "#/components/schemas/StreamFrame" };

/** Collects results of one check, so that a run reports everything it finds and not only the first problem. */
export class Report {
  readonly problems: string[] = [];
  count = 0;

  test(where: string, problem: string | null | undefined | false): void {
    this.count++;
    if (problem) this.problems.push(`${where}: ${problem}`);
  }
}

/** A recorded request and its answer: path, query, headers, both bodies, status and error code. */
export function checkExchange(report: Report, exchange: any): void {
  const { request, response, name } = exchange;
  const at = `#${exchange.n ?? ""} ${name}`;
  const found = route(request.method, request.path);
  if (!found) return report.test(at, `no such operation: ${request.method} ${request.path}`);
  const { op, path, pattern } = found;
  const [target, query] = request.path.split("?");
  const parameters = op.parameters.map(deref);
  const parameter = (place: string, wanted: string) => parameters.find((p: any) => p.in === place && p.name === wanted);

  const values = target.match(pattern).slice(1).map(decodeURIComponent);
  [...path.matchAll(/\{(\w+)\}/g)].forEach(([, id], i) => report.test(`${at} path ${id}`, parameter("path", id!) ? mismatch(parameter("path", id!).schema, values[i]) : "undocumented"));
  for (const [key, value] of new URLSearchParams(query ?? "")) {
    const known = parameter("query", key);
    const type = deref(known?.schema)?.type;
    report.test(`${at} query ${key}`, known ? mismatch(known.schema, type === "integer" ? Number(value) : type === "boolean" ? value === "true" : value) : "undocumented");
  }
  const headers = Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value]));
  for (const p of parameters.filter((p: any) => p.in === "header")) {
    const value = headers[p.name.toLowerCase()];
    report.test(`${at} header ${p.name}`, value !== undefined ? mismatch(p.schema, value) : p.required && "missing");
  }
  if (found.method !== "get") report.test(at, headers["content-type"] !== "application/json" && "wrong content type");
  const body = op.requestBody?.content["application/json"].schema;
  report.test(`${at} request`, body ? mismatch(body, request.body) : request.body !== undefined && "undocumented body");

  const answer = deref(op.responses[String(response.status)]);
  if (!answer) return report.test(at, `status ${response.status} is not documented for ${op.operationId}`);
  if (answer.content?.["application/octet-stream"]) {
    const sent = response.headers;
    report.test(`${at} type`, sent["Content-Type"] !== "application/octet-stream" && "wrong content type");
    for (const name of Object.keys(answer.headers)) report.test(`${at} header ${name}`, !sent[name] && "missing");
    report.test(`${at} bytes`, (typeof response.bodyBase64 !== "string" || Buffer.from(response.bodyBase64, "base64").toString("base64") !== response.bodyBase64) && "`bodyBase64` is not base64");
  } else report.test(`${at} bytes`, response.bodyBase64 !== undefined && "raw bytes where JSON is documented");
  const schema = answer.content?.["application/json"]?.schema;
  if (!schema) return report.test(at, response.body !== undefined && "undocumented body");
  report.test(`${at} response`, mismatch(schema, response.body));
  const code = response.body?.error?.code;
  if (code) report.test(at, !answer.description.includes(`\`${code}\``) && `${code} is not listed for ${response.status} of ${op.operationId}`);
}

/** Every example inside openapi.yaml, and that every success has one. */
export function checkExamples(report: Report): void {
  for (const { op } of routes) {
    const media = [["request", op.requestBody], ...Object.entries<any>(op.responses)].map(([where, node]) => [where, deref(node)?.content?.["application/json"]]);
    for (const [where, content] of media) {
      if (!content) continue;
      const examples = Object.entries<any>(content.examples ?? {});
      for (const [name, { value }] of examples) report.test(`${op.operationId} ${where} example ${name}`, mismatch(content.schema, value));
      if (where === "request" || Number(where) < 300) report.test(`${op.operationId} ${where}`, examples.length === 0 && "has no example");
    }
  }
}
