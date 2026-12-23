// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { BlobStore } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { BlobRef, LedgerEvent, Sha256 } from "@keraia/schema";
import { ledgerOf } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { hostileProject } from "./hostile.ts";
import { ANCHOR, DENSE, Desk, type Reading, TEXT, serve } from "./support.ts";

/** The file of a blob, and the three things that can happen to it. */
function fileOf(root: string, hash: Sha256) {
  const path = new BlobStore(projectPaths(root).blobs).path(hash);
  const right = readFileSync(path);
  return {
    damage() { const wrong = Buffer.from(right); wrong[wrong.length >> 1]! ^= 1; renameSync(path, `${path}.kept`); writeFileSync(path, wrong); },
    remove() { renameSync(path, `${path}.kept`); },
    restore() { renameSync(`${path}.kept`, path); },
  };
}

const textOf = (root: string): Sha256 => (ledgerOf(root).find(({ type }) => type === "snapshot.extracted") as LedgerEvent<"snapshot.extracted"> & { data: { text: BlobRef } }).data.text.sha256;
const anchorsOf = (root: string): string[] => ledgerOf(root).flatMap((event) => (event.type === "check.recorded" && event.data.code === "D-ANCHOR" ? ["reason" in event.data ? event.data.reason : event.data.verdict] : []));

function quoted() {
  const desk = new Desk();
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const handle = desk.line(`{q} [[${evidence} "${ANCHOR}"]]`).handle!;
  const { id, current } = desk.view.claim(handle)!;
  return { desk, claim: id, fragment: current.content.evidence[0]!.fragment };
}
const labelOf = async ({ client }: Reading, claim: string): Promise<unknown[]> => {
  const { label, by, reason, evidence, segments } = (await client.call("getClaim", { params: { claim } })).ok();
  return [label, by, reason, evidence[0]!.quote, segments!.some(({ style }) => style === "quote")];
};
const VERIFIED = ["verified", "D", undefined, ANCHOR, true];

/** Work in the background goes on while the clock of the server stands still. */
async function until(what: string, holds: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 2_000; i++) {
    if (await holds()) return;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  assert.fail(`never: ${what}`);
}

test("READ-14 the text of a source is gone before the start: the project opens, and no claim is verified by it until it is back", async () => {
  const { desk, claim, fragment } = quoted();
  const { root } = desk.project.paths;
  desk.project.close();
  const file = fileOf(root, textOf(root));
  file.remove();
  const seams = testSeams("without");
  // Before anybody is served, and not soon after.
  let atReady: string[] = [];
  seams.steps.at("start.ready", () => { atReady = anchorsOf(root); });
  const without = await serve(root, { seams });
  assert.deepEqual(atReady, ["pass", "text_unavailable"]);
  const [label, by, , quote, isShown] = await labelOf(without, claim);
  assert.deepEqual([label, by, quote, isShown], ["unverified", undefined, undefined, false]);
  assert.equal(without.oracle((await without.client.call("getClaim", { params: { claim } })).ok().cursor).get(claim)!.label, "unverified");
  assert.deepEqual(anchorsOf(root), ["pass", "text_unavailable"]);
  (await without.client.call("getFragment", { params: { fragment } })).refused("blob_missing");
  await without.stop();

  // Nothing is recorded a second time.
  await (await serve(root)).stop();
  assert.deepEqual(anchorsOf(root), ["pass", "text_unavailable"]);

  file.restore();
  const healed = await serve(root);
  await until("the claim is verified again", async () => (await labelOf(healed, claim))[0] === "verified");
  assert.deepEqual(await labelOf(healed, claim), VERIFIED);
  assert.equal((await healed.client.call("getFragment", { params: { fragment } })).ok().text, TEXT);
});

test("READ-14 a byte changes while the server runs: the text is not shown, and the claim comes down with the first look at it", async () => {
  const { desk, claim, fragment } = quoted();
  const server = await serve(desk);
  const header = async () => (await server.client.call("getDocument", { params: { document: "review" } })).ok().labels;
  assert.deepEqual([(await header()).verified, (await header()).unverified], [1, 0]);
  const file = fileOf(server.root, textOf(server.root));
  file.damage();
  // The person opens the evidence. The answer that finds the damage already shows what it does to the claim.
  const [label, , , quote] = await labelOf(server, claim);
  assert.deepEqual([label, quote], ["unverified", undefined]);
  assert.deepEqual([(await header()).verified, (await header()).unverified], [0, 1]);
  (await server.client.call("getFragment", { params: { fragment } })).refused("blob_corrupt");
  (await server.client.call("getFragment", { params: { fragment } })).refused("blob_corrupt");
  assert.deepEqual(anchorsOf(server.root), ["pass", "text_unavailable"], "once, however often somebody looks");

  file.restore();
  assert.equal((await server.client.call("getFragment", { params: { fragment } })).ok().text, TEXT, "a failure is not remembered");
  await until("the claim is verified again", async () => (await labelOf(server, claim))[0] === "verified");
  assert.deepEqual(await labelOf(server, claim), VERIFIED);
});

test("READ-14 when nothing can be recorded any more, a claim whose evidence cannot be read is not shown at all", async () => {
  const { desk, claim } = quoted();
  const server = await serve(desk);
  server.seams.sync.failNext();
  await assert.rejects(server.record({ type: "glossary.updated", actor: { kind: "kernel", version: "0.0.0" }, data: { added: ["x"], removed: [] } }));
  fileOf(server.root, textOf(server.root)).damage();
  (await server.client.call("getClaim", { params: { claim } })).refused("internal");
});

/** The contract lets only these say that bytes are missing. */
const REFUSES = ["listSessionItems", "getFragment"];

test("READ-14 whatever stored text is missing or damaged, every answer says so and none shows other bytes or an empty text", async () => {
  const project = hostileProject();
  const { root } = project.desk.project.paths;
  project.desk.project.close();
  const named = new Map<Sha256, string>();
  const visit = (value: unknown, type: string): void => {
    if (typeof value !== "object" || value === null) return;
    if ("sha256" in value && "class" in value && !named.has((value as BlobRef).sha256)) named.set((value as BlobRef).sha256, type);
    for (const inner of Object.values(value)) visit(inner, type);
  };
  for (const { type, data } of ledgerOf(root)) visit(data, type);

  const ask = async (server: Reading): Promise<{ status: number; body: string }[]> => {
    const found: { status: number; body: string }[] = [];
    for (const [operation, params] of project.calls) {
      const answer = await server.client.call(operation as never, { params } as never);
      found.push({ status: answer.status, body: answer.status === 200 ? JSON.stringify({ ...(answer.ok() as object), cursor: undefined }) : "" });
    }
    return found;
  };
  const first = await serve(root);
  const whole = await ask(first);
  await first.stop();
  assert.ok(whole.every(({ status }) => status === 200));

  const needed = new Set<string>();
  for (const [hash, type] of named) {
    // What becomes of a claim without its source text is tested above.
    if (type === "snapshot.extracted") continue;
    const file = fileOf(root, hash);
    for (const harm of ["damage", "remove"] as const) {
      file[harm]();
      const server = await serve(root);
      for (const [i, { status, body }] of (await ask(server)).entries()) {
        const [operation] = project.calls[i]!;
        if (status === 200 && body === whole[i]!.body) continue;
        needed.add(type);
        if (REFUSES.includes(operation)) assert.equal(status, harm === "damage" ? 500 : 404, `${harm} ${type}: ${operation}`);
        else assert.ok(status === 200 && (body.includes("the stored text is missing or damaged") || body.includes(`"title":"${DENSE}"`)), `${harm} ${type}: ${operation} ${status}`);
      }
      await server.stop();
      file.restore();
    }
  }
  for (const type of ["source.registered", "assistant.visible", "input.received", "tool.called", "exec.started", "exec.completed", "escalation.raised", "human.decided"]) assert.ok(needed.has(type), `${type} was never needed`);
  assert.deepEqual(await ask(await serve(root)), whole);
});
