// SPDX-License-Identifier: AGPL-3.0-only

// How much crosses, what a question needs, and a conversation that has no room left (docs/agents/design.md, section 5).

import assert from "node:assert/strict";
import type { Tool } from "@keraia/host";
import type { Handle } from "@keraia/schema";
import { LISTED, PASSAGES, PASSAGE_CHARS, WORDS } from "../../src/agents/limits.ts";
import { deskIn, scriptedTools, test } from "../../../server/test/sessions/support.ts";
import { type Request, ask, calls, conversationsOf, handlesOf, newest, questions, said, text, twice, writing } from "./support.ts";

const find = calls(["find", { query: "gain" }]);
const named = (request: Request): Handle[] => handlesOf(said(request).join("\n"), "e");

const PLAIN = "The dense retriever was compared with a sparse one on the same questions. ";
/** Letters of the mathematical alphabets count twice. Otherwise twelve passages of our segmenter, of 1,200 characters at most, stay below the limit. 596 of them behind the first sentence fill three passages, with no short one left over. */
const WIDE = "\u{1D41D}\u{1D41E}\u{1D427}\u{1D42C}\u{1D41E} ";
/** `find` gives a paper of so many paragraphs that repeat these words so many times. */
function library(paragraphs: number, words: string, times: number) {
  const tools = scriptedTools();
  const body = Array.from({ length: paragraphs }, (_, n) => `Paragraph ${n + 1} says this. ${words.repeat(times)}`.trim()).join("\n\n");
  const finds: Tool = { spec: tools.tools.find(({ spec }) => spec.name === "find")!.spec, run: async ({ session }) => (tx) => ({ content: deskIn(tx, session).paper({ id: "doi:10.1000/long", text: body }).join(" "), output: null, sources: ["doi:10.1000/long"] }) };
  return { ...tools, tools: tools.tools.map((tool) => (tool.spec.name === "find" ? finds : tool)) };
}

test("an answer is cut at 16,000 characters, says so, and is whole in the conversation", async () => {
  const long = `${"a".repeat(WORDS)}THE END`;
  const { run, writer } = await writing({ colleague: [text(long)], script: [ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [question] = await questions(seen, writer);
    assert.ok(!question!.content.includes("THE END") && question!.content.includes(`the first ${WORDS} of ${WORDS + 7} characters`));
    assert.equal((question!.content.match(/a{100,}/g) ?? []).join("").length, WORDS);
    assert.equal(await seen.text(seen.of("assistant.visible", question!.conversation!)[0]!.data.text), long);
  });
});

for (const [name, words, times] of [["twelve passages", PLAIN, 6], ["26,000 characters of them", WIDE, 596]] as const) {
  test(`an answer brings along no more than ${name}, and lists the others`, async () => {
    const { run, writer } = await writing({ tools: library(PASSAGES + 6, words, times), colleague: [find, (request) => text(`Everything: ${named(request).join(" ")}`)], script: [ask(), text("Done.")] });
    await run.say(writer, "Go on.");
    await run.rests(writer, "idle");
    await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
      const [question] = await questions(seen, writer);
      const all = named(run.asked()[1]!);
      const shown = question!.output!["passages"] as Handle[];
      const line = question!.content.split("\n").find((words) => words.startsWith("Not shown"))!;
      const left = handlesOf(line);
      const more = Number(/ and (\d+) more$/.exec(line)?.[1] ?? 0);
      assert.ok(all.length > PASSAGES, `${all.length} passages`);
      assert.ok(new Set([...shown, ...left]).size === shown.length + left.length && [...shown, ...left].every((handle) => all.includes(handle)), "none twice, and none that was not named");
      assert.equal(shown.length + left.length + more, all.length, "each is shown, listed or counted");
      assert.equal(more > 0, all.length - shown.length > LISTED);
      const size = question!.content.split("\n").filter((one) => one.includes(words.trim())).join("").length;
      if (words === PLAIN) assert.equal(shown.length, PASSAGES);
      else assert.ok(shown.length < PASSAGES && size > PASSAGE_CHARS - 3_000 && size <= PASSAGE_CHARS + shown.length * 10, `${shown.length} passages with ${size} characters`);
    });
  });
}

test("a second opinion needs something to read, and counter-evidence a claim; without them nobody is asked", async () => {
  const { run, writer } = await writing({ colleague: [text("Yes.")], script: [ask({ purpose: "second_opinion" }), ask({ purpose: "counter_evidence" }), ask({ claim: "e:22222" }), ask({ passages: ["e:22222"] }), ask({ question: "a".repeat(4_001) }), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer], async (seen) => {
    assert.deepEqual((await questions(seen, writer)).map(({ reason }) => reason), ["invalid_arguments", "invalid_arguments", "invalid_arguments", "unknown_handle", "invalid_arguments"]);
    assert.equal(conversationsOf(seen).length, 0);
  });
  assert.equal(run.asked().length, 0);
});

test("a conversation that has no room left answers with what it has, and a follow-up begins a new one and says why", async () => {
  const usage = { input: 195_000, output: 10, cacheRead: 0, cacheWrite: 0 };
  const { run, writer } = await writing({
    colleague: [{ steps: [...find.steps, { usage }] }, { steps: [{ text: "As far as I got: no." }, { usage }] }, text("Now yes.")],
    script: [ask(), ask({ follow_up: true }), text("Done.")],
  });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  assert.deepEqual(run.asked().map(({ toolChoice }) => toolChoice), ["auto", "none", "auto"]);
  assert.match(newest(run.asked()[1]!), /your last step for this question/);
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [first, second] = await questions(seen, writer);
    assert.match(first!.content, /As far as I got: no\./);
    assert.match(second!.content, /^This is a new conversation: there is no room left in the last one\./);
    assert.notEqual(first!.conversation, second!.conversation);
    assert.ok(conversationsOf(seen).every((id) => seen.of("context.epoch_started", id).length === 1), "none of them begins anew by itself");
  });
});
