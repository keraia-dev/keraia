// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { type Socket, createServer } from "node:net";
import { after } from "node:test";
import { SERVICES, askClient, clientVersion, listModels } from "@keraia/providers";
import { claudeSays, programs } from "./programs.ts";
import { A_KEY, CLAUDE, GEMINI, OPUS, assertAbsent, computer, ollama, room, test } from "./support.ts";

/** Writes down what anybody wants of it, and lets nobody through. */
async function proxy(): Promise<{ url: string; heard: string[] }> {
  const heard: string[] = [];
  const server = createServer((socket: Socket) => {
    socket.on("error", () => {});
    socket.once("data", (bytes) => { heard.push(bytes.toString("latin1").split("\r\n")[0]!); socket.end("HTTP/1.1 502 No\r\n\r\n"); });
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  after(() => { server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, heard };
}

test("SETTINGS-13 looking, listing and previewing ask nobody but servers on this computer; a question asks one service once", async () => {
  const { url, heard } = await proxy();
  const names = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY"];
  const before = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) process.env[name] = url;
  try {
    const has = programs();
    has.put("claude", claudeSays("claude.ai"));
    has.put("codex", "exit 0");
    const local = await ollama([{ name: "example-new:30b" }]);
    const keys = Object.fromEntries(SERVICES.flatMap(({ keyVariable }) => (keyVariable === null ? [] : [[keyVariable, A_KEY]])));
    const one = await room({ world: { ...computer({ local: { ollama: local.url } }), env: { ...has.env, ...keys }, askClient, clientVersion, listModels } });
    for (let round = 0; round < 2; round++) {
      await one.settings();
      const { services } = (await one.client.call("listServices")).ok();
      assert.deepEqual(services.filter(({ connection }) => connection === "agent").map(({ state }) => state), ["not_checked", "not_checked"]);
      assert.equal(services.find(({ service }) => service === "google")!.state, "ready");
      await one.shown({ generator: OPUS, extractor: { use: "service", service: "ollama", model: "example-new:30b" }, checker: CLAUDE, auditor: GEMINI });
    }
    assert.deepEqual([heard, has.starts()], [[], []]);
    assert.ok(local.requests.length > 0 && local.requests.every(({ path }) => path === "/api/tags"));

    // The same ears hear a question that a person has asked: one request, to the address of the catalogue.
    const { service } = (await one.client.call("askService", { params: { service: "google" }, body: {} })).ok();
    assert.equal(service.state, "unreachable");
    assert.deepEqual(heard, ["CONNECT generativelanguage.googleapis.com:443 HTTP/1.1"]);
    (await one.client.call("askService", { params: { service: "nobody" }, body: {} })).refused("not_found");
    assert.equal((await one.client.call("askService", { params: { service: "ollama" }, body: {} })).ok().service.models[0]!.model, "example-new:30b");
    assert.equal(heard.length, 1);
    assertAbsent([A_KEY], heard, service, one.seams.log.entries);
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
