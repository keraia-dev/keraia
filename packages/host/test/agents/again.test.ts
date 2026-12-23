// SPDX-License-Identifier: AGPL-3.0-only

// The server dies in the middle of an exchange, and the writer goes on in an old conversation (docs/agents/design.md,
// cases 49 and 52).

import assert from "node:assert/strict";
import type { Tool } from "@keraia/host";
import type { Handle, Ulid } from "@keraia/schema";
import { always, deskIn, planned, scene, scriptedTools, standing, test } from "../../../server/test/sessions/support.ts";
import { type Request, ask, calls, conversationsOf, duo, ended, handlesOf, newest, questions, said, text, twice, writing } from "./support.ts";

const more = (words: string) => ask({ question: words, follow_up: true });
const find = calls(["find", { query: "gain" }]);

test("AGENT-49 whenever the server dies in an exchange both sessions are paused, the call is closed and nothing is repeated", async () => {
  const { run, writer } = await writing({ colleague: [find, text("Yes.")], script: [ask(), text("Done.")] });
  const from = run.records.history.head.seq;
  const [roots, seen]: [string[], string[]] = [[], []];
  run.records.writer.onDurable(({ events }) => { roots.push(run.crash()); seen.push(events.map(({ type }) => type).join("+")); });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await ended(run);
  assert.ok(roots.length >= 10, seen.join(" "));

  for (const [at, root] of roots.entries()) {
    const where = `after ${seen[at]}`;
    const later = await scene({ root, script: always(text("Never asked."), 3) });
    await later.quiet();
    const events = later.events();
    assert.equal(later.requests().length, 0, `${where}: a request was repeated`);
    const [conversation] = conversationsOf(later);
    const called = later.of("tool.called", writer).filter(({ seq, data }) => seq > from && data.tool === "ask_colleague");
    const ends = events.filter(({ type, data }) => ["tool.completed", "tool.failed", "tool.denied"].includes(type) && called.some((call) => call.data.invocation === (data as { invocation?: Ulid }).invocation));
    assert.equal(ends.length, called.length, `${where}: the call has one end`);
    for (const session of [writer, ...(conversation === undefined ? [] : [conversation])]) {
      const now = standing(later, session);
      const isDone = later.of("assistant.visible", session).some(({ seq }) => seq > from);
      assert.deepEqual(now, isDone ? { state: "idle" } : { state: "paused", reason: "restart" }, `${where}: ${session === writer ? "writer" : "colleague"}`);
    }
    // An answer that the writer has got is there with its question.
    const done = ends.find(({ type }) => type === "tool.completed");
    if (done) assert.ok(later.of("input.received", conversation).some(({ data }) => data.asked === called[0]!.data.invocation), where);
    await ended(later);
  }
});

test("AGENT-49 after a restart the person goes on with the writer, which reads that its question had no result and can ask again", async () => {
  const before = await writing({ colleague: [{ steps: ["hang"] }], script: [ask()] });
  await before.run.say(before.writer, "Go on.");
  await before.run.until(() => before.run.asked().length === 1);
  const root = before.run.crash();
  await before.run.abort(before.writer);
  await before.run.rests(before.writer, "paused");
  await ended(before.run);

  const run = await duo({ root, colleague: [text("Yes.")], script: [ask(), text("Done.")] });
  await run.rests(before.writer, "paused", "restart");
  (await run.client.call("resumeSession", { params: { session: before.writer } })).ok();
  await run.rests(before.writer, "idle");
  assert.match(newest(run.requests()[0]!), /did not run to its end/);
  await twice(run, [before.writer, ...conversationsOf(run)], async (seen) => {
    assert.deepEqual((await questions(seen, before.writer)).map(({ how }) => how).at(-1), "completed");
    assert.equal(conversationsOf(seen).length, 2, "the old one stays as it was");
  });
});

test("a follow-up goes on in the same conversation, where the colleague knows what was said", async () => {
  const { run, writer } = await writing({ colleague: [text("Which year do you mean?"), text("In 2020, yes.")], script: [ask(), more("2020."), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  assert.deepEqual(run.asked()[1]!.messages.map(({ role }) => role), ["user", "assistant", "user"]);
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [first, second] = await questions(seen, writer);
    assert.equal(first!.conversation, second!.conversation);
    assert.ok(second!.content.includes("In 2020, yes.") && !second!.content.includes("Which year"), second!.content);
    assert.ok(!second!.content.includes("new conversation"));
    // Its steps for the new question are counted anew, those of the writer are not.
    assert.deepEqual([seen.record(second!.conversation!).used, seen.record(writer).used], [1, 5]);
  });
});

test("a follow-up to a colleague that had failed goes on when it can be reached again", async () => {
  const { run, writer } = await writing({ colleague: [{ steps: [{ fail: "auth" }] }, text("Yes, both times.")], script: [ask(), more("And now?"), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [first, second] = await questions(seen, writer);
    assert.deepEqual([first!.output!["status"], second!.output!["status"], first!.conversation === second!.conversation], ["silent", "answered", true]);
  });
});

test("AGENT-52 after another plan was confirmed a follow-up begins a new conversation, and the result says so", async () => {
  const { run, writer } = await writing({ colleague: () => text("Yes."), script: [ask(), text("Written."), calls(planned("Does retrieval harm?")), text("Ready."), more("And?"), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await run.say(writer, "Another plan.");
  await run.until(() => run.of("plan.recorded").length === 2);
  await run.rests(writer, "paused", "plan_confirmation");
  await run.confirm();
  await run.rests(writer, "idle");
  await run.say(writer, "Ask again.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [first, second] = await questions(seen, writer);
    assert.notEqual(first!.conversation, second!.conversation);
    assert.match(second!.content, /^This is a new conversation: the plan has changed since\./);
    assert.equal(second!.output!["isNew"], true);
  });
  assert.match(run.asked().at(-1)!.system, /Does retrieval harm\?/, "and the colleague has the new one");
});

test("AGENT-52 after the colleague has changed, the new one does not answer in the conversation of the old one", async () => {
  const { run, writer } = await writing({ colleague: [text("Yes.")], checks: [text("I would say no.")], script: [ask(), text("Written."), more("And?"), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  const next = await run.create({ continues: writer, roles: { colleague: "check" } });
  await run.say(next, "Ask again.");
  await run.rests(next, "idle");
  await twice(run, [next, ...conversationsOf(run)], async (seen) => {
    const [question] = await questions(seen, next);
    assert.equal(question!.how, "completed", question!.content);
    assert.match(question!.content, /^This is a new conversation: .*\ncheck-1 .*has answered\./);
    const talks = conversationsOf(seen);
    assert.deepEqual(talks.map((id) => [...new Set(seen.of("model.requested", id).map(({ data }) => data.model))]), [["gen-2"], ["check-1"]]);
  });
});

test("AGENT-52 a follow-up without anything to follow begins a conversation and says that there was none", async () => {
  const { run, writer } = await writing({ colleague: [text("Yes.")], script: [more("And?"), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    assert.match((await questions(seen, writer))[0]!.content, /new conversation: there is none to go on with\./);
  });
});

test("what the colleague was shown in the first question it still has in the second, and a new passage is issued to it before the question", async () => {
  const [seen1, seen2]: [Handle[], Handle[]] = [[], []];
  const { run, writer } = await writing({
    tools: papers(),
    colleague: (request: Request) => text(`It is in ${handlesOf(said(request).join("\n"), "e").join(" and ")}.`),
    script: [
      calls(["find", { query: "first" }]), (request) => { seen1.push(...handlesOf(newest(request), "e")); return ask({ purpose: "second_opinion", question: "Really?", passages: seen1 }); },
      calls(["find", { query: "second" }]), (request) => { seen2.push(...handlesOf(newest(request), "e")); return ask({ purpose: "second_opinion", question: "And here?", passages: seen2, follow_up: true }); },
      text("Done."),
    ],
  });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  const [conversation, other] = conversationsOf(run);
  assert.equal(other, undefined);
  await twice(run, [writer, conversation!], async (seen) => {
    const [, second] = await questions(seen, writer);
    assert.deepEqual([...second!.output!["passages"] as string[]].sort(), [...seen1, ...seen2].sort());
    assert.deepEqual(second!.output!["notGiven"], []);
    // It was read after the conversation had begun, so only the kernel can have handed it on.
    const issued = seen.of("handle.issued", conversation).find(({ data }) => data.handle === seen2[0]);
    assert.ok(issued && issued.seq < seen.of("input.received", conversation).at(-1)!.seq && issued.seq > seen.of("input.received", conversation)[0]!.seq);
  });
});

/** `find` of the scene finds nothing. This one finds a passage of another paper for each query. */
function papers() {
  const tools = scriptedTools();
  const finds: Tool = { spec: tools.tools.find(({ spec }) => spec.name === "find")!.spec, run: async ({ arguments: given, session }) => (tx) => {
    const { query } = given as { query: string };
    const passages = deskIn(tx, session).paper({ id: `doi:10.1000/${query}`, text: `In the ${query} paper the dense retriever wins in most of the experiments.` });
    return { content: passages.join(" "), output: null, sources: [`doi:10.1000/${query}`] };
  } };
  return { ...tools, tools: tools.tools.map((tool) => (tool.spec.name === "find" ? finds : tool)) };
}
