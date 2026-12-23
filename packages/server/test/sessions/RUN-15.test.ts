// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { type Scene, READY, always, calls, ended, said, scene, scriptedTools, test, text } from "./support.ts";

/** S1 and Q1 wait while a command that does not listen is being stopped. */
async function stopping(): Promise<{ run: Scene; session: string; release(): void }> {
  const run = await scene({ tools: scriptedTools({ deaf: ["shell"] }), script: [...READY, calls(["shell", { command: "sleep 9" }]), ...always(text("ok"), 5)] });
  const session = await run.planned();
  const shell = run.tools.hold("shell");
  await run.say(session, "Go.");
  await shell.reached;
  await run.say(session, "Q1");
  await run.say(session, "S1", "steer");
  assert.equal((await run.abort(session)).changed, true);
  return { run, session, release: shell.release };
}
const newIn = (run: Scene, from: number): string[][] => {
  const wanted = new Set(["Q1", "S1", "new"]);
  const known = new Set<string>();
  return run.requests().slice(from).map((request) => said(request).filter((words) => wanted.has(words) && !known.has(words) && known.add(words)));
};

test("RUN-15 what waits survives a stop, nothing starts by itself, and the next request waits for the last end", async () => {
  const { run, session, release } = await stopping();
  await run.say(session, "new");
  await run.quiet();
  assert.equal(run.of("model.requested").length, 3, "the command still runs");
  release();
  await run.rests(session, "idle");
  const end = run.of("tool.failed").at(-1)!;
  assert.equal(end.data.reason, "aborted");
  assert.ok(run.of("model.requested")[3]!.seq > end.seq);
  assert.deepEqual(newIn(run, 3), [["S1", "new"], ["Q1"]]);
  await ended(run);
});

test("RUN-15 without a word nothing goes on, and a resume brings the steer first", async () => {
  const { run, session, release } = await stopping();
  release();
  await run.rests(session, "paused", "user");
  assert.equal(run.of("model.requested").length, 3);
  assert.equal(run.record(session).waiting.length, 2);
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  assert.deepEqual(newIn(run, 3), [["S1"], ["Q1"]]);
  await ended(run);
});

test("RUN-15 the same after a restart in between", async () => {
  const { run: before, session, release } = await stopping();
  const root = before.crash();
  release();
  await before.rests(session, "paused", "user");
  await ended(before);
  const run = await scene({ root, script: always(text("ok"), 5) });
  await run.rests(session, "paused");
  assert.equal(run.of("model.requested").length, 3);
  await run.say(session, "new");
  await run.rests(session, "idle");
  assert.deepEqual(newIn(run, 0), [["S1", "new"], ["Q1"]]);
  await ended(run);
});

test("RUN-15 a message right behind the stop starts a new turn, and no call of the stopped answer runs in it", async () => {
  const run = await scene({ script: [...READY, calls(["find", { query: "x" }], ["search", { query: "y" }]), text("ok")] });
  const session = await run.planned();
  const start = run.seams.steps.hold("tool.start");
  await run.say(session, "Go.");
  await start.reached;
  assert.equal((await run.abort(session)).changed, true);
  await run.say(session, "Something else.");
  assert.notEqual(run.record(session).pause?.reason, "user", "it goes on, and both calls are still open");
  start.release();
  await run.rests(session, "idle");
  assert.deepEqual([run.tools.ran, run.of("tool.denied").map(({ data }) => data.reason)], [[], ["interrupted", "interrupted"]]);
  assert.ok(said(run.requests().at(-1)!).includes("Something else."));
  await ended(run);
});

test("RUN-15 a stop that comes while a request is put together: it is not sent", async () => {
  const run = await scene({ script: [...READY, text("ok")] });
  const session = await run.planned();
  const gap = run.seams.steps.hold("history.read");
  await run.say(session, "Go.");
  await gap.reached;
  assert.equal((await run.abort(session)).changed, true);
  await run.say(session, "Something else.");
  gap.release();
  await run.rests(session, "idle");
  // The first message was never asked about, so it is what the session goes on with.
  assert.equal(run.requests().length, 3);
  await ended(run);
});

test("RUN-15 a pause that somebody else records while a request is put together: it is not sent", async () => {
  const run = await scene({ script: [...READY, text("ok")] });
  const session = await run.planned();
  const gap = run.seams.steps.hold("history.read");
  await run.say(session, "Go.");
  await gap.reached;
  await run.core.journal.record((tx) => { tx.append({ type: "session.paused", actor: KERNEL_ACTOR, session, data: { reason: "user" } }); });
  gap.release();
  await run.rests(session, "paused", "user");
  await run.quiet();
  assert.equal(run.requests().length, 2);
  await ended(run);
});
