// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { releaseBench } from "../../../audit/test/verify/support/bench.ts";
import { LONG, accepted, atRest, byKernel, contentOf, exported, openWithBundles, pathOf } from "./support.ts";

test("BUNDLE-03 a draft says everywhere that it is one, next to an older signature and an audit that goes on", LONG, async () => {
  const { root, at } = atRest(releaseBench());
  const room = await openWithBundles({ root }, { at });
  const [signature] = room.events("release.signed");
  await room.ended(signature!.id);
  const [handle] = room.events("handle.issued").filter(({ data }) => data.handle.startsWith("e:")).map(({ data }) => data.handle);
  const [line] = await room.write([`Dense retrieval gains much on open questions [[${handle}]].`]);
  assert.ok(line!.claim, JSON.stringify(line));
  const { data: audit } = room.events("audit.started").at(-1)!;
  room.act({ ...room.events("audit.started").at(-1)!, data: { ...audit, audit: "01M8XNHTY883YZ9QG05R3ZPN99" } } as never);

  const { bundle, verification } = await exported(room);
  assert.equal(bundle.profile, "draft");
  assert.equal(bundle.release, undefined);
  assert.match(bundle.file, /^bundles\/review-draft-[0-9a-f]{6}\.keraia-bundle\.zip$/);
  assert.ok([0, 2].includes(verification.exit));
  const renamed = join(root, "bundles", "review-final.zip");
  copyFileSync(pathOf(room, bundle), renamed);
  await accepted(renamed);
  assert.match((await byKernel(renamed)).said, /Subject: draft of the document review/);

  const files = contentOf(renamed);
  const head = JSON.parse(files.get("data/ledger/head.json")!) as { profile: string; release?: unknown };
  assert.deepEqual([head.profile, head.release], ["draft", undefined]);
  assert.doesNotMatch(files.get("data/ledger/head.json")!, new RegExp(signature!.hash));
  assert.match(files.get("data/ro-crate-metadata.json")!, /It is a draft: nobody has signed it\./);
  const report = files.get("data/report.html")!;
  assert.match(report, /Draft\. Nobody has signed it\./);
  assert.match(report, /pending/i);
  // The signature is history, and the document of the bundle has a claim that is not part of it.
  assert.match(files.get("data/ledger/events.jsonl")!, new RegExp(signature!.id));
  const label = room.events("document.built").at(-1)!.data.labels.find(({ claim }) => claim === line!.claim!.claim)!;
  assert.equal(label.label, "pending");
});
