// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { type Scene, READY, always, ended, said, scene, text, test } from "./support.ts";

const hashOf = (run: Scene, input: string): string => run.events().find(({ id }) => id === input)!.hash;
const inputsOf = (run: Scene): string[][] => run.of("model.requested").map(({ data }) => [...data.inputs ?? []]);

test("RUN-02 a message that comes after the history was read waits for the next request", async () => {
  const run = await scene({ script: [...READY, text("A"), text("B")] });
  const session = await run.planned();
  const gap = run.seams.steps.hold("history.read");
  const first = await run.say(session, "first");
  await gap.reached;
  const second = await run.say(session, "second", "steer");
  gap.release();
  await run.rests(session, "idle");
  assert.deepEqual(inputsOf(run).slice(-2), [[hashOf(run, first.input)], [hashOf(run, second.input)]]);
  const [, , one, two] = run.requests();
  assert.ok(!said(one!).includes("second"), "the list and the request say the same");
  assert.ok(said(two!).includes("second"));
  await ended(run);
});

test("RUN-02 a message that comes before the session goes idle gets an answer", async () => {
  for (const mode of ["queue", "steer"] as const) {
    const run = await scene({ script: [...READY, text("A"), text("B")] });
    const session = await run.planned();
    const gap = run.seams.steps.hold("idle.enter");
    await run.say(session, "first");
    await gap.reached;
    await run.say(session, "second", mode);
    gap.release();
    await run.rests(session, "idle");
    assert.equal(run.requests().length, 4, mode);
    assert.equal(said(run.requests()[3]!).at(-1), "second");
    await ended(run);
  }
});

/** A small generator of numbers, so that the schedule of a failure can be repeated. */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

test("RUN-02 under a random schedule every accepted message is in the list of exactly one call", async () => {
  const run = await scene({ script: always(text("ok"), 3_000), window: 100_000_000 });
  const next = numbers(7);
  const words = new Map<string, string>();
  let session = await run.create();
  for (let count = 0; count < 1_000; count += 1) {
    const send = async (what: string, mode: "queue" | "steer") => { words.set((await run.say(session, what, mode)).input, what); };
    const sent = send(`message ${count}.`, next(2) === 0 ? "queue" : "steer");
    if (next(3) === 0) await send(`message ${count} b.`, "steer");
    await sent;
    // A history of a thousand turns is the subject of another test, and whatever waits moves along.
    if (count % 50 === 49) session = await run.create({ continues: session });
    if (next(12) === 0) await run.rests(session, "idle");
    // The queue of a session has 32 places.
    else if (run.record(session).waiting.length > 24) await run.until(() => run.record(session).waiting.length < 8);
  }
  if (run.record(session).pause) (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");

  const received = new Map(run.of("input.received").map(({ id, hash }) => [hash as string, id]));
  assert.equal(received.size, words.size);
  const answered = new Set(run.of("model.responded").filter(({ data }) => data.outcome === "ok").map(({ data }) => data.call));
  const asked = run.of("model.requested").filter(({ data }) => answered.has(data.call));
  assert.deepEqual(asked.flatMap(({ data }) => data.inputs ?? []).toSorted(), [...received.keys()].toSorted());
  // And what a list names is in that request.
  const requests = run.requests();
  assert.equal(requests.length, run.of("model.requested").length);
  for (const [index, { data }] of run.of("model.requested").entries()) {
    const all = said(requests[index]!);
    for (const input of data.inputs ?? []) assert.ok(all.includes(words.get(received.get(input)!)!));
  }
  await ended(run);
});
