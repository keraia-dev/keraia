// SPDX-License-Identifier: AGPL-3.0-only

// openapi.yaml in short: docs/api/fields.md. One line per operation and per field, without descriptions.

import { api, deref, refName, routes, schemas } from "./contract.ts";

function type(schema: any): string {
  if (schema === undefined) return "any";
  if (schema.$ref) return refName(schema)!;
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value: unknown) => JSON.stringify(value)).join(" | ");
  if (schema.oneOf || schema.anyOf) return (schema.oneOf ?? schema.anyOf).map((part: any) => type(part)).join(" | ");
  if (schema.allOf) return [...schema.allOf.map(type), ...(schema.properties ? [object(schema)] : [])].join(" & ");
  if (schema.type === "array") {
    const item = type(schema.items);
    return /[ |&]/.test(item) && !/^\{.*\}$/.test(item) ? `(${item})[]` : `${item}[]`;
  }
  if (schema.type === "object" || schema.properties) return object(schema);
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  return schema.type ?? "any";
}
const entries = (schema: any): [name: string, type: string][] =>
  Object.entries<any>(schema.properties ?? {}).map(([name, property]) => [`${name}${schema.required?.includes(name) ? "" : "?"}`, type(property)]);
function object(schema: any): string {
  if (!schema.properties) return schema.additionalProperties ? `{[name]: ${type(schema.additionalProperties)}}` : "{}";
  return `{${entries(schema).map(([name, value]) => `${name}: ${value}`).join(", ")}}`;
}

/** Short types on one line. Otherwise one field per line, the parts of a union or an intersection below each other. */
function definition(name: string, schema: any): string {
  const short = `${name} = ${type(schema)}`;
  if (short.length <= 120) return short;
  const parts: any[] | undefined = schema.allOf ?? schema.oneOf ?? schema.anyOf;
  const lines = (s: any): string[] => (s.properties ? entries(s).map(([field, value]) => `  ${field}: ${value}`) : [`  ${type(s)}`]);
  if (parts?.some((part) => part.properties)) {
    const sign = schema.allOf ? "&" : "|";
    return [`${name} =`, ...parts.flatMap((part, i) => [`  ${i ? `${sign} ` : ""}${part.title ?? (part.$ref ? refName(part) : "")}`.trimEnd(), ...(part.properties ? lines(part).map((line) => `  ${line}`) : [])]).filter((line) => line.trim()), ...(schema.properties ? lines(schema) : [])].join("\n");
  }
  return schema.properties ? [name, ...lines(schema)].join("\n") : `${name} = ${type(schema)}`;
}

function operation({ method, path, op }: any): string {
  const query = op.parameters.map(deref).filter((p: any) => p.in === "query").map((p: any) => `${p.name}${p.required ? "" : "?"}: ${type(p.schema)}`);
  const body = op.requestBody?.content["application/json"].schema;
  const answers = Object.entries<any>(op.responses).filter(([status]) => Number(status) < 400).map(([status, answer]) => {
    const content = Object.entries<any>(deref(answer).content ?? {})[0];
    return `  ${status}: ${!content ? "no body" : content[0] === "application/json" ? type(content[1].schema) : content[0]}`;
  });
  const codes = Object.entries<any>(op.responses).filter(([status]) => Number(status) >= 400).flatMap(([, answer]) => [...deref(answer).description.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!)).filter((code) => schemas.ErrorCode.enum.includes(code) && !GENERAL.includes(code));
  const notes = [op["x-keraia-phase"] === 2 && "phase 2", op["x-keraia-approval"] && "approval", op["x-keraia-exposes"] && "has verdicts"].filter(Boolean);
  return [`${op.operationId}  ${method.toUpperCase()} ${path}${notes.length ? `  (${notes.join(", ")})` : ""}`, ...(query.length ? [`  query: ${query.join(", ")}`] : []), ...(body ? [`  body: ${type(body)}`] : []), ...answers, ...(codes.length ? [`  errors: ${[...new Set(codes)].join(", ")}`] : [])].join("\n");
}
/** Codes that every operation or every command can answer with. */
const everywhere = (list: any[]): string[] => {
  const of = ({ op }: any) => new Set(Object.entries<any>(op.responses).filter(([status]) => Number(status) >= 400).flatMap(([, answer]) => [...deref(answer).description.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!)));
  const sets = list.map(of);
  return schemas.ErrorCode.enum.filter((code: string) => sets.every((set) => set.has(code)));
};
const COMMANDS = routes.filter(({ method }: any) => method !== "get");
const ALWAYS = everywhere(routes);
const WITH_COMMANDS = everywhere(COMMANDS).filter((code) => !ALWAYS.includes(code));
const GENERAL = [...ALWAYS, ...WITH_COMMANDS];

export function fieldsFile(): string {
  const code = (text: string) => `\`\`\`text\n${text}\n\`\`\``;
  const list = (codes: string[]) => codes.map((name) => `\`${name}\``).join(", ");
  const groups = api.tags.map(({ name }: any) => {
    const own = routes.filter(({ op }: any) => op.tags[0] === name);
    return own.length ? `### ${name}\n\n${code(own.map(operation).join("\n\n"))}` : "";
  });
  const views = Object.keys(schemas).filter((name) => name.startsWith("Event") && schemas[name]["x-keraia-schema"]?.startsWith("EVENTS["));
  const plain = Object.keys(schemas).filter((name) => !views.includes(name)).sort();
  return `<!-- Generated from openapi.yaml by tools/api-contract. Do not edit. -->
# Operations and fields

[openapi.yaml](openapi.yaml) in short: names and types without descriptions, limits and examples. \`?\` marks what may be missing, \`&\` joins the fields of several types, \`|\` separates alternatives.

Every request has the header \`X-Keraia-Client\`, every command also \`Idempotency-Key\` and \`X-Keraia-Seen\` (\`README.md\`, section 4). The body of every error is \`Error\`.

- Every operation can answer with ${list(ALWAYS)}.
- Every command can also answer with ${list(WITH_COMMANDS)}.

The lists below name the other codes only.

## Operations

${groups.filter(Boolean).join("\n\n")}

## Types

${code(plain.map((name) => definition(name, schemas[name])).join("\n\n"))}

The fields of the events are in \`events.md\`, section 8.
`;
}
