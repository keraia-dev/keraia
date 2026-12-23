// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { Handle } from "@keraia/schema";
import { type Scene, READY, always, calls, ended, said, scene, test, text, wrote } from "./support.ts";

// The command is REVIEW's `recordDecisions`; what it records is made here. This is about what the loop does with it.
const CLAIMS = 30;
const COMMENT = "too vague for me";
const body = Array.from({ length: CLAIMS }, (_, n) => `We leave out the group ${"abcdefghij"[n % 10]}${"klm"[Math.floor(n / 10)]}.`).join("\n");

/** Thirty decisions, and one message if a session is there to get it. */
function sendBack(run: Scene, session: string): Handle[] {
  const claims = run.of("claim.asserted").slice(-CLAIMS);
  const handles = run.of("handle.issued").filter(({ data }) => data.target.kind === "claim").slice(-CLAIMS).map(({ data }) => data.handle);
  const isLive = run.record(session).ended === undefined;
  run.person((tx, actor) => {
    tx.append(...claims.map(({ data, hash }) => ({ type: "human.decided" as const, actor, session, data: { decision: "request_revision" as const, claim: data.claim, version: data.version, on: hash, comment: tx.kernel.blobs.put(COMMENT, { class: "chat" }) } })));
    if (isLive) tx.append({ type: "input.received", actor, session, data: { text: tx.kernel.blobs.put(`Please revise:\n${handles.map((handle) => `- ${handle}`).join("\n")}`, { class: "chat" }), mode: "queue", origin: "revision_request" } });
  });
  return handles;
}
const times = (run: Scene, handle: Handle): number[] => run.requests().map((request) => said(request).filter((words) => words.includes("Please revise") && words.includes(handle)).length);

async function written(more: Parameters<typeof scene>[0] = {}): Promise<{ run: Scene; session: string }> {
  const run = await scene({ script: [...READY, calls(wrote(body)), text("Written."), ...always(text("I see."), 5)], ...more });
  const session = await run.planned();
  await run.say(session, "Write.");
  await run.rests(session, more.script ? "paused" : "idle");
  return { run, session };
}

test("RUN-25 thirty claims sent back to an idle session are one turn, also after a crash behind the commit", async () => {
  const { run: before, session } = await written();
  const gap = before.seams.steps.hold("history.read");
  const handles = sendBack(before, session);
  await gap.reached;
  const root = before.crash();
  gap.release();
  await before.rests(session, "idle");
  assert.equal(before.requests().length, 5);
  assert.deepEqual(handles.map((handle) => times(before, handle).at(-1)), handles.map(() => 1));
  await ended(before);

  const run = await scene({ root, script: always(text("I see."), 5) });
  await run.rests(session, "paused", "restart");
  assert.equal(run.requests().length, 0);
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.rests(session, "idle");
  assert.deepEqual(handles.map((handle) => times(run, handle)), handles.map(() => [1]));
  assert.ok(!said(run.requests()[0]!).join("\n").includes(COMMENT), "the comment is for people");
  await ended(run);
});

test("RUN-25 a session with an open question keeps the list until it is answered", async () => {
  const { run, session } = await written({ script: [...READY, calls(wrote(body), ["escalate", { kind: "question", message: "Which?" }]), ...always(text("I see."), 5)] });
  const asked = run.requests().length;
  const handles = sendBack(run, session);
  await run.rests(session, "paused", "escalation");
  assert.equal(run.requests().length, asked);
  (await run.client.call("answerEscalation", { params: { escalation: run.of("escalation.raised")[0]!.data.escalation }, body: { text: "The first." } })).ok();
  await run.rests(session, "idle");
  assert.equal(run.requests().length, asked + 1);
  assert.equal(times(run, handles[0]!).at(-1), 1);
  await ended(run);
});

test("RUN-25 without a live session the next one gets the list with its summary, once", async () => {
  const { run, session } = await written();
  // Nothing of this server ends a session without another one that goes on, but the ledger allows it.
  await run.core.journal.record((tx) => { tx.append({ type: "session.ended", actor: KERNEL_ACTOR, session, data: { reason: "completed" } }); });
  const handles = sendBack(run, session);
  const next = await run.create();
  await run.rests(next, "idle");
  await run.say(next, "Go on.");
  await run.rests(next, "idle");
  const request = said(run.requests().at(-1)!);
  for (const handle of handles) assert.equal(request.join("\n").split("\n").filter((line) => line.includes(handle) && line.includes("a person asks for another version")).length, 1);
  assert.ok(!request.join("\n").includes(COMMENT));
  await ended(run);
});
