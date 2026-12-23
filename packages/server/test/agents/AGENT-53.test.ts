// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "../sessions/support.ts";
import { Desk, asked, opened } from "./support.ts";

const FOUND = { registry: "openalex", searches: 2 };

test("AGENT-53 what the colleague has searched and read is in the list of searches and in the paper's account", async () => {
  const desk = new Desk();
  const writer = desk.session;
  desk.search("retrieval of the writer");
  const passage = desk.paper({ text: "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute.", section: "results" })[0]!;
  desk.write(`It outperforms a strong system [[${passage} "outperforms a strong Lucene-BM25 system"]].`);
  const { conversation } = asked(desk, { during: () => {
    desk.search("retrieval of the colleague");
    desk.paper({ id: "doi:10.1000/theirs", text: "Nothing was gained by retrieval for long answers in the second experiment of that year.", section: "results" });
  } });
  const run = await opened(desk);

  const { items } = (await run.client.call("listSearches", { params: { document: "review" } })).ok();
  assert.deepEqual(items.map(({ query, session }) => [query, session]).sort(), [["retrieval of the colleague", conversation], ["retrieval of the writer", writer]]);

  const { job } = (await run.client.call("startBuild", { params: { document: "review" }, body: { targets: ["review"] } })).ok();
  await run.until(() => run.of("document.built").length > 0, "the build");
  assert.ok(job);
  const report = () => JSON.parse(readFileSync(join(run.root, "out", "review", "build-report.json"), "utf8")) as { search: { registries: { registry: string; searches: number }[]; read: unknown } };
  await run.until(() => { try { return report().search !== undefined; } catch { return false; } }, "the report");
  const { search } = report();
  assert.deepEqual(search.registries.map(({ registry, searches }) => ({ registry, searches })), [FOUND]);
  assert.match(JSON.stringify(search.read), /"full_text":2/);
});
