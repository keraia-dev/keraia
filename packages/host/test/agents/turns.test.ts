// SPDX-License-Identifier: AGPL-3.0-only

// How long two models may talk, and what happens when one of them, or a person, ends it (docs/agents/design.md, cases 46
// to 48 and 50).

import assert from "node:assert/strict";
import type { FauxTurn } from "@keraia/providers";
import { Refusal } from "@keraia/host";
import type { Ulid } from "@keraia/schema";
import { QUESTIONS, STEPS } from "../../src/agents/limits.ts";
import { LIMITS } from "../../../server/src/limits.ts";
import { always, scriptedTools, standing, test } from "../../../server/test/sessions/support.ts";
import { type Request, ask, calls, conversationsOf, duo, ended, newest, questions, text, twice, writing } from "./support.ts";

const find = calls(["find", { query: "gain" }]);
/** Goes on as long as it may. */
const restless = (request: Request): FauxTurn => (request.toolChoice === "none" ? text("As far as I got: nothing was found.") : find);

test("AGENT-46 after six questions in a turn the answer is no, with a reason, and the next turn of the person counts anew", async () => {
  const { run, writer } = await writing({ colleague: () => text("Yes."), script: [...always(ask(), QUESTIONS + 2), text("Done."), ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const all = await questions(seen, writer);
    assert.deepEqual(all.map(({ how, reason }) => reason ?? how), [...always("completed" as never, QUESTIONS), "not_allowed", "not_allowed"]);
    assert.match(all.at(-1)!.content, /asked 6 questions in this turn/);
    assert.equal(conversationsOf(seen).length, QUESTIONS);
  });
});

test("AGENT-46 several questions in one answer are asked one after the other, and all of them count", async () => {
  const { run, writer } = await writing({
    colleague: () => text("Yes."),
    script: [calls(...always(["ask_colleague", { purpose: "find", question: "And?" }] as never, QUESTIONS + 1) as never[]), text("Done."), ask(), text("Done.")],
  });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  assert.deepEqual((await questions(run, writer)).map(({ how, reason }) => reason ?? how), [...always("completed" as never, QUESTIONS), "not_allowed"]);
  await run.say(writer, "Once more.");
  await run.rests(writer, "idle");
  assert.equal((await questions(run, writer)).at(-1)!.how, "completed");
  // One at a time: a conversation begins when the one before it has ended.
  const talks = conversationsOf(run).map((id) => run.events().filter(({ session }) => session === id).map(({ seq }) => seq));
  for (const [at, seqs] of talks.slice(1).entries()) assert.ok(seqs[0]! > talks[at]!.at(-1)!);
  await ended(run);
});

test("AGENT-46 the steps of both count towards the one limit after which a person has to look", async () => {
  const LIMIT = 9;
  const { run, writer } = await writing({ limits: { sessionSteps: LIMIT }, colleague: restless, script: always((request: Request) => (request.toolChoice === "none" ? text("I stop here.") : ask()) as never, 20) });
  await run.say(writer, "Go on.");
  await run.rests(writer, "paused", "step_limit");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const requests = seen.of("model.requested").filter(({ seq }) => seq > seen.of("input.received", writer).at(-1)!.seq);
    assert.equal(requests.length, LIMIT, "both together");
    const [question] = await questions(seen, writer);
    // The colleague was told in time to say what it has, and the writer had the step to read it.
    assert.deepEqual([question!.how, question!.exchange!.isAnswered], ["completed", true]);
    assert.match(question!.content, /As far as I got/);
    assert.equal(requests.at(-1)!.session, writer);
    assert.deepEqual([seen.record(writer).used, standing(seen, question!.conversation!).state], [LIMIT, "idle"]);
  });
  assert.equal(run.asked().at(-1)!.toolChoice, "none");
});

test("AGENT-47 a colleague that has used its steps answers with what it has", async () => {
  const { run, writer } = await writing({ colleague: restless, script: [ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  assert.equal(run.asked().length, STEPS);
  assert.deepEqual(run.asked().map(({ toolChoice }) => toolChoice === "none"), [...always(false as never, STEPS - 1), true]);
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [question] = await questions(seen, writer);
    assert.deepEqual([question!.output!["status"], seen.record(question!.conversation!).used, seen.record(writer).used], ["answered", STEPS, STEPS + 2]);
  });
});

test("AGENT-47 one that calls a tool in its last step as well has not answered, and the writer gets what it had said", async () => {
  const { run, writer } = await writing({ colleague: () => ({ steps: [{ text: "Let me look." }, ...find.steps] }), script: [ask(), text("I go on alone.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [question] = await questions(seen, writer);
    assert.deepEqual([question!.how, question!.output!["status"], question!.output!["reason"]], ["completed", "silent", "step_limit"]);
    assert.match(question!.content, /has not answered: it used up its steps/);
    assert.match(question!.content, /\| Let me look\./);
  });
});

const failures: { name: string; turn: FauxTurn; says: RegExp; reason: string; failure?: string }[] = [
  { name: "is signed out", turn: { steps: [{ fail: "auth" }] }, says: /nobody is signed in to it/, reason: "provider_error", failure: "auth" },
  { name: "has used up its plan", turn: { steps: [{ fail: "quota", retryAfterMs: 3_600_000 }] }, says: /used up \(\d{4}-.*; again from \d{4}-/, reason: "provider_error", failure: "quota" },
  { name: "is refused by its provider", turn: { steps: [{ fail: "content_policy" }] }, says: /its provider refused/, reason: "refusal", failure: "content_policy" },
  { name: "refuses", turn: { steps: [{ text: "I will not." }], stop: "refusal" }, says: /its provider refused to answer/, reason: "refusal" },
  { name: "is another model than was asked for", turn: { steps: [{ fail: "model_mismatch" }] }, says: /another model answered in its place/, reason: "provider_error", failure: "model_mismatch" },
];
for (const { name, turn, says, reason, failure } of failures) {
  test(`AGENT-47 a colleague that ${name}, after it had read something, gives the writer the reason and what it had`, async () => {
    const { run, writer } = await writing({ colleague: [{ steps: [{ text: "First I look for gains." }, ...find.steps] }, ...always(turn, 12)], script: [ask(), text("I go on alone.")] });
    await run.say(writer, "Go on.");
    await run.rests(writer, "idle");
    await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
      const [question] = await questions(seen, writer);
      assert.deepEqual([question!.how, question!.output!["status"], question!.output!["reason"], question!.output!["failure"]], ["completed", "silent", reason, failure]);
      assert.match(question!.content, says);
      assert.match(question!.content, /\| First I look for gains\./);
      assert.ok(!question!.content.includes("I will not."), "nothing of an answer that does not count");
      // Nobody took its place: every request of the conversation went to the colleague, and none of them to the writer's model.
      assert.deepEqual([...new Set(seen.of("model.requested", question!.conversation!).map(({ data }) => `${data.role} ${data.model}`))], ["colleague gen-2"]);
      assert.equal(seen.of("session.paused", writer).length, seen.of("session.paused", writer).filter(({ data }) => data.reason === "plan_confirmation").length, "the writer was not paused for it");
      assert.deepEqual(standing(seen, question!.conversation!), { state: "paused", reason });
    });
  });
}

test("an answer stands under the name of the model that gave it, whatever was asked for", async () => {
  const { run, writer } = await writing({ colleague: [{ steps: [{ text: "Yes." }], model: "gen-9" }], script: [ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    assert.match((await questions(seen, writer))[0]!.content, /^gen-9 \(faux, family [^)]*\) has answered\./);
  });
});

test("AGENT-47 a colleague that cannot be opened is said to be missing, and no conversation begins", async () => {
  let isGone = false;
  const { run, writer } = await writing({
    wrap: (models) => ({ ...models, open(name) { if (isGone && name === "other") throw new Refusal("not_configured", { setting: "models.other.key_env" }); return models.open(name); } }),
    colleague: [text("Yes.")], script: [ask(), text("I go on alone.")],
  });
  isGone = true;
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer], async (seen) => {
    const [question] = await questions(seen, writer);
    assert.deepEqual([question!.how, question!.reason, conversationsOf(seen).length], ["denied", "not_configured", 0]);
    assert.match(question!.content, /gen-2 .*cannot be asked.*No other model was asked\./s);
  });
  assert.equal(run.asked().length, 0);
});

test("AGENT-48 whoever stops the writer stops its colleague, in a request, in a tool call and before the first request", async () => {
  for (const where of ["request", "tool", "question.asked"] as const) {
    const tools = scriptedTools();
    const { run, writer } = await writing({ tools, colleague: where === "tool" ? [find, text("Too late.")] : [{ steps: [{ text: "I" }, "hang"] }, text("Too late.")], script: [ask(), text("Again."), ask(), text("Done.")] });
    const held = where === "tool" ? tools.hold("find") : where === "request" ? undefined : run.seams.steps.hold("history.read");
    await run.say(writer, "Go on.");
    if (where === "tool") await held!.reached;
    else if (where === "request") await run.until(() => run.asked().length === 1);
    else { await held!.reached; held!.release(); await run.until(() => conversationsOf(run).length === 1); }
    await run.abort(writer);
    held?.release();
    const [conversation] = conversationsOf(run);
    await run.rests(writer, "paused", "user");
    await run.rests(conversation!, "paused", "user");
    const { length } = run.asked();
    await run.quiet();
    assert.equal(run.asked().length, length, `${where}: the colleague is not asked any more`);
    await twice(run, [writer, conversation!], async (seen) => {
      const [question] = await questions(seen, writer);
      assert.deepEqual([question!.how, question!.reason], ["failed", "aborted"], where);
      assert.equal(seen.of("assistant.visible", conversation!).length, 0, where);
    });
  }
});

test("AGENT-48 if a person stops the colleague the writer reads that, and cannot ask it again in this turn", async () => {
  const { run, writer } = await writing({ colleague: [{ steps: ["hang"] }, text("Yes.")], script: [ask(), ask(), text("I go on alone."), ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.until(() => run.asked().length === 1);
  const [conversation] = conversationsOf(run);
  await run.abort(conversation!);
  await run.rests(writer, "idle");
  const check = async (seen: Parameters<typeof questions>[0]) => {
    const [first, second] = await questions(seen, writer);
    assert.deepEqual([first!.how, first!.output!["reason"], second!.how, second!.reason], ["completed", "user", "denied", "not_allowed"]);
    assert.match(first!.content, /the person stopped it/);
    assert.match(second!.content, /cannot ask it again before they have said something/);
    assert.deepEqual(standing(seen, conversation!), { state: "paused", reason: "user" });
  };
  await check(run);
  // The person has said something.
  await run.say(writer, "You may ask again.");
  await run.rests(writer, "idle");
  assert.equal((await questions(run, writer))[2]!.how, "completed");
  await twice(run, [writer, ...conversationsOf(run)], check);
});

test("AGENT-48 an answer in which a person took part says so, and one without does not", async () => {
  const { run, writer } = await writing({ colleague: [find, text("As you say: yes."), text("Yes.")], script: [ask(), ask(), text("Done.")] });
  const held = run.tools.hold("find");
  await run.say(writer, "Go on.");
  await held.reached;
  const [conversation] = conversationsOf(run);
  await run.say(conversation!, "Look at the second table as well.", "steer");
  held.release();
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [first, second] = await questions(seen, writer);
    assert.match(first!.content, /A person has said something in this conversation as well\./);
    assert.ok(!first!.content.includes("second table"), "but not what");
    assert.ok(!/person has said/.test(second!.content));
  });
});

test("AGENT-48 a person can go on in a conversation that nobody waits for any more", async () => {
  const { run, writer } = await writing({ colleague: [{ steps: ["hang"] }, text("Here is more."), text("And more.")], script: [ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.until(() => run.asked().length === 1);
  await run.abort(writer);
  const [conversation] = conversationsOf(run);
  await run.rests(conversation!, "paused", "user");
  const used = run.record(writer).used;
  (await run.client.call("resumeSession", { params: { session: conversation! } })).ok();
  await run.rests(conversation!, "idle");
  await run.say(conversation!, "And?");
  await run.rests(conversation!, "idle");
  await twice(run, [writer, conversation!], (seen) => {
    assert.equal(seen.of("assistant.visible", conversation!).length, 2);
    assert.deepEqual([standing(seen, writer), seen.record(writer).used], [{ state: "paused", reason: "user" }, used], "the writer has no part in it");
  });
});

test("AGENT-48 a session that is handed over while its colleague works takes nobody along", async () => {
  const { run, writer } = await writing({ colleague: [{ steps: ["hang"] }, text("Too late.")], script: [ask(), ...always(text("I go on."), 3)] });
  await run.say(writer, "Go on.");
  await run.until(() => run.asked().length === 1);
  const next = await run.create({ continues: writer });
  await run.quiet();
  const [conversation] = conversationsOf(run);
  assert.deepEqual([standing(run, writer).state, run.asked().length], ["ended", 1]);
  const [end] = run.of("session.ended", writer);
  assert.ok(run.events().filter(({ session }) => session === conversation).every(({ seq, command }) => seq < end!.seq || command?.key === end!.command?.key), "nothing of it comes later");
  assert.ok(next !== writer);
  await ended(run);
});

const places = (sessionsRunning: number) => ({ published: { ...LIMITS.published, sessionsRunning } });

test("AGENT-50 four writers that wait for colleagues have given their places back, and all of them end", async () => {
  // No colleague gets an answer before all four have sent a request. With their places still taken none could.
  const gate = Promise.withResolvers<void>();
  const run = await duo({
    limits: places(4), colleague: () => text("Yes."),
    script: (request) => (newest(request).startsWith("gen-2") ? text("Done.") : ask()),
    wrap: (models) => ({ ...models, open(name) {
      const model = models.open(name);
      return name === "other" ? { ...model, async *stream(request, signal) { await gate.promise; yield* model.stream(request, signal); } } : model;
    } }),
  });
  const stream = await run.client.stream("start");
  await stream.until("caught_up");
  const writers: Ulid[] = [];
  for (let n = 0; n < 4; n += 1) writers.push(await run.create({ document: `d${n}` }));
  for (const writer of writers) await run.say(writer, "Go.");
  await run.until(() => conversationsOf(run).length === 4 && conversationsOf(run).every((id) => run.of("model.requested", id).length === 1), "a request of all four colleagues");
  const waiting = new Map<string, string | undefined>();
  while (waiting.size < 4) {
    const { data } = await stream.until("session", ({ data: { waiting: now } }) => now?.on === "colleague");
    waiting.set(data.session, (data.waiting as { name?: string }).name);
  }
  assert.deepEqual([[...waiting.keys()].sort(), new Set(waiting.values())], [[...writers].sort(), new Set(["gen-2"])]);
  stream.close();
  gate.resolve();
  for (const writer of writers) await run.rests(writer, "idle");
  await twice(run, [...writers, ...conversationsOf(run)], async (seen) => {
    for (const writer of writers) assert.deepEqual((await questions(seen, writer)).map(({ how }) => how), ["completed"]);
  });
});

test("AGENT-50 with one place for all, a writer and its colleague take turns", async () => {
  const { run, writer } = await writing({ limits: places(1), colleague: [find, find, text("Yes.")], script: [ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  assert.equal((await questions(run, writer))[0]!.exchange!.isAnswered, true);
  await ended(run);
});
