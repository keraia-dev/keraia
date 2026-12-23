// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { type Scene, READY, always, calls, ended, said, scene, scriptedTools, test, text } from "./support.ts";

const create = (run: Scene, body = {}) => run.client.call("createSession", { body: { document: "review", ...body } });
const count = (run: Scene, words: string, from = 0): number => run.of("model.requested").slice(from).flatMap(({ data }) => data.inputs ?? []).filter((hash) => texts.get(hash) === words).length;
const texts = new Map<string, string>();
async function learn(run: Scene): Promise<void> { for (const { hash, data } of run.of("input.received")) texts.set(hash, await run.text(data.text)); }

test("RUN-19 of two creations at once one begins a session, and the other learns which", async () => {
  const run = await scene();
  const answers = await Promise.all([create(run), create(run)]);
  assert.deepEqual(answers.map(({ status }) => status).toSorted(), [201, 409]);
  const session = answers.find(({ status }) => status === 201)!.ok().session.session;
  assert.equal(answers.find(({ status }) => status === 409)!.refused("session_active").details?.session, session);
  assert.equal(run.of("session.started").length, 1);
  (await create(run)).refused("session_active");
  await ended(run);
});

test("RUN-19 of two continuations at once one wins", async () => {
  const run = await scene({ script: [...READY] });
  const session = await run.planned();
  const answers = await Promise.all([create(run, { continues: session }), create(run, { continues: session })]);
  assert.deepEqual(answers.map(({ status }) => status).toSorted(), [201, 409]);
  const next = answers.find(({ status }) => status === 201)!.ok().session;
  assert.equal(answers.find(({ status }) => status === 409)!.refused("branch_changed").details?.branch, next.session);
  assert.deepEqual([next.continues, next.branch, run.of("session.started").length, run.of("session.ended").length], [session, next.session, 2, 1]);
  assert.equal(run.of("session.ended")[0]!.command!.key, run.of("session.started")[1]!.command!.key);
  await ended(run);
});

test("RUN-19 a session that goes on takes the waiting messages along, after the last end of the old one", async () => {
  const run = await scene({ tools: scriptedTools({ deaf: ["shell"] }), script: [...READY, calls(["shell", { command: "sleep 9" }], ["find", { query: "x" }]), ...always(text("ok"), 4)] });
  const session = await run.planned();
  const shell = run.tools.hold("shell");
  await run.say(session, "Go.");
  await shell.reached;
  await run.say(session, "Q1");
  await run.say(session, "S1", "steer");
  const going = create(run, { continues: session, roles: { generator: "other" } });
  await run.quiet();
  assert.equal(run.of("session.started").length, 1, "the command still runs");
  shell.release();
  const next = (await going).ok().session;
  assert.deepEqual(next.pendingInputs.map(({ text: words }) => words), ["Q1", "S1"]);
  await run.rests(next.session, "idle");
  await run.rests(session, "ended");
  const [end] = run.of("session.ended");
  assert.ok(run.events().filter((event) => event.session === session).every(({ seq }) => seq <= end!.seq), "nothing of the old session comes later");
  assert.deepEqual([run.of("tool.failed").at(-1)!.data.reason, run.of("tool.denied").at(-1)!.data.reason], ["aborted", "interrupted"]);
  const [first] = run.models.requests("other");
  assert.match(said(first!)[0]!, /^Summary by the kernel[\s\S]*Go\./);
  assert.deepEqual(said(first!).slice(1), ["Q1", "S1"]);
  await learn(run);
  for (const words of ["Q1", "S1"]) assert.equal(count(run, words), 1);
  await ended(run);
});

test("RUN-19 a continuation that is refused at the last moment lets the old session go on", async () => {
  const run = await scene({ script: [...READY, calls(["find", { query: "x" }]), ...always(text("ok"), 4)] });
  const session = await run.planned();
  const gen = run.models.hold("gen");
  await run.say(session, "Go.");
  await gen.reached;
  (await create(run, { continues: session, roles: { generator: "nobody" } })).refused("not_configured");
  gen.release();
  await run.rests(session, "idle");
  assert.equal(run.of("model.requested").length, 4);
  await ended(run);
});

test("RUN-19 two messages to an idle session in one moment are one turn after the other", async () => {
  const run = await scene({ script: [...READY, ...always(text("ok"), 4)] });
  const session = await run.planned();
  await Promise.all([run.say(session, "one"), run.say(session, "two")]);
  await run.rests(session, "idle");
  assert.deepEqual(run.of("model.requested").slice(2).map(({ data }) => data.inputs?.length), [1, 1]);
  await ended(run);
});

test("RUN-19 a message that nobody has read before the server died is delivered once", async () => {
  const before = await scene({ script: [...READY, text("ok")] });
  const session = await before.planned();
  const gap = before.seams.steps.hold("history.read");
  await before.say(session, "Go.");
  await gap.reached;
  const root = before.crash();
  gap.release();
  await before.rests(session, "idle");
  await ended(before);
  const run = await scene({ root, script: always(text("ok"), 4) });
  await run.rests(session, "paused", "restart");
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  await learn(run);
  assert.deepEqual([count(run, "Go."), run.requests().length], [1, 1]);
  await ended(run);
});

test("RUN-19 what is not a session of the document cannot be continued", async () => {
  const run = await scene({ script: [...READY] });
  const session = await run.planned();
  for (const [document, continues] of [["review", "01J00000000000000000000000"], ["other", session]]) (await create(run, { document, continues })).refused("invalid_request");
  (await run.client.call("sendInput", { params: { session: "01J00000000000000000000000" }, body: { text: "x", mode: "queue" } })).refused("not_found");
  await run.create({ continues: session });
  for (const refused of [await run.client.call("sendInput", { params: { session }, body: { text: "x", mode: "queue" } }), await run.client.call("resumeSession", { params: { session } })]) refused.refused("session_ended");
  await ended(run);
});
