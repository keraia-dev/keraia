// SPDX-License-Identifier: AGPL-3.0-only

// `getCommand`: what became of a command whose answer was lost (README 4.2 and 6.5, server.md 5). `recorded` and
// `not_recorded` are certain and final, everything else is `unknown`. The catalogue has no cases for it yet, so these
// have numbers of their own.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type CommandId, KERNEL_ACTOR } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { refuse } from "../../src/codes.ts";
import { type CommandRequest, cursorOf } from "../../src/ports/index.ts";
import { TestClient } from "../support/client.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { RawClient } from "../support/raw.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { EXAMPLES, claimRoutes, decision, eventsOf, headOf, projectWithClaim, serve } from "./support.ts";

const add = { body: { add: ["GPT-4"] } };
const ask = async (client: TestClient, key: string) => (await client.call("getCommand", { params: { key } })).ok();
const outcomeIn = (root: string, key: string) => {
  const last = eventsOf(root, key).at(-1)!;
  return { state: "recorded", cursor: cursorOf(last), at: last.ts };
};

describe("a recorded command", () => {
  // Mutations: the first event instead of the last; `running` is looked at before the ledger.
  test("CMD-Q1 is named with its last event and its time, before its answer, in read_only and after a restart", async () => {
    const project = projectWithClaim();
    const { client, seams, stop } = await serve(claimRoutes, { root: project.root });
    const key = randomUUID();
    const { decisions } = decision("reject", project, 1) as { decisions: never[] };
    const hold = seams.steps.hold("respond.before");
    const command = client.call("recordDecisions", { key, body: { decisions: [...decisions, ...decisions, ...decisions] } });
    await hold.reached;
    assert.deepEqual(await ask(client, key), outcomeIn(project.root, key));
    assert.equal(eventsOf(project.root, key).length, 3);
    hold.release();
    assert.equal((await command).ok().cursor, (await ask(client, key)).cursor);

    const file = join(projectPaths(project.root).ledger, "events.jsonl");
    const before = readFileSync(file);
    await ask(client, key);
    assert.deepEqual(readFileSync(file), before, "a question wrote something");

    seams.sync.failNext();
    (await client.call("recordDecisions", { body: { decisions } })).refused("outcome_unknown");
    assert.deepEqual(await ask(client, key), outcomeIn(project.root, key));
    await stop();
    const again = await serve(claimRoutes, { root: project.root });
    assert.deepEqual(await ask(again.client, key), outcomeIn(project.root, key));
  });
});

describe("a command that is not recorded", () => {
  // Mutations: the answer does not close the key; a request, or the journal, does not look whether it is closed.
  test("CMD-Q2 never will be: the lost request arrives after the answer and is refused", async () => {
    const { client, root, records } = await startTestServer();
    const key = randomUUID();
    const body = JSON.stringify(add.body);
    const lost = await RawClient.open(client.socket);
    lost.send(`POST /v1/glossary HTTP/1.1\r\nHost: localhost\r\nX-Keraia-Client: t/0\r\nContent-Type: application/json\r\nIdempotency-Key: ${key}\r\nX-Keraia-Seen: ${cursorOf(records.history.head)}\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 5)}`);
    assert.deepEqual(await ask(client, key), { state: "not_recorded" });
    lost.send(body.slice(5));
    const answer = await lost.readTo("}}");
    lost.destroy();
    assert.match(answer, /^HTTP\/1\.1 422/);
    assert.match(answer, /"idempotency_key_reused".*"not_by_this_attempt"/);
    assert.equal(ledgerOf(root).length, 3);

    // For this key it stays so, whatever is sent with it; every other key is free.
    (await client.call("changeGlossary", { key, ...add })).refused("idempotency_key_reused");
    assert.deepEqual(await ask(client, key), { state: "not_recorded" });
    assert.equal((await client.call("changeGlossary", add)).ok().changed, true);
  });

  test("CMD-Q2 this is also the answer for a command that was refused or had nothing to change", async () => {
    const { client, root } = await startTestServer();
    (await client.call("changeGlossary", add)).ok();
    const events = ledgerOf(root).length;
    const [refused, idle] = [randomUUID(), randomUUID()];
    (await client.call("changeGlossary", { key: refused, body: { add: ["42"] } })).refused("invalid_request");
    assert.equal((await client.call("changeGlossary", { key: idle, ...add })).ok().changed, false);
    for (const key of [refused, idle]) {
      assert.deepEqual(await ask(client, key), { state: "not_recorded" });
      (await client.call("changeGlossary", { key, body: { add: ["H2O"] } })).refused("idempotency_key_reused");
    }
    assert.equal(ledgerOf(root).length, events);
  });

  test("CMD-Q2 no work of the server can record a key that was closed", async () => {
    const { client, root, core: { journal } } = await serve({});
    const command: CommandId = { key: randomUUID(), fingerprint: `hmac-sha256:${"0".repeat(64)}` };
    assert.deepEqual(await ask(client, command.key), { state: "not_recorded" });
    await assert.rejects(journal.record((tx) => tx.append({ type: "search.performed", actor: KERNEL_ACTOR, doc: null, data: SAMPLES["search.performed"][0]! }), command), { code: "idempotency_key_reused" });
    assert.equal(ledgerOf(root).length, 3);
  });
});

describe("a command whose end is open", () => {
  // Mutations: a running command is called `not_recorded`; `unknown` closes the key.
  test("CMD-Q3 is unknown while it runs, and the question changes nothing about it", async () => {
    const { client, root, seams } = await startTestServer();
    const key = randomUUID();
    const hold = seams.steps.hold("command.validated");
    const command = client.call("changeGlossary", { key, ...add });
    await hold.reached;
    for (let count = 0; count < 2; count++) assert.deepEqual(await ask(client, key), { state: "unknown" });
    hold.release();
    assert.equal((await command).ok().changed, true);
    assert.deepEqual(await ask(client, key), outcomeIn(root, key));
  });

  test("CMD-Q3 is settled as soon as it was refused", async () => {
    const { client, root, seams } = await serve({ changeGlossary: { command: { decide: () => { throw refuse("not_found"); }, answer: () => assert.fail("nothing was recorded") } } });
    const key = randomUUID();
    const hold = seams.steps.hold("command.validated");
    const headers = { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": headOf(root) };
    const command = client.send("POST", "/v1/glossary", headers, JSON.stringify(add.body));
    await hold.reached;
    assert.deepEqual(await ask(client, key), { state: "unknown" });
    hold.release();
    assert.equal((await command).status, 404);
    assert.deepEqual(await ask(client, key), { state: "not_recorded" });
    (await client.call("changeGlossary", { key, ...add })).refused("idempotency_key_reused");
  });

  // Mutation: only the key of the failed command is unknown.
  test("CMD-Q4 after a failed write no key is settled until the next start has read the file", async () => {
    const root = newProject();
    const { client, seams, stop } = await startTestServer({ root });
    const [failed, other, closed] = [randomUUID(), randomUUID(), randomUUID()];
    assert.deepEqual(await ask(client, closed), { state: "not_recorded" });
    seams.sync.failNext();
    (await client.call("changeGlossary", { key: failed, ...add })).refused("outcome_unknown");
    for (const key of [failed, other]) assert.deepEqual(await ask(client, key), { state: "unknown" });
    assert.deepEqual(await ask(client, closed), { state: "not_recorded" }, "what was certain stays certain");
    await stop();

    const next = testSeams("next");
    const load = next.steps.hold("start.load");
    const starting = startTestServer({ root, seams: next });
    await load.reached;
    (await new TestClient(client.socket, "").call("getCommand", { params: { key: failed } })).refused("starting");
    load.release();
    const again = await starting;
    assert.deepEqual(await ask(again.client, failed), outcomeIn(root, failed));
    assert.deepEqual(await ask(again.client, other), { state: "not_recorded" });
  });

  // Mutations: a job that was accepted counts as not recorded; every job counts as open.
  test("CMD-Q5 is unknown while a job may still record its result under the key", async () => {
    const { params, body, answer } = EXAMPLES.find(({ operation }) => operation === "startBuild")!;
    let started: CommandRequest<"startBuild"> | undefined;
    const { client, root, core: { journal } } = await serve({
      startBuild: { command: { decide(_tx, request) { started = request; return { changed: true, body: answer as never }; }, answer: () => answer as never } },
    });
    const key = randomUUID();
    const first = (await client.call("startBuild", { key, params, body: body as never })).ok();
    assert.deepEqual(await ask(client, key), { state: "unknown" });
    await journal.record((tx) => tx.append({ type: "search.performed", actor: KERNEL_ACTOR, doc: null, data: SAMPLES["search.performed"][0]! }), started!.command);
    assert.deepEqual(await ask(client, key), outcomeIn(root, key));
    assert.deepEqual((await client.call("startBuild", { key, params, body: body as never })).ok(), first);
  });

  test("CMD-Q5 a job that never records anything is certain at once", async () => {
    const { body, answer } = EXAMPLES.find(({ operation }) => operation === "verifyBundle")!;
    const { client } = await serve({ verifyBundle: { command: { decide: () => ({ changed: true, body: answer as never }), answer: () => assert.fail("nothing was recorded") } } });
    const request = { key: randomUUID(), body: body as never };
    (await client.call("verifyBundle", request)).ok();
    assert.deepEqual(await ask(client, request.key), { state: "not_recorded" });
    (await client.call("verifyBundle", request)).refused("idempotency_key_reused");
  });
});

describe("the question", () => {
  test("CMD-Q6 is answered while every other place is taken, and refused by a server that cannot know", async () => {
    const { client, root, seams, stop } = await startTestServer({ limits: { requests: 1 } });
    const recorded = randomUUID();
    (await client.call("changeGlossary", { key: recorded, ...add })).ok();
    const hold = seams.steps.hold("command.validated");
    const busy = client.call("changeGlossary", { body: { add: ["H2O"] } });
    await hold.reached;
    (await client.call("getCapabilities")).refused("overloaded");
    assert.deepEqual(await ask(client, recorded), outcomeIn(root, recorded));
    hold.release();
    (await busy).ok();
    const stopping = seams.steps.hold("stop.jobs");
    const stopped = stop();
    await stopping.reached;
    (await client.call("getCommand", { params: { key: randomUUID() } })).refused("stopping");
    stopping.release();
    await stopped;
  });
});
