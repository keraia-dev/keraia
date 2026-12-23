// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { JcsError, hashJson, jcs, sha256 } from "../../src/core/index.ts";
import { forAll } from "../support/random.ts";

describe("jcs", () => {
  test("sorts keys by UTF-16 code units (RFC 8785, 3.2.3)", () => {
    const input = { "\u20ac": "Euro Sign", "\r": "Carriage Return", "\ufb33": "Hebrew Letter Dalet With Dagesh", "1": "One", "\ud83d\ude00": "Emoji: Grinning Face", "\u0080": "Control", "\u00f6": "Latin Small Letter O With Diaeresis" };
    assert.deepEqual(Object.values(JSON.parse(jcs(input)) as object).sort(), Object.values(input).sort());
    assert.equal(jcs(input), '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}');
  });

  test("escapes strings as RFC 8785, 3.2.2.2 requires", () => {
    assert.equal(jcs("\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"/"), '"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"');
    assert.equal(jcs("\b\t\n\f\r\u007f\u2028"), '"\\b\\t\\n\\f\\r\u007f\u2028"');
  });

  test("literals, nesting and minus zero", () => {
    assert.equal(jcs({ b: [1, -2, true, false, null, {}, []], a: -0 }), '{"a":0,"b":[1,-2,true,false,null,{},[]]}');
  });

  test("refuses everything that has no single exact form", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    const sparse = [1, , 3]; // eslint-disable-line no-sparse-arrays
    const bad: unknown[] = [
      0.5, 1e21, 2 ** 53, -(2 ** 53), NaN, Infinity, 10n, undefined, Symbol("x"), () => 1,
      "\ud800", "a\udc00b", { "\ud800": 1 }, { a: undefined }, [undefined], sparse,
      new Date(0), new Map(), new Uint8Array(2), new (class Point { x = 1; })(), Object.create({ inherited: 1 }), cyclic,
      { toJSON: () => 1 },
    ];
    for (const value of bad) assert.throws(() => jcs(value), JcsError);
    assert.throws(() => jcs({ a: { b: [0, 1.5] } }), /\/a\/b\/1/);
  });

  test("an array with a named property is refused, not written without it", () => {
    assert.throws(() => jcs(Object.assign([1, 2], { note: "lost" })), /extra properties/);
  });

  test("a property JSON would not show cannot slip past the hash", () => {
    assert.throws(() => jcs({ [Symbol("hidden")]: 1 }), JcsError);
    assert.throws(() => jcs(Object.defineProperty({}, "hidden", { value: 1, enumerable: false })), JcsError);
  });

  test("property: parse(jcs(x)) equals x, and jcs is a fixed point", () => forAll(2000, (random) => {
    const value = random.json(4);
    const text = jcs(value);
    const parsed: unknown = JSON.parse(text);
    assert.deepEqual(parsed, value);
    assert.equal(jcs(parsed), text);
  }));

  test("property: key order of the input does not matter", () => forAll(300, (random) => {
    const entries = Array.from({ length: 8 }, () => [random.string(3), random.int(0, 9)] as const);
    const unique = [...new Map(entries)];
    assert.equal(jcs(Object.fromEntries(unique)), jcs(Object.fromEntries(unique.toReversed())));
  }));
});

test("sha256 of the genesis string and of a JSON value", () => {
  assert.equal(sha256(""), "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256(new TextEncoder().encode("é")), sha256("é"));
  assert.equal(hashJson({ b: 1, a: 2 }), sha256('{"a":2,"b":1}'));
});
