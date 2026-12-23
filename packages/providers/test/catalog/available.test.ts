// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { type Availability, type ModelConfig, SERVICES, available, listModels, stateOf } from "../../src/index.ts";
import { type Answer, json, serve } from "../support/server.ts";

const KEY = "a-key-for-tests-0123";
const folder = mkdtempSync(join(tmpdir(), "keraia-available-"));
after(() => rmSync(folder, { recursive: true, force: true }));
/** No server listens on port 1, so nothing on the machine that runs the test plays a part. */
const NOWHERE = Object.fromEntries(SERVICES.filter(({ kind }) => kind === "local").map(({ id }) => [id, "http://127.0.0.1:1/v1"]));
const look = async (env: Record<string, string>, addresses: Record<string, string> = {}, waitMs = 1_000) => new Map((await available({ env, addresses: { ...NOWHERE, ...addresses }, waitMs })).map((found) => [found.service, found]));
const states = (found: Map<string, Availability>, ...ids: string[]) => ids.map((id) => found.get(id)?.state);

describe("what is available on this machine", () => {
  test("a service is ready when its variable is set, and a variable is told by its name only", async () => {
    const found = await look({ GEMINI_API_KEY: KEY, MISTRAL_API_KEY: "", GROQ_API_KEY: "not a key", AZURE_OPENAI_API_KEY: KEY });
    assert.deepEqual(states(found, "google", "mistral", "groq", "openai", "ovhcloud", "azure"), ["ready", "key_missing", "key_missing", "key_missing", "ready", "address_missing"]);
    assert.equal(found.size, SERVICES.length);
    const said = JSON.stringify([...found.values()]);
    for (const trace of [KEY, KEY.slice(0, 6), KEY.slice(-6), "not a key"]) assert.ok(!said.includes(trace), trace);
  });

  test("without any key or server nothing is sent, and nothing fails", async () => {
    const found = await look({});
    assert.deepEqual([...new Set(SERVICES.filter(({ kind }) => kind === "local").map(({ id }) => found.get(id)!.state))], ["not_running"]);
  });

  test("Ollama tells its models, and which of them run elsewhere", async () => {
    // GET /api/tags as documented at docs.ollama.com/api/tags.
    await using server = await serve(json(200, { models: [
      { name: "qwen3:8b", model: "qwen3:8b", modified_at: "2026-12-20T10:00:00Z", size: 5_225_388_164, digest: "x", details: { family: "qwen3" }, capabilities: ["completion", "tools", "thinking"] },
      { name: "gpt-oss:120b-cloud", model: "gpt-oss:120b-cloud", remote_model: "gpt-oss:120b", remote_host: "https://ollama.com:443", size: 384, digest: "y", details: {} },
    ] }));
    const found = (await look({}, { ollama: `${server.url}/v1` })).get("ollama");
    assert.deepEqual(found, { service: "ollama", state: "ready", models: [{ id: "qwen3:8b", runsOn: "this_computer", tools: true }, { id: "gpt-oss:120b-cloud", runsOn: "elsewhere" }] });
    const [{ path, headers }] = server.seen as [typeof server.seen[0]];
    assert.equal(path, "/api/tags");
    assert.deepEqual([headers.authorization, headers["x-api-key"], headers["user-agent"]], [undefined, undefined, "keraia/0.1.0"]);
  });

  test("the other local servers tell theirs in the form of OpenAI, and where they run stays open", async () => {
    await using server = await serve(json(200, { object: "list", data: [{ id: "qwen3-8b.gguf", object: "model", owned_by: "llamacpp" }] }));
    assert.deepEqual((await look({}, { llamacpp: `${server.url}/v1` })).get("llamacpp"), { service: "llamacpp", state: "ready", models: [{ id: "qwen3-8b.gguf", runsOn: "unknown" }] });
    assert.equal(server.seen[0]!.path, "/v1/models");
  });

  test("a server that listens at ::1 only is found, and its address is told, because the entry needs it", async () => {
    await using server = await serve(json(200, { data: [{ id: "m" }] }));
    const usual = "http://127.0.0.1:1/v1";
    const found = await available({ env: {}, addresses: { ...NOWHERE, vllm: [usual, `${server.url}/v1`], lmstudio: [`${server.url}/v1`, usual] } });
    const of = (id: string) => found.find(({ service }) => service === id);
    assert.deepEqual(of("vllm"), { service: "vllm", state: "ready", address: `${server.url}/v1`, models: [{ id: "m", runsOn: "unknown" }] });
    assert.deepEqual(of("lmstudio"), { service: "lmstudio", state: "ready", models: [{ id: "m", runsOn: "unknown" }] });
  });

  test("a slow or an endless list is given up, and nobody waits longer than for one", async () => {
    const endless: Answer = (response) => { response.writeHead(200, { "content-type": "application/json" }); response.write(`{"data":[${"[],".repeat(400_000)}`); };
    const drops: Answer = (response) => { response.writeHead(200, { "content-type": "application/json" }); const drip = setInterval(() => response.write(" "), 20); response.on("close", () => { clearInterval(drip); }); };
    await using large = await serve(endless);
    await using slow = await serve(drops);
    const begun = Date.now();
    const found = await look({}, { ollama: `${large.url}/v1`, vllm: `${slow.url}/v1`, lmstudio: `${slow.url}/v1` }, 400);
    assert.ok(Date.now() - begun < 1_200);
    assert.deepEqual(states(found, "vllm", "lmstudio", "llamacpp"), ["no_answer", "no_answer", "not_running"]);
    assert.notEqual(found.get("ollama")!.state, "ready");
    await large.hungUp;
  });

  test("another program on the port is not taken for the server, and a silent one is told apart", async () => {
    const page: Answer = (response) => { response.writeHead(200, { "content-type": "text/html" }).end("<title>My wiki</title>"); };
    const others: Answer[] = [page, json(404, {}), json(200, { data: "x" }), json(200, []), json(200, null), json(200, { data: [{ name: 1 }] }), (response) => { response.writeHead(302, { location: "https://example.org/v1/models" }).end(); }];
    for (const answer of others) {
      await using server = await serve(answer);
      assert.deepEqual(states(await look({}, { vllm: `${server.url}/v1` }), "vllm"), ["not_running"]);
    }
    await using silent = await serve(() => {});
    assert.deepEqual(states(await look({}, { vllm: `${silent.url}/v1` }, 80), "vllm"), ["no_answer"]);
  });

  test("a client counts as there when its program is, and it is never started to find out", async () => {
    const bin = join(folder, "bin");
    mkdirSync(bin);
    const trace = join(folder, "started");
    writeFileSync(join(bin, "claude"), `#!/bin/sh\ntouch '${trace}'\n`);
    chmodSync(join(bin, "claude"), 0o755);
    writeFileSync(join(bin, "codex"), "no program");
    const found = await look({ PATH: `:relative:${bin}` });
    assert.deepEqual(states(found, "claude-agent", "codex"), ["not_checked", "not_installed"]);
    assert.throws(() => rmSync(trace), "the program was started");
  });
});

describe("the state of one entry under [models]", () => {
  const entry = (more: object): ModelConfig => ({ provider: "openai-chat", model: "m", ...more }) as ModelConfig;
  test("follows its own variable and address", () => {
    const env = { MINE: KEY };
    assert.equal(stateOf(entry({ service: "google", api_key_env: "MINE" }), env), "ready");
    assert.equal(stateOf(entry({ service: "google" }), env), "key_missing");
    assert.equal(stateOf(entry({ service: "azure" }), env), "address_missing");
    assert.equal(stateOf(entry({ service: "azure", base_url: "https://my-lab.openai.azure.com/openai/v1", api_key_env: "MINE" }), env), "ready");
    assert.equal(stateOf(entry({ base_url: "https://models.example.net/v1" }), env), "ready");
    assert.equal(stateOf(entry({}), env), "key_missing");
    // Whether it runs is seen only by asking it.
    assert.equal(stateOf(entry({ service: "ollama" }), env), "not_checked");
  });
});

describe("the models of a service, on request", () => {
  const at = (url: string, more: object = {}): ModelConfig => ({ provider: "openai-chat", model: "m", base_url: `${url}/v1`, api_key_env: "MINE", ...more }) as ModelConfig;
  test("come from its own list, with the key in the usual place and nothing else", async () => {
    await using server = await serve(json(200, { data: [{ id: "a" }, { id: "b" }] }));
    assert.deepEqual(await listModels(at(server.url), { env: { MINE: KEY } }), { ok: true, models: ["a", "b"] });
    assert.deepEqual([server.seen[0]!.path, server.seen[0]!.headers.authorization], ["/v1/models", `Bearer ${KEY}`]);
    await using google = await serve(json(200, { models: [{ name: "models/gemini-helium" }] }));
    assert.deepEqual(await listModels(at(google.url, { provider: "gemini" }), { env: { MINE: KEY } }), { ok: true, models: ["gemini-helium"] });
    assert.equal(google.seen[0]!.headers["x-goog-api-key"], KEY);
    await using claude = await serve(json(200, { data: [{ id: "claude-opus-5-6", type: "model" }], has_more: false }));
    assert.ok((await listModels(at(claude.url, { provider: "anthropic", base_url: claude.url }), { env: { MINE: KEY } })).ok);
    assert.deepEqual([claude.seen[0]!.path, claude.seen[0]!.headers["x-api-key"], claude.seen[0]!.headers["anthropic-version"]], ["/v1/models?limit=1000", KEY, "2023-06-01"]);
  });

  test("fail as data, without the key and without following a redirect", async () => {
    const echo: Answer = (response, seen) => json(401, { error: { message: `bad ${String(seen.headers.authorization)}`, code: "invalid_api_key" } })(response, seen);
    await using server = await serve(echo);
    const refused = await listModels(at(server.url), { env: { MINE: KEY } });
    assert.ok(!refused.ok && refused.failure.kind === "auth" && refused.failure.status === 401);
    assert.ok(!JSON.stringify(refused).includes(KEY));
    for (const [answer, kind] of [[json(200, { hello: 1 }), "malformed_output"], [((response) => { response.writeHead(302, { location: "https://example.org" }).end(); }) as Answer, "transport"]] as const) {
      await using other = await serve(answer);
      const failed = await listModels(at(other.url), { env: { MINE: KEY } });
      assert.ok(!failed.ok && failed.failure.kind === kind, JSON.stringify(failed));
    }
    // The key of a service does not go to another address.
    await using stranger = await serve(json(200, { data: [] }));
    for (const service of ["google", "azure"]) {
      const wrong = await listModels(at(stranger.url, { service }), { env: { MINE: KEY } });
      assert.ok(!wrong.ok && wrong.failure.kind === "invalid_request" && stranger.seen.length === 0, service);
    }
    await using silent = await serve(() => {});
    const late = await listModels(at(silent.url), { env: { MINE: KEY }, waitMs: 80 });
    assert.ok(!late.ok && late.failure.kind === "timeout");
  });
});
