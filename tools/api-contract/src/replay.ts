// SPDX-License-Identifier: AGPL-3.0-only

// Proves that the shipped mock carries a client through the recorded story. The client here follows events.md and
// tui-guide.md and knows nothing but what the answers tell it; the mock is docs/api/examples/mock.ts, unchanged.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mock, type Options } from "../../../docs/api/examples/mock.ts";
import { DOCS, FRAME, checkExchange, mismatch, Report } from "./contract.ts";

const HEADERS = { "X-Keraia-Client": "replay-check/0", Host: "localhost" };
const seqOf = (cursor: string): number => Number(cursor.split(".")[0]);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function must(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(what);
}
interface Result { status: number; replayed: boolean; body: any }

class Client {
  cursor = "";
  connections = 0;
  gaps = 0;
  instance = "";
  live = false;
  stopped = false;
  readonly applied: number[] = [];
  readonly frames: any[] = [];
  /** Every answer and frame is compared with the contract. */
  readonly report = new Report();
  readonly #root: string;
  readonly #used = new Set<any>();
  readonly #abort = new AbortController();

  constructor(root: string) {
    this.#root = root;
  }
  get #socket(): string {
    return JSON.parse(readFileSync(join(this.#root, ".keraia", "run", "server.json"), "utf8")).endpoints[0].path;
  }

  async call(method: string, path: string, body?: unknown, key: string = crypto.randomUUID()): Promise<Result> {
    const command = body !== undefined ? { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": this.cursor } : {};
    const headers = { ...HEADERS, ...command };
    const response = await fetch(`http://localhost${path}`, { unix: this.#socket, method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    const answer = text ? JSON.parse(text) : undefined;
    const sent = { ...headers } as Record<string, string>;
    checkExchange(this.report, {
      name: `${method} ${path}`,
      request: { method, path, headers: sent, ...(body !== undefined && { body: JSON.parse(JSON.stringify(body)) }) },
      response: { status: response.status, headers: { "Content-Type": response.headers.get("content-type") }, ...(answer !== undefined && { body: answer }) },
    });
    return { status: response.status, replayed: response.headers.get("idempotency-replayed") === "true", body: answer ?? null };
  }
  async get(path: string): Promise<any> {
    const { status, body } = await this.call("GET", path);
    must(status === 200, `GET ${path}: ${status}`);
    return body;
  }
  async command(path: string, body: unknown, key?: string): Promise<any> {
    const result = await this.call("POST", path, body, key);
    must(result.status < 300, `POST ${path}: ${result.status} ${JSON.stringify(result.body)}`);
    return result.body;
  }
  decide(decision: unknown): Promise<Result> {
    return this.call("POST", "/v1/human/decisions", { decisions: [decision] });
  }

  async wait(what: string, test: () => unknown): Promise<void> {
    for (const end = Date.now() + 10_000; !test(); await pause(2)) must(Date.now() < end, `never came: ${what}`);
  }
  /** The first frame that fits and was not returned before, now or later. */
  async until(what: string, test: (frame: any) => boolean): Promise<any> {
    let found: any;
    await this.wait(what, () => (found = this.frames.find((frame) => !this.#used.has(frame) && test(frame))));
    this.#used.add(found);
    return found;
  }
  /** A job frame may be lost with a connection, a job is not. */
  async job(started: { job: string }): Promise<any> {
    for (;;) {
      const job = await this.get(`/v1/jobs/${started.job}`);
      if (job.state === "succeeded") return job;
      await pause(5);
    }
  }

  /** Follows the stream until `stop`: resumes after the last applied event, whatever ended the connection. */
  async follow(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.#connection();
      } catch (error) {
        if (!(error instanceof TypeError) && (error as Error).name !== "AbortError" && !("code" in (error as object))) throw error;
      }
      this.live = false;
      await pause(5);
    }
  }
  stop(): void {
    this.stopped = true;
    this.#abort.abort();
  }
  async #connection(): Promise<void> {
    const response = await fetch(`http://localhost/v1/events?after=${this.cursor}`, { unix: this.#socket, headers: HEADERS, signal: this.#abort.signal });
    if (response.status === 503) return;
    must(response.status === 200, `stream: ${response.status}`);
    this.connections++;
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
        const field = (name: string) => buffer.slice(0, end).split("\n").find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
        const id = field("id");
        const frame = { event: field("event")!, ...(id && { id }), data: JSON.parse(field("data")!) };
        buffer = buffer.slice(end + 2);
        this.report.test(`frame ${frame.event}`, mismatch(FRAME, frame));
        if (!this.#apply(frame)) {
          this.gaps++;
          return;
        }
        this.frames.push(frame);
      }
    }
  }
  /** False if an event is missing. */
  #apply({ event, id, data }: any): boolean {
    if (event === "hello") this.instance = data.instance;
    if (event === "behind") this.live = false;
    if (event === "caught_up" || event === "heartbeat") {
      if (seqOf(data.head) > seqOf(this.cursor)) return false;
      if (event === "caught_up") this.live = true;
    }
    if (["delta", "progress", "session", "job", "status"].includes(event)) must(this.live, `${event} outside the live mode`);
    if (event !== "ledger") return true;
    must(seqOf(id) === data.seq, "id and seq of a frame differ");
    must(this.live || !data.affected, "affected outside the live mode");
    if (data.seq > seqOf(this.cursor) + 1) return false;
    if (data.seq <= seqOf(this.cursor)) return true;
    this.cursor = id;
    this.applied.push(data.seq);
    return true;
  }
}

const DOCUMENT = "retrieval-grounding";
const QUESTION = { text: "How does retrieval grounding affect unsupported statements in question answering?", mode: "queue" };

/** From the empty project to the plan. */
async function ask(client: Client, key?: string): Promise<{ session: string; plan: any }> {
  const { session } = (await client.command("/v1/sessions", { document: DOCUMENT })).session;
  const path = `/v1/sessions/${session}/input`;
  const id = key ?? crypto.randomUUID();
  if (!key) {
    const first = await client.command(path, QUESTION, id);
    const again = await client.call("POST", path, QUESTION, id);
    must(again.replayed && first.input === again.body.input, "a repeated command was not recognised");
  } else await client.command(path, QUESTION, id);
  await client.until("the plan", (f) => f.data.type === "session.paused");
  const { awaiting } = await client.get(`/v1/sessions/${session}`);
  must(awaiting.kind === "plan", "the session does not wait for a plan");
  return { session, plan: await client.get(`/v1/plans/${awaiting.plan}`) };
}
const confirm = (client: Client, plan: any) => client.command(`/v1/plans/${plan.plan}/confirm`, { scope: { ...plan.scope, yearFrom: 2022 } });
const queue = async (client: Client, extra = ""): Promise<any[]> => (await client.get(`/v1/queue?document=${DOCUMENT}${extra}`)).items;
const inQueue = (client: Client, kind: string) => client.until(`${kind} in the queue`, (f) => f.data.type === "queue.item_created" && f.data.data.kind === kind);
/** Opens an item like a person does, and returns what the decision has to repeat. */
async function open(client: Client, { item, claim }: any): Promise<any> {
  const shown = await client.get(`/v1/claims/${claim.claim}`);
  for (const { fragment, span, quote, anchor } of shown.evidence) {
    const { text } = await client.get(`/v1/fragments/${fragment}?context=1`);
    must([...text].slice(span.start, span.end).join("") === (quote ?? anchor), "the span does not mark the evidence");
  }
  const action = shown.allowedActions.find((a: any) => a.decision === "sign");
  must(action?.meaning, "an open item cannot be signed");
  return { shown, action, sign: { decision: "sign", claim: shown.claim, version: shown.version, basis: shown.basis, item } };
}

/** The screen of tui-guide.md 6.7: all sentences without a source at once, each in its place in the text, one request for each. */
async function signOwnSentences(client: Client): Promise<number> {
  const items = await queue(client, "&kind=authorial");
  const { sections } = await client.get(`/v1/documents/${DOCUMENT}/render?view=terminal`);
  const text: string[] = sections.flatMap((s: any) => [s.heading, ...s.paragraphs.flatMap((p: any) => p.claims)]).map((c: any) => c.claim);
  const marked = items.toSorted((a, b) => text.indexOf(a.claim.claim) - text.indexOf(b.claim.claim)).map(({ item, claim, allowedActions }) => {
    must(text.includes(claim.claim) && claim.segments.length > 0, "a sentence cannot be shown in its place");
    must(allowedActions.find((a: any) => a.decision === "sign")?.meaning === "vouches_for_sentence", "a sentence without a source is signed like something else");
    return { decision: "sign", claim: claim.claim, version: claim.version, basis: claim.basis, item };
  });
  const together = await client.call("POST", "/v1/human/decisions", { decisions: marked });
  must(together.body.error?.code === "single_decision_required", "several approvals went in one request");
  for (const decision of marked) must((await client.decide(decision)).status === 200, "a sentence without a source was not signed");
  must((await queue(client, "&kind=authorial")).length === 0, "signed sentences are still in the queue");
  return marked.length;
}

/** Plays the person of the recorded session. Every ID comes from an answer or a frame. */
async function person(client: Client, before: (moment: "plan" | "signature") => Promise<void> = async () => {}): Promise<void> {
  const { session, plan } = await ask(client);
  await before("plan");
  await confirm(client, plan);
  await inQueue(client, "auditor_rejected");
  await client.wait("the state after the audit", () => client.live);

  const own = await signOwnSentences(client);
  must(own === 2, "the title or the sentence without a source is not in the queue");
  const [rejected] = await queue(client);
  must(rejected.kind === "auditor_rejected", "the rejected claim is not the first item");
  const render = await client.get(`/v1/documents/${DOCUMENT}/render?view=terminal`);
  must(!JSON.stringify(render.sections[0].paragraphs).includes(rejected.claim.claim), "a rejected claim is in the text");
  must(render.sections[0].omitted.some((c: any) => c.claim === rejected.claim.claim), "the text does not say that a claim is left out");
  const against = await open(client, rejected);
  must(against.action.meaning === "overrules_auditor" && against.action.against === against.shown.vector.auditor.check, "the action does not name the verdict it overrules");
  const unaware = await client.decide(against.sign);
  must(unaware.body.error?.details.conflicts[0].code === "against_mismatch", "a verdict was overruled without naming it");
  must((await client.decide({ decision: "request_revision", claim: against.shown.claim, version: against.shown.version, item: rejected.item, comment: "The passage is about long answers, not long questions." })).status === 200, "no revision");

  const added = await inQueue(client, "inference");
  const early = await client.get(`/v1/claims/${added.data.data.claim.claim}`);
  await client.until("the end of the second audit", (f) => f.data.type === "audit.completed" && f.data.seq > added.data.seq);
  await client.wait("the state after the second audit", () => client.live);
  if (client.frames.some((f) => f.data.seq > added.data.seq && f.data.affected)) must(client.frames.some((f) => f.data.seq > added.data.seq && f.data.affected?.claims.some((c: any) => c.claim === early.claim)), "affected does not name the claim on the screen");
  const [inference, revised] = await queue(client);
  const now = await open(client, inference);
  must(now.shown.claim === early.claim && now.action.meaning === "accepts_conclusion", "the inference is not the first item");
  if (now.shown.basis !== early.basis) {
    const refused = await client.decide({ ...now.sign, basis: early.basis });
    must(refused.status === 409 && refused.body.error.details.conflicts[0].code === "basis_changed", "a stale approval was accepted");
    must(refused.body.error.details.conflicts[0].current.basis === now.shown.basis, "the conflict does not show the present basis");
  }
  await before("signature");
  must((await client.decide(now.sign)).body.results?.[0].decision === "sign", "the signature was not recorded");
  must((await client.decide((await open(client, revised)).sign)).status === 200, "the new version was not signed");

  const gate = async () => {
    const { release, job } = await client.command("/v1/releases", { document: DOCUMENT });
    await client.job(job);
    return client.get(`/v1/releases/${release}`);
  };
  const blocked = await gate();
  const sample = await queue(client, "&kind=sample");
  must(blocked.state === "blocked" && sample.length === blocked.obligations.length, "the sample is not in the queue");
  for (const item of sample) must((await client.decide((await open(client, item)).sign)).status === 200, "the sample was not reviewed");
  const ready = await gate();
  must(ready.release === blocked.release && ready.state === "ready", "the second gate is not ready");
  must(ready.statement.signed.length === 5 && ready.statement.signedAgainstAuditor.length === 0, "the statement does not list what was signed");
  must(ready.statement.authorial.length === own && ready.statement.authorial.every((c: any) => c.decision?.decision === "sign"), "a sentence without a source is in the release unsigned");
  const { job } = await client.command(`/v1/releases/${ready.release}/sign`, { documentHash: ready.documentHash, basis: ready.basis });
  must((await client.job(job)).result.bundle.profile === "release", "no release bundle");
  const { output } = await client.get(`/v1/documents/${DOCUMENT}`);
  must(output.state === "current" && output.profile === "release", "the signed files are not the present ones");
  must((await client.get(`/v1/sessions/${session}/items?limit=5`)).items.length === 5, "no conversation");
  await client.until("the bundle in the stream", (f) => f.data.type === "bundle.exported");
}

async function withMock(options: Partial<Options>, play: (client: Client, mock: Mock) => Promise<string>): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "keraia-"));
  writeFileSync(join(root, "keraia.toml"), "");
  // Long enough for the two questions below on a busy machine: 60 ms were not.
  const mock = new Mock({ root, speed: 40, startMs: 1_000, ...options });
  await mock.listen();
  const client = new Client(root);
  try {
    must((await client.get("/v1/health")).status.state === "starting", "the server does not start");
    must((await client.call("GET", "/v1/project")).status === 503, "a query was answered while starting");
    while ((await client.get("/v1/health")).status.state !== "ready") await pause(10);
    must((await client.get("/v1/health")).project.root === mock.root, "the server belongs to another project");
    client.cursor = (await client.get("/v1/project")).cursor;
    const following = client.follow();
    await client.wait("the stream", () => client.live);
    const note = await Promise.race([play(client, mock), following.then(() => Promise.reject(new Error("the stream ended")))]);
    client.stop();
    await following;
    must(client.applied.every((seq, i) => seq === client.applied[0]! + i), "events are missing or doubled");
    must(mock.warnings.length === 0, mock.warnings.join("; "));
    must(client.report.problems.length === 0, client.report.problems.join("; "));
    return `${note}; events ${client.applied[0]} to ${client.applied.at(-1)} applied once each, ${client.connections} connections, ${client.report.count} answers and frames fit the contract`;
  } finally {
    client.stop();
    await mock.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** The story as recorded: the connection breaks once, the client falls behind once. */
export const replayStory = (): Promise<string> =>
  withMock({}, async (client) => {
    await person(client);
    must(client.connections === 2 && client.gaps === 0, `${client.connections} connections, ${client.gaps} gaps`);
    must(client.frames.some((f) => f.event === "behind"), "the client never fell behind");
    return "from the empty project to the signed bundle";
  });

/** Two frames are left out: one in the middle of work, one after which nothing follows but heartbeats. */
export const replayWithGaps = (): Promise<string> =>
  withMock({ smooth: true, heartbeatMs: 60 }, async (client, mock) => {
    await person(client, () => mock.fault("drop"));
    must(client.gaps === 2, `${client.gaps} gaps noticed`);
    return "two missing events noticed and repaired, story finished";
  });

/** Answers get lost, the server is busy, writing fails, the server is started again and updated. */
export const replayWithTrouble = (): Promise<string> =>
  withMock({ smooth: true }, async (client, mock) => {
    const session = (await client.command("/v1/sessions", { document: DOCUMENT })).session.session;
    const path = `/v1/sessions/${session}/input`;
    const outcome = async (key: string) => (await client.get(`/v1/commands/${key}`)).state;
    const back = async (old: string) => {
      await client.wait("another instance", () => client.live && client.instance !== old);
      while ((await client.get("/v1/health")).status.state !== "ready") await pause(5);
    };

    await mock.fault("busy");
    const busy = await client.call("POST", path, QUESTION);
    must(busy.body.error.applied === "not_by_this_attempt" && busy.body.error.retryAfterMs > 0, "overloaded says something else");
    await client.call("POST", path, QUESTION);

    // A key that was called not recorded can never be recorded later.
    const closed = crypto.randomUUID();
    must((await outcome(closed)) === "not_recorded", "an unused key is recorded");
    must((await client.call("POST", path, QUESTION, closed)).body.error.code === "idempotency_key_reused", "a closed key was used");

    const lost = crypto.randomUUID();
    await mock.fault("lose");
    must(await client.call("POST", path, QUESTION, lost).then(() => false, () => true), "the answer was not lost");
    must((await outcome(lost)) === "recorded", "the lost answer cannot be found out");
    await client.until("the plan", (f) => f.data.type === "session.paused");
    const { awaiting } = await client.get(`/v1/sessions/${session}`);
    const plan = await client.get(`/v1/plans/${awaiting.plan}`);

    // Writing fails while a plan is confirmed. Only the server started anew knows whether it was recorded.
    const unsure = crypto.randomUUID();
    const confirmation = [`/v1/plans/${plan.plan}/confirm`, { scope: { ...plan.scope, yearFrom: 2022 } }] as const;
    await mock.fault("fail");
    must((await client.call("POST", ...confirmation, unsure)).body.error.applied === "unknown", "the failed write is certain");
    must((await outcome(unsure)) === "unknown", "the server knows what it cannot know");
    must((await client.call("POST", path, QUESTION)).body.error.code === "read_only", "a server that cannot write accepts commands");
    await client.until("read-only in the stream", (f) => f.event === "status" && f.data.state === "read_only");
    const first = client.instance;
    await mock.fault("restart");
    await back(first);
    must(client.frames.some((f) => f.event === "bye" && f.data.reason === "restarting"), "no goodbye");
    must((await outcome(unsure)) === "recorded", "the outcome is unknown after the restart");
    must((await client.call("POST", ...confirmation, unsure)).replayed, "the recorded confirmation was carried out again");
    const second = client.instance;
    const { projection } = await client.get("/v1/health");
    await mock.fault("update");
    await back(second);
    must((await client.get("/v1/health")).projection !== projection, "the projection did not change");
    await inQueue(client, "auditor_rejected");

    // The other outcome of a failed write: it is not in the file, and a signature waits for the person.
    await signOwnSentences(client);
    const [rejected] = await queue(client);
    const revision = { decisions: [{ decision: "request_revision", claim: rejected.claim.claim, version: rejected.claim.version, item: rejected.item, comment: "The passage is about long answers, not long questions." }] };
    const forgotten = crypto.randomUUID();
    await mock.fault("forget");
    must((await client.call("POST", "/v1/human/decisions", revision, forgotten)).body.error.code === "outcome_unknown", "the write did not fail");
    const third = client.instance;
    const position = client.cursor;
    await mock.fault("restart");
    await back(third);
    must((await outcome(forgotten)) === "not_recorded" && client.cursor === position, "a lost command is recorded");
    must((await client.call("POST", "/v1/human/decisions", revision, forgotten)).status === 422, "it can still be recorded with the old key");

    await mock.fault("restore");
    const old = await client.call("GET", `/v1/events?after=${client.cursor}`);
    must(old.status === 409 && old.body.error.code === "history_diverged", "a position of another history was accepted");
    return "lost answer, two failed writes, three restarts and another history told apart";
  });

/** The mock as a program of its own, in place of the launcher. */
export async function replayLauncher(): Promise<string> {
  // An older Node cannot run TypeScript files.
  const node = Bun.which("node");
  const able = node !== null && Bun.spawnSync([node, "-e", "process.exit(process.features.typescript ? 0 : 1)"]).exitCode === 0;
  const program = able ? node : process.execPath;
  const root = mkdtempSync(join(tmpdir(), "keraia-"));
  writeFileSync(join(root, "keraia.toml"), "");
  const launch = async (args: string[], env: Record<string, string> = {}): Promise<{ code: number; line: any }> => {
    const child = Bun.spawn([program, join(DOCS, "examples", "mock.ts"), ...args], { cwd: root, env: { ...process.env, ...env }, stdout: "pipe", stderr: "ignore" });
    const text = await new Response(child.stdout).text();
    return { code: await child.exited, line: text ? JSON.parse(text) : undefined };
  };
  try {
    const refused = await launch(["serve", "--detach"], { KERAIA_MOCK_ERROR: "project_not_trusted" });
    must(refused.code === 1 && refused.line.error.details.settings.every((s: any) => s.name && s.value !== undefined), "the refusal does not show the values");
    const started = await launch(refused.line.error.offer.run.slice(1), { KERAIA_MOCK_ERROR: "project_not_trusted" });
    must(started.code === 0 && started.line.ok, "the offer does not start the server");
    const again = await launch(["serve", "--detach"]);
    must(again.line.instance === started.line.instance, "a second launcher started a second server");
    const client = new Client(root);
    must((await client.get("/v1/health")).instance === started.line.instance, "the socket leads to another instance");
    const renewed = await launch(["serve", "--detach", "--restart"]);
    must(renewed.line.ok && renewed.line.instance !== started.line.instance, "no new instance after --restart");
    must((await client.get("/v1/health")).instance === renewed.line.instance, "server.json was not renewed");
    must(client.report.problems.length === 0, client.report.problems.join("; "));
    return `started, found again, started anew and stopped with ${program.split("/").at(-1)}`;
  } finally {
    await launch(["stop"]);
    await pause(200);
    rmSync(root, { recursive: true, force: true });
  }
}
