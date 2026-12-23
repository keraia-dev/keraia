// SPDX-License-Identifier: AGPL-3.0-only

// Started by proxy.test.ts with a proxy in the environment, which Bun reads when it starts. Asks a server on this
// computer through every adapter, and one elsewhere, and prints what came back.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type ModelConfig, available, collect, createProvider, listModels, respond } from "../../src/index.ts";

const paths: string[] = [];
const here = createServer((request, response) => { paths.push(request.url!); response.writeHead(418, { "content-type": "application/json" }).end('{"error":{"message":"here"}}'); });
const listen = (host: string) => new Promise<number>((done) => { here.listen(0, host, () => { done((here.address() as AddressInfo).port); }); });
const ask = async (config: object): Promise<string> => {
  const provider = createProvider({ model: "m", api_key_env: "K", ...config } as ModelConfig, { env: { K: "a-key-for-tests-0123" } });
  const result = await collect(respond(provider, { system: "", messages: [{ role: "user", text: "a private text" }], maxOutput: 10 }, { retry: { maxRetries: 0 } }));
  return result.ok ? "ok" : `${result.error.status ?? result.error.kind}`;
};

const port = await listen("127.0.0.1");
const results: Record<string, string> = {};
for (const provider of ["anthropic", "openai-chat", "openai-responses", "gemini"]) results[provider] = await ask({ provider, base_url: `http://127.0.0.1:${port}` });
for (const host of ["localhost", "LOCALHOST.", "127.1", "0x7f000001", "[::ffff:127.0.0.1]"]) results[host] = await ask({ provider: "openai-chat", base_url: `http://${host}:${port}` });
await listModels({ provider: "openai-chat", model: "m", base_url: `http://127.0.0.1:${port}/v1` }, { env: {} });
await available({ env: {}, addresses: { ollama: `http://127.0.0.1:${port}/v1`, lmstudio: `http://127.0.0.1:${port}/v1`, llamacpp: `http://127.0.0.1:${port}/v1`, vllm: `http://127.0.0.1:${port}/v1` } });
for (const host of ["models.invalid", "localhost.models.invalid", "127.0.0.1.models.invalid"]) results[host] = await ask({ provider: "openai-chat", base_url: `http://${host}/v1` });
await new Promise((done) => { here.closeAllConnections(); here.close(done); });
const second = await listen("::1");
results["[::1]"] = await ask({ provider: "openai-chat", base_url: `http://[::1]:${second}` });
here.closeAllConnections();
here.close();
console.log(JSON.stringify({ results, paths }));
