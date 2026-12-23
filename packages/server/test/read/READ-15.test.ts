// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeSection } from "@keraia/kernel/document";
import type { LedgerEvent, NewEvent, Ulid } from "@keraia/schema";
import type { State } from "../../src/ports/index.ts";
import { Looks } from "../../src/read/look.ts";
import { KERNEL } from "./events.ts";
import { Desk, MODEL, serve } from "./support.ts";

/** Documents beside `review`, each with its session and a few claims. */
function documents(desk: Desk, count: number, claims: number): string[] {
  const started = desk.ledger.events.find(({ type }) => type === "session.started") as LedgerEvent<"session.started">;
  return Array.from({ length: count }, (_, i) => {
    const [document, session, plan] = [`document-${i}`, desk.id(), desk.id()];
    desk.record(
      { type: "session.started", actor: KERNEL, session, data: { ...started.data, document } },
      { type: "plan.recorded", actor: MODEL, session, data: { plan, document, version: 1, question: "?", scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "results", title: "Results" }] } },
      { type: "plan.confirmed", actor: { kind: "human", username: "reader" }, session, data: { plan, auto: false } },
      { type: "document.created", actor: KERNEL, session, data: { document, title: `Document ${i}`, language: "en", plan } },
    );
    writeSection(desk, { session, actor: MODEL, section: "results", title: "Results", mode: "replace", body: Array.from({ length: claims }, (_, at) => `We looked at ${i + 2} systems in ${at + 2} ways.`).join("\n") });
    return document;
  });
}

test("READ-15 documents are forgotten and made again, and each answer is the one it was", async () => {
  const desk = new Desk();
  const names = documents(desk, 20, 5);
  const server = await serve(desk);
  const bodies = async () => {
    const found: unknown[] = [];
    for (const document of names) found.push((await server.client.call("renderDocument", { params: { document, view: "terminal" } })).ok().sections);
    return found;
  };
  const first = await bodies();
  assert.equal(new Set(first.map((body) => JSON.stringify(body))).size, 20);
  // Every event makes all of them old, so each is computed again.
  for (let i = 0; i < 3; i++) {
    await server.record({ type: "glossary.updated", actor: KERNEL, data: { added: [`T${i}`], removed: [] } });
    assert.deepEqual(await bodies(), first);
  }
});

test("READ-15 no more claims are held than allowed, whatever is asked for in turn", () => {
  const desk = new Desk();
  const names = documents(desk, 20, 5);
  // Six claims in each: five sentences and the title.
  const looks = new Looks("test", 12);
  const look = looks.at({ head: desk.ledger.head, of: (projection) => desk.ledger.project(projection) } as State);
  const labels = (name: string) => JSON.stringify([...look.document(name)!.statuses.values()].map(({ claim, result }) => [claim.id, result.label]));
  const first = names.map(labels);
  for (let round = 0; round < 3; round++) {
    assert.deepEqual(names.map(labels), first);
    assert.ok(look.held <= 12, `${look.held} claims are held`);
  }
});

test("READ-15 five thousand sessions are listed page by page, each once, the newest first", async () => {
  const desk = new Desk();
  const started = desk.ledger.events.find(({ type }) => type === "session.started") as LedgerEvent<"session.started">;
  const sessions: Ulid[] = [desk.session];
  for (let i = 0; i < 50; i++) {
    const events: NewEvent[] = Array.from({ length: 100 }, () => {
      const session = desk.id();
      sessions.push(session);
      return { type: "session.started", actor: KERNEL, session, data: { ...started.data, document: "review", continues: { session: sessions.at(-2)!, seq: 0 } } };
    });
    desk.record(...events);
  }
  const server = await serve(desk);
  const listed: string[] = [];
  let page: string | null | undefined;
  do {
    const answer = (await server.client.call("listSessions", { params: { limit: 500, ...(page && { page }) } })).ok();
    listed.push(...answer.items.map(({ session }) => session));
    page = answer.nextPage;
  } while (page);
  assert.deepEqual(listed, sessions.toReversed());
});
