// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { recheckClaims } from "@keraia/kernel/document";
import type { Handle } from "@keraia/schema";
import { KERNEL, PERSON, auditor } from "../../../kernel/test/document/support/desk.ts";
import { SECRET } from "../../../kernel/test/document/support/example.ts";
import { type Desk, project, serve } from "./support.ts";

type Claims = ReturnType<typeof project>["claims"] & { term: Handle; fresh: Handle };
const triggers: Record<string, { change(desk: Desk, claims: Claims): void; outdated: (keyof Claims)[] }> = {
  "a source was retracted": { change: (desk) => desk.checkSource("doi:10.1000/dense", "D-RETRACT", "retracted"), outdated: ["quote", "value", "refuted", "term", "fresh", "inference"] },
  "the auditor fails a claim": { change: (desk, { fresh }) => { desk.verdict(fresh, "M-SUPPORT-AUDIT", "fail", auditor()); }, outdated: ["fresh"] },
  "a person rejects a claim": { change: (desk, { authorial }) => desk.decide(authorial, "reject"), outdated: ["authorial"] },
  "a term left the glossary": {
    change(desk) {
      desk.record({ type: "glossary.updated", actor: PERSON, data: { added: [], removed: ["GPT-4"] } });
      // Until the numbers were compared again nothing holds. REVIEW does that together with the change.
      recheckClaims(desk, { session: desk.session });
    },
    outdated: ["term"],
  },
  "a claim was taken away": { change: (desk, { authorial }) => { desk.retract(authorial); }, outdated: ["authorial"] },
  "a claim was revised": { change: (desk, { authorial }) => { desk.revise(authorial, "We changed our mind."); }, outdated: ["authorial"] },
  "a cited work became another one": {
    change(desk) {
      desk.paper({ id: "doi:10.1000/published", text: SECRET, csl: { type: "article-journal", title: "Published", author: [{ family: "Miller" }], issued: { "date-parts": [[2021]] } } });
      desk.record({ type: "source.merged", actor: KERNEL, session: desk.session, data: { from: "doi:10.1000/closed", into: "doi:10.1000/published", reason: "published_version", responses: [] } });
    },
    outdated: ["value", "waiting"],
  },
};

for (const [what, { change, outdated }] of Object.entries(triggers)) {
  test(`BUILD-08 ${what}: the output is stale at once and after a restart, names the claims, and the next build makes it current`, async () => {
    const { root, desk, open, claims: some } = project();
    desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["GPT-4"], removed: [] } });
    const [, term, fresh] = desk.write(`It beats GPT-4 [[${open}]].\nNobody has judged this [[${open}]].`, { section: "terms", title: "Terms" }).lines.map(({ handle }) => handle!) as [Handle, Handle, Handle];
    desk.decide(term, "sign");
    const claims = { ...some, term, fresh };
    const { build, output, stop } = await serve({ root, desk });
    const first = await build();
    assert.deepEqual(output(), { state: "current", build: first.build, profile: "draft", modified: [], outdated: [] });
    const nameOf = new Map(Object.entries(claims).map(([name, handle]) => [desk.view.claim(handle)!.id, name]));

    change(desk, claims);
    const stale = output();
    assert.deepEqual([stale.state, stale.modified, stale.outdated.map(({ claim }) => nameOf.get(claim) ?? "a title").sort()], ["stale", [], outdated.toSorted()]);
    for (const { claim, version } of stale.outdated) assert.equal(version, desk.view.claim(claim)!.current.version);
    await stop();
    const again = await serve({ root, desk });
    assert.deepEqual(again.output(), stale, "the same after a restart");
    const second = await again.build();
    assert.notEqual(second.build, first.build);
    assert.deepEqual(again.output(), { state: "current", build: second.build, profile: "draft", modified: [], outdated: [] });
  });
}

test("BUILD-08 the same hash of the document and files that match their report do not make it current", async () => {
  const { root, desk, claims } = project();
  const { build, output } = await serve({ root, desk });
  const first = await build();
  desk.decide(claims.authorial, "reject");
  assert.equal(output().state, "stale");
  const second = await build();
  assert.equal(second.documentHash, first.documentHash, "a label is no part of the document");
  assert.notDeepEqual(second.files, first.files);
});
