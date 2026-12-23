// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewEvent } from "@keraia/schema";
import { newProject } from "../support/project.ts";
import { KERNEL, claimOf } from "./events.ts";
import { MODEL, type Reading, mixedDocument, serve } from "./support.ts";

const READER = { kind: "human", username: "reader" } as const;

test("READ-17 the place is that of the last act of a person, whatever the agent did since and elsewhere", async () => {
  const { desk, digits, session } = mixedDocument();
  const [other, plan] = [desk.id(), desk.id()];
  const { claim, version } = claimOf(desk, digits);
  const { hash } = desk.view.claim(digits)!.current;
  const started = desk.ledger.events.find(({ type }) => type === "session.started")!;
  const chat = (text: string) => desk.blobs.put(text, { class: "chat" });
  const [hello, more, visible] = [chat("hello"), chat("more"), chat("Working.")];
  let server: Reading = await serve(desk);
  const used = async () => (await server.client.call("getProject")).ok().lastUsed;
  const here = { document: "review", session };
  // The Desk has confirmed its plan as a person.
  assert.deepEqual(await used(), here);

  const said = (where: string, text: typeof hello): NewEvent => ({ type: "input.received", actor: READER, session: where, data: { text, mode: "queue", origin: "user" } });
  await server.record({ type: "session.started", actor: KERNEL, session: other, data: { ...(started.data as object), document: "second" } } as NewEvent);
  assert.deepEqual(await used(), here, "a start is no act of a person");
  server.decide(said(other, hello));
  assert.deepEqual(await used(), { document: "second", session: other }, "the document need not exist yet");
  server.decide(said(session, more));

  // The agent works in the other session.
  await server.record(
    { type: "plan.recorded", actor: MODEL, session: other, data: { plan, document: "second", version: 1, question: "?", scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "a", title: "A" }] } },
    { type: "assistant.visible", actor: MODEL, session: other, data: { call: desk.id(), text: visible, markup: visible, unbound: { numbers: 0, citations: 0, quotes: 0 } } },
  );
  assert.deepEqual(await used(), here);

  server.decide({ type: "plan.confirmed", actor: READER, session: other, data: { plan, auto: false } });
  assert.deepEqual(await used(), { document: "second", session: other });

  // Acts that belong to no document move nothing.
  server.decide({ type: "glossary.updated", actor: READER, data: { added: ["BM25"], removed: [] } });
  server.decide({ type: "human.decided", actor: READER, doc: null, data: { decision: "consent_online", files: 1, services: ["crossref"] } });
  assert.deepEqual(await used(), { document: "second", session: other });

  server.decide({ type: "human.decided", actor: READER, session, data: { decision: "sign", claim, version, on: hash } });
  assert.deepEqual(await used(), here);

  await server.stop();
  server = await serve(server.root);
  assert.deepEqual(await used(), here, "after a restart");
});

test("READ-17 an act on a document itself leads to the last session of its active branch", async () => {
  const { desk, session } = mixedDocument();
  const branch = desk.branch();
  desk.session = branch;
  desk.continue();
  const server = await serve(desk);
  const used = async () => (await server.client.call("getProject")).ok().lastUsed;
  server.decide({ type: "document.branch_selected", actor: READER, data: { document: "review", branch: desk.session } });
  assert.deepEqual(await used(), { document: "review", session: desk.session });
  server.decide({ type: "document.branch_selected", actor: READER, data: { document: "review", branch: session } });
  assert.deepEqual(await used(), { document: "review", session });
});

test("READ-17 before any act of a person the field is absent", async () => {
  const server = await serve(newProject());
  assert.equal("lastUsed" in (await server.client.call("getProject")).ok(), false);
});
