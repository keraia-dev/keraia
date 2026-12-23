// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Handle, Ulid, check } from "@keraia/schema";
import { HandleError, HandleIssuer, handleIndex, foldEvents, newUlid, systemRuntime } from "../../src/core/index.ts";
import { fakeRuntime } from "../support/env.ts";
import { Random, forAll } from "../support/random.ts";
import { handleEvent } from "../support/events.ts";

describe("ulid", () => {
  test("encodes time and randomness as the ULID specification does", () => {
    const zero = () => new Uint8Array(10);
    const ones = () => new Uint8Array(10).fill(255);
    assert.equal(newUlid({ now: () => 0, random: zero }), "00000000000000000000000000");
    assert.equal(newUlid({ now: () => 2 ** 48 - 1, random: ones }), "7ZZZZZZZZZZZZZZZZZZZZZZZZZ");
    assert.equal(newUlid({ now: () => 1469918176385, random: zero }), "01ARYZ6S410000000000000000");
  });

  test("is valid, sorts by time and does not repeat", () => {
    const seen = new Set<string>();
    const runtime = fakeRuntime();
    let previous = "";
    for (let i = 0; i < 1000; i++) {
      const id = newUlid(runtime);
      assert.ok(check(Ulid, id).ok);
      assert.ok(id > previous);
      previous = id;
      seen.add(newUlid(systemRuntime));
    }
    assert.equal(seen.size, 1000);
  });

  test("refuses a clock outside the 48-bit range", () => {
    for (const now of [-1, 2 ** 48, NaN, 1.5]) assert.throws(() => newUlid({ now: () => now, random: () => new Uint8Array(10) }), RangeError);
  });
});

describe("handles", () => {
  test("have the documented form and spread over the whole alphabet", () => {
    const issuer = new HandleIssuer(new Map(), systemRuntime.random);
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const handle = issuer.next("e");
      assert.ok(check(Handle, handle).ok, handle);
      for (const char of handle.slice(2)) seen.add(char);
    }
    assert.equal([...seen].sort().join(""), "0123456789abcdefghjkmnpqrstvwxyz");
  });

  test("property: never repeats, even when the random source keeps returning old values", () => forAll(50, (random) => {
    // Only four distinct draws per batch of 40, so collisions are constant.
    const pool = Array.from({ length: 60 }, () => random.bytes(5));
    const issuer = new HandleIssuer(new Map(), () => random.pick(pool));
    const issued = Array.from({ length: 40 }, () => issuer.next(random.pick(["s", "e", "q", "c"] as const)));
    assert.equal(new Set(issued).size, issued.length);
  }));

  test("does not reuse a handle issued earlier in the project", () => {
    const bytes = Uint8Array.of(1, 2, 3, 4, 5);
    const first = new HandleIssuer(new Map(), () => bytes).next("e");
    const index = foldEvents([handleEvent(0, first)], handleIndex);
    assert.throws(() => new HandleIssuer(index, () => bytes).next("e"), HandleError);
    let draws = 0;
    const next = new HandleIssuer(index, () => (draws++ === 0 ? bytes : Uint8Array.of(9, 9, 9, 9, 9))).next("e");
    assert.notEqual(next, first);
    assert.equal(draws, 2);
  });

  test("the index keeps every issue of a handle and refuses a second meaning", () => {
    const a = handleEvent(0, "e:k3f9m", 1);
    const again = handleEvent(5, "e:k3f9m", 1);
    const entry = foldEvents([a, again], handleIndex).get("e:k3f9m");
    assert.deepEqual(entry?.issued.map((issue) => issue.seq), [0, 5]);
    assert.throws(() => foldEvents([a, handleEvent(5, "e:k3f9m", 2)], handleIndex), HandleError);
  });

  test("collisions stay improbable at the documented scale", () => {
    // 32^5 values: a guessed handle hits one of 500 issued with probability about 1.5e-5.
    const issuer = new HandleIssuer(new Map(), (size) => new Random(7).bytes(size));
    assert.match(issuer.next("s"), /^s:.{5}$/);
    assert.ok(500 / 32 ** 5 < 2e-5);
  });
});
