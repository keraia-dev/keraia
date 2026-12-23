// SPDX-License-Identifier: AGPL-3.0-only

// FOLD (catalogue, section 5): a client that applies `affected` to what it has read knows the same labels as somebody
// who reads now. The document is a real one of the kernel; the present labels are computed anew after every step, once
// by the kernel and once by the oracle of the read side, which knows the kernel only from its documents.

import assert from "node:assert/strict";
import { test } from "node:test";
import { labelClaims, DocumentView, documentState } from "@keraia/kernel/document";
import type { BlobRef, Handle, LedgerEvent, Slug, SourceId, Ulid } from "@keraia/schema";
import { Desk, KERNEL, MODEL, PERSON, auditor } from "../../../kernel/test/document/support/desk.ts";
import { activeBranch, oracle } from "../read/oracle.ts";
import type { StreamFrame } from "../../src/contract/index.ts";
import { claimState } from "../../src/read/claims.ts";
import { Look } from "../../src/read/look.ts";
import { type Bench, ScriptedLedger, bench, settle } from "./bench.ts";
import { seeded } from "./random.ts";

type Affected = NonNullable<Extract<StreamFrame, { event: "ledger" }>["data"]["affected"]>;
/** `shown`: all that an answer says about it, as a list or a document prints it. */
interface Known { version: number; label: string; by: string | undefined; shown?: string }

const OPEN = "doi:10.1000/dense";
const CLOSED = "doi:10.1000/closed";
const TEXT = (n: number) => `Study ${n} says that the dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy, whatever the length of the passages is.`;

/** The labels of all documents as somebody who reads now gets them. */
function present(ledger: ScriptedLedger, documents: readonly Slug[]): Map<Ulid, Known> {
  const all = new Map<Ulid, Known>();
  const answers = ledger.read((state) => new Map([...new Look(state, "label@1+render@1", Infinity).documents()].flatMap((doc) => [...doc.statuses.values()].map((status) => [status.claim.id, JSON.stringify(claimState(doc, status))] as const))));
  for (const document of documents) {
    const head = activeBranch(ledger.events, document);
    if (!head) continue;
    ledger.read((state) => {
      for (const [claim, { version, result }] of labelClaims(new DocumentView(state.of(documentState), head, () => undefined))) {
        all.set(claim, { version: version.version, label: result.label === "none" ? "rejected" : result.label, by: result.label === "none" ? undefined : result.by, shown: answers.get(claim)! });
      }
    });
  }
  return all;
}

/** Two documents over the same two sources, and a client that keeps a copy of both. */
class Follower {
  readonly desk: Desk;
  readonly made: Bench;
  readonly ledger: ScriptedLedger;
  readonly documents: Slug[] = ["review", "other"];
  readonly handles: Record<string, Handle[]> = { review: [], other: [] };
  readonly evidence: Record<string, Handle[]> = {};
  readonly sessions: Record<string, Ulid> = {};
  readonly copy = new Map<Ulid, Known>();
  #reader!: ReturnType<Bench["open"]>;
  get frames() { return this.#reader.frames; }
  /** How often the client was told to read again. */
  again = 0;

  constructor(seed: number) {
    this.desk = new Desk({ auditor: true, seed });
    this.evidence["review"] = [...this.desk.paper({ id: OPEN, text: TEXT(1) }), ...this.desk.paper({ id: CLOSED, text: TEXT(2), checks: { "D-RETRACT": null } })];
    this.sessions["review"] = this.desk.session;
    this.#second();
    this.ledger = new ScriptedLedger([...this.desk.ledger.events]);
    this.made = bench({ ledger: this.ledger, blobs: { read: async (blob: BlobRef) => this.desk.blobs.get(blob) } as never });
  }

  #second(): void {
    const { desk } = this;
    const first = this.desk.ledger.events.find(({ type }) => type === "session.started") as LedgerEvent<"session.started">;
    const [session, plan] = [desk.id(), desk.id()];
    desk.record(
      { type: "session.started", actor: KERNEL, session, data: { ...first.data, document: "other" } },
      { type: "plan.recorded", actor: MODEL, session, data: { plan, document: "other", version: 1, question: "And elsewhere?", scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "results", title: "Results" }] } },
      { type: "plan.confirmed", actor: PERSON, session, data: { plan, auto: false } },
      { type: "document.created", actor: KERNEL, session, data: { document: "other", title: "Other", language: "en", plan } },
    );
    this.sessions["other"] = session;
    this.evidence["other"] = desk.ledger.events.flatMap((event) => {
      if (event.type !== "handle.issued" || event.data.target.kind !== "fragment") return [];
      const handle = desk.handles.next("e");
      desk.record({ type: "handle.issued", actor: KERNEL, session, data: { handle, document: "other", target: event.data.target } });
      return [handle];
    });
  }

  in(document: Slug): Desk {
    this.desk.session = this.sessions[document]!;
    return this.desk;
  }

  async start(): Promise<void> {
    this.#reader = this.made.open();
    await this.#reader.until("status");
    this.#read();
  }
  #read(): void {
    this.copy.clear();
    for (const [claim, known] of present(this.ledger, this.documents)) this.copy.set(claim, known);
  }

  /** Does something in the kernel, lets it reach the client, and compares. */
  async step(what: string, act: () => void): Promise<Affected[]> {
    const before = present(this.ledger, this.documents);
    act();
    const events = this.desk.ledger.events.slice(this.ledger.events.length);
    if (events.length === 0) return [];
    this.ledger.events.push(...events);
    this.ledger.announce(events);
    const last = this.ledger.head.seq;
    const got: Affected[] = [];
    let mark = this.#reader.frames.length;
    await this.#reader.until("ledger", ({ data }) => data.seq === last);
    const listed = new Set<Ulid>();
    for (; mark < this.#reader.frames.length; mark++) {
      const frame = this.#reader.frames[mark]!;
      const affected = frame.event === "ledger" ? frame.data.affected : undefined;
      if (!affected) continue;
      got.push(affected);
      for (const { claim, version, label, by } of affected.claims) {
        listed.add(claim);
        this.copy.set(claim, { version, label, by });
      }
      if (affected.more) {
        this.again++;
        this.#read();
      }
    }
    const now = present(this.ledger, this.documents);
    const told = got.some(({ more }) => more);
    for (const [claim, { version, label, by, shown }] of now) {
      const mine = this.copy.get(claim);
      assert.deepEqual([mine?.version, mine?.label], [version, label], `${what}: label of ${claim}`);
      if (label !== "rejected" || by) assert.equal(mine?.by, by, `${what}: class of ${claim}`);
      assert.equal(listed.has(claim) || told, told || before.get(claim)?.shown !== shown, `${what}: ${claim} is ${listed.has(claim) ? "listed without a change" : "changed and not listed"}`);
    }
    if (!told) assert.deepEqual(new Set(this.copy.keys()), new Set(now.keys()), `${what}: claims`);
    // What the kernel computes is what its documents promise. A difference is a defect of one of them.
    for (const document of this.documents) for (const [claim, said] of oracle(this.ledger.events, document)) if (said.label) assert.equal(this.copy.get(claim)?.label, said.label, `${what}: ${claim} by the documents`);
    return got;
  }
}

const claimsOf = (affected: readonly Affected[]) => new Set(affected.flatMap(({ claims }) => claims.map(({ claim }) => claim)));

async function written(seed = 1): Promise<Follower & { ids(document: Slug): Ulid[] }> {
  const follower = new Follower(seed);
  await follower.start();
  for (const document of follower.documents) {
    await follower.step("write", () => {
      const [open, closed] = follower.evidence[document]!;
      const lines = follower.in(document).write(`They report that it [[${open} "outperforms a strong Lucene-BM25 system"]].\nIt gains [[${closed} = "9%-19%"]].\nWe think that this matters.`).lines;
      // The first line is the title of the section.
      follower.handles[document]!.push(...lines.slice(1).map(({ handle }) => handle!));
    });
    await follower.step("infer", () => {
      const { lines } = follower.in(document).write(`{i ${follower.handles[document]![0]}} So it is worth a try.`, { section: "limits", title: "Limits" });
      follower.handles[document]!.push(lines.at(-1)!.handle!);
    });
  }
  const ids = (document: Slug) => follower.handles[document]!.map((handle) => { follower.in(document); return follower.desk.view.claim(handle)!.id; });
  return Object.assign(follower, { ids });
}

test("STREAM-26 a retraction found for one document names the claims of every document that cites the source", async () => {
  const follower = await written();
  const { desk, step, ids } = follower;
  assert.deepEqual([follower.copy.size, follower.again], [12, 0]);
  const affected = await step.call(follower, "retraction", () => follower.in("other").checkSource(OPEN, "D-RETRACT", "retracted"));
  assert.equal(affected.length, 1);
  // The two that cite it, and the two that rest on those.
  assert.deepEqual(claimsOf(affected), new Set([ids("review")[0], ids("review")[3], ids("other")[0], ids("other")[3]]));
  assert.ok(affected[0]!.claims.every(({ label }) => label === "rejected" || label === "pending"));
  assert.equal(desk.ledger.head.seq, follower.ledger.head.seq);
});

test("STREAM-26 a premise that is rejected, another auditor, a term of the glossary and a new policy", async () => {
  const follower = await written(2);
  const { ids } = follower;
  const [quote, value, authorial, inference] = ids("review");
  const rejected = await follower.step("rejected premise", () => follower.in("review").decide(follower.handles["review"]![0]!, "reject"));
  assert.deepEqual(claimsOf(rejected), new Set([quote, inference]));
  assert.equal(rejected[0]!.claims.find(({ claim }) => claim === quote)!.by, "H");

  // An audit is several commands. The client may have read between two of them, so it is told to read again (STREAM-28).
  await follower.step("verdict", () => { follower.in("review").verdict(follower.handles["review"]![1]!, "M-SUPPORT-AUDIT", "pass", auditor()); });
  const { again } = follower;
  const other = await follower.step("another auditor", () => {
    follower.in("review").continue("judge-2");
    follower.sessions["review"] = follower.desk.session;
  });
  assert.ok(claimsOf(other).has(value!), "its verdict was by the auditor before");
  assert.ok(!claimsOf(other).has(authorial!));

  await follower.step("term", () => { follower.desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["BM25"], removed: [] } }); });
  await follower.step("term gone", () => { follower.desk.record({ type: "glossary.updated", actor: PERSON, data: { added: [], removed: ["BM25"] } }); });
  assert.equal(follower.again, again);
});

test("STREAM-26 a claim that was taken out is shown as rejected, by whom it was", async () => {
  const follower = await written(6);
  const [, value, authorial] = follower.handles["review"]!;
  const labelled = (affected: Affected[]) => affected.flatMap(({ claims }) => claims.map(({ label, by }) => `${label} ${by}`));
  // The basis of a title covers what stands under it, so that nobody signs it with an old text on the screen. So it is named, too.
  assert.deepEqual(labelled(await follower.step("by the model", () => { follower.in("review").retract(value!, MODEL); })), ["authorial undefined", "rejected D"]);
  assert.deepEqual(labelled(await follower.step("by the reader", () => { follower.in("review").retract(authorial!, PERSON); })), ["authorial undefined", "rejected H"]);
});

test("STREAM-26 a passed verdict counts when its audit is complete, and the last event of the audit names the claim", async () => {
  const follower = await written(7);
  const [quote, value] = follower.handles["review"]!;
  const [quoteId] = follower.ids("review");
  await follower.step("audit", () => { follower.in("review").startAudit(); });
  await follower.step("verdicts", () => { for (const [claim, verdict] of [[quote!, "pass"], [value!, "fail"]] as const) follower.in("review").verdict(claim, "M-SUPPORT-AUDIT", verdict, auditor()); });
  const done = await follower.step("complete", () => { follower.in("review").endAudit(); });
  assert.ok(claimsOf(done).has(quoteId!), JSON.stringify(done));
});

test("STREAM-26 of several commands at once each frame names the claims that its own event has changed", async () => {
  const follower = await written(8);
  const { desk, ledger } = follower;
  const [quote, value, authorial] = follower.handles["review"]!;
  const [quoteId, valueId, authorialId, inferenceId] = follower.ids("review");
  const from = ledger.events.length;
  await follower.step("three commands", () => {
    follower.in("review").decide(quote!, "reject");
    desk.decide(value!, "reject");
    desk.decide(authorial!, "reject");
  });
  const named = ledger.events.slice(from).map(({ seq }) => follower.frames.find((frame) => frame.event === "ledger" && frame.data.seq === seq)).map((frame) => (frame?.event === "ledger" ? claimsOf(frame.data.affected ? [frame.data.affected] : []) : undefined));
  // The inference rests on the first and on nothing that the others are about.
  assert.deepEqual(named, [new Set([quoteId, inferenceId]), new Set([valueId]), new Set([authorialId])]);
});

test("STREAM-26 a switch to another branch tells the client to read again", async () => {
  const follower = await written(3);
  let branch: Ulid | undefined;
  await follower.step("branch", () => { branch = follower.in("review").branch(); });
  await follower.step("written on the branch", () => {
    follower.desk.session = branch!;
    follower.desk.write(`Again it [[${follower.evidence["review"]![0]} "outperforms a strong Lucene-BM25 system"]].`, { section: "more", title: "More" });
  });
  const choose = (to: Ulid) => () => { follower.desk.record({ type: "document.branch_selected", actor: PERSON, data: { document: "review", branch: to } }); };
  const chosen = await follower.step("chosen", choose(branch!));
  assert.equal(claimsOf(chosen).size, 2, "the title and the claim that only this branch has");
  assert.deepEqual((await follower.step("back", choose(follower.sessions["review"]!))).map(({ more }) => more), [true]);
});

test("STREAM-26 more claims than a frame may name are said to be more", async () => {
  const follower = await written(4);
  const evidence = follower.evidence["review"]![0]!;
  await follower.step("many", () => { follower.in("review").write(Array.from({ length: 230 }, (_, n) => `Finding number of kind ${String.fromCharCode(97 + (n % 26))} is that it [[${evidence} "outperforms a strong Lucene-BM25 system"]].`).join("\n"), { section: "many", title: "Many" }); });
  const affected = await follower.step("retraction", () => follower.in("review").checkSource(OPEN, "D-RETRACT", "retracted"));
  assert.deepEqual(affected.map(({ claims, more }) => [claims.length, more]), [[200, true]]);
});

test("STREAM-26 history has no affected, and somebody who joins between two changes knows the second", async () => {
  const follower = await written(5);
  const late = follower.made.open();
  await late.until("status");
  assert.ok(late.ledger.every(({ data }) => data.affected === undefined));
  const both = await follower.step("retraction", () => follower.in("review").checkSource(OPEN, "D-RETRACT", "retracted"));
  await settle();
  const frame = await late.until("ledger");
  assert.deepEqual([frame.data.affected], both);
});

for (let seed = 10; seed < 22; seed++) {
  test(`STREAM-26 FOLD: whatever happens, applying affected gives the labels of a new reading (seed ${seed})`, { timeout: 60_000 }, async () => {
    const random = seeded(seed);
    const follower = await written(seed);
    const { desk } = follower;
    const pick = <T>(from: readonly T[]): T => from[random(from.length)]!;
    let audit: Slug | undefined;
    const attempt = (act: () => void) => () => {
      // The kernel refuses what makes no sense, for example to revise a claim of another branch.
      try { act(); } catch (error) { if (!(error instanceof Error) || error.name === "TypeError") throw error; }
    };
    for (let count = 0; count < 45; count++) {
      const document = pick(follower.documents);
      follower.in(document);
      const live = follower.handles[document]!.filter((handle) => desk.view.claim(handle));
      const handle = pick(live);
      const evidence = pick(follower.evidence[document]!);
      const acts: Record<string, () => void> = {
        write: () => { follower.handles[document]!.push(...desk.write(pick([`It [[${evidence} "outperforms a strong Lucene-BM25 system"]].`, `{i ${handle}} So it matters.`, "We like it.", `It gains 77% [[${evidence}]].`]), { section: `s${count}` }).lines.flatMap((line) => line.handle ?? [])); },
        revise: () => { desk.revise(handle, pick([`Indeed it [[${evidence} "outperforms a strong Lucene-BM25 system"]].`, "We changed our mind."])); },
        retract: () => { desk.retract(handle, pick([MODEL, PERSON])); },
        // As a person takes a claim out: both events in one command.
        withdraw: () => {
          const { current, state } = desk.view.claim(handle)!;
          // Nobody can take it out twice.
          if (state === "retracted") return;
          const about = { claim: current.claim, version: current.version };
          desk.record({ type: "human.decided", actor: PERSON, session: desk.session, data: { decision: "retract", ...about, on: current.hash } }, { type: "claim.retracted", actor: PERSON, session: desk.session, data: { ...about, reason: "human" } });
        },
        verdict: () => { if (!audit || audit === document) desk.verdict(handle, "M-SUPPORT-AUDIT", pick(["pass", "fail", "inconclusive"]), auditor(pick(["judge-1", "judge-2"]))); },
        checked: () => { desk.verdict(handle, "M-SUPPORT-CHECK", pick(["pass", "fail"])); },
        decide: () => { desk.decide(handle, pick(["sign", "reject", "accept_unverified", "request_revision"])); },
        source: () => { desk.checkSource(pick([OPEN, CLOSED]) as SourceId, "D-RETRACT", pick(["pass", "retracted", "timeout", "reinstated"])); },
        identity: () => { desk.checkSource(pick([OPEN, CLOSED]) as SourceId, "D-ID", pick(["pass", "not_found", "offline"])); },
        merge: () => { desk.record({ type: "source.merged", actor: PERSON, session: desk.session, data: { from: CLOSED, into: OPEN, reason: "human", responses: [] } }); },
        // The same bytes again, this time as an abstract only.
        refetched: () => { desk.paper({ id: OPEN, text: TEXT(1), origin: pick(["registry:abstract", "oa:acl"]), checks: { "D-ID": null, "D-SNAPSHOT-ID": null, "D-RETRACT": null } }); },
        glossary: () => { desk.record({ type: "glossary.updated", actor: PERSON, data: pick([{ added: ["BM25"], removed: [] }, { added: [], removed: ["BM25"] }]) }); },
        auditor: () => { desk.continue(pick(["judge-1", "judge-2", null]), pick([undefined, "Judge strictly."])); follower.sessions[document] = desk.session; },
        audit: () => { if (audit) { follower.in(audit); desk.endAudit(pick(["completed", "aborted"])); audit = undefined; } else { desk.startAudit(); audit = document; } },
        park: () => { const { current, state } = desk.view.claim(handle)!; if (state === "active") desk.record({ type: "claim.parked", actor: KERNEL, session: desk.session, data: { claim: current.claim, version: current.version, attempts: 3 } }); },
      };
      // `continue` of the desk knows only the first document.
      if (document === "other") delete acts["auditor"];
      const name = pick(Object.keys(acts));
      await follower.step(`${count} ${name}`, attempt(acts[name]!));
    }
    assert.deepEqual(follower.made.seams.log.entries, []);
  });
}
