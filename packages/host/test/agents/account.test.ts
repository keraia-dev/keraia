// SPDX-License-Identifier: AGPL-3.0-only

// What an exchange leaves in the account of a document: families, labels, searches, usage, exports (docs/agents/design.md,
// cases 44, 45, 53, 56 and 57).

import assert from "node:assert/strict";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DocumentView, documentState, labelClaims } from "@keraia/kernel/document";
import type { Handle, LedgerEvent } from "@keraia/schema";
import { roleUsage } from "../../src/calls/usage.ts";
import { generatorFamilies, relationOf } from "../../src/verify/summary.ts";
import { PAPER, READY, STATEMENT, handleIn, paraphrase, scene, test, wrote } from "../../../server/test/sessions/support.ts";
import { replay } from "../../../server/test/sessions/replay.ts";
import { type Request, type Scene, ask, calls, conversationsOf, ended, handlesOf, questions, said, text, twice, viewOf, writing } from "./support.ts";

const FAMILY = "faux/b";
/** Reads what there is to read and says that all of it holds. */
const agrees = [calls(["search", { query: "of the colleague" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]), (request: Request) => text(`I agree with every sentence, see ${handleIn(request, "e")}.`)];
const works = [
  calls(["search", { query: "of the writer" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]),
  (request: Request) => calls(wrote(`${paraphrase(handleIn(request, "e"))}\n${STATEMENT}`)),
];
/** The one that rests on a source. */
const claimOf = (run: Scene, session: string): Handle => viewOf(run, session, (view) => [...view.claims.values()].find(({ current }) => current.content.kind === "paraphrase")!.handle!);

test("AGENT-44 a colleague that has answered is of the writers, one that has only failed is not, and that is what the auditor is compared with", async () => {
  for (const [turns, families] of [[[text("Yes.")], ["faux/a", FAMILY]], [Array.from({ length: 8 }, () => ({ steps: [{ fail: "auth" as const }] })), ["faux/a"]]] as const) {
    const { run, writer } = await writing({ colleague: turns, script: [...works, ask(), text("Done.")] });
    await run.say(writer, "Go on.");
    await run.rests(writer, "idle");
    await twice(run, [writer, ...conversationsOf(run)], (seen) => {
      const found = viewOf(seen, writer, generatorFamilies);
      assert.deepEqual([...found].sort(), families);
      assert.equal(relationOf(FAMILY, found), families.length === 2 ? "same" : "different");
    });
  }
});

test("AGENT-45 every label is the same with the conversation, without its texts, and without the conversation", async () => {
  const { run, writer } = await writing({ checker: true, colleague: agrees, script: [...works, ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await run.verdict(claimOf(run, writer), "pass");
  const labels = (state: Parameters<Parameters<Scene["read"]>[0]>[0]) => viewIn(state, writer);
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [question] = await questions(seen, writer);
    assert.match(question!.content, /I agree with every sentence/);
    const now = seen.read(labels);
    assert.equal(now.length, 3, "the title and two sentences");
    const talk = new Set<string | undefined>(conversationsOf(seen));
    const all = seen.events();
    const without = all.filter(({ session }) => !talk.has(session));
    assert.ok(without.length < all.length - 5);
    assert.deepEqual(labels(replay(without) as never), now, "without the conversation");
  });
});

test("AGENT-45 nobody needs a text of a conversation: a server without any of them gives the same labels", async () => {
  const before = await writing({ checker: true, colleague: agrees, script: [...works, ask(), text("Done.")] });
  await before.run.say(before.writer, "Go on.");
  await before.run.rests(before.writer, "idle");
  await before.run.verdict(claimOf(before.run, before.writer), "pass");
  const labels = before.run.read((state) => viewIn(state, before.writer));
  const root = before.run.crash();
  const events = await ended(before.run);

  const talk = new Set<string | undefined>(events.flatMap((event) => (event.type === "session.branched" && event.data.asked !== undefined ? [event.session] : [])));
  const asked = new Set<unknown>(events.flatMap((event) => (event.type === "input.received" && event.data.asked !== undefined ? [event.data.asked] : [])));
  const isTalk = (event: LedgerEvent) => talk.has(event.session) || asked.has((event.data as { invocation?: unknown }).invocation);
  const textsIn = (list: readonly LedgerEvent[]): Set<string> => {
    const found = new Set<string>();
    JSON.stringify(list, (_, value: unknown) => {
      const { sha256, class: kind } = (value ?? {}) as { sha256?: string; class?: string };
      if (sha256 !== undefined && (kind === "model_traffic" || kind === "chat")) found.add(sha256.replace("sha256:", ""));
      return value;
    });
    return found;
  };
  const others = textsIn(events.filter((event) => !isTalk(event)));
  const gone = [...textsIn(events.filter(isTalk))].filter((hash) => !others.has(hash));
  assert.ok(gone.length >= 8, `${gone.length} texts`);
  const files = readdirSync(join(root, ".keraia"), { recursive: true, encoding: "utf8" });
  for (const hash of gone) {
    const file = files.find((path) => path.replaceAll("/", "").endsWith(hash));
    assert.ok(file, `the text ${hash} is stored`);
    rmSync(join(root, ".keraia", file));
  }
  const later = await scene({ root });
  assert.deepEqual(later.read((state) => viewIn(state, before.writer)), labels);
  assert.equal(labels.length, 3);
  await later.stop();
});
/** Labels as the kernel gives them, with their reasons. */
function viewIn(state: Parameters<Parameters<Scene["read"]>[0]>[0], session: string): unknown[] {
  const view = new DocumentView(state.of(documentState), session, () => undefined);
  return [...labelClaims(view).values()].map(({ result }) => result);
}

test("AGENT-53 a search and a work of the colleague belong to the document, with the session that made them", async () => {
  const { run, writer } = await writing({ colleague: agrees, script: [...works, ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], (seen) => {
    const [conversation] = conversationsOf(seen);
    const covered = viewOf(seen, writer, (view) => seen.of("search.performed").filter((event) => view.covers({ seq: event.seq, session: event.session! })).map(({ session }) => session));
    assert.deepEqual(covered, [writer, conversation]);
  });
});

test("AGENT-56 whatever crosses names every source whose words it holds, in both directions", async () => {
  const { run, writer } = await writing({
    colleague: agrees,
    script: [...works, (request) => ask({ purpose: "second_opinion", question: "Really?", passages: handlesOf(said(request).join("\n"), "e").slice(0, 1) }), text("Done.")],
  });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const [conversation] = conversationsOf(seen);
    const blobs = [...seen.of("input.received", conversation).map(({ data }) => data.text), ...seen.of("assistant.visible", conversation).map(({ data }) => data.text), ...seen.of("tool.completed", writer).filter(({ data }) => data.invocation === seen.of("input.received", conversation)[0]!.data.asked).flatMap(({ data }) => [data.content!, data.output])];
    assert.ok(blobs.length >= 4);
    let holding = 0;
    for (const blob of blobs) {
      assert.equal(blob.class, "model_traffic");
      if ((await seen.text(blob)).includes(PAPER.slice(20, 80))) holding += 1;
      assert.ok("sources" in blob && blob.sources.includes("doi:10.1000/dense"), JSON.stringify(blob));
    }
    assert.ok(holding >= 2, "the question and the result both hold the passage");
  });
});

test("AGENT-56 a passage that only the colleague has read brings its source along to the writer", async () => {
  const { run, writer } = await writing({ colleague: agrees, script: [ask(), text("Done.")] });
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  await twice(run, [writer, ...conversationsOf(run)], async (seen) => {
    const { data } = seen.of("tool.completed", writer).at(-1)!;
    assert.ok((await seen.text(data.content!)).includes(PAPER.slice(20, 80)));
    for (const blob of [data.content!, data.output]) assert.ok("sources" in blob && blob.sources.includes("doi:10.1000/dense"), JSON.stringify(blob));
    // And so does everything that repeats it from here on.
    const last = seen.of("model.requested", writer).at(-1)!;
    assert.ok(JSON.stringify(last.data).includes("doi:10.1000/dense"), JSON.stringify(last.data));
  });
});

test("AGENT-57 without a colleague there is no tool, no rule about one, and no row in the account", async () => {
  const run = await scene({ script: [...READY, text("Done.")] });
  const writer = await run.planned();
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  for (const { system, tools = [] } of run.requests()) assert.ok(!tools.some(({ name }) => name === "ask_colleague") && !/colleague|another model/i.test(system));
  assert.deepEqual(run.read((state) => roleUsage(state, {})).map(({ role }) => role), ["generator", "extractor", "checker", "auditor"]);
  await ended(run);
});

test("AGENT-57 with one there is the rule that agreement proves nothing, and a row once it was used", async () => {
  const { run, writer } = await writing({ colleague: [{ steps: [{ text: "Yes." }, { usage: { input: 7, output: 3, cacheRead: 0, cacheWrite: 0 } }] }], script: [ask(), text("Done.")] });
  const rows = (seen: Scene) => seen.read((state) => roleUsage(state, {}));
  assert.deepEqual(rows(run).map(({ role }) => role), ["generator", "extractor", "checker", "auditor"], "chosen, and not used yet");
  await run.say(writer, "Go on.");
  await run.rests(writer, "idle");
  assert.ok(run.requests().every(({ system }) => system.includes("That it agrees with you proves nothing")));
  assert.ok(run.asked().every(({ system, tools = [] }) => !tools.some(({ name }) => !["search", "read", "find"].includes(name)) && !/propose_plan|submit/.test(system)), "the colleague has three tools and is told of no other");
  await twice(run, [writer, ...conversationsOf(run)], (seen) => {
    const row = rows(seen).find(({ role }) => role === "colleague")!;
    assert.deepEqual([row.calls, row.unknownCalls, row.input, row.output], [1, 0, 7, 3]);
  });
});

test("requests that a client has sent by itself count as calls whose usage nobody knows", async () => {
  const base = { ts: "2026-12-23T00:00:00.000Z", session: "S", doc: null };
  const events = [
    { ...base, seq: 0, type: "model.requested", data: { call: "C", attempt: 1, role: "colleague", provider: "claude-cli", model: "m" } },
    { ...base, seq: 1, type: "model.responded", data: { call: "C", attempt: 1, outcome: "ok", stop: "end", model: "m", family: "f", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, unasked: 2 } },
  ];
  const row = roleUsage(replay(events as never) as never, {}).find(({ role }) => role === "colleague")!;
  assert.deepEqual([row.calls, row.unknownCalls, row.input], [3, 2, 1]);
});
