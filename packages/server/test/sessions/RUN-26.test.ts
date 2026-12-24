// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { BlobStore, KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import { DocumentView, documentIr, documentState, readFrom, reviseClaim } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { Handle } from "@keraia/schema";
import { replay } from "./replay.ts";
import { type Request, type Scene, READY, agent, always, calls, ended, handleIn, paraphrase, said, scene, test, text, wrote } from "./support.ts";

const WORDS = ["Dense", "Learned dense", "Neural dense", "Such dense", "This dense"];
const body = (handle: Handle) => WORDS.map((word) => paraphrase(handle).replace("Dense", word)).join("\n");
const claims = (run: Scene): Handle[] => run.of("handle.issued").filter(({ data }) => data.target.kind === "claim").map(({ data }) => data.handle).slice(1);

/** The draft is complete and handed over, and nothing of it is checked yet. */
async function submitting(more = [text("I see."), text("I see.")], lines = body): Promise<{ run: Scene; session: string }> {
  const run = await scene({ checker: true, script: [...READY, calls(["search", { query: "dense" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]), (request: Request) => calls(wrote(lines(handleIn(request, "e")))), calls(["submit", { note: "It is short." }]), ...more] });
  const session = await run.planned();
  const stream = await run.client.stream();
  await run.say(session, "Write.");
  // Clients see what it waits for.
  const { data } = await stream.until("session", (frame) => frame.data.waiting?.on === "checks");
  assert.deepEqual([data.state, data.pendingChecks], ["running", WORDS.length]);
  stream.close();
  await run.quiet();
  assert.equal(run.of("document.submitted").length, 0);
  return { run, session };
}
const passAll = async (run: Scene, handles = claims(run)): Promise<void> => { for (const handle of handles) await run.verdict(handle, "pass"); };
const denied = (run: Scene) => run.of("tool.denied").map(({ data }) => data.reason);

test("RUN-26 the document is handed over when the last check has passed, and not before", async () => {
  const { run, session } = await submitting();
  const [last, ...others] = claims(run);
  await passAll(run, others);
  await run.quiet();
  assert.equal(run.of("document.submitted").length, 0);
  await run.verdict(last!, "pass");
  await run.rests(session, "idle");
  const [submitted] = run.of("document.submitted");
  assert.equal(submitted!.command!.key, run.of("tool.completed").at(-1)!.command!.key);
  assert.equal(await run.text(submitted!.data.note!), "It is short.");
  // What was handed over is the document at exactly this position.
  const before = replay(run.events().filter(({ seq, command }) => seq < submitted!.seq && command?.key !== submitted!.command!.key)).of(documentState);
  const read = readFrom(new BlobStore(projectPaths(run.root).blobs));
  assert.deepEqual(JSON.parse(await run.text(submitted!.data.ir)), JSON.parse(JSON.stringify(documentIr(new DocumentView(before, session, read)))));
  assert.equal(submitted!.data.branch, session);
  await ended(run);
});

test("RUN-26 one check that fails late is enough to refuse, with the claim and the reason", async () => {
  const { run, session } = await submitting();
  const [first, ...others] = claims(run);
  await passAll(run, others);
  await run.verdict(first!, "fail");
  await run.rests(session, "idle");
  assert.deepEqual([denied(run), run.of("document.submitted").length], [["claims_unresolved"], 0]);
  const why = said(run.requests()[6]!).find((words) => words.includes("These claims are not settled"))!;
  assert.deepEqual(why.split("\n").slice(1), [`- ${first}: support check: fail not_supported`]);
  await ended(run);
});

// Nobody asks the checker about a claim that the kernel rejects, so its answer would be waited for without end.
test("RUN-26 a claim with a wrong number is not waited for, and the agent is told what is wrong with it", async () => {
  const { run, session } = await submitting(undefined, (handle) => `${body(handle)}\n${paraphrase(handle).replace("19 points", "99 points")}`);
  const [wrong, ...others] = claims(run).toReversed();
  await passAll(run, others);
  await run.rests(session, "idle");
  assert.deepEqual([denied(run), run.of("document.submitted").length], [["claims_unresolved"], 0]);
  const why = said(run.requests()[6]!).find((words) => words.includes("These claims are not settled"))!;
  assert.match(why.split("\n").slice(1).join("\n"), new RegExp(`^- ${wrong}: fails number_\\w+$`));
  await ended(run);
});

test("RUN-26 so is a claim whose source turns out to be retracted while the check is awaited", async () => {
  const { run, session } = await submitting();
  const { source } = run.of("source.registered")[0]!.data;
  run.person((tx) => tx.append({ type: "check.recorded", actor: KERNEL_ACTOR, session, data: { check: newUlid(tx.kernel.runtime), code: "D-RETRACT", algorithm: "D-RETRACT@1", target: { source }, inputs: [], flags: [], verdict: "fail", reason: "retracted" } }));
  await run.rests(session, "idle");
  assert.deepEqual([denied(run), run.of("document.submitted").length], [["claims_unresolved"], 0]);
  const why = said(run.requests()[6]!).find((words) => words.includes("These claims are not settled"))!;
  assert.deepEqual(why.split("\n").slice(1), claims(run).map((handle) => `- ${handle}: fails retracted`));
  await ended(run);
});

test("RUN-26 on a branch that the person has left nobody checks, so the call ends and says so", async () => {
  const { run, session } = await submitting();
  const [ready] = run.of("assistant.visible");
  const branch = (await run.client.call("branchSession", { params: { session }, body: { from: ready!.seq } })).ok().session.session;
  (await run.client.call("selectBranch", { params: { document: "review" }, body: { branch, expected: session } })).ok();
  await run.rests(session, "idle");
  assert.deepEqual([denied(run), run.of("document.submitted").length], [["not_allowed"], 0]);
  await ended(run);
});

test("RUN-26 an inconclusive check settles a claim, because people decide about it", async () => {
  const { run, session } = await submitting();
  const [first, ...others] = claims(run);
  await passAll(run, others);
  await run.verdict(first!, "inconclusive");
  await run.rests(session, "idle");
  assert.equal(run.of("document.submitted").length, 1);
  await ended(run);
});

test("RUN-26 a claim that the person edits meanwhile has to be checked again", async () => {
  const { run, session } = await submitting();
  const handles = claims(run);
  await passAll(run, handles.slice(1));
  const evidence = run.of("handle.issued").find(({ data }) => data.target.kind === "fragment")!.data.handle;
  run.person((tx, actor) => reviseClaim(tx.kernel, { session, actor, claim: handles[1]!, body: paraphrase(evidence).replace("Dense", "Edited dense") }));
  await run.verdict(handles[0]!, "pass");
  await run.quiet();
  assert.equal(run.of("document.submitted").length, 0, "the new version has no verdict");
  await run.verdict(handles[1]!, "pass");
  await run.rests(session, "idle");
  assert.equal(run.of("document.submitted").length, 1);
  await ended(run);
});

test("RUN-26 a steer that comes first ends the wait: nothing is handed over that ignores it", async () => {
  const { run, session } = await submitting();
  await run.say(session, "Leave out the last line.", "steer");
  await run.rests(session, "idle");
  assert.deepEqual([denied(run), run.of("document.submitted").length], [["input_pending"], 0]);
  assert.equal(said(run.requests()[6]!).at(-1), "Leave out the last line.");
  await ended(run);
});

test("RUN-26 a queued message waits until the document is handed over and opens it again", async () => {
  const { run, session } = await submitting([text("Handed over."), calls(wrote("We stop here.", { section: "limits" })), text("Done.")]);
  await run.say(session, "Add a last line.");
  await run.quiet();
  assert.equal(run.requests().length, 6);
  await passAll(run);
  await run.rests(session, "idle");
  assert.equal(run.of("document.submitted").length, 1);
  assert.equal(denied(run).length, 0, "the message made a draft of it again");
  assert.ok(run.of("claim.asserted").at(-1)!.seq > run.of("document.submitted")[0]!.seq);
  await ended(run);
});

test("RUN-26 on both sides of the commit a steer is either read first or opens the document again", async () => {
  for (const [step, isFirst] of [["tool.end", true], ["publish.after", false]] as const) {
    const { run, session } = await submitting();
    await passAll(run, claims(run).slice(1));
    const gap = isFirst ? run.seams.steps.hold(step) : undefined;
    let sent: Promise<unknown> | undefined;
    if (!isFirst) run.once("document.submitted", () => { sent = run.say(session, "One more thing.", "steer"); });
    await run.verdict(claims(run)[0]!, "pass");
    if (gap) {
      await gap.reached;
      await run.say(session, "One more thing.", "steer");
      gap.release();
    }
    await run.until(() => run.of("input.received").length === 4);
    await sent;
    await run.rests(session, "idle");
    assert.deepEqual([run.of("document.submitted").length, denied(run)], isFirst ? [0, ["input_pending"]] : [1, []], step);
    assert.ok(said(run.requests().at(-1)!).includes("One more thing."));
    assert.equal(run.record(session).submitted, false);
    await ended(run);
  }
});

test("RUN-26 a stop and a restart end the wait, and the next attempt goes through", async () => {
  const { run: before, session } = await submitting();
  const root = before.crash();
  assert.equal((await before.abort(session)).changed, true);
  await before.rests(session, "paused", "user");
  assert.equal(before.of("tool.failed").at(-1)!.data.reason, "aborted");
  await ended(before);

  const run = await scene({ root, checker: true, script: always(agent, 10) });
  await run.rests(session, "paused", "restart");
  assert.equal(run.of("tool.failed").at(-1)!.data.reason, "interrupted");
  await passAll(run);
  await run.quiet();
  assert.deepEqual([run.of("document.submitted").length, run.requests().length], [0, 0]);
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  assert.equal(run.of("document.submitted").length, 1);
  await ended(run);
});

test("RUN-26 an empty document and one with a claim that the kernel rejects are not handed over", async () => {
  const run = await scene({ script: [...READY, calls(["submit", {}]), text("I see.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "idle");
  assert.deepEqual([denied(run), run.read((state) => new DocumentView(state.of(documentState), session, () => undefined).claims.size)], [["claims_unresolved"], 0]);
  await ended(run);
});
