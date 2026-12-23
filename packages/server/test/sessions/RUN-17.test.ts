// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { digestAt, sessionsState } from "@keraia/host";
import { BlobStore } from "@keraia/kernel/core";
import { documentState, readFrom } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { FauxTurn } from "@keraia/providers";
import type { Hold } from "../support/steps.ts";
import { replay } from "./replay.ts";
import { type Request, type Scene, READY, always, calls, ended, handleIn, paraphrase, said, scene, test, text, wrote } from "./support.ts";

/** An answer after which the provider has counted so much that the next request needs a new epoch. */
const full = (turn: FauxTurn): FauxTurn => ({ ...turn, steps: [{ usage: { input: 190_000, output: 10, cacheRead: 0, cacheWrite: 0 } }, ...turn.steps] });

/** Every digest again, from nothing but the events before the command that began the epoch. */
async function assertDigests(run: Scene): Promise<number> {
  const events = run.events();
  const read = readFrom(new BlobStore(projectPaths(run.root).blobs));
  let checked = 0;
  for (const { seq, session, command, data } of run.of("context.epoch_started")) {
    if (!data.digest || data.reason === "session_continued" || data.reason === "plan_changed") continue;
    const before = events.filter((event) => event.seq < seq && event.command?.key !== command!.key);
    const fold = replay(before);
    assert.equal(digestAt(fold.of(sessionsState), fold.of(documentState), session!, read), await run.text(data.digest));
    checked += 1;
  }
  return checked;
}

test("RUN-17 with an epoch at every step each message is delivered once, and every digest can be made again", async () => {
  const run = await scene({
    checker: true,
    script: [
      ...READY, full(calls(["search", { query: "dense" }])), (request: Request) => full(calls(["read", { source: handleIn(request, "s") }], ["find", { query: "x" }])),
      // The text of the fragment is gone with the old epoch, and its handle is in the digest.
      (request: Request) => full(calls(wrote(paraphrase(handleIn(request, "e"))))), full(calls(["find", { query: "y" }])), ...always(full(text("Done.")), 3),
    ],
  });
  const session = await run.planned();
  const reading = run.tools.hold("read");
  await run.say(session, "Go.");
  await reading.reached;
  await run.say(session, "Hurry.", "steer");
  await run.say(session, "Later.");
  reading.release();
  await run.until(() => run.of("claim.asserted").length === 2);
  const handle = run.of("handle.issued").findLast(({ data }) => data.target.kind === "claim")!.data.handle;
  await run.verdict(handle, "fail");
  await run.rests(session, "idle");

  const epochs = run.of("context.epoch_started").map(({ data }) => data.reason);
  assert.deepEqual(epochs, ["session_started", "plan_changed", "size", "size", "size", "size", "size"]);
  assert.equal(await assertDigests(run), 5);
  const answered = run.of("model.requested").flatMap(({ data }) => data.inputs ?? []);
  assert.equal(new Set(answered).size, answered.length);
  assert.deepEqual(answered.toSorted(), run.of("input.received").map(({ hash }) => hash as string).toSorted());

  for (const [index, request] of run.requests().slice(3).entries()) {
    const [digest, ...rest] = said(request);
    assert.match(digest!, /^Summary by the kernel/);
    assert.ok(!request.messages.some(({ role }) => role !== "user"), `request ${index}: nothing of the old epoch`);
    // What waits is not in the digest, and what was delivered is not outside of it.
    for (const words of ["Hurry.", "Later."]) assert.ok(!(digest!.includes(words) && rest.includes(words)));
  }
  const feedback = run.requests().map((request) => said(request).slice(1).filter((words) => words.includes("The support check has answered")).length);
  assert.equal(feedback.reduce((sum, count) => sum + count, 0), 1);
  await ended(run);
});

test("RUN-17 a crash between the epoch and the request does not make another digest", async () => {
  const before = await scene({ script: [...READY, full(calls(["search", { query: "dense" }])), text("Done.")] });
  const session = await before.planned();
  let gap!: Hold;
  before.once("context.epoch_started", () => { gap = before.seams.steps.hold("history.read"); });
  await before.say(session, "Go.");
  await before.until(() => before.of("context.epoch_started").length === 3);
  await gap.reached;
  const digests = before.of("context.epoch_started").map(({ data }) => data.digest?.sha256);
  const root = before.crash();
  gap.release();
  await before.rests(session, "idle");
  await ended(before);

  const run = await scene({ root, script: [text("Done.")] });
  await run.rests(session, "paused", "restart");
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  assert.deepEqual(run.of("context.epoch_started").map(({ data }) => data.digest?.sha256), digests);
  assert.equal(said(run.requests()[0]!)[0], await run.text(run.of("context.epoch_started").at(-1)!.data.digest!));
  await ended(run);
});

test("RUN-17 thinking of the old epoch and the auditor are not in a digest", async () => {
  const run = await scene({ checker: true, script: [...READY, calls(["search", { query: "dense" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]), (request: Request) => full({ steps: [{ reasoning: "SECRET THOUGHT" }, ...calls(wrote(paraphrase(handleIn(request, "e")))).steps] }), text("Done.")] });
  const session = await run.planned();
  const last = run.seams.steps.hold("tool.end");
  await run.say(session, "Go.");
  await last.reached;
  last.release();
  await run.until(() => run.of("claim.asserted").length === 2);
  await run.rests(session, "idle");
  const digest = await run.text(run.of("context.epoch_started").at(-1)!.data.digest!);
  assert.doesNotMatch(digest, /SECRET|audit|verified|rejected/i);
  await ended(run);
});
