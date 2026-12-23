// SPDX-License-Identifier: AGPL-3.0-only

// Several commands before the feed looks again, and a client that has read between two of them. What READ says is the
// measure: whoever read at any position and applies the frames behind it knows what an answer says now.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Handle, Ulid } from "@keraia/schema";
import { recheckClaims } from "@keraia/kernel/document";
import { KERNEL, MODEL, PERSON } from "../../../kernel/test/document/support/desk.ts";
import { deskOf, dice, stroll } from "../read/walk.ts";
import { Between, type Round, faults } from "./between.ts";

const OPEN = "doi:10.1000/dense";
const OTHER = "doi:10.1000/other";
const TEXT = "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy.";

/** Writes one sentence in a section of its own. */
function write({ desk }: Between, body: string): { claim: Handle; id: Ulid } {
  const { handle, problems } = desk.line(body);
  assert.ok(handle, JSON.stringify(problems));
  return { claim: handle, id: desk.view.claim(handle)!.id };
}
/** A document with a quotation of a paper that is in order, and a client that follows it. */
async function quoted(): Promise<{ between: Between; claim: Handle; id: Ulid; evidence: Handle }> {
  const between = new Between();
  const [evidence] = between.desk.paper({ id: OPEN, text: TEXT });
  const made = write(between, `{q} [[${evidence} "${TEXT}"]].`);
  await between.live();
  return { between, evidence: evidence!, ...made };
}
/** What the claim was after each of the commands. */
const labels = ({ seen }: Round, claim: Ulid) => seen.map(({ shown }) => shown.get(claim)?.label);
const named = ({ frames }: Round, claim: Ulid) => frames.filter(({ affected }) => affected?.claims.some((one) => one.claim === claim)).map(({ type }) => type);

test("STREAM-28 a source that is retracted right after the first claim has cited it", async () => {
  const { between } = await quoted();
  const { desk } = between;
  const [evidence] = desk.paper({ id: OTHER, text: `${TEXT} Again.` });
  await between.look();
  const { id: claim } = write(between, `{q} [[${evidence} "${TEXT}"]].`);
  desk.checkSource(OTHER, "D-RETRACT", "retracted");
  const round = await between.look();
  assert.deepEqual(labels(round, claim), [undefined, "verified", "rejected"]);
  assert.deepEqual(faults(round), []);
  assert.deepEqual(named(round, claim), ["check.recorded"]);
});

test("STREAM-28 a retraction that is taken back and found again", async () => {
  const { between, id } = await quoted();
  const { desk } = between;
  desk.checkSource(OPEN, "D-RETRACT", "retracted");
  await between.look();
  desk.checkSource(OPEN, "D-RETRACT", "reinstated");
  desk.checkSource(OPEN, "D-RETRACT", "retracted");
  const round = await between.look();
  // Whoever read in between has a verified claim on the screen.
  assert.deepEqual(labels(round, id), ["rejected", "verified", "rejected"]);
  assert.deepEqual(faults(round), []);
});

test("STREAM-28 a claim that waits for its check after a change of the glossary, and has it by the time the feed looks", async () => {
  const between = new Between();
  const { desk } = between;
  const [evidence] = desk.paper({ id: OPEN, text: TEXT });
  const { id, claim } = write(between, `{q} [[${evidence} "${TEXT}"]].`);
  const { id: on } = write(between, `{i ${claim}} So it is worth a try.`);
  await between.live();
  desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["BM25"], removed: [] } });
  recheckClaims(desk, { session: desk.session });
  const round = await between.look();
  assert.equal(labels(round, id).at(1), "pending");
  assert.equal(labels(round, id).at(0), labels(round, id).at(-1));
  assert.deepEqual(faults(round), [], "also what rests on it");
  assert.ok(round.seen.at(-1)!.shown.has(on));
});

test("STREAM-28 another branch is chosen and left again before the feed looks", async () => {
  const { between, evidence } = await quoted();
  const { desk } = between;
  const [main, branch] = [desk.session, desk.branch()];
  desk.session = branch;
  const { id: only } = write(between, `{q} [[${evidence} "${TEXT}"]].`);
  await between.look();
  const choose = (to: Ulid) => desk.record({ type: "document.branch_selected", actor: PERSON, data: { document: "review", branch: to } });
  choose(branch);
  choose(main);
  const round = await between.look();
  assert.deepEqual(labels(round, only), [undefined, "verified", undefined]);
  assert.deepEqual(faults(round), []);
  assert.ok(round.frames.at(-1)!.affected?.more, "no list can name a claim that is not in the document");
});

test("STREAM-28 each claim is named once, with the last event that could have changed it", async () => {
  const { between, claim, id, evidence } = await quoted();
  const { desk } = between;
  const other = write(between, `{q} [[${evidence} "${TEXT}"]].`);
  await between.look();
  desk.decide(claim, "reject");
  desk.decide(other.claim, "reject");
  desk.decide(claim, "request_revision");
  const round = await between.look();
  assert.deepEqual(faults(round), []);
  assert.deepEqual(round.frames.map(({ affected }) => affected?.claims.map((one) => one.claim)), [undefined, [other.id], [id]]);
});

test("STREAM-26 whatever the basis of an approval covers, and what stands beside the label, is a change", async () => {
  const { between, claim, id } = await quoted();
  const { desk } = between;
  const steps: [what: string, act: () => void][] = [
    // Has no effect on the label, and an approval with the basis of before is refused.
    ["a person asks for a revision", () => desk.decide(claim, "request_revision")],
    ["a registry has a concern", () => desk.checkSource(OPEN, "D-RETRACT", "pass", undefined, ["concern"])],
    ["there is a newer version", () => desk.checkSource(OPEN, "D-VERSION", "newer_version")],
    ["the agent gives up", () => {
      const { current } = desk.view.claim(claim)!;
      desk.record({ type: "claim.parked", actor: KERNEL, session: desk.session, data: { claim: current.claim, version: current.version, attempts: 3 } });
    }],
  ];
  for (const [what, act] of steps) {
    act();
    const round = await between.look();
    assert.deepEqual(faults(round), [], what);
    assert.equal(named(round, id).length, 1, what);
  }
  // The same answer again changes nothing, and a screen stays as it is.
  desk.checkSource(OPEN, "D-VERSION", "newer_version");
  assert.deepEqual(named(await between.look(), id), []);
});

test("STREAM-26 who took a claim out is said as in an answer, whoever acts next", async () => {
  const { between, claim, id } = await quoted();
  const { desk } = between;
  desk.retract(claim, MODEL);
  desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["BM25"], removed: [] } });
  const round = await between.look();
  assert.deepEqual(faults(round), []);
  assert.deepEqual(round.frames.flatMap(({ affected }) => affected?.claims.filter((one) => one.claim === id).map(({ label, by }) => `${label} ${by}`) ?? []), ["rejected D"]);
});

test("STREAM-28 a client that becomes live does not take from another what has changed meanwhile", { timeout: 120_000 }, async () => {
  const { between, claim, id } = await quoted();
  const { desk, ledger, made } = between;
  // The feed waits for a text, and more is recorded than is worth comparing for somebody who comes new.
  const { promise: held, resolve: goOn } = Promise.withResolvers<void>();
  const read = made.blobs.read.bind(made.blobs);
  Object.assign(made.blobs, { read: async (blob: never) => { await held; return read(blob); } });
  const text = desk.blobs.put("What is known?", { class: "chat" });
  desk.record({ type: "input.received", actor: PERSON, session: desk.session, data: { origin: "user", mode: "queue", text } } as never);
  ledger.announce([]);
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => { setImmediate(resolve); });
  desk.onCommand = undefined;
  desk.decide(claim, "reject");
  for (let batch = 0; batch < 3; batch++) desk.record(...Array.from({ length: 4_000 }, () => ({ type: "handle.issued" as const, actor: KERNEL, session: desk.session, data: { handle: desk.handles.next("q"), document: "review", target: { kind: "search" as const, trace: desk.id() } } })));
  ledger.events.push(...desk.ledger.events.slice(ledger.events.length));
  const late = made.open(`${ledger.head.seq}.${ledger.head.hash.slice(7, 23)}`);
  await late.until("caught_up");
  goOn();
  const round = await between.look();
  assert.deepEqual(named(round, id), ["human.decided"]);
});

test("STREAM-26 a premise that is revised to rest on its own conclusion does not end the streams", async () => {
  const { between, claim, id } = await quoted();
  const { desk } = between;
  const title = [...desk.view.claims.values()].find(({ slot }) => slot === "heading")!.id;
  const { claim: conclusion, id: on } = write(between, `{i ${claim}} So it is worth a try.`);
  await between.look();
  desk.revise(claim, `{i ${conclusion}} So the retriever is better.`);
  const round = await between.look();
  assert.deepEqual(faults(round), []);
  assert.deepEqual(new Set(round.frames.flatMap(({ affected }) => affected?.claims.map((one) => one.claim) ?? [])), new Set([title, id, on]), "and the title, which covers what stands under it");
});

for (let seed = 1; seed <= 12; seed++) {
  test(`STREAM-28 FOLD: wherever a client has read, the frames behind that lead to the present (seed ${seed})`, { timeout: 120_000 }, async () => {
    const random = dice(seed);
    const between = new Between(deskOf(seed, random));
    await between.live();
    let wait = 1;
    for (const done of stroll(between.desk, 60, random)) {
      if (--wait > 0) continue;
      wait = 1 + Math.floor(random.roll() * 5);
      const round = await between.look();
      assert.deepEqual(faults(round), [], done.slice(-5).join("\n"));
    }
    between.desk.project.close();
    assert.deepEqual(between.made.seams.log.entries, []);
  });
}
