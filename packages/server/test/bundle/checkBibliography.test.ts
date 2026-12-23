// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { LONG, accepted, finished, ledgerOf, newDocument, openWithBundles, pathOf, unfinishedIn } from "./support.ts";

const BIB = "@article{good, title={Paper number 0}, author={Doe, Jane}, year={2020}, doi={10.1000/p0}}\n@article{bad, title={A Paper That Nobody Has Ever Written Down}, author={Nobody, Ada}, year={2021}, doi={10.1000/invented}}\n";

test("checkBibliography asks only with consent, says what check-bib says, and its bundle passes both verifiers", LONG, async () => {
  const room = await openWithBundles(newDocument());
  const events = ledgerOf(room.root).length;
  const check = async (consentOnline: boolean) => {
    const job = await finished(room, (await room.client.call("checkBibliography", { body: { name: "refs.bib", content: BIB, consentOnline, bundle: true } })).ok());
    assert.equal(job.state, "succeeded", JSON.stringify(room.seams.log.entries));
    return job.result!.bibliography!;
  };
  const offline = await check(false);
  assert.deepEqual([room.net.requests, offline.counts], [[], { pass: 0, fail: 0, inconclusive: 2 }]);

  const online = await check(true);
  assert.deepEqual(online.entries.map(({ key, verdict }) => [key, verdict]), [["good", "pass"], ["bad", "fail"]]);
  assert.deepEqual([online.entries[0]!.identity.state, online.entries[0]!.integrity.state, online.bundle!.profile], ["pass", "pass", "check-bib"]);
  await accepted(pathOf(room, online.bundle!));
  // What was learned is there for the next one, and nothing about it stands in the ledger of the project.
  assert.deepEqual((await check(false)).counts, online.counts);
  assert.deepEqual([ledgerOf(room.root).length, unfinishedIn(room.root)], [events, []]);
});

test("checkBibliography names what it could not read, because silence would look like a check", LONG, async () => {
  const room = await openWithBundles(newDocument());
  const job = await finished(room, (await room.client.call("checkBibliography", { body: { name: "refs.bib", content: `${BIB}\n@article{cut, title={Never closed`, consentOnline: false, bundle: false } })).ok());
  const { entries, unread } = job.result!.bibliography!;
  assert.deepEqual([entries.map(({ key }) => key), unread.map(({ code, line }) => [code, line])], [["good", "bad"], [["unclosed", BIB.split("\n").length + 1]]]);
});
