// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewEvent, Ulid } from "@keraia/schema";
import { KERNEL, claimOf } from "./events.ts";
import { Desk, type Reading, TEXT, serve } from "./support.ts";

const CLAIMS = 40;
const ITEMS = 1_200;
const PAGE = 100;

/** The same numbers in every run. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => { state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0; return (state >>> 8) % sides; };
}

function longQueue() {
  const desk = new Desk();
  desk.write(Array.from({ length: CLAIMS }, (_, i) => `We looked at ${i + 2} systems.`).join("\n"));
  const claims = [...desk.view.claims.values()].filter(({ slot }) => slot === "body").map(({ handle }) => claimOf(desk, handle!));
  assert.equal(claims.length, CLAIMS);
  const roll = dice(7);
  const itemOn = (claim: (typeof claims)[number], priority = 1 + roll(8)): NewEvent & { data: { item: Ulid } } =>
    ({ type: "queue.item_created", actor: KERNEL, session: desk.session, data: { item: desk.id(), document: "review", priority, kind: "sample", claim } });
  const items = Array.from({ length: ITEMS }, (_, i) => itemOn(claims[i % CLAIMS]!));
  for (let at = 0; at < ITEMS; at += PAGE) desk.record(...items.slice(at, at + PAGE));
  return { desk, claims, items, itemOn };
}

test("READ-12 what is in the queue during all pages is in them exactly once, while items come and go and the server starts again", async () => {
  const { desk, claims, items, itemOn } = longQueue();
  const { session } = desk;
  let server: Reading = await serve(desk);
  const seen: string[] = [];
  const cursors = new Set<string>();
  const decided = new Set<string>();
  let page: string | null | undefined;
  let pages = 0;
  do {
    const answer = (await server.client.call("listQueue", { params: { limit: PAGE, ...(page && { page }) } })).ok();
    seen.push(...answer.items.map(({ item }) => item));
    cursors.add(answer.cursor);
    page = answer.nextPage;
    // One more of the highest urgency, before everything that was shown, and one of the lowest; then a claim is decided,
    // which takes items out of pages that were read and of pages that were not.
    await server.record(itemOn(claims.at(-1)!, 1), itemOn(claims.at(-1)!, 8));
    const { claim, version } = claims[pages]!;
    const { hash } = desk.view.claims.get(claim)!.current;
    server.decide({ type: "human.decided", actor: { kind: "human", username: "reader" }, session, data: { decision: "sign", claim, version, on: hash } });
    decided.add(claim);
    if (++pages === 4) {
      await server.stop();
      server = await serve(server.root);
    }
  } while (page);
  assert.ok(pages > 5 && cursors.size === pages, "every page says from which position it is");
  assert.equal(new Set(seen).size, seen.length, "nothing twice");
  const present = items.filter(({ data }) => !decided.has((data as unknown as { claim: { claim: string } }).claim.claim)).map(({ data }) => data.item);
  assert.ok(present.length > ITEMS / 2);
  assert.deepEqual(present.filter((item) => !seen.includes(item)), [], "nothing missing");
});

test("READ-12 the order of the whole list is the one of its pages, and a token is a place and not a number", async () => {
  const { desk } = longQueue();
  const server = await serve(desk);
  const whole: { priority: number; createdAt: string; item: string }[] = [];
  let page: string | null | undefined;
  const tokens: string[] = [];
  do {
    const answer = (await server.client.call("listQueue", { params: { limit: 500, ...(page && { page }) } })).ok();
    whole.push(...answer.items);
    assert.equal(answer.total, ITEMS);
    if (answer.nextPage) tokens.push(answer.nextPage);
    page = answer.nextPage;
  } while (page);
  assert.equal(whole.length, ITEMS);
  for (const [i, { priority }] of whole.entries()) assert.ok(i === 0 || whole[i - 1]!.priority <= priority);
  assert.equal(tokens.length, 2);
  // A token of one list is no place in another, and one that somebody made up is none at all.
  for (const token of [tokens[0]!, "2", "eyJ4IjoxfQ", "%%%"]) (await server.client.call("listClaims", { params: { page: token } })).refused("invalid_request");
});

test("READ-12 lists of claims, sources and sessions go on where they were, too", async () => {
  const desk = new Desk();
  for (let i = 0; i < 25; i++) desk.paper({ id: `doi:10.1000/${i}`, text: `${TEXT} ${i}` });
  desk.write(Array.from({ length: 25 }, (_, i) => `We looked at ${i + 2} systems.`).join("\n"));
  for (let i = 0; i < 10; i++) desk.continue();
  const server = await serve(desk);
  for (const [operation, key] of [["listClaims", "claim"], ["listSources", "source"], ["listSessions", "session"]] as const) {
    const all = ((await server.client.call(operation, { params: { limit: 500 } })).ok() as unknown as { items: Record<string, string>[] }).items.map((item) => item[key]);
    const paged: (string | undefined)[] = [];
    let page: string | null | undefined;
    do {
      const answer = (await server.client.call(operation, { params: { limit: 4, ...(page && { page }) } })).ok() as unknown as { items: Record<string, string>[]; nextPage: string | null };
      paged.push(...answer.items.map((item) => item[key]));
      page = answer.nextPage;
    } while (page);
    assert.deepEqual(paged, all, operation);
    assert.ok(all.length > 8, operation);
  }
});
