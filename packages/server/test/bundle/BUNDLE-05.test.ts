// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Bench, writeDocument } from "../../../audit/test/verify/support/bench.ts";
import { KERNEL, PERSON } from "../../../kernel/test/document/support/desk.ts";
import { LONG, accepted, atRest, exported, openWithBundles, pathOf } from "./support.ts";

test("BUNDLE-05 a bundle has nothing of another document, not a word and not the hash of a chat", LONG, async () => {
  const bench = new Bench();
  writeDocument(bench);
  // Its chat and its query have the word already.
  bench.otherDocument("doi:10.1000/dense", undefined, () => {
    const plan = bench.id();
    bench.record(
      { type: "plan.recorded", actor: KERNEL, session: bench.session, data: { plan, document: "other", version: 1, question: "CANARY question", scope: { registries: ["openalex"], include: ["CANARY"], exclude: [] }, outline: [{ section: "canary-section", title: "CANARY section" }] } },
      { type: "plan.confirmed", actor: PERSON, session: bench.session, data: { plan, auto: false } },
      { type: "document.created", actor: KERNEL, session: bench.session, data: { document: "other", title: "CANARY title", language: "en", plan } },
    );
    bench.write("We think that CANARY matters.", { section: "canary-section", title: "CANARY section" });
  });
  const chat = bench.ledger.events.findLast((event) => event.type === "input.received")!.data as { text: { sha256: string } };
  bench.build();
  bench.end();
  const { root, at } = atRest(bench);
  const room = await openWithBundles({ root }, { at });
  const { bundle } = await exported(room);
  // Checks of a shared source keep the ID of the session that made them (bundle-format.md, section 6.3): a number that says nothing.
  const bytes = readFileSync(pathOf(room, bundle)).toString("latin1");
  for (const secret of ["CANARY", "canary-section", '"other"', chat.text.sha256.slice(7)]) assert.ok(!bytes.includes(secret), secret);
  await accepted(pathOf(room, bundle));
});
