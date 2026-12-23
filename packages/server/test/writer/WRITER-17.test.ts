// SPDX-License-Identifier: AGPL-3.0-only

// What belongs to the writer and the kernel here: a cause of one event is always accepted, its consequences may follow in
// commands of their own, and until then nobody sees an old result. Which module writes them, and that it goes on after a
// restart, is for REVIEW (REVIEW-12). Mutation: a check counts whatever the glossary was (law D39).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BlobStore, type Ledger, foldEvents } from "@keraia/kernel/core";
import { DocumentView, type Kernel, documentState, labelClaims, readFrom, recheckClaims, writeSection } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { LedgerEvent, NewEvent, Ulid } from "@keraia/schema";
import { MODEL } from "../../../kernel/test/document/support/desk.ts";
import { HumanContext } from "../../src/ports/index.ts";
import { ledgerOf } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { copyOf, projectWithClaims, withCore } from "./support.ts";

const CLAIMS = 120;
const LIMIT = 50;
const human = HumanContext.of({ username: "reader" });
const glossary = (added: string[], removed: string[]): NewEvent => ({ type: "glossary.updated", actor: human.actor, data: { added, removed } });

/** The labels at the end of these events, as anybody computes them who has the ledger and the kernel. */
function labels(root: string, session: Ulid, events: readonly LedgerEvent[]): Map<Ulid, string> {
  const view = new DocumentView(foldEvents(events, documentState), session, readFrom(new BlobStore(projectPaths(root).blobs)));
  return new Map([...labelClaims(view)].map(([id, { result }]) => [id, result.label]));
}
/** The labels as they have to be, from the lines alone: only a check of numbers after the last change of the glossary says something. */
function oracle(events: readonly LedgerEvent[]): Map<Ulid, string> {
  const cause = events.findLastIndex(({ type }) => type === "glossary.updated");
  const expected = new Map<Ulid, string>();
  for (const [index, event] of events.entries()) {
    if (event.type === "claim.asserted") expected.set(event.data.claim, "pending");
    if (index > cause && event.type === "check.recorded" && "claim" in event.data.target) expected.set(event.data.target.claim, event.data.verdict === "pass" ? "authorial" : "rejected");
  }
  return expected;
}
/** `recheckClaims` appends every result that is new. This one takes as many as fit into a command and leaves the rest for the next. */
const inBatches = (kernel: Kernel, size: number): Kernel => {
  const { ledger } = kernel;
  return { ...kernel, ledger: { head: ledger.head, project: ledger.project, append: (events: readonly NewEvent[]) => ledger.append(events.slice(0, size)) } as unknown as Ledger };
};

describe("WRITER-17 the consequences of a command do not fit into it", () => {
  test("WRITER-17 the human removes a term of 120 claims: one event, at once all are pending, and the checks follow in batches, also after restarts", async () => {
    const { root, session, evidence } = projectWithClaims(1);
    const first = await withCore({ root });
    first.records.writer.commit((tx) => tx.append(glossary(["GPT-4"], [])), { human });
    const name = (index: number) => `${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(97 + Math.floor(index / 26))}`;
    const body = Array.from({ length: CLAIMS }, (_, index) => `GPT-4 wins in case ${name(index)} [[${evidence}]].`).join("\n");
    assert.ok((await first.core.journal.record((tx) => writeSection(tx.kernel, { session, actor: MODEL, section: "more", title: "More", body, mode: "append" }))).value.recorded);
    assert.equal([...labels(root, session, ledgerOf(root)).values()].filter((label) => label === "unverified").length, CLAIMS);
    await first.stop();

    let place = root;
    let server = await withCore({ root, limits: { commandEvents: LIMIT } });
    const cause = server.records.writer.commit((tx) => tx.append(glossary([], ["GPT-4"])), { human });
    assert.equal(cause.events.length, 1);
    const { seq } = cause.events[0]!;
    assert.ok([...labels(root, session, ledgerOf(root)).values()].every((label) => label === "pending"), "a claim is still what its old check said");

    // All at once is too much. That refuses the consequences and not the word that the person has typed.
    const affected = ledgerOf(root).filter(({ type }) => type === "claim.asserted").length;
    await assert.rejects(server.core.journal.record((tx) => { recheckClaims(tx.kernel, { session }); }), { code: "payload_too_large", details: { limit: LIMIT } });
    assert.equal(ledgerOf(root).at(-1)!.seq, seq);

    let batches = 0;
    for (;;) {
      const { events } = await server.core.journal.record((tx) => { recheckClaims(inBatches(tx.kernel, LIMIT), { session }); });
      if (events.length === 0) break;
      assert.ok(events.length <= LIMIT);
      batches++;
      // The server dies here: what is on the disk goes on elsewhere, without the lock.
      const copy = copyOf(place);
      await server.stop();
      server = await withCore({ root: place = copy, limits: { commandEvents: LIMIT }, seams: testSeams(`after batch ${batches}`) });
    }
    assert.equal(batches, Math.ceil(affected / LIMIT));

    const events = ledgerOf(place);
    for (let end = seq + 1; end <= events.length; end += end === events.length ? 1 : Math.min(7, events.length - end)) {
      assert.deepEqual(labels(place, session, events.slice(0, end)), oracle(events.slice(0, end)), `after event ${end - 1}`);
    }
    assert.ok(![...oracle(events).values()].includes("pending"), "a check is missing");
  });
});
