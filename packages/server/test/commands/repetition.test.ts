// SPDX-License-Identifier: AGPL-3.0-only

// One intention, one effect: what a key does when its request comes again, comes changed, or comes twice at once.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { BlobStore } from "@keraia/kernel/core";
import { DocumentView, documentState, labelClaims, readFrom } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import { refuse } from "../../src/codes.ts";
import { type CommandHandler, HumanContext, type Routes, cursorOf } from "../../src/ports/index.ts";
import { changeGlossary } from "../../src/review/glossary.ts";
import { type ErrorView, checkAnswer } from "../support/check.ts";
import { type CommandOperation, OPERATIONS } from "../../src/contract/index.ts";
import { startProcess } from "../support/process.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { RawClient } from "../support/raw.ts";
import { startTestServer } from "../support/server.ts";
import { type ClaimProject, type CoreServer, EXAMPLES, claimRoutes, decision, eventsOf, headOf, projectWithClaim, revise, serve } from "./support.ts";

const REPLAYED = "idempotency-replayed";

/** Sends a request whose answer never arrives: the client is gone while the command waits before its answer. */
async function loseAnswer(server: CoreServer, method: string, path: string, key: string, body: object): Promise<void> {
  const { client, seams, root } = server;
  const hold = seams.steps.hold("respond.before");
  const gone = new AbortController();
  const sent = client.send(method, path, { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": headOf(root) }, JSON.stringify(body), gone.signal);
  await hold.reached;
  gone.abort();
  await assert.rejects(sent);
  hold.release();
}

function labelOf(server: CoreServer, { root, session, claim }: ClaimProject) {
  const blobs = new BlobStore(projectPaths(root).blobs);
  return server.core.history.read((state) => labelClaims(new DocumentView(state.of(documentState), session, readFrom(blobs))).get(claim)!.result.label);
}

describe("CMD-01 the answer is lost and the client repeats the command", () => {
  const stop = async (server: CoreServer, project: ClaimProject): Promise<CoreServer> => {
    await server.stop();
    return serve(claimRoutes, { root: project.root });
  };
  /** What happens between the lost answer and the repetition. Returns the server that gets the repetition. */
  const between: Record<string, (server: CoreServer, project: ClaimProject) => Promise<CoreServer>> = {
    "at once": async (server) => server,
    "after the claim has a newer version": async (server, project) => {
      await revise(server, project, "Dense retrieval wins by a lot");
      return server;
    },
    "after a restart": stop,
    "after a decision against it": async (server, project) => {
      (await server.client.call("recordDecisions", { body: decision("reject", project, 1) })).ok();
      return server;
    },
    "after a decision against it and a restart": async (server, project) => {
      (await server.client.call("recordDecisions", { body: decision("reject", project, 1) })).ok();
      return stop(server, project);
    },
  };

  // Mutations: the handler decides before the key is looked up; keys are kept in memory only.
  for (const [when, happens] of Object.entries(between)) {
    test(`CMD-01 a signature is recorded once and its answer repeated: ${when}`, async () => {
      const project = projectWithClaim();
      const first = await serve(claimRoutes, { root: project.root });
      const key = randomUUID();
      await loseAnswer(first, "POST", "/v1/human/decisions", key, decision("sign", project, 1));
      const server = await happens(first, project);
      const before = ledgerOf(project.root);

      const answer = await server.client.call("recordDecisions", { key, body: decision("sign", project, 1) });
      const [signed, ...more] = eventsOf(project.root, key);
      assert.equal(more.length, 0);
      const { changed, cursor, results } = answer.ok();
      assert.deepEqual([answer.headers.get(REPLAYED), changed, cursor, results.map(({ event }) => event)], ["true", true, cursorOf(signed!), [signed!.id]]);
      assert.deepEqual(ledgerOf(project.root), before, "the repetition wrote something");
      if (when.includes("against")) {
        const decisions = before.filter(({ type }) => type === "human.decided").map(({ data }) => (data as { decision: string }).decision);
        assert.deepEqual([decisions, labelOf(server, project)], [["sign", "reject"], "rejected"]);
      }
    });
  }

  test("CMD-01 a message reaches the session once", async () => {
    const project = projectWithClaim();
    const server = await serve(claimRoutes, { root: project.root });
    const key = randomUUID();
    const body = { text: "Add one more study.", mode: "queue" } as const;
    await loseAnswer(server, "POST", `/v1/sessions/${project.session}/input`, key, body);
    const answer = await server.client.call("sendInput", { key, params: { session: project.session }, body });
    assert.deepEqual([answer.headers.get(REPLAYED), answer.ok().input], ["true", eventsOf(project.root, key)[0]!.id]);
    assert.equal(ledgerOf(project.root).filter(({ type }) => type === "input.received").length, 1);
  });

  test("CMD-01 the shipped server, killed before its answer, takes the key from the ledger alone", async () => {
    const root = newProject();
    const doomed = await startProcess(root, { step: "respond.before" });
    const request = { key: randomUUID(), body: { add: ["GPT-4"] } };
    await assert.rejects(doomed.client.call("changeGlossary", request));
    await doomed.exited;
    // Only a cache, so nothing may depend on it.
    rmSync(join(root, ".keraia/index"), { recursive: true, force: true });

    const { client } = await startProcess(root);
    (await client.call("changeGlossary", { body: { remove: ["GPT-4"] } })).ok();
    const events = ledgerOf(root);
    const answer = await client.call("changeGlossary", request);
    assert.deepEqual([answer.headers.get(REPLAYED), answer.ok().changed], ["true", true]);
    assert.deepEqual([...answer.ok().glossary], [], "the old command was carried out again");
    assert.deepEqual(ledgerOf(root), events);
  });
});

describe("CMD-02 a key is reused for another command", () => {
  const session = "01MAH21YM0CXA6HMNSRCPSAD66";
  const json = { "Content-Type": "application/json" };

  // Mutations: fingerprints are not compared for a running or for a recorded command; the fingerprint leaves out the
  // path or its parameters, counts the order of the fields, or needs no secret.
  for (const when of ["running", "recorded", "recorded before a restart"]) {
    test(`CMD-02 only the same request is a repetition, while the first one is ${when}`, async () => {
      const project = projectWithClaim();
      let server = await serve(claimRoutes, { root: project.root });
      const key = randomUUID();
      const request = decision("sign", project, 1) as { decisions: [Record<string, unknown>] };
      const hold = server.seams.steps.hold("command.validated");
      const first = server.client.call("recordDecisions", { key, body: request as never });
      await hold.reached;
      if (when !== "running") {
        hold.release();
        (await first).ok();
      }
      if (when === "recorded before a restart") {
        await server.stop();
        server = await serve(claimRoutes, { root: project.root });
      }
      const { client } = server;
      const events = ledgerOf(project.root).length;

      const others: [what: string, path: string, body: string][] = [
        ["reject instead of sign", "/v1/human/decisions", JSON.stringify(decision("reject", project, 1))],
        ["another version", "/v1/human/decisions", JSON.stringify(decision("sign", project, 2))],
        ["one more decision", "/v1/human/decisions", JSON.stringify({ decisions: [...request.decisions, ...request.decisions] })],
        ["another operation", `/v1/sessions/${project.session}/input`, JSON.stringify(request)],
      ];
      for (const [what, path, body] of others) {
        const response = await client.send("POST", path, { ...json, "Idempotency-Key": key, "X-Keraia-Seen": headOf(project.root) }, body);
        const answer = (await response.json()) as { error?: ErrorView };
        assert.equal(answer.error?.code, "idempotency_key_reused", what);
        checkAnswer(OPERATIONS.get("recordDecisions"), "POST", response.status, response.headers, answer);
      }
      assert.equal(ledgerOf(project.root).length, events);

      const [{ decision: kind, claim, version, basis }] = request.decisions;
      const same = client.send("POST", "/v1/human/decisions", { ...json, "Idempotency-Key": key, "X-Keraia-Seen": headOf(project.root) }, `{ "decisions" :\n[ ${JSON.stringify({ version, basis, claim, decision: kind }, null, 2)} ] }`);
      hold.release();
      assert.deepEqual([(await same).status, (await same).headers.get(REPLAYED)], [200, "true"]);
      (await first).ok();
      assert.equal(eventsOf(project.root, key).length, 1);
    });
  }

  test("CMD-02 the same body to two paths is two commands", async () => {
    const done: CommandOperation[] = [];
    const counted = (operation: CommandOperation) => ({
      command: { decide() { done.push(operation); return { changed: true, body: EXAMPLES.find((example) => example.operation === operation)!.answer }; }, answer: () => assert.fail("nothing was recorded") },
    });
    const { client } = await serve({ sendInput: counted("sendInput"), startRelease: counted("startRelease"), exportBundle: counted("exportBundle") } as unknown as Routes);
    const input = { key: randomUUID(), body: { text: "Go on.", mode: "queue" } } as const;
    (await client.call("sendInput", { ...input, params: { session } })).ok();
    (await client.call("sendInput", { ...input, params: { session: "01MAH21YM0CXA6HMNSRCPSAD67" } })).refused("idempotency_key_reused");
    // Nothing but the operation differs here.
    const document = { key: randomUUID(), body: { document: "a-review" } };
    (await client.call("startRelease", document)).ok();
    (await client.call("exportBundle", document)).refused("idempotency_key_reused");
    assert.deepEqual(done, ["sendInput", "startRelease"]);
  });

  // Mutation: the fingerprint is made before the body is checked, which took 200 ms for the largest body, and LIFE-12 allows 50.
  test("CMD-02 a body that the contract refuses is not read through, because no fingerprint stands for it", async () => {
    const { commands, root } = await startTestServer();
    let read = 0;
    const add = new Proxy(Array(100_000).fill(1), { get(list, name, self) { if (name !== "length") read++; return Reflect.get(list, name, self); }, ownKeys(list) { read++; return Reflect.ownKeys(list); } });
    const command = { operation: "changeGlossary", params: {}, body: { add }, key: randomUUID(), seen: headOf(root) } as const;
    await assert.rejects(commands.run(changeGlossary, command, HumanContext.of({ username: "researcher" })), { code: "invalid_request" });
    assert.equal(read, 0);
  });

  test("CMD-02 the ledger shows no hash by which somebody could guess the body", async () => {
    const request = { key: randomUUID(), body: { add: ["GPT-4"] } };
    const prints = await Promise.all([0, 1].map(async () => {
      const { client, root } = await startTestServer();
      (await client.call("changeGlossary", request)).ok();
      return eventsOf(root, request.key)[0]!.command!.fingerprint;
    }));
    assert.notEqual(prints[0], prints[1], "the fingerprint does not depend on the secret of the project");
  });
});

describe("CMD-03 repetition while the first attempt runs", () => {
  const body = { text: "Add one more study.", mode: "queue" } as const;

  /** A command that has stored its blob and stands before its commit, and a repetition that waits for it. */
  async function twice() {
    const project = projectWithClaim();
    const server = await serve(claimRoutes, { root: project.root });
    const { client, seams } = server;
    const request = { key: randomUUID(), params: { session: project.session }, body };
    const hold = seams.steps.hold("blob.written");
    const gone = new AbortController();
    const headers = { "Content-Type": "application/json", "Idempotency-Key": request.key, "X-Keraia-Seen": headOf(project.root) };
    const first = client.send("POST", `/v1/sessions/${project.session}/input`, headers, JSON.stringify(body), gone.signal);
    first.catch(() => {});
    await hold.reached;
    const attached = new Promise<void>((resolve) => { seams.steps.at("command.attached", resolve); });
    const second = client.call("sendInput", request);
    await attached;
    const inputs = () => ledgerOf(project.root).filter(({ type }) => type === "input.received").length;
    return { client, seams, hold, first, gone, second, request, inputs };
  }

  // Mutations: a repetition runs the handler itself, or waits for ever.
  test("CMD-03 the second request gets the result of the first, although the first client has gone", async () => {
    const { seams, hold, first, gone, second, inputs } = await twice();
    gone.abort();
    await assert.rejects(first);
    hold.release();
    const answer = await second;
    assert.deepEqual([answer.status, answer.headers.get(REPLAYED), inputs()], [202, "true", 1]);
    assert.equal(seams.steps.passed.filter((step) => step === "blob.written").length, 1, "the handler ran twice");
  });

  test("CMD-03 after 5 s it is told that the first one still runs, and later it gets the result", async () => {
    const { client, seams, hold, first, second, request, inputs } = await twice();
    let answered = false;
    void second.then(() => { answered = true; });
    seams.clock.advance(4_999);
    (await client.call("getHealth")).ok();
    assert.equal(answered, false, "it waited less than 5 s");
    seams.clock.advance(1);
    const answer = await second;
    assert.deepEqual([answer.refused("command_in_progress").applied, answer.headers.get("retry-after")], ["unknown", "1"]);
    hold.release();
    assert.equal((await first).status, 202);
    const later = await client.call("sendInput", request);
    assert.deepEqual([later.headers.get(REPLAYED), later.ok().changed, inputs()], ["true", true, 1]);
  });
});

describe("CMD-04 no key, a refused command, a command that writes nothing", () => {
  const { body } = EXAMPLES.find(({ operation }) => operation === "changeGlossary")!;

  // Mutations: the form of the key is not checked; a refusal closes it.
  test("CMD-04 a request without one well-formed key is refused before anything acts on it", async () => {
    const { client, root } = await startTestServer();
    for (const key of [null, "", "short", "k".repeat(15), "k".repeat(129), "0123456789 abcdef", "0123456789abcdef, 0123456789abcdef", "0123456789abcdé"]) {
      (await client.call("changeGlossary", { body, headers: { "Idempotency-Key": key === null ? null : encodeHeader(key) } })).refused("idempotency_key_invalid");
    }
    const raw = await RawClient.open(client.socket);
    const text = JSON.stringify(body);
    raw.send(`POST /v1/glossary HTTP/1.1\r\nHost: localhost\r\nX-Keraia-Client: t/0\r\nContent-Type: application/json\r\nContent-Length: ${text.length}\r\nIdempotency-Key: 0123456789abcdef\r\nIdempotency-Key: 0123456789abcdef\r\n\r\n${text}`);
    assert.match(await raw.readTo("}}"), /"idempotency_key_invalid"/);
    raw.destroy();
    assert.equal(ledgerOf(root).length, 3);
  });

  test("CMD-04 a refusal does not use up the key", async () => {
    let busy = true;
    const guarded: CommandHandler<"changeGlossary"> = {
      ...changeGlossary,
      decide(tx, request) {
        if (busy) throw refuse("workspace_busy");
        return changeGlossary.decide(tx, request);
      },
    };
    const { client, root } = await serve({ changeGlossary: { command: guarded } });
    const request = { key: randomUUID(), body: { add: ["GPT-4"] } };
    // Not `call`: the code is one the contract knows, but not for this operation.
    const send = async () => {
      const response = await client.send("POST", "/v1/glossary", { "Content-Type": "application/json", "Idempotency-Key": request.key, "X-Keraia-Seen": headOf(root) }, JSON.stringify(request.body));
      return { status: response.status, replayed: response.headers.get(REPLAYED), error: ((await response.json()) as { error?: ErrorView }).error };
    };
    assert.equal((await send()).error?.code, "workspace_busy");
    assert.equal((await send()).error?.applied, "no");
    busy = false;
    assert.deepEqual([(await send()).status, (await send()).replayed], [200, "true"]);
    assert.equal(eventsOf(root, request.key).length, 1);
  });

  test("CMD-04 a command that changes nothing writes nothing, however often and after a restart", async () => {
    const { client, root, stop } = await startTestServer();
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    const request = { key: randomUUID(), body: { add: ["GPT-4"] } };
    const events = ledgerOf(root).length;
    assert.equal((await client.call("changeGlossary", request)).ok().changed, false);
    assert.equal((await client.call("changeGlossary", request)).ok().changed, false);
    assert.equal(ledgerOf(root).length, events);
    await stop();
    const again = await startTestServer({ root });
    assert.equal((await again.client.call("changeGlossary", request)).ok().changed, false);
    assert.equal(eventsOf(root, request.key).length, 0);
  });
});

/** `fetch` takes only characters of one byte. */
const encodeHeader = (text: string): string => Buffer.from(text, "utf8").toString("latin1");
