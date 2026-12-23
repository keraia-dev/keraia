// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { type DocumentState, documentState } from "@keraia/kernel/document";
import type { State } from "../../src/ports/index.ts";
import { ANCHOR, DENSE, Desk, TEXT, agrees, mixedDocument, serve } from "./support.ts";

const READS = [["getDocument", { document: "review" }], ["renderDocument", { document: "review", view: "terminal" }], ["listClaims", {}], ["listDocuments", {}], ["listQueue", {}]] as const;

/** The ledger state as a broken projection would have it: one claim cannot be labelled. */
function poisoned(state: State, victim: string): State {
  return {
    head: state.head,
    of: ((projection: unknown) => {
      const own = state.of(projection as typeof documentState);
      if (projection !== documentState) return own;
      const checks = new Map((own as DocumentState).checks);
      checks.set(victim, new Proxy([], { get() { throw new Error("cannot be labelled"); } }));
      return Object.assign(Object.create(own) as DocumentState, { checks });
    }) as State["of"],
  } as State;
}

test("READ-03 one claim that cannot be labelled: the whole answer fails, and none is shorter without saying so", async () => {
  const { desk, open, idOf, session } = mixedDocument();
  const victim = idOf(open);
  let broken = false;
  const server = await serve(desk, { routes: (own) => Object.fromEntries(Object.entries(own).map(([id, route]) => [id, { read: (state: State, request: never) => route.read(broken ? poisoned(state, victim) : state, request) }])) });
  broken = true;
  for (const [id, params] of READS) (await server.client.call(id, { params } as never)).refused("internal");
  broken = false;
  // The failure belongs to that position. The next one is computed from what the ledger has then.
  await server.revise(session, open, "This matters.");
  const { items, cursor } = (await server.client.call("listClaims")).ok();
  agrees(items, server.oracle(cursor));
});

test("READ-03 the server sends no answer that the contract does not know: a label left out, null or invented is a 500", async () => {
  const { desk } = mixedDocument();
  const damages: ((claim: any) => void)[] = [(claim) => { delete claim.label; }, (claim) => { claim.label = null; }, (claim) => { claim.label = "fine"; }, (claim) => { delete claim.version; }];
  let damage: ((claim: any) => void) | undefined;
  const server = await serve(desk, {
    routes: ({ listClaims, ...rest }) => ({
      ...rest,
      listClaims: { read: (state: never, request: never) => {
        const body = structuredClone(listClaims!.read(state, request)) as any;
        damage?.(body.items.at(-1));
        return body;
      } },
    }),
  });
  for (const [i, each] of damages.entries()) {
    damage = each;
    (await server.client.call("listClaims", { params: { limit: 50 + i } })).refused("internal");
  }
  assert.deepEqual(server.seams.log.entries.filter(({ code }) => code === "answer_invalid").map(({ facts }) => facts["operation"]), damages.map(() => "listClaims"));
  damage = undefined;
  assert.equal((await server.client.call("listClaims")).ok().items.length > 0, true);
});

test("READ-03 what is not known yet is `pending` with the checks that are missing, in every view", async () => {
  const { desk, open, idOf } = mixedDocument();
  // The checker decides nothing (spec 6.8), so a held checker leaves nothing pending. The auditor does.
  desk.verdict(open, "M-SUPPORT-CHECK", "pass");
  const server = await serve(desk);
  const claim = (await server.client.call("getClaim", { params: { claim: idOf(open) } })).ok();
  assert.deepEqual([claim.label, claim.by, claim.missing], ["pending", undefined, ["M-SUPPORT-AUDIT"]]);
  assert.equal(claim.vector.auditor?.state, "pending");
  const document = (await server.client.call("getDocument", { params: { document: "review" } })).ok();
  assert.equal(document.labels.pending, [...server.oracle(document.cursor).values()].filter(({ label }) => label === "pending").length);
  assert.ok(document.labels.pending > 0);
});

test("READ-03 a claim that waits for a check of its source names that check", async () => {
  const desk = new Desk({ auditor: true });
  const [evidence] = desk.paper({ text: TEXT, checks: { "D-ID": null, "D-RETRACT": null } });
  const { claim: written } = desk.line(`{q} [[${evidence} "${ANCHOR}"]]`);
  const server = await serve(desk);
  const claim = (await server.client.call("getClaim", { params: { claim: written!.claim } })).ok();
  assert.deepEqual([claim.label, claim.missing], ["pending", ["D-ID", "D-RETRACT"]]);
  assert.deepEqual(claim.missing, server.oracle(claim.cursor).get(written!.claim)!.missing);
  const source = (await server.client.call("getSource", { params: { source: DENSE } })).ok();
  assert.deepEqual([source.identity.state, source.integrity.state], ["pending", "unknown"]);
});
