// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { FauxScript } from "@keraia/providers";
import type { RoleChoices } from "../../src/contract/index.ts";
import { type Stage, computer, ollama, room, stage, test } from "./support.ts";

const NAME = "example-new:30b";
const roles: RoleChoices = { generator: { use: "service", service: "ollama", model: NAME } };
const words = (): FauxScript => Array.from({ length: 6 }, () => ({ steps: [{ text: "ok" }] }));

test("SETTINGS-15 a model that a local server passes on is a destination, and a name that says so is enough", async () => {
  const server = await ollama([{ name: NAME, remote_host: "https://example.com" }, { name: "example-large:120b-cloud" }, { name: "stays:8b" }]);
  const one = await room({ world: computer({ local: { ollama: server.url } }) });
  const { services } = (await one.client.call("listServices")).ok();
  assert.deepEqual(services.find(({ service }) => service === "ollama")!.models.map(({ model, runsOn }) => [model, runsOn]), [[NAME, "elsewhere"], ["example-large:120b-cloud", "elsewhere"], ["stays:8b", "this_computer"]]);
  for (const model of [NAME, "example-large:120b-cloud"]) {
    const shown = await one.shown({ generator: { use: "service", service: "ollama", model } });
    assert.deepEqual(shown.destinations.map(({ service, roles, sends, isNew, passesOn, terms }) => ({ service, roles, sends, isNew, passesOn, terms })), [
      { service: "ollama", roles: ["generator"], sends: ["conversation", "draft", "source_texts", "work_files"], isNew: true, passesOn: true, terms: [] },
    ], model);
    assert.deepEqual([shown.setup.entries[0]!.endpoint, shown.setup.entries[0]!.pays, shown.setup.roles.generator.binding], ["remote", "unknown", { method: "llm", provider: "openai-chat", model, family: "unknown", endpoint: "remote" }]);
  }
  assert.deepEqual((await one.shown({ generator: { use: "service", service: "ollama", model: "stays:8b" } })).destinations, []);
});

/** A session with the model that was chosen while the server said this of it. */
async function begun(models: Parameters<typeof ollama>[0], later: Parameters<typeof ollama>[0]): Promise<{ one: Stage; session: string }> {
  const list = [...models];
  const server = await ollama(list);
  const one = await stage({ models: { ollama: words() }, world: computer({ local: { ollama: server.url } }) });
  await one.choose(roles);
  const session = await one.create();
  list.splice(0, list.length, ...later);
  await one.say(session, "Go.");
  return { one, session };
}

test("SETTINGS-15 a model that was allowed as one of this computer gets no text once it runs elsewhere", async () => {
  const { one, session } = await begun([{ name: NAME }], [{ name: NAME, remote_host: "https://example.com" }]);
  await one.rests(session, "paused", "provider_error");
  assert.equal(one.models.requests("ollama").length, 0);
  assert.ok(!one.events().some(({ type }) => type === "model.requested"));
  assert.deepEqual((await one.settings()).setup.entries[0]!.endpoint, "remote");

  // The person sees where it goes now, agrees, and it goes on.
  const shown = await one.shown(roles);
  assert.deepEqual([shown.changes, shown.destinations.map(({ service, isNew }) => [service, isNew])], [[], [["ollama", true]]]);
  assert.equal((await one.apply(shown, roles)).ok().changed, true);
  assert.deepEqual(one.decisions().map(({ destinations }) => (destinations as { entry: string }[]).map(({ entry }) => entry)), [[], ["ollama"]]);
  const again = await one.shown(roles);
  assert.equal(again.destinations[0]!.isNew, false);
  assert.equal((await one.apply(again, roles)).ok().changed, false);
  (await one.client.call("resumeSession", { params: { session } as never })).ok();
  await one.rests(session, "idle");
  assert.ok(one.models.requests("ollama").length > 0);
  // The loop writes down that a call was refused.
}, 1);

test("SETTINGS-15 a model that was allowed as one that runs elsewhere, and one that stays, are asked", async () => {
  for (const model of [{ name: NAME, remote_host: "https://example.com" }, { name: NAME }]) {
    const { one, session } = await begun([model], [model]);
    await one.rests(session, "idle");
    assert.ok(one.models.requests("ollama").length > 0);
  }
});
