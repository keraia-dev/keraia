// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { Hold } from "../support/steps.ts";
import { READY, STATEMENT, calls, ended, scene, test, text, turnOf, wrote } from "./support.ts";

test("RUN-14 a stop for a turn that has ended does not touch the next one", async () => {
  const run = await scene({ script: [...READY, text("One."), text("Two.")] });
  const session = await run.planned();
  const first = run.models.hold("gen");
  await run.say(session, "one");
  await first.reached;
  const seen = turnOf(run, session)!;
  await run.say(session, "two");
  first.release();
  await run.until(() => run.of("assistant.visible").length === 2);
  const second = run.seams.steps.hold("response.append");
  await second.reached;
  assert.notEqual(turnOf(run, session), seen);
  assert.equal((await run.abort(session, seen)).changed, false);
  second.release();
  await run.rests(session, "idle");
  assert.deepEqual([run.of("session.paused").length, run.of("assistant.visible").length], [0, 3]);
  // And nothing runs now.
  assert.equal((await run.abort(session, seen)).changed, false);
  await ended(run);
});

test("RUN-14 a stop between two steps of a turn stops the turn, and two stops are one pause", async () => {
  const run = await scene({ script: [...READY, calls(["find", { query: "1" }]), calls(["find", { query: "2" }]), text("Done.")] });
  const session = await run.planned();
  let gap!: Hold;
  run.once("tool.completed", () => { gap = run.seams.steps.hold("history.read"); });
  await run.say(session, "Go.");
  await run.until(() => run.of("tool.completed").length === 2);
  await gap.reached;
  const turn = turnOf(run, session)!;
  const answers = await Promise.all([run.abort(session, turn), run.abort(session, turn)]);
  assert.deepEqual(answers.map(({ changed }) => changed).toSorted(), [false, true]);
  const requested = run.of("model.requested").length;
  gap.release();
  await run.rests(session, "paused", "user");
  assert.deepEqual([run.of("model.requested").length, run.of("session.paused").length], [requested, 1]);
  await ended(run);
});

test("RUN-14 a tool commit is there with its end, or it is not there and the call was stopped", async () => {
  for (const [step, isWritten] of [["tool.end", false], ["history.read", true]] as const) {
    const run = await scene({ script: [...READY, calls(wrote(STATEMENT)), text("Done.")] });
    const session = await run.planned();
    const gen = run.models.hold("gen");
    await run.say(session, "Go.");
    await gen.reached;
    const gap = run.seams.steps.hold(step);
    gen.release();
    await gap.reached;
    await run.abort(session);
    gap.release();
    await run.rests(session, "paused", "user");
    assert.equal(run.of("claim.asserted").length, isWritten ? 2 : 0, step);
    assert.deepEqual(run.events().filter(({ type }) => /^tool\.(completed|failed)$/.test(type)).slice(1).map(({ type }) => type), [isWritten ? "tool.completed" : "tool.failed"]);
    await ended(run);
  }
});

test("RUN-14 a question stays open, whatever turn the stop names", async () => {
  const run = await scene({ script: [...READY, calls(["escalate", { kind: "question", message: "Which?" }])] });
  const session = await run.planned();
  const gen = run.models.hold("gen");
  await run.say(session, "Go.");
  await gen.reached;
  const turn = turnOf(run, session)!;
  gen.release();
  await run.rests(session, "paused", "escalation");
  assert.equal((await run.abort(session, turn)).changed, false);
  assert.equal(run.of("session.paused").length, 1);
  await ended(run);
});
