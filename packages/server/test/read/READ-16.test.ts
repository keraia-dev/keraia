// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Handle } from "@keraia/schema";
import { PERSON } from "./events.ts";
import { Desk, TEXT, serve } from "./support.ts";

/** Paragraphs of the case: A B C with B rejected; D E, both rejected; F, withdrawn by the agent; G, taken out by the person; H. */
function gaps() {
  const desk = new Desk();
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const wrong = (gain: number) => `It gains ${gain}% [[${evidence}]].`;
  const { lines } = desk.write(["We begin.", wrong(71), "We go on.", "", wrong(72), wrong(73), "", "We withdraw this.", "", "We regret this.", "", "We end."].join("\n"), { section: "results" });
  const [a, b, c, d, e, f, g, h] = lines.slice(-8).map(({ handle }) => handle!) as [Handle, Handle, Handle, Handle, Handle, Handle, Handle, Handle];
  desk.retract(f);
  desk.retract(g, PERSON);
  const bad = desk.line(wrong(74), { section: "limits", title: "Limits" }).handle!;
  return { desk, a, b, c, d, e, g, h, bad };
}

test("READ-16 every gap is where its sentence was, and the agent's own withdrawal is none", async () => {
  const { desk, a, b, c, d, e, g, h, bad } = gaps();
  const server = await serve(desk);
  const render = async (section?: string) => (await server.client.call("renderDocument", { params: { document: "review", view: "terminal", ...(section && { section }) } as never })).ok();
  const whole = await render();
  const [results, limits] = whole.sections as [typeof whole.sections[0], typeof whole.sections[0]];
  assert.deepEqual(results.omitted.map(({ handle, paragraph, before }) => [handle, paragraph, before]), [[b, 0, 1], [d, 1, 0], [e, 1, 0], [g, 2, 0]]);
  assert.deepEqual(results.paragraphs.map(({ claims }) => claims.map(({ handle }) => handle)), [[a, c], [], [], [h]]);
  assert.deepEqual(limits.omitted.map(({ handle, paragraph, before }) => [handle, paragraph, before]), [[bad, 0, 0]]);
  assert.equal(whole.omittedTotal, 5);

  for (const section of ["results", "limits"]) {
    const one = await render(section);
    assert.deepEqual(one.sections, whole.sections.filter((given) => given.section === section));
    assert.equal(one.omittedTotal, 5, "the sum is that of the document");
  }
  // The number of rejected labels is another one: it has no sentence that the person took out.
  assert.equal((await server.client.call("getDocument", { params: { document: "review" } })).ok().labels.rejected, 4);
});

test("READ-16 the gaps put in their places and taken out again leave the text", async () => {
  const { desk } = gaps();
  const server = await serve(desk);
  const { sections, omittedTotal } = (await server.client.call("renderDocument", { params: { document: "review", view: "terminal" } })).ok();
  let count = 0;
  for (const { paragraphs, omitted } of sections) {
    const drawn: { gap: boolean; handle: string }[][] = paragraphs.map(({ claims }) => claims.map(({ handle }) => ({ gap: false, handle })));
    // From the last to the first, so that the places in front stay right.
    for (const { handle, paragraph, before } of omitted.toReversed()) {
      let at = 0;
      for (let shown = 0; shown < before!; at++) if (!drawn[paragraph]![at]!.gap) shown++;
      drawn[paragraph]!.splice(at, 0, { gap: true, handle });
    }
    const order = [...desk.view.claims.values()].map(({ handle }) => handle);
    const places = drawn.flat().map(({ handle }) => order.indexOf(handle as Handle));
    assert.deepEqual(places, places.toSorted((x, y) => x - y), "the order in which the sentences were written");
    assert.deepEqual(drawn.map((claims) => claims.filter(({ gap }) => !gap).map(({ handle }) => handle)), paragraphs.map(({ claims }) => claims.map(({ handle }) => handle)));
    count += omitted.length;
  }
  assert.equal(count, omittedTotal);
});

test("READ-16 a title that a person has rejected, or wanted out, names no section any more: it is numbered, as in the PDF", async () => {
  const { desk } = gaps();
  const headingOf = (section: string) => [...desk.view.claims.values()].find((claim) => claim.section === section && claim.current.slot === "heading")!.handle!;
  desk.decide(headingOf("results"), "reject");
  // A section cannot be without a title, so this only rejects it.
  desk.decide(headingOf("limits"), "retract");
  const server = await serve(desk);
  const { sections } = (await server.client.call("getDocument", { params: { document: "review" } })).ok();
  assert.deepEqual(sections.map(({ section, title, claims }) => [section, title, claims[0]!.label]), [["results", "Section 1", "rejected"], ["limits", "Section 2", "rejected"]]);
});
