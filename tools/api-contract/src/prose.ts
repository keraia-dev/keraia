// SPDX-License-Identifier: AGPL-3.0-only

// The Markdown files against openapi.yaml, in both directions: whatever they name must exist, and every operation,
// error code, frame and event type must be explained. Also section references, links and JSON blocks.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { FAULTS } from "../../../docs/api/examples/mock.ts";
import { EVENT_TYPES } from "../../../packages/schema/src/index.ts";
import { DOCS, Report, api, deref, operationIds, readDoc, refName, route, routes, schemas, viewTypes } from "./contract.ts";

const FILES = ["README.md", "events.md", "tui-guide.md", "server.md", "examples/README.md"];
/** Names from files, configuration, HTTP, runtimes, the kernel and the older case files, which openapi.yaml does not have. */
const ELSEWHERE = new Set(`
  openapi.yaml events.md server.json keraia.toml policy.toml bun:ffi
  Enter Esc Space Tab Host Origin Allow Deprecation Sunset EventSource fsyncSync idleTimeout maxRequestBodySize fetch
  atMs bodyBase64 mock.ts launcher.jsonl
  ledger_incomplete ahead_of_ledger different_history shutting_down commit_unknown
`.split(/\s+/).filter(Boolean));

const known = new Set<string>();
(function collect(node: unknown): void {
  if (typeof node === "string") for (const word of [node, ...(node.match(/[A-Za-z_][\w-]*/g) ?? [])]) known.add(word);
  else if (node !== null && typeof node === "object")
    for (const [key, value] of Object.entries(node)) {
      if (!Array.isArray(node)) known.add(key);
      collect(value);
    }
})(api);
// The recorded files name their exchanges.
for (const line of readDoc("examples/more.http.jsonl").trim().split("\n")) known.add(JSON.parse(line).name);
// Section 3 of the README defines the vocabulary of the launcher: codes, details, fields of its line and of server.json.
for (const word of readDoc("README.md").match(/^## 3\. [\s\S]*?(?=^## 4\. )/m)?.[0].match(/[A-Za-z_][\w-]*/g) ?? []) known.add(word);

const headings = (text: string): Set<string> => new Set([...text.matchAll(/^#{2,3} (\d+(?:\.\d+)*)\.? /gm)].map((m) => m[1]!));

function names(report: Report, file: string, text: string): void {
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/<!--[\s\S]*?-->/g, "");
  for (const [, span] of prose.matchAll(/`([^`\n]+)`/g)) {
    const at = `${file}: \`${span}\``;
    const request = span!.match(/^(GET|POST|PATCH|PUT|DELETE) (\/v1\S*)$/);
    // `…` and a slug stand for a parameter. The specification had a route that this contract does without.
    if (request) report.test(at, span !== "POST /v1/sources/{id}/confirm" && !route(request[1]!, request[2]!) && "no such route");
    else if (/^[a-z]+\.[a-z_]+$/.test(span!)) {
      const event = (EVENT_TYPES as string[]).includes(span!);
      report.test(at, !event && !ELSEWHERE.has(span!) && !span!.split(".").every((part) => known.has(part)) && "neither an event type nor a field");
    } else if (/^([a-z]+[A-Z]\w*|[A-Z][a-z]+[A-Z]?\w*|[a-z]+(_[a-z0-9]+)+)$/.test(span!)) report.test(at, !known.has(span!) && !ELSEWHERE.has(span!) && "not in openapi.yaml");
  }
}

export function checkProse(report: Report): void {
  const texts = Object.fromEntries(FILES.map((file) => [file, readDoc(file)]));
  const sections = Object.fromEntries(FILES.map((file) => [file, headings(texts[file]!)]));
  for (const file of FILES) {
    const text = texts[file]!;
    names(report, file, text);
    for (const [, section] of text.matchAll(/README (\d+(?:\.\d+)*)/g)) report.test(`${file}: README ${section}`, !sections["README.md"]!.has(section!) && "no such section");
    // "`server.md`, section 3": a section of that file. "sections 6.3 and 6.7" alone: of this one.
    for (const [, named, linked, list] of text.matchAll(/(?<!specification[, (]+|its )(?:`([\w./-]+\.md)`,? |\]\((\w[\w-]*\.md)\), )?[sS]ections? (\d+(?:\.\d+)*(?:(?:, | and )\d+(?:\.\d+)*)*)/g))
      for (const section of list!.split(/, | and /)) {
        const target = named ?? linked ?? file;
        report.test(`${file}: ${target}, section ${section}`, !sections[target]?.has(section) && "no such section");
      }
    for (const [, target] of text.matchAll(/\]\(([^)#]+)\)/g)) report.test(`${file}: link to ${target}`, !existsSync(join(DOCS, file, "..", target!)) && "leads nowhere");
    for (const [, json] of text.matchAll(/```json\n([\s\S]*?)```/g)) {
      try {
        JSON.parse(json!);
        report.test(`${file}: JSON block`, null);
      } catch (error) {
        report.test(`${file}: JSON block`, String(error));
      }
    }
  }
  for (const [, section] of readDoc("openapi.yaml").matchAll(/README\.md section (\d+(?:\.\d+)*)/g)) report.test(`openapi.yaml: README.md section ${section}`, !sections["README.md"]!.has(section!) && "no such section");

  const { "README.md": readme, "events.md": events, "tui-guide.md": guide } = texts as Record<string, string>;
  for (const id of operationIds) {
    report.test(id, !readme!.includes(`\`${id}\``) && "is not in README.md");
    report.test(id, !guide!.includes(`\`${id}\``) && "is not used by tui-guide.md");
  }
  for (const type of EVENT_TYPES) report.test(type, !events!.includes(`\`${type}\``) && "is not in events.md");
  for (const type of viewTypes) report.test(type, (events!.match(new RegExp(`^\\|.*\`${type.replace(".", "\\.")}\`.*\\|$`, "gm"))?.length ?? 0) < 2 && "is missing in one of the two tables of events.md");
  for (const member of schemas.StreamFrame.oneOf) {
    const { const: frame } = schemas[refName(member)!].properties.event;
    report.test(`frame ${frame}`, !events!.includes(`| \`${frame}\` |`) && "is not in the table of events.md");
  }

  // The error table: status, code and the names of `details`.
  const codes: string[] = schemas.ErrorCode.enum;
  const status = new Map<string, string>();
  for (const { op } of routes) for (const [number, answer] of Object.entries<any>(op.responses)) if (Number(number) >= 400) for (const [, code] of deref(answer).description.matchAll(/`([a-z_]+)`/g)) status.set(code!, number);
  report.test("error codes", [...status.keys()].filter((code) => !codes.includes(code)).join(", ") && "an answer lists a code that ErrorCode does not have");
  const details = new Map<string, string[]>();
  for (const [field, { description }] of Object.entries<any>(schemas.ErrorDetails.properties)) for (const [, code] of description.matchAll(/`([a-z_]+)`(?=[,:.])/g)) if (codes.includes(code!)) details.set(code!, [...(details.get(code!) ?? []), field]);
  for (const code of codes) {
    const row = readme!.match(new RegExp(`^\\| (\\d+) \\| \`${code}\` \\|.*\\| ([^|]*) \\|$`, "m"));
    report.test(code, !row && "is not in the error table");
    if (!row) continue;
    // `method_not_allowed` is the answer to requests that belong to no operation.
    report.test(code, status.has(code) && status.get(code) !== row[1] && `is ${status.get(code)} in the contract and ${row[1]} in the table`);
    const listed = [...row[2]!.matchAll(/`(\w+)`/g)].map((m) => m[1]!);
    report.test(code, listed.sort().join() !== (details.get(code) ?? []).sort().join() && `has details ${details.get(code) ?? "none"} in the contract and ${listed.join() || "none"} in the table`);
  }

  // What became of a command: every code once, with the value of `applied` that recorded errors have.
  const applied = new Map<string, string>();
  const outcomes = readme!.match(/^\*\*What became of a command\.\*\*[\s\S]*?(?=^\*\*When a client)/m)?.[0] ?? "";
  for (const [, first, value] of outcomes.matchAll(/^\| ([^|]+) \| `(\w+)` \|/gm))
    for (const [, code] of first!.matchAll(/`([a-z_]+)`/g)) {
      report.test(`README.md 4.2: ${code}`, applied.has(code!) && "is there twice");
      applied.set(code!, value!);
    }
  report.test("README.md 4.2", [...applied.keys()].filter((code) => !codes.includes(code)).join(", ") && "names a code that ErrorCode does not have");
  for (const code of codes) report.test(`README.md 4.2: ${code}`, !applied.has(code) && "is missing in the table");
  for (const value of schemas.Error.properties.error.properties.applied.enum) report.test(`README.md 4.2: ${value}`, ![...applied.values()].includes(value) && "no code has it");
  for (const name of ["session.http.jsonl", "more.http.jsonl"])
    for (const { name: exchange, request, response } of readDoc(`examples/${name}`).trim().split("\n").map((line) => JSON.parse(line)))
      if (response.body?.error) {
        const { code, applied: value } = response.body.error;
        const expected = request.method === "GET" ? "no" : applied.get(code);
        report.test(`${exchange}: ${code}`, value !== expected && `has applied "${value}", the table says "${expected}"`);
      }

  // Tables that repeat an enumeration or the fields of a type.
  const table = (what: string, text: string, from: string, to: string, expected: string[]) => {
    const start = text.indexOf(from);
    const rows = [...text.slice(start, text.indexOf(to, start)).matchAll(/^\| `([\w ]+)`(?:, then `\w+`)? \|.*\n(?!\|---)/gm)].map((m) => m[1]!);
    const missing = expected.filter((item) => !rows.includes(item));
    const extra = rows.filter((item) => !expected.includes(item));
    report.test(what, start < 0 ? "is not there" : missing.length + extra.length > 0 && `lacks ${missing.join(", ") || "nothing"}, has too much: ${extra.join(", ") || "nothing"}`);
  };
  table("README.md 6.7: parts of the statement", readme!, "**The statement** has", "## 7.", Object.keys(schemas.ReleaseStatement.properties));
  table("README.md 4.2: states of getCommand", readme!, "**Asking.**", "For commands that are no approvals", schemas.CommandOutcome.properties.state.enum);
  table("tui-guide.md 6.2: meanings of sign", guide!, "### 6.2.", "- For `overrules_auditor`", schemas.AllowedAction.properties.meaning.enum);
  table("examples/README.md: troubles of the mock", texts["examples/README.md"]!, "**Trouble.**", "**In place of", Object.keys(FAULTS));
  for (const code of schemas.ErrorDetails.properties.conflicts.items.properties.code.enum) report.test(`tui-guide.md 6.6: ${code}`, !guide!.includes(`| \`decision_conflict\`, \`${code}\``) && "is not explained");

  // The lines of the launcher: codes and `details` as in README.md 3.1.
  for (const line of readDoc("examples/launcher.jsonl").trim().split("\n").map((l) => JSON.parse(l))) {
    const at = `launcher.jsonl: ${line.error?.code ?? "ok"}`;
    if (line.ok) {
      report.test(at, Object.keys(line).join() !== "ok,instance" && "has other fields");
      continue;
    }
    const { code, message, details, offer } = line.error;
    const row = readme!.match(new RegExp(`^\\| \`${code}\` \\| ([^|]*) \\|.*\\| ([^|]*) \\|$`, "m"));
    report.test(at, !row && "is not in README.md 3.1");
    report.test(at, !message && "has no message");
    report.test(at, row && [...row[1]!.matchAll(/`(\w+)`/g)].map((m) => m[1]).sort().join() !== Object.keys(details ?? {}).sort().join() && "has other details than README.md 3.1");
    report.test(at, row && /^no\b/.test(row[2]!) === Boolean(offer) && "README.md 3.1 disagrees about the offer");
    report.test(at, offer && (!Array.isArray(offer.run) || !offer.effect || offer.isLauncher !== (offer.run[0] === "keraia" && offer.run[1] === "serve")) && "has an incomplete offer");
  }

  // Section 4.5 and the recorded capabilities name the same characters.
  const paragraph = readme!.match(/^\*\*What is replaced\*\*.*$/m)?.[0].split("`Capabilities.text.statusGlyphs`")[0] ?? "";
  const listed = [...paragraph.matchAll(/(U\+[0-9A-F]+)(?: to (U\+[0-9A-F]+))?/g)].map(([, from, to]) => (to ? `${from}..${to}` : from!));
  const { replaced } = route("GET", "/v1/capabilities")!.op.responses["200"].content["application/json"].examples.capabilities.value.text;
  const expand = (list: string[]): string[] =>
    list.flatMap((range) => {
      const [from, to = from] = range.split("..").map((point) => Number.parseInt(point.slice(2), 16)) as [number, number?];
      return Array.from({ length: to - from + 1 }, (_, i) => `U+${(from + i).toString(16).toUpperCase().padStart(4, "0")}`);
    });
  const [here, there] = [new Set(expand(listed)), new Set(expand(replaced))];
  const differ = [...here].filter((point) => !there.has(point)).concat([...there].filter((point) => !here.has(point)));
  report.test("README.md 4.5: replaced characters", differ.length > 0 && `differ from the recorded capabilities in ${differ.slice(0, 5).join(", ")}`);

  // Events that commands announce exist.
  for (const { op } of routes) for (const list of Object.values<any>(op["x-keraia-events"] ?? {})) for (const type of list) report.test(op.operationId, !(EVENT_TYPES as string[]).includes(type) && `announces ${type}`);
  // An answer with verdicts is announced wherever its schema says so.
  for (const { op } of routes) {
    const exposes = JSON.stringify(op.responses).match(/#\/components\/schemas\/\w+/g)?.some((name) => schemas[name.split("/").pop()!]?.["x-keraia-exposes"]);
    report.test(op.operationId, exposes && !op["x-keraia-exposes"] && op["x-keraia-acts-as"] === "none" && "can carry verdicts and is not marked with x-keraia-exposes");
  }
}
