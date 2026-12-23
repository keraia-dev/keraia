// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { REFUSED_CALLS } from "@keraia/host";
import type { FauxTurn } from "@keraia/providers";
import type { Hold } from "../support/steps.ts";
import { type Request, READY, always, calls, ended, handleIn, paraphrase, said, scene, test, text, wrote } from "./support.ts";

const forever = always(calls(["find", { query: "x" }]), 40);

test("RUN-23 a model that never stops is stopped: so many requests as the limit says, the last one without tools, and a pause", async () => {
  const run = await scene({ limits: { sessionSteps: 3 }, script: [...READY, ...forever] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "step_limit");
  // The adapters of packages/providers do not let calls through that nobody allowed, so there is nothing to deny.
  const steps = run.requests().slice(2);
  assert.deepEqual(steps.map(({ toolChoice }) => toolChoice), ["auto", "auto", "none"]);
  assert.equal(said(steps[2]!).filter((words) => words.includes("This is the last step")).length, 1);
  assert.deepEqual(steps.map(({ tools }) => tools.length > 0), [true, true, true], "the tools stay, so that the provider can use its cache");
  assert.equal(run.tools.ran.length, 2);
  assert.equal(run.of("document.submitted").length, 0);

  // Only a person sets the counter back.
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "paused", "step_limit");
  assert.equal(run.requests().length, 8);
  await ended(run);
});

test("RUN-23 a model that keeps to it says where the work stands, and the session waits for a person all the same", async () => {
  const run = await scene({ limits: { sessionSteps: 3 }, script: [...READY, calls(["find", { query: "x" }]), calls(["find", { query: "y" }]), text("Two searches are done."), text("On.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "step_limit");
  assert.equal(await run.text(run.of("assistant.visible").at(-1)!.data.text), "Two searches are done.");
  await run.say(session, "Go on.");
  await run.rests(session, "idle");
  await ended(run);
});

test("RUN-23 a new epoch does not set the counter back, also when the last request was too long", async () => {
  const tooLong: FauxTurn = { steps: [{ fail: "invalid_request", status: 400, detail: "prompt is too long: 214000 tokens > 200000 maximum" }] };
  const run = await scene({ limits: { sessionSteps: 3 }, script: [...READY, calls(["find", { query: "x" }]), calls(["find", { query: "y" }]), tooLong, text("One more.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "step_limit");
  assert.equal(run.of("context.epoch_started").at(-1)!.data.reason, "size");
  assert.equal(run.requests().length, 2 + 3);
  await ended(run);
});

test("RUN-23 a steer that waits at the limit begins a turn with a new counter", async () => {
  const run = await scene({ limits: { sessionSteps: 3 }, script: [...READY, ...forever.slice(0, 2), ...forever.slice(0, 1), text("Good."), ...forever] });
  const session = await run.planned();
  let [searches, last] = [0, undefined as Hold | undefined];
  run.once("tool.completed", () => { last = run.models.hold("gen"); }, () => (searches += 1) === 2);
  await run.say(session, "Go.");
  await run.until(() => last !== undefined);
  await last!.reached;
  await run.say(session, "Stop searching.", "steer");
  last!.release();
  await run.rests(session, "idle");
  assert.deepEqual(run.events().filter(({ type }) => /^session\.(paused|resumed)$/.test(type)).map(({ type, data }) => [type, (data as { reason?: string; cause?: string }).reason ?? (data as { cause?: string }).cause]), [["session.paused", "step_limit"], ["session.resumed", "input"]]);
  const again = run.requests().at(-1)!;
  assert.deepEqual([again.toolChoice, said(again).at(-1), run.record(session).used], ["auto", "Stop searching.", 1]);
  await ended(run);
});

test("RUN-23 messages of the kernel do not set the counter back", async () => {
  let version = 0;
  const rewrite = (request: Request) => calls(wrote(paraphrase(handleIn(request, "e")).replace("Dense", `In setting ${"abcdefgh"[version++]}, dense`)));
  const run = await scene({ checker: true, limits: { sessionSteps: 6 }, script: [...READY, calls(["search", { query: "dense" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]), ...always(rewrite, 20)] });
  const session = await run.planned();
  // A checker that is never sure. After a `fail` the kernel would not take another wording.
  const judging: Promise<void>[] = [];
  run.records.writer.onDurable(({ events }) => {
    if (!events.some(({ type }) => type === "claim.asserted" || type === "claim.revised")) return;
    const { handle } = run.of("handle.issued").findLast(({ data }) => data.target.kind === "claim")!.data;
    queueMicrotask(() => { judging.push(run.verdict(handle, "inconclusive")); });
  });
  await run.say(session, "Go.");
  await run.rests(session, "paused", "step_limit");
  assert.equal(run.requests().length, 2 + 6);
  await Promise.all(judging);
  assert.deepEqual([judging.length, run.of("input.received").filter(({ data }) => data.origin === "checker_result").length], [3, 3]);
  await ended(run);
});

test("RUN-23 a model that gets nothing but refusals is stopped before the limit", async () => {
  const run = await scene({ script: [...READY, ...always(calls(wrote("The gain is large [[e:00000 \"large\"]].")), 400)] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "step_limit");
  assert.equal(run.of("claim.asserted").length, 0);
  assert.equal(run.requests().length, 2 + REFUSED_CALLS);
  // Each time it was told exactly what the kernel found.
  for (const request of run.requests().slice(3)) assert.match(said(request).at(-1)!, /refused as a whole[\s\S]*line 1: refused\n {2}D-[A-Z-]+ fail \w+/);
  await ended(run);
});
