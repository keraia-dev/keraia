// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `Retractions` asks through the cache (no `maxAgeMs: 0`), or records only the results of works for which every
// registry has answered.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Registries } from "@keraia/host/sources";
import { deriveRetraction } from "@keraia/kernel/registry";
import { settle } from "@keraia/sources";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";
import type { Site } from "../sources/support.ts";
import { PAPER, ofProject } from "./changes.ts";
import { DAY, LONG, type Room, newDocument, open, papers } from "./support.ts";

/** The last word on a retraction, as it is recorded. */
const found = (room: Room) => {
  const { data, ts } = room.events("check.recorded").findLast(({ data }) => data.code === "D-RETRACT")!;
  return { verdict: data.verdict, reason: "reason" in data ? data.reason : undefined, flags: data.flags, at: Date.parse(ts), asked: (data.responses ?? []).map(({ registry, fetch }) => [registry, fetch.outcome, fetch.cached]) };
};

test("RELEASE-03 a clean answer in the cache does not hide a retraction: every ID is asked live, once", LONG, async () => {
  const world = papers();
  const room = await open(newDocument(), { world });
  const ask = async () => {
    const [status] = await settle(new Registries(room.core, {}).client(), [(answers) => deriveRetraction(PAPER, [], answers)]);
    return status!.verdict;
  };
  assert.equal(await room.pass(ask()), "pass");
  const live = room.net.requests.length;
  assert.equal(await room.pass(ask()), "pass");
  assert.equal(room.net.requests.length, live, "the answers are not in the cache, so this test would prove nothing");

  room.seams.clock.advance(3 * DAY);
  world.works[0]!.notices = ["retraction"];
  assert.equal(await room.pass(ask()), "pass", "the cache has forgotten, so this test would prove nothing");
  const before = room.net.requests.length;
  const shown = await room.gate();
  assert.deepEqual(found(room).verdict, "fail");
  assert.ok(found(room).asked.length > 0 && found(room).asked.every(([, , cached]) => cached === false));
  assert.deepEqual([...new Set(Object.values(room.labels()))].filter((label) => label.startsWith("rejected")), ["rejected D retracted"]);
  const asked = room.net.requests.slice(before);
  assert.deepEqual(asked, [...new Set(asked)], "a registry was asked twice about the same work");
  assert.ok(asked.some((url) => url.includes("crossref")) && asked.some((url) => url.includes("openalex")));
  assert.notEqual(shown.state, "ready");
});

const only = (part: string, reply: ReturnType<Site>): Site => (url) => (url.includes(part) ? reply : undefined);
const dead = (): never => { throw Object.assign(new Error("no route"), { code: "ENETUNREACH" }); };

test("RELEASE-03 without a usable answer of every registry nobody says that a work is clean", LONG, async (t) => {
  const retracted = { title: "Paper number 0", authors: ["Jane Doe"], year: 2020, doi: "10.1000/p0", openalex: { retracted: true } };
  for (const { name, site, world, code, resolve } of [
    { name: "one registry is down", site: only("openalex", { status: 503, type: "text/html", body: "<html>busy</html>" }), code: "retraction_unchecked", resolve: "acknowledge" },
    { name: "the registry with the notices is down", site: only("crossref", { status: 503, type: "text/html", body: "<html>busy</html>" }), code: "retraction_unchecked", resolve: "acknowledge" },
    { name: "an empty body with status 200", site: only("crossref", { body: "" }), code: "retraction_unchecked", resolve: "acknowledge" },
    { name: "a page in the place of an answer", site: only("crossref", { type: "text/html", body: "<html>Please log in</html>" }), code: "retraction_unchecked", resolve: "acknowledge" },
    { name: "half an answer", site: only("crossref", { body: '{"status":"ok","message":{"items":[' }), code: "retraction_unchecked", resolve: "acknowledge" },
    { name: "offline", site: dead, code: "retraction_unchecked", resolve: "acknowledge" },
    { name: "two registries disagree", world: new FakeRegistries(retracted), code: "check_inconclusive", resolve: "decide" },
  ] as { name: string; site?: Site; world?: FakeRegistries; code: string; resolve: string }[]) await t.test(name, LONG, async () => {
    const room = await open(newDocument(), { ...(site && { site }), ...(world && { world }) });
    const shown = await room.gate();
    assert.equal(found(room).verdict, "inconclusive");
    assert.equal(shown.state, "blocked");
    const open_ = shown.obligations.filter(({ source }) => source === PAPER);
    assert.deepEqual(open_.map((one) => [one.code, one.check, one.resolve, one.reason === found(room).reason]), [[code, "D-RETRACT", resolve, true]]);
    // Which registry has not answered stands in the check that the obligation is about.
    if (name === "one registry is down") assert.deepEqual(found(room).asked.filter(([, outcome]) => outcome === "undetermined").map(([registry]) => registry), ["openalex"]);
  });
});

test("RELEASE-03 a person can accept that a registry is silent, and only as long as it says nothing", LONG, async () => {
  const world = papers();
  let isDown = true;
  const room = await open(newDocument(), { world, site: (url) => (isDown && url.includes("openalex") ? { status: 503, type: "text/html", body: "<html>busy</html>" } : undefined) });
  const shown = await room.ready();
  assert.deepEqual(shown.statement.acknowledged.map(({ obligation }) => [obligation.code, obligation.source]), [["retraction_unchecked", PAPER]]);
  const asked = room.net.requests.length;
  // What is accepted is not asked again, and after a day the word of the person is about an answer that is too old.
  assert.equal((await room.gate()).state, "ready");
  assert.equal(room.net.requests.length, asked);
  isDown = false;
  world.works[0]!.notices = ["retraction"];
  room.seams.clock.advance(DAY + 1_000);
  await room.gate();
  assert.equal(found(room).verdict, "fail");
});

test("RELEASE-03 a name that the work got after the last gate is asked about, however fresh the answers about the others are", LONG, async () => {
  const world = papers();
  const room = await open(newDocument(), { world });
  await room.ready();
  const { type, actor, data } = room.events("source.registered").find((event) => event.data.source === PAPER)!;
  world.works.push({ title: world.works[0]!.title, authors: world.works[0]!.authors, year: 2019, arxiv: "1901.00001", withdrawn: true });
  await room.record(ofProject({ type, actor, data: { ...data, aliases: [...data.aliases, "arxiv:1901.00001"] } }));
  const shown = await room.gate();
  assert.deepEqual([found(room).verdict, found(room).flags], ["pass", ["other_version_retracted"]]);
  assert.deepEqual([shown.state, [...new Set(shown.obligations.map(({ code, flag }) => `${code} ${flag}`))]], ["blocked", ["flag_unresolved other_version_retracted"]]);
});
