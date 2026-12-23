// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { Handle } from "@keraia/schema";
import { auditor } from "../../../kernel/test/document/support/desk.ts";
import { type Scene, test } from "../sessions/support.ts";
import { Desk, asked, opened } from "./support.ts";

const RESULT = "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy.";

/** The same work twice. In one of them the colleague has read the same passage and says that all of it holds. */
function written(agrees: boolean): Desk {
  const desk = new Desk({ auditor: true });
  const [passage] = desk.paper({ text: RESULT, section: "results" }) as [Handle];
  const { lines } = desk.write([
    `It outperforms a strong system [[${passage} "outperforms a strong Lucene-BM25 system"]].`,
    `The dense retriever is better by 9% to 19% [[${passage}]].`,
    `The dense retriever never fails [[${passage}]].`,
    "We compare only published systems.",
  ].join("\n"));
  desk.verdict(lines[2]!.handle!, "M-SUPPORT-AUDIT", "fail", auditor());
  if (agrees) for (let times = 0; times < 3; times++) asked(desk, { family: "faux/c" });
  return desk;
}

/** Everything a client can read about the claims, without the position in the ledger. */
async function shown(run: Scene) {
  const strip = ({ cursor: _, ...answer }: Record<string, unknown>) => answer;
  const { items } = (await run.client.call("listClaims", { params: { document: "review" } })).ok();
  const claims = [];
  for (const { claim } of items) claims.push(strip((await run.client.call("getClaim", { params: { claim } })).ok() as never));
  const { labels, sections, releaseBlockers } = (await run.client.call("getDocument", { params: { document: "review" } })).ok();
  return { items, claims, labels, sections, releaseBlockers, rendered: strip((await run.client.call("renderDocument", { params: { document: "review" } })).ok() as never) };
}

test("AGENT-45 two models that agree change no label and no view of a claim, and nobody counts them", async () => {
  const [alone, together] = [await opened(written(false)), await opened(written(true))];
  const [before, after] = [await shown(alone), await shown(together)];
  assert.ok(before.items.length >= 4 && new Set(before.items.map(({ label }) => label)).size > 1, "claims with several labels");
  assert.deepEqual(after, before);
  assert.ok(!/agree|colleague/i.test(JSON.stringify(after)), "no word about it next to a claim");
});
