// SPDX-License-Identifier: AGPL-3.0-only

// The answers of real servers, replayed. local.ts recorded them. Each answers the request that we would send today:
// if ours changes, the comparison fails, and the server has to be asked again.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { type Collected, available, problemOf, serviceOf } from "../../src/index.ts";
import { serve } from "../support/server.ts";
import { CASES, type Recording, configOf, run, through } from "./local.ts";

for (const service of ["ollama", "llamacpp"]) {
  describe(`recorded answers of ${service}`, () => {
    const recording = JSON.parse(readFileSync(new URL(`recorded/${service}.json`, import.meta.url), "utf8")) as Recording;
    const replay = async (name: string): Promise<Collected> => {
      const [, request, more] = CASES.find(([label]) => label === name)!;
      const exchange = recording.exchanges.find((one) => one.name === name)!;
      await using server = await serve((response) => { response.writeHead(exchange.status, { "content-type": exchange.type }).end(exchange.text); });
      const result = await run(configOf(service, recording.model, `${server.url}/v1`, more), request);
      assert.deepEqual([server.seen[0]!.path, server.seen[0]!.body], [exchange.path, exchange.body], "another request than the recorded one");
      return result;
    };
    const answered = async (name: string) => {
      const result = await replay(name);
      assert.ok(result.ok, `${name}: ${JSON.stringify(result)}`);
      return result;
    };

    test("the entry says that it rests on them", () => {
      assert.deepEqual([serviceOf(service)!.checked.how, serviceOf(service)!.checked.date], ["live", recording.date]);
    });

    test("a text, with its usage and the name of the model", async () => {
      for (const name of ["text", "effort"]) {
        const { response, usage } = await answered(name);
        assert.ok(response.text.includes("Paris") && response.stop === "end", response.text);
        assert.equal(response.model, recording.model);
        assert.ok(usage!.input > 5 && usage!.output > 0);
      }
    });

    test("an object of the given shape", async () => {
      const { response } = await answered("object");
      assert.deepEqual(Object.keys(JSON.parse(response.text) as object).sort(), ["city", "sure"]);
    });

    // What a model does here is its own affair. In this recording the small one at Ollama answered through the schema without a call.
    test("a call of a tool, natively and through the schema", async () => {
      const calls = async (name: string) => (await answered(name)).response.toolCalls.map((call) => [call.name, String((call.arguments as { source: unknown }).source).toLowerCase()]);
      assert.deepEqual(await calls("native tools"), [["read", "smith2020"]]);
      assert.deepEqual(await calls("tools through the schema"), service === "ollama" ? [] : [["read", "smith2020"]]);
      for (const [name, stop] of [["native tools", "tool_use"], ["tools through the schema", service === "ollama" ? "end" : "tool_use"]] as const) assert.equal((await answered(name)).response.stop, stop);
    });

    test("an answer that the limit cut off is not taken for a whole one", async () => {
      assert.equal((await answered("cut by the limit")).response.stop, "length");
    });

    test("a model that it does not have, in words that a person understands", async () => {
      const result = await replay("unknown model");
      if (service === "llamacpp") assert.ok(result.ok && result.response.model === recording.model, "it answers with the only model it has, and says so");
      else assert.ok(!result.ok && problemOf(result.error, { service }) === "model_unknown", JSON.stringify(result));
    });

    test("a prompt that does not fit is an error, whether the server says so or cuts it", async () => {
      const result = await replay("a prompt longer than the window");
      assert.ok(!result.ok && ["invalid_request", "context_overflow", "malformed_output"].includes(result.error.kind), JSON.stringify(result));
    });

    test("the list of its models", async () => {
      const { path, status, type, text } = recording.exchanges.find(({ name }) => name === "list")!;
      await using server = await serve((response, seen) => { response.writeHead(seen.path === path ? status : 404, { "content-type": type }).end(text); });
      const found = (await available({ env: {}, addresses: { [service]: `${server.url}/v1` } })).find((one) => one.service === service)!;
      assert.equal(found.state, "ready");
      assert.deepEqual(found.models, [service === "ollama" ? { id: recording.model, runsOn: "this_computer", tools: true } : { id: recording.model, runsOn: "unknown" }]);
    });
  });
}

describe("the recorded answer of OVHcloud to one anonymous request", () => {
  const { model, date, exchanges: [exchange, ...others] } = JSON.parse(readFileSync(new URL("recorded/ovhcloud.json", import.meta.url), "utf8")) as Recording;

  test("answers the request that we would send today, without a key, and is read whole", async () => {
    const sent: { url: string; headers: Headers; body: unknown }[] = [];
    const replay = (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), headers: new Headers(init!.headers), body: JSON.parse(String(init!.body)) });
      return Promise.resolve(new Response(exchange!.text, { status: exchange!.status, headers: { "content-type": exchange!.type } }));
    };
    const result = await through(replay as typeof fetch, () => run({ provider: "openai-chat", service: "ovhcloud", model }, CASES.find(([name]) => name === "object")![1]));
    assert.equal(others.length, 0);
    assert.deepEqual([sent.length, sent[0]!.url, sent[0]!.body], [1, `https://oai.endpoints.kepler.ai.cloud.ovh.net${exchange!.path}`, exchange!.body]);
    assert.deepEqual([...sent[0]!.headers.keys()].sort(), ["accept", "content-type", "user-agent"]);
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual([JSON.parse(result.response.text), result.response.stop, result.response.model], [{ city: "Paris", sure: true }, "end", model]);
    assert.deepEqual(result.usage, { input: 23, output: 61, cacheRead: 64, cacheWrite: 0 });
    assert.deepEqual([serviceOf("ovhcloud")!.checked.how, serviceOf("ovhcloud")!.checked.date], ["live", date]);
  });
});
