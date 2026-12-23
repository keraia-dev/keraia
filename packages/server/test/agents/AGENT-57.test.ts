// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { calls, ended, planned, said, scene, test, text } from "../sessions/support.ts";
import { duo } from "./support.ts";

const script = [calls(planned()), text("Ready.")];
const READS = [["getProject", {}], ["listSessions", {}], ["listDocuments", {}]] as const;

test("AGENT-57 without a colleague nothing in a session, a document or a request speaks of one", async () => {
  const run = await scene({ isWhole: true, script });
  const session = await run.create({ autoConfirmPlan: true });
  await run.say(session, "Write about retrieval.");
  await run.rests(session, "idle");
  const answers: unknown[] = [];
  for (const [name, given] of READS) answers.push((await run.client.call(name, given as never)).ok());
  answers.push((await run.client.call("getSession", { params: { session } })).ok(), (await run.client.call("listSessionItems", { params: { session } })).ok(), (await run.client.call("getDocument", { params: { document: "review" } })).ok());
  assert.ok(!JSON.stringify(answers).includes("colleague"), "no answer");
  const [started] = run.of("session.started");
  assert.ok(!("colleague" in started!.data.roles) && !("colleague" in started!.data.prompts), "and no empty place in the ledger");
  for (const request of run.requests()) {
    assert.ok(!(request.tools ?? []).some(({ name }) => name === "ask_colleague"), "no tool");
    assert.ok(!/colleague|another model/i.test([request.system, ...said(request)].join("\n")), "no line in the prompt");
  }
  const { setup } = (await run.client.call("getSettings", {})).ok();
  assert.deepEqual(setup.roles.colleague, { state: "never_set", binding: { method: "none" } }, "the settings say that one can be chosen");
  assert.ok(!setup.problems.some(({ role }) => role === "colleague"), "and nobody is reminded of it");
  await ended(run);
});

test("AGENT-57 with a colleague the same session has the tool, the prompt and the binding", async () => {
  const run = await duo({ isWhole: true, script });
  const session = await run.create({ autoConfirmPlan: true });
  await run.say(session, "Write about retrieval.");
  await run.rests(session, "idle");
  const [started] = run.of("session.started");
  assert.deepEqual([started!.data.roles.colleague?.method, started!.data.prompts.colleague !== undefined, started!.data.tools.names.includes("ask_colleague")], ["llm", true, true]);
  assert.ok(run.requests().every(({ tools = [] }) => tools.some(({ name }) => name === "ask_colleague")));
  const shown = (await run.client.call("getSession", { params: { session } })).ok();
  assert.equal(shown.roles.colleague?.method, "llm");
  assert.ok(!shown.usage.some(({ role }) => role === "colleague"), "a row for it comes with its first answer");
});
