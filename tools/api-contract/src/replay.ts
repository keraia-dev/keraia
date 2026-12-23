// SPDX-License-Identifier: AGPL-3.0-only

// Proves that the recorded session can be replayed: a mock server that follows the rules of examples/README.md to the
// letter, and a client that follows events.md and tui-guide.md and knows nothing but what the answers tell it.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readDoc } from "./contract.ts";

const HEADERS = { "X-Keraia-Client": "replay-check/0", Host: "localhost" };
const lines = (name: string): any[] => readDoc(`examples/${name}`).trim().split("\n").map((line) => JSON.parse(line));
const seqOf = (cursor: string): number => Number(cursor.split(".")[0]);
function must(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

/** `drop`: leave out the ledger frame with this `seq` once, to see whether the client notices. */
function serve(socket: string, drop: number | undefined, warn: (text: string) => void) {
  const session = lines("session.http.jsonl");
  const more = lines("more.http.jsonl");
  const frames = lines("session.sse.jsonl");
  const served = new Set<number>();
  const answers = new Map<string, any>();
  let position = 0;
  let pending = drop;
  let lastHello: any;
  const moves = (x: any) => x.connection !== undefined || x.request.method !== "GET";
  const matches = (x: any, method: string, path: string) => x.request.method === method && x.request.path === path;
  const reply = ({ response }: any, headers = {}) => new Response(response.body === undefined ? null : JSON.stringify(response.body), { status: response.status, headers: { ...response.headers, ...headers } });
  const notFound = () => Response.json({ error: { code: "not_found", message: "Not in the recording.", applied: "no", requestId: "01KD50V1C00000000000000000" } }, { status: 404 });
  const encode = (frame: any) => new TextEncoder().encode(`event: ${frame.event}\n${frame.id ? `id: ${frame.id}\n` : ""}data: ${JSON.stringify(frame.data)}\n\n`);
  const stream = (start: (controller: ReadableStreamDefaultController<Uint8Array>) => void | Promise<void>) => new Response(new ReadableStream({ start }), { headers: { "Content-Type": "text/event-stream" } });

  return Bun.serve({
    unix: socket,
    idleTimeout: 60,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname + url.search;
      if (url.pathname === "/v1/events") {
        const opening = session.find((x) => x.connection !== undefined && !served.has(x.n));
        if (!opening) {
          return stream((controller) => {
            controller.enqueue(encode(lastHello));
            controller.enqueue(encode({ event: "caught_up", data: { head: lastHello.data.head } }));
          });
        }
        served.add(opening.n);
        position = opening.n;
        const own = frames.filter((f) => f.connection === opening.connection);
        lastHello = own[0].frame;
        return stream(async (controller) => {
          for (const { afterExchange, frame } of own) {
            if (frame.data.seq !== undefined && frame.data.seq === pending) {
              pending = undefined;
              continue;
            }
            while (afterExchange > position) await Bun.sleep(1);
            await Bun.sleep(1);
            // Pieces of any size: a frame may be cut anywhere.
            const bytes = encode(frame);
            for (let at = 0, size = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + (size = 1 + ((at * 7 + bytes.length) % 700))));
          }
          controller.close();
        });
      }
      if (request.method !== "GET") {
        const key = request.headers.get("idempotency-key") ?? "";
        if (!request.headers.has("x-keraia-seen")) warn(`${path}: no X-Keraia-Seen`);
        const body = await request.json();
        if (answers.has(key)) return reply(answers.get(key), { "Idempotency-Replayed": "true" });
        const recorded = session.find((x) => !served.has(x.n) && matches(x, request.method, path)) ?? more.find((x) => matches(x, request.method, path) && x.response.status < 400);
        if (!recorded) return notFound();
        if (!isDeepStrictEqual(recorded.request.body, body)) warn(`${path}: the body differs from exchange ${recorded.n}`);
        if (session.includes(recorded)) {
          served.add(recorded.n);
          position = recorded.n;
        }
        answers.set(key, recorded);
        return reply(recorded);
      }
      const next = session.find((x) => moves(x) && !served.has(x.n))?.n ?? Infinity;
      const known = session.filter((x) => !moves(x) && matches(x, "GET", path) && x.n < next);
      const recorded = known.find((x) => !served.has(x.n)) ?? known.at(-1) ?? more.find((x) => matches(x, "GET", path) && x.response.status < 400);
      if (!recorded) return notFound();
      served.add(recorded.n);
      return reply(recorded);
    },
  });
}

class Client {
  cursor = "";
  connections = 0;
  gaps = 0;
  readonly applied: number[] = [];
  readonly frames: any[] = [];
  readonly #socket: string;
  readonly #waiting: { test: (frame: any) => boolean; found: (frame: any) => void }[] = [];
  readonly #used = new Set<any>();

  constructor(socket: string) {
    this.#socket = socket;
  }

  async call(method: string, path: string, body?: unknown, key: string = crypto.randomUUID()): Promise<{ status: number; replayed: boolean; body: any }> {
    const command = body !== undefined ? { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": this.cursor } : {};
    const response = await fetch(`http://localhost${path}`, { unix: this.#socket, method, headers: { ...HEADERS, ...command }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, replayed: response.headers.get("idempotency-replayed") === "true", body: text ? JSON.parse(text) : null };
  }
  async get(path: string): Promise<any> {
    const { status, body } = await this.call("GET", path);
    must(status === 200, `GET ${path}: ${status}`);
    return body;
  }
  decide(decision: unknown) {
    return this.call("POST", "/v1/human/decisions", { decisions: [decision] });
  }

  /** The first frame that fits and was not returned before, now or later. */
  until(what: string, test: (frame: any) => boolean): Promise<any> {
    const take = (frame: any) => {
      this.#used.add(frame);
      return frame;
    };
    const old = this.frames.find((frame) => !this.#used.has(frame) && test(frame));
    if (old) return Promise.resolve(take(old));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`never came: ${what}`)), 10_000);
      this.#waiting.push({ test, found: (frame) => (clearTimeout(timer), resolve(take(frame))) });
    });
  }
  job(kind: string): Promise<any> {
    return this.until(`end of ${kind}`, (f) => f.event === "job" && f.data.kind === kind && f.data.state === "succeeded");
  }

  /** Follows the stream until `bye`, or until the first gap if `once` is set. */
  async follow(once: boolean): Promise<void> {
    let instance: string | undefined;
    for (;;) {
      this.connections++;
      const response = await fetch(`http://localhost/v1/events?after=${this.cursor}`, { unix: this.#socket, headers: HEADERS });
      must(response.status === 200, `stream: ${response.status}`);
      const decoder = new TextDecoder();
      let buffer = "";
      let live = false;
      let gap = false;
      let ended = false;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let end = buffer.indexOf("\n\n"); end >= 0 && !gap; end = buffer.indexOf("\n\n")) {
          const field = (name: string) => buffer.slice(0, end).split("\n").find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
          const frame = { event: field("event"), id: field("id"), data: JSON.parse(field("data")!) };
          buffer = buffer.slice(end + 2);
          if (frame.event === "hello") must((instance ??= frame.data.instance) === frame.data.instance, "the instance changed");
          if (frame.event === "caught_up") {
            must(seqOf(frame.data.head) === seqOf(this.cursor), "caught_up names a position that was not delivered");
            live = true;
          }
          if (frame.event === "behind") live = false;
          if (["delta", "progress", "session", "job", "status"].includes(frame.event!)) must(live, `${frame.event} outside the live mode`);
          if (frame.event === "bye") ended = true;
          if (frame.event === "heartbeat" && seqOf(frame.data.head) > seqOf(this.cursor)) gap = true;
          if (frame.event === "ledger") {
            must(seqOf(frame.id!) === frame.data.seq, "id and seq of a frame differ");
            must(live || !frame.data.affected, "affected outside the live mode");
            if (frame.data.seq === seqOf(this.cursor) + 1) {
              this.cursor = frame.id!;
              this.applied.push(frame.data.seq);
            } else if (frame.data.seq > seqOf(this.cursor)) gap = true;
          }
          if (gap) break;
          this.frames.push(frame);
          const index = this.#waiting.findIndex(({ test }) => test(frame));
          if (index >= 0) this.#waiting.splice(index, 1)[0]!.found(frame);
        }
        if (gap) break;
      }
      if (gap) this.gaps++;
      if (ended || (gap && once)) return;
    }
  }
}

/** Plays the person of the recorded session. Every ID comes from an answer or a frame. */
async function person(client: Client, following: Promise<void>, drop: boolean): Promise<void> {
  const document = "retrieval-grounding";
  const { session } = (await client.call("POST", "/v1/sessions", { document })).body.session;
  const key = crypto.randomUUID();
  const question = { text: "How does retrieval grounding affect unsupported statements in question answering?", mode: "queue" };
  const first = await client.call("POST", `/v1/sessions/${session}/input`, question, key);
  const second = await client.call("POST", `/v1/sessions/${session}/input`, question, key);
  must(second.replayed && first.body.input === second.body.input, "a repeated command was not recognised");
  if (drop) {
    await following;
    must(client.gaps === 1, "a missing event was not noticed");
    return;
  }

  await client.until("the plan", (f) => f.data.type === "session.paused");
  const { awaiting } = await client.get(`/v1/sessions/${session}`);
  must(awaiting.kind === "plan", "the session does not wait for a plan");
  const plan = await client.get(`/v1/plans/${awaiting.plan}`);
  await client.call("POST", `/v1/plans/${plan.plan}/confirm`, { scope: { ...plan.scope, yearFrom: 2022 } });
  await client.job("audit");

  const render = await client.get(`/v1/documents/${document}/render?view=terminal`);
  const { items } = await client.get(`/v1/queue?document=${document}`);
  const rejected = items.find((item: any) => item.kind === "auditor_rejected");
  const inference = items.find((item: any) => item.kind === "inference");
  must(!JSON.stringify(render).includes(rejected.claim.claim), "a rejected claim is in the text");
  const claim = await client.get(`/v1/claims/${rejected.claim.claim}`);
  const [evidence] = claim.evidence;
  const { text } = await client.get(`/v1/fragments/${evidence.fragment}?context=1`);
  must([...text].slice(evidence.span.start, evidence.span.end).join("") === (evidence.quote ?? evidence.anchor), "the span does not mark the evidence");
  const { version } = rejected.claim;
  await client.decide({ decision: "request_revision", claim: claim.claim, version, item: rejected.item, comment: "The passage is about long answers, not long questions." });

  const added = await client.until("the new item for the inference", (f) => f.data.type === "queue.item_created" && f.data.data.kind === "inference" && f.data.data.claim.version === 2);
  const { item } = added.data.data;
  const path = `/v1/claims/${inference.claim.claim}`;
  const shown = await client.get(path);
  await client.job("audit");
  must(client.frames.some((f) => f.data.seq > added.data.seq && f.data.affected?.claims.some((c: any) => c.claim === shown.claim)), "affected does not name the claim on the screen");
  const sign = ({ claim, version, basis }: any) => client.decide({ decision: "sign", claim, version, basis, item });
  const refused = await sign(shown);
  must(refused.status === 409 && refused.body.error.details.conflicts[0].code === "basis_changed", "a stale approval was accepted");
  const now = await client.get(path);
  must(now.basis !== shown.basis && now.basis === refused.body.error.details.conflicts[0].current.basis, "the conflict does not show the present basis");
  must((await sign(now)).body.results[0].decision === "sign", "the signature was not recorded");

  const release = (await client.call("POST", "/v1/releases", { document })).body;
  await client.job("release_gate");
  const blocked = await client.get(`/v1/releases/${release.release}`);
  must(blocked.state === "blocked", "the first gate is not blocked");
  const sample = await client.get(`/v1/queue?document=${document}&kind=sample`);
  must(sample.items.length === blocked.obligations.length, "the sample is not in the queue");
  for (const { item, claim } of sample.items) await client.decide({ decision: "sign", claim: claim.claim, version: claim.version, basis: claim.basis, item });
  must((await client.call("POST", "/v1/releases", { document })).body.release === release.release, "the release has another ID");
  await client.job("release_gate");
  const ready = await client.get(`/v1/releases/${release.release}`);
  must(ready.state === "ready", "the second gate is not ready");
  await client.call("POST", `/v1/releases/${release.release}/sign`, { documentHash: ready.documentHash, basis: ready.basis });
  const { data } = await client.job("release_finish");
  must((await client.get(`/v1/jobs/${data.job}`)).result.bundle.profile === "release", "no release bundle");
  await following;
  must(client.applied.every((seq, i) => seq === client.applied[0]! + i), "events are missing or doubled");
}

/** Returns what happened in one line; throws if the replay fails. */
export async function replay(drop?: number): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), "keraia-"));
  const socket = join(folder, "s");
  const warnings: string[] = [];
  const server = serve(socket, drop, (text) => warnings.push(text));
  try {
    const client = new Client(socket);
    must((await client.get("/v1/health")).status.state === "starting", "the server does not start");
    must((await client.call("GET", "/v1/project")).status === 503, "a query was answered while starting");
    must((await client.get("/v1/health")).status.state === "ready", "the server does not become ready");
    must((await client.get("/v1/capabilities")).operations.length > 0, "no operations");
    client.cursor = (await client.get("/v1/project")).cursor;
    const following = client.follow(drop !== undefined);
    await Promise.race([following.then(() => new Promise(() => {})), person(client, following, drop !== undefined)]);
    must(warnings.length === 0, warnings.join("; "));
    return drop === undefined
      ? `${client.connections} connections, events ${client.applied[0]} to ${client.applied.at(-1)} applied once each, ${client.frames.length} frames`
      : `event ${drop} left out: noticed after ${client.applied.at(-1)}`;
  } finally {
    await server.stop(true);
    rmSync(folder, { recursive: true, force: true });
  }
}
