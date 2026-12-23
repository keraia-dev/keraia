// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClaimSummary } from "../../src/contract/index.ts";
import { KERNEL, claimOf } from "./events.ts";
import { ANCHOR, type Reading, agrees, mixedDocument, serve } from "./support.ts";

/** The routes that show text and label together, and how their rows are found. */
const VIEWS = {
  getDocument: { params: { document: "review" }, rows: (body: any): ClaimSummary[] => body.sections.flatMap(({ claims }: any) => claims) },
  renderDocument: { params: { document: "review", view: "terminal" }, rows: (body: any): ClaimSummary[] => body.sections.flatMap(({ heading, paragraphs, omitted }: any) => [heading, ...paragraphs.flatMap(({ claims }: any) => claims), ...omitted]) },
  listClaims: { params: {}, rows: (body: any): ClaimSummary[] => body.items },
  listQueue: { params: {}, rows: (body: any): ClaimSummary[] => body.items.flatMap(({ claim }: any) => claim ?? []) },
} as const;

const textOf = ({ segments }: any): string | undefined => segments?.map(({ text }: any) => text).join("");

async function view(server: Reading, name: keyof typeof VIEWS | "getClaim", claim: string): Promise<{ cursor: string; rows: any[] }> {
  if (name === "getClaim") {
    const body = (await server.client.call(name, { params: { claim } })).ok();
    return { cursor: body.cursor, rows: [body] };
  }
  const body: any = (await server.client.call(name, { params: VIEWS[name].params } as never)).ok();
  return { cursor: body.cursor, rows: VIEWS[name].rows(body) };
}

for (const name of [...Object.keys(VIEWS), "getClaim"] as (keyof typeof VIEWS | "getClaim")[]) {
  test(`READ-01 ${name}: a revision while the answer waits for stored bytes does not reach into it`, async () => {
    const { desk, paraphrase, evidence, idOf, session } = mixedDocument();
    const claim = idOf(paraphrase);
    desk.record({ type: "queue.item_created", actor: KERNEL, session, data: { item: desk.id(), document: "review", priority: 4, kind: "sample", claim: claimOf(desk, paraphrase) } });
    const server = await serve(desk);
    const { steps } = server.seams;

    // The position is taken, and then the ledger moves on before the answer is finished.
    const taken = steps.hold("read.taken");
    const asked = view(server, name, claim);
    await taken.reached;
    const { recorded } = await server.revise(session, paraphrase, `{q} [[${evidence} "${ANCHOR}"]]`);
    assert.ok(recorded);
    taken.release();
    const old = await asked;
    const now = await view(server, name, claim);

    assert.ok(Number(old.cursor.split(".")[0]) < Number(now.cursor.split(".")[0]));
    for (const { cursor, rows } of [old, now]) agrees(rows, server.oracle(cursor), !["getClaim", "listQueue"].includes(name));
    const before = old.rows.find((row) => row.claim === claim);
    assert.deepEqual([before.version, before.kind, before.label, before.by], [1, "paraphrase", "verified", "M"]);
    if (textOf(before) !== undefined) assert.match(textOf(before)!, /^It is better/);
    const after = now.rows.find((row) => row.claim === claim);
    if (name !== "listQueue") assert.deepEqual([after.version, after.kind, after.label, after.by], [2, "quote", "verified", "D"]);
    if (after && textOf(after) !== undefined) assert.match(textOf(after)!, /^.?The dense retriever outperforms/);
  });
}

test("READ-01 at the same cursor every view shows the same of a claim", async () => {
  const { desk, quote, paraphrase, digits, open, inference, session } = mixedDocument();
  for (const [i, claim] of [quote, paraphrase, digits, open, inference].entries()) desk.record({ type: "queue.item_created", actor: KERNEL, session, data: { item: desk.id(), document: "review", priority: i + 1, kind: "sample", claim: claimOf(desk, claim) } });
  const server = await serve(desk);
  const seen = new Map<string, string>();
  for (const name of [...Object.keys(VIEWS), "getClaim"] as (keyof typeof VIEWS)[]) {
    const { cursor, rows } = await view(server, name, desk.view.claim(open)!.id);
    assert.ok(rows.length > 0, name);
    for (const { claim, handle, version, kind, state, label, by, reason, flags, basis } of rows) {
      const row = JSON.stringify([cursor, handle, version, kind, state, label, by, reason, flags, basis]);
      assert.equal(row, seen.get(claim) ?? row, `${name} and another view differ`);
      seen.set(claim, row);
    }
  }
});
