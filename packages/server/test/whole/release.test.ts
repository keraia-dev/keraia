// SPDX-License-Identifier: AGPL-3.0-only

// From the first words of a person to a signed document in a bundle, and both verifiers as a stranger would start them.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashJson } from "@keraia/kernel/core";
import { FakeRegistries, type FakeWork } from "../../../kernel/test/support/registry.ts";
import type { Job, Ok, Release } from "../../src/contract/index.ts";
import { answerTo } from "../review/support.ts";
import { accepted, pathOf } from "../bundle/support.ts";
import { type Request, calls, said, test, text } from "../sessions/support.ts";
import { openCopies, pdf, registries } from "../sources/support.ts";
import { newProject } from "../support/project.ts";
import { COPY, DOI, TEXT, type World, world, writer } from "./world.ts";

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

const WORK: FakeWork = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: DOI, openalex: { published: true } };
const CLOSED: FakeWork = { title: "Dense retrieval behind a paywall", authors: ["Cy Poe"], year: 2021, venue: "Journal of Fees", doi: "10.1000/closed", openalex: { published: true } };
const AGAIN = "Look at the paper once more.";
const siteOf = (registry: FakeRegistries, copies: readonly string[]) => registries(registry, (url) =>
  (url.includes("select=") && url.includes("openalex") ? openCopies(decodeURIComponent(url).includes(CLOSED.doi!) ? CLOSED.doi! : DOI, ...(decodeURIComponent(url).includes(CLOSED.doi!) ? [] : copies)) : url === COPY ? pdf(TEXT) : undefined));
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

for (const [change, corrected] of [["year", { year: 2021 }], ["title", { title: "Dense retrieval for open and closed questions" }]] as const) {
  test(`BUNDLE-02 so does one whose source was read again after its registry had corrected the ${change}`, async () => {
    const registry = new FakeRegistries(structuredClone(WORK), CLOSED);
    const run = await world({ script: curious(), site: siteOf(registry, [COPY]) });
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
    await handedOver(run);
  });
}

for (const isKnown of [true, false]) {
  test(`BUNDLE-02 so does one that rests on a file of the person ${isKnown ? "which the registries know" : "about which nobody was asked"}`, async () => {
    const root = newProject();
    mkdirSync(join(root, "library"), { recursive: true });
    writeFileSync(join(root, "library", "10.1000_dense.pdf"), `%PDF-1.7\n${TEXT}`);
    const run = await world({ root, script: curious(), site: siteOf(new FakeRegistries(structuredClone(WORK), CLOSED), []) });
    const take = async (more = {}) => ended(run, (await run.client.call("importLibrary", { body: { from: "folder", ...more } })).ok());
    const { result } = await take();
    if (isKnown) await take({ consent: result!.import!.outbound.consent });
    await run.finish();
    assert.deepEqual(run.of("snapshot.stored").filter(({ data }) => data.access === "full_text").map(({ data }) => data.origin), ["library:folder"]);
    assert.ok(run.of("claim.asserted").some(({ data }) => data.evidence.length > 0), "nothing rests on it, so this test would prove nothing");
    await handedOver(run);
  });
}
