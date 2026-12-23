// SPDX-License-Identifier: AGPL-3.0-only

// Where a request begins and ends, and what happens to one that is too large, too slow or never complete.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationId } from "../../src/contract/index.ts";
import { LIMITS } from "../../src/limits.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { ledgerOf } from "../support/project.ts";
import { RawClient } from "../support/raw.ts";
import { startTestServer } from "../support/server.ts";
import { corpus } from "./corpus.ts";
import { fakes, startOnPort } from "./support.ts";
import { exchange, requestText } from "./wire.ts";

const COMMAND = { "Content-Type": "application/json", "Idempotency-Key": "0123456789abcdef" };

test("HTTP-07 every request of the corpus ends as the table says, and no byte is read twice", async () => {
  const calls: OperationId[] = [];
  const { client, root, socket, seams } = await startTestServer({ parts: fakes({}, calls) });
  const seen = (await client.call("changeGlossary", { body: { add: ["Z9"] } })).ok().cursor;
  for (const { what, bytes, answers, closed, decided = 0 } of corpus(seen)) {
    const [events, before] = [ledgerOf(root).length, calls.length];
    const found = await exchange(socket, bytes, answers.length).catch((error: Error) => assert.fail(`${what}: ${error.message}`));
    assert.deepEqual({ answers: found.answers.map(({ status, code }) => (code ? `${status} ${code}` : String(status))), closed: found.closed }, { answers, closed }, what);
    assert.equal(calls.length - before, decided, `${what}: decided`);
    assert.equal(ledgerOf(root).length - events, decided, `${what}: recorded`);
  }
  assert.deepEqual(seams.log.entries, [], "a mistake of a client is no fault of the server");
});

// Bun joins them with a comma, and nothing of ours has a form with one. Whoever takes the first or the last one alone would let two readers disagree.
test("HTTP-07 a header of ours that comes twice is refused, whichever comes first", async () => {
  const calls: OperationId[] = [];
  const server = await startOnPort({ parts: fakes({}, calls) });
  const seen = cursorOf(ledgerOf(server.root).at(-1)!);
  const right: [name: string, value: string, other: string, expected: string][] = [
    ["Authorization", server.good.Authorization, "Bearer x", "token_required"],
    ["X-Keraia-Client", "wire/0", "page/0", "client_header_required"],
    ["Content-Type", "application/json", "text/plain", "unsupported_media_type"],
    ["Idempotency-Key", "0123456789abcdef", "fedcba9876543210", "idempotency_key_invalid"],
    ["X-Keraia-Seen", seen, `0.${"0".repeat(16)}`, "invalid_cursor"],
  ];
  const send = async (headers: readonly (readonly [string, string])[]) => {
    const lines = [["Host", server.good.Host], ...headers, ["Content-Length", "14"]].map(([name, value]) => `${name}: ${value}\r\n`).join("");
    return (await exchange(server.target, `POST /v1/glossary HTTP/1.1\r\n${lines}\r\n{"add":["A1"]}`)).answers;
  };
  const whole = right.map(([name, value]) => [name, value] as const);
  for (const [name, value, other, expected] of right) {
    for (const second of [value, other]) {
      for (const headers of [[...whole, [name, second] as const], [[name, second] as const, ...whole]]) assert.deepEqual((await send(headers)).map(({ code }) => code), [expected], `${name}: ${second}`);
    }
  }
  assert.deepEqual(calls, []);
  assert.deepEqual((await send(whole)).map(({ status }) => status), [200], "the request the others differ from is a good one");
});

test("HTTP-07 a body that ends too early is no command", async () => {
  const { client, root, socket, seams } = await startTestServer();
  const seen = (await client.call("changeGlossary", { body: { add: ["Z9"] } })).ok().cursor;
  const events = ledgerOf(root).length;
  const whole = '{"add":["A1"]}';
  for (const [framing, sent] of [[{ "Content-Length": "15" }, whole], [{ "Transfer-Encoding": "chunked" }, `e\r\n${whole}\r\n`]] as const) {
    for (const leave of ["halfClose", "destroy"] as const) {
      const raw = await RawClient.open(socket);
      raw.send(requestText("POST", "/v1/glossary", { ...COMMAND, "X-Keraia-Seen": seen, ...framing }) + sent);
      // Answered, so the command before it has reached its body.
      (await client.call("getHealth")).ok();
      raw[leave]();
      raw.destroy();
    }
  }
  // The key was never used up: the whole request is a first one.
  const answer = await client.call("changeGlossary", { key: COMMAND["Idempotency-Key"], body: { add: ["A1"] } });
  assert.equal(answer.headers.get("idempotency-replayed"), null);
  assert.equal(ledgerOf(root).length, events + 1);
  assert.deepEqual(seams.log.entries, []);
});

test("HTTP-07 a request that does not wait for the answer to the one before it ends the connection and is not read", async () => {
  const calls: OperationId[] = [];
  const { client, root, socket, seams } = await startTestServer({ parts: fakes({}, calls) });
  const seen = (await client.call("changeGlossary", { body: { add: ["Z9"] } })).ok().cursor;
  const command = (key: string, body: string) => requestText("POST", "/v1/glossary", { ...COMMAND, "Idempotency-Key": key.repeat(16), "X-Keraia-Seen": seen }, body);
  const first = seams.steps.hold("command.validated");
  const both = exchange(socket, command("a", '{"add":["A1"]}') + command("b", '{"remove":["Z9"]}'));
  await first.reached;
  assert.deepEqual(await both, { answers: [], closed: true });
  first.release();
  // Whoever repeats the first one learns that it was carried out: a client that hangs up cancels nothing.
  const again = await client.call("changeGlossary", { key: "a".repeat(16), body: { add: ["A1"] } });
  assert.equal(again.headers.get("idempotency-replayed"), "true");
  assert.deepEqual(ledgerOf(root).filter(({ type }) => type === "glossary.updated").map(({ data }) => data), [{ added: ["Z9"], removed: [] }, { added: ["A1"], removed: [] }]);
});

test("HTTP-14 a request that is too large is refused whole", async () => {
  const { client, root, socket } = await startTestServer();
  const seen = (await client.call("changeGlossary", { body: { add: ["Z9"] } })).ok().cursor;
  const events = ledgerOf(root).length;
  const body = (bytes: number) => `{"add":["${"a".repeat(bytes - 12)}"]}`;
  const limit = LIMITS.published.requestBodyBytes;
  const send = (text: string) => exchange(socket, requestText("POST", "/v1/glossary", { ...COMMAND, "X-Keraia-Seen": seen }, text));
  // Up to the largest body of any operation, and beyond it.
  for (const bytes of [limit + 1, 2 * limit, 4 * limit, 4 * limit + 1]) {
    const { answers: [answer] } = await send(body(bytes));
    assert.deepEqual([answer?.status, answer?.code], [413, "payload_too_large"], String(bytes));
    assert.deepEqual((JSON.parse(answer!.body) as { error: { details: object } }).error.details, { limit });
  }
  const { answers: [above], closed } = await exchange(socket, requestText("POST", "/v1/glossary", { ...COMMAND, "X-Keraia-Seen": seen, "Content-Length": String(LIMITS.refusedBodyBytes + 1) }));
  assert.deepEqual([above?.status, above?.body, closed], [413, "", true], "Bun refuses it");
  assert.equal((await send(body(limit))).answers[0]?.code, "invalid_request", "as large as allowed: the term is what is wrong now");
  assert.equal(ledgerOf(root).length, events);
});

test("HTTP-14 whoever is still sending gets the refusal and not a broken connection", async () => {
  const { root, client, target, good } = await startOnPort();
  const events = ledgerOf(root).length;
  const limit = LIMITS.published.requestBodyBytes;
  const raw = await RawClient.open(client.socket);
  raw.send(requestText("POST", "/v1/glossary", { ...COMMAND, "Content-Length": String(3 * limit) }));
  // More than is allowed has arrived, and the server waits for the rest.
  await raw.sendAll("a".repeat(2 * limit));
  for (let turn = 0; turn < 20; turn++) (await client.call("getHealth")).ok();
  assert.equal(raw.ended, false);
  raw.send("a".repeat(limit));
  assert.match(await raw.readTo("}}"), /^HTTP\/1\.1 413 [\s\S]*"code":"payload_too_large"/);
  raw.send(requestText("GET", "/v1/health"));
  assert.match(await raw.readTo("\r\n\r\n"), /HTTP\/1\.1 200 /, "nothing of the body is taken for a request");

  // Refused before a byte of the body was asked for, and with chunks, whose sum nobody knows before.
  const large = "a".repeat(4 * limit);
  const chunks = `${large.length.toString(16)}\r\n${large}\r\n0\r\n\r\n`;
  const sized = { ...COMMAND, "Content-Length": String(large.length) };
  for (const [headers, content, expected] of [[sized, large, "payload_too_large"], [{ ...COMMAND, "Transfer-Encoding": "chunked" }, chunks, "payload_too_large"], [{ ...sized, "Content-Type": "text/plain" }, large, "unsupported_media_type"]] as const) {
    for (const [where, access] of [[client.socket, {}], [target, good]] as const) {
      for (let time = 0; time < 5; time++) assert.equal((await exchange(where, requestText("POST", "/v1/glossary", { ...access, ...headers }) + content)).answers[0]?.code, expected);
    }
  }
  assert.equal(ledgerOf(root).length, events);
});

test("HTTP-14 a body that is too large and never ends is given up after its time, with the same reason", async () => {
  const { client, socket, seams } = await startTestServer();
  const raw = await RawClient.open(socket);
  raw.send(requestText("POST", "/v1/glossary", { ...COMMAND, "Content-Length": String(LIMITS.refusedBodyBytes) }));
  await raw.sendAll("a".repeat(2 * LIMITS.published.requestBodyBytes));
  for (let turn = 0; turn < 20; turn++) (await client.call("getHealth")).ok();
  assert.equal(raw.ended, false);
  seams.clock.advance(LIMITS.bodyMs);
  assert.match(await raw.readTo("}}"), /^HTTP\/1\.1 413 [\s\S]*connection: close[\s\S]*"code":"payload_too_large"/i);
  await assert.rejects(raw.readTo("more"), /closed the connection/);
});

test("HTTP-14 a body that trickles in is given up after its time, and the connection ends", async () => {
  const { client, root, socket, seams } = await startTestServer({ limits: { bodyMs: 20_000 } });
  const events = ledgerOf(root).length;
  const raw = await RawClient.open(socket);
  raw.send(requestText("POST", "/v1/glossary", { ...COMMAND, "Content-Length": "1000" }));
  (await client.call("getHealth")).ok();
  for (let second = 0; second < 19; second++) {
    raw.send(" ");
    seams.clock.advance(1_000);
    (await client.call("getHealth")).ok();
  }
  assert.equal(raw.ended, false);
  seams.clock.advance(1_000);
  const answer = await raw.readTo("}}");
  assert.match(answer, /^HTTP\/1\.1 400 [\s\S]*connection: close[\s\S]*"code":"invalid_request"[\s\S]*did not arrive in time/i);
  await assert.rejects(raw.readTo("more"), /closed the connection/);
  assert.equal(ledgerOf(root).length, events);
});

test("a stop does not wait for a body that may never end", async () => {
  const { socket, stop, client, root } = await startTestServer();
  const events = ledgerOf(root).length;
  const raw = await RawClient.open(socket);
  raw.send(requestText("POST", "/v1/glossary", { ...COMMAND, "Content-Length": "1000" }));
  (await client.call("getHealth")).ok();
  // The clock stands still: neither the time for the body nor the one for the stop can end this.
  const stopped = stop();
  assert.match(await raw.readTo("}}"), /^HTTP\/1\.1 503 [\s\S]*"code":"stopping"[\s\S]*"applied":"not_by_this_attempt"/);
  await stopped;
  assert.equal(ledgerOf(root).length, events);
});
