// SPDX-License-Identifier: AGPL-3.0-only

// A whole run that ends with a signature and a bundle is in ../whole/release.test.ts.

import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { releaseBench } from "../../../audit/test/verify/support/bench.ts";
import { LONG, accepted, ask, atRest, exported, finished, newDocument, openWithBundles, pathOf } from "./support.ts";

test("BUNDLE-02 a release is exported as it was signed, also after edits, decisions and a retraction", LONG, async () => {
  const { root, at } = atRest(releaseBench());
  const room = await openWithBundles({ root }, { at });
  // The bundle was promised with the signature and never written, so the start does it.
  const [signature] = room.events("release.signed");
  const { state, result } = await finished(room, { job: { job: signature!.id } as never });
  assert.equal(state, "succeeded", JSON.stringify(room.seams.log.entries));
  const { release } = signature!.data;
  const bundle = result!.bundle!;
  assert.deepEqual([bundle.profile, bundle.release, bundle.file.includes("draft")], ["release", release, false]);
  const first = readFileSync(pathOf(room, bundle));
  await accepted(pathOf(room, bundle));

  const claim = room.events("claim.asserted").find(({ data }) => data.kind === "paraphrase")!.data.claim;
  await room.decide(claim, "reject");
  await room.write(["We add a sentence after the signature."]);
  const check = room.events("check.recorded").find(({ data }) => data.code === "D-RETRACT" && data.verdict === "pass")!;
  await room.record({ type: "check.recorded", actor: check.actor, doc: null, data: { ...check.data, check: "01M8XNHTY883YZ9QG05R3ZPN99", verdict: "fail", reason: "retracted" } } as never);
  rmSync(pathOf(room, bundle));
  const again = await exported(room, { release });
  assert.deepEqual(again.bundle, bundle);
  assert.ok(readFileSync(pathOf(room, bundle)).equals(first));
  assert.equal(room.events("bundle.exported").length, 1);
});

test("BUNDLE-02 a release that nobody has signed is refused, and no draft takes its place", LONG, async () => {
  const room = await openWithBundles(newDocument());
  const blocked = await room.gate();
  assert.equal(blocked.state, "blocked");
  (await ask(room, { release: blocked.release })).refused("release_not_ready");
  const { release } = await room.ready();
  (await ask(room, { release })).refused("release_not_ready");
  (await ask(room, { release: "01KE0000000000000000000009" })).refused("not_found");
  assert.deepEqual(room.events("bundle.exported"), []);
});
