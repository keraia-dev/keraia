// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { attemptsOn } from "@keraia/kernel/document";
import { CHECKER, LONG, NONE, honest, newReview, rejected, serve, supported, verifiers } from "./support.ts";

const WORDINGS = ["The retriever R0 improves recall by 20%", "Recall improves by 20% with the retriever R0", "With R0 the recall improves by 20%", "The recall of R0 improves by 20% over the baseline"];
const PASSES = 2;

const orders = (left: readonly number[]): number[][] => (left.length === 0 ? [[]] : left.flatMap((n) => orders(left.filter((other) => other !== n)).map((rest) => [n, ...rest])));

/** Four paraphrases on one passage, whose answers arrive in this order. What they leave, by their place in the text. */
async function outcome(order: readonly number[], max: number) {
  const { root, claims } = newReview({
    checker: CHECKER, auditor: NONE, policy: { support: { max_attempts_per_line: max } }, lines: (evidence) => WORDINGS.map((text) => `${text} [[${evidence[0]!}]].`),
  });
  const gates = claims.map(() => Promise.withResolvers<void>());
  const numberOf = (statement: string) => claims.findIndex((claim) => claim.statement === statement);
  const server = await serve({ root }, {
    models: verifiers({
      check: (question) => (numberOf(question.statement) === PASSES ? supported(question) : numberOf(question.statement) === -1 ? honest(question) : rejected()),
      gate: (_, { statement }) => gates[numberOf(statement)]?.promise,
    }),
  });
  await server.submit();
  for (const [count, n] of order.entries()) {
    gates[n]!.resolve();
    await server.until("check.recorded", count + 1, ({ data }) => data.code === "M-SUPPORT-CHECK");
  }
  const parked = max === 3 ? 3 : 0;
  await server.until("claim.parked", parked);
  const left = server.view((view) => {
    const mine = claims.map(({ id }) => view.claims.get(id)!);
    return { states: mine.map(({ state }) => state), attempts: attemptsOn(view, mine[0]!.current.content.evidence.map(({ fragment }) => fragment)) };
  });
  const result = { ...left, labels: claims.map((claim) => server.label(claim)), parked: server.events("claim.parked").map(({ data }) => data.attempts) };
  await server.stop();
  return result;
}

test("AUDIT-09 the order in which the verdicts on one line arrive changes nothing", LONG, async () => {
  for (const order of orders([0, 1, 2, 3])) {
    assert.deepEqual(await outcome(order, 3), {
      states: ["parked", "parked", "active", "parked"], attempts: { own: 3, total: 3 }, labels: ["unverified", "unverified", "unverified", "unverified"], parked: [3, 3, 3],
    }, order.join());
  }
});

test("AUDIT-09 below the maximum nothing is parked, and every failure counts for the line of the one that passed", async () => {
  for (const order of [[0, 1, 2, 3], [2, 3, 1, 0], [3, 0, 1, 2]]) {
    assert.deepEqual(await outcome(order, 4), { states: ["active", "active", "active", "active"], attempts: { own: 3, total: 3 }, labels: ["unverified", "unverified", "unverified", "unverified"], parked: [] }, order.join());
  }
});
