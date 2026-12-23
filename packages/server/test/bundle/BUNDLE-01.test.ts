// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planBundle, writeBundle } from "@keraia/audit/bundle";
import { projectPaths } from "@keraia/kernel/project";
import { draftBench } from "../../../audit/test/verify/support/bench.ts";
import { PERSON } from "../../../kernel/test/document/support/desk.ts";
import { DOCUMENT, LONG, accepted, ask, atRest, copyOf, finished, ledgerOf, openWithBundles, pathOf } from "./support.ts";

test("BUNDLE-01 an export shows the ledger at its beginning, whatever is recorded meanwhile, and nobody waits for it", LONG, async () => {
  const { root, at } = atRest(draftBench());
  const room = await openWithBundles({ root }, { at });
  const held = room.seams.steps.hold("bundle.planned");
  const { job } = (await ask(room)).ok();
  await held.reached;
  const before = copyOf(root);
  const head = ledgerOf(before).at(-1)!;

  const claim = room.events("claim.asserted").find(({ data }) => data.kind === "paraphrase")!.data.claim;
  await room.decide(claim, "reject");
  for (let i = 0; i < 1_000; i++) room.act({ type: "glossary.updated", actor: PERSON, data: { added: [`Term${i}`], removed: [] } });
  held.release();
  const { state, result } = await finished(room, { job });
  assert.equal(state, "succeeded", JSON.stringify(room.seams.log.entries));
  const bundle = result!.bundle!;
  assert.equal(bundle.head, `${head.seq}.${head.hash.slice(7, 23)}`);

  const { ledger, blobs } = projectPaths(before);
  const reference = join(mkdtempSync(join(tmpdir(), "keraia-test-")), "reference.zip");
  await writeBundle(await planBundle({ events: join(ledger, "events.jsonl"), blobs, head: { seq: head.seq, hash: head.hash } }, { document: DOCUMENT }), reference);
  assert.ok(readFileSync(pathOf(room, bundle)).equals(readFileSync(reference)));
  await accepted(pathOf(room, bundle));
});
