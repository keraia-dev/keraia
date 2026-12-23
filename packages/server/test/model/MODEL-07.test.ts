// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { roleUsage } from "../../../host/src/calls/index.ts";
import { startProcess } from "../support/process.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { calm, startModels, until } from "./support.ts";
import { anthropic, answer, sse, vendor } from "./wire.ts";

const TEXT = "The effect of ß-carotene ".repeat(12).slice(0, 300);

/** Every file below the project that has `text`. */
const filesWith = (root: string, text: string): string[] => readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => statSync(join(root, name)).isFile() && readFileSync(join(root, name)).includes(text));

test("MODEL-07 what a killed server had asked is closed before anybody is served, and nobody pays for it twice", calm, async () => {
  const half = anthropic.events({ text: TEXT, stop: "end_turn" }).slice(0, -3);
  const provider = await vendor(sse(half, "hold"), answer(anthropic, { text: "Freshly written", stop: "end_turn" }));
  const root = newProject();
  const dying = await startProcess(root, undefined, ([bun]) => [bun!, join(import.meta.dirname, "child.ts"), root, provider.url]);
  const { client } = dying;
  const stream = await client.stream();
  const hello = await stream.until("hello");
  let shown = "";
  await stream.until("delta", ({ data }) => {
    shown += data.text;
    return [...shown].length >= 300;
  });
  assert.equal(shown, TEXT);
  dying.signal("SIGKILL");
  await dying.exited;
  const asked = ledgerOf(root).filter(({ type }) => type === "model.requested");
  assert.equal(asked.length, 1);

  const server = await startModels({ root, configs: { main: anthropic.config(provider.url) } });
  const [open] = server.recorded("model.requested");
  const [end] = server.recorded("model.responded");
  assert.deepEqual(end!.data, { call: open!.data.call, attempt: 1, outcome: "error", error: "aborted" });
  assert.equal(end!.session, open!.session);
  // The first client finds it closed: the recovery was over before the server took requests.
  assert.ok(server.seams.steps.passed.indexOf("start.recover") < server.seams.steps.passed.indexOf("start.ready"));
  const again = await server.client.stream();
  assert.equal((await again.until("hello")).data.instance, server.about.instance);
  assert.notEqual(server.about.instance, hello.data.instance);
  // What was streamed is nowhere, in no event and in no blob.
  assert.deepEqual(filesWith(root, TEXT.slice(0, 40)), []);

  for (let passed = 0; passed < 600; passed += 1) server.seams.clock.advance(1_000);
  assert.equal(provider.seen.length, 1);
  assert.deepEqual(server.records.history.read((state) => roleUsage(state, {})).filter(({ calls }) => calls > 0).map(({ role, calls, unknownCalls, output }) => [role, calls, unknownCalls, output]), [["generator", 1, 1, 0]]);

  // A new input is a new call.
  const { outcome } = await server.pass(server.call("main", { session: open!.session! }));
  assert.equal(outcome.ok && outcome.response.text, "Freshly written");
  // An answer that is complete is there, so the search above would have found the other.
  assert.equal(filesWith(root, "Freshly written").length, 1);
  assert.equal(server.recorded("model.responded").length, 2);
});

test("MODEL-07 a second start closes nothing again, and an attempt that has its end keeps it", calm, async () => {
  const provider = await vendor(answer(anthropic, { text: "Done", stop: "end_turn" }));
  const first = await startModels({ configs: { main: anthropic.config(provider.url) } });
  await first.pass(first.call("main", { role: "auditor" }));
  await first.stop();
  for (const _ of [1, 2]) {
    const next = await startModels({ root: first.root });
    assert.deepEqual(next.recorded("model.responded").map(({ data, doc }) => [data.outcome, doc]), [["ok", null]]);
    await next.stop();
  }
});

test("MODEL-07 the provider sees no more after a stop, and what it was doing is recorded", calm, async () => {
  let hungUp = 0;
  const provider = await vendor((response, seen) => { response.on("close", () => { hungUp += 1; }); sse(anthropic.events({ text: "Half", stop: "end_turn" }).slice(0, 3), "hold")(response, seen); });
  const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
  // Four are on their way and one waits for its turn.
  const calls = Promise.all(Array.from({ length: 5 }, () => server.call("main", { role: "auditor" })));
  await until("four requests", () => provider.seen.length === 4 && server.recorded("model.requested").length === 4);
  await server.stop();
  assert.deepEqual((await calls).map(({ outcome }) => !outcome.ok && [outcome.error.kind, outcome.attempt]), [...Array(4).fill(["aborted", 1]), ["aborted", 0]]);
  await until("the end of the connections", () => hungUp === 4);
  const ends = ledgerOf(server.root).filter(({ type }) => type === "model.responded");
  assert.deepEqual(ends.map(({ data }) => (data as { error?: string }).error), Array(4).fill("aborted"));
  assert.equal(provider.seen.length, 4);
});
