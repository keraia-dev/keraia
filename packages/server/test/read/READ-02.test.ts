// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { OPERATIONS, type OperationId } from "../../src/contract/index.ts";
import type { Outputs } from "../../src/ports/index.ts";
import { createQueries } from "../../src/read/index.ts";
import { DENSE, Desk, type Reading, TEXT, mixedDocument, serve } from "./support.ts";

async function get(server: Reading, path: string, etag?: string): Promise<{ status: number; etag: string; body: any }> {
  const response = await server.client.send("GET", path, etag === undefined ? {} : { "If-None-Match": etag });
  return { status: response.status, etag: response.headers.get("etag")!, body: response.status === 304 ? undefined : await response.json() };
}
const claimsOf = ({ sections }: any): any[] => sections.flatMap(({ claims }: any) => claims);

test("READ-02 (a) a check that turns a label while the text stays the same makes the validator old", async () => {
  const { desk, quote, idOf, session } = mixedDocument();
  const server = await serve(desk);
  const path = "/v1/documents/review";
  const first = await get(server, path);
  assert.equal((await get(server, path, first.etag)).status, 304, "nothing has changed yet");

  await server.record({
    type: "check.recorded", actor: { kind: "kernel", version: "0.0.0" }, session,
    data: { check: desk.id(), code: "D-RETRACT", algorithm: "D-RETRACT@1", target: { source: DENSE }, inputs: [], flags: [], verdict: "fail", reason: "retracted" },
  } as never);
  const second = await get(server, path, first.etag);
  assert.equal(second.status, 200);
  assert.equal(second.body.documentHash, first.body.documentHash, "the text is the same, so its hash cannot be the validator");
  const [before, after] = [first, second].map(({ body }) => claimsOf(body).find(({ claim }) => claim === idOf(quote)));
  assert.deepEqual([before.label, after.label, after.by, after.reason], ["verified", "rejected", "D", "retracted"]);
  assert.notEqual(after.basis, before.basis, "a decision on what was shown before is about something else");
});

test("READ-02 (b) another program on the same ledger: a new projection, no 304 and another basis", async () => {
  const { desk, quote, idOf } = mixedDocument();
  const old = await serve(desk);
  const path = "/v1/documents/review";
  const shown = await get(old, path);
  const { cursor } = shown.body;
  await old.stop();

  // The next version finds that the quotation is not verified after all.
  const next = await serve(old.root, {
    parts: { createQueries: (deps) => createQueries({ ...deps, projection: "read@next" }) },
    routes: ({ getDocument, ...rest }) => ({
      ...rest,
      getDocument: { read: (state: never, request: never) => {
        const body = structuredClone(getDocument!.read(state, request)) as any;
        claimsOf(body).find(({ claim }) => claim === idOf(quote)).label = "unverified";
        return body;
      } },
    }),
  });
  const again = await get(next, path, shown.etag);
  assert.equal(again.body?.cursor, cursor, "the ledger is where it was, and the cursor still holds");
  assert.equal(again.status, 200);
  const [before, after] = [shown, again].map(({ body }) => claimsOf(body).find(({ claim }) => claim === idOf(quote)));
  assert.deepEqual([before.label, after.label], ["verified", "unverified"]);
  assert.notEqual(after.basis, before.basis, "a signature on what the old program showed is refused by its basis");
  assert.equal((await next.client.call("getHealth")).ok().projection, "read@next");
});

test("READ-02 a validator is sent for exactly the operations that promise one, and never for two bodies", async () => {
  const { desk, open, session, fragment } = mixedDocument();
  const server = await serve(desk);
  const claim = desk.view.claim(open)!.id;
  const paths: [OperationId, string][] = [
    ["getProject", "/v1/project"], ["listDocuments", "/v1/documents"], ["getDocument", "/v1/documents/review"], ["renderDocument", "/v1/documents/review/render?view=terminal"], ["listClaims", "/v1/claims"],
    ["getClaim", `/v1/claims/${claim}`], ["listSources", "/v1/sources"], ["getSource", `/v1/sources/${encodeURIComponent(DENSE)}`], ["listQueue", "/v1/queue"], ["listSessions", "/v1/sessions"], ["getSession", `/v1/sessions/${session}`],
    ["getFragment", `/v1/fragments/${fragment}`],
  ];
  const bodies = new Map<string, string>();
  const look = async () => {
    for (const [id, path] of paths) {
      const { status, etag, body } = await get(server, path);
      assert.equal(status, 200, `${id}: ${JSON.stringify(body)}`);
      assert.equal(typeof etag === "string", OPERATIONS.get(id)!.etag, id);
      if (!etag) continue;
      const known = bodies.get(`${path} ${etag}`);
      assert.equal(JSON.stringify(body), known ?? JSON.stringify(body), `${id}: one validator for two bodies`);
      bodies.set(`${path} ${etag}`, JSON.stringify(body));
    }
  };
  await look();
  // One event of each kind that no claim, no text and no hash of a document knows about.
  const again = [
    () => server.record({ type: "glossary.updated", actor: { kind: "kernel", version: "0.0.0" }, data: { added: ["BM25"], removed: [] } }),
    () => server.record({ type: "queue.item_created", actor: { kind: "kernel", version: "0.0.0" }, session, data: { item: desk.id(), document: "review", priority: 5, kind: "sample", claim: { claim, version: 1 } } }),
    () => server.revise(session, open, "This matters."),
  ];
  for (const change of again) {
    await change();
    await look();
    await look();
  }
});

test("READ-02 a file in out/ that somebody changed makes the document new, although the ledger has not moved", async () => {
  const desk = new Desk();
  desk.line(`It is better [[${desk.paper({ text: TEXT })[0]}]].`);
  let output: ReturnType<Outputs["view"]> = { state: "none", modified: [], outdated: [] };
  const server = await serve(desk, { parts: { createOutputs: () => ({ view: () => output }) as never } });
  const first = await get(server, "/v1/documents/review");
  assert.equal((await get(server, "/v1/documents/review", first.etag)).status, 304);
  output = { state: "modified", modified: ["out/review/review.md"], outdated: [] } as never;
  const second = await get(server, "/v1/documents/review", first.etag);
  assert.deepEqual([second.status, second.body?.output], [200, output]);
  assert.equal(second.body.cursor, first.body.cursor);
});
