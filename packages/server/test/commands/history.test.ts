// SPDX-License-Identifier: AGPL-3.0-only

// What the server says about a command it cannot or must not carry out, and that an answer, its event and the next read
// belong together.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { documentState } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { Ulid } from "@keraia/schema";
import type { ErrorView } from "../support/check.ts";
import { type Projected, type Routes, cursorOf, parseCursor } from "../../src/ports/index.ts";
import { changeGlossary } from "../../src/review/glossary.ts";
import { TestClient } from "../support/client.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { EXAMPLES, claimRoutes, currentOf, decision, eventsOf, everyCommand, otherHistory, projectWithClaim, revise, serve } from "./support.ts";

describe("CMD-05 nothing was recorded, about a command that was recorded", () => {
  const add = { body: { add: ["GPT-4"] } };
  const session = "01MAH21YM0CXA6HMNSRCPSAD66";

  // Mutations: a failed write leaves no trace of its key; `read_only` is checked before the key.
  test("CMD-05 after a failed write no answer says `no` before the next start has read the file", async () => {
    const root = newProject();
    const { client, seams, stop } = await startTestServer({ root });
    const [earlier, failed] = [{ key: randomUUID(), body: { add: ["H2O"] } }, { key: randomUUID(), ...add }];
    const known = (await client.call("changeGlossary", earlier)).ok();
    seams.sync.failNext();
    const applied: string[] = [(await client.call("changeGlossary", failed)).refused("outcome_unknown").applied];
    assert.equal((await client.call("getHealth")).ok().status.state, "read_only");
    applied.push((await client.call("changeGlossary", failed)).refused("outcome_unknown").applied);
    applied.push((await client.call("changeGlossary", add)).refused("read_only").applied);
    // Nothing has to be written for a key that is known.
    const repeated = await client.call("changeGlossary", earlier);
    assert.deepEqual([repeated.headers.get("idempotency-replayed"), repeated.ok().cursor], ["true", known.cursor]);
    await stop();

    const next = testSeams("next");
    const load = next.steps.hold("start.load");
    const starting = startTestServer({ root, seams: next });
    await load.reached;
    applied.push((await new TestClient(client.socket, known.cursor).call("changeGlossary", failed)).refused("starting").applied);
    load.release();
    const answer = await (await starting).client.call("changeGlossary", { ...failed, seen: known.cursor });
    assert.deepEqual([answer.headers.get("idempotency-replayed"), answer.ok().changed, eventsOf(root, failed.key).length], ["true", true, 1]);
    assert.deepEqual(applied, ["unknown", "unknown", "not_by_this_attempt", "not_by_this_attempt"]);
  });

  // Mutation: a request that names no operation is refused before anybody has looked into the ledger.
  test("CMD-05 a server that is starting says `no` about no key, not even at an address it does not have", async () => {
    const root = newProject();
    const { client, stop } = await startTestServer({ root });
    const key = randomUUID();
    (await client.call("changeGlossary", { key, ...add })).ok();
    await stop();
    const next = testSeams("next");
    const load = next.steps.hold("start.load");
    const starting = startTestServer({ root, seams: next });
    await load.reached;
    // As after an update that has moved the operation.
    const refusals = () => Promise.all([["POST", "/v1/words"], ["DELETE", "/v1/glossary"], ["PATCH", "/v1/glossary"], ["PUT", "/v1/glossary"]].map(async ([method, path]) => {
      const { error } = (await (await client.send(method!, path!, { "Content-Type": "application/json", "Idempotency-Key": key }, JSON.stringify(add.body))).json()) as { error: ErrorView };
      return [error.code, error.applied];
    }));
    assert.deepEqual(await refusals(), Array(4).fill(["starting", "not_by_this_attempt"]));
    load.release();
    await starting;
    assert.deepEqual(await refusals(), Array(4).fill(["idempotency_key_reused", "not_by_this_attempt"]));
  });

  // Mutations: only the ledger is asked, and not the requests on their way, the failed writes or the commands without an event.
  test("CMD-05 at an address the server does not have, it says `no` about no key that may have done something", async () => {
    const silent = { command: { decide: () => ({ changed: true, body: { input: session, blockedBy: null } }), answer: () => assert.fail("nothing was recorded") } };
    const { client, seams } = await serve({ changeGlossary: { command: changeGlossary }, sendInput: silent } as Routes);
    const applied = async (key: string) => {
      const response = await client.send("DELETE", "/v1/glossary", { "Content-Type": "application/json", "Idempotency-Key": key }, JSON.stringify(add.body));
      return ((await response.json()) as { error: ErrorView }).error.applied;
    };
    const [unused, done, running, failed] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

    (await client.call("sendInput", { key: done, params: { session: session }, body: { text: "Go on.", mode: "queue" } })).ok();
    const hold = seams.steps.hold("command.validated");
    const first = client.call("changeGlossary", { key: running, ...add });
    await hold.reached;
    assert.deepEqual([await applied(unused), await applied(done), await applied(running)], ["no", "not_by_this_attempt", "not_by_this_attempt"]);
    hold.release();
    (await first).ok();
    seams.sync.failNext();
    (await client.call("changeGlossary", { key: failed, body: { add: ["H2O"] } })).refused("outcome_unknown");
    assert.deepEqual([await applied(unused), await applied(failed)], ["no", "not_by_this_attempt"]);
  });

  test("CMD-05 a server that is full or stopping says only that this attempt did nothing", async () => {
    const { client, seams, stop } = await startTestServer({ limits: { requests: 1 } });
    const recorded = { key: randomUUID(), ...add };
    (await client.call("changeGlossary", recorded)).ok();
    const hold = seams.steps.hold("command.validated");
    const busy = client.call("changeGlossary", { body: { add: ["H2O"] } });
    await hold.reached;
    for (let count = 0; count < 5; count++) assert.equal((await client.call("changeGlossary", recorded)).refused("overloaded").applied, "not_by_this_attempt");
    const stopping = seams.steps.hold("stop.jobs");
    const stopped = stop();
    await stopping.reached;
    hold.release();
    (await busy).ok();
    assert.equal((await client.call("changeGlossary", recorded)).refused("stopping").applied, "not_by_this_attempt");
    stopping.release();
    await stopped;
  });

  test("CMD-05 without the secret of the project a repetition cannot be recognised, and the server does not say `no`", async () => {
    const { client, root, stop } = await startTestServer();
    const request = { key: randomUUID(), ...add };
    const { cursor } = (await client.call("changeGlossary", request)).ok();
    await stop();
    rmSync(join(projectPaths(root).internal, "command.key"));
    const again = await startTestServer({ root });
    const events = ledgerOf(root).length;
    assert.equal((await again.client.call("changeGlossary", request)).refused("idempotency_key_reused").applied, "not_by_this_attempt");
    const outcome = (await again.client.call("getCommand", { params: { key: request.key } })).ok();
    assert.deepEqual([outcome.state, outcome.cursor, ledgerOf(root).length], ["recorded", cursor, events]);
  });
});

describe("CMD-06 a command reaches another history", () => {
  // Mutations: the cursor is not looked at; only its number is compared.
  test("CMD-06 no command acts on a history its client has not seen, and one that is behind does no harm", async () => {
    const project = projectWithClaim();
    const { claim, root } = project;
    // The client saw another version 2 before the ledger was restored; since then this one has grown past that position.
    const seen = otherHistory(project, "Dense retrieval loses");
    let ran = 0;
    const count = { decide: () => { ran++; return undefined; }, answer: () => assert.fail("the command ran") };
    const server = await serve((core) => ({ ...everyCommand(() => count), ...claimRoutes(core) }), { root });
    const { client, records } = server;
    const behind = cursorOf(records.history.head);
    await revise(server, project, "Dense retrieval wins by a lot");
    await revise(server, project, "Dense retrieval wins by far");
    assert.ok(records.history.head.seq > parseCursor(seen)!.seq, "the position has to exist, with another event");
    server.core.history.read((state) => assert.equal(currentOf(state, claim)!.data.version, 3));

    const events = ledgerOf(root);
    const beyond = `1${behind}`;
    for (const { operation, params, body } of EXAMPLES) {
      for (const cursor of [seen, beyond]) {
        const { applied, details } = (await client.call(operation as "sendInput", { params, body: body as never, seen: cursor })).refused("history_diverged");
        assert.deepEqual([applied, parseCursor(details!["head"] as string)?.seq], ["no", events.at(-1)!.seq], operation);
      }
    }
    (await client.call("recordDecisions", { body: decision("reject", project, 2), seen })).refused("history_diverged");
    assert.equal(ran, 0);
    assert.deepEqual(ledgerOf(root), events);

    const key = randomUUID();
    const answer = (await client.call("recordDecisions", { key, body: decision("reject", project, 3), seen: behind })).ok();
    assert.equal(ledgerOf(root).length, events.length + 1);
    // The position is not part of the command: a repetition carries the newest one, or even one of another history.
    for (const cursor of [answer.cursor, seen]) assert.equal((await client.call("recordDecisions", { key, body: decision("reject", project, 3), seen: cursor })).headers.get("idempotency-replayed"), "true");
  });
});

describe("CMD-10 answer, event and next read", () => {
  /** An answer of the contract that says how many decisions about a claim there are. */
  const decisionsOn = (claim: Ulid): Projected<"listClaims"> => ({ read: (state) => ({ items: [], nextPage: null, total: state.of(documentState).decisions.get(claim)?.length ?? 0 }) });

  // Mutation: `cursor` names the first event of the command.
  for (const [order, answerFirst] of [["the event arrives before the answer", false], ["the answer arrives before the event", true]] as const) {
    test(`CMD-10 ${order}, and every read afterwards shows the command`, async () => {
      const project = projectWithClaim();
      const server = await serve((core): Routes => ({ ...claimRoutes(core), listClaims: decisionsOn(project.claim) }), { root: project.root });
      const { client, seams, socket } = server;
      const read = async () => {
        const { cursor, total } = (await new TestClient(socket, "").call("listClaims")).ok();
        return { seq: parseCursor(cursor)!.seq, decisions: total };
      };
      const stream = await client.stream();
      await stream.until("status");
      const before = await read();
      assert.equal(before.decisions, 0);

      const hold = seams.steps.hold("respond.before");
      let answered = false;
      const command = client.call("recordDecisions", { body: { decisions: [...(decision("reject", project, 1) as { decisions: [] }).decisions, ...(decision("reject", project, 1) as { decisions: [] }).decisions] } }).then((answer) => { answered = true; return answer; });
      await hold.reached;
      let frame: string;
      if (answerFirst) {
        hold.release();
        await command;
        assert.equal((await read()).decisions, 2);
        await stream.until("ledger");
        frame = (await stream.until("ledger")).id;
      } else {
        await stream.until("ledger");
        frame = (await stream.until("ledger")).id;
        // Somebody else acts on the frame at once.
        assert.equal((await read()).decisions, 2);
        assert.equal(answered, false);
        hold.release();
      }
      const { cursor, changed, results } = (await command).ok();
      assert.deepEqual([changed, results.length, frame], [true, 2, cursor], "the answer names the last event of the command");
      const after = await read();
      assert.deepEqual(after, { seq: parseCursor(cursor)!.seq, decisions: 2 });
      // What the client has is the same in both orders: the frames, each once.
      assert.deepEqual(stream.ledger.map(({ data }) => data.seq), ledgerOf(project.root).map(({ seq }) => seq));
    });
  }
});
