// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { LedgerEvent, SourceId } from "@keraia/schema";
import { Bench, writeDocument } from "../../../audit/test/verify/support/bench.ts";
import { KERNEL } from "../../../kernel/test/document/support/desk.ts";
import { LONG, accepted, atRest, contentOf, exported, openWithBundles, pathOf } from "./support.ts";

test("BUNDLE-04 what another document has found out about a source stands in the bundle, and the labels follow it", LONG, async () => {
  const bench = new Bench();
  const { claims } = writeDocument(bench);
  bench.build();
  const cited = bench.view.claim(claims.quote)!.current.claim;
  const before = bench.last("document.built").data.labels.find(({ claim }) => claim === cited)!.label;
  bench.otherDocument("doi:10.1000/dense", "retraction");
  bench.end();
  const found = bench.ledger.events.findLast((event) => event.type === "check.recorded" && event.data.code === "D-RETRACT")!;
  assert.deepEqual([before, (found.data as { verdict: string }).verdict], ["verified", "fail"]);

  const { root, at } = atRest(bench);
  const room = await openWithBundles({ root }, { at });
  const { bundle } = await exported(room);
  const files = contentOf(pathOf(room, bundle));
  assert.ok(files.get("data/ledger/checks.jsonl")?.includes(found.hash) || files.get("data/checks.jsonl")?.includes(found.hash), [...files.keys()].slice(0, 40).join(" "));
  assert.notEqual(room.events("document.built").at(-1)!.data.labels.find(({ claim }) => claim === cited)!.label, "verified");
  await accepted(pathOf(room, bundle));
});

const TEXT = (n: number): string => `The retriever number ${n} outperforms a strong older system on every question set that was tried in the experiments of the paper, whatever the length of the passages is.`;

test("BUNDLE-04 in random histories of two documents no hidden check or merge is about a source that the bundle has", LONG, async () => {
  let [hidden, shared] = [0, 0];
  for (let seed = 1; seed <= 12; seed++) {
    const bench = new Bench({ seed });
    const chance = (below: number): number => bench.runtime.random(1)[0]! % below;
    // The first document cites some of them and has never seen the others.
    const works = Array.from({ length: 5 }, (_, n) => {
      const isUnread = n > 0 && chance(2) === 0;
      return { source: `doi:10.1000/w${n}` as SourceId, passages: bench.work({ doi: `10.1000/w${n}`, title: `Work Number ${n} about the Retrieval of Passages`, text: TEXT(n), isUnread }) };
    });
    for (const { source, passages: [passage] } of works) if (passage) bench.write(`Retrieval gains much in the setting of ${source.slice(-2)} [[${passage}]].`);
    for (let step = 0; step < 6; step++) {
      const { source } = works[chance(5)]!;
      if (chance(3) > 0) bench.otherDocument(source, chance(2) === 0 ? "retraction" : undefined);
      else bench.record({ type: "source.merged", actor: KERNEL, doc: null, data: { from: `arxiv:2004.0${1000 + 10 * seed + step}`, into: source, reason: "duplicate", responses: [] } });
    }
    bench.build();
    const lines = contentOf((await bench.bundle()).bytes).get("data/ledger/events.jsonl")!.trimEnd().split("\n").map((line) => JSON.parse(line) as LedgerEvent & { redacted?: true });
    const whole = bench.ledger.events;
    const included = new Set(lines.flatMap((line) => (!line.redacted && line.type === "source.registered" ? [line.data.source] : [])));
    for (const event of lines) {
      const { type, data } = whole[event.seq]!;
      if (type !== "check.recorded" && type !== "source.merged") continue;
      const about = works.find(({ source }) => JSON.stringify("target" in data ? data.target : data).includes(`"${source}"`))?.source;
      if (about === undefined) continue;
      if (event.redacted) hidden++; else shared++;
      assert.ok(!event.redacted || !included.has(about), `seed ${seed}: event ${event.seq} about ${about} is hidden`);
    }
  }
  assert.ok(hidden > 0 && shared > 0, `${hidden} hidden, ${shared} shown`);
});
