// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { EVENTS, type EventType } from "@keraia/schema";
import { AFTER, STALES_RELEASE, type ViewOperation, concerns } from "../../src/client/after.ts";
import { type LedgerEvent, OPERATIONS } from "../../src/contract/index.ts";
import { CLAIM, affected } from "./scripted.ts";

/** Changes of the conversation, which the table describes as lines on the screen. The copy that holds them is `listSessionItems`. */
const CONVERSATION = ["plan.recorded", "session.paused", "escalation.raised", "escalation.answered", "context.epoch_started", "input.received", "assistant.visible", "tool.called", "model.requested", "tool.completed", "tool.failed", "tool.denied"];
/** Before `document.created` there is no document to read, and `bibliography.recorded` is not in the table. */
const BESIDES: Readonly<Record<string, readonly string[]>> = { "document.created": ["getDocument", "renderDocument"] };

const section = readFileSync(join(import.meta.dirname, "../../../../docs/api/events.md"), "utf8").split("## 9. What to read after an event")[1]!;
const table = section.split("\n").filter((line) => /^\| `/.test(line)).map((line) => {
  const [, types, reads] = line.split(" | ").length === 2 ? ["", ...line.slice(2, -2).split(" | ")] : [];
  assert.ok(types && reads, line);
  return { types: [...types.matchAll(/`([a-z_.]+)`/g)].map(([, type]) => type!), isStaling: types.includes("®"), reads: [...reads.matchAll(/`(\w+)`/g)].map(([, name]) => name!).filter((name) => OPERATIONS.has(name as never)) };
});

const live = (type: string, data: object = {}, more: object = {}): LedgerEvent => ({ seq: 1, type, data, ...more }) as unknown as LedgerEvent;
const copy = (operation: ViewOperation, params: object = {}) => ({ operation, params });

describe("what to read after an event", () => {
  test("the table of events.md 9 and the one of this library are the same", () => {
    const written = new Map(table.flatMap(({ types, reads }) => types.map((type) => [type, reads] as const)));
    assert.ok(written.size > 40);
    for (const type of Object.keys(EVENTS) as EventType[]) {
      const reads = new Set([...(written.get(type) ?? []), ...(CONVERSATION.includes(type) ? ["listSessionItems"] : []), ...(BESIDES[type] ?? [])]);
      assert.deepEqual([...AFTER[type]].toSorted(), [...reads].toSorted(), type);
    }
    assert.deepEqual([...written.keys()].filter((type) => !Object.hasOwn(AFTER, type)), []);
    assert.deepEqual([...STALES_RELEASE].toSorted(), table.flatMap(({ types, isStaling }) => (isStaling ? types : [])).toSorted());
  });

  test("whatever `affected` names concerns the copies that show it, and `more` concerns all of them", () => {
    const event = live("check.recorded", {}, { affected: affected("rejected") });
    for (const operation of ["listClaims", "listQueue", "listDocuments", "getRelease"] as const) assert.ok(concerns(copy(operation), event), operation);
    for (const [operation, params, expected] of [
      ["getClaim", { claim: CLAIM }, true], ["getClaim", { claim: "another" }, false],
      ["renderDocument", { document: "retrieval-grounding" }, true], ["renderDocument", { document: "another" }, false],
    ] as const) {
      assert.equal(concerns(copy(operation, params), event), expected, JSON.stringify(params));
      assert.ok(concerns(copy(operation, params), live("check.recorded", {}, { affected: { claims: [], more: true } })));
    }
  });

  test("an event about something else leaves a copy alone", () => {
    assert.ok(concerns(copy("getSession", { session: "a" }), live("session.paused", {}, { session: "a" })));
    assert.ok(!concerns(copy("getSession", { session: "a" }), live("session.paused", {}, { session: "b" })));
    assert.ok(concerns(copy("getSource", { source: "doi:10.1/a" }), live("check.recorded", { target: { source: "doi:10.1/a" } })));
    assert.ok(!concerns(copy("getSource", { source: "doi:10.1/a" }), live("check.recorded", { target: { source: "doi:10.1/b" } })));
    assert.ok(!concerns(copy("getClaim", { claim: CLAIM }), live("handle.issued")));
  });

  test("STREAM-08 an event of a type this library does not know may have changed anything", () => {
    for (const operation of ["getProject", "getClaim", "listSearches"] as const) assert.ok(concerns(copy(operation), live("claim.reviewed_by_committee")), operation);
  });
});
