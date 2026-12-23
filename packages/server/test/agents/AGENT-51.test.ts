// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "../sessions/support.ts";
import { Desk, asked, opened } from "./support.ts";

test("AGENT-51 a conversation is in no list, and nobody makes it the document", async () => {
  const desk = new Desk();
  const writer = desk.session;
  const { conversation, invocation } = asked(desk);
  const other = desk.branch();
  const run = await opened(desk);
  const { client } = run;

  const { items } = (await client.call("listSessions", {})).ok();
  assert.deepEqual(items.map(({ session }) => session).sort(), [writer, other].sort());
  for (const query of [{ document: "review" }, { state: "idle" }, { state: "paused" }]) {
    assert.ok(!(await client.call("listSessions", { params: query } as never)).ok().items.some(({ session }) => session === conversation), JSON.stringify(query));
  }
  const project = (await client.call("getProject", {})).ok();
  assert.ok(!project.sessions.some(({ session }) => session === conversation));
  assert.notEqual(project.lastUsed?.session, conversation);
  const document = (await client.call("getDocument", { params: { document: "review" } })).ok();
  assert.ok(!document.branches.some(({ branch }) => branch === conversation));

  // The call leads to it, and it can be read.
  const seen = (await client.call("getSession", { params: { session: conversation } })).ok();
  assert.deepEqual(seen.askedBy, { session: writer, invocation });
  const called = (await client.call("listSessionItems", { params: { session: writer } })).ok().items.find((item) => item.kind === "tool_call");
  assert.equal(called?.kind === "tool_call" && called.refs.session, conversation);
  const question = (await client.call("listSessionItems", { params: { session: conversation } })).ok().items.find((item) => item.kind === "service_message");
  assert.deepEqual(question?.kind === "service_message" && [question.origin, question.from], ["agent", { provider: "faux", model: "gen-1", family: "faux/a" }]);

  const { length } = run.events();
  (await client.call("selectBranch", { params: { document: "review" }, body: { branch: conversation, expected: document.branch } })).refused("not_found");
  (await client.call("createSession", { body: { document: "review", continues: conversation } })).refused("invalid_request");
  (await client.call("branchSession", { params: { session: conversation }, body: { from: run.of("assistant.visible", conversation)[0]!.seq } } as never)).refused("not_branchable");
  assert.equal(run.events().length, length, "nothing was recorded");
  // It cannot be submitted: it was never given the tool.
  assert.ok(!seen.tools.includes("submit") && !seen.tools.includes("ask_colleague"));
});

test("AGENT-51 a conversation does not stand in the way of a new session, and ends with the one that asked", async () => {
  const desk = new Desk();
  const writer = desk.session;
  const { conversation } = asked(desk);
  const run = await opened(desk);
  const next = await run.create({ continues: writer });
  assert.deepEqual(run.of("session.ended").map(({ session, data }) => [session, data.reason]).sort(), [[writer, "superseded"], [conversation, "superseded"]].sort());
  const { session } = (await run.client.call("getProject", {})).ok().sessions[0]!;
  assert.equal(session, next);
  (await run.client.call("sendInput", { params: { session: conversation }, body: { text: "Go on.", mode: "queue" } })).refused("session_ended");
});
