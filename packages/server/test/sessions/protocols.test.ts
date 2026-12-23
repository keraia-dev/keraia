// SPDX-License-Identifier: AGPL-3.0-only

// The real loop with the real adapters. The vendors are ours, and what is looked at is what they are sent in the next
// request: a call, its arguments and its result have to be of one piece there, and what a vendor signed has to come back
// as it was. The servers for `gemini` and `openai-responses` refuse a history that the documentation does not allow.

import assert from "node:assert/strict";
import { after } from "node:test";
import { type ModelConfig, createProvider } from "@keraia/providers";
import * as google from "../../../providers/test/protocols/google.ts";
import * as responses from "../../../providers/test/protocols/openai.ts";
import type { Seen, TestServer } from "../../../providers/test/support/server.ts";
import { type Protocol, type Said, anthropic, openai, sse, vendor } from "../model/wire.ts";
import { type Scene, ended, scene, test } from "./support.ts";

type Json = Record<string, any>;
interface Asked { id: string; name: string; json: string }
/** As the server of a vendor reads a request. */
interface History { calls: [id: string, name: string, given: unknown][]; results: [id: string, text: string][] }
interface Vendor {
  config(url: string): ModelConfig;
  /** Answers with these calls, and then with a text. */
  serve(calls: readonly Asked[]): Promise<TestServer>;
  read(body: Json): History;
}

const KEYS = { ANTHROPIC_API_KEY: "sk-ant-INVENTED", OPENAI_API_KEY: "sk-INVENTED", GEMINI_API_KEY: "AIza-INVENTED" };
const GEMINI: ModelConfig = { provider: "gemini", model: "gemini-helium" };
const RESPONSES: ModelConfig = { provider: "openai-responses", model: "gpt-6.2-sol", api_key_env: "OPENAI_API_KEY" };

const closed = async (server: Promise<TestServer>): Promise<TestServer> => {
  const started = await server;
  after(() => started[Symbol.asyncDispose]());
  return started;
};
/** What a server says it has read. With less than the prompt must have, the answer counts as one to a prompt that was cut. */
const READ = 9_000;
const says = (protocol: Protocol, said: Said) => sse(JSON.parse(JSON.stringify(protocol.events(said)), (key, value: unknown) => (key === "input_tokens" || key === "prompt_tokens" ? READ : value)));
const googleSays = (parts: readonly object[]) => google.says(google.stop(parts, "STOP", { usageMetadata: { promptTokenCount: READ, candidatesTokenCount: 7, thoughtsTokenCount: 30, totalTokenCount: READ + 37 } }));
const responseSays = (items: readonly Json[]) => responses.says(items, { usage: { ...responses.usage, input_tokens: READ, total_tokens: READ + 37 } });

const older = (protocol: Protocol, read: Vendor["read"]): Vendor => ({
  config: protocol.config, read,
  serve: (calls) => vendor(says(protocol, { text: "Looking.", calls, stop: protocol.words.calls }), says(protocol, { text: "Done.", stop: protocol.words.end })),
});

const VENDORS: Record<string, Vendor> = {
  anthropic: older(anthropic, ({ messages }) => {
    const blocks = (messages as Json[]).flatMap(({ content }) => (Array.isArray(content) ? content as Json[] : []));
    const words = (content: unknown) => (typeof content === "string" ? content : (content as Json[]).map(({ text }) => text).join(""));
    return {
      calls: blocks.flatMap(({ type, id, name, input }): History["calls"] => (type === "tool_use" ? [[id, name, input]] : [])),
      results: blocks.flatMap(({ type, tool_use_id: id, content }): History["results"] => (type === "tool_result" ? [[id, words(content)]] : [])),
    };
  }),
  "openai-chat": older(openai, ({ messages }) => ({
    calls: (messages as Json[]).flatMap(({ tool_calls = [] }) => (tool_calls as Json[]).map(({ id, function: { name, arguments: json } }): History["calls"][number] => [id, name, JSON.parse(json)])),
    results: (messages as Json[]).flatMap(({ role, tool_call_id: id, content }): History["results"] => (role === "tool" ? [[id, content]] : [])),
  })),
  "openai-responses": {
    config: (url) => ({ ...RESPONSES, base_url: `${url}/v1` }),
    serve: (calls) => closed(responses.openai(
      responseSays([responses.reasoning("First I look."), ...calls.map(({ id, name, json }) => responses.call(id, { call_id: id, name, arguments: json }))]),
      responseSays([responses.message("Done.")]),
    )),
    read: ({ input }) => ({
      calls: (input as Json[]).flatMap(({ type, call_id: id, name, arguments: json }): History["calls"] => (type === "function_call" ? [[id, name, JSON.parse(json)]] : [])),
      results: (input as Json[]).flatMap(({ type, call_id: id, output }): History["results"] => (type === "function_call_output" ? [[id, output]] : [])),
    }),
  },
  gemini: {
    config: (url) => ({ ...GEMINI, base_url: `${url}/v1beta`, api_key_env: "GEMINI_API_KEY" }),
    // Google sends arguments as an object, so they cannot be broken JSON. They can still be none that the tool takes.
    serve: (calls) => closed(google.google([
      googleSays(calls.map(({ id, name, json }, index) => ({ functionCall: { id, name, args: isJson(json) ? JSON.parse(json) : {} }, ...(index === 0 && { thoughtSignature: "U0lH" }) }))),
      googleSays([{ text: "Done." }]),
    ])),
    read: ({ contents }) => {
      const parts = (contents as Json[]).flatMap(({ parts: own }) => own as Json[]);
      return {
        calls: parts.flatMap(({ functionCall: call }): History["calls"] => (call ? [[call.id, call.name, call.args]] : [])),
        results: parts.flatMap(({ functionResponse: result }): History["results"] => (result ? [[result.id, String(result.response.output ?? result.response.error)]] : [])),
      };
    },
  },
};
const isJson = (text: string): boolean => { try { JSON.parse(text); return true; } catch { return false; } };

/** A scene with this generator. The other models have their scripts. */
async function sceneWith(config: ModelConfig): Promise<Scene> {
  const provider = createProvider(config, { env: KEYS });
  return scene({
    settings: (given) => ({ ...given, models: { ...given.models, gen: config } }),
    wrap: (scripted) => ({ ...scripted, open: (name) => (name === "gen" ? provider : scripted.open(name)) }),
  });
}

async function whole(server: TestServer, config: ModelConfig, look: (run: Scene) => void = () => {}): Promise<readonly Seen[]> {
  const run = await sceneWith(config);
  const session = await run.create();
  await run.say(session, "Go.");
  await run.rests(session, "idle");
  look(run);
  await ended(run);
  return server.seen;
}

for (const [name, { config, serve, read }] of Object.entries(VENDORS)) {
  test(`a broken call before a good one: in the next request each has its own name, arguments and result (${name})`, async () => {
    const server = await serve([{ id: "broken", name: "search", json: '{"query": ' }, { id: "good", name: "find", json: '{"query":"gain"}' }]);
    const seen = await whole(server, config(server.url));
    assert.equal(seen.length, 2);
    const { calls, results } = read(seen[1]!.body);
    assert.deepEqual(calls, [["broken", "search", {}], ["good", "find", { query: "gain" }]]);
    const told = new Map(results);
    assert.deepEqual([...told.keys()].sort(), ["broken", "good"]);
    assert.match(told.get("broken")!, name === "gemini" ? /The arguments of search do not fit/ : /The arguments are not valid JSON\. Nothing ran\./);
    assert.match(told.get("good")!, /Nothing was found\./);
  });
}

test("Google gets its signatures and thoughts back unchanged from the ledger, step after step", async () => {
  const first = [
    { text: "First I look.", thought: true }, { text: "Looking.", thoughtSignature: "VEVYVA==" },
    { functionCall: { id: "c-1", name: "search", args: { query: "dense" } }, thoughtSignature: "T05F" }, { functionCall: { id: "c-2", name: "find", args: { query: "gain" } } },
  ];
  // Without a word and without an ID of its own, as models before Gemini 3 call.
  const second = [{ functionCall: { name: "find", args: { query: "loss" } }, thoughtSignature: "VFdP" }];
  const server = await closed(google.google([googleSays(first), googleSays(second), googleSays([{ text: "Done." }])]));
  const seen = await whole(server, VENDORS["gemini"]!.config(server.url));
  const turnsOf = ({ body }: Seen) => (body["contents"] as Json[]).filter(({ role }) => role === "model").map(({ parts }) => parts as unknown);
  assert.equal(seen.length, 3);
  assert.deepEqual(turnsOf(seen[1]!), [first]);
  assert.deepEqual(turnsOf(seen[2]!), [first, [{ ...second[0]!, functionCall: { ...second[0]!.functionCall, id: "call-0" } }]]);
});

test("a Responses server gets its reasoning items back unchanged from the ledger, step after step", async () => {
  const { call, message, reasoning } = responses;
  const first = [reasoning("First I look.", { encrypted_content: "ENC-1" }), message("Looking.", { phase: "commentary" }), call("one", { name: "search", arguments: '{"query":"dense"}' }), call("two", { name: "find", arguments: '{ "query" : "gain" }' })];
  const second = [reasoning("", { id: "rs_2", encrypted_content: "ENC-2" }), call("three", { name: "find", arguments: '{"query":"loss"}' })];
  const server = await closed(responses.openai(responseSays(first), responseSays(second), responseSays([message("Done.")])));
  const seen = await whole(server, VENDORS["openai-responses"]!.config(server.url));
  const turnsOf = ({ body }: Seen) => (body["input"] as Json[]).filter(({ type, role }) => role !== "user" && type !== "function_call_output");
  assert.equal(seen.length, 3);
  assert.deepEqual(turnsOf(seen[1]!), first);
  assert.deepEqual(turnsOf(seen[2]!), [...first, ...second]);
});

test("a deployment is asked for by its alias, and the ledger holds the model that answered and nothing of the alias", async () => {
  const alias = "arn:aws:bedrock:eu-central-1:000000000000:application-inference-profile/writer";
  const server = await closed(responses.openai(responseSays([responses.reasoning("First I look."), responses.message("Done.")])));
  const seen = await whole(server, { ...VENDORS["openai-responses"]!.config(server.url), alias }, (run) => {
    assert.deepEqual(run.of("model.responded").map(({ data }) => (data.outcome === "ok" ? [data.model, data.family] : data.error)), [["gpt-6.2-sol", "openai/gpt"]]);
    assert.equal(run.of("config.recorded").at(-1)!.data.config.models["gen"]!.model, "gpt-6.2-sol");
    assert.ok(!JSON.stringify(run.events()).includes("inference-profile"));
  });
  assert.deepEqual(seen.map(({ body }) => body["model"]), [alias]);
});
