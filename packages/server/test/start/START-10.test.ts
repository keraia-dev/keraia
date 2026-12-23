// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, test } from "node:test";
import { knowLedger } from "../support/project.ts";
import { canonicalJson, eventsFile, eventsIn, headFile, listing, refusal, seal, usedProject } from "./support.ts";

/** The last line as a version of tomorrow would write it: another form, and a chain that is right. The two hashes are those of packages/schema/EVENTS.md. */
function rewriteLast(root: string, change: (event: Record<string, unknown>) => object): void {
  const bytes = readFileSync(eventsFile(root), "utf8");
  const events = eventsIn(root);
  const { hash: _, ...last } = events.at(-1)! as unknown as Record<string, unknown>;
  const event = change(last) as Record<string, unknown>;
  const sealed = seal(event);
  writeFileSync(eventsFile(root), `${bytes.slice(0, bytes.lastIndexOf("\n", bytes.length - 2) + 1)}${canonicalJson({ ...event, hash: sealed })}\n`);
  writeFileSync(headFile(root), `${JSON.stringify({ seq: event["seq"], hash: sealed })}\n`);
  knowLedger(root);
}

describe("START-10 the ledger was written by a newer version", () => {
  test("START-10 this test seals a line like the kernel does, so its fixtures have a valid chain", async () => {
    const root = await usedProject();
    const before = readFileSync(eventsFile(root));
    rewriteLast(root, (event) => event);
    assert.ok(readFileSync(eventsFile(root)).equals(before));
  });

  const variants: [string, (event: Record<string, unknown>) => object, type: string][] = [
    ["an event of an unknown type", (event) => ({ ...event, type: "claim.disowned" }), "claim.disowned"],
    ["a second version of a known event", (event) => ({ ...event, v: 2 }), "glossary.updated"],
    ["an unknown field", (event) => ({ ...event, data: { ...(event["data"] as object), colour: "red" } }), "glossary.updated"],
    ["an unknown kind of actor", (event) => ({ ...event, actor: { kind: "committee" } }), "glossary.updated"],
  ];
  for (const [what, change, type] of variants) {
    test(`START-10 ${what}: refused as too new, and nothing is written`, async () => {
      const root = await usedProject();
      rewriteLast(root, change);
      const line = eventsIn(root).length - 1;
      const before = listing(root).filter((name) => !/^\.keraia\/(run|log)/.test(name));
      const { code, details, message } = await refusal(root);
      assert.deepEqual([code, details], ["ledger_too_new", { line, type }]);
      assert.match(message, /chain is intact/);
      assert.doesNotMatch(message, /backup/i);
      assert.deepEqual(listing(root).filter((name) => !/^\.keraia\/(run|log)/.test(name)), before);
    });
  }
});
