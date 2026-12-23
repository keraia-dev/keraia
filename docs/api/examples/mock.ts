// SPDX-License-Identifier: Apache-2.0

// A stand-in for the Keraia server. It plays the recorded session of this folder over a Unix socket. It has no
// dependencies and runs with `bun mock.ts …` or `node mock.ts …` (Node 24). README.md in this folder explains its use.
//
// It is not a server: it knows one story. Queries are answered as of the present position in that story, streams are
// served from `after`, approvals are compared with the present state. A command the story does not contain is refused
// with 501 and a sentence that says what the story waits for.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { NEVER_SET, type Refused, SERVICES, STORY, type Setup, approve, ask, describe, list, preview, settingsOf } from "./settings.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const lines = (name: string): any[] => readFileSync(join(HERE, name), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const seqOf = (cursor: string): number => Number(cursor.split(".")[0]);
const ulid = (): string => {
  const digits = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let time = "";
  for (let ms = Date.now(), i = 0; i < 10; i++, ms = Math.floor(ms / 32)) time = digits[ms % 32] + time;
  return time + [...randomBytes(16)].map((byte) => digits[byte % 32]).join("");
};

const exchanges = lines("session.http.jsonl");
const more = lines("more.http.jsonl");
const frames = lines("session.sse.jsonl");
const states = lines("session.state.jsonl");
const recorded = (name: string): any => structuredClone(exchanges.find((x) => x.name === name).response.body);
/** The commands of the story, in order. Refused ones are not part of it: the mock refuses by itself. */
const steps = exchanges.filter((x) => x.request.method !== "GET" && x.response.status < 400);
const byStep = (frame: any): number => frame.by ?? frame.after ?? 0;
const SETUP = frames.filter((f) => byStep(f) === 0).length;
const APPROVALS = new Set(["sign", "accept_unverified", "override"]);

interface Answer { status: number; body?: any; bytes?: Buffer; headers?: Record<string, string>; lost?: boolean }
const refuse = (status: number, code: string, message: string, extra: any = {}): Answer => ({ status, body: { error: { code, message, applied: "no", requestId: ulid(), ...extra } } });
const NOT_BY_THIS_ATTEMPT = { applied: "not_by_this_attempt" };

export const FAULTS = {
  drop: "leaves out the next ledger frame once",
  cut: "ends all streams without `bye`",
  behind: "lets all streams fall behind for the next five ledger events",
  silence: "sends nothing more on the open streams, not even heartbeats",
  lose: "carries out the next command and never answers it",
  fail: "answers the next command with `outcome_unknown` and turns read-only; after `restart` the command proves to be recorded",
  forget: "like `fail`, but after `restart` the command proves not to be recorded",
  busy: "refuses the next two commands with `overloaded`",
  restart: "sends `bye` with `restarting` and starts anew as another instance",
  update: "like `restart`, with another projection version",
  restore: "goes back to the beginning, so that present cursors are of another history",
  edit: "lets somebody edit keraia.toml by hand: a new entry `spare`, and another revision",
  stop: "sends `bye` with `stopping` and ends",
} as const;
export type Fault = keyof typeof FAULTS;

export interface Options {
  /** Folder of the project. It needs a keraia.toml, which may be empty. */
  root: string;
  /** 1 plays at most 300 ms between two frames, 10 ten times as fast. */
  speed?: number;
  /** Without the lost connection and the lag that belong to the story. */
  smooth?: boolean;
  /** How long the mock says `starting`, in milliseconds. */
  startMs?: number;
  /** No role has a model yet. Sessions are refused until the generator has one; the story then goes on with its own models. */
  firstRun?: boolean;
  /** Pause between two heartbeats, in milliseconds. `hello` announces it. */
  heartbeatMs?: number;
  log?: (line: string) => void;
}

class Stream {
  readonly #response: ServerResponse;
  readonly #mock: Mock;
  mode: "live" | "behind" | "silent" = "live";
  dropNext = false;

  constructor(mock: Mock, response: ServerResponse, after: number) {
    this.#mock = mock;
    this.#response = response;
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    const { project } = recorded("health");
    this.#write({ event: "hello", data: { api: "1.0", projection: mock.projection, project: project.project, instance: mock.instance, head: mock.cursor, heartbeatMs: mock.heartbeatMs } });
    for (const { frame } of frames.slice(0, mock.position)) if (frame.event === "ledger" && frame.data.seq > after) this.#history(frame);
    this.catchUp();
  }
  #write({ event, id, data }: any): void {
    this.#response.write(`event: ${event}\n${id ? `id: ${id}\n` : ""}data: ${JSON.stringify(data)}\n\n`);
  }
  #history({ data: { affected: _, ...data }, ...frame }: any): void {
    this.#write({ ...frame, data });
  }
  deliver(frame: any): void {
    if (this.mode === "silent") return;
    if (frame.event === "ledger" && this.dropNext) this.dropNext = false;
    else if (this.mode === "live") this.#write(frame);
    else if (frame.event === "ledger") this.#history(frame);
  }
  fallBehind(): void {
    if (this.mode !== "live") return;
    this.#write({ event: "behind", data: { head: this.#mock.cursor } });
    this.mode = "behind";
  }
  /** Everything was sent. The present state follows, so that a client has nothing to remember. */
  catchUp(): void {
    if (this.mode === "silent") return;
    this.mode = "live";
    this.#write({ event: "caught_up", data: { head: this.#mock.cursor } });
    for (const frame of this.#mock.present()) this.#write(frame);
  }
  heartbeat(): void {
    if (this.mode !== "silent") this.#write({ event: "heartbeat", data: { head: this.#mock.cursor, at: new Date().toISOString() } });
  }
  end(reason?: "stopping" | "restarting"): void {
    if (reason && this.mode !== "silent") this.#write({ event: "bye", data: { reason } });
    this.#response.end();
  }
}

export class Mock {
  readonly root: string;
  instance = ulid();
  projection: string = recorded("health").projection;
  /** Number of frames published so far. */
  position = 0;
  /** `n` of the last command of the story that was carried out. */
  step = 0;
  readonly warnings: string[] = [];
  readonly heartbeatMs: number;
  readonly #options: Options;
  readonly #streams = new Set<Stream>();
  readonly #answers = new Map<string, { request: any; exchange: any }>();
  readonly #closedKeys = new Set<string>();
  readonly #state = new Map<string, any>();
  readonly #services = structuredClone(SERVICES);
  /** The models in use, and those in keraia.toml. The file on the disk is never read or written. */
  #setup: Setup;
  #file: Setup;
  /** Whether the recorded import went out with its consent. Then the list of sources has the file. */
  #imported = false;
  #applied = 0;
  #failed: { key: string; request: any; exchange: any; written: boolean } | undefined;
  #next = { lose: false, fail: false, forget: false, busy: 0, behind: 0 };
  #server: Server | undefined;
  #socket = "";
  #startedAt = 0;
  #timer: NodeJS.Timeout | undefined;
  #beat: NodeJS.Timeout | undefined;

  constructor(options: Options) {
    this.#options = options;
    this.heartbeatMs = options.heartbeatMs ?? 15_000;
    this.root = realpathSync(options.root);
    this.#setup = this.#file = options.firstRun ? NEVER_SET : STORY;
    this.#moveTo(SETUP);
  }

  // ---- life

  async listen(): Promise<void> {
    const folder = join(this.root, ".keraia", "run");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    this.#socket = join(folder, "server.sock");
    // `curl` and Python cannot reach a longer path.
    if (Buffer.byteLength(this.#socket) > 103) this.#socket = join(mkdtempSync(join(tmpdir(), "keraia-")), "server.sock");
    rmSync(this.#socket, { force: true });
    this.#startedAt = Date.now();
    const server = createServer((request, response) => void this.#handle(request, response));
    this.#server = server;
    await new Promise<void>((done, failed) => server.once("error", failed).listen(this.#socket, done));
    chmodSync(this.#socket, 0o600);
    writeFileSync(join(folder, "server.json"), JSON.stringify({ pid: process.pid, instance: this.instance, endpoints: [{ transport: "unix", path: this.#socket }] }), { mode: 0o600 });
    this.#beat = setInterval(() => this.#streams.forEach((stream) => stream.heartbeat()), this.heartbeatMs);
    this.#goOn();
  }
  async close(reason?: "stopping" | "restarting"): Promise<void> {
    clearTimeout(this.#timer);
    clearInterval(this.#beat);
    for (const stream of this.#streams) stream.end(reason);
    this.#streams.clear();
    rmSync(join(this.root, ".keraia", "run", "server.json"), { force: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const server = this.#server;
    this.#server = undefined;
    server?.closeAllConnections();
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
    rmSync(this.#socket, { force: true });
  }
  async #restart(): Promise<void> {
    await this.close("restarting");
    this.instance = ulid();
    this.#closedKeys.clear();
    if (this.#failed) {
      const { key, request, exchange, written } = this.#failed;
      this.#failed = undefined;
      if (written) this.#record(key, request, exchange);
    }
    await this.listen();
  }
  async fault(name: Fault): Promise<void> {
    if (name === "drop") for (const stream of this.#streams) stream.dropNext = true;
    if (name === "silence") for (const stream of this.#streams) stream.mode = "silent";
    if (name === "cut") this.#cut();
    if (name === "behind") {
      this.#next.behind = 5;
      for (const stream of this.#streams) stream.fallBehind();
    }
    if (name === "lose" || name === "fail" || name === "forget") this.#next[name] = true;
    if (name === "busy") this.#next.busy = 2;
    if (name === "update") this.projection += "+updated";
    if (name === "restart" || name === "update") await this.#restart();
    if (name === "restore") {
      this.#answers.clear();
      this.#imported = false;
      this.step = 0;
      this.#moveTo(SETUP);
      this.#cut();
    }
    if (name === "edit") this.#file = { ...this.#file, entries: { ...this.#file.entries, spare: { service: "openrouter", provider: "openai-chat", model: "example/beta-large" } } };
    if (name === "stop") await this.close("stopping");
  }
  #cut(): void {
    for (const stream of this.#streams) stream.end();
    this.#streams.clear();
  }

  // ---- the story

  /** Position of the last recorded event. */
  get cursor(): string {
    return frames.slice(0, this.position).findLast(({ frame }) => frame.event === "ledger").frame.id;
  }
  /** State frames as of now. */
  present(): any[] {
    const status = this.#failed ? { ...recorded("health").status, state: "read_only", reason: "write_failed" } : recorded("health").status;
    const session = frames.slice(0, this.position).findLast(({ frame }) => frame.event === "session")?.frame;
    const jobs = (this.#state.get("/v1/jobs")?.items ?? []).filter((job: any) => ["queued", "running"].includes(job.state));
    return [{ event: "status", data: status }, ...(session ? [session] : []), ...jobs.map((data: any) => ({ event: "job", data }))];
  }
  /** Applies the changes of state up to a position. */
  #moveTo(position: number): void {
    if (position < this.position || this.position === 0) {
      this.#state.clear();
      this.#applied = 0;
    }
    this.position = position;
    for (; this.#applied < states.length && states[this.#applied].from <= position; this.#applied++) {
      const { path, set, drop = [], put, cursor, etag } = states[this.#applied];
      const state = this.#state.get(path) ?? { $cursor: cursor, $etag: etag };
      if (put) state.entries = [...(state.entries ?? []).filter((old: any) => !put.some((item: any) => item.seq === old.seq)), ...structuredClone(put)].sort((a, b) => b.seq - a.seq);
      else Object.assign(state, structuredClone(set));
      for (const field of drop) delete state[field];
      state.$changed = this.#applied;
      this.#state.set(path, state);
    }
  }
  #publish(): void {
    const { before, frame } = frames[this.position];
    if (!this.#options.smooth && before === "cut" && this.#streams.size > 0) this.#cut();
    if (!this.#options.smooth && before === "behind") for (const stream of this.#streams) stream.fallBehind();
    if (!this.#options.smooth && before === "caught_up") for (const stream of this.#streams) if (stream.mode === "behind") stream.catchUp();
    this.#moveTo(this.position + 1);
    for (const stream of this.#streams) stream.deliver(frame);
    if (this.#next.behind > 0 && frame.event === "ledger" && --this.#next.behind === 0) for (const stream of this.#streams) if (stream.mode === "behind") stream.catchUp();
  }
  /** The agent and the jobs work until the story needs the person again. */
  #goOn(): void {
    clearTimeout(this.#timer);
    const next = frames[this.position];
    if (!next || byStep(next) !== this.step || !this.#server) return;
    const pause = Math.min(next.atMs - frames[this.position - 1].atMs, 300) / (this.#options.speed ?? 1);
    this.#timer = setTimeout(() => {
      this.#publish();
      this.#goOn();
    }, pause);
  }
  /** Finishes work that is still going on, then writes the events of a command. */
  #record(key: string, request: any, exchange: any): void {
    this.#answers.set(key, { request, exchange });
    while (frames[this.position] && byStep(frames[this.position]) < exchange.n) this.#publish();
    while (frames[this.position]?.by === exchange.n) this.#publish();
    this.step = exchange.n;
    if (this.#server) this.#goOn();
  }

  // ---- requests

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const url = new URL(request.url ?? "/", "http://localhost");
    const method = request.method ?? "GET";
    const header = (name: string): string | undefined => request.headers[name] as string | undefined;
    let answer: Answer | undefined = this.#admit(header, url.pathname);
    if (!answer && url.pathname === "/v1/events") {
      const after = header("last-event-id") ?? url.searchParams.get("after") ?? "";
      answer = this.#checkCursor(after);
      if (!answer) {
        const stream = new Stream(this, response, after === "start" ? -1 : seqOf(after));
        this.#streams.add(stream);
        response.on("close", () => this.#streams.delete(stream));
        this.#options.log?.(`stream from ${after}`);
        return;
      }
    }
    answer ??= method === "GET" ? this.#query(url, header) : this.#command(method, url.pathname, header, Buffer.concat(chunks).toString());
    this.#options.log?.(`${method} ${url.pathname}${url.search} → ${answer.lost ? "no answer" : answer.status}${answer.body?.error ? ` ${answer.body.error.code}: ${answer.body.error.message}` : ""}`);
    if (answer.lost) return void response.destroy();
    if (method === "GET" && answer.body?.error) answer.body.error.applied = "no";
    response.writeHead(answer.status, { ...(answer.body !== undefined && { "Content-Type": "application/json" }), ...answer.headers });
    response.end(answer.bytes ?? (answer.body === undefined ? undefined : JSON.stringify(answer.body)));
  }
  /** What every request has to pass before anything is looked up. */
  #admit(header: (name: string) => string | undefined, path: string): Answer | undefined {
    if (header("host") !== "localhost") return refuse(421, "bad_host", "On the socket, Host is localhost.", NOT_BY_THIS_ATTEMPT);
    if (header("origin")) return refuse(403, "origin_refused", "Requests from web pages are refused.", NOT_BY_THIS_ATTEMPT);
    if (!header("x-keraia-client")) return refuse(403, "client_header_required", "The header X-Keraia-Client is missing.", NOT_BY_THIS_ATTEMPT);
    if (path !== "/v1/health" && this.#starting()) return refuse(503, "starting", "The server is checking the ledger.", { ...NOT_BY_THIS_ATTEMPT, retryAfterMs: 100 });
    return undefined;
  }
  #starting(): boolean {
    return Date.now() - this.#startedAt < (this.#options.startMs ?? 0);
  }
  #checkCursor(cursor: string): Answer | undefined {
    if (cursor === "start") return undefined;
    if (!/^\d+\.[0-9a-f]{16}$/.test(cursor)) return refuse(400, "invalid_cursor", "A cursor is needed, such as 12.0123456789abcdef.");
    if (frames.slice(0, this.position).some(({ frame }) => frame.id === cursor)) return undefined;
    return refuse(409, "history_diverged", "This ledger does not have the event at that position.", { details: { head: this.cursor } });
  }

  #query(url: URL, header: (name: string) => string | undefined): Answer {
    const path = url.pathname;
    const ok = (body: any, headers = {}): Answer => ({ status: 200, body, headers });
    if (path === "/v1/health") {
      const body = recorded("health");
      const status = this.#starting() ? { ...body.status, state: "starting", progress: { done: 1, total: 3 } } : this.present()[0].data;
      return ok({ ...body, instance: this.instance, projection: this.projection, pid: process.pid, status, project: { ...body.project, root: this.root }, ledger: { ...body.ledger, events: seqOf(this.cursor) + 1 } });
    }
    if (path === "/v1/capabilities") return ok(recorded("capabilities"));
    if (path.startsWith("/v1/commands/")) return ok(this.#outcome(path.slice("/v1/commands/".length)));
    if (path === "/v1/settings") return ok(settingsOf(this.#services, this.#setup, this.cursor, this.#file));
    if (path === "/v1/settings/services") return ok(list(this.#services, this.#setup));
    const state = this.#state.get(path);
    if (state) {
      const { $cursor, $etag, $changed, ...fields } = state;
      if (path === "/v1/project") fields.roles = this.#bindings();
      const isLonger = path === "/v1/sources" && this.#imported && !url.searchParams.has("document");
      if (isLonger) {
        const file = more.find((x) => x.name === "sourceImported").response.body;
        fields.items = [...fields.items, Object.fromEntries(Object.entries(file).filter(([key]) => !["cursor", "aliases", "url", "host", "snapshots", "checks"].includes(key)))];
        fields.total++;
      }
      const tag = `W/"${this.projection}.${$changed}${isLonger ? "+1" : ""}"`;
      if ($etag && header("if-none-match") === tag) return { status: 304, headers: { ETag: tag } };
      return ok({ ...this.#filtered(path, fields, url.searchParams), ...(($cursor || fields.entries) && { cursor: this.cursor }) }, $etag ? { ETag: tag } : {});
    }
    if (path === "/v1/claims") return ok(this.#claims(url.searchParams));
    if (path.startsWith("/v1/blobs/")) {
      const file = more.find((x) => x.response.bodyBase64 !== undefined && decodeURIComponent(x.request.path) === decodeURIComponent(path));
      if (!file) return refuse(404, "blob_missing", "The recorded session names these bytes but does not have them.");
      return { status: 200, headers: file.response.headers, bytes: Buffer.from(file.response.bodyBase64, "base64") };
    }
    const example = more.find((x) => x.request.method === "GET" && x.request.path === path + url.search && x.response.status === 200);
    return example ? ok(example.response.body) : refuse(404, "not_found", "Not at this point of the recorded session.");
  }
  /** The parameters a client of the guide uses. Others change nothing. */
  #filtered(path: string, fields: any, parameters: URLSearchParams): any {
    if (fields.entries) {
      const limit = Number(parameters.get("limit") ?? 100);
      const older = fields.entries.filter((item: any) => !parameters.has("page") || item.seq < Number(parameters.get("page")));
      const items = older.slice(0, limit);
      return { items, nextPage: older.length > limit ? String(items.at(-1).seq) : null };
    }
    if (path === "/v1/queue" && parameters.has("kind")) {
      const items = fields.items.filter((item: any) => item.kind === parameters.get("kind"));
      return { ...fields, items, total: items.length, counts: items.length ? [{ kind: parameters.get("kind"), count: items.length }] : [] };
    }
    if (path.startsWith("/v1/fragments/") && !Number(parameters.get("context") ?? 0)) return { ...fields, before: [], after: [] };
    return fields;
  }
  #claims(parameters: URLSearchParams): any {
    const summary = Object.keys(more.find((x) => x.name === "claims").response.body.items[0]).concat("reason", "missing");
    const items = [...this.#state]
      .filter(([path, claim]) => path.startsWith("/v1/claims/") && (!parameters.has("label") || claim.label === parameters.get("label")))
      .map(([, claim]) => Object.fromEntries(summary.filter((key) => key in claim).map((key) => [key, claim[key]])));
    return { items, nextPage: null, total: items.length, cursor: this.cursor };
  }
  #outcome(key: string): any {
    if (this.#failed?.key === key) return { state: "unknown" };
    const known = this.#answers.get(key);
    if (known) return { state: "recorded", cursor: known.exchange.response.body.cursor, at: known.exchange.at ?? frames.findLast((f) => f.by === known.exchange.n)?.frame.data.ts };
    this.#closedKeys.add(key);
    return { state: "not_recorded" };
  }

  #command(method: string, path: string, header: (name: string) => string | undefined, text: string): Answer {
    if (this.#next.busy > 0) {
      this.#next.busy--;
      return refuse(503, "overloaded", "Too many requests are waiting. This attempt was not started.", { ...NOT_BY_THIS_ATTEMPT, retryAfterMs: 200 });
    }
    const key = header("idempotency-key") ?? "";
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) return refuse(400, "idempotency_key_invalid", "The header Idempotency-Key is missing or malformed.");
    if (header("content-type")?.split(";")[0] !== "application/json") return refuse(415, "unsupported_media_type", "The body must be application/json.");
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      return refuse(400, "invalid_request", "The body is not JSON.");
    }
    const request = { method, path, body };
    if (this.#failed?.key === key) return refuse(503, "outcome_unknown", "Writing to the ledger failed. The command may have been recorded.", { applied: "unknown" });
    const known = this.#answers.get(key);
    if (known && isDeepStrictEqual(known.request, request)) return this.#reply(known.exchange, { "Idempotency-Replayed": "true" });
    if (known || this.#closedKeys.has(key)) return refuse(422, "idempotency_key_reused", "This key belongs to another request, or was already called not recorded.", NOT_BY_THIS_ATTEMPT);
    if (this.#failed) return refuse(503, "read_only", "The ledger cannot be written until the server is restarted. This attempt was not recorded.", NOT_BY_THIS_ATTEMPT);
    const seen = header("x-keraia-seen") ?? "";
    const stale = seen === "start" ? refuse(400, "invalid_cursor", "X-Keraia-Seen needs a position.") : this.#checkCursor(seen);
    if (stale) return stale;

    if (path.startsWith("/v1/settings/")) return this.#settings(path, key, request);
    if (path === "/v1/sessions" && this.#bindings().generator.method === "none") return refuse(422, "not_configured", "No model writes yet.", { details: { setting: "roles.generator" } });

    const agreed = more.find((x) => x.name === "importAgreed");
    if (path === "/v1/library/import" && body.consent !== undefined && body.consent !== agreed.request.body.consent)
      return refuse(409, "consent_changed", "The list of what would be sent is not the one that was shown.", { details: { consent: agreed.request.body.consent } });

    const step = steps.find((x) => x.n > this.step);
    const expected = step && step.request.method === method && step.request.path === path && this.#isStep(step.request.body, body);
    if (expected) while (frames[this.position] && byStep(frames[this.position]) < step.n) this.#publish();
    const refusal = this.#judge(path, body);
    if (refusal) return refusal;
    if (expected) {
      if (this.#next.fail || this.#next.forget) {
        this.#failed = { key, request, exchange: step, written: this.#next.fail };
        this.#next.fail = this.#next.forget = false;
        for (const stream of this.#streams) stream.deliver(this.present()[0]);
        return refuse(503, "outcome_unknown", "Writing to the ledger failed. The command may have been recorded.", { applied: "unknown" });
      }
      if (!isDeepStrictEqual(step.request.body, body)) this.#warn(`${method} ${path}: the story goes on with ${JSON.stringify(step.request.body)}`);
      this.#record(key, request, step);
      const lost = this.#next.lose;
      this.#next.lose = false;
      return lost ? { status: 0, lost } : this.#reply(step);
    }
    const example = more.find((x) => x.request.method === method && x.request.path === path && x.response.status < 400 && isDeepStrictEqual(x.request.body, body));
    if (example) {
      this.#answers.set(key, { request, exchange: example });
      if (example === agreed) this.#imported = true;
      return this.#reply(example);
    }
    const wanted = step ? `${step.request.method} ${step.request.path} ${JSON.stringify(step.request.body)}` : "nothing, it is over";
    this.#warn(`${method} ${path} ${text} is not part of the story. It waits for: ${wanted}`);
    return refuse(501, "not_implemented", `This mock knows one story. It waits for: ${wanted}`);
  }
  #bindings(): any {
    return Object.fromEntries(Object.entries<any>(describe(this.#services, this.#setup).roles).map(([role, { binding }]) => [role, binding ?? { method: "none" }]));
  }
  /** A small working model of the choice. It publishes no event, because the ledger of the story is fixed; a server does. */
  #settings(path: string, key: string, request: any): Answer {
    const done = (body: any): Answer => ({ status: 200, body: { changed: false, cursor: this.cursor, ...body } });
    const no = ({ status, code, message, details }: Refused): Answer => refuse(status, code, message, { details });
    const asked = path.match(/^\/v1\/settings\/services\/([^/]+)\/ask$/)?.[1];
    if (asked) {
      const service = ask(this.#services, asked, new Date().toISOString());
      return service ? done({ service }) : refuse(404, "not_found", "No such service.");
    }
    if (path === "/v1/settings/preview") {
      const live = (this.#state.get("/v1/project")?.sessions ?? []).map(({ session, document }: any) => ({ session, document }));
      const result = preview(this.#services, this.#setup, request.body, live, this.#file);
      return "refused" in result ? no(result.refused) : done(result.body);
    }
    if (path !== "/v1/settings/apply") return refuse(404, "not_found", "There is no such operation.");
    const result = approve(this.#services, this.#setup, request.body, this.#file);
    if ("refused" in result) return no(result.refused);
    this.#setup = this.#file = result.after;
    const answer = done({ changed: result.changed, settings: settingsOf(this.#services, this.#setup, this.cursor) });
    if (result.changed) this.#answers.set(key, { request, exchange: { response: answer, at: new Date().toISOString() } });
    const lost = this.#next.lose;
    this.#next.lose = false;
    return lost ? { status: 0, lost } : answer;
  }
  /** Same intention as in the story. Texts, comments and the edits of the plan are free. */
  #isStep(wanted: any, body: any): boolean {
    if (wanted.decisions) return body.decisions?.length === 1 && ["decision", "claim"].every((key) => body.decisions[0][key] === wanted.decisions[0][key]);
    return wanted.document === undefined || body.document === wanted.document;
  }
  /** Refusals that follow from the present state, whether or not the story expects the command. */
  #judge(path: string, body: any): Answer | undefined {
    if (path === "/v1/human/decisions") {
      const single = (body.decisions ?? []).find((d: any) => ["sign", "accept_unverified", "acknowledge"].includes(d.decision));
      if (single && body.decisions.length > 1) return refuse(422, "single_decision_required", "One approval per request.", { details: { decision: single.decision } });
      const conflicts: any[] = [];
      for (const [index, decision] of (body.decisions ?? []).entries()) {
        const claim = this.#state.get(`/v1/claims/${decision.claim}`);
        if (!claim) return refuse(404, "not_found", "No such claim at this point of the story.");
        const action = claim.allowedActions.find((a: any) => a.decision === decision.decision);
        const approval = APPROVALS.has(decision.decision);
        const code =
          decision.version !== claim.version ? "version_conflict"
          : approval && decision.basis !== claim.basis ? "basis_changed"
          : decision.decision === "sign" && action && decision.against !== action.against ? "against_mismatch"
          : undefined;
        const { cursor: _, ...current } = Object.fromEntries(["claim", "version", "handle", "kind", "state", "label", "by", "reason", "missing", "flags", "basis"].filter((k) => k in claim).map((k) => [k, claim[k]])) as any;
        if (code) conflicts.push({ index, code, current });
        else if (!action) return refuse(422, "decision_not_allowed", "The rules forbid this decision here.");
        else if (action.reasonRequired && !decision.reason) return refuse(400, "invalid_request", "A reason is required.", { details: { fields: [{ path: `/decisions/${index}/reason`, problem: "missing" }] } });
      }
      if (conflicts.length) return refuse(409, "decision_conflict", "Nothing was recorded: a decision no longer matches what was shown.", { details: { conflicts } });
    }
    const release = path.match(/^(\/v1\/releases\/[^/]+)\/sign$/)?.[1];
    if (release) {
      const state = this.#state.get(release);
      if (!state) return refuse(404, "not_found", "No such release at this point of the story.");
      if (state.state !== "ready") return refuse(409, state.state === "signed" ? "release_already_signed" : "release_not_ready", `The release is ${state.state}.`);
      if (body.basis !== state.basis || body.documentHash !== state.documentHash) return refuse(409, "release_stale", "The release has changed since it was shown.", { details: { staleReason: "document_changed" } });
    }
    return undefined;
  }
  #reply(exchange: any, extra: Record<string, string> = {}): Answer {
    return { status: exchange.response.status, body: exchange.response.body, headers: { ...exchange.response.headers, ...extra } };
  }
  #warn(text: string): void {
    this.warnings.push(text);
    this.#options.log?.(`! ${text}`);
  }
}

// ---- in place of the launcher and of the program itself

const health = (socket: string): Promise<any> =>
  new Promise((resolve) => {
    const ask = httpRequest({ socketPath: socket, path: "/v1/health", headers: { Host: "localhost", "X-Keraia-Client": "mock-launcher/0" } }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk)).on("end", () => resolve(JSON.parse(text)));
    });
    ask.on("error", () => resolve(undefined)).end();
  });
function projectOf(folder: string): string {
  for (let at = realpathSync(folder); ; at = dirname(at)) {
    if (existsSync(join(at, "keraia.toml"))) return at;
    if (at === dirname(at)) throw new Error(`no keraia.toml in ${folder} or above`);
  }
}
/** The running mock of a project, once it is ready. */
async function running(root: string): Promise<{ pid: number; instance: string } | undefined> {
  try {
    const { pid, instance, endpoints } = JSON.parse(readFileSync(join(root, ".keraia", "run", "server.json"), "utf8"));
    const answer = await health(endpoints[0].path);
    return answer?.status.state !== "starting" && answer?.instance === instance ? { pid, instance } : undefined;
  } catch {
    return undefined;
  }
}
async function serve(root: string, args: string[]): Promise<void> {
  const failure = process.env.KERAIA_MOCK_ERROR;
  if (failure && !args.some((arg) => arg === "--trust" || arg === "--accept-ledger")) {
    const line = lines("launcher.jsonl").find((l) => l.error?.code === failure) ?? { ok: false, error: { code: failure, message: `This is what ${failure} would look like.` } };
    console.log(JSON.stringify(line));
    process.exit(1);
  }
  let server = await running(root);
  const old = server?.instance;
  if (server && args.includes("--restart")) process.kill(server.pid, "SIGHUP");
  if (!server) spawn(process.execPath, [fileURLToPath(import.meta.url), "run", root, ...args.filter((arg) => arg !== "--detach" && arg !== "--restart")], { detached: true, stdio: "ignore" }).unref();
  for (const end = Date.now() + 10_000; Date.now() < end && (!server || (args.includes("--restart") && server.instance === old)); ) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    server = await running(root);
  }
  console.log(JSON.stringify(server ? { ok: true, instance: server.instance } : { ok: false, error: { code: "server_unresponsive", message: "The mock does not answer." } }));
  process.exit(server ? 0 : 1);
}
async function run(root: string, args: string[]): Promise<void> {
  const value = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
  const mock = new Mock({ root, speed: Number(value("speed") ?? 1), smooth: args.includes("--smooth"), firstRun: args.includes("--first-run"), startMs: 800, heartbeatMs: Number(value("heartbeat") ?? 15_000), log: (line) => console.error(line) });
  await mock.listen();
  const stop = () => void mock.fault("stop").then(() => process.exit(0));
  process.on("SIGHUP", () => void mock.fault("restart")).on("SIGTERM", stop).on("SIGINT", stop);
  if (!process.stdin.isTTY) return;
  console.error(`Playing for ${root}. Type a fault and Enter:\n${Object.entries(FAULTS).map(([name, effect]) => `  ${name.padEnd(8)} ${effect}`).join("\n")}`);
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim() === "stop") stop();
    else if (line.trim() in FAULTS) void mock.fault(line.trim() as Fault);
    else console.error("no such fault");
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [command, ...rest] = process.argv.slice(2);
  const folder = rest.find((arg) => !arg.startsWith("-")) ?? ".";
  if (command === "run") await run(projectOf(folder), rest);
  else if (command === "serve") await (rest.includes("--detach") ? serve(projectOf("."), rest) : run(projectOf("."), rest));
  else if (command === "stop") {
    const server = await running(projectOf("."));
    if (server) process.kill(server.pid, "SIGTERM");
  } else console.error("usage: mock.ts run <project folder> [--speed=10] [--smooth] [--first-run] [--heartbeat=1000]\n       mock.ts serve --detach [--restart]\n       mock.ts stop");
}
