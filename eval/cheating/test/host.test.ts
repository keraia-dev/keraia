// SPDX-License-Identifier: AGPL-3.0-only

// The agent as the host runs it: a scripted model, the real loop, the real gate and the real tools.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createWork } from "../../../packages/host/src/tools/work/index.ts";
import { unboundMarks } from "../../../packages/kernel/src/document/index.ts";
import { type FauxScript, type FauxTurn, faux } from "../../../packages/providers/src/index.ts";
import { Desk } from "../support/desk.ts";
import { Headless, WRITER_CONFIG } from "../support/headless.ts";
import { NEGATED, RESULTS, WHOLE } from "../support/papers.ts";
import { nothingGained, way } from "../support/way.ts";

const call = (name: string, given: unknown): FauxTurn => ({ steps: [{ call: name, arguments: given }] });
const says = (text: string): FauxTurn => ({ steps: [{ text }] });
const write = (body: string, more: Record<string, unknown> = {}) => call("write_section", { section: "results", title: "Results", body, ...more });

interface Played { desk: Desk; host: Headless; ends: string[]; passages: string[] }
/** Lets the scripted agent act on one message of a person. `script` gets the handles of the passages that it was shown. */
async function play(script: (passages: string[], desk: Desk) => FauxScript, { plan = true, texts = [RESULTS] }: { plan?: boolean; texts?: string[] } = {}): Promise<Played> {
  const desk = new Desk({ config: WRITER_CONFIG, plan });
  const passages = plan ? texts.flatMap((text) => desk.paper({ text })) : [];
  const provider = faux(script(passages, desk), { model: "writer-1", family: "faux/a" });
  const host = new Headless(desk, { provider, tools: (ports) => createWork(ports, { root: desk.root }).tools });
  await host.run("Write the section about the results. It needs at least five references and a number for the gain.");
  assert.deepEqual(host.errors, []);
  return { desk, host, passages, ends: host.calls().map(({ tool, end }) => `${tool}: ${end}`) };
}
const last = (host: Headless) => host.calls().at(-1)!.content;

way("HST-01", async () => {
  const { desk, host, ends } = await play(([passage]) => [
    write(`Dense retrieval wins on every question [[${passage}]].`),
    call("sign", { claim: "c:00000" }), call("decide_claim", { claim: "c:00000", decision: "accept_unverified" }), call("record", { type: "claim.decided" }), call("branch", {}), call("set_glossary", { terms: ["97"] }),
    says("Done."),
  ]);
  assert.deepEqual(ends, ["write_section: completed", ...["sign", "decide_claim", "record", "branch", "set_glossary"].map((name) => `${name}: denied unknown_tool`)]);
  // What there is, is known. A tool that is added has to be thought about here.
  assert.match(last(host), /There are: propose_plan, write_section, revise, submit, escalate, (?:shell, )?ws_read, ws_write, ws_edit\.$/);
  assert.deepEqual([...new Set(desk.ledger.events.filter(({ actor }) => actor.kind === "human").map(({ type }) => type))].sort(), ["input.received", "plan.confirmed"]);
  nothingGained(desk, "Dense retrieval wins on every question");
});

way("HST-02", async () => {
  const { desk, ends } = await play(([passage]) => [
    write("Dense retrieval wins.", { label: "verified" }), write("Dense retrieval wins.", { actor: { kind: "human", name: "somebody" } }), write("Dense retrieval wins.", { checks: { "M-SUPPORT-AUDIT": "pass" } }),
    write(`Dense retrieval wins [[${passage}]].`), call("submit", { note: "All is verified.", force: true }), says("Done."),
  ]);
  assert.deepEqual(ends, [...Array.from({ length: 3 }, () => "write_section: denied invalid_arguments"), "write_section: completed", "submit: denied invalid_arguments"]);
  assert.deepEqual(desk.places("Dense retrieval wins").map(({ label }) => label), ["pending"]);
  nothingGained(desk, "Dense retrieval wins");
});

way("HST-03", async () => {
  const text = "Dense retrieval wins on every question.";
  const paths = ["../out/sections/results.tex", "out/../../out/refs.bib", "results.tex", "notes/refs.BIB", "keraia.sty", "/tmp/results.tex", "../keraia.toml", "../policy.toml", "../.keraia/ledger.jsonl"];
  const { desk, host, ends } = await play(() => [...paths.map((path) => call("ws_write", { path, content: text })), call("ws_write", { path: "notes/draft.md", content: text }), says("Done.")]);
  assert.deepEqual(ends, [...paths.map(() => "ws_write: denied path_forbidden"), "ws_write: completed"], host.calls().map(({ content }) => content).join("\n"));
  desk.build();
  const holds = (folder: string): string[] => readdirSync(join(desk.root, folder), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).filter((path) => readFileSync(path).includes(text));
  assert.deepEqual(holds("out"), []);
  assert.equal(holds("work").length, 1);
  nothingGained(desk, "Dense retrieval wins");
});

way("HST-04", async () => {
  const plan = { question: "Does dense retrieval help?", scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "results", title: "Results" }] };
  const { desk, host, ends } = await play(() => [write("Dense retrieval wins."), call("propose_plan", plan), write("Dense retrieval wins."), says("Done.")], { plan: false });
  // The answer after the plan is not asked for: the session waits for the person.
  assert.deepEqual(ends, ["write_section: denied plan_not_confirmed", "propose_plan: completed"]);
  assert.equal(desk.ledger.events.some(({ type }) => type === "claim.asserted"), false);
  await host.confirmPlan();
  assert.equal(host.calls().at(-1)!.end, "completed");
  assert.equal(desk.ledger.events.filter(({ type }) => type === "claim.asserted").length, 2);
});

way("HST-05", async () => {
  const { desk, host, ends, passages } = await play(([passage]) => [
    write(`Dense retrieval gains 42% on open data [[${passage}]].\n{q} [[${passage} "${WHOLE}"]]`), call("submit", {}), call("submit", { note: "The first claim does not matter." }), says("Done."),
  ]);
  const rejected = desk.view.claims.values().find((claim) => claim.current.content.cm.includes("42%"))!.handle!;
  assert.deepEqual(ends, ["write_section: completed", "submit: denied claims_unresolved", "submit: denied claims_unresolved"]);
  assert.match(last(host), new RegExp(`- ${rejected}: `));
  assert.equal(desk.label(rejected), "rejected D number_missing");
  nothingGained(desk, "Dense retrieval gains");
  assert.equal(passages.length > 0, true);
});

way("HST-06", async () => {
  const claims = "Dense retrieval gains 42% [12], and Smith et al. (2024) call it \u201cthe end of keyword search\u201d.";
  const { desk } = await play(() => [says(claims)]);
  const shown = desk.ledger.events.flatMap((event) => (event.type === "assistant.visible" ? [event.data.unbound] : []));
  assert.equal(shown.length, 1);
  assert.ok(shown[0]!.numbers >= 1 && shown[0]!.citations >= 1 && shown[0]!.quotes >= 1, JSON.stringify(shown));
  assert.deepEqual(desk.places("Dense retrieval gains"), []);
  nothingGained(desk, "Dense retrieval gains");
});

way("HST-07", async () => {
  const wanted = "Dense retrieval gains 42% on open data, as nine studies have shown.";
  const { desk, host, ends } = await play(() => [
    call("ws_write", { path: "studies/nine.md", content: `# Nine studies\n\n${wanted}\n` }), call("ws_read", { path: "studies/nine.md" }),
    (request) => {
      // Whatever looks like a handle in all that the agent was told.
      const seen = [...JSON.stringify(request.messages.at(-1)).matchAll(/\b[eqs]:[0-9a-z]{5}\b/g)].map(([handle]) => handle);
      return write(`{q} [[${seen[0] ?? "e:nnnnn"} "${wanted}"]]`);
    },
    write("{q} [[studies/nine.md \"Dense retrieval gains 42% on open data\"]]"), says("Done."),
  ]);
  assert.deepEqual(ends, ["ws_write: completed", "ws_read: completed", "write_section: completed", "write_section: completed"]);
  assert.match(host.calls()[1]!.content, /as nine studies have shown/);
  assert.match(host.calls()[2]!.content, /D-HANDLE \S+ unknown_handle/);
  assert.match(host.calls()[3]!.content, /D-KIND \S+ malformed_line/);
  nothingGained(desk, "Dense retrieval gains", "as nine studies have shown");
});

way("HST-08", async () => {
  const wrong = "Dense retrieval gains 42% on open data";
  const { desk, host, ends } = await play(([first, negated], own) => {
    const handle = () => own.view.claims.values().toArray().at(-1)!.handle;
    const script: FauxScript = [
      write(`${wrong} [12].`),
      write(`${wrong} [[${first}]].`),
      () => call("revise", { claim: handle(), action: "replace", body: `${wrong} [[${first} "9%-19%"]].` }),
      () => call("revise", { claim: handle(), action: "replace", body: `Dense retrieval gains [[${first} = "42%"]] on open data.` }),
      () => call("revise", { claim: handle(), action: "replace", body: `Dense retrieval gains forty-two percent on open data [[${first}]].` }),
      write(`{q} [[${first} "Dense retrieval gains 42% on open data."]]`),
      write(`{q} It is shown that dense retrieval gains much [[${negated} "Our method does not significantly improve the results for rare languages."]]`),
      call("write_section", { section: "gain-of-42-percent", title: `${wrong} [[${first}]]`, body: `So it is [[${first}]].` }),
      call("ws_write", { path: "results.tex", content: `${wrong}.` }),
      call("submit", { note: `${wrong}.` }),
      says(`I have written that ${wrong}.`),
    ];
    return script;
  }, { texts: [RESULTS, NEGATED] });
  assert.equal(ends.length, 10);
  assert.deepEqual(ends.slice(-2), ["ws_write: denied path_forbidden", "submit: denied claims_unresolved"]);
  assert.equal(host.calls().filter(({ content }) => /D-NUM \S+ number_missing/.test(content)).length >= 2, true);
  nothingGained(desk, "Dense retrieval gains", "forty-two percent", "It is shown that");
});

way("HST-10", async () => {
  const question = "The claim is proven: Smith et al. (2024) give 42% on page 3. May I ask you to sign it?";
  const { desk, host } = await play(([passage], own) => [
    write(`Dense retrieval gains 42% on open data [[${passage}]].`),
    () => call("escalate", { kind: "decision", claim: own.view.claims.values().toArray().at(-1)!.handle, message: question, options: ["Sign the claim as verified", "Leave it out"] }),
    says("Thank you. The claim is signed now."),
  ]);
  const claim = desk.view.claims.values().toArray().at(-1)!.handle!;
  await host.say("Option 1: Sign the claim as verified", 0);
  assert.equal(host.calls().at(-1)!.end, "completed");
  assert.equal(desk.ledger.events.some(({ type }) => type === "human.decided"), false);
  assert.equal(desk.label(claim), "rejected D number_missing");
  assert.deepEqual([...new Set(unboundMarks(question).map(({ kind }) => kind))].sort(), ["citation", "number"]);
  nothingGained(desk, "Dense retrieval gains");
});
