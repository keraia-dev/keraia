// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { LedgerEvent } from "@keraia/schema";
import { type Scene, agent, always, assertAcceptable, calls, ended, said, scene, test, text } from "./support.ts";

const branch = (run: Scene, session: string, from: number) => run.client.call("branchSession", { params: { session }, body: { from } });

/** Whether a history can end here, worked out from the events alone. */
function isBoundary(events: readonly LedgerEvent[], session: string, from: number): boolean {
  const last = events[from];
  if (last?.session !== session || (last.command && last.command.index < last.command.count - 1)) return false;
  const open = new Set<string>();
  for (const { type, data } of events.slice(0, from + 1)) {
    if (type === "model.requested") open.add(`${data.call}/${data.attempt}`);
    else if (type === "model.responded") open.delete(`${data.call}/${data.attempt}`);
    else if (type === "tool.called") open.add(data.invocation);
    else if (type === "tool.completed" || type === "tool.denied" || type === "tool.failed") open.delete(data.invocation);
  }
  return open.size === 0;
}

test("RUN-20 from every event of a session a branch is refused, or it begins with a history that a provider accepts", async () => {
  const run = await scene({ script: always(agent, 400) });
  const session = await run.create();
  await run.say(session, "Write about retrieval.");
  await run.rests(session, "paused", "plan_confirmation");
  await run.confirm();
  await run.rests(session, "idle");
  const history = run.events();
  const parent = history.filter((event) => event.session === session);

  const branches: { from: number; session: string }[] = [];
  for (const { seq } of history) {
    const answer = await branch(run, session, seq);
    if (isBoundary(history, session, seq)) branches.push({ from: seq, session: answer.ok().session.session });
    else answer.refused("not_branchable");
  }
  assert.ok(branches.length > 8, `${branches.length} branches`);
  (await branch(run, session, run.events().length + 10)).refused("not_branchable");
  assert.deepEqual(run.events().filter((event) => event.session === session), parent, "the parent has not changed");

  for (const { from, session: made } of branches) {
    const before = run.requests().length;
    await run.quiet();
    assert.equal(run.requests().length, before, "a branch does nothing by itself, whatever waited in the parent");
    await run.say(made, "Tell me.");
    await run.until(() => { const { pause, steps } = run.record(made); return pause !== undefined || steps.length > 0; });
    const request = run.requests()[before]!;
    assertAcceptable(request);
    const digest = said(request).join("\n");
    const later = history.filter(({ seq, type }) => seq > from && type === "handle.issued").map(({ data }) => (data as { handle: string }).handle);
    for (const handle of later) assert.ok(!digest.includes(handle), `${handle} came after event ${from}`);
    await run.until(() => { const { pause, steps } = run.record(made); return pause !== undefined || steps.at(-1)?.text !== undefined; });
    await run.quiet();
  }
  await ended(run);
});

test("RUN-20 a branch of a session that is running leaves it alone, and only a person makes it the document", async () => {
  const run = await scene({ script: [calls(["propose_plan", { question: "Q?", scope: { registries: [], include: [], exclude: [] }, outline: [{ section: "results", title: "Results" }] }]), text("I begin."), calls(["find", { query: "x" }]), text("Done.")] });
  const session = await run.create();
  await run.say(session, "Write.");
  await run.rests(session, "paused", "plan_confirmation");
  const from = run.of("session.paused")[0]!.seq;
  await run.confirm();
  await run.rests(session, "idle");
  const finding = run.tools.hold("find");
  await run.say(session, "Go.");
  await finding.reached;
  (await branch(run, session, run.records.history.head.seq)).refused("not_branchable");
  const made = (await branch(run, session, from)).ok().session;
  assert.deepEqual([made.state, made.branch, made.document], ["idle", made.session, "review"]);
  finding.release();
  await run.rests(session, "idle");
  assert.equal(run.of("tool.completed").length, 2);
  // The active branch is still the one of the parent, so the next session of the document goes on from there.
  const next = (await run.client.call("createSession", { body: { document: "review", continues: session } })).ok().session;
  assert.equal(next.continues, session);
  // In another document there is nothing of this one.
  const other = await run.create({ document: "other" });
  (await branch(run, other, from)).refused("not_branchable");
  (await branch(run, "01J00000000000000000000000", from)).refused("not_found");
  await ended(run);
});
