// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Reply } from "../../../sources/test/support/net.ts";
import { CASES, Desk, GENUINE, HOSTS, bib, without } from "./support.ts";

/** What only an answer may lead to, in the words of every format. */
const ACCUSATION = /^fail\b|::error|"level": "error"|\| fail \||not found|no such work|none has it|does not exist|invented|fabricated|hallucinat/im;
const GONE: Record<string, Reply> = {
  "an error": { status: 503, type: "text/html", body: "<html>" },
  "a page for people": { status: 200, type: "text/html", body: "<html>Making sure you are not a bot</html>" },
  "a page that is called JSON": { status: 200, body: "<html>Making sure you are not a bot</html>" },
  "a 404 of a proxy": { status: 404, type: "text/html", body: "<html>Not Found</html>" },
  "an empty answer": { status: 200, body: "" },
  "JSON of another service": { status: 200, body: "{}" },
  "no more requests today": { status: 429, body: "{\"error\":\"limit\"}" },
};

describe("a reference is never called wrong because a registry was silent", () => {
  for (const [what, reply] of Object.entries(GONE)) test(`all registries give ${what}`, async () => {
    const desk = new Desk(bib(...GENUINE));
    desk.answer = () => reply;
    const { code, out } = await desk.call(["refs.bib", "--github", "--sarif", "out.sarif"]);
    assert.equal(code, 3);
    assert.doesNotMatch(out, ACCUSATION);
    assert.doesNotMatch(desk.read("out.sarif"), ACCUSATION);
    const { entries, repeat } = await desk.report();
    assert.ok(repeat && entries.every(({ verdict, reasons }) => verdict === "inconclusive" && reasons.length > 0));
  });

  for (const host of HOSTS) test(`${host} is down`, async () => {
    const desk = new Desk(bib(...GENUINE));
    desk.answer = without(host);
    const { out } = await desk.call(["refs.bib", "--github", "--sarif", "out.sarif"]);
    assert.doesNotMatch(out, ACCUSATION);
    assert.doesNotMatch(desk.read("out.sarif"), ACCUSATION);
  });

  test("and a work is called missing only if nobody whom that depends on was silent", { timeout: 60_000 }, async () => {
    const wrong = bib(...CASES.filter(({ truth }) => truth === "invalid").map(({ id }) => id));
    for (const host of HOSTS) {
      const desk = new Desk(wrong);
      desk.answer = without(host);
      const { entries } = await desk.report();
      for (const { key, reasons, silent } of entries) if (reasons.includes("not_found")) assert.deepEqual(silent, [], `${key} without ${host}`);
    }
  });
});
