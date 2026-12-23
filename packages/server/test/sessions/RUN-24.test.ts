// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { Handle } from "@keraia/schema";
import { type Request, type Scene, READY, always, calls, ended, handleIn, paraphrase, said, scene, test, text, wrote } from "./support.ts";

const body = (handle: Handle) => ["Dense", "Learned dense", "Neural dense"].map((word) => paraphrase(handle).replace("Dense", word)).join("\n");
const written = [...READY, calls(["search", { query: "dense" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]), (request: Request) => calls(wrote(body(handleIn(request, "e"))))];
const claims = (run: Scene): Handle[] => run.of("handle.issued").filter(({ data }) => data.target.kind === "claim").map(({ data }) => data.handle).slice(1);
const feedback = (request: Request): string[] => said(request).filter((words) => words.includes("The support check has answered"));

const states = [
  { name: "idle", more: [text("Written.")], state: "idle" },
  { name: "paused with a question", more: [calls(["escalate", { kind: "question", message: "Which?" }])], state: "paused" },
] as const;

for (const { name, more, state } of states) {
  test(`RUN-24 verdicts for a session that is ${name} start nothing, and go into the next request once`, async () => {
    const before = await scene({ checker: true, script: [...written, ...more] });
    const session = await before.planned();
    await before.say(session, "Write.");
    await before.rests(session, state);
    const asked = before.requests().length;
    const [first, second, third] = claims(before);
    await before.verdict(first!, "fail");
    await before.verdict(second!, "inconclusive");
    await before.verdict(third!, "pass");
    await before.rests(session, state);
    assert.equal(before.requests().length, asked);
    const root = before.crash();
    await ended(before);

    const run = await scene({ root, checker: true, script: always(text("I see."), 5) });
    await run.rests(session, state);
    assert.equal(run.requests().length, 0);
    if (state === "paused") (await run.client.call("answerEscalation", { params: { escalation: run.of("escalation.raised")[0]!.data.escalation }, body: { text: "The first." } })).ok();
    else await run.say(session, "And?");
    await run.rests(session, "idle");
    await run.say(session, "And now?");
    await run.rests(session, "idle");

    const messages = run.of("input.received").filter(({ data }) => data.origin === "checker_result");
    assert.equal(messages.length, 1);
    const words = await run.text(messages[0]!.data.text);
    // Values of the closed list, no free text, no count, and nothing about what has passed.
    assert.deepEqual(words.split("\n").slice(1), [`- ${first}: fail not_supported`, `- ${second}: inconclusive cannot_determine`]);
    assert.deepEqual(run.requests().map(feedback).map(({ length }) => length), [1, 1], "in the history, once");
    assert.equal(run.of("model.requested").filter(({ data }) => data.inputs?.includes(messages[0]!.hash)).length, 1);
    await ended(run);
  });
}

test("RUN-24 only the last verdict of the present version counts", async () => {
  const run = await scene({ checker: true, script: [...written, text("Written."), text("I see."), text("I see.")] });
  const session = await run.planned();
  await run.say(session, "Write.");
  await run.rests(session, "idle");
  const [first, second] = claims(run);
  await run.verdict(first!, "fail");
  await run.verdict(first!, "pass");
  await run.verdict(second!, "fail");
  await run.say(session, "And?");
  await run.rests(session, "idle");
  const notices = feedback(run.requests().at(-1)!);
  assert.equal(notices.length, 1);
  assert.ok(!notices[0]!.includes(first!) && notices[0]!.includes(second!));
  await ended(run);
});
