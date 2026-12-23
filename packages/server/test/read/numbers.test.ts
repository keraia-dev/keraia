// SPDX-License-Identifier: AGPL-3.0-only

// Where the numbers of the author come from, as the person sees it who has to answer for them.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Claim } from "../../src/contract/index.ts";
import { ANCHOR, Desk, serve } from "./support.ts";

test("a client learns of every number in a sentence or title without a source what the ledger knows of its origin", async () => {
  const desk = new Desk();
  // Nothing but the agent's own files is there, and it prints what it has typed. Then somebody else's data come.
  desk.type("simulate.py", "print(statistics.mean(random.random() for _ in range(1000)))");
  desk.shell("python simulate.py", "0.496\n");
  desk.drop({ "measurements.csv": "question,answered\n1,97.1\n2,97.5\n" });
  desk.type("evaluate.py", "print('best', 88.4)\nprint('mean', pandas.read_csv('measurements.csv').answered.mean())");
  const run = desk.shell("python evaluate.py", "best 88.4\nmean 97.3\n");
  const [title, line, plain] = desk.write("The four shares are 0.496, 88.4, 97.3 and 42.7 in this order.\nNo share is given here.", { section: "shares", title: "How we came to 97.3 and 88.4" }).lines;
  const [fragment] = desk.paper({ text: ANCHOR });
  const quoted = desk.line(`{q} [[${fragment} "${ANCHOR}"]]`);
  const claims = [line, plain, quoted, title].map((written) => written!.claim!.claim);

  const { client } = await serve(desk);
  const [shares, words, quotation, heading] = await Promise.all(claims.map(async (claim) => (await client.call("getClaim", { params: { claim } })).ok())) as [Claim, Claim, Claim, Claim];
  assert.deepEqual(shares.numbers, [
    { number: "four", origin: "number_not_in_run" }, { number: "0.496", origin: "own_data" }, { number: "88.4", origin: "number_typed" }, { number: "97.3", origin: "number_in_run" }, { number: "42.7", origin: "number_not_in_run" },
  ]);
  assert.deepEqual(heading.numbers, [{ number: "97.3", origin: "number_in_run" }, { number: "88.4", origin: "number_typed" }]);
  assert.deepEqual([words.numbers, quotation.numbers], [[], []], "a sentence without a number, and one whose numbers are the source's");
  // The title leads to the run as a sentence does.
  for (const { runs } of [shares, heading]) assert.ok(runs.some((match) => match.run === run), "the run that printed 97.3");
  assert.deepEqual([shares.flags, heading.flags], [["digits", "number_typed", "own_data"], ["digits", "number_typed"]]);
});
