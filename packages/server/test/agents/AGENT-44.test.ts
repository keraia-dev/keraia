// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Release } from "../../src/contract/index.ts";
import { AUDITOR } from "../audit/support.ts";
import { LONG, newDocument, open } from "../release/support.ts";
import { FAMILY, asked } from "./support.ts";

const obligation = ({ obligations }: Pick<Release, "obligations">) => obligations.find(({ code }) => code === "same_family_auditor");

test("AGENT-44 an auditor of the colleague's family is marked in the claims, in the audit and at the release", LONG, async () => {
  assert.equal(AUDITOR.family, FAMILY);
  /** What is shown without a colleague. One of a third family changes nothing about it. */
  let alone: string | undefined;
  for (const family of [undefined, "faux/x", FAMILY]) {
    const room = await open(newDocument({ more: (desk) => { if (family !== undefined) asked(desk, { family }); } }));
    const shown = await room.gate();
    const about = `${family ?? "no"} colleague`;
    const relation = family === FAMILY ? "same" : alone ??= shown.report!.relation;
    assert.equal(obligation(shown) !== undefined, relation === "same", `${about}: ${JSON.stringify(shown.obligations)}`);
    assert.deepEqual([shown.report?.relation, shown.report?.generatorFamilies], [relation, ["faux/a", ...(family === undefined ? [] : [family])]], about);
    const { items } = (await room.client.call("listClaims", { params: { document: "review" } })).ok();
    for (const { claim } of items) {
      const { vector } = (await room.client.call("getClaim", { params: { claim } })).ok();
      if (vector.auditor) assert.equal(vector.auditor.identity.relation, relation, about);
    }
    const { lastAudit } = (await room.client.call("getDocument", { params: { document: "review" } })).ok();
    assert.equal(lastAudit?.auditor.relation, relation, about);
    // Whoever has read the mark can release all the same.
    if (relation === "same") assert.ok(obligation(shown)!.basis, "a person can accept it");
    await room.stop();
  }
  assert.notEqual(alone, "same");
});

test("AGENT-44 a policy that forbids it leaves nothing to accept", LONG, async () => {
  const room = await open(newDocument({ policy: { support: { same_family_auditor: "forbid" } }, more: (desk) => { asked(desk, { family: FAMILY }); } }));
  const found = obligation(await room.gate());
  assert.ok(found);
  assert.equal(found.basis, undefined);
});
