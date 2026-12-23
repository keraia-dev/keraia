// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type Socket, connect } from "node:net";
import { describe, test } from "node:test";
import { createLife } from "../../src/life/index.ts";
import { openFilesLimit, streamsWithin } from "../../src/life/descriptors.ts";
import { LIMITS } from "../../src/limits.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { RawClient } from "../support/raw.ts";
import { startTestServer } from "../support/server.ts";
import { PATIENT, eventually, typesOf } from "./support.ts";

const add = { body: { add: ["GPT-4"] } };
const connected = (path: string): Promise<Socket> => new Promise((resolve) => {
  const socket = connect(path);
  // At the limit some are refused, and some are accepted by the system and never by the server.
  socket.once("error", () => resolve(socket));
  socket.once("connect", () => resolve(socket));
});

/** The bytes of a request. */
function request(line: string, root: string, content?: object): string {
  const body = content ? JSON.stringify(content) : "";
  const command = content ? ["Content-Type: application/json", `Idempotency-Key: ${randomUUID()}`, `X-Keraia-Seen: ${cursorOf(ledgerOf(root).at(-1)!)}`, `Content-Length: ${body.length}`] : [];
  return [`${line} HTTP/1.1`, "Host: localhost", "X-Keraia-Client: raw/0", ...command, "", body].join("\r\n");
}

describe("LIFE-09 no file descriptors left, too many streams", () => {
  test("LIFE-09 one stream too many is refused, the others go on, and a place that is free counts again", PATIENT, async () => {
    const { client } = await startTestServer({ limits: { published: { ...LIMITS.published, streams: 2 } } });
    const streams = [await client.stream(), await client.stream()];
    for (const stream of streams) await stream.until("status");
    const refused = await client.send("GET", "/v1/events?after=start");
    assert.deepEqual([refused.status, ((await refused.json()) as { error: { code: string } }).error.code], [429, "too_many_streams"]);
    (await client.call("changeGlossary", add)).ok();
    for (const stream of streams) assert.equal((await stream.until("ledger")).data.type, "glossary.updated");
    streams[0]!.close();
    await eventually("a place is free", async () => {
      const response = await client.send("GET", "/v1/events?after=start");
      await response.body?.cancel();
      return response.status === 200;
    });
  });

  test("LIFE-09 a low limit of open files lowers the limit of streams, never to nothing", () => {
    assert.ok(openFilesLimit() > 0);
    assert.deepEqual([Infinity, 1_024, 288, 287, 128].map((files) => streamsWithin(files, 32)), [32, 32, 32, 31, 1]);
  });

  test("LIFE-09 when the system cannot tell the memory of the process, the last number stands and the server goes on", async () => {
    let memory: (() => number) = () => 2 ** 31;
    const { seams, client } = await startTestServer({ parts: { createLife: (deps) => createLife({ ...deps, memory: () => memory() }) } });
    const isBusy = async () => (await client.call("getHealth")).ok().status.warnings.some(({ code }) => code === "server_busy");
    seams.clock.advance(1_000);
    assert.equal(await isBusy(), true, "2 GiB are too much");
    // What Bun does on Linux without a free descriptor. In a timer nobody would catch it, and it would end the process.
    memory = () => { throw new Error("Failed to get memory usage"); };
    for (let second = 0; second < 60; second++) seams.clock.advance(1_000);
    assert.equal(await isBusy(), true);
    memory = () => 0;
    for (let second = 0; second < 60; second++) seams.clock.advance(1_000);
    assert.equal(await isBusy(), false, "it was asked again");
  });

  test("LIFE-09 clients that take every descriptor do not keep the server from recording, and service comes back", PATIENT, async () => {
    const root = newProject();
    // Bun raises the soft limit by itself, so the hard one is lowered.
    const server = await startProcess(root, undefined, (command) => ["/bin/sh", "-c", 'ulimit -n 128 && exec "$@"', "sh", ...command]);
    const { client } = server;
    assert.equal((await client.call("getCapabilities")).ok().limits.streams, 1);
    const early = await RawClient.open(client.socket);
    const add = async (term: string) => {
      early.send(request("POST /v1/glossary", root, { add: [term] }));
      await early.readTo('"changed":true');
    };
    await add("first");

    const others = await Promise.all(Array.from({ length: 200 }, () => connected(client.socket)));
    const newcomer = await connected(client.socket);
    const answered = new Promise((resolve) => { newcomer.once("data", () => resolve("yes")); });
    newcomer.write(request("GET /v1/health", root));
    assert.equal(await Promise.race([answered, new Promise((resolve) => { setTimeout(() => resolve("no"), 1_000); })]), "no", "there are descriptors left, and this test shows nothing");
    // Whoever is connected can write, and so can the server itself, for example how a tool call has ended.
    await add("at the limit");
    assert.deepEqual(typesOf(ledgerOf(root)).filter((type) => type === "glossary.updated").length, 2);

    for (const socket of [...others, newcomer]) socket.destroy();
    await eventually("a new client is served", async () => {
      const late = await connected(client.socket);
      const served = new Promise<boolean>((resolve) => { late.once("data", () => resolve(true)); late.once("close", () => resolve(false)); setTimeout(() => resolve(false), 500); });
      late.write(request("GET /v1/health", root));
      return served.finally(() => late.destroy());
    });
    early.destroy();
    server.signal("SIGTERM");
    assert.equal((await server.exited).code, 0);
  });
});
