// SPDX-License-Identifier: AGPL-3.0-only

// What the ports promise beyond the one command of the slice, with small modules in place of the missing ones.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { type CommandHandler, type Core, type CreateModule, type JobContext, type Module, type SessionActivity, cursorOf } from "../../src/ports/index.ts";
import { createStream } from "../../src/stream/index.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { StreamReader } from "../support/stream.ts";

const ULID = "01MAH21YM0CXA6HMNSRCPSAD66";
const none: CreateModule = () => ({});

async function withModule(sessions: CreateModule = none): Promise<TestServer & { core: Core }> {
  let core: Core | undefined;
  const server = await startTestServer({
    parts: { modules: { read: none, http: none, sources: none, workspace: none, settings: none, review: none, audit: none, build: none, release: none, bundle: none, sessions: (given) => sessions(core = given) } },
  });
  return { ...server, core: core! };
}

describe("the stream", () => {
  /** A stream of its own over the ledger of the server, read by nobody but the test. */
  function feedOf({ core, records, about, seams }: Awaited<ReturnType<typeof withModule>>, bufferedFrames: number) {
    const feed = createStream({ clock: seams.clock, log: seams.log, steps: seams.steps, history: records.history, blobs: records.blobs, writer: records.writer, life: core.life, queries: core.queries, project: core.project, instance: about.instance, limits: { ...core.limits, bufferedFrames } });
    const open = async (): Promise<StreamReader> => {
      const route = (feed as Module).routes!.streamEvents!;
      const abort = new AbortController();
      const response = await route.respond({ params: { after: "start" }, headers: new Headers(), signal: abort.signal });
      return new StreamReader(response.body!, abort, "start");
    };
    return { feed, open };
  }
  const say = (core: Core, term: string) => core.journal.record((tx) => tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [term], removed: [] } }));

  test("tells a client that fell out of the buffer, and goes on from the ledger", async () => {
    const server = await withModule();
    const stream = await feedOf(server, 2).open();
    await stream.until("status");
    for (let count = 0; count < 5; count++) await say(server.core, `T${count}`);
    await stream.until("caught_up");
    assert.equal(stream.frames.filter(({ event }) => event === "behind").length, 1);
    assert.deepEqual(stream.ledger.map(({ data }) => data.seq), [0, 1, 2, 3, 4, 5, 6, 7]);
  });

  test("cuts a text that does not fit into a frame, and shows that it is cut", async () => {
    const { client, core } = await withModule();
    const stream = await client.stream();
    await stream.until("status");
    await say(core, "x".repeat(70_000));
    const { data } = await stream.until("ledger");
    assert.equal(data.withheld, undefined);
    assert.match((data.data as { added: string[] }).added[0]!, /^x+…$/);
  });

  test("keeps the last state of sessions and jobs for clients that come later", async () => {
    const { client, core } = await withModule();
    const activity = (state: SessionActivity["state"], used: number): SessionActivity => ({ session: ULID, state, steps: { used, limit: 200 }, unreadInputs: 0, pendingChecks: 0 });
    core.live.session(activity("running", 1));
    core.live.session(activity("running", 2));
    const early = await client.stream();
    assert.equal((await early.until("session")).data.steps.used, 2);
    core.live.progress({ session: ULID, phase: "thinking" });
    assert.equal((await early.until("progress")).data.phase, "thinking");
    core.live.session(activity("ended", 2));
    assert.equal((await early.until("session")).data.state, "ended");
    const late = await client.stream();
    await late.until("status");
    core.live.session(activity("idle", 0));
    assert.equal((await late.until("session")).data.state, "idle");
    assert.deepEqual(late.frames.map(({ event }) => event), ["hello", "ledger", "ledger", "ledger", "caught_up", "status", "session"]);
  });
});

describe("a command that records nothing", () => {
  /** A stop as RUN will write it: it works at once, and the ledger hears of it only if it can. */
  const abort = (calls: string[]): CommandHandler<"abortTurn"> => ({
    evenReadOnly: true,
    decide(_tx, { params }) {
      calls.push(params.session);
      return { changed: true, body: { session: params.session, state: "idle" } as never };
    },
    answer: () => { throw new Error("nothing was recorded"); },
  });

  /** Not `client.call`, because the short answer above is not the one of the contract. */
  const stopTurn = (client: TestServer["client"], root: string, key: string): Promise<Response> => {
    const headers = { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": cursorOf(ledgerOf(root).at(-1)!) };
    return client.send("POST", `/v1/sessions/${ULID}/abort`, headers, JSON.stringify({ turn: ULID }));
  };

  test("runs once per key as long as the process lives", async () => {
    const calls: string[] = [];
    const { client, root } = await withModule(() => ({ routes: { abortTurn: { command: abort(calls) } } }));
    const key = randomUUID();
    const [first, second] = [await stopTurn(client, root, key), await stopTurn(client, root, key)];
    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.equal(second.headers.get("idempotency-replayed"), "true");
    assert.deepEqual(await second.json(), await first.json());
    assert.deepEqual(calls, [ULID]);
    assert.equal(ledgerOf(root).length, 3);
  });

  test("also works in read_only, and says that nothing was written down", async () => {
    const calls: string[] = [];
    const { client, root, core } = await withModule(() => ({ routes: { abortTurn: { command: abort(calls) } } }));
    await core.life.degrade("write_failed");
    const response = await stopTurn(client, root, randomUUID());
    const { changed, recorded } = (await response.json()) as { changed: boolean; recorded?: boolean };
    assert.deepEqual([response.status, changed, recorded, calls], [200, true, false, [ULID]]);
    await assert.rejects(core.journal.record((tx) => tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: ["A1"], removed: [] } })), { code: "read_only" });
  });
});

describe("jobs", () => {
  /** A job that runs until the test ends it. */
  function held() {
    const done = Promise.withResolvers<void>();
    const started = Promise.withResolvers<JobContext>();
    return { done, started: started.promise, run: (job: JobContext) => { started.resolve(job); return done.promise; } };
  }

  test("wait for a slot, join an equal one, and are shown at each change", async () => {
    const { core: { jobs }, client } = await withModule();
    const stream = await client.stream();
    await stream.until("status");
    const [one, two, other] = [held(), held(), held()];
    // Of the two slots one is taken all the time.
    jobs.start({ kind: "verify_bundle", equal: "a", run: other.run });
    assert.equal(jobs.admit("build", "a", "doc"), undefined);
    const first = jobs.start({ kind: "build", equal: "a", document: "doc", run: one.run });
    assert.equal(jobs.admit("build", "a", "doc"), first);
    const second = jobs.start({ kind: "export", equal: "a", run: two.run });
    assert.deepEqual([jobs.view(first)?.state, jobs.view(second)?.state], ["running", "queued"]);
    (await one.started).progress("writing", 1, 2);
    one.done.resolve();
    await two.started;
    assert.equal(jobs.view(first)?.state, "succeeded");
    assert.equal(jobs.cancel(second), "asked");
    assert.equal((await two.started).signal.aborted, true);
    two.done.reject(new Error("aborted"));
    assert.equal((await stream.until("job", ({ data }) => data.job === second && data.endedAt !== undefined)).data.state, "cancelled");
    assert.deepEqual([jobs.cancel(first), jobs.cancel(ULID)], ["finished", "unknown"]);
    const revisions = stream.frames.flatMap((frame) => (frame.event === "job" && frame.data.job === first ? [frame.data.revision] : []));
    assert.deepEqual(revisions, [1, 2, 3, 4]);
    other.done.resolve();
  });

  test("end before the server does", async () => {
    const { core: { jobs }, stop } = await withModule();
    const job = held();
    jobs.start({ kind: "build", equal: "a", run: job.run });
    const { signal } = await job.started;
    signal.addEventListener("abort", () => job.done.reject(new Error("aborted")));
    await stop();
    assert.equal(signal.aborted, true);
  });
});
