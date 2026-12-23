// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { verifyState } from "@keraia/host";
import { reviseClaim } from "@keraia/kernel/document";
import type { Handle } from "@keraia/schema";
import { type Request, type Scene, READY, STATEMENT, calls, ended, said, scene, text, wrote, test } from "./support.ts";

const EDITED = "We compare only systems with published code.";
const claimIn = (request: Request): Handle => said(request).join("\n").match(/line 1 (c:[0-9a-z]{5})/)![1] as Handle;
const revise = (request: Request) => calls(["revise", { claim: claimIn(request), action: "replace", body: "We compare every system." }]);
const claims = (run: Scene): string[] => run.events().filter(({ type }) => type.startsWith("claim.")).map(({ type, actor }) => `${type} ${actor.kind}`);

for (const [name, answer] of [["revise", revise], ["write_section", () => calls(wrote("We compare every system."))]] as const) {
  test(`RUN-08 a ${name} written before the person's edit does not replace it, and the next one may`, async () => {
    const run = await scene({ checker: true, script: [...READY, calls(wrote(`${STATEMENT}\nThe rest is out of scope.`)), answer, revise, text("Done.")] });
    const session = await run.planned();
    const writing = run.models.hold("gen");
    await run.say(session, "Write.");
    await writing.reached;
    const held = new Promise<void>((resolve) => { void run.until(() => run.of("claim.asserted").length === 3).then(resolve); });
    const second = (writing.release(), await held, run.models.hold("gen"));
    await second.reached;
    const handle = run.of("handle.issued").filter(({ data }) => data.target.kind === "claim")[1]!.data.handle;
    run.person((tx, actor) => reviseClaim(tx.kernel, { session, actor, claim: handle, body: EDITED }));
    const before = claims(run).length;
    second.release();
    await run.rests(session, "idle");

    const denied = run.of("tool.denied");
    assert.deepEqual(denied.map(({ data }) => data.reason), ["claim_changed"]);
    const why = await run.text(denied[0]!.data.content!);
    assert.match(why, new RegExp(`${handle}: ${EDITED}`));
    assert.doesNotMatch(why, /audit|verdict/i);
    assert.deepEqual(claims(run).slice(before), ["claim.revised model"], "nothing of the refused call, and then one new version");

    // Before its next request the generator is told, once, by the kernel.
    const notices = run.of("input.received").filter(({ data }) => data.origin === "workspace_changed");
    assert.equal(notices.length, 1);
    assert.match(await run.text(notices[0]!.data.text), new RegExp(`changed the document[\\s\\S]*${handle}: ${EDITED}`));
    assert.equal(said(run.requests()[4]!).filter((words) => words.includes("A person has changed the document")).length, 1);
    await ended(run);
  });
}

test("RUN-08 an edit in another section is no reason to refuse", async () => {
  const run = await scene({ script: [...READY, calls(wrote(STATEMENT, { section: "limits" })), calls(wrote("We compare every system.")), text("Done.")] });
  const session = await run.planned();
  const first = run.models.hold("gen");
  await run.say(session, "Write.");
  await first.reached;
  const second = (first.release(), await run.until(() => run.of("claim.asserted").length === 2), run.models.hold("gen"));
  await second.reached;
  const handle = run.of("handle.issued").findLast(({ data }) => data.target.kind === "claim")!.data.handle;
  run.person((tx, actor) => reviseClaim(tx.kernel, { session, actor, claim: handle, body: EDITED }));
  second.release();
  await run.rests(session, "idle");
  assert.equal(run.of("tool.denied").length, 0);
  assert.equal(run.of("claim.asserted").length, 4);
  await ended(run);
});

test("RUN-08 an edit that comes while a request is put together is in that request", async () => {
  const run = await scene({ script: [...READY, calls(wrote(STATEMENT)), text("Done."), text("I see.")] });
  const session = await run.planned();
  await run.say(session, "Write.");
  await run.rests(session, "idle");
  const { handle } = run.of("handle.issued").findLast(({ data }) => data.target.kind === "claim")!.data;
  const gap = run.seams.steps.hold("history.read");
  await run.say(session, "Go on.");
  await gap.reached;
  run.person((tx, actor) => reviseClaim(tx.kernel, { session, actor, claim: handle, body: EDITED }));
  gap.release();
  await run.rests(session, "idle");
  assert.equal(run.requests().length, 5, "nothing was asked about how it was before");
  assert.match(said(run.requests()[4]!).join("\n"), new RegExp(`${handle}: ${EDITED}`));
  await ended(run);
});

for (const decision of ["sign", "request_revision", "reject"] as const) {
  test(`RUN-08 a section written before a person decided ${decision} on a claim of it does not replace that claim`, async () => {
    const again = calls(wrote("We compare every system."));
    const run = await scene({ script: [...READY, calls(wrote(STATEMENT)), again, again, text("Done.")] });
    const session = await run.planned();
    const first = run.models.hold("gen");
    await run.say(session, "Write.");
    await first.reached;
    const second = (first.release(), await run.until(() => run.of("claim.asserted").length === 2), run.models.hold("gen"));
    await second.reached;
    const claim = run.of("claim.asserted")[1]!;
    const { handle } = run.of("handle.issued").findLast(({ data }) => data.target.kind === "claim")!.data;
    // As REVIEW records it: a decision belongs to no session, because it holds on every branch that has this version.
    run.person((tx, actor) => tx.append({ type: "human.decided", actor, doc: tx.of(verifyState).docs.get("review")!, data: { decision, claim: claim.data.claim, version: 1, on: claim.hash } }));
    second.release();
    await run.rests(session, "idle");
    assert.deepEqual(run.of("tool.denied").map(({ data }) => data.reason), ["claim_changed"]);
    const why = await run.text(run.of("tool.denied")[0]!.data.content!);
    assert.match(why, new RegExp(`${handle}: ${STATEMENT}`));
    assert.doesNotMatch(why, /sign|reject|revision|verdict|label|verified/i, "what was decided is not for the generator");
    // Then it knows, and may. The title stays as it is.
    assert.deepEqual(claims(run), ["claim.asserted model", "claim.asserted model", "claim.retracted model", "claim.asserted model"]);
    await ended(run);
  });
}
