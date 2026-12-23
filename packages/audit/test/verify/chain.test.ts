// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Finding, Sha256 } from "@keraia/schema";
import { Pace } from "../../src/bundle/limits.ts";
import { checkRecords, readEvents } from "../../src/verify/chain.ts";
import { Findings } from "../../src/verify/findings.ts";

type Refused = { refused?: number | "end"; layer?: "chain" | "records"; head?: Sha256 };
interface Vectors {
  events: string[]; stubs: string[];
  cases: (Refused & { id: string; what: string; lines: (number | { stub: number } | { text: string })[] })[];
  files: (Refused & { id: string; what: string; base64: string })[];
}
const { events, stubs, cases, files } = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../conformance/vectors/chain.json"), "utf8")) as Vectors;

/** The first line with something wrong, as the vectors count them. */
async function read(bytes: Uint8Array, { refused, head }: Refused): Promise<void> {
  const findings = new Findings();
  const items = await readEvents(bytes, findings, new Pace(), () => {});
  // That a command is whole can be said only when its last line is known.
  if (refused !== undefined && !findings.isBroken) checkRecords(items, "draft", findings);
  const inChain = findings.report.findings;
  if (refused === undefined) assert.deepEqual([inChain, items.at(-1)?.hash], [[], head]);
  else if (refused === "end") assert.ok(inChain.length > 0);
  else assert.equal(inChain[0]?.seq, refused, JSON.stringify(inChain));
}

describe("the chain of a bundle", () => {
  for (const { id, what, lines, ...expected } of cases) test(`${id}: ${what}`, async () => {
    const text = lines.map((line) => `${typeof line === "number" ? events[line]! : "stub" in line ? stubs[line.stub]! : line.text}\n`).join("");
    if (expected.layer !== "records") {
      // It is read on, so that the rules for a bundle can say more than "wrong".
      if (id !== "stub-of-recovery") return read(Buffer.from(text), expected);
      const findings = new Findings();
      assert.equal((await readEvents(Buffer.from(text), findings, new Pace(), () => {})).length, lines.length);
      return undefined;
    }
    const findings = new Findings();
    const items = await readEvents(Buffer.from(text), findings, new Pace(), () => {});
    assert.deepEqual(findings.report.findings, []);
    checkRecords(items, "draft", findings);
    const [first] = findings.report.findings as Finding[];
    assert.equal(first?.seq, expected.refused, JSON.stringify(first));
    return undefined;
  });
  for (const { id, what, base64, ...expected } of files) test(`${id}: ${what}`, () => read(Buffer.from(base64, "base64"), expected));
});
