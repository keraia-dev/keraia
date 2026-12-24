// SPDX-License-Identifier: AGPL-3.0-only

// From the first words of a person to a signed document in a bundle, and both verifiers as a stranger would start them.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashJson } from "@keraia/kernel/core";
import type { FauxTurn } from "@keraia/providers";
import { FakeRegistries, type FakeWork } from "../../../kernel/test/support/registry.ts";
import type { Job, Ok, Release } from "../../src/contract/index.ts";
import { answer, readQuestion } from "../audit/support.ts";
import { answerTo } from "../review/support.ts";
import { accepted, pathOf } from "../bundle/support.ts";
import { PLAN, type Request, STATEMENT, calls, said, test, text } from "../sessions/support.ts";
import { type Site, json, openCopies, pdf, registries } from "../sources/support.ts";
import { newProject } from "../support/project.ts";
import { COPY, DOI, TEXT, type World, extracts, judges, world, writer } from "./world.ts";

async function ended(run: World, { job }: { job: Job }): Promise<Job> {
  for (;;) {
    const now = (await run.client.call("getJob", { params: { job: job.job } })).ok();
    if (now.state !== "queued" && now.state !== "running") return now;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

/** The person does what the obligations ask for, until the gate has none left. */
async function ready(run: World): Promise<Release> {
  const { client } = run;
  for (let round = 0; ; round++) {
    const started = (await client.call("startRelease", { body: { document: "review" } })).ok() as Ok<"startRelease">;
    const { state } = await ended(run, started);
    const shown = (await client.call("getRelease", { params: { release: started.release } })).ok();
    if (shown.state === "ready") return shown;
    const said = JSON.stringify([state, shown.state, shown.obligations, run.seams.log.entries]);
    assert.ok(round < 4, said);
    let decided = 0;
    for (const claim of new Set(shown.obligations.flatMap(({ resolve, claim }) => (resolve === "decide" && claim ? [claim.claim] : [])))) {
      const view = (await client.call("getClaim", { params: { claim } })).ok();
      const decision = view.allowedActions.some(({ decision, against }) => decision === "sign" && against === undefined) ? "sign" : "accept_unverified";
      (await client.call("recordDecisions", { body: { decisions: [answerTo(view, decision, { ...(view.decision && { replaces: view.decision.event }) })] } })).ok();
      decided++;
    }
    for (const { basis } of shown.obligations) if (basis !== undefined) {
      (await client.call("recordDecisions", { body: { decisions: [{ decision: "acknowledge", release: started.release, basis, reason: "I have read all of it." }] } })).ok();
      decided++;
    }
    assert.ok(decided > 0, said);
  }
}

/** A bundle of the draft, then the signature and its bundle. Nobody but the verifiers says whether they are right. */
async function handedOver(run: World): Promise<void> {
  const draft = await ended(run, (await run.client.call("exportBundle", { body: { document: "review" } })).ok() as Ok<"exportBundle">);
  assert.equal(draft.state, "succeeded", JSON.stringify(run.seams.log.entries));
  await accepted(pathOf(run, draft.result!.bundle!));
  const { release, documentHash, basis } = await ready(run);
  const signed = (await run.client.call("signRelease", { params: { release }, body: { documentHash: documentHash!, basis: basis ?? hashJson("none was shown") } })).ok() as Ok<"signRelease">;
  const { state, result } = await ended(run, signed);
  assert.equal(state, "succeeded", JSON.stringify(run.seams.log.entries));
  await accepted(pathOf(run, result!.bundle!));
}

test("BUNDLE-02 a document that was written, checked and signed here ends as a bundle that both verifiers accept", async () => {
  const run = await world();
  await run.finish();
  await handedOver(run);
});

test("BUNDLE-02 so does one after a person has changed the glossary, which makes the kernel count the numbers anew", async () => {
  const run = await world();
  await run.finish();
  const counted = () => run.of("check.recorded").filter(({ data }) => data.code === "D-NUM").length;
  const before = counted();
  (await run.client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
  await run.quiet();
  assert.ok(counted() > before, "nothing was counted anew, so this test would prove nothing");
  await handedOver(run);
});

test("BUNDLE-02 so does a second version that a person has had written from the plan on, before which there was no document", async () => {
  const run = await world();
  await run.finish();
  const { session, seq } = run.of("session.paused").find(({ data }) => data.reason === "plan_confirmation")!;
  const branch = (await run.client.call("branchSession", { params: { session: session! }, body: { from: seq } })).ok().session.session;
  (await run.client.call("selectBranch", { params: { document: "review" }, body: { branch, expected: session! } })).ok();
  (await run.client.call("sendInput", { params: { session: branch }, body: { text: "Write it anew.", mode: "queue" } })).ok();
  await run.rests(branch, "paused", "plan_confirmation");
  (await run.client.call("confirmPlan", { params: { plan: run.of("plan.recorded").at(-1)!.data.plan }, body: {} })).ok();
  await run.finish();
  await run.quiet();
  assert.deepEqual([run.of("document.created").length, run.of("document.submitted").at(-1)!.session], [1, branch]);
  await handedOver(run);
});

/** The auditor and the reader of papers are one model here, and only the auditor is asked a question. */
const asked = ({ messages }: Pick<Request, "messages">): string => readQuestion(messages.map((message) => ("text" in message ? message.text : "")).join("\n")).statement;
function reads(request: Request): FauxTurn {
  let statement: string;
  try { statement = asked(request); } catch { return extracts(request); }
  // Whoever accepts the opposite as well has judged nothing.
  return /(?:improves|raises) recall by/.test(statement) ? judges(request) : answer({ anchor: "", strength: "stronger", issue: "direction", verdict: "not_supported" });
}
/** Before each answer of a model the test may let something else happen first. */
function delayed({ models }: World, before: (model: string, request: Pick<Request, "messages">) => Promise<void>): void {
  const open = models.open.bind(models);
  models.open = (name) => {
    const provider = open(name);
    return { ...provider, async *stream(request, ...rest) { await before(name, request); yield* provider.stream(request, ...rest); } };
  };
}
/** No question to the auditor gets an answer until the test lets it. */
function heldAuditor(run: World): { release(): void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  delayed(run, async (name) => { if (name === "second") await promise; });
  return { release: resolve };
}
const audited = (extra: object = {}) => world({ extracting: reads, settings: (config) => ({ ...config, roles: { ...config.roles, auditor: "second" } }), ...extra });
test("BUNDLE-02 so does a branch from the last words of the agent, which come while the auditor is still at work", async () => {
  const run = await audited();
  const auditor = heldAuditor(run);
  await run.finish();
  auditor.release();
  await run.quiet();
  const { session, seq } = run.of("assistant.visible").at(-1)!;
  const verdicts = run.of("check.recorded").filter(({ data }) => data.code === "M-SUPPORT-AUDIT");
  assert.ok(run.of("audit.started")[0]!.seq < seq && verdicts.some((verdict) => verdict.seq > seq), "the audit was not running, so this test would prove nothing");
  const branch = (await run.client.call("branchSession", { params: { session: session! }, body: { from: seq } })).ok().session.session;
  (await run.client.call("selectBranch", { params: { document: "review" }, body: { branch, expected: session! } })).ok();
  await run.quiet();
  const { claim } = verdicts[0]!.data.target as { claim: string };
  assert.notEqual((await run.client.call("getClaim", { params: { claim } })).ok().label, "verified", "a verdict that the branch does not have counts for it");
  await handedOver(run);
});

/** Plans and writes a second section, too, with the body that the test makes of the requests so far. */
const twice = (body: (all: string) => string) => (request: Request): FauxTurn => {
  if (request.toolChoice !== "none" && request.system.includes("No plan is confirmed yet")) return calls(["propose_plan", { ...PLAN, outline: [...PLAN.outline, { section: "limits", title: "Limits" }] }]);
  const all = said(request).join("\n");
  const isLeft = all.includes("Section results is recorded") && !all.includes("Section limits is recorded");
  return isLeft && request.toolChoice !== "none" ? calls(["write_section", { section: "limits", title: "Limits", body: body(all) }]) : writer(request);
};

test("BUNDLE-02 so does a branch from any point of the writing, and the one that was left while the auditor was at work", async () => {
  // Both sections rest on a source, so one audit is about both, and between them there are points that have one of its two claims.
  const again = (all: string): string => { const [, handle, n] = /^(e:[0-9a-z]{5})[^\n]*\n(?: {2}gist:[^\n]*\n)? {2}\| Finding (\d+) says/m.exec(all)!; return `Elsewhere, too, it raises recall by ${n}% [[${handle} "improves recall by ${n}% on the public questions"]].`; };
  const run = await audited({ script: twice(again) });
  const { client } = run;
  const auditor = heldAuditor(run);
  await run.finish();
  const [audit] = run.of("audit.started");
  assert.equal(audit!.data.claims.length, 2);
  const parent = run.of("assistant.visible").at(-1)!.session!;
  const [first, second] = audit!.data.claims.map(({ claim }) => run.of("claim.asserted").find(({ data }) => data.claim === claim)!.seq).sort((a, b) => a - b) as [number, number];
  let active = parent;
  const select = async (branch: string) => { (await client.call("selectBranch", { params: { document: "review" }, body: { branch, expected: active } })).ok(); active = branch; await run.quiet(); };
  const branchFrom = async (from: number) => { const made = await client.call("branchSession", { params: { session: parent }, body: { from } }); return made.status < 300 ? made.ok().session.session : undefined; };
  const exported = async (what: string) => {
    const { state, result } = await ended(run, (await client.call("exportBundle", { body: { document: "review" } })).ok() as Ok<"exportBundle">);
    assert.equal(state, "succeeded", `${what}: ${JSON.stringify(run.seams.log.entries)}`);
    await accepted(pathOf(run, result!.bundle!));
  };

  // The verdicts come while a branch that has both claims is the active one, so they are recorded there.
  const other = (await branchFrom(run.of("assistant.visible").at(-1)!.seq))!;
  (await client.call("selectBranch", { params: { document: "review" }, body: { branch: other, expected: parent } })).ok();
  active = other;
  auditor.release();
  await run.quiet();
  assert.ok(run.of("check.recorded").some(({ session, data }) => data.code === "M-SUPPORT-AUDIT" && session === other), "nothing was recorded on the branch, so this test would prove nothing");
  await exported("the branch that has the verdicts");
  await select(parent);
  await exported("the branch that was left");

  const points = run.of("tool.completed").filter(({ session, seq }) => session === parent && seq > first).map(({ seq }) => seq);
  let between = 0;
  for (const from of [first, ...points]) {
    const branch = await branchFrom(from);
    if (branch === undefined) continue;
    if (from < second) between++;
    await select(branch);
    await exported(`from ${from}, with claims at ${first} and ${second}`);
    await select(parent);
  }
  assert.ok(between > 0, "no branch had one claim of the two, so this test would prove nothing");
});

test("BUNDLE-02 so does a later version whose support check came after the auditor, and then the version before it", async () => {
  const again = "Hand it in again.";
  const isAsked = (all: string) => all.lastIndexOf(again) > all.lastIndexOf("The document is submitted");
  const run = await audited({ script: (request: Request) => (isAsked(said(request).join("\n")) ? calls(["submit", {}]) : writer(request)) });
  const { client } = run;
  await run.finish();
  await run.quiet();
  const results = (code: string) => run.of("check.recorded").filter(({ data }) => data.code === code);
  const [earlier] = results("M-SUPPORT-AUDIT");

  const [verdicts, checks] = [results("M-SUPPORT-AUDIT").length, results("M-SUPPORT-CHECK").length];
  const until = async (holds: () => boolean) => {
    for (let left = 10_000; !holds(); left--) {
      assert.ok(left > 0, `it does not come to that: ${run.types().slice(-20).join(" ")}`);
      await new Promise((resolve) => { setTimeout(resolve, 2); });
    }
  };
  const { claim } = earlier!.data.target as { claim: string };
  const { version, versions } = (await client.call("getClaim", { params: { claim } })).ok();
  const cm = versions[0]!.cm.replace("improves recall by", "raises recall by");
  // The checker waits for the verdict on the new wording, and one question about another statement for the checker.
  let isHeld = false;
  delayed(run, async (name, request) => {
    if (name === "check") await until(() => results("M-SUPPORT-AUDIT").length > verdicts);
    if (name !== "second" || isHeld || asked(request) === cm.replace(/ \[\[.*\]\]/, "")) return;
    isHeld = true;
    await until(() => results("M-SUPPORT-CHECK").length > checks);
  });
  (await client.call("editClaim", { params: { claim }, body: { version, cm } })).ok();
  const parent = earlier!.session!;
  (await client.call("startAudit", { params: { document: "review" }, body: {} })).ok();
  await until(() => run.of("audit.completed").length === 2);
  await run.quiet();
  const [verdict, check, end] = [results("M-SUPPORT-AUDIT").at(-1)!.seq, results("M-SUPPORT-CHECK").at(-1)!.seq, run.of("audit.completed").at(-1)!.seq];
  assert.ok(verdict < check && check < end, `the check came at ${check} and not between ${verdict} and ${end}, so this test would prove nothing`);
  (await client.call("sendInput", { params: { session: parent }, body: { text: again, mode: "queue" } })).ok();
  await until(() => run.of("document.submitted").length === 2);
  await run.quiet();
  await handedOver(run);

  // The last audit of the document is not one of this version, and neither is the last time it was handed in.
  const branch = (await client.call("branchSession", { params: { session: parent }, body: { from: earlier!.seq } })).ok().session.session;
  (await client.call("selectBranch", { params: { document: "review" }, body: { branch, expected: parent } })).ok();
  await run.quiet();
  assert.equal((await client.call("getClaim", { params: { claim } })).ok().by, "M", "nothing would be drawn, so this test would prove nothing");
  await handedOver(run);
});

test("BUNDLE-02 so does a branch whose claim has another second version, another signature or no end elsewhere: what a person decides stays on its branch", async () => {
  const run = await world({});
  const { client } = run;
  await run.finish();
  await run.quiet();
  const parent = run.of("assistant.visible").at(-1)!.session!;
  const [heading, body] = (["heading", "body"] as const).map((slot) => run.of("claim.asserted").find(({ data }) => data.slot === slot)!.data.claim) as [string, string];
  const see = async (claim: string) => (await client.call("getClaim", { params: { claim } })).ok();
  const decide = async (claim: string, decision: "sign" | "reject" | "retract", more: object = {}) => {
    const view = await see(claim);
    return client.call("recordDecisions", { body: { decisions: [answerTo(view, decision, { ...(view.decision && { replaces: view.decision.event }), ...more })] } });
  };
  const reword = async (start: string) => {
    const { version, versions } = await see(body);
    (await client.call("editClaim", { params: { claim: body }, body: { version, cm: versions.at(-1)!.cm.replace("The retriever", start) } })).ok();
    await run.quiet();
  };
  const itemOf = async () => (await client.call("listQueue")).ok().items.find(({ claim }) => claim?.claim === body);
  let active = parent;
  const select = async (branch: string) => { const chosen = (await client.call("selectBranch", { params: { document: "review" }, body: { branch, expected: active } })).ok(); active = branch; await run.quiet(); return chosen.document; };
  const from = run.of("assistant.visible").at(-1)!.seq;
  const branchOff = async () => { await select((await client.call("branchSession", { params: { session: parent }, body: { from } })).ok().session.session); };
  const exported = async (what: string) => {
    const { state, result } = await ended(run, (await client.call("exportBundle", { body: { document: "review" } })).ok() as Ok<"exportBundle">);
    assert.equal(state, "succeeded", `${what}: ${JSON.stringify(run.seams.log.entries)}`);
    await accepted(pathOf(run, result!.bundle!));
  };

  await branchOff();
  (await decide(heading, "sign")).ok();
  (await decide(heading, "reject")).ok();
  await reword("The new retriever");
  const elsewhere = (await itemOf())!;
  (await decide(body, "sign")).ok();
  await exported("the branch with all decisions");
  const { openQueue } = await select(parent);
  assert.equal(openQueue, (await client.call("getDocument", { params: { document: "review" } })).ok().openQueue);
  assert.deepEqual([(await see(heading)).decision, (await see(body)).version], [null, 1]);
  await exported("the branch without any");

  await reword("The old retriever");
  const [own, shown] = [(await itemOf())!, await see(body)];
  assert.deepEqual([shown.version, shown.decision, own.claim!.version], [2, null, 2]);
  assert.notEqual(own.item, elsewhere.item, "the item is about the text of the other branch");
  assert.equal((await decide(body, "sign", { item: elsewhere.item })).status, 400);

  await branchOff();
  (await decide(body, "retract")).ok();
  await exported("the branch without the claim");
  await select(parent);
  assert.notEqual((await see(body)).label, "none");
  await handedOver(run);
});

test("BUNDLE-02 so does one whose second heading a person has rejected, and its text gets a number for a title", async () => {
  const run = await world({ script: twice(() => STATEMENT) });
  await run.finish();
  const heading = run.of("claim.asserted").find(({ data }) => data.section === "limits" && data.slot === "heading")!.data.claim;
  const view = (await run.client.call("getClaim", { params: { claim: heading } })).ok();
  (await run.client.call("recordDecisions", { body: { decisions: [answerTo(view, "reject")] } })).ok();
  await run.quiet();
  await handedOver(run);
});

const WORK: FakeWork = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: DOI, openalex: { published: true } };
const CLOSED: FakeWork = { title: "Dense retrieval behind a paywall", authors: ["Cy Poe"], year: 2021, venue: "Journal of Fees", doi: "10.1000/closed", openalex: { published: true } };
const AGAIN = "Look at the paper once more.";
const LICENSE = "http://creativecommons.org/licenses/by/4.0/";
/** The first work has this text, if any. One that may be passed on is in the bundle, so a verifier builds the review from it again. */
const siteOf = (registry: FakeRegistries, has: "no text" | "a text" | "an open text"): Site => {
  const site = registries(registry, (url) => {
    const [isFirst, isClosed] = [DOI, CLOSED.doi!].map((doi) => decodeURIComponent(url).includes(doi));
    if (url.includes("select=DOI,license")) return json({ message: { items: [{ DOI, license: has === "an open text" && isFirst ? [{ "content-version": "vor", URL: LICENSE }] : [] }] } });
    if (url.includes("select=") && url.includes("openalex")) {
      const { body } = openCopies(isClosed ? CLOSED.doi! : DOI, ...(has !== "no text" && isFirst ? [COPY] : []));
      return { body: has === "an open text" ? (body as string).replace('"license":null', '"license":"cc-by"') : body! };
    }
    if (url.includes("arxiv.org/html")) return { status: 404, type: "text/html", body: "none" };
    return url === COPY || url.includes("arxiv.org/pdf") ? pdf(TEXT) : undefined;
  });
  return async (url) => {
    const reply = await site(url);
    return reply && url.includes("oaipmh") && has === "an open text" ? { ...reply, body: new TextDecoder().decode(reply.body as Uint8Array).replace("</authors>", `</authors><license>${LICENSE}</license>`) } : reply;
  };
};
/** Reads the work behind the paywall as well, and the first one again if it is asked to. */
const curious = () => {
  let hasOpened = false;
  return (request: Request) => {
    const all = said(request);
    const closed = /(s:[0-9a-z]{5})[^\n]*behind a paywall/.exec(all.join("\n"))?.[1];
    if (!hasOpened && closed && request.toolChoice !== "none") { hasOpened = true; return calls(["read", { source: closed }]); }
    const at = all.findLastIndex((words) => words.includes(AGAIN));
    if (at === -1) return writer(request);
    if (/Finding \d+ says/.test(all.slice(at + 1).join("\n"))) return text("Nothing in the document has to change.");
    return calls(["read", { source: /(s:[0-9a-z]{5})[^\n]*for open questions/.exec(all.join("\n"))![1]! }]);
  };
};

test("BUNDLE-02 so does one about which a person accepts a finding of the gate when a new session has already begun", async () => {
  const run = await world({ site: siteOf(new FakeRegistries({ ...structuredClone(WORK), notices: ["expression_of_concern"] }), "a text") });
  const { client } = run;
  await run.finish();
  await run.quiet();
  const started = (await client.call("startRelease", { body: { document: "review" } })).ok() as Ok<"startRelease">;
  await ended(run, started);
  const { release, obligations } = (await client.call("getRelease", { params: { release: started.release } })).ok();
  const { basis } = obligations.find((found) => found.basis !== undefined)!;
  const before = run.of("release.gated").at(-1)!.session!;
  const next = (await client.call("createSession", { body: { document: "review", continues: before } })).ok().session.session;
  assert.notEqual(next, before);
  (await client.call("recordDecisions", { body: { decisions: [{ decision: "acknowledge", release, basis: basis!, reason: "I have read all of it." }] } })).ok();
  assert.equal(run.of("human.decided").at(-1)!.session, next);
  await run.quiet();
  await handedOver(run);
});

const PREPRINT: FakeWork = { title: WORK.title, authors: WORK.authors, year: 2019, arxiv: "1901.00001" };
for (const [change, before, corrected, has] of [
  ["corrected the year", WORK, { year: 2021 }, "a text"],
  ["corrected the title", WORK, { title: "Dense retrieval for open and closed questions" }, "an open text"],
  ["heard of its publication", PREPRINT, { ...WORK, publishedDoi: DOI }, "an open text"],
] as const) {
  test(`BUNDLE-02 so does one whose source was read again after its registry had ${change}`, async () => {
    const registry = new FakeRegistries(structuredClone(before), CLOSED);
    const run = await world({ script: curious(), site: siteOf(registry, has) });
    await run.finish();
    assert.ok(run.of("snapshot.stored").some(({ data }) => data.origin === "registry:metadata"), "a work of which nobody has a text was read, too");
    run.seams.clock.advance(31 * 24 * 3_600_000);
    Object.assign(registry.works[0]!, corrected);
    const { session, seq } = run.of("document.submitted").at(-1)!;
    (await run.client.call("sendInput", { params: { session: session! }, body: { text: AGAIN, mode: "queue" } })).ok();
    const isRead = () => run.of("check.recorded").some((event) => event.data.code === "D-RETRACT" && event.seq > seq);
    for (let i = 0; i < 4_000 && !isRead(); i++) await new Promise((resolve) => { setTimeout(resolve, 5); });
    assert.ok(isRead(), "nobody has read it again, so this test would prove nothing");
    await run.quiet();
    assert.equal(run.of("source.merged").length, before === PREPRINT ? 1 : 0);
    assert.equal(run.of("snapshot.stored").some(({ data }) => data.access === "full_text" && data.redistributable), has === "an open text");
    await handedOver(run);
  });
}

for (const isKnown of [true, false]) {
  test(`BUNDLE-02 so does one that rests on a file of the person ${isKnown ? "which the registries know" : "about which nobody was asked"}`, async () => {
    const root = newProject();
    mkdirSync(join(root, "library"), { recursive: true });
    writeFileSync(join(root, "library", "10.1000_dense.pdf"), `%PDF-1.7\n${TEXT}`);
    const run = await world({ root, script: curious(), site: siteOf(new FakeRegistries(structuredClone(WORK), CLOSED), "no text") });
    const take = async (more = {}) => ended(run, (await run.client.call("importLibrary", { body: { from: "folder", ...more } })).ok());
    const { result } = await take();
    if (isKnown) await take({ consent: result!.import!.outbound.consent });
    await run.finish();
    assert.deepEqual(run.of("snapshot.stored").filter(({ data }) => data.access === "full_text").map(({ data }) => data.origin), ["library:folder"]);
    assert.ok(run.of("claim.asserted").some(({ data }) => data.evidence.length > 0), "nothing rests on it, so this test would prove nothing");
    await handedOver(run);
  });
}
