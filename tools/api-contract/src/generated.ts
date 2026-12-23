// SPDX-License-Identifier: AGPL-3.0-only

// Everything in docs/api that comes from the simulated session or repeats the contract in another form:
//   - the fixture files examples/*.jsonl, except launcher.jsonl,
//   - fields.md,
//   - `examples.<name>.value` in openapi.yaml, where <name> is the name of an exchange,
//   - blocks in the Markdown files between `<!-- generated: … -->` and `<!-- end of generated -->`.
// All other text belongs to whoever edits the documents and is returned unchanged.

import YAML from "yaml";
import { api, operationIds, readDoc, routes, viewSchema, viewTypes } from "./contract.ts";
import { fieldsFile } from "./fields.ts";
import { exchanges, faults, oneOfEach, published, sessionExchanges, setOps, states, timeline } from "./session.ts";

setOps(operationIds);

const exchange = (name: string): any => {
  const found = exchanges.find((x) => x.name === name);
  if (!found) throw new Error(`no exchange is called ${name}`);
  return found;
};

// ---- fixture files

const jsonLines = (items: any[]): string => items.map((item) => `${JSON.stringify(item)}\n`).join("");
const start: number = exchanges[0].at;
/** What happened to the recorded connection right before a frame. */
const before: Record<number, string> = { [faults.cut + 1]: "cut", [faults.behind + 1]: "behind", [faults.caughtUp + 1]: "caught_up" };
const FRAME_KINDS = ["hello", "caught_up", "behind", "session", "job", "status", "delta", "progress", "heartbeat", "bye"];
const oneFrame = (event: string): any => timeline.find(({ frame }) => frame.event === event).frame;
const recorded = ({ n, name, at, connection, request, response }: any, timed: boolean) => ({ n, name, ...(timed && { atMs: at - start }), ...(connection && { connection }), request, response });

export const fixtures: Record<string, string> = {
  "examples/session.http.jsonl": jsonLines(exchanges.slice(0, sessionExchanges).map((x) => recorded(x, true))),
  "examples/more.http.jsonl": jsonLines(exchanges.slice(sessionExchanges).map((x) => recorded(x, false))),
  "examples/session.sse.jsonl": jsonLines(published.map(({ n, by, after, at, frame }) => ({ n, ...(by && { by }), ...(after && { after }), atMs: at - start, ...(before[n] && { before: before[n] }), frame }))),
  "examples/session.state.jsonl": jsonLines(states),
  "examples/events.sse.jsonl": jsonLines([...oneOfEach(), ...FRAME_KINDS.map(oneFrame)].map((frame: any) => ({ frame }))),
};

// ---- examples in openapi.yaml

const isCollection = (value: any): boolean => value !== null && typeof value === "object" && Object.keys(value).length > 0;
const YAML_OPTIONS = { compat: "yaml-1.1", aliasDuplicateObjects: false, lineWidth: 0, flowCollectionPadding: false, singleQuote: true };
const scalar = (value: unknown): string => {
  const plain = YAML.stringify(value, YAML_OPTIONS).trimEnd();
  // Quoted where YAML would allow a plain colon, because not every parser agrees about it.
  return typeof value === "string" && /[:?#\n]/.test(value) && !/^['"]/.test(plain) ? `'${value.replaceAll("'", "''")}'` : plain;
};
const text = (value: unknown): string => (typeof value === "string" && value.includes("\n") ? JSON.stringify(value) : scalar(value));
const flow = (value: any): string => {
  if (Array.isArray(value)) return `[${value.map(flow).join(", ")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).map(([key, item]) => `${text(key)}: ${flow(item)}`).join(", ")}}`;
  const plain = text(value);
  return typeof value === "string" && /[,[\]{}]/.test(value) && !/^['"]/.test(plain) ? `'${value.replaceAll("'", "''")}'` : plain;
};
/** What follows `key:` or `-` at an indentation: short collections on one line, long ones as a block. */
function block(value: any, indent: number, inList = false): string {
  const line = flow(value);
  if (!isCollection(value) || line.length <= 130 - indent) return inList ? line : ` ${line}`;
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) return `${inList ? "" : `\n${pad}`}${value.map((item) => `- ${block(item, indent + 2, true)}`).join(`\n${pad}`)}`;
  const entries = Object.entries(value).map(([key, item]) => `${text(key)}:${block(item, indent + 2)}`);
  return `${inList ? "" : `\n${pad}`}${entries.join(`\n${pad}`)}`;
}

/** Replaces the values of all named examples and nothing else. */
export function withExamples(source: string): string {
  const doc = YAML.parseDocument(source);
  const edits: { from: number; to: number; text: string }[] = [];
  const visit = (media: any, part: "request" | "response") => {
    for (const pair of media?.get?.("examples")?.items ?? []) {
      const value = pair.value.items.find((item: any) => item.key.value === "value");
      const from = value.key.range[0];
      const column = from - (source.lastIndexOf("\n", from) + 1);
      const to = from + source.slice(from, value.value.range[1]).trimEnd().length;
      const body = exchange(pair.key.value)[part].body;
      const inline = media.flow || pair.value.flow;
      edits.push({ from, to, text: `value:${inline ? ` ${flow(body)}` : block(body, column + 2)}` });
    }
  };
  for (const { path, method, op } of routes) {
    visit(doc.getIn(["paths", path, method, "requestBody", "content", "application/json"], true), "request");
    for (const status of Object.keys(op.responses)) visit(doc.getIn(["paths", path, method, "responses", status, "content", "application/json"], true), "response");
  }
  for (const name of Object.keys(api.components.responses)) visit(doc.getIn(["components", "responses", name, "content", "application/json"], true), "response");
  return edits.sort((a, b) => b.from - a.from).reduce((out, edit) => out.slice(0, edit.from) + edit.text + out.slice(edit.to), source);
}

// ---- blocks in Markdown

function pretty(value: any, indent = ""): string {
  const flat = (x: any): string =>
    x === null || typeof x !== "object" ? JSON.stringify(x) : Array.isArray(x) ? `[${x.map(flat).join(", ")}]` : `{${Object.entries(x).map(([k, y]) => `${JSON.stringify(k)}: ${flat(y)}`).join(", ")}}`;
  const line = flat(value);
  if (!isCollection(value) || line.length + indent.length <= 110) return line;
  const inner = `${indent}  `;
  const [open, shut] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  const items = Array.isArray(value) ? value.map((x) => pretty(x, inner)) : Object.entries(value).map(([k, x]) => `${JSON.stringify(k)}: ${pretty(x, inner)}`);
  return `${open}\n${items.map((item) => inner + item).join(",\n")}\n${indent}${shut}`;
}

/** Only the named fields, `a.b` for a field inside another. */
function pick(value: any, paths: string[]): any {
  const out: any = {};
  for (const path of paths) {
    const keys = path.split(".");
    let from = value;
    let to = out;
    keys.forEach((key, i) => {
      if (from?.[key] === undefined) throw new Error(`no field ${path}`);
      to = i === keys.length - 1 ? (to[key] = from[key]) : (to[key] ??= {});
      from = from[key];
    });
  }
  return out;
}

const fence = (language: string, content: string): string => `\`\`\`${language}\n${content.trimEnd()}\n\`\`\``;
const headersOf = (headers: any, names: string[]): string => names.filter((name) => headers[name]).map((name) => `${name}: ${headers[name]}\n`).join("");
const code = (names: Iterable<string>): string => [...names].map((name) => `\`${name}\``).join(", ");

const wire = ({ event, id, data }: any): string => `event: ${event}\n${id ? `id: ${id}\n` : ""}data: ${JSON.stringify(data)}\n`;
const framesOf = (connection: number): any[] => timeline.filter((t) => t.connection === connection).map((t) => t.frame);
function frame(selector: string): any {
  const [connection, name] = selector.split(":") as [string, string];
  const frames = framesOf(Number(connection)).filter((f) => f.event === name || f.data.type === name);
  // The most telling one: a verdict that takes a second claim with it.
  const found = frames.find((f) => f.data.affected?.claims.length === 2 && f.data.data.verdict === "fail") ?? frames[0];
  if (!found) throw new Error(`no frame ${selector}`);
  return found;
}

function resumed(): string {
  const last = framesOf(1).filter((f) => f.event === "ledger").at(-1);
  const { request } = exchange("streamResumed");
  if (request.path.split("after=")[1] !== last.id) throw new Error("the second connection does not continue the first");
  const frames = framesOf(2);
  const end = frames.findIndex((f) => f.event === "caught_up");
  const missed = frames.slice(1, end);
  const shown = [frames[0], missed[0], missed[1]].map(wire).join("\n");
  const rest = [missed.at(-1), ...frames.slice(end, end + 3)].map(wire).join("\n");
  return `${fence("http", `GET ${request.path}`)}\n\n${fence("text", `${shown}\n: … ${missed.length - 3} more ledger frames …\n\n${rest}`)}`;
}

const GROUPS: [string, RegExp][] = [
  ["Project and document", /^(project|config|policy|glossary|document|plan)\./],
  ["Session and conversation", /^(session|context|input|model|assistant|escalation)\./],
  ["Tools and workspace", /^(tool|exec|workspace)\./],
  ["Sources", /^(search|source|snapshot|fragments|handle|bibkey)\./],
  ["Claims and checks", /^(claim|check|probe|audit)\./],
  ["Review and release", /^(queue|human|release|bundle)\./],
  ["Service", /^ledger\./],
];
function eventTable(): string {
  const left = new Set(viewTypes);
  const row = (type: string): string => {
    left.delete(type);
    const { description, properties = {}, required = [], "x-keraia-omits": omits = [], "x-keraia-adds": adds = [] } = viewSchema(type);
    const field = (name: string): string => {
      const { enum: values, $ref } = properties[name];
      const type = $ref?.endsWith("/WorkText") ? " (WorkText)" : "";
      return `\`${name}${required.includes(name) ? "" : "?"}\`${values && values.length <= 8 ? ` (${values.join(", ")})` : type}`;
    };
    const changes = [omits.filter((name: string) => !adds.includes(name)).join(", "), adds.length ? `*${adds.join(", ")}*` : ""].filter(Boolean).join("; ");
    return `| \`${type}\` | ${description} | ${Object.keys(properties).map(field).join(", ")} | ${changes} |`;
  };
  const tables = GROUPS.map(([title, pattern]) => `### ${title}\n\n| Type | Meaning | Fields (\`?\` optional) | Left out; *added or replaced* |\n|---|---|---|---|\n${viewTypes.filter((t) => pattern.test(t)).map(row).join("\n")}`);
  if (left.size) throw new Error(`event types without a group: ${[...left].join(", ")}`);
  return tables.join("\n\n");
}

function operationTable(): string {
  return api.tags
    .map(({ name }: any) => {
      const rows = routes.filter(({ op }) => op.tags[0] === name).map(({ op, method, path }) => {
        const human = op["x-keraia-approval"] ? "**yes**" : op["x-keraia-acts-as"] === "human" ? "yes" : "";
        const { always = [], maybe = [], job = [] } = op["x-keraia-events"] ?? {};
        const events = [code(always), maybe.length ? `(${code(maybe)})` : "", job.length ? `→ ${code(job)}` : ""].filter(Boolean).join(" ") || (method === "get" ? "" : "none");
        return `| \`${op.operationId}\` | \`${method.toUpperCase()} ${path}\` | ${op["x-keraia-phase"]} | ${op.summary} | ${human} | ${events} |`;
      });
      return `**${name}**\n\n| Operation | | Phase | What it does | Acts as human | Ledger events |\n|---|---|---|---|---|---|\n${rows.join("\n")}`;
    })
    .join("\n\n");
}

const marked = (annotation: string): string => `${code(routes.filter(({ op }) => op[annotation]).map(({ op }) => op.operationId))}.`;
const story = (): string =>
  `| n | Request | Answer |\n|---|---|---|\n${exchanges.slice(0, sessionExchanges).map(({ n, request, response }) => {
    const path = request.path.split("?")[0].replace(/\/[0-9A-Z]{26}/g, "/…");
    const error = response.body?.error?.code;
    return `| ${n} | \`${request.method} ${path}\` | ${response.status}${error ? ` \`${error}\`` : ""} |`;
  }).join("\n")}`;

const FIXTURE_FILES = [
  ["session.http.jsonl", "One request with its response, in order"],
  ["session.sse.jsonl", "One frame that the server published, in order"],
  ["session.state.jsonl", "A change of the answer to one query"],
  ["more.http.jsonl", "One request with its response, for operations and errors the session does not touch"],
  ["events.sse.jsonl", "One `ledger` frame for each event type, then one of each other kind"],
];

const BLOCKS: Record<string, (argument: string) => string> = {
  exchange(argument) {
    const [name, fields] = argument.split("|").map((x) => x.trim()) as [string, string?];
    const { request, response } = exchange(name);
    const body = request.body === undefined ? "" : `\n${pretty(request.body)}\n`;
    const answer = fields ? pick(response.body, fields.split(",").map((x) => x.trim())) : response.body;
    return fence("http", `${request.method} ${request.path}\n${headersOf(request.headers, ["Idempotency-Key", "X-Keraia-Seen"])}${body}\nHTTP/1.1 ${response.status}\n${headersOf(response.headers, ["Idempotency-Replayed"])}\n${pretty(answer)}`);
  },
  "request body": (name) => fence("json", pretty(exchange(name).request.body)),
  "response body": (name) => fence("json", pretty(exchange(name).response.body)),
  "stream request": (name) => fence("http", `GET ${exchange(name).request.path} HTTP/1.1\nHost: localhost\nX-Keraia-Client: example-tui/0.1.0\nAccept: text/event-stream`),
  frames: (selectors) => fence("text", selectors.split(",").map((s) => wire(frame(s.trim()))).join("\n")),
  "resumed connection": resumed,
  operations: operationTable,
  events: eventTable,
  "answers with verdicts": () => marked("x-keraia-exposes"),
  "reserved operations": () => marked("x-keraia-reserved"),
  "story of the session": story,
  "fixture files": () =>
    `| File | One line is | Lines |\n|---|---|---|\n${FIXTURE_FILES.map(([name, line]) => `| \`${name}\` | ${line} | ${fixtures[`examples/${name}`]!.split("\n").length - 1} |`).join("\n")}`,
};

/** Fills every marked block and nothing else. */
export function withBlocks(source: string): string {
  let blocks = 0;
  const filled = source.replace(/<!-- generated: ([^>]+?) -->\n[\s\S]*?<!-- end of generated -->/g, (_whole, spec: string) => {
    blocks++;
    const kind = Object.keys(BLOCKS).find((name) => spec === name || spec.startsWith(`${name} `));
    if (!kind) throw new Error(`unknown block: ${spec}`);
    return `<!-- generated: ${spec} -->\n${BLOCKS[kind]!(spec.slice(kind.length).trim())}\n<!-- end of generated -->`;
  });
  if (blocks !== (source.match(/<!-- generated:/g) ?? []).length) throw new Error("a generated block is not closed");
  return filled;
}

/** Content every file with generated parts should have now. */
export const generatedFiles = (): [name: string, content: string][] => [
  ["openapi.yaml", withExamples(readDoc("openapi.yaml"))],
  ...["README.md", "events.md", "tui-guide.md", "server.md", "examples/README.md"].map((name): [string, string] => [name, withBlocks(readDoc(name))]),
  ["fields.md", fieldsFile()],
  ...Object.entries(fixtures),
];
