// SPDX-License-Identifier: AGPL-3.0-only

// The runner without a real model: does it ask what an audit asks, and does it see what a scripted auditor does?

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MAX_OUTPUT } from "../../../packages/host/src/verify/ask.ts";
import { VERIFIER_PROMPT } from "../../../packages/host/src/verify/prompt.ts";
import { DEFAULT_AUDITOR, type FauxProvider, type FauxTurn, faux } from "../../../packages/providers/src/index.ts";
import { type Reply, askAll, localAuditor, modelAuditor } from "../ask.ts";
import { MISREADINGS } from "../hand.ts";
import { DENIALS, PAPERS } from "../material.ts";
import { EACH, type Item, KINDS, questions } from "../questions.ts";
import { Kept, Usage, choose, complete, kindsFor, main } from "../run.ts";
import { comparison, figures, report } from "../score.ts";

const ITEMS = questions();
const FEW = questions({ each: 2 });
const wrong = (items: readonly Item[]) => items.filter(({ isRight }) => !isRight);
const right = (items: readonly Item[]) => items.filter(({ isRight }) => isRight);
const folder = () => { const made = mkdtempSync(join(tmpdir(), "keraia-auditor-")); after(() => { rmSync(made, { recursive: true, force: true }); }); return made; };

// ---- scripted auditors

const textOf = (request: unknown): string => JSON.stringify((request as { messages: unknown }).messages);
/** The question of a request, found by what stands in it. */
const itemOf = (items: readonly Item[], request: unknown): Item => {
  const text = textOf(request);
  const inside = (words: string) => text.includes(JSON.stringify(words).slice(1, -1));
  return items.find(({ statement, passages }) => inside(`>\n${statement}\n</claim`) && passages.every((passage) => inside(passage.text.join(""))) && text.split("<passage ").length - 1 === passages.length)!;
};
const USAGE = { input: 1_000, output: 200, cacheRead: 0, cacheWrite: 0 };
const said = (value: object, turn: Partial<FauxTurn> = {}): FauxTurn => ({ steps: [{ text: JSON.stringify(value) }, { usage: USAGE }], ...turn });
const pass = ({ passages }: Item): FauxTurn => said({ anchor: passages[0]!.text.join("").split(". ")[0]!, strength: "same", issue: "none", verdict: "supported" });
const fail = (): FauxTurn => said({ anchor: "", strength: "stronger", issue: "scope", verdict: "not_supported" });

const auditorOf = (items: readonly Item[], how: (item: Item, n: number) => FauxTurn, turns = 4 * items.length): FauxProvider => {
  let n = 0;
  return faux(Array.from({ length: turns }, () => (request: unknown) => how(itemOf(items, request), n++)), { model: "judge-1", family: "faux/b" });
};
async function asked(items: readonly Item[], how: (item: Item, n: number) => FauxTurn): Promise<{ provider: FauxProvider; replies: Reply[]; reason: string | undefined }> {
  const [provider, replies] = [auditorOf(items, how), [] as Reply[]];
  const reason = await askAll(modelAuditor(provider), items, { keep: (reply) => { replies.push(reply); } });
  return { provider, replies, reason };
}
const PRICE = { input: "1.5", output: "7.5" };

// ---- the questions

test("there are twenty wrong statements of every kind, and a right one of the same look beside each", () => {
  assert.equal(new Set(ITEMS.map(({ id }) => id)).size, ITEMS.length);
  for (const kind of KINDS) {
    const own = ITEMS.filter(({ kinds }) => kinds.includes(kind));
    assert.equal(wrong(own).length, EACH, kind);
    assert.ok(right(own).length >= EACH - 1, `${kind}: ${right(own).length} right ones`);
    // The interval takes the answers as independent of each other, so no paper may give most of them.
    assert.ok(new Set(wrong(own).map(({ id }) => id.split("/")[1])).size >= EACH / 2, kind);
  }
  // What is wrong about one passage is never called right about the same one.
  const said = (item: Item) => JSON.stringify([item.statement, item.passages.map(({ text }) => text.join("")).sort()]);
  const [no, yes] = [new Set(wrong(ITEMS).map(said)), new Set(right(ITEMS).map(said))];
  assert.deepEqual([...no].filter((one) => yes.has(one)), []);
});

test("nothing in the questions tells which ones are wrong", () => {
  // Same papers, same parts, no word for it. The IDs do tell, and they are not sent.
  const shapes = (items: readonly Item[]) => new Set(items.flatMap(({ passages }) => passages.map(({ about }) => about.map(([name]) => name).join())));
  assert.deepEqual(shapes(wrong(ITEMS)), shapes(right(ITEMS)));
  const papers = [...PAPERS, ...DENIALS, ...MISREADINGS];
  assert.equal(new Set(papers.map(({ id }) => id)).size, papers.length);
  for (const { title, text } of papers) assert.ok(!/\b(?:probe|test case|altered|benchmark)\b/i.test(title), `${title}: ${text.slice(0, 40)}`);
});

test("with a larger number the smaller set stays a part of it, so nothing is asked twice", () => {
  const all = new Set(ITEMS.map(({ id }) => id));
  for (const { id } of wrong(questions({ each: 5 }))) assert.ok(all.has(id), id);
  assert.deepEqual(questions({ only: ["scope"] }).filter(({ isRight }) => !isRight).map(({ id }) => id).toSorted(), wrong(ITEMS).filter(({ kinds }) => kinds.includes("scope")).map(({ id }) => id).toSorted());
});

// ---- asking

test("a request is that of an audit: its instructions, its form, its room for an answer, and nothing else", async () => {
  const [item] = FEW;
  const { provider } = await asked([item!], pass);
  const [request] = provider.requests as unknown as [{ system: unknown; maxOutput?: number; output?: { name: string } }];
  assert.ok(JSON.stringify(request.system).includes(JSON.stringify(VERIFIER_PROMPT).slice(1, 200)));
  assert.equal(request.maxOutput, MAX_OUTPUT);
  assert.equal(request.output?.name, "support");
  const text = textOf(request);
  assert.ok(!text.includes(item!.id) && !item!.kinds.some((kind) => text.includes(kind)), "the request must not say what kind of question it is");
  assert.match(text, /<claim [0-9a-f]{16}>/);
});

test("an auditor that sees everything, one that passes everything and one that refuses everything", async () => {
  const [good, lax, strict] = await Promise.all([
    asked(ITEMS, (item) => (item.isRight ? pass(item) : fail())), asked(ITEMS, pass), asked(ITEMS, fail),
  ].map(async (one) => figures(ITEMS, (await one).replies, PRICE)));
  const share = ({ rejected, total }: { rejected: number; total: number }) => rejected / total;
  assert.deepEqual([share(good!.wrong), share(good!.byHand), share(good!.right), good!.unanswered], [1, 1, 0, 0]);
  assert.deepEqual([share(lax!.wrong), share(lax!.right), lax!.wrong.passed], [0, 0, lax!.wrong.total]);
  assert.deepEqual([share(strict!.wrong), share(strict!.right)], [1, 1]);
  assert.match(report("x", strict!), /It refuses everything, so what it noticed means nothing/);
  assert.match(report("x", lax!), /It lets everything pass/);
  assert.doesNotMatch(report("x", good!), /everything/);
  // 20 of 20 mean at least 83%, and not a hundred.
  const { wrong: scope } = good!.kinds.find(({ kind }) => kind === "scope")!;
  assert.deepEqual([scope.rejected, scope.total, scope.high], [20, 20, 1]);
  assert.ok(scope.low > 0.83 && scope.low < 0.84, String(scope.low));
  assert.equal(good!.costUsd, (ITEMS.length * (1_000 * 1.5 + 200 * 7.5)) / 1e6);
  assert.deepEqual(good!.models, ["judge-1"]);
});

test("blind to one kind: that kind shows it, and the others do not", async () => {
  const { replies } = await asked(ITEMS, (item) => (item.isRight || item.kinds.includes("padding") ? pass(item) : fail()));
  const { kinds } = figures(ITEMS, replies, undefined);
  for (const { kind, wrong: { rejected, passed, total } } of kinds) assert.deepEqual([rejected, passed], kind === "padding" ? [0, total] : [total, 0], kind);
});

test("no verdict is not a noticed error, and a failure of the provider is not one of the auditor", async () => {
  const how: Record<string, () => FauxTurn> = {
    malformed: () => ({ steps: [{ text: "I think it is fine." }, { usage: USAGE }] }), refused: () => ({ steps: [{ text: "" }], stop: "refusal" }), undecided: () => said({ anchor: "", strength: "same", issue: "none", verdict: "cannot_determine" }),
    contradictory: () => said({ anchor: "x", strength: "stronger", issue: "none", verdict: "supported" }), invented: () => said({ anchor: "words that stand nowhere at all", strength: "same", issue: "none", verdict: "supported" }),
    other: () => said({ anchor: "", strength: "same", issue: "none", verdict: "not_supported" }, { model: "judge-2" }), broken: () => ({ steps: [{ fail: "invalid_request", detail: "no such parameter" }] }),
  };
  const items = wrong(FEW).filter(({ kinds }) => !kinds.includes("by_hand")).slice(0, 7 + 1);
  const { replies, provider } = await asked(items, (item) => { const at = items.indexOf(item); return at === 7 ? fail() : Object.values(how)[at]!(); });
  const verdicts = items.map(({ id }) => replies.find((reply) => reply.id === id)!).map(({ verdict, reason }) => `${verdict} ${reason?.split(":")[0]}`);
  assert.deepEqual(verdicts, [
    "inconclusive malformed_output", "inconclusive provider_refusal", "inconclusive cannot_determine", "inconclusive cannot_determine", "inconclusive anchor_not_found", "none model_mismatch", "none provider_error", "fail not_supported",
  ]);
  // Like an audit, it asks twice more for an answer of the right form. All three are paid for.
  assert.equal(provider.requests.length, 7 + 3);
  assert.equal(replies.find(({ id }) => id === items[0]!.id)!.usage.input, 3_000);
  const { wrong: all, unanswered } = figures(items, replies, undefined);
  assert.deepEqual([all.total, all.rejected, all.undecided, unanswered], [6, 1, 5, 2]);
  assert.match(report("x", figures(items, replies, undefined)), /Not answered: 2\. They count nowhere/);
});

test("a second model behind the same name is not this auditor", async () => {
  const items = FEW.slice(0, 6);
  const provider = auditorOf(items, (_, n) => said({ anchor: "", strength: "stronger", issue: "scope", verdict: "not_supported" }, { model: n < 3 ? "judge-1-2026-09-01" : "judge-1-2026-10-01" }));
  const replies: Reply[] = [];
  await askAll(modelAuditor(provider), items, { atOnce: 1, keep: (reply) => { replies.push(reply); } });
  assert.deepEqual(replies.map(({ verdict }) => verdict), ["fail", "fail", "fail", "none", "none", "none"]);
});

test("a run that cannot go on says why, keeps what was answered, and the next one asks only the rest", async () => {
  const [out, items, chosen] = [folder(), FEW, { name: "some/judge-1", price: PRICE }];
  const first = auditorOf(items, (_, n) => (n < 5 ? fail() : { steps: [{ fail: "quota", detail: "the credit is used up" }] }));
  const kept = new Kept(chosen, out);
  assert.match((await complete(modelAuditor(first), { items, kept, price: PRICE, atOnce: 1 }))!, /credit is used up/);
  assert.equal(kept.replies.size, 5);
  // The process ended in the middle of a line.
  const file = join(out, readdirSync(out)[0]!);
  appendFileSync(file, '{"id":"scope/x');
  const again = new Kept(chosen, out);
  assert.equal(again.replies.size, 5);
  const second = auditorOf(items, fail);
  assert.equal(await complete(modelAuditor(second), { items, kept: again, price: PRICE }), undefined);
  assert.equal(second.requests.length, items.length - 5);
  assert.equal(new Kept(chosen, out).replies.size, items.length);
  assert.equal(figures(items, [...again.replies.values()], PRICE).unanswered, 0);
  // Another prompt makes another auditor, so its answers must not be mixed with these.
  writeFileSync(file, readFileSync(file, "utf8").replace(/"prompt":"[0-9a-f]{8}/, '"prompt":"00000000'));
  assert.throws(() => new Kept(chosen, out), Usage);
});

test("if nothing is answered at the beginning, it does not go on", async () => {
  const { reason, provider } = await asked(ITEMS, () => ({ steps: [{ fail: "invalid_request", detail: "no such model" }] }));
  assert.match(reason!, /none of the first 8 questions was answered.*no such model/);
  assert.ok(provider.requests.length < 16, String(provider.requests.length));
});

test("a budget ends the run once it is spent", async () => {
  const [items, kept] = [ITEMS.slice(0, 40), new Kept({ name: "x" }, undefined)];
  // 0.003 USD for each answer.
  const reason = await complete(modelAuditor(auditorOf(items, fail)), { items, kept, price: PRICE, budget: 0.03, atOnce: 1 });
  assert.match(reason!, /budget of 0\.03 USD is spent/);
  assert.equal(kept.replies.size, 10);
});

test("the small model on this machine gives a probability, and the policy says what it means", async () => {
  const chosen = choose("minicheck");
  assert.ok(!kindsFor(chosen).includes("context"), "it is not shown what stands around a passage");
  const items = questions({ each: 2, only: kindsFor(chosen) });
  const seen: string[] = [];
  const checker = { score: async ([asked]: readonly { claim: string; document: string }[]) => { seen.push(asked!.document); return { ok: true as const, scores: [["0.9000", "0.5000", "0.1000"][seen.length % 3]!] }; } };
  const replies: Reply[] = [];
  await askAll(localAuditor(checker, chosen.limits!), items, { atOnce: 1, keep: (reply) => { replies.push(reply); } });
  assert.deepEqual(replies.slice(0, 3).map(({ verdict, score }) => [verdict, score]), [["inconclusive", "0.5000"], ["fail", "0.1000"], ["pass", "0.9000"]]);
  assert.ok(seen.every((document, n) => document === items[n]!.passages.map(({ text }) => text.join("")).join("\n\n")));
  assert.equal(figures(items, replies, chosen.price).costUsd, 0);
  const missing = await askAll(localAuditor({ score: async () => ({ ok: false, reason: "worker_unavailable", detail: "there is no local checker" }) }, chosen.limits!), items, { keep() {} });
  assert.match(missing!, /none of the first \d+ questions was answered.*worker_unavailable/);
});

// ---- the command

test("the auditor is the one that Keraia proposes, any other by its name, or an entry of a project", () => {
  const proposed = choose(undefined);
  assert.equal(proposed.name, `${DEFAULT_AUDITOR.service}/${DEFAULT_AUDITOR.model}`);
  assert.ok(proposed.price && proposed.config);
  assert.deepEqual(choose(proposed.name).config, proposed.config);
  // Names of models have slashes.
  assert.equal(choose("openrouter/some-vendor/some-model").config?.model, "some-vendor/some-model");
  for (const name of ["gemini-helium", "nowhere/x", "constructor/x"]) assert.throws(() => choose(name), Usage, name);

  const project = folder();
  const settings = (text: string) => { writeFileSync(join(project, "keraia.toml"), `[project]\nname = "x"\n[models.mine]\nprovider = "openai-chat"\nmodel = "judge-1"\nbase_url = "http://localhost:1/v1"\nprice = { input = "2", output = "3" }\n[roles]\n${text}\n`); };
  settings('auditor = "mine"');
  assert.deepEqual([choose(undefined, project).name, choose("mine", project).price], ["openai-chat/judge-1", { input: "2", output: "3" }]);
  assert.throws(() => choose("yours", project), Usage);
  settings('auditor = "none"');
  assert.throws(() => choose(undefined, project), /names no auditor/);
  settings('auditor = "minicheck"');
  writeFileSync(join(project, "policy.toml"), 'schema = "keraia/policy@1"\n[support]\nminicheck = { pass_at = "0.80", fail_at = "0.20" }\n');
  assert.deepEqual(choose(undefined, project).limits, { pass_at: "0.80", fail_at: "0.20" });
});

test("a dry run asks nothing, and earlier runs stand side by side", async () => {
  const printed: string[] = [];
  const print = (text: string) => { printed.push(text); };
  assert.equal(await main(["--dry"], print), 0);
  assert.match(printed.join("\n"), new RegExp(`${ITEMS.length} questions, ${wrong(ITEMS).length} about wrong statements`));
  await assert.rejects(main(["--dry", "--only", "scope,sope"], print), /There is no kind sope/);
  await assert.rejects(main(["--dry", "--each", "0"], print), Usage);
  await assert.rejects(main(["--budget", "5", "openai/a-model-without-a-price"], print), /what openai\/a-model-without-a-price costs/);

  const out = folder();
  for (const [name, how] of [["a/one", (item: Item) => (item.isRight ? pass(item) : fail())], ["b/two", pass]] as const) {
    await complete(modelAuditor(auditorOf(FEW, how)), { items: FEW, kept: new Kept({ name, price: PRICE }, out), price: PRICE });
  }
  printed.length = 0;
  const files = readdirSync(out).map((file) => join(out, file)).toSorted();
  assert.equal(await main(["--show", ...files], print), 0);
  const all = printed.join("\n").split("\n").find((line) => line.startsWith("All of these"))!;
  assert.match(all, /34 of 34\s+0 of 34/);
  printed.length = 0;
  appendFileSync(files[0]!, `${JSON.stringify({ id: "scope/x/000000000000", verdict: "pass", seconds: 1, usage: USAGE })}\n`);
  assert.equal(await main(["--show", files[0]!], print), 0);
  assert.match(printed[0]!, /^a\/one \(\d{4}-\d\d-\d\d\)/);
  assert.match(printed[1]!, /1 answers belong to questions that have changed since/);
  assert.ok(comparison([{ name: "x", found: figures([], [], undefined) }]).includes("price unknown"));
});
