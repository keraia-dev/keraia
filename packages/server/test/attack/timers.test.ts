// SPDX-License-Identifier: AGPL-3.0-only

// The machine sleeps, or the loop is blocked, until a deadline is over, and the result came before that. Whoever wakes
// up first is the timer. LIFE-04.test.ts has the deadline of the stop.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import type { OperationId } from "../../src/contract/index.ts";
import { type Routes, cursorOf } from "../../src/ports/index.ts";
import { eventsOf } from "../commands/support.ts";
import { fakes } from "../http/support.ts";
import { RawClient } from "../support/raw.ts";
import { type TestServer, startTestServer } from "../support/server.ts";

const HOUR = 3_600_000;
const wakeUp = ({ seams: { clock } }: TestServer) => {
  clock.stall(HOUR);
  clock.advance(0);
};

describe("LIFE-04 deadlines of requests look first whether the result is there", () => {
  test("LIFE-04 an answer that was ready is sent, and one that was not is refused", async () => {
    const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
    const calls: OperationId[] = [];
    let asked = 0;
    const listDocuments = { answer: async () => { await answers[asked++]!.promise; return {}; } };
    const server = await startTestServer({ parts: fakes({ listDocuments } as unknown as Routes, calls) });
    const ask = async (count: number) => {
      const answer = server.client.send("GET", "/v1/documents");
      while (calls.length < count) await server.seams.clock.turn();
      return { status: answer.then(({ status }) => status) };
    };
    const ready = await ask(1);
    answers[0].resolve();
    wakeUp(server);
    assert.equal(await ready.status, 200);
    const late = await ask(2);
    wakeUp(server);
    assert.equal(await late.status, 503);
  });

  test("LIFE-04 a command whose body was there is carried out", async () => {
    const server = await startTestServer();
    const raw = await RawClient.open(server.socket);
    const [key, body] = [randomUUID(), JSON.stringify({ add: ["GPT-4"] })];
    raw.send([
      "POST /v1/glossary HTTP/1.1", "Host: localhost", "X-Keraia-Client: keraia-test/0", "Content-Type: application/json", `Idempotency-Key: ${key}`,
      `X-Keraia-Seen: ${cursorOf(server.records.history.head)}`, `Content-Length: ${body.length}`, "", body.slice(0, 5),
    ].join("\r\n"));
    // Answered after the head of the command was read, because both came over the same loop.
    for (let requests = 0; requests < 3; requests++) (await server.client.call("getHealth")).ok();
    raw.send(body.slice(5));
    wakeUp(server);
    assert.match(await raw.readTo("\r\n"), /^HTTP\/1\.1 200 /);
    assert.equal(eventsOf(server.root, key).length, 1);
  });

  test("LIFE-04 a repetition gets the answer of the first request if that has ended", async () => {
    const server = await startTestServer();
    const { client, seams } = server;
    const answering = seams.steps.hold("respond.before");
    const attached = Promise.withResolvers<void>();
    seams.steps.at("command.attached", attached.resolve);
    const request = { key: randomUUID(), body: { add: ["GPT-4"] } };
    const first = client.call("changeGlossary", request);
    await answering.reached;
    const second = client.call("changeGlossary", request);
    await attached.promise;
    answering.release();
    wakeUp(server);
    assert.equal((await second).ok().cursor, (await first).ok().cursor);
    assert.equal((await second).headers.get("idempotency-replayed"), "true");
  });
});
