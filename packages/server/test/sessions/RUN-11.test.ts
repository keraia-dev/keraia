// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { FauxTurn } from "@keraia/providers";
import { defineProvider, toolEvent } from "../../../providers/src/stream.ts";
import { type Scene, READY, STATEMENT, calls, ended, said, scene, test, text, wrote } from "./support.ts";

const PARTIAL = "Ten words that nobody will ever read again, I am sure";

/** Stops the session in the middle of an answer and lets it go on. */
async function stopped(broken: FauxTurn, step?: string): Promise<{ run: Scene; session: string }> {
  const run = await scene({ script: [...READY, broken, text("Again.")] });
  const session = await run.planned();
  const gap = step === undefined ? undefined : run.seams.steps.hold(step);
  await run.say(session, "Go.");
  if (gap) await gap.reached;
  else await run.until(() => run.of("model.requested").length === 3 && run.requests().length === 3);
  assert.equal((await run.abort(session)).changed, true);
  gap?.release();
  await run.rests(session, "paused", "user");
  return { run, session };
}

const lastAnswer = (run: Scene) => run.of("model.responded").at(-1)!;

for (const [name, steps] of [["before the first word", ["hang"]], ["in the text", [...PARTIAL.split(" ").map((word) => ({ text: `${word} ` })), "hang"]]] as [string, FauxTurn["steps"]][]) {
  test(`RUN-11 a stop ${name} is recorded first, and the next request has a note and none of the text`, async () => {
    const { run, session } = await stopped({ steps });
    const pause = run.of("session.paused").at(-1)!;
    const end = lastAnswer(run);
    assert.ok(pause.seq < end.seq);
    assert.deepEqual([pause.data.reason, end.data.outcome, end.data.outcome === "error" && end.data.error], ["user", "error", "aborted"]);
    assert.equal(end.data.usage, undefined, "nobody knows what it cost, and that is not nothing");
    assert.equal(run.of("assistant.visible").length, 1);

    (await run.client.call("resumeSession", { params: { session } })).ok();
    await run.rests(session, "idle");
    const again = said(run.requests().at(-1)!);
    assert.ok(!again.join("\n").includes("Ten words"));
    assert.equal(again.filter((words) => words.includes("Your last answer was interrupted")).length, 1);
    assert.equal(again.filter((words) => words === "Go.").length, 1);
    await ended(run);
  });
}

test("RUN-11 an answer that was complete before the stop and recorded after it is evidence, and nothing it asks for is done", async () => {
  const { run, session } = await stopped(calls(wrote(STATEMENT)), "response.append");
  const end = lastAnswer(run);
  assert.equal(end.data.outcome, "ok");
  assert.ok(run.of("session.paused").at(-1)!.seq < end.seq);
  assert.deepEqual([run.of("tool.called").length, run.of("claim.asserted").length], [1, 0]);
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  const again = run.requests().at(-1)!;
  assert.ok(!said(again).join("\n").includes("write_section"));
  assert.match(said(again).join("\n"), /Your last answer was interrupted/);
  await ended(run);
});

test("RUN-11 an answer that was recorded before the stop stands, and its calls do not run", async () => {
  const { run, session } = await stopped({ steps: [{ text: "I write now." }, ...calls(wrote(STATEMENT), ["find", { query: "x" }]).steps] }, "tool.start");
  assert.ok(lastAnswer(run).seq < run.of("session.paused").at(-1)!.seq);
  assert.deepEqual(run.of("tool.denied").map(({ data }) => data.reason), ["interrupted", "interrupted"]);
  assert.deepEqual([run.tools.ran, run.of("claim.asserted")], [[], []]);
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  assert.ok(said(run.requests().at(-1)!).includes("I write now.[write_section][find]"), "it is part of the history");
  await ended(run);
});

test("RUN-11 a provider that does not listen may go on sending: nothing of it is recorded", async () => {
  const waiting = Promise.withResolvers<void>();
  const sent: string[] = [];
  // It never looks at the signal, and sends a whole section after the stop.
  const deaf = defineProvider({ provider: "faux", model: "gen-1", capabilities: { tools: true, structured_output: "json_schema", context_window: 200_000, max_output: 8_000 } }, async function* () {
    yield { type: "response_meta", model: "gen-1", responseId: "late" };
    await waiting.promise;
    sent.push("late");
    yield toolEvent({ id: "t1", name: "write_section", json: JSON.stringify(wrote(STATEMENT)[1]) }, "tool_use");
    yield { type: "stop", reason: "tool_use", raw: "{}" };
  });
  const run = await scene({ script: READY, wrap: (models) => ({ ...models, open: (name) => (models.requests(name).length < 2 ? models.open(name) : deaf) }) });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.until(() => run.of("model.requested").length === 3);
  assert.equal((await run.abort(session)).changed, true);
  await run.until(() => run.of("model.responded").length === 3);
  await run.rests(session, "paused", "user");
  const { length } = run.events();
  waiting.resolve();
  await run.until(() => sent.length === 1);
  await run.quiet();
  assert.equal(run.events().length, length);
  assert.deepEqual([lastAnswer(run).data.outcome, run.of("claim.asserted").length], ["error", 0]);
  await ended(run);
});
