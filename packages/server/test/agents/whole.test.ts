// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { DocumentView, documentState } from "@keraia/kernel/document";
import { READY, STATEMENT, calls, ended, said, test, text, wrote } from "../sessions/support.ts";
import { duo } from "./support.ts";

test("two models of different families write one document: the whole way from the question to submit, with every module as it is shipped", async () => {
  const run = await duo({
    isWhole: true,
    script: [
      ...READY,
      calls(["ask_colleague", { purpose: "find", question: "Which systems should be compared?" }]),
      calls(wrote(STATEMENT)),
      calls(["ask_colleague", { purpose: "find", question: "Is anything missing?", follow_up: true }]),
      calls(["submit", {}]),
      text("Handed over."),
    ],
    colleague: [calls(["find", { query: "retrieval" }]), text("Compare only published systems."), text("Nothing is missing.")],
  });
  const writer = await run.planned();
  await run.say(writer, "Write about retrieval, and ask your colleague.");
  await run.rests(writer, "idle");
  assert.equal(run.of("document.submitted").length, 1, said(run.requests().at(-1)!).join("\n"));

  // One conversation for both questions, and it has written nothing.
  const [branched, ...others] = run.of("session.branched");
  assert.equal(others.length, 0);
  const talk = branched!.session!;
  assert.deepEqual(run.of("input.received", talk).map(({ data, actor }) => [data.origin, actor.kind]), [["agent", "model"], ["agent", "model"]]);
  assert.deepEqual(run.events().filter(({ session, type }) => session === talk && /^(claim|document|plan)\./.test(type)), []);
  assert.deepEqual(run.of("tool.called", talk).map(({ data }) => data.tool), ["find"]);

  const seen = (await run.client.call("getSession", { params: { session: writer } })).ok();
  const usage = new Map(seen.usage.map(({ role, calls: count }) => [role, count]));
  assert.deepEqual([usage.get("generator"), usage.get("colleague")], [run.requests().length, run.asked().length]);
  assert.deepEqual((await run.client.call("getProject", {})).ok().lastUsed, { document: "review", session: writer });
  assert.deepEqual(run.read((state) => [...new DocumentView(state.of(documentState), writer, () => undefined).colleagues()]), ["faux/b"]);

  // What crossed says whose words these are.
  assert.match(said(run.asked()[0]!).join("\n"), /gen-1/);
  assert.match(said(run.requests()[3]!).at(-1)!, /gen-2/);
  await ended(run);
});
