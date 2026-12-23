// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { hashJson } from "@keraia/kernel/core";
import { startServer } from "../../src/app.ts";
import { StartError, refuse } from "../../src/codes.ts";
import type { CreateModule } from "../../src/ports/index.ts";
import { createReview } from "../../src/review/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";

const none: CreateModule = () => ({});
const modules = { read: none, http: none, review: createReview, sessions: none, sources: none, workspace: none, settings: none, audit: none, build: none, release: none, bundle: none };
const run = (root: string, name: string): string => join(root, ".keraia/run", name);

describe("the composition root", () => {
  test("lets a test replace a single module", async () => {
    const { client } = await startTestServer({
      parts: { modules: { ...modules, build: () => ({ routes: { startBuild: { command: { decide: () => { throw refuse("not_found"); }, answer: () => { throw new Error("nothing was recorded"); } } } } }) } },
    });
    (await client.call("startBuild", { params: { document: "a-b" }, body: { targets: ["review"], pdf: false } })).refused("not_found");
    assert.ok((await client.call("getCapabilities")).ok().operations.includes("startBuild"));
  });

  test("refuses a route from a folder that does not own it", async () => {
    const root = newProject();
    const start = startTestServer({ root, parts: { modules: { ...modules, build: createReview } } });
    await assert.rejects(start, /\w+ belongs to review, not to build/);
    // Everything that was opened is closed again, so the next start finds a free lock and no socket.
    assert.ok(!existsSync(run(root, "server.sock")) && !existsSync(run(root, "server.json")));
    await startTestServer({ root });
  });

  test("runs recoveries in their order before anybody is served", async () => {
    const order: string[] = [];
    const recovery = (name: string, at: number) => ({ recovery: [{ name, order: at, closing: () => { order.push(name); } }] });
    const seams = testSeams();
    await startTestServer({ seams, parts: { modules: { ...modules, sessions: () => recovery("late", 20), workspace: () => recovery("early", 10) } } });
    assert.deepEqual(order, ["early", "late"]);
    const steps = seams.steps.passed.filter((step) => step.startsWith("start.") || step.startsWith("recovery."));
    assert.deepEqual(steps.filter((step) => step.startsWith("start.")), ["start.harden", "start.inspect", "start.lock", "start.room", "start.load", "start.recover", "start.ready"]);
    // Parts of the server have recoveries of their own. The settings come before all of them, and `start.ready` after.
    const recoveries = steps.slice(steps.indexOf("start.recover") + 1, -1);
    assert.equal(recoveries[0], "recovery.settings");
    assert.ok(recoveries.every((step) => step.startsWith("recovery.")) && recoveries.includes("recovery.early") && recoveries.includes("recovery.late"), steps.join(" "));
  });

  test("ends the modules in the order of the stages and frees the lock last", async () => {
    const { life, seams, root, stop } = await startTestServer();
    const order: string[] = [];
    for (const stage of ["writer", "streams", "jobs"] as const) life.onLeaving(stage, () => { order.push(stage); });
    seams.steps.passed.length = 0;
    await Promise.all([stop(), stop()]);
    assert.deepEqual(order, ["jobs", "streams", "writer"]);
    assert.deepEqual(seams.steps.passed.filter((step) => step.startsWith("stop.")), ["stop.jobs", "stop.sessions", "stop.processes", "stop.commands", "stop.streams", "stop.listener", "stop.writer"]);
    assert.ok(!existsSync(run(root, "server.json")) && !existsSync(run(root, "server.sock")));
  });

  test("a failed step closes what was opened", async () => {
    for (const step of ["start.lock", "start.room", "start.load", "start.recover", "start.ready"]) {
      const root = newProject();
      const seams = testSeams();
      seams.steps.fail(step);
      await assert.rejects(startServer({ folder: root, version: "0", seams }), /injected/, step);
      assert.ok(!existsSync(run(root, "server.sock")), step);
      await startTestServer({ root });
    }
  });
});

describe("the simplest start", () => {
  test("keeps the runtime folder private and describes itself in server.json", async () => {
    const { root, socket, about } = await startTestServer();
    assert.deepEqual([".keraia/run", ".keraia/run/server.sock", ".keraia/run/server.json", ".keraia/command.key"].map((path) => statSync(join(root, path)).mode & 0o777), [0o700, 0o600, 0o600, 0o600]);
    assert.deepEqual(JSON.parse(readFileSync(run(root, "server.json"), "utf8")), {
      pid: process.pid, instance: about.instance, endpoints: [{ transport: "unix", path: socket }],
    });
  });

  test("records the settings once, and again after a change", async () => {
    const first = await startTestServer();
    await first.stop();
    const policy = join(first.root, "policy.toml");
    writeFileSync(policy, readFileSync(policy, "utf8").replace(/^glossary = .*$/m, 'glossary = ["GPT-4"]'));
    const second = await startTestServer({ root: first.root });
    assert.deepEqual(ledgerOf(first.root).map(({ type }) => type), ["project.initialized", "config.recorded", "policy.recorded", "policy.recorded"]);
    const last = ledgerOf(first.root).at(-1)!.data as { policy: object; hash: string };
    assert.equal(hashJson(last.policy), last.hash);
    // The policy counts before the changes of the person, as in the kernel.
    assert.deepEqual([...(await second.client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok().glossary], ["GPT-4"]);
  });

  test("refuses what it cannot judge yet, before anything is written", async () => {
    const refused = async (change: (config: string) => string, code: string, details: object) => {
      const root = newProject();
      const config = join(root, "keraia.toml");
      writeFileSync(config, change(readFileSync(config, "utf8")));
      await assert.rejects(startServer({ folder: root, version: "0", seams: testSeams() }), (error) => {
        assert.ok(error instanceof StartError);
        assert.equal(error.code, code);
        assert.deepEqual(error.details, details);
        return true;
      });
      assert.ok(!existsSync(run(root, "")) && ledgerOf(root).length === 1);
    };
    await refused((config) => `${config}\n[models.gen]\nprovider = "openai-chat"\nmodel = "m"\nbase_url = "https://example.org/secret"\n`, "project_not_trusted", {
      settings: [{ name: "models.gen.provider", value: "openai-chat" }, { name: "models.gen.base_url", value: "https://example.org/secret" }],
    });
    await refused((config) => config.replace('library = ["library/"]', 'library = ["../papers/"]'), "project_not_trusted", { settings: [{ name: "sources.library", value: ["../papers/"] }] });
    await refused(() => 'key = "secret', "settings_invalid", { file: "keraia.toml", fields: [{ path: "keraia.toml", problem: "keraia.toml: the statement that begins on line 1 is not TOML" }] });
    await assert.rejects(startServer({ folder: join(newProject(), "work"), version: "0", seams: testSeams() }), { code: "project_nested" });
  });
});
