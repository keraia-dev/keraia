// SPDX-License-Identifier: AGPL-3.0-only

// Histories that no kernel writes, with every hash in order. Nobody can list them all, so chance looks for the ones that
// a rule did not think of. Whatever comes out has to be a verdict: a verifier that trips over a bundle says nothing.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type BundleProfile, type LedgerEvent, VerifyReport, assertEvent, check } from "@keraia/schema";
import { Random } from "../../../kernel/test/support/random.ts";
import { baseOf, codes } from "./support/damage.ts";
import { Forgery, type Item, isStub } from "./support/forge.ts";

type Values = Record<string, unknown>;
/** All places in a payload, with the object they are in. */
function* placesIn(value: unknown): Generator<[Values, string]> {
  if (typeof value !== "object" || value === null) return;
  for (const [key, inner] of Object.entries(value)) { yield [value as Values, key]; yield* placesIn(inner); }
}
const kindOf = (value: unknown): string => (Array.isArray(value) ? "list" : typeof value !== "string" ? typeof value : /^sha256:/.test(value) ? "hash" : /^[0-9A-HJKMNP-TV-Z]{26}$/.test(value) ? "id" : /^\w:[0-9a-z]{5}$/.test(value) ? "handle" : /^[a-z]+:/.test(value) ? "name" : "text");

/** One change that the schema allows. */
function change(random: Random, f: Forgery): string {
  for (let tries = 0; tries < 50; tries++) {
    const before = structuredClone(f.items);
    const what = tryOne(random, f);
    if (f.items.every((item) => isStub(item) || isEvent(item))) return what;
    f.items = before;
  }
  return "nothing";
}
const isEvent = (event: LedgerEvent): boolean => { try { assertEvent(event); return true; } catch { return false; } };

function tryOne(random: Random, f: Forgery): string {
  const events = f.items.filter((item): item is LedgerEvent => !isStub(item));
  const event = random.pick(events.slice(1));
  const at = f.items.indexOf(event);
  const others = events.filter((one) => one !== event && one.type === event.type);
  switch (random.int(0, 5)) {
    case 0: f.items.splice(at, 1); return `without ${event.type} ${event.seq}`;
    case 1: f.items.splice(random.int(1, f.items.length), 0, structuredClone(event) as Item); return `${event.type} ${event.seq} twice`;
    case 2: { f.items.splice(at, 1); const to = random.int(1, f.items.length); f.items.splice(to, 0, event); return `${event.type} ${event.seq} at ${to}`; }
    case 3: {
      if (others.length === 0) return "nothing";
      const { data, seq } = random.pick(others);
      event.data = structuredClone(data);
      return `${event.type} ${event.seq} with the data of ${seq}`;
    }
    case 4: {
      const places = [...placesIn(event.data)];
      if (places.length === 0) return "nothing";
      const [object, key] = random.pick(places);
      const kind = kindOf(object[key]);
      const values = events.flatMap(({ data }) => [...placesIn(data)].map(([one, name]) => one[name])).filter((value) => kindOf(value) === kind);
      object[key] = structuredClone(random.pick(values));
      return `${event.type} ${event.seq} with another ${key}`;
    }
    default: {
      const [object, key] = random.pick([...placesIn(event.data)]);
      if (Array.isArray(object)) object.splice(Number(key), 1); else delete object[key];
      return `${event.type} ${event.seq} without ${key}`;
    }
  }
}

describe("a history that makes no sense", () => {
  const [only, many] = [process.env["KERAIA_SEED"], Number(process.env["KERAIA_CASES"] ?? 60)];
  for (const profile of ["draft", "release", "check-bib"] as BundleProfile[]) test(`gets a verdict and no excuse, as a ${profile}`, { timeout: 600_000 }, async () => {
    let deep = 0;
    for (let seed = only ? Number(only) : 1; seed <= (only ? Number(only) : many); seed++) {
      const random = new Random(seed);
      const f = new Forgery(await baseOf(profile));
      const what = Array.from({ length: random.int(1, 2) }, () => change(random, f)).join(", ");
      // Only the counts are put right, if that is possible at all: with wrong ones nobody looks any further.
      try { f.history({ keep: ({ type }) => type !== "session.ended" }); } catch { f.chain(); }
      const answer = await f.verify();
      assert.notEqual(answer.exit, 3, `seed ${seed}, ${what}: ${answer.exit === 3 ? answer.error.detail : ""}`);
      assert.ok(check(VerifyReport, answer).ok, `seed ${seed}, ${what}: ${codes(answer).join()}`);
      if (answer.exit !== 3 && answer.steps.find(({ step }) => step === "derived")!.outcome !== "not_checked") deep++;
    }
    // Most of them have to get past the schema, or this looks only at the door.
    assert.ok(only || deep > many / 2, `${deep} of ${many}`);
    if (process.env["KERAIA_CASES"]) console.log(profile, deep, "of", many);
  });
});
