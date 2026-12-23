// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import type { LedgerEvent, Usage } from "@keraia/schema";
import { OneOf, Strict } from "@keraia/schema";
import { askRole, roleUsage } from "../../../host/src/calls/index.ts";
import type { ModelCallEnd } from "../../src/ports/index.ts";
import { Refusal } from "../../src/ports/index.ts";
import { started } from "../life/modules.ts";
import { scriptedModels } from "../support/models.ts";
import { ask, calm, KEYS, type ModelServer, startModels, until } from "./support.ts";
import { anthropic, answer, json, mute, vendor } from "./wire.ts";

const usage = (input: number, output: number): Usage => ({ input, output, cacheRead: 0, cacheWrite: 0 });
const events = (server: ModelServer): LedgerEvent[] => [...server.records.history.after(-1, Number.POSITIVE_INFINITY)];
const types = (server: ModelServer) => events(server).map(({ type }) => type).filter((type) => type.startsWith("model.") || type.startsWith("session."));
async function session(server: ModelServer): Promise<string> {
  const id = newUlid({ now: () => server.seams.clock.now(), random: server.ports.random });
  await server.ports.journal.record((tx) => { tx.append(started(tx, id)); });
  return id;
}

describe("a call", () => {
  test("is recorded before it is sent, and its answer before anybody acts on it", calm, async () => {
    const server = await startModels({ configs: {}, models: scriptedModels({ main: [{ steps: [{ text: "Done" }, { usage: usage(12, 3) }] }] }) });
    const hold = server.seams.steps.hold("request.append");
    const call = server.call("main", { sources: ["doi:10.1234/abc", "doi:10.1234/abc"], epoch: 2 });
    await hold.reached;
    assert.deepEqual(types(server), []);
    hold.release();
    const { call: id, outcome } = await call;
    // Whoever has the outcome finds both in the ledger.
    const [requested] = server.recorded("model.requested");
    const [responded] = server.recorded("model.responded");
    assert.deepEqual({ ...requested!.data, params: undefined }, { call: id, attempt: 1, role: "generator", provider: "faux", model: "faux-1", family: "unknown", epoch: 2, params: undefined });
    assert.ok(responded!.data.outcome === "ok" && outcome.ok);
    assert.deepEqual([requested!.actor, responded!.actor, responded!.data.usage, responded!.data.model], [KERNEL_ACTOR, KERNEL_ACTOR, usage(12, 3), "faux-1"]);
    // Both blobs say whose text they hold, so that they can be left out where it may not go.
    for (const ref of [requested!.data.params, responded!.data.raw]) assert.deepEqual([ref.class, "sources" in ref && ref.sources], ["model_traffic", ["doi:10.1234/abc"]]);
    assert.deepEqual(JSON.parse(Buffer.from(await server.ports.blobs.read(requested!.data.params)).toString()), JSON.parse(JSON.stringify(ask)));
  });

  test("ends together with what follows from it, or alone if that fails", calm, async () => {
    const models = scriptedModels({ main: [{ steps: [{ text: "One" }] }, { steps: [{ text: "Two" }] }, { steps: [{ text: "Three" }] }] });
    const server = await startModels({ configs: {}, models });
    const id = await session(server);
    const seen: ModelCallEnd[] = [];
    await server.call("main", { session: id, settle: async (end) => { seen.push(end); return (tx) => { tx.append({ type: "session.paused", session: id, actor: KERNEL_ACTOR, data: { reason: "refusal" } }); }; } });
    assert.deepEqual(types(server), ["session.started", "model.requested", "model.responded", "session.paused"]);
    const [end, paused] = events(server).slice(-2);
    assert.ok(end!.command);
    assert.equal(end!.command.key, paused!.command?.key);
    assert.ok(seen.length === 1 && seen[0]!.outcome.ok);

    for (const settle of [() => Promise.reject(new Error("no room for the text")), async () => () => { throw new Refusal("session_ended"); }]) {
      await assert.rejects(server.call("main", { session: id, settle }));
      assert.deepEqual(types(server).slice(-2), ["model.requested", "model.responded"]);
      assert.equal(server.recorded("model.responded").at(-1)!.data.outcome, "ok");
    }
  });

  test("that its caller does not allow any more leaves no trace and is not sent", calm, async () => {
    const models = scriptedModels({ main: [{ steps: [{ text: "x" }] }] });
    const server = await startModels({ configs: {}, models });
    const { head } = server.records.history;
    await assert.rejects(server.call("main", { begin: () => { throw new Refusal("session_ended"); } }), (error: Refusal) => error.code === "session_ended");
    assert.deepEqual([server.records.history.head, models.requests("main").length], [head, 0]);
    // Its place is free again.
    assert.ok((await server.call("main")).outcome.ok);
  });

  test("shows its text only as what it is, the beginning of an attempt", calm, async () => {
    const models = scriptedModels({ main: [{ steps: [{ text: "The first" }, "cut"] }, { steps: [{ text: "The second" }] }] });
    const server = await startModels({ configs: {}, models });
    const id = await session(server);
    const shown: [number, string][] = [];
    const { text } = server.ports.live;
    server.ports.live.text = (part) => { shown.push([part.attempt, part.text]); text.call(server.ports.live, part); };
    await server.pass(server.call("main", { session: id }));
    assert.deepEqual(shown, [[1, "The first"], [2, "The second"]]);
    // Nobody watches a check.
    const other = await startModels({ configs: {}, models: scriptedModels({ main: [{ steps: [{ text: "secret verdict" }] }] }) });
    other.ports.live.text = () => { throw new Error("shown"); };
    other.ports.live.progress = () => { throw new Error("shown"); };
    assert.ok((await other.call("main", { role: "auditor" })).outcome.ok);
  });

  test("whose end cannot be recorded rejects, and the next start closes it", calm, async () => {
    const server = await startModels({ configs: {}, models: scriptedModels({ main: [{ steps: [{ text: "x" }] }] }) });
    server.seams.steps.at("response.append", () => { server.seams.sync.failNext(); });
    await assert.rejects(server.call("main"), (error: Refusal) => ["read_only", "outcome_unknown"].includes(error.code));
    // Nothing begins any more.
    const { outcome } = await server.call("main");
    assert.deepEqual(!outcome.ok && [outcome.error.kind, outcome.attempt], ["aborted", 0]);
    await server.stop();
    const next = await startModels({ root: server.root });
    assert.equal(next.recorded("model.requested").length, next.recorded("model.responded").length);
  });

  test("stops costing money as soon as nothing can be recorded", calm, async () => {
    let hungUp = false;
    const provider = await vendor((response, seen) => { response.on("close", () => { hungUp = true; }); mute(response, seen); });
    const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
    const call = server.call("main", { role: "auditor" }).catch(() => "rejected");
    await until("the request", () => provider.seen.length === 1);
    await server.life.degrade("storage_full");
    await until("the end of the connection", () => hungUp);
    await call;
  });
});

describe("keys", () => {
  test("come from the environment and are nowhere in the project afterwards, even if the server sends them back", calm, async () => {
    const provider = await vendor(json(401, { type: "error", error: { type: "authentication_error", message: `invalid key ${KEYS.ANTHROPIC_API_KEY}` } }), answer(anthropic, { text: `The key is ${KEYS.ANTHROPIC_API_KEY}.`, stop: "end_turn" }));
    const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
    const refused = await server.call("main");
    const said = await server.call("main");
    assert.equal(provider.seen[0]!.headers["x-api-key"], KEYS.ANTHROPIC_API_KEY);
    assert.ok(!JSON.stringify([refused, said]).includes(KEYS.ANTHROPIC_API_KEY));
    const files = readdirSync(server.root, { recursive: true, encoding: "utf8" }).map((name) => join(server.root, name)).filter((path) => statSync(path).isFile());
    assert.ok(files.length > 5);
    assert.deepEqual(files.filter((path) => readFileSync(path).includes(KEYS.ANTHROPIC_API_KEY)), []);
  });

  test("that are missing are named by their setting, without the name of the variable, and nothing is recorded", calm, async () => {
    const config = anthropic.config("http://127.0.0.1:9");
    const cases: [string, Parameters<typeof startModels>[0]["configs"], string][] = [
      ["no variable", { main: { ...config, api_key_env: "SECRET_NAME" } }, "models.main.api_key_env"], ["no key for the vendor", { main: config }, "models.main.api_key_env"],
      ["no address", { main: { ...config, base_url: "file:///etc/passwd" } }, "models.main.base_url"], ["no program", { main: { provider: "claude-cli", model: "x" } }, "models.main.provider"], ["no model", {}, "models.main"],
    ];
    for (const [name, configs, setting] of cases) {
      const server = await startModels({ configs: configs!, env: { PATH: "/nonexistent" } });
      const { head } = server.records.history;
      await assert.rejects(server.call("main"), (error: Refusal) => {
        assert.deepEqual([error.code, error.details, error.message.includes("SECRET_NAME")], ["not_configured", { setting }, false], name);
        return true;
      });
      assert.deepEqual(server.records.history.head, head);
    }
  });
});

describe("what a role is asked", () => {
  const Verdict = Strict({ verdict: OneOf("supported", "not_supported") });
  const question = { role: "auditor" as const, model: "main", system: "You audit.", prompt: "Claim", output: { name: "verdict", schema: Verdict }, sources: ["doi:10.1234/abc"], signal: new AbortController().signal };
  const says = (text: string) => ({ steps: [{ text }, { usage: usage(10, 1) }] });

  test("is asked again in a call of its own if the answer has another shape, and only the last answer is settled", calm, async () => {
    const models = scriptedModels({ main: [says("Supported!"), says('{"verdict":"maybe"}'), says('{"verdict":"supported"}')] });
    const server = await startModels({ configs: {}, models });
    const settled: unknown[] = [];
    const result = await askRole({ calls: server.calls, models }, { ...question, settle: async (given) => { settled.push(given); return () => {}; } });
    assert.ok(result.ok);
    assert.deepEqual([result.value, result.usage], [{ verdict: "supported" }, usage(30, 3)]);
    assert.deepEqual(settled, [result]);
    const calls = server.recorded("model.requested").map(({ data }) => data.call);
    assert.equal(new Set(calls).size, 3);
    assert.equal(result.call, calls.at(-1));
  });

  test("gets a failure for every way in which a provider fails, and never a value", calm, async () => {
    const models = scriptedModels({ main: [
      ...Array.from({ length: 3 }, () => says("no")), { steps: [], stop: "refusal" }, { ...says('{"verdict":"supported"}'), model: "another" }, { steps: [{ fail: "auth", status: 401 }] },
    ] });
    const server = await startModels({ configs: {}, models });
    const kinds: string[] = [];
    for (let count = 0; count < 4; count += 1) {
      const result = await askRole({ calls: server.calls, models }, question);
      kinds.push(result.ok ? "a value" : result.failure.kind);
    }
    assert.deepEqual(kinds, ["malformed_output", "provider_refusal", "model_mismatch", "outage"]);
  });
});

test("the report of usage counts attempts, and an unknown usage as unknown", calm, async () => {
  const models = scriptedModels({
    gen: [{ steps: [{ text: "a" }, { usage: usage(1_000_000, 200_000) }, { fail: "server_error", status: 500 }] }, { steps: [{ text: "b" }, { usage: { input: 500_000, output: 100_000, cacheRead: 400_000, cacheWrite: 100_000 } }] }],
    audit: [{ steps: [{ fail: "transport" }] }, { steps: [{ text: "c" }] }, { steps: [{ fail: "auth", status: 401 }] }],
  });
  const server = await startModels({ configs: {}, models });
  const id = await session(server);
  await server.pass(server.call("gen", { session: id }));
  await server.pass(server.call("audit", { role: "auditor" }));
  await server.pass(server.call("audit", { role: "auditor" }));
  const report = (priced: object, include?: Parameters<typeof roleUsage>[2]) => server.records.history.read((state) => roleUsage(state, { m: { provider: "faux", model: "faux-1", ...priced } }, include));
  assert.deepEqual(report({ price: { input: "2.5", output: "10" } }), [
    { role: "generator", calls: 2, unknownCalls: 0, input: 1_500_000, output: 300_000, cacheRead: 400_000, cacheWrite: 100_000, costUsd: "8" },
    { role: "extractor", calls: 0, unknownCalls: 0, ...usage(0, 0), costUsd: null }, { role: "checker", calls: 0, unknownCalls: 0, ...usage(0, 0), costUsd: null },
    // The rejected one was never read, so it cost nothing. Of the other two nobody knows.
    { role: "auditor", calls: 3, unknownCalls: 2, ...usage(0, 0), costUsd: "0" },
  ]);
  assert.equal(report({ price: { input: "0.000001", output: "0.1" } })[0]!.costUsd, "0.030002");
  assert.equal(report({})[0]!.costUsd, null);
  assert.deepEqual(report({}, ({ session: of }) => of === id).map(({ calls }) => calls), [2, 0, 0, 0]);
});
