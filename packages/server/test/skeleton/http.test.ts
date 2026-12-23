// SPDX-License-Identifier: AGPL-3.0-only

// The one path of every request. The hostile variants are the cases of HTTP.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ErrorView } from "../support/check.ts";
import { checkAnswer } from "../support/check.ts";
import { OPERATIONS } from "../../src/contract/index.ts";
import { parseBody } from "../../src/http/decode.ts";
import { match } from "../../src/http/router.ts";
import { ledgerOf } from "../support/project.ts";
import { startTestServer } from "../support/server.ts";

const KEY = "0123456789abcdef";

test("each check of a request answers with its code, and the first one that fails wins", async () => {
  const { client, root } = await startTestServer();
  const cursor = (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok().cursor;
  const events = ledgerOf(root).length;
  const command = { "Content-Type": "application/json", "Idempotency-Key": KEY, "X-Keraia-Seen": cursor };
  const cases: [code: string, method: string, path: string, headers: Record<string, string | null>, body?: string][] = [
    ["bad_host", "GET", "/v1/nothing", { Host: "example.org", Origin: "http://example.org" }],
    ["origin_refused", "GET", "/v1/nothing", { Origin: "http://localhost" }],
    ["origin_refused", "POST", "/v1/glossary", { ...command, "Sec-Fetch-Site": "cross-site" }, "{}"],
    ["not_found", "GET", "/v1/nothing", { "X-Keraia-Client": null }],
    ["not_found", "GET", "/v1/health/", {}],
    ["method_not_allowed", "DELETE", "/v1/glossary", {}],
    ["client_header_required", "GET", "/v1/health", { "X-Keraia-Client": null }],
    ["client_header_required", "GET", "/v1/health", { "X-Keraia-Client": "no version" }],
    ["invalid_request", "GET", "/v1/health?verbose=1", {}],
    ["invalid_request", "GET", "/v1/sessions?limit=501", {}],
    ["invalid_request", "GET", "/v1/sessions?limit=10&limit=20", {}],
    ["not_found", "GET", "/v1/sessions/not-an-id", {}],
    ["invalid_cursor", "GET", "/v1/events", {}],
    ["invalid_cursor", "GET", "/v1/events?after=3", {}],
    ["history_diverged", "GET", `/v1/events?after=3.${"0".repeat(16)}`, {}],
    ["unsupported_media_type", "POST", "/v1/glossary", { ...command, "Content-Type": "text/plain" }, "{}"],
    ["invalid_request", "POST", "/v1/glossary", command, "{"],
    ["invalid_request", "POST", "/v1/glossary", command, '{"add":["A1"],"add":["B2"]}'],
    ["idempotency_key_invalid", "POST", "/v1/glossary", { ...command, "Idempotency-Key": null }, '{"unknown":1}'],
    ["invalid_cursor", "POST", "/v1/glossary", { ...command, "X-Keraia-Seen": null }, '{"unknown":1}'],
    ["history_diverged", "POST", "/v1/glossary", { ...command, "X-Keraia-Seen": `9.${"0".repeat(16)}` }, '{"unknown":1}'],
    ["invalid_request", "POST", "/v1/glossary", command, '{"unknown":1}'],
    ["invalid_request", "POST", "/v1/glossary", command, '{"add":["42"]}'],
    ["payload_too_large", "POST", "/v1/glossary", command, `{"add":["${"a".repeat(2 ** 20)}"]}`],
  ];
  for (const [code, method, path, headers, body] of cases) {
    const response = await client.send(method, path, headers, body);
    const text = await response.text();
    assert.notEqual(text, "", `${response.status} without a body: ${method} ${path} ${JSON.stringify(headers)}`);
    const answer = JSON.parse(text) as { error: ErrorView };
    const matched = match(method, path.split("?")[0]!);
    checkAnswer(matched && "operation" in matched ? matched.operation : undefined, method, response.status, response.headers, answer);
    assert.equal(answer.error?.code, code, `${method} ${path} ${JSON.stringify(headers)}`);
  }
  assert.equal(ledgerOf(root).length, events, "a refused request wrote an event");
});

test("no refusal says `no` about a key that is recorded", async () => {
  const { client } = await startTestServer();
  (await client.call("changeGlossary", { key: KEY, body: { add: ["GPT-4"] } })).ok();
  const broken: [path: string, headers: Record<string, string>, body: string][] = [
    ["/v1/glossary", { "Content-Type": "application/json" }, "{"],
    ["/v1/glossary", { "Content-Type": "text/plain" }, "{}"],
    ["/v1/glossary", { "Content-Type": "application/json" }, '{"add":["GPT-5"]}'],
    ["/v1/sessions", { "Content-Type": "application/json" }, "{}"],
    ["/v1/sessions/not-an-id/abort", { "Content-Type": "application/json" }, "{}"],
  ];
  for (const [path, headers, body] of broken) {
    const response = await client.send("POST", path, { ...headers, "Idempotency-Key": KEY }, body);
    const { error } = (await response.json()) as { error: ErrorView };
    assert.deepEqual([response.status, error.code, error.applied], [422, "idempotency_key_reused", "not_by_this_attempt"], `${path} ${body}`);
  }
});

test("an exception shows neither its text nor its place", async () => {
  const { client, seams } = await startTestServer();
  seams.steps.at("commit.enter", () => { throw new Error("the key is hunter2"); });
  const { message } = (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).refused("internal");
  assert.doesNotMatch(message, /hunter2|\.ts/);
  const [entry] = seams.log.entries;
  assert.equal(entry?.code, "request_failed");
  assert.doesNotMatch(JSON.stringify(entry), /hunter2/);
  assert.match(String(entry?.facts["at"]), /server\/src\/writer\/writer\.ts:\d+/);
});

test("reserved operations have places of their own when all others are taken", async () => {
  const { client, seams } = await startTestServer({ limits: { requests: 1 } });
  const hold = seams.steps.hold("command.validated");
  const command = client.call("changeGlossary", { body: { add: ["GPT-4"] } });
  await hold.reached;
  (await client.call("getHealth")).ok();
  (await client.call("getCapabilities")).refused("overloaded");
  hold.release();
  (await command).ok();
  (await client.call("getCapabilities")).ok();
});

describe("the router", () => {
  test("knows every path of the contract and compares the raw text", () => {
    for (const { id, method, path } of OPERATIONS.values()) {
      const matched = match(method, path.replace(/\{\w+\}/g, "x"));
      assert.ok(matched && "operation" in matched && matched.operation.id === id, id);
    }
    for (const path of ["/V1/health", "//v1/health", "/v1/%68ealth", "/v1/health/", "/v1", "/", ""]) assert.equal(match("GET", path), undefined, path);
    assert.deepEqual(match("TRACE", "/v1/health"), { allow: "GET" });
  });
});

test("a body has one meaning or none", () => {
  const parse = (text: string | Uint8Array) => parseBody(typeof text === "string" ? new TextEncoder().encode(text) : text, 4);
  assert.deepEqual(parse('{"a": {"a": ["\\"b\\": 1", 2]}, "c\\"": null}'), { a: { a: ['"b": 1', 2] }, 'c"': null });
  const refused: (string | Uint8Array)[] = ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '\ufeff{}', '{"a":"\\ud800"}', '{"\\ud800":1}', "[[[[[1]]]]]", `${"[".repeat(100_000)}`, "", new Uint8Array([0x22, 0xff, 0x22])];
  for (const text of refused) assert.throws(() => parse(text), { code: "invalid_request" }, String(text).slice(0, 40));
});
