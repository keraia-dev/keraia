// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type BundleProfile, type DamageCorpus, VerifyReport, check } from "@keraia/schema";
import type { VerifyRefusal } from "@keraia/schema";
import { DAMAGE, baseOf, codes } from "./support/damage.ts";
import { Forgery } from "./support/forge.ts";

const { cases } = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../conformance/damage.json"), "utf8")) as DamageCorpus;
const only = process.env["KERAIA_DAMAGE"]?.split(",");

/** Defects of other parts of the kernel. Whoever repairs one takes its line away. */
const WAITING: Readonly<Record<string, string>> = {};

describe("the corpus of damage", () => {
  test("is covered case by case, and by no case that it does not have", () => assert.deepEqual(Object.keys(DAMAGE).sort(), cases.map(({ id }) => id).sort()));

  for (const { id, title, profiles, change, expect, noticedBy = [] } of cases) {
    if (only && !only.some((one) => id.startsWith(one))) continue;
    for (const profile of profiles as BundleProfile[]) {
      test(`${id} in a bundle of the profile ${profile}: ${title}`, WAITING[id] === undefined ? {} : { todo: WAITING[id] }, async () => {
        const { on, change: damage } = DAMAGE[id]!;
        const made = await baseOf(profile, on);
        const forgery = new Forgery(made);
        const answer = await damage(forgery, profile) as VerifyReport | VerifyRefusal;
        const found = codes(answer);
        const told = `${change}\nfound: ${found.join(", ") || "nothing"}\n${answer.exit === 3 ? answer.error.detail : JSON.stringify(answer.findings.slice(0, 6), null, 1)}`;
        // A bundle with a text that may not be passed on is never better than 2.
        assert.equal(answer.exit, expect.exit === 0 && on === "closed" ? 2 : expect.exit, told);
        if (expect.step) assert.ok(found.some((one) => one.startsWith(`${expect.step}/${expect.code} `)), `no ${expect.step}/${expect.code}: ${told}`);
        if (answer.exit === 3) return;
        const shape = check(VerifyReport, answer);
        assert.ok(shape.ok, JSON.stringify(shape));
        // What no program notices, somebody notices who kept the digest.
        if (answer.exit !== 1 && noticedBy.includes("earlier_digest")) assert.notEqual(answer.digest, made.plan.digest);
        if (answer.exit === 0) assert.deepEqual(answer.limits, ["NC-TRUTH", "NC-PARAPHRASE", "NC-COMPLETE", "NC-OPERATOR", "NC-WEB", "NC-WORKSPACE"]);
      });
    }
  }
});
