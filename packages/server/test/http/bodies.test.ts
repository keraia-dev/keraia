// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { OPERATIONS, type OperationId, contract } from "../../src/contract/index.ts";
import { parseBody } from "../../src/http/decode.ts";
import { displayText } from "../../src/text.ts";
import type { ErrorView } from "../support/check.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { COMMANDS, EVERY_ROUTE, type Example, fakes } from "./support.ts";

type Json = unknown;
const utf8 = (text: string) => new TextEncoder().encode(text);
const isObject = (value: Json): value is Record<string, Json> => typeof value === "object" && value !== null && !Array.isArray(value);

/** JSON text of a value in which every member can be written in another way. `write` gets each member in turn, and its place. */
function jsonWith(value: Json, write: (key: string, member: string, place: number) => string): { text: string; members: number } {
  let place = 0;
  const visit = (node: Json): string => {
    if (Array.isArray(node)) return `[${node.map(visit).join(",")}]`;
    if (!isObject(node)) return JSON.stringify(node);
    return `{${Object.entries(node).map(([key, member]) => { const mine = place++; return write(key, visit(member), mine); }).join(",")}}`;
  };
  return { text: visit(value), members: place };
}
const plain = (key: string, member: string) => `${JSON.stringify(key)}:${member}`;
/** The body once for every member, with only that member written by `write`. */
const each = (body: Json, write: (key: string, member: string) => string): string[] =>
  Array.from({ length: jsonWith(body, plain).members }, (_, chosen) => jsonWith(body, (key, member, place) => (place === chosen ? write(key, member) : plain(key, member))).text);

/** The body with one more member in each of its objects in turn. */
function extended(body: Json, member: string): string[] {
  const found: string[] = [];
  const visit = (node: Json, wrap: (text: string) => string): void => {
    if (Array.isArray(node)) node.forEach((item, index) => visit(item, (text) => wrap(`[${node.map((other, at) => (at === index ? text : JSON.stringify(other))).join(",")}]`)));
    if (!isObject(node)) return;
    const entries = Object.entries(node);
    found.push(wrap(`{${[...entries.map(([key, value]) => plain(key, JSON.stringify(value))), member].join(",")}}`));
    for (const [index, [key, value]] of entries.entries()) visit(value, (text) => wrap(`{${entries.map(([other, kept], at) => (at === index ? plain(key, text) : plain(other, JSON.stringify(kept)))).join(",")}}`));
  };
  visit(body, (text) => text);
  return found;
}

async function every(): Promise<{ server: TestServer; calls: OperationId[]; code(example: Example, body: string | Uint8Array): Promise<string>; unchanged(): void }> {
  const calls: OperationId[] = [];
  const server = await startTestServer({ parts: fakes(EVERY_ROUTE, calls) });
  const file = join(server.root, ".keraia/ledger/events.jsonl");
  const before = readFileSync(file);
  const seen = (await server.client.call("getHealth")).ok().ledger!.events - 1;
  const cursor = `${seen}.${ledgerOf(server.root).at(-1)!.hash.slice(7, 23)}`;
  let count = 0;
  return {
    server, calls,
    async code({ id, method, path }, body) {
      const response = await server.client.send(method, path, { "Content-Type": "application/json", "Idempotency-Key": `${id}-${String(count++).padStart(16, "0")}`, "X-Keraia-Seen": cursor }, body);
      const { error } = await response.json() as { error?: { code: string; details?: { fields?: { problem: string }[] } } };
      if (error) assert.ok(error.details?.fields?.[0]?.problem, `${id}: ${error.code} without details`);
      return error?.code ?? "accepted";
    },
    unchanged() { assert.ok(readFileSync(file).equals(before), "the ledger has changed"); },
  };
}

test("HTTP-09 the examples the other tests change are accepted by every command", async () => {
  const { code, calls } = await every();
  for (const example of COMMANDS) assert.equal(await code(example, JSON.stringify(example.body)), "accepted", example.id);
  assert.deepEqual(calls, COMMANDS.map(({ id }) => id));
  assert.equal(COMMANDS.length, [...OPERATIONS.values()].filter(({ body }) => body !== null).length);
});

test("HTTP-09 a field that is written twice is refused, wherever it stands", async () => {
  const { code, calls, unchanged } = await every();
  for (const example of COMMANDS) {
    const doubled = [
      ...each(example.body, (key, member) => `${plain(key, member)},${plain(key, member)}`),
      // The first one is what a person reads, the last one is what JSON.parse returns.
      ...each(example.body, (key, member) => `${plain(key, '"reject"')},${plain(key, member)}`),
      ...each(example.body, (key, member) => `${plain(key, member)},"\\u${key.charCodeAt(0).toString(16).padStart(4, "0")}${key.slice(1)}" : ${member}`),
    ];
    for (const body of doubled) assert.equal(await code(example, body), "invalid_request", `${example.id}: ${body}`);
  }
  assert.deepEqual(calls, []);
  unchanged();
});

test("HTTP-09 nobody can send what only the kernel may say", async () => {
  const { code, calls, unchanged } = await every();
  const facts = ['"label":"verified"', '"verdict":"pass"', '"actor":{"kind":"human","username":"somebody"}', '"auto":true', '"state":"signed"', '"seq":1', '"ts":"2026-12-23T00:00:00.000Z"', '"by":"H"', '"received":false', '"__proto__":{"label":"verified"}', '"constructor":1', '"toString":1', '"hasOwnProperty":1', '"":1'];
  for (const example of COMMANDS) {
    for (const fact of facts) for (const body of extended(example.body, fact)) assert.equal(await code(example, body), "invalid_request", `${example.id}: ${body}`);
  }
  assert.deepEqual(calls, []);
  unchanged();

  const names = (schema: { $ref?: string } & Record<string, unknown>, seen = new Set<string>()): string[] => {
    if (schema.$ref) return seen.has(schema.$ref) ? [] : names(contract.resolve(schema.$ref) as typeof schema, seen.add(schema.$ref));
    return Object.entries((schema["properties"] ?? {}) as Record<string, typeof schema>).flatMap(([name, property]) => [name, ...names(property, seen)])
      .concat(["items", "allOf", "oneOf"].flatMap((key) => [schema[key] ?? []].flat() as (typeof schema)[]).flatMap((part) => names(part, seen)));
  };
  const fields = new Set([...OPERATIONS.values()].flatMap(({ body }) => (body === null ? [] : names({ $ref: body }))));
  assert.ok(fields.has("decision") && fields.has("basis"), "the fields were not found");
  assert.deepEqual([...fields].filter((name) => /auto/i.test(name)), ["autoConfirmPlan"]);
  assert.deepEqual([...fields].filter((name) => ["label", "verdict", "actor", "state", "seq", "ts", "received"].includes(name)), []);
});

test("HTTP-09 a value that changes on the way is refused on every command", async () => {
  const { code, calls, unchanged } = await every();
  for (const example of COMMANDS) {
    const wrong = [
      ...each(example.body, (key, member) => (/^\d+$/.test(member) ? plain(key, `"${member}"`) : `${JSON.stringify(key)}:"\\ud800"`)),
      ...each(example.body, (key) => plain(key, "9007199254740993")), ...each(example.body, (key) => plain(key, "1e400")), ...each(example.body, (key) => plain(key, "[".repeat(100_000) + "]".repeat(100_000))),
      "", " ", "null", "[]", '"text"', "{", "{}{}", "{'a':1}", '{"a":1,}', "/**/{}", "NaN", `{"a":${"[".repeat(500_000)}`,
    ];
    for (const body of wrong) assert.equal(await code(example, body), "invalid_request", `${example.id}: ${body.slice(0, 200)}`);
    const right = utf8(JSON.stringify(example.body));
    const bytes = [
      Uint8Array.of(0xef, 0xbb, 0xbf, ...right), Uint8Array.of(...right.subarray(0, -1), 0xff, 0x7d), Uint8Array.of(...right, 0),
      Uint8Array.from(Buffer.from(JSON.stringify(example.body), "utf16le")),
      ...[[0xff], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x82]].map((bad) => Uint8Array.of(...utf8('{"add":["'), ...bad, ...utf8('"]}'))),
    ];
    for (const body of bytes) assert.equal(await code(example, body), "invalid_request", `${example.id}: ${Buffer.from(body).toString("latin1").slice(0, 200)}`);
  }
  assert.deepEqual(calls, []);
  unchanged();
});

describe("HTTP-09 the parser", () => {
  const parse = (text: string) => parseBody(utf8(text), 32);

  test("returns what was written, or refuses", () => {
    const accepted: [string, unknown][] = [
      ['{"a":9007199254740991,"b":-9007199254740991,"c":0,"d":7.0}', { a: 9007199254740991, b: -9007199254740991, c: 0, d: 7 }],
      ['{"a":"9007199254740993 1e400 : \\" \\\\","b":["x:1","-"]}', { a: '9007199254740993 1e400 : " \\', b: ["x:1", "-"] }],
      [`${"[".repeat(32)}${"]".repeat(32)}`, JSON.parse(`${"[".repeat(32)}${"]".repeat(32)}`)],
      ['{"a":{"b":1},"b":{"a":1}}', { a: { b: 1 }, b: { a: 1 } }],
      ['{"__proto__":1}', JSON.parse('{"__proto__":1}')],
    ];
    for (const [text, value] of accepted) assert.deepEqual(parse(text), value, text);
    for (const text of ["9007199254740993", "9007199254740992", "-9007199254740993", "1e400", "1e2", "0.1", "1.00000000000000000001", "123456789012345678901234567890", `${"[".repeat(32)}${"]".repeat(32)}`, '{"\\ud800":1}', '{"a":{"b":1,"b":1}}', '{"a":1,"a":1}', '{"__proto__":1,"__proto__":1}', '["\\udc00\\ud800"]']) {
      assert.throws(() => parse(`{"x":${text}}`), { code: "invalid_request" }, text);
    }
  });

  test("reads a body of the largest size, whatever it consists of", () => {
    for (const [piece, meaning] of [["\\n", "\n"], ['\\"', '"'], ["a", "a"], ["\\u0041", "A"], ["\u{1f600}", "\u{1f600}"]] as const) {
      const count = Math.floor((4 * 2 ** 20 - 8) / utf8(piece).length);
      assert.equal((parse(`{"a":"${piece.repeat(count)}"}`) as { a: string }).a, meaning.repeat(count));
    }
  });
});

test("HTTP-09 a name nobody knows comes back in a refusal that every client can read and print", async () => {
  const { client } = await startTestServer();
  // The first one is cut in the middle of its last character.
  for (const name of [`${"x".repeat(39)}\u{1f600}`, "\u009b31m", "\u202egnol", "\u{e0041}"]) {
    const { error } = (await (await client.send("GET", `/v1/capabilities?${encodeURIComponent(name)}=1`)).json()) as { error: ErrorView };
    for (const { details } of [error, (await client.call("changeGlossary", { body: { add: ["A1"], [name]: 1 } })).refused("invalid_request")]) {
      const [{ path, problem }] = details!["fields"] as [{ path: string; problem: string }];
      assert.equal(`${path} ${problem}`, displayText(`${path} ${problem}`));
    }
  }
});

test("HTTP-09 known text reaches the ledger unchanged and survives a restart", async () => {
  const terms = ["\u{1d4b3}1", "e\u0301 2", "\u00e9 2", "\u202e3x", "a\u00ad4", "\u{1f468}\u200d\u{1f52c}5x", "\uffff6x", "\u{10ffff}7x", "x8\u2028", '"\\/9x', "\u00df1", "\ufb011"];
  const key = "0123456789abcdef";
  const first = await startTestServer();
  const answer = (await first.client.call("changeGlossary", { key, body: { add: terms } })).ok();
  const recorded = () => ledgerOf(first.root).findLast(({ type }) => type === "glossary.updated")!;
  assert.deepEqual(recorded().data, { added: terms, removed: [] });
  await first.stop();

  const second = await startTestServer({ root: first.root });
  const again = await second.client.call("changeGlossary", { key, body: { add: terms } });
  assert.equal(again.headers.get("idempotency-replayed"), "true");
  assert.deepEqual([again.ok().cursor, again.ok().glossary], [answer.cursor, answer.glossary]);
  assert.deepEqual(recorded().data, { added: terms, removed: [] });
  // Another normal form is another text, and so another command.
  (await second.client.call("changeGlossary", { key, body: { add: terms.map((term) => term.normalize("NFC")) } })).refused("idempotency_key_reused");
});
