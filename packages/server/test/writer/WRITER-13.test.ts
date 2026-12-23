// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `close` gives the lock back and leaves the writer open; blobs do not ask the writer.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { STAGES } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { PATIENT, bytesOf, inChild, lockFile, withCore } from "./support.ts";

const blobsOf = (root: string) => readdirSync(projectPaths(root).blobs, { recursive: true, encoding: "utf8" }).toSorted();

describe("WRITER-13 a commit after shutdown", () => {
  for (const stage of STAGES) {
    test(`WRITER-13 a result that arrives at the stage "${stage}" of the stop is recorded under the lock or not at all`, PATIENT, async () => {
      const root = newProject();
      const { core, records, seams, stop } = await withCore({ root });
      /** What the faux provider of a call delivers late. */
      const late = (name: string) => core.journal.record((tx) => tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [name], removed: [] } }));
      const names = () => ledgerOf(root).flatMap((event) => (event.type === "glossary.updated" ? event.data.added : []));

      const held = seams.steps.hold(`stop.${stage}`);
      const stopped = stop();
      await held.reached;
      const hadLock = existsSync(lockFile(root));
      const outcome = await late("at the stage").then(() => "recorded", (error: { code: string }) => error.code);
      assert.ok(outcome === "recorded" ? hadLock : outcome === "stopping", outcome);
      assert.deepEqual(names(), outcome === "recorded" ? ["at the stage"] : []);
      held.release();
      await stopped;
      assert.equal(existsSync(lockFile(root)), false);

      // Now the lock belongs to somebody else, who works with the same ledger. What was recorded last of all is no work of
      // a stranger either (START-19).
      const other = await inChild(root);
      (await other.client.call("changeGlossary", { body: { add: ["other"] } })).ok();
      const [bytes, blobs, lock] = [bytesOf(root), blobsOf(root), readFileSync(lockFile(root))];
      await assert.rejects(late("too late"), { code: "stopping" });
      assert.throws(() => records.writer.commit((tx) => tx.append({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: ["too late"], removed: [] } })), { code: "stopping" });
      await assert.rejects(core.blobs.store("too late", { class: "chat" }), { code: "stopping" });
      records.writer.close();
      assert.deepEqual([bytesOf(root), blobsOf(root), readFileSync(lockFile(root))], [bytes, blobs, lock]);
      (await other.client.call("changeGlossary", { body: { add: ["still there"] } })).ok();
    });
  }

  test("WRITER-13 a command that prepares its blob while the server stops is recorded before the lock is given back, or refused", PATIENT, async () => {
    const root = newProject();
    const { core, seams, stop } = await withCore({ root });
    const held = seams.steps.hold("blob.written");
    const stored = core.blobs.store("the answer of a model", { class: "chat" });
    await held.reached;
    await stop();
    held.release();
    const text = await stored;
    await assert.rejects(core.journal.record((tx) => tx.append({ type: "workspace.written", actor: KERNEL_ACTOR, data: { path: "a", content: text } } as never)), { code: "stopping" });
    assert.ok(ledgerOf(root).every(({ type }) => type !== ("workspace.written" as string)), "the blob is an orphan, which does no harm");
  });
});
