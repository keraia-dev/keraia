// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Field, answerSchema, fieldsOf } from "./fields.ts";
import { ANCHOR, Desk, type Reading, TEXT, serve } from "./support.ts";

/** Every place of every view that shows `words`, with the style or the name of the field. */
async function placesOf(server: Reading, claim: string, words: string): Promise<{ place: string; field: Field }[]> {
  const views: [string, object][] = [["getClaim", { claim }], ["renderDocument", { document: "review", view: "terminal" }], ["getDocument", { document: "review" }], ["listClaims", {}]];
  const found: { place: string; field: Field }[] = [];
  for (const [operation, params] of views) {
    const body = (await server.client.call(operation as never, { params } as never)).ok();
    for (const field of fieldsOf(answerSchema(operation), body)) if (field.value.includes(words)) found.push({ place: `${operation} ${field.style ?? field.path.split("/").at(-1)}`, field });
  }
  return found;
}

test("READ-07 invented words are shown as text of the model only, in every view, and the claim is rejected", async () => {
  const desk = new Desk();
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const invented = ANCHOR.replace("strong", "weak");
  const good = desk.line(`{q} [[${evidence} "${ANCHOR}"]]`).claim!.claim;
  const bad = desk.line(`{q} [[${evidence} "${invented}"]]`).claim!.claim;
  const server = await serve(desk);

  const claim = (await server.client.call("getClaim", { params: { claim: bad } })).ok();
  assert.deepEqual([claim.label, claim.by, claim.reason], ["rejected", "D", "anchor_not_found"]);
  assert.deepEqual(claim.evidence.map(({ quote, anchor }) => [quote, anchor]), [[undefined, invented]]);
  const places = await placesOf(server, bad, "weak Lucene");
  assert.ok(places.length > 0);
  for (const { place, field } of places) {
    assert.ok(["model", "mixed"].includes(field.origin!), `${place}: ${field.origin}`);
    assert.notEqual(field.style, "quote", place);
  }
  // The render model lists it as taken out, with the reason beside it.
  const render = (await server.client.call("renderDocument", { params: { document: "review", view: "terminal" } })).ok();
  assert.deepEqual(render.sections.flatMap(({ omitted }) => omitted).map(({ claim: id, label, reason }) => [id, label, reason]), [[bad, "rejected", "anchor_not_found"]]);
  assert.ok(render.sections.flatMap(({ paragraphs }) => paragraphs.flatMap(({ claims }) => claims)).every(({ claim: id }) => id !== bad));

  // The true words are a quotation, cut out of the source by the kernel.
  const quotes = (await placesOf(server, good, ANCHOR)).filter(({ field }) => field.style === "quote" || field.path.endsWith("/quote"));
  assert.ok(quotes.length >= 2);
  for (const { place, field } of quotes) assert.ok(TEXT.includes(field.value), place);
});

test("READ-07 an anchor with any one character changed is never a quotation", async () => {
  const desk = new Desk();
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const claims = Array.from(ANCHOR, (char, i) => {
    const changed = `${ANCHOR.slice(0, i)}${char === "z" ? "y" : "z"}${ANCHOR.slice(i + 1)}`;
    return { changed, claim: desk.line(`{q} [[${evidence} "${changed}"]]`).claim!.claim };
  });
  const server = await serve(desk);
  for (const { changed, claim } of claims) {
    const shown = (await server.client.call("getClaim", { params: { claim } })).ok();
    assert.deepEqual([shown.label, shown.by, shown.evidence[0]!.quote, shown.evidence[0]!.anchor], ["rejected", "D", undefined, changed]);
    assert.ok(shown.segments!.every(({ style }) => style !== "quote"), changed);
  }
});
