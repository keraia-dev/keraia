// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { Handle } from "@keraia/schema";
import { type Request, type Scene, READY, calls, ended, handleIn, paraphrase, said, scene, text, wrote, test } from "./support.ts";

const ask = (request: Request) => calls(["escalate", { kind: "decision", message: "The checker does not agree. What now?", claim: claimIn(request), options: ["Keep it", "Drop it"] }]);
/** The first claim after the title. */
const claimIn = (request: Request): Handle => said(request).join("\n").match(/line 1 (c:[0-9a-z]{5}): ok/)![1] as Handle;
const written = [...READY, calls(["search", { query: "dense" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]), (request: Request) => calls(wrote(paraphrase(handleIn(request, "e")))), ask];

async function asking(more = [text("Thanks."), text("More.")]): Promise<{ run: Scene; session: string; escalation: string }> {
  const run = await scene({ checker: true, script: [...written, ...more] });
  const session = await run.planned();
  const last = run.models.hold("gen");
  await run.say(session, "Write.");
  await last.reached;
  last.release();
  // The verdict comes while the question is being written.
  await run.until(() => run.of("claim.asserted").length === 2);
  await run.verdict(claimHandle(run), "fail");
  await run.rests(session, "paused", "escalation");
  return { run, session, escalation: run.of("escalation.raised")[0]!.data.escalation };
}
const claimHandle = (run: Scene): Handle => run.of("handle.issued").findLast(({ data }) => data.target.kind === "claim")!.data.handle;

test("RUN-05 two answers after a restart: one is taken, it comes before the waiting message, and the claim is as it was", async () => {
  const { run: before, session, escalation } = await asking();
  await before.say(session, "Hello?", "steer");
  const root = before.crash();
  await ended(before);

  const run = await scene({ root, checker: true, script: [calls(["submit", {}]), text("Sorry.")] });
  await run.rests(session, "paused", "escalation");
  const answers = await Promise.all(["Keep it as it is.", "Drop it."].map((words, option) => run.client.call("answerEscalation", { params: { escalation }, body: { text: words, option } })));
  assert.deepEqual(answers.map(({ status }) => status).toSorted(), [200, 409]);
  const refused = answers.find(({ status }) => status === 409)!.refused("already_answered");
  const [answered, ...rest] = run.of("escalation.answered");
  assert.equal(rest.length, 0);
  assert.equal(refused.details?.answer, await run.text(answered!.data.answer));
  const { command } = answered!;
  assert.deepEqual(run.events().filter((event) => event.command?.key === command!.key).map(({ type }) => type), ["escalation.answered", "input.received", "session.resumed"]);

  await run.rests(session, "idle");
  const [first] = run.requests();
  const messages = said(first!);
  const place = messages.findIndex((words) => words.startsWith(`Option ${answered!.data.option! + 1}:`));
  assert.ok(place > 0 && messages[place + 1] === "Hello?", JSON.stringify(messages));
  // The verdict stands as it was, so the document cannot be handed over.
  const [denied] = run.of("tool.denied");
  assert.equal(denied!.data.reason, "claims_unresolved");
  assert.match(await run.text(denied!.data.content!), new RegExp(`${claimHandle(run)}: support check: fail not_supported`));
  assert.equal(run.requests().length, 2);
  await ended(run);
});

test("RUN-05 an answer survives a crash before the next step and is delivered once", async () => {
  const { run: before, session, escalation } = await asking();
  const gap = before.seams.steps.hold("history.read");
  (await before.client.call("answerEscalation", { params: { escalation }, body: { text: "Keep it." } })).ok();
  await gap.reached;
  const root = before.crash();
  gap.release();
  await before.rests(session, "idle");
  await ended(before);

  const run = await scene({ root, checker: true, script: [text("Thanks.")] });
  await run.rests(session, "paused", "restart");
  assert.equal((await run.client.call("answerEscalation", { params: { escalation }, body: { text: "Drop it." } })).refused("already_answered").details?.answer, "Keep it.");
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  assert.equal(said(run.requests()[0]!).filter((words) => words === "Keep it.").length, 1);
  await ended(run);
});

test("RUN-05 an answer that names no option of the question is refused, and a stop does not close the question", async () => {
  const { run, session, escalation } = await asking();
  (await run.client.call("answerEscalation", { params: { escalation }, body: { text: "x", option: 2 } })).refused("invalid_request");
  assert.equal(run.of("escalation.answered").length, 0);
  const { turn } = run.record(session);
  assert.equal((await run.abort(session, turn!.id)).changed, false);
  await run.rests(session, "paused", "escalation");

  // First the answer and then the stop: the answer is there for the next turn.
  const gap = run.seams.steps.hold("history.read");
  (await run.client.call("answerEscalation", { params: { escalation }, body: { text: "Keep it." } })).ok();
  await gap.reached;
  assert.equal((await run.abort(session)).changed, true);
  gap.release();
  await run.rests(session, "paused", "user");
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  assert.equal(said(run.requests().at(-1)!).filter((words) => words === "Keep it.").length, 1);
  await ended(run);
});

test("RUN-05 the question about a claim that the person has retracted can still be answered", async () => {
  const { run, session, escalation } = await asking();
  const handle = claimHandle(run);
  const { data, hash } = run.of("claim.asserted").at(-1)!;
  run.person((tx, actor) => tx.append({ type: "human.decided", actor, session, data: { decision: "retract", claim: data.claim, version: data.version, on: hash } }));
  (await run.client.call("answerEscalation", { params: { escalation }, body: { text: "It is gone." } })).ok();
  await run.rests(session, "idle");
  assert.match(said(run.requests().at(-1)!).join("\n"), new RegExp(`${handle}: taken out by the person`));
  await ended(run);
});

test("RUN-05 an answer reaches the question in the session that went on", async () => {
  const { run, session, escalation } = await asking();
  const next = await run.create({ continues: session });
  await run.rests(next, "paused", "escalation");
  const answer = (await run.client.call("answerEscalation", { params: { escalation }, body: { text: "Keep it." } })).ok();
  assert.equal(answer.session.session, next);
  await run.rests(next, "idle");
  assert.ok(said(run.requests().at(-1)!).includes("Keep it."));
  assert.ok(run.of("input.received").filter(({ data }) => data.origin === "escalation_answer").every((event) => event.session === next));
  await ended(run);
});
