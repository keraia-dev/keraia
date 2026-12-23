// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { sensitivity } from "@keraia/host";
import { Draw } from "../../../host/src/verify/draw.ts";
import { activeView } from "../../../host/src/verify/facts.ts";
import { type Say, counted, honest, isControl, isTrue, newReview, rejected, serve, supported, verdictsOf, verifiers } from "./support.ts";

/** Believes every change and doubts what is true. */
const inverted: Say = (question) => (isTrue(question) || isControl(question) ? rejected() : supported(question));

const noticed = (server: Awaited<ReturnType<typeof serve>>) => server.core.journal.read((state) => sensitivity(state, activeView(state, "review")!));

test("AUDIT-05 a probe the auditor misses verifies nothing, and one it catches rejects nothing", async () => {
  const review = newReview({ claims: 4 });
  for (const [judge, label, caught] of [[inverted, "rejected M not_supported", 0], [honest, "verified M", undefined]] as const) {
    const server = await serve(newReview({ claims: 4 }), { models: verifiers({ judge }) });
    await server.submit();
    const [ended] = await server.until("audit.completed");
    const probes = counted(server);
    assert.ok(probes.length > 0);
    assert.equal(ended!.data.probes.total, probes.length);
    assert.deepEqual(ended!.data.probes.caught, caught ?? probes.length);
    assert.equal(noticed(server).rate, caught === 0 ? "0.0000" : "1.0000");
    const claims = Object.entries(server.labels()).filter(([, text]) => text !== "authorial");
    assert.deepEqual(claims.map(([, text]) => text), review.claims.map(() => label));
    // Every check is one of a claim on the list, and there is one for each.
    assert.equal(verdictsOf(server.events("check.recorded")).length, 4);
    await server.stop();
  }
});

test("AUDIT-05 a client sees neither the altered statement nor which question was a probe", async () => {
  const server = await serve(newReview({ claims: 3 }));
  const stream = await server.client.stream();
  await server.submit();
  await server.until("audit.completed");
  await stream.until("ledger", ({ data }: { data: { type: string } }) => data.type === "audit.completed");
  const altered = server.events("probe.recorded").map(({ data }) => data.statement).filter((statement) => /degrades|does not improve/.test(statement));
  assert.ok(altered.length > 0);
  const seen = JSON.stringify(stream.frames);
  assert.ok(seen.includes("probe.recorded"));
  assert.doesNotMatch(seen, /degrades|does not improve|"control"/);
  stream.close();
});

test("AUDIT-05 a question about a probe has the shape of one about a claim, in an order that follows from the submission", async () => {
  const server = await serve(newReview({ claims: 16, policy: { probes: { min: 8, fraction: "0" } } }));
  await server.submit();
  await server.until("audit.completed");
  const asked = server.models.asked("judge");
  const requests = server.models.requests("judge").map((request) => JSON.stringify({ ...request, messages: [] }));
  assert.equal(new Set(requests).size, 1, "everything but the question itself is the same");
  // The parts of a question, with whatever stands in them left out. A passage at an end of its text has one neighbour.
  const parts = new Set(asked.map(({ whole }) => [...whole.matchAll(/^<(\w+) /gm)].map(([, name]) => name).filter((name) => name !== "before" && name !== "after").join(" ")));
  assert.deepEqual([...parts], ["claim passage source text"]);
  assert.equal(new Set(asked.map(({ whole }) => /^<claim (\w+)>/.exec(whole)![1])).size, asked.length, "every question has markers of its own");
  // By the calls, in the order in which they were made. A question about the opposite follows its claim and is neither.
  const probes = new Map(server.events("probe.recorded").map(({ data }) => [data.call!, data.kind === "opposite" ? "opposite" : data.control ? "honest" : "probe"]));
  const order = server.events("model.requested").map(({ data }) => probes.get(data.call) ?? "claim").filter((what) => what !== "opposite");
  const kinds = new Set(server.events("probe.recorded").flatMap(({ data }) => (data.control || data.kind === "opposite" ? [] : [data.kind])));
  assert.deepEqual(["claim", "probe", "honest"].map((what) => order.filter((each) => each === what).length), [16, 8, kinds.size]);
  // Four are asked at once, so neighbours may change places. Probes behind all the claims would still not be among the first twelve.
  assert.ok(order.slice(0, 12).includes("probe"), `probes come after the claims: ${order.join(" ")}`);
  assert.equal(server.events("audit.started")[0]!.data.seed, server.events("document.submitted")[0]!.hash);
});

test("AUDIT-05 the same seed draws the same probes in the same order, and another one others", () => {
  const seed = (n: number) => `sha256:${String(n).repeat(64)}` as const;
  const order = (n: number) => new Draw(seed(n), "order").shuffled(Array.from({ length: 20 }, (_, i) => i)).join();
  assert.equal(order(1), order(1));
  assert.notEqual(order(1), order(2));
  assert.notEqual(new Draw(seed(1), "probes").shuffled(Array.from({ length: 20 }, (_, i) => i)).join(), order(1));
});
