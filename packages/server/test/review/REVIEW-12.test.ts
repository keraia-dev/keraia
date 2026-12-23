// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `lapsed` returns nothing, so no check is repeated and the claims stay `pending`; `checksOf` does not ask
// when the glossary changed (kernel, view.ts), so an old pass goes on to count; `glossaryTerms` compares with and without
// one term, so of two terms that cover a number neither is shown.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KERNEL_ACTOR, hashJson } from "@keraia/kernel/core";
import { DocumentView, documentState, glossaryTerms, isIncluded, labelClaims } from "@keraia/kernel/document";
import type { Handle, LedgerEvent } from "@keraia/schema";
import { ANCHOR, Desk, LONG, type Room, TEXT, agree, copyOf, labelOf, ledgerOf, newId, open, refusal } from "./support.ts";

async function scene(lines: (evidence: Handle) => string[], { terms = [], limits = {} }: { terms?: string[]; limits?: Record<string, number> } = {}) {
  const desk = new Desk({ policy: { numbers: { glossary: terms } } });
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const { session } = desk;
  const room = await open(desk, { limits });
  return { room, session, evidence: evidence!, body: lines(evidence!).join("\n") };
}
const change = async (room: Room, body: { add?: string[]; remove?: string[] }) => room.client.call("changeGlossary", { body });
const list = async (room: Room) => (await room.client.call("listClaims", { params: { document: "review" } })).ok().items;

test("REVIEW-12 a claim that passed because of a term is pending the moment the term goes, and rejected as soon as its numbers are compared again", LONG, async () => {
  const { room, session, body } = await scene((evidence) => [`{q} [[${evidence} "${ANCHOR}"]]`, `GPT-4 is worse [[${evidence}]].`, "We looked at GPT-4 alone."]);
  (await change(room, { add: ["GPT-4"] })).ok();
  assert.ok((await room.write(session, "results", body)).recorded);
  const [quote, paraphrase, own] = (await list(room)).slice(-3).map(({ claim }) => claim);
  assert.deepEqual((await list(room)).slice(-3).map(({ label }) => label), ["verified", "unverified", "authorial"]);

  const before = ledgerOf(room.root).length;
  const removed = (await change(room, { remove: ["GPT-4"] })).ok();
  assert.deepEqual([removed.glossary, removed.affected.more], [[], false]);
  assert.deepEqual(new Set(removed.affected.claims.map(({ claim, label }) => `${claim} ${label}`)), new Set((await list(room)).map(({ claim }) => `${claim} pending`)));
  assert.equal(ledgerOf(room.root)[before]!.type, "glossary.updated");
  await room.settled();
  assert.equal(labelOf(await room.read(paraphrase!)), "rejected D number_missing");
  assert.equal(labelOf(await room.read(quote!)), "verified D");
  assert.ok((await room.read(own!)).flags.includes("digits"), "the number has no term any more, so a person has to sign it");
  await agree(room);

  // Back again: the claim is as it was, and nothing is recorded twice.
  (await change(room, { add: ["GPT-4"] })).ok();
  await room.settled();
  assert.equal((await room.read(paraphrase!)).label, "unverified");
  const { length } = ledgerOf(room.root);
  const same = (await change(room, { add: ["GPT-4"], remove: ["GPT-3"] })).ok();
  await room.settled();
  assert.deepEqual([same.changed, same.affected, ledgerOf(room.root).length], [false, { claims: [], more: false }, length]);
  await room.stop();
});

test("REVIEW-12 the repeated checks of many claims come in commands that fit into the limits, and a crash after any of them loses none", LONG, async () => {
  const names = Array.from({ length: 40 }, (_, n) => `${"abcdefghij"[n % 10]}${"klmn"[Math.floor(n / 10)]}`);
  const { room, session, body } = await scene((evidence) => names.map((name) => `GPT-4 is worse in case ${name} [[${evidence}]].`), { terms: ["GPT-4"] });
  assert.ok((await room.write(session, "results", body)).recorded);
  await room.stop();

  // From here on a command holds 60 events: three claims at a time.
  const options = { limits: { commandEvents: 60 } };
  const small = await open(room.root, options);
  const before = ledgerOf(small.root).length;
  /** What the disk has when the process dies after a command. */
  const left: string[] = [];
  small.records.writer.onDurable(() => { left.push(copyOf(small.root)); });
  (await change(small, { remove: ["GPT-4"] })).ok();
  await small.settled();
  const commands = Map.groupBy(ledgerOf(small.root).slice(before), ({ command }) => command?.key);
  assert.deepEqual([commands.values().next().value!.length, commands.size], [1, left.length]);
  assert.ok(commands.size > 10 && [...commands.values()].every(({ length }) => length <= 60), `${commands.size} commands`);
  await small.stop();

  for (const root of [left[0]!, left[1]!, left[7]!, left.at(-2)!, left.at(-1)!]) {
    const place = await open(root, options);
    // Whatever is asked for meanwhile, an old result counts nowhere.
    await agree(place);
    await place.settled();
    await agree(place);
    assert.deepEqual(new Set((await list(place)).filter(({ slot }) => slot === "body").map(labelOf)), new Set(["rejected D number_missing"]));
    // Each claim was compared once with the new terms, however often the work was broken off.
    const repeated = ledgerOf(place.root).slice(before).flatMap(({ type, data }) => (type === "check.recorded" && data.code === "D-NUM" && "claim" in data.target ? [data.target.claim] : []));
    assert.deepEqual([repeated.length, new Set(repeated).size], [names.length, names.length]);
    await place.stop();
  }
});

// Mutations: a new session does not have the claims checked again; a start does not look for what is missing.
test("REVIEW-12 a quotation that passed under an older limit counts no more once the document goes on under a lower one, also after a crash before its new check", LONG, async () => {
  const { room, session, body } = await scene((evidence) => [`{q} [[${evidence} "${ANCHOR}"]]`, `It is better [[${evidence}]].`]);
  assert.ok((await room.write(session, "results", body)).recorded);
  const [quote, paraphrase] = (await list(room)).slice(-2).map(({ claim }) => claim);
  const before = await room.read(quote!);
  assert.equal(labelOf(before), "verified D");

  const [{ data: begun }] = room.events("session.started") as [LedgerEvent<"session.started">];
  const { policy } = room.events("policy.recorded").at(-1)!.data;
  const strict = { ...policy, release: { ...policy.release, max_quote_chars: [...ANCHOR].length - 1 } };
  const hash = hashJson(strict);
  let left = "";
  // The process dies behind the new session, before any of the checks that follow from it.
  room.records.writer.onDurable(({ events }) => { if (events.some(({ type, session: of }) => type === "session.started" && of !== session)) left = copyOf(room.root); });
  await room.record({ type: "policy.recorded", actor: KERNEL_ACTOR, data: { hash, policy: strict } });
  await room.settled();
  assert.equal((await room.read(quote!)).label, "verified", "a session keeps the policy it began with");
  await room.record(
    { type: "session.ended", actor: KERNEL_ACTOR, session, data: { reason: "superseded" } },
    { type: "session.started", actor: KERNEL_ACTOR, session: newId(), data: { ...begun, policy: hash, continues: { session, seq: room.records.history.head.seq } } },
  );
  // Nobody has compared it with the new limit yet, and the oracle says the same.
  assert.equal(ledgerOf(left).at(-1)!.type, "session.started");
  const labels = room.oracle(`${ledgerOf(left).length - 1}.`);
  assert.equal(labels.get(quote!)?.label, "pending");

  await room.settled();
  const next = await open(left);
  await next.settled();
  for (const place of [room, next]) {
    assert.equal(labelOf(await place.read(quote!)), "rejected D quote_too_long");
    assert.equal((await place.read(paraphrase!)).label, "unverified", "it quotes nothing that is too long");
    await agree(place);
    // What was shown under the old limit cannot be approved any more, whatever the person decides about it.
    assert.notEqual((await place.read(quote!)).basis, before.basis);
    await place.stop();
  }
});

test("REVIEW-12 a term without a letter would spare every such number its check, so it is refused", LONG, async () => {
  const { room } = await scene(() => []);
  const head = ledgerOf(room.root).length;
  for (const term of ["42", "9%", "0.95"]) assert.equal(refusal(await change(room, { add: ["GPT-4", term] }), "invalid_request").fields![0]!.path, "/add/1");
  (await change(room, { add: ["GPT-4"], remove: ["GPT-4"] })).refused("invalid_request");
  assert.equal(ledgerOf(room.root).length, head);
  await room.stop();
});

test("REVIEW-12 the signature lists every term that spared an included claim a comparison, with these claims and no others", LONG, async () => {
  const { room, session, body } = await scene((evidence) => [
    `GPT-4 Turbo is worse [[${evidence}]].`, "We looked at GPT-4 alone.", `It wins by 9%-19%, says BM25 [[${evidence}]].`, "We leave this open.",
  ], { terms: ["GPT-4", "GPT-4 Turbo", "BM25", "Llama-3"] });
  assert.ok((await room.write(session, "results", body)).recorded, "the text is refused");
  const terms = () => room.records.history.read((state) => {
    const view = new DocumentView(state.of(documentState), session, () => undefined);
    const included = [...labelClaims(view).values()].filter((status) => isIncluded(status, "review"));
    return new Map(glossaryTerms(view, included.map(({ version }) => version)).map(({ term, claims }) => [term, claims.map(({ claim }) => claim)]));
  });
  const [turbo, own] = (await list(room)).slice(-4).map(({ claim }) => claim);
  // Both cover the 4 of the first claim. BM25 stands in the passage, too, and nobody mentions Llama.
  assert.deepEqual(terms(), new Map([["GPT-4", [turbo, own]], ["GPT-4 Turbo", [turbo]]]));
  (await change(room, { remove: ["GPT-4"] })).ok();
  await room.settled();
  // The second claim needs a signature for its number now, and no term exempts it.
  assert.deepEqual(terms(), new Map([["GPT-4 Turbo", [turbo]]]));
  await room.stop();
});
