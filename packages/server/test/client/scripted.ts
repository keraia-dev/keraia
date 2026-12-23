// SPDX-License-Identifier: AGPL-3.0-only

// `MockServer` of the catalogue: a server without rules, over a real socket, whose every answer and frame a test can hold,
// repeat, cut or leave out. The answers begin as those of docs/api/examples. The story as a whole plays mock.ts, there.

import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { matches } from "../support/check.ts";
import { OPERATIONS, type OperationId } from "../../src/contract/index.ts";
import { hashOf, ulid } from "../stream/bench.ts";

const EXAMPLES = join(import.meta.dirname, "../../../../docs/api/examples");
type Json = Record<string, any>;
export const examples = (name: string): Json[] => readFileSync(join(EXAMPLES, name), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Json);
const recorded = new Map(["session.http.jsonl", "more.http.jsonl"].flatMap(examples).map(({ name, response }) => [name as string, response.body as Json]));

export interface Answer { status?: number; body?: Json | string; headers?: Record<string, string>; /** The connection ends without an answer. */ lost?: boolean }
export interface Asked { readonly method: string; readonly path: string; readonly headers: IncomingMessage["headers"]; readonly body: any }

export class ScriptedStream {
  readonly after: string;
  readonly #response: ServerResponse;
  isLive = false;
  isOver = false;

  constructor(after: string, response: ServerResponse) {
    this.after = after;
    this.#response = response;
    response.on("close", () => { this.isOver = true; });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
  }
  send(event: string, data: Json, id?: string): void { this.raw(encode(event, data, id)); }
  raw(bytes: string | Uint8Array): void { this.#response.write(bytes); }
  /** `bye`, or without a word. */
  end(reason?: "stopping" | "restarting"): void {
    if (reason) this.send("bye", { reason });
    this.#response.end();
  }
}
export const encode = (event: string, data: Json, id?: string): string => `event: ${event}\n${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`;

/** A folder that holds a socket. Short, because the path may have 103 bytes. */
export function folder(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "krc-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

export class ScriptedServer {
  readonly root: string;
  readonly project = ulid(1);
  instance = randomUUIDLike();
  projection = "label@1+render@1";
  heartbeatMs = 15_000;
  /** Merged into the answer of `getHealth`. */
  health: Json = {};
  status: Json = { state: "ready", warnings: [], upstreams: [] };
  /** Frames of the ledger, without `affected`. */
  readonly ledger: { id: string; data: Json }[] = [];
  /** By path, computed when somebody asks. The cursor is added. */
  readonly bodies = new Map<string, () => Json>();
  /** Instead of the usual answer, for every request with this path. */
  readonly answers = new Map<string, (asked: Asked) => Answer | undefined | Promise<Answer | undefined>>();
  readonly asked: Asked[] = [];
  readonly streams: ScriptedStream[] = [];
  /** Frames after `caught_up`, besides `status`. */
  present: { event: string; data: Json }[] = [];
  /** What happens when a stream was opened. By default it is brought up to the present. */
  onStream: (stream: ScriptedStream) => void = (stream) => this.catchUp(stream);
  #server: Server | undefined;
  readonly #socket: string;

  constructor(root = folder()) {
    this.root = root;
    this.#socket = join(root, ".keraia/run/server.sock");
    for (let n = 0; n < 3; n++) this.record("handle.issued", { handle: `q:0000${n}`, kind: "search" });
    this.bodies.set("/v1/project", () => ({ ...recorded.get("project"), project: this.project }));
    after(() => this.close());
  }

  get head(): string { return this.ledger.at(-1)!.id; }

  async listen(): Promise<this> {
    mkdirSync(join(this.root, ".keraia/run"), { recursive: true, mode: 0o700 });
    chmodSync(join(this.root, ".keraia/run"), 0o700);
    rmSync(this.#socket, { force: true });
    const server = createServer((request, response) => void this.#handle(request, response));
    this.#server = server;
    await new Promise<void>((resolve, reject) => { server.once("error", reject).listen(this.#socket, resolve); });
    writeFileSync(join(this.root, ".keraia/run/server.json"), JSON.stringify({ pid: process.pid, instance: this.instance, endpoints: [{ transport: "unix", path: this.#socket }] }));
    return this;
  }
  /** Gone, with every connection, as after a crash: the files stay. */
  async close(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    server?.closeAllConnections();
    await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  }
  async restart(changes: Partial<Pick<ScriptedServer, "projection" | "instance">> = {}): Promise<void> {
    await this.close();
    Object.assign(this, { instance: randomUUIDLike(), ...changes });
    await this.listen();
  }

  /** An event of the ledger. Live streams get it with `affected`, all others read it as history. */
  record(type: string, data: Json, { affected, ...more }: Json = {}): string {
    const seq = this.ledger.length;
    const id = `${seq}.${hashOf(`${this.instance}${seq}`).slice(7, 23)}`;
    const event = { seq, id: ulid(1_000 + seq), ts: "2026-12-03T10:00:00.000Z", type, actor: { kind: "kernel", version: "0.1.0" }, data, ...more };
    this.ledger.push({ id, data: event });
    for (const stream of this.streams) if (stream.isLive && !stream.isOver) stream.send("ledger", { ...event, ...(affected && { affected }) }, id);
    return id;
  }

  hello(stream: ScriptedStream, changes: Json = {}): void {
    stream.send("hello", { api: "1.0", projection: this.projection, project: this.project, instance: this.instance, head: this.head, heartbeatMs: this.heartbeatMs, ...changes });
  }
  history(stream: ScriptedStream, from = Number(stream.after === "start" ? -1 : stream.after.split(".")[0]) + 1): void {
    for (const { id, data } of this.ledger.slice(from)) stream.send("ledger", data, id);
  }
  caughtUp(stream: ScriptedStream): void {
    stream.send("caught_up", { head: this.head });
    stream.isLive = true;
    stream.send("status", this.status);
    for (const { event, data } of this.present) stream.send(event, data);
  }
  catchUp(stream: ScriptedStream): void {
    this.hello(stream);
    this.history(stream);
    this.caughtUp(stream);
  }
  behind(stream: ScriptedStream): void {
    stream.send("behind", { head: this.head });
    stream.isLive = false;
  }

  /** Holds the answers to this path: each is made when the request comes, and leaves when the test says so. */
  hold(path: string): { readonly waiting: ((answer?: Answer) => void)[]; stop(): void } {
    const waiting: ((answer?: Answer) => void)[] = [];
    this.answers.set(path, (asked) => {
      const made = this.#usual(asked);
      return new Promise((resolve) => { waiting.push((answer = made) => resolve(answer)); });
    });
    return { waiting, stop: () => { this.answers.delete(path); } };
  }
  count(path: string, method = "GET"): number { return this.asked.filter((asked) => asked.method === method && asked.path.split("?")[0] === path).length; }

  #usual({ path }: Asked): Answer {
    if (path === "/v1/health") {
      const health = recorded.get("health")!;
      return { body: { ...health, instance: this.instance, projection: this.projection, pid: process.pid, status: this.status, project: { ...health["project"], project: this.project, root: this.root }, ...this.health } };
    }
    if (path === "/v1/capabilities") return { body: recorded.get("capabilities")! };
    const body = this.bodies.get(path);
    return body ? { body: { ...body(), cursor: this.head } } : refusal("not_found", 404);
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const asked: Asked = { method: request.method!, path: request.url!, headers: request.headers, body: text === "" ? undefined : JSON.parse(text) };
    this.asked.push(asked);
    const [path = "", query = ""] = asked.path.split("?");
    const special = await this.answers.get(path)?.(asked);
    if (path === "/v1/events" && !special) {
      const stream = new ScriptedStream(new URLSearchParams(query).get("after") ?? "", response);
      this.streams.push(stream);
      return this.onStream(stream);
    }
    const { status = 200, body, headers, lost } = special ?? this.#usual({ ...asked, path });
    if (lost) return void response.destroy();
    response.writeHead(status, { "Content-Type": "application/json", ...headers });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  }
}

export const refusal = (code: string, status: number, more: Json = {}): Answer => ({ status, body: { error: { code, message: `This is ${code}.`, applied: "no", requestId: ulid(9), ...more } } });
export const scripted = (): Promise<ScriptedServer> => new ScriptedServer().listen();

let instances = 0;
const randomUUIDLike = (): string => ulid(500_000 + instances++);

/** The example body of a query, which matches the contract. */
export function example(operation: OperationId, name: string): Json {
  const body = recorded.get(name)!;
  matches(OPERATIONS.get(operation)!.ok.schema!, body, name);
  return body;
}
export const key = (): string => randomUUID();

/** A claim as `getClaim` answers, with this label. */
export const claimWith = (label: string, more: Json = {}): Json => ({ ...example("getClaim", "claimRejected"), label, ...more });
export const CLAIM: string = recorded.get("claimRejected")!["claim"];
export const pathOf = (claim: string): string => `/v1/claims/${claim}`;
/** What `affected` of a live frame says about it. */
export const affected = (label: string, claim = CLAIM): Json => ({ claims: [{ claim, version: 1, document: "retrieval-grounding", label }], more: false });
