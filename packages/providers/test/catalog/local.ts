// SPDX-License-Identifier: AGPL-3.0-only

// What servers on a person's own machine really answer. With a server running,
//   bun packages/providers/test/catalog/local.ts <service> <address> <model>
// asks it everything below and keeps its answers in recorded/<service>.json, byte for byte except for one date. local.test.ts replays them.

// For a service elsewhere that documents use without a key, `once <service> <model>` sends one single request, "object".

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Collected, type ModelConfig, type ModelRequest, available, collect, createProvider, respond } from "../../src/index.ts";

export interface Exchange { name: string; path: string; body: unknown; status: number; type: string; text: string }
export interface Recording { service: string; model: string; version: string; date: string; exchanges: Exchange[] }

const closed = (properties: object) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const ask: ModelRequest = { system: "Answer in one short sentence.", messages: [{ role: "user", text: "What is the capital of France?" }], maxOutput: 600 };
const read: ModelRequest = { system: "You read sources with the tool `read`. Always call it first, and never answer without it.", messages: [{ role: "user", text: "Call the tool `read` with the source smith2020." }], maxOutput: 600, tools: [{ name: "read", description: "Read a source", parameters: closed({ source: { type: "string" } }) }] };

export const CASES: readonly [name: string, request: ModelRequest, more?: Partial<ModelConfig>][] = [
  ["text", ask],
  ["object", { ...ask, output: { name: "answer", schema: closed({ city: { type: "string" }, sure: { type: "boolean" } }) } }],
  ["tools through the schema", read],
  ["native tools", read, { capabilities: { tools: true, structured_output: "none" } }],
  ["cut by the limit", { ...ask, messages: [{ role: "user", text: "Write ten long sentences about rivers." }], maxOutput: 12 }],
  ["effort", { ...ask, effort: "low" }],
  ["unknown model", ask, { model: "no-such-model" }],
  // Longer than the window that the server was started with, and shorter than the one that the entry declares.
  ["a prompt longer than the window", { ...ask, messages: [{ role: "user", text: `${"The river flows to the sea. ".repeat(900)}What is the capital of France?` }] }],
];

export const configOf = (service: string, model: string, base_url: string, more: Partial<ModelConfig> = {}): ModelConfig => ({ provider: "openai-chat", service, model, base_url, ...more });
export const run = (config: ModelConfig, request: ModelRequest): Promise<Collected> => collect(respond(createProvider(config, { env: {} }), request, { retry: { maxRetries: 0 } }));

/** `send` in the place of the network. What it is asked is what would have left this computer. */
export async function through<T>(send: typeof fetch, work: () => Promise<T>): Promise<T> {
  const network = globalThis.fetch;
  globalThis.fetch = send;
  try {
    return await work();
  } finally {
    globalThis.fetch = network;
  }
}

async function once(service: string, model: string): Promise<void> {
  const exchanges: Exchange[] = [];
  const network = globalThis.fetch;
  const send = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (exchanges.length > 0) throw new Error("one request is all that was agreed");
    const exchange: Exchange = { name: "object", path: new URL(String(url)).pathname, body: JSON.parse(String(init!.body)), status: 0, type: "", text: "" };
    exchanges.push(exchange);
    const answer = await network(url, init);
    Object.assign(exchange, { status: answer.status, type: answer.headers.get("content-type") ?? "", text: await answer.text() });
    return new Response(exchange.text, answer);
  };
  const [, request] = CASES.find(([label]) => label === "object")!;
  try {
    console.log(JSON.stringify(await through(send as typeof fetch, () => run({ provider: "openai-chat", service, model }, request))).slice(0, 1_500));
  } finally {
    keep({ service, model, version: "", date: new Date().toISOString().slice(0, 10), exchanges });
  }
}

function keep(recording: Recording): void {
  const folder = new URL("recorded/", import.meta.url);
  mkdirSync(folder, { recursive: true });
  writeFileSync(new URL(`${recording.service}.json`, folder), `${JSON.stringify(recording, null, 1)}\n`);
}

async function record(service: string, address: string, model: string, version: string): Promise<void> {
  const exchanges: Exchange[] = [];
  let name = "";
  const between = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const answer = await fetch(address + request.url, { method: request.method!, headers: { "content-type": "application/json" }, ...(body !== "" && { body }) });
    // The time a model was fetched says something about the machine, and nothing else here does.
    const [text, type] = [(await answer.text()).replaceAll(/"modified_at":"[^"]+"/g, '"modified_at":"2026-01-01T00:00:00Z"'), answer.headers.get("content-type") ?? ""];
    exchanges.push({ name, path: request.url!, body: body === "" ? null : JSON.parse(body), status: answer.status, type, text });
    response.writeHead(answer.status, { "content-type": type }).end(text);
  });
  await new Promise<void>((done) => { between.listen(0, "127.0.0.1", done); });
  const base = `http://127.0.0.1:${(between.address() as AddressInfo).port}/v1`;
  for (const [label, request, more] of CASES) {
    name = label;
    console.log(label, JSON.stringify(await run(configOf(service, model, base, more), request)).slice(0, 600));
  }
  name = "list";
  console.log(name, JSON.stringify((await available({ env: {}, addresses: { [service]: base } })).find((found) => found.service === service)));
  between.close();
  between.closeAllConnections();
  keep({ service, model, version, date: new Date().toISOString().slice(0, 10), exchanges });
}

if (import.meta.main) {
  const [service, address, model, version] = process.argv.slice(2);
  if (service === "once") await once(address!, model!);
  else await record(service!, address!, model!, version ?? "unknown");
}
