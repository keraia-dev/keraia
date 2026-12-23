// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { Service, ServiceList } from "../../src/contract/index.ts";
import { type Room, type TestWorld, computer, json, ollama, room, standIn, test } from "./support.ts";

const list = async ({ client }: Room): Promise<ServiceList> => (await client.call("listServices")).ok();
const of = ({ services }: ServiceList, id: string): Service => services.find(({ service }) => service === id)!;
/** Lets the two seconds pass that a silent server is given, once it was asked. */
async function patiently<T>(one: Room, isAsked: () => boolean, asking: Promise<T>): Promise<T> {
  for (let left = 1_000; !isAsked(); left--) { assert.ok(left > 0); await new Promise((resolve) => { setTimeout(resolve, 2); }); }
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  one.seams.clock.advance(1_999);
  one.seams.clock.advance(1);
  return asking;
}

test("SETTINGS-14 whatever listens on a port of this computer, the list comes with the others complete", async () => {
  const elsewhere = await ollama([{ name: "trap" }]);
  const endless = "x".repeat(64 * 1024);
  const strangers: [what: string, server: Awaited<ReturnType<typeof standIn>>, state: string][] = [
    ["silent", await standIn(() => {}), "no_answer"],
    ["a byte and then nothing", await standIn((_request, response) => { response.writeHead(200, { "content-type": "application/json" }); response.write("{"); }), "no_answer"],
    ["another web server", await standIn((_request, response) => { response.writeHead(200, { "content-type": "text/html" }).end("<html></html>"); }), "not_running"],
    ["another form", await standIn((_request, response) => json(response, { models: "many" })), "not_running"],
    ["somebody who sends us on", await standIn((_request, response) => { response.writeHead(302, { location: `${new URL(elsewhere.url).origin}/api/tags` }).end(); }), "not_running"],
    ["one without end", await standIn((_request, response) => { response.writeHead(200, { "content-type": "application/json" }); response.write('{"models":["'); const more = (): void => { while (!response.destroyed && response.write(endless)); if (!response.destroyed) response.once("drain", more); }; more(); }), "not_running"],
  ];
  const beside = await standIn((_request, response) => json(response, { data: [{ id: "example-local" }] }));
  for (const [what, server, state] of strangers) {
    const one = await room({ world: computer({ local: { ollama: server.url, lmstudio: beside.url }, env: { OLLAMA_HOST: elsewhere.url } }) });
    const asked = beside.requests.length;
    const asking = list(one);
    const found = state === "no_answer" ? await patiently(one, () => server.requests.length > 0 && beside.requests.length > asked, asking) : await asking;
    assert.deepEqual([of(found, "ollama").state, of(found, "ollama").models], [state, []], what);
    assert.deepEqual(of(found, "lmstudio").models.map(({ model, runsOn }) => [model, runsOn]), [["example-local", "unknown"]], what);
    assert.ok(server.requests.every(({ headers }) => headers["authorization"] === undefined));
  }
  assert.equal(elsewhere.requests.length, 0, "neither a redirect nor the environment leads anywhere");
});

test("SETTINGS-14 names that nobody could choose are left out, and thousands of others are not", async () => {
  const many = Array.from({ length: 5_000 }, (_, at) => ({ name: `example-${at}:8b` }));
  const foreign = [{ name: "evil\u001b[2Jname" }, { name: "two words" }, { name: "" }, { name: "\u202eabc" }, { name: "x".repeat(201) }, { name: "example-1:8b" }];
  const server = await ollama([...foreign, ...many]);
  const one = await room({ world: computer({ local: { ollama: server.url } }) });
  assert.deepEqual(of(await list(one), "ollama").models.map(({ model }) => model).sort(), many.map(({ name }) => name).sort());
});

test("SETTINGS-14 twenty clients at once share one look", async () => {
  const waiting: (() => void)[] = [];
  const server = await standIn((_request, response) => { waiting.push(() => json(response, { models: [{ name: "example:8b" }] })); });
  const one = await room({ world: computer({ local: { ollama: server.url } }) });
  const all = Array.from({ length: 20 }, () => list(one));
  for (let left = 1_000; waiting.length === 0; left--) { assert.ok(left > 0); await new Promise((resolve) => { setTimeout(resolve, 2); }); }
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  for (const answer of waiting) answer();
  for (const found of await Promise.all(all)) assert.equal(of(found, "ollama").state, "ready");
  assert.equal(server.requests.length, 1);
});

test("SETTINGS-14 a server that listens at the other address of this computer gets it into its entry", async () => {
  const server = await standIn((_request, response) => json(response, { models: [{ name: "example:8b" }] }), "::1");
  const world: TestWorld = computer({ local: { ollama: ["http://127.0.0.1:9/v1", server.url] } });
  const one = await room({ world });
  const roles = { extractor: { use: "service", service: "ollama", model: "example:8b" } } as const;
  const shown = await one.choose(roles);
  assert.equal(shown.changes.find(({ name }) => name === "models.ollama.base_url")?.value, JSON.stringify(server.url));
  assert.deepEqual(shown.destinations, []);
  const { setup } = await one.settings();
  assert.deepEqual([setup.entries[0]!.state, setup.entries[0]!.endpoint, setup.entries[0]!.host], ["ready", "local", new URL(server.url).host]);
});
