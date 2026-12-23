// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: no limit for events; the limit for bytes is looked at after the write. The 10,000 fragments of a snapshot
// and the 200 lines of a section are limits of SRC and RUN, which refuse before they come here.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { segmentSnapshot } from "@keraia/kernel/document";
import type { NewEvent } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { LIMITS } from "../../src/limits.ts";
import { eventsOf } from "../commands/support.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startTestServer } from "../support/server.ts";
import { bytesOf, projectWithClaims, rejectAll, withCore } from "./support.ts";

const term = (name: string): NewEvent => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [name], removed: [] } });
const tooLarge = (limit: number) => ({ name: "Refusal", code: "payload_too_large", details: { limit } });
const command = () => ({ command: { key: randomUUID(), fingerprint: `hmac-sha256:${"0".repeat(64)}` } as const });

describe("WRITER-16 one command or event is too large", () => {
  test("WRITER-16 4,096 events are one command, and 4,097 are refused before the first byte", async () => {
    const root = newProject();
    const { records } = await startTestServer({ root });
    const terms = Array.from({ length: LIMITS.commandEvents + 1 }, (_, index) => term(`T${index}`));
    const bytes = bytesOf(root);
    assert.throws(() => records.writer.commit((tx) => tx.append(...terms), command()), tooLarge(4_096));
    assert.deepEqual(bytesOf(root), bytes);
    assert.equal(records.writer.commit((tx) => tx.append(...terms.slice(1)), command()).events.length, 4_096);
  });

  test("WRITER-16 the bytes of all lines count, also those of a single one, and the next command is accepted", async () => {
    const root = newProject();
    const { records, seams } = await startTestServer({ root });
    const bytes = bytesOf(root);
    const written = seams.steps.passed.length;
    const half = "x".repeat(LIMITS.commandBytes / 2);
    for (const events of [[term(half), term(half)], [term(half + half)]]) {
      assert.throws(() => records.writer.commit((tx) => tx.append(...events), command()), tooLarge(4 * 1024 * 1024));
      assert.deepEqual(bytesOf(root), bytes);
    }
    assert.equal(seams.steps.passed.slice(written).includes("append.partial"), false);
    records.writer.commit((tx) => tx.append(term(half), term("y")), command());
    assert.equal(ledgerOf(root).length, bytes.toString().split("\n").length - 1 + 2);
  });

  test("WRITER-16 a request that is too large gets 413 with the limit, and the same key may be used for a smaller one", async () => {
    const project = projectWithClaims(6);
    const { root, claims } = project;
    const { client } = await withCore({ root, limits: { commandEvents: 5 } });
    const bytes = bytesOf(root);
    const key = randomUUID();
    const answer = await client.call("recordDecisions", { body: rejectAll(project), key });
    assert.deepEqual([answer.status, answer.refused("payload_too_large").details], [413, { limit: 5 }]);
    assert.deepEqual(bytesOf(root), bytes);
    (await client.call("recordDecisions", { body: rejectAll({ ...project, claims: claims.slice(1) }), key })).ok();
    assert.equal(eventsOf(root, key).length, 5);
  });

  test("WRITER-16 10,000 fragments fit into one event, with one blob for all their selectors", async () => {
    const { root, session } = projectWithClaims(1);
    const { core, records } = await withCore({ root });
    const label = { class: "source_text" as const, sources: ["doi:10.1000/long" as const] };
    const text = await core.blobs.store(Array.from({ length: 10_000 }, (_, index) => `Paragraph ${index} says that ${"dense retrieval finds more passages than a sparse index does, ".repeat(4)}whatever their length is.`).join("\n\n"), label);
    const structure = await core.blobs.store(JSON.stringify({ pages: [], sections: [], references: null, citations: [] }), label);
    const content = await core.blobs.store("the file", label);
    let puts = 0;
    const { events, value } = await core.journal.record((tx) => {
      tx.append({ type: "snapshot.stored", actor: KERNEL_ACTOR, session, data: { ...SAMPLES["snapshot.stored"][0]!, content, source: "doi:10.1000/long" } } as NewEvent);
      const store = new Proxy(tx.kernel.blobs, { get(target, name) { if (name === "putJson" || name === "put") puts++; const member = Reflect.get(target, name, target) as unknown; return typeof member === "function" ? member.bind(target) : member; } });
      const segmented = segmentSnapshot(store, { snapshot: content.sha256, text, structure, access: "full_text" });
      tx.append({ ...segmented, session });
      return segmented.data.fragments.length;
    });
    assert.equal(value, 10_000);
    assert.equal(puts, 1);
    assert.equal(events.length, 2);
    assert.equal(records.history.head.seq, events[1]!.seq);
  });
});
