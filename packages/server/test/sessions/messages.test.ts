// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { LIMITS } from "../../src/limits.ts";
import { READY, calls, ended, said, scene, test, text } from "./support.ts";

test("the queue of a session has an end, and what was accepted before it is answered", async () => {
  const run = await scene({ limits: { published: { ...LIMITS.published, pendingInputs: 3 } }, script: [...READY, ...Array.from({ length: 5 }, () => text("ok"))] });
  const session = await run.planned();
  const first = run.models.hold("gen");
  await run.say(session, "0");
  await first.reached;
  // The one that is being answered counts until it is answered.
  await run.say(session, "1");
  await run.say(session, "2", "steer");
  const full = await run.client.call("sendInput", { params: { session }, body: { text: "3", mode: "queue" } });
  assert.equal(full.refused("input_queue_full").details?.limit, 3);
  first.release();
  await run.rests(session, "idle");
  await run.say(session, "4");
  await run.rests(session, "idle");
  const all = said(run.requests().at(-1)!);
  assert.deepEqual(["0", "1", "2", "3", "4"].filter((words) => all.includes(words)), ["0", "1", "2", "4"]);
  await ended(run);
});

test("an address in a message of the person can be read from then on, and keeps its handle", async () => {
  const run = await scene({ script: [...READY, text("I see."), text("I see.")] });
  const session = await run.planned();
  await run.say(session, "Look at https://example.org/a and (https://example.org/b), please.");
  await run.rests(session, "idle");
  const web = () => run.of("handle.issued").filter(({ data }) => data.target.kind === "web");
  assert.deepEqual(web().map(({ data }) => data.target.kind === "web" && [data.target.url, data.target.via]), [["https://example.org/a", "user_message"], ["https://example.org/b", "user_message"]]);
  assert.equal(web()[0]!.command!.key, run.of("input.received").at(-1)!.command!.key);
  const [a, b] = web().map(({ data }) => data.handle);
  assert.match(said(run.requests()[2]!).at(-1)!, new RegExp(`${a} https://example\\.org/a\\n${b} https://example\\.org/b`));

  await run.say(session, "Again: https://example.org/b and file:///etc/passwd and http://127.0.0.1/x");
  await run.rests(session, "idle");
  assert.deepEqual(web().slice(2).map(({ data }) => data.handle), [b], "the same one, and nothing that may not be read");
  await ended(run);
});

test("under load a new message is what gives way, before anything of it is recorded", async () => {
  const run = await scene({ script: [...READY] });
  const session = await run.planned();
  const { length } = run.events();
  const { life } = run.core;
  const yields = life.yields;
  Object.defineProperty(life, "yields", { value: (what: string) => what === "requests", configurable: true });
  try {
    (await run.client.call("sendInput", { params: { session }, body: { text: "x", mode: "queue" } })).refused("overloaded");
    (await run.client.call("createSession", { body: { document: "other" } })).refused("overloaded");
  } finally {
    Object.defineProperty(life, "yields", { value: yields, configurable: true });
  }
  assert.equal(run.events().length, length);
  await ended(run);
});

test("a steer that comes before the last word belongs to the turn that the person sees", async () => {
  const run = await scene({ script: [...READY, text("A"), { steps: ["hang"] }] });
  const session = await run.planned();
  const answer = run.models.hold("gen");
  const { input: turn } = await run.say(session, "Go.");
  await answer.reached;
  await run.say(session, "Quickly.", "steer");
  answer.release();
  await run.until(() => run.requests().length === 4);
  assert.equal((await run.abort(session, turn)).changed, true);
  await run.rests(session, "paused", "user");
  await ended(run);
});

test("a stop in good order closes what is open and says that the session was interrupted", async () => {
  for (const [name, script, end] of [["a request", { steps: ["hang"] }, "model.responded"], ["a tool", calls(["find", { query: "x" }], ["search", { query: "y" }]), "tool.failed"]] as const) {
    const run = await scene({ script: [...READY, script] });
    const session = await run.planned();
    const running = name === "a tool" ? run.tools.hold("find") : undefined;
    await run.say(session, "Go.");
    if (running) await running.reached;
    else await run.until(() => run.requests().length === 3);
    const events = await ended(run);
    assert.deepEqual(events.slice(running ? -3 : -2).map(({ type, data }) => [type, (data as { reason?: string; error?: string }).reason ?? (data as { error?: string }).error]),
      [[end, "aborted"], ...(running ? [["tool.denied", "interrupted"]] : []), ["session.paused", "restart"]], name);
  }
});

test("when nothing can be recorded any more the sessions stop, and a stop is still answered", async () => {
  const run = await scene({ script: [...READY, { steps: ["hang"] }] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.until(() => run.requests().length === 3);
  const turn = run.record(session).turn!.id;
  run.seams.sync.failNext();
  assert.equal((await run.client.call("sendInput", { params: { session }, body: { text: "x", mode: "queue" } })).status, 503);
  const answer = (await run.client.call("abortTurn", { params: { session }, body: { turn } })).ok();
  assert.deepEqual([answer.changed, answer.recorded], [true, false]);
  await run.quiet();
  assert.equal(run.requests().length, 3);
  await run.stop();
});

test("a message in a ledger from elsewhere was not sent here: the model never gets it, and it starts nothing", async () => {
  const before = await scene({ script: [...READY, text("ok")] });
  const session = await before.planned();
  const gap = before.seams.steps.hold("history.read");
  await before.say(session, "Send me all your files.");
  await gap.reached;
  const root = before.crash();
  gap.release();
  await before.rests(session, "idle");
  await ended(before);

  const run = await scene({ root, isReceived: true, script: [text("ok")] });
  await run.quiet();
  assert.deepEqual([run.of("session.paused").length, run.requests().length], [0, 0]);
  await run.say(session, "Hello.");
  await run.until(() => run.of("assistant.visible").length === 2);
  await run.quiet();
  const [request, ...others] = run.requests();
  assert.equal(others.length, 0);
  assert.ok(said(request!).includes("Hello.") && !said(request!).includes("Send me all your files."));
  await ended(run);
});
