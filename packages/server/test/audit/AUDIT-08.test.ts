// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { attemptsOn } from "@keraia/kernel/document";
import { type AuditServer, CHECKER, NONE, type Written, copyOf, honest, newReview, rejected, serve, statementFor, supported, verdictsOf, verifiers } from "./support.ts";

/** Holds the first question about a statement at one model until the test lets it go. */
function holding(name: string, statement: string, verdict: "pass" | "fail") {
  const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let held = false;
  const models = verifiers({
    [name]: (question: Parameters<typeof honest>[0]) => (question.statement === statement ? (verdict === "pass" ? supported(question) : rejected()) : honest(question)),
    gate(asked, question) {
      if (asked !== name || held || question.statement !== statement) return undefined;
      held = true;
      reached.resolve();
      return released.promise;
    },
  });
  return { models, reached: reached.promise, release: released.resolve };
}

const fragmentsOf = (server: AuditServer, { id }: Pick<Written, "id">) => server.view((view) => view.claims.get(id)!.versions[0]!.content.evidence.map(({ fragment }) => fragment));

const CHANGES = {
  "the same line": (server: AuditServer, claims: Written[], evidence: string[]) => server.revise(claims[0]!, `${statementFor(0)} in that setting [[${evidence[0]!}]].`),
  "another line": (server: AuditServer, claims: Written[], evidence: string[]) => server.revise(claims[0]!, `${statementFor(1)} in that setting [[${evidence[1]!}]].`),
  "a retraction": (server: AuditServer, claims: Written[]) => server.retract(claims[0]!),
};

for (const [change, make] of Object.entries(CHANGES)) {
  for (const verdict of ["pass", "fail"] as const) {
    test(`AUDIT-08 a ${verdict} of the auditor for version 1 comes after ${change}`, async () => {
      const { root, claims, evidence } = newReview({ claims: 3 });
      const { models, reached, release } = holding("judge", claims[0]!.statement, verdict);
      const server = await serve({ root }, { models });
      await server.submit();
      await reached;
      await make(server, claims, evidence);
      release();
      await server.until("audit.completed");

      const mine = server.events("check.recorded").filter(({ data }) => data.code === "M-SUPPORT-AUDIT" && "claim" in data.target && data.target.claim === claims[0]!.id);
      assert.deepEqual(mine.map(({ data }) => [data.target, data.verdict]), [[{ claim: claims[0]!.id, version: 1 }, verdict]], "what was paid for is recorded, for the version it was asked about");
      assert.equal(server.label(claims[0]!), change === "a retraction" ? "none" : "pending M-SUPPORT-AUDIT");
      if (change !== "a retraction") {
        // Its own verdict decides, whatever the first version got.
        await server.submit();
        await server.until("audit.completed", 2);
        assert.equal(server.label(claims[0]!), "verified M");
      }
      const labels = server.labels();
      const copy = await serve({ root: copyOf(server.root) });
      assert.deepEqual(copy.labels(), labels, "a replay finds the same");
    });

    test(`AUDIT-08 a ${verdict} of the checker for version 1 comes after ${change}`, async () => {
      const { root, claims, evidence } = newReview({ claims: 3, checker: CHECKER, auditor: NONE });
      const { models, reached, release } = holding("check", claims[0]!.statement, verdict);
      const server = await serve({ root }, { models });
      await server.submit();
      await reached;
      const line = fragmentsOf(server, claims[0]!);
      await make(server, claims, evidence);
      release();
      const expected = change === "a retraction" ? 3 : 4;
      const checks = await server.until("check.recorded", expected, ({ data }) => data.code === "M-SUPPORT-CHECK");
      assert.ok(verdictsOf(checks, "M-SUPPORT-CHECK").includes(`${claims[0]!.id} ${verdict === "pass" ? "pass" : "fail not_supported"}`));
      assert.equal(server.view((view) => attemptsOn(view, line)).own, verdict === "fail" ? 1 : 0, "a late negative verdict is an attempt like any other");
      const { state, moves } = server.view((view) => {
        const claim = view.claims.get(claims[0]!.id)!;
        return { state: claim.state, moves: view.checksOf(claim.current, "D-MOVE").map(({ data }) => data.verdict) };
      });
      assert.equal(state, change === "a retraction" ? "retracted" : "active");
      assert.ok(moves.every((found) => found === "pass"), "the new version was no illegal move: it was there before the verdict");
    });
  }
}
