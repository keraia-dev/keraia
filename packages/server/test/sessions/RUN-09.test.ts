// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { READY, STATEMENT, calls, ended, planned, said, scene, text, wrote, test } from "./support.ts";

const shell = ["shell", { command: "ls" }] as const;

const batches = [
  { name: "propose_plan", batch: calls(planned("another?"), wrote(STATEMENT), shell), reason: "awaiting_human", state: "paused" },
  { name: "escalate", batch: calls(["escalate", { kind: "question", message: "Which?" }], ["revise", { claim: "c:00000", action: "retract" }]), reason: "awaiting_human", state: "paused" },
  { name: "submit", batch: calls(["submit", {}], wrote("Another line."), shell), reason: "document_submitted", state: "running" },
] as const;

for (const { name, batch, reason, state } of batches) {
  test(`RUN-09 what stands behind ${name} in the same answer does not run`, async () => {
    const run = await scene({ script: [...READY, calls(wrote(STATEMENT)), batch, text("I see."), text("I see.")] });
    const session = await run.planned();
    await run.say(session, "Go.");
    await run.rests(session, state === "paused" ? "paused" : "idle");

    const [first, ...others] = run.of("tool.called").filter(({ data }) => data.call === run.of("tool.called").at(-1)!.data.call);
    const completed = run.of("tool.completed").find(({ data }) => data.invocation === first!.data.invocation)!;
    const command = run.events().filter((event) => event.command?.key === completed.command!.key);
    // The end of the first call, the ends of the others and what follows for the session are one command.
    assert.deepEqual(run.of("tool.denied").map(({ data, command: own }) => [data.invocation, data.reason, own!.key]), others.map(({ data }) => [data.invocation, reason, completed.command!.key]));
    assert.ok(command.some(({ type }) => type === (state === "paused" ? "session.paused" : "document.submitted")));
    assert.ok(!run.events().some(({ seq, type }) => seq > completed.seq && /^(claim|exec)\./.test(type)));
    assert.deepEqual(run.tools.ran, []);

    if (state === "paused") {
      const escalation = run.of("escalation.raised").at(-1);
      if (escalation) (await run.client.call("answerEscalation", { params: { escalation: escalation.data.escalation }, body: { text: "The first." } })).ok();
      else await run.say(session, "Go on without it.");
      await run.rests(session, "idle");
    }
    const { messages } = run.requests().at(-1)!;
    const results = messages.findLast((message) => message.role === "tool")!;
    assert.equal(results.results.length, others.length + 1);
    assert.match(said(run.requests().at(-1)!).join("\n"), /This call did not run/);
    await ended(run);
  });
}

test("RUN-09 a submitted document stays as it is until a person asks for a change", async () => {
  const run = await scene({ script: [...READY, calls(wrote(STATEMENT)), calls(["submit", {}]), calls(wrote("Another line.")), text("Done."), calls(wrote("Another line.")), text("Done.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "idle");
  assert.deepEqual([run.of("tool.denied").map(({ data }) => data.reason), run.of("claim.asserted").length], [["document_submitted"], 2]);
  await run.say(session, "Write it anew.");
  await run.rests(session, "idle");
  assert.equal(run.of("claim.asserted").length, 3);
  await ended(run);
});
