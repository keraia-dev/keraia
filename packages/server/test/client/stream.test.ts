// SPDX-License-Identifier: AGPL-3.0-only

// The client's half of cases of STREAM: what the server announces is worth only what a client makes of it.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ClientError } from "../../src/client/problem.ts";
import { Wire, refusalOf, requestOf } from "../../src/client/wire.ts";
import { ManualClock } from "../support/seams.ts";
import { CLAIM, affected, claimWith, encode, example, pathOf, scripted } from "./scripted.ts";
import { follow, meanwhile, seqs, sleep, upTo } from "./support.ts";

describe("following", () => {
  test("STREAM-04 a claim whose checks still run is pending, whatever it was before", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("verified"));
    const { client, live, until } = follow(server.root);
    const claim = client.view("getClaim", { claim: CLAIM });
    await live();
    await until("the claim", () => !claim.isOutdated);
    server.bodies.set(pathOf(CLAIM), () => claimWith("pending", { version: 2 }));
    server.record("claim.revised", { claim: CLAIM }, { affected: { claims: [{ ...affected("pending")["claims"][0], version: 2 }], more: false } });
    await until("the event", () => client.label(CLAIM)!.version === 2);
    assert.equal(client.label(CLAIM)!.label, "pending");
    await until("the claim again", () => !claim.isOutdated);
    assert.equal(claim.body!.label, "pending");
  });

  test("STREAM-07 another ledger: nothing that was known stays, the person is told, and the client begins anew", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("verified"));
    const seen = follow(server.root);
    const { client, live, until } = seen;
    const claim = client.view("getClaim", { claim: CLAIM });
    await live();
    await until("the claim", () => !claim.isOutdated);
    server.streams[0]!.send("session", { session: "s", state: "idle" });
    await until("the session", () => client.sessions.size === 1);

    await server.close();
    server.ledger.splice(2);
    server.bodies.delete(pathOf(CLAIM));
    let isRefused = false;
    server.answers.set("/v1/events", () => {
      if (isRefused) return undefined;
      isRefused = true;
      return { status: 409, body: { error: { code: "history_diverged", message: "", applied: "no", requestId: "", details: { head: server.head } } } };
    });
    await server.restart();
    await until("another beginning", () => seen.replaced === 1 && client.phase === "live", 20);
    assert.deepEqual([client.label(CLAIM), claim.body, client.sessions.size, client.cursor], [undefined, undefined, 0, server.head]);
    await until("the claim", () => claim.problem?.code === "not_found");
  });

  test("STREAM-07 a ledger that is another one each time is not followed for ever", async () => {
    const server = await scripted();
    server.answers.set("/v1/events", () => ({ status: 409, body: { error: { code: "history_diverged", message: "", applied: "no", requestId: "" } } }));
    const { client, until } = follow(server.root);
    await until("the end", () => client.phase === "failed", 20);
    assert.deepEqual([client.problem!.code, server.count("/v1/events")], ["history_diverged", 3]);
  });

  test("a server that computes labels by other rules after an update: what it said before is void", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("verified"));
    const { client, live, until, ...seen } = follow(server.root);
    const claim = client.view("getClaim", { claim: CLAIM });
    await live();
    await until("the claim", () => !claim.isOutdated);
    const { cursor } = client;
    // Nothing was recorded, so only `hello` can say it.
    server.bodies.set(pathOf(CLAIM), () => claimWith("rejected"));
    await server.restart({ projection: "label@2+render@1" });
    await until("the new label", () => client.phase === "live" && claim.body?.label === "rejected" && !claim.isOutdated, 20);
    assert.deepEqual([client.cursor, client.label(CLAIM)!.label, seen.replaced], [cursor, "rejected", 0]);
  });

  test("STREAM-08 an event of a type nobody knows is handed over like any other, and a frame of an unknown kind is passed over", async () => {
    const server = await scripted();
    const seen = follow(server.root);
    await seen.live();
    server.streams[0]!.send("weather", { rain: true });
    server.record("claim.reviewed_by_committee", { claim: CLAIM });
    server.record("handle.issued", { handle: "q:00009", kind: "search" });
    await seen.until("both events", () => seen.events.length === 2);
    assert.deepEqual([seqs(seen), seen.client.phase, server.streams.length], [[3, 4], "live", 1]);
  });

  test("STREAM-18 a heartbeat that names an event which did not arrive: the client takes it from where it is", async () => {
    const server = await scripted();
    const seen = follow(server.root);
    await seen.live();
    server.streams[0]!.isLive = false;
    server.record("handle.issued", { handle: "q:00009", kind: "search" });
    const from = seen.clock.monotonic();
    server.streams[0]!.send("heartbeat", { head: server.head, at: "" });
    await seen.until("the event", () => seen.events.length === 1 && seen.client.phase === "live", 20);
    assert.ok(seen.clock.monotonic() - from < 30_000, "it was the heartbeat, and not the silence after it");
    assert.equal(server.streams.length, 2);
    assert.equal(server.streams[1]!.after, server.ledger[2]!.id);
  });

  test("STREAM-18 the same hole three times at the same place is said, and not tried for ever", async () => {
    const server = await scripted();
    server.onStream = (stream) => {
      server.hello(stream);
      stream.send("ledger", { ...server.ledger[2]!.data, seq: 5 }, "5.0000000000000000");
    };
    const seen = follow(server.root, { after: "start" });
    await seen.until("the end", () => seen.client.phase === "failed", 20);
    assert.deepEqual([seen.client.problem!.code, server.streams.length, seen.events.length], ["gap", 3, 0]);
  });

  test("STREAM-22 a question that was answered in one window is closed in the other", async () => {
    const server = await scripted();
    const session = example("getSession", "sessionAwaitingPlan");
    const id = session["session"];
    let isAnswered = false;
    server.bodies.set(`/v1/sessions/${id}`, () => (isAnswered ? { ...session, state: "running", awaiting: null } : session));
    server.bodies.set(`/v1/plans/${session["awaiting"].plan}`, () => ({}));
    server.present = [{ event: "session", data: { session: id, state: "paused", pausedFor: "plan_confirmation" } }];
    server.answers.set(`/v1/plans/${session["awaiting"].plan}/confirm`, () => {
      isAnswered = true;
      const cursor = server.record("plan.confirmed", { plan: session["awaiting"].plan }, { session: id });
      for (const stream of server.streams) stream.send("session", { session: id, state: "running" });
      return { body: { changed: true, cursor } };
    });
    const [here, there] = [follow(server.root), follow(server.root)];
    for (const seen of [here, there]) await seen.until("the question", () => seen.client.questions.size === 1);
    assert.equal((await here.client.send("confirmPlan", { params: { plan: session["awaiting"].plan } })).state, "done");
    for (const seen of [here, there]) await seen.until("the end of the question", () => seen.client.questions.size === 0);
    assert.deepEqual([there.closed.length, there.asked.length], [1, 1]);
  });

  test("STREAM-25 another branch of the document: everything that shows the document is read again", async () => {
    const server = await scripted();
    const document = "retrieval-grounding";
    let branch = "a";
    server.bodies.set(`/v1/documents/${document}`, () => ({ ...example("getDocument", "document"), branch }));
    server.bodies.set(`/v1/documents/${document}/render`, () => ({ ...example("renderDocument", "render"), branch }));
    const { client, live, until } = follow(server.root);
    const views = [client.view("getDocument", { document }), client.view("renderDocument", { document, view: "terminal" })];
    await live();
    await until("both", () => views.every(({ isOutdated }) => !isOutdated));
    branch = "b";
    server.record("document.branch_selected", { document, branch }, { affected: { claims: [], more: true } });
    await until("both again", () => views.every(({ body, isOutdated }) => !isOutdated && (body as { branch?: string }).branch === "b"));
  });

  test("ETag: an answer that has not changed costs no body and counts as new", async () => {
    const server = await scripted();
    server.answers.set(pathOf(CLAIM), ({ headers }) => (headers["if-none-match"] === '"one"' ? { status: 304, body: "" } : { body: { ...claimWith("verified"), cursor: server.head }, headers: { ETag: '"one"' } }));
    const { client, live, until } = follow(server.root);
    const claim = client.view("getClaim", { claim: CLAIM });
    await live();
    await until("the claim", () => !claim.isOutdated);
    server.record("claim.parked", { claim: CLAIM });
    await until("the event", () => claim.isOutdated);
    await until("the answer", () => !claim.isOutdated);
    assert.deepEqual([server.count(pathOf(CLAIM)), claim.body!.label], [2, "verified"]);
  });

  test("a bunch of events costs one reading, and a view that was closed none", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("verified"));
    const seen = follow(server.root);
    const [claim, closed] = [seen.client.view("getClaim", { claim: CLAIM }), seen.client.view("getClaim", { claim: CLAIM })];
    await seen.live();
    await seen.until("both", () => !claim.isOutdated && !closed.isOutdated);
    closed.close();
    const count = server.count(pathOf(CLAIM));
    for (let n = 0; n < 50; n++) server.record("claim.parked", { claim: CLAIM });
    await seen.until("the events", () => seen.events.length === 50 && !claim.isOutdated);
    assert.ok(server.count(pathOf(CLAIM)) - count <= 2, String(server.count(pathOf(CLAIM)) - count));
  });

  test("a job whose last frame was lost with the connection is found out about afterwards", async () => {
    const server = await scripted();
    const job = example("getJob", "job");
    let state = "running";
    server.bodies.set(`/v1/jobs/${job["job"]}`, () => ({ ...job, state }));
    const { client, live, until } = follow(server.root);
    await live();
    let end: string | undefined;
    void client.finished(job["job"]).then((made) => { end = made.state; });
    await until("the first look", () => server.count(`/v1/jobs/${job["job"]}`) === 1);
    server.streams[0]!.end();
    await until("the second look", () => server.count(`/v1/jobs/${job["job"]}`) === 2, 20);
    // This time the connection ends before there is an answer.
    const held = server.hold(`/v1/jobs/${job["job"]}`);
    server.streams.at(-1)!.end();
    await until("the third look", () => held.waiting.length === 1, 20);
    held.stop();
    state = "succeeded";
    await server.restart();
    await until("the end of the job", () => end !== undefined, 20);
    assert.equal(end, "succeeded");
    await assert.rejects(client.finished("01MAHKGZHMSWG70EAE6Z6PHWHX"), { code: "not_found" });
  });

  test("a mistake in the program that uses the library is not taken for a quiet server", async () => {
    const server = await scripted();
    const seen = follow(server.root, { onEvent() { throw new Error("canary"); } });
    await seen.live();
    server.record("handle.issued", { handle: "q:00009", kind: "search" });
    await seen.until("the end", () => seen.client.phase === "failed");
    assert.match(seen.client.problem!.message, /canary/);
    assert.equal(seen.client.cursor, server.ledger[2]!.id, "the event was not applied");

    const other = follow(server.root, { onChange() { if (other.client.phase === "live") throw new Error("canary"); } });
    await other.until("the end", () => other.client.phase === "failed");
    assert.match(other.client.problem!.message, /canary/);
  });

  test("a client that a listener closes hands over nothing more", async () => {
    const server = await scripted();
    const seen = follow(server.root, { after: "start", onEvent: () => { seen.client.close(); } });
    await seen.until("the end", () => seen.client.phase === "closed");
    await meanwhile(seen.clock, 50, 100);
    assert.deepEqual([seen.events.length, seen.client.cursor], [1, server.ledger[0]!.id]);
  });

  test("a server of another folder is never used", async () => {
    const server = await scripted();
    server.health = { project: { ...example("getHealth", "health")["project"], root: "/elsewhere" } };
    const { client, until } = follow(server.root);
    await until("the end", () => client.phase === "failed");
    assert.deepEqual([client.problem!.code, server.asked.length], ["wrong_project", 1]);
  });

  test("a closed client asks nothing any more and ends what waits", async () => {
    const server = await scripted();
    const { client, clock, live } = follow(server.root);
    await live();
    const waiting = client.until(() => false);
    client.close();
    await assert.rejects(waiting, ClientError);
    await assert.rejects(client.read("getProject"), ClientError);
    const { length } = server.asked;
    await meanwhile(clock, 50, 1_000);
    assert.equal(server.asked.length, length);
    assert.ok(server.streams[0]!.isOver);
  });
});

describe("one request", () => {
  const clock = new ManualClock();
  const wire = new Wire("keraia-test/0", clock);

  test("why there is no answer: nobody listens, nothing came in time, or the connection broke", async () => {
    const folder = mkdtempSync(join(tmpdir(), "krc-"));
    const plain = join(folder, "plain");
    writeFileSync(plain, "");
    for (const path of [join(folder, "missing"), plain]) assert.deepEqual(await wire.ask(path, requestOf("getHealth"), 1_000), { kind: "none", why: "refused" });

    const server = await scripted();
    const socket = join(server.root, ".keraia/run/server.sock");
    server.answers.set("/v1/health", () => ({ lost: true }));
    assert.deepEqual(await wire.ask(socket, requestOf("getHealth"), 1_000), { kind: "none", why: "cut" });
    server.answers.set("/v1/health", () => new Promise(() => {}));
    const asked = wire.ask(socket, requestOf("getHealth"), 1_000);
    await sleep(20);
    clock.advance(1_000);
    assert.deepEqual(await asked, { kind: "none", why: "silent" });
    server.answers.set("/v1/health", () => ({ body: "{\"half\":" }));
    assert.deepEqual(await wire.ask(socket, requestOf("getHealth"), 1_000), { kind: "none", why: "cut" });
  });

  test("the path and the query of an operation, with what has to be encoded", () => {
    assert.deepEqual(requestOf("getSource", { source: "doi:10.5555/a b" }), { method: "GET", path: "/v1/sources/doi%3A10.5555%2Fa%20b" });
    assert.equal(requestOf("listQueue", { document: "a&b", kind: undefined }).path, "/v1/queue?document=a%26b");
  });

  test("an error without a word about the command is read by its code, and one that nobody knows is no answer", () => {
    const { error } = refusalOf(422, JSON.stringify({ error: { code: "invalid_request", message: "", requestId: "" } })) as { error: { applied: string } };
    assert.equal(error.applied, "no");
    assert.deepEqual(refusalOf(500, encode("x", {})), { kind: "none", why: "cut" });
    assert.deepEqual(refusalOf(500, JSON.stringify({ error: { code: "new", message: "" } })), { kind: "none", why: "cut" });
  });
});

test("a client that begins at the start gets the whole ledger as history", async () => {
  const server = await scripted();
  const seen = follow(server.root, { after: "start" });
  await seen.live();
  assert.deepEqual(seqs(seen), upTo(2));
  assert.ok(seen.events.every(({ isNow }) => !isNow));
});
