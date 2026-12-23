// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, test } from "node:test";
import { PATIENT, canonical, launch, lockFile, stop } from "../start/support.ts";
import { newProject } from "../support/project.ts";
import { serverOf } from "../../src/start/launcher.ts";
import { scripted } from "./scripted.ts";
import { follow, meanwhile } from "./support.ts";

const started = async () => ({ ok: true, instance: "" } as const);

describe("CLIENT-09", () => {
  test("CLIENT-09 after `bye stopping` nothing is started without a key press", async () => {
    const server = await scripted();
    const seen = follow(server.root, { launch: started });
    const { client } = seen;
    await seen.live();
    const { launches } = seen;
    server.streams[0]!.end("stopping");
    await server.close();
    await seen.until("the end", () => client.phase === "failed");
    assert.equal(client.problem!.code, "stopped");
    await meanwhile(seen.clock, 100, 3_000);
    assert.deepEqual([client.phase, seen.launches], ["failed", launches]);

    await server.restart();
    client.start();
    await seen.live();
    assert.equal(seen.launches, launches + 1);
    assert.equal(client.problem, undefined);
  });

  test("CLIENT-09 a server that ends without a word: the launcher is asked once, and brings another one", async () => {
    const server = await scripted();
    let isThere = true;
    const seen = follow(server.root, { async launch() { if (!isThere) await server.restart(); isThere = true; return started(); } });
    await seen.live();
    const { launches } = seen;
    const { instance } = seen.client;
    await server.close();
    isThere = false;
    await seen.until("another server", () => seen.client.phase === "live" && seen.client.instance !== instance, 20);
    assert.equal(seen.launches, launches + 1);
  });

  test("CLIENT-09 `bye restarting`: the successor is waited for, and nobody else starts one", async () => {
    const server = await scripted();
    const seen = follow(server.root, { launch: started });
    const { client, clock } = seen;
    await seen.live();
    const { launches } = seen;
    server.streams[0]!.end("restarting");
    await server.close();
    await seen.until("offline", () => client.phase === "offline");
    clock.advance(20_000);
    await server.restart();
    await seen.live();
    assert.equal(seen.launches, launches);

    server.streams.at(-1)!.end("restarting");
    await server.close();
    await seen.until("the end of the patience", () => client.phase === "failed", 500);
    assert.deepEqual([client.problem!.code, seen.launches], ["restart_timeout", launches]);
  });

  test("CLIENT-09 a server that is going down and says so to a new connection is not replaced either", async () => {
    const server = await scripted();
    server.status = { ...server.status, state: "stopping" };
    const seen = follow(server.root, { launch: started });
    await seen.until("the end of the patience", () => seen.client.phase === "failed", 500);
    assert.deepEqual([seen.client.problem!.code, seen.launches], ["stopped", 1]);
  });

  test("CLIENT-09 what the launcher refuses is for a person to decide", async () => {
    const offer = { run: ["keraia", "serve", "--trust", "x"], effect: "trusts it", isLauncher: true };
    const seen = follow((await scripted()).root, { launch: async () => ({ ok: false, error: { code: "project_untrusted", message: "Is it yours?", offer } }) });
    await seen.until("the refusal", () => seen.client.phase === "failed");
    assert.deepEqual(seen.client.problem, { code: "project_untrusted", message: "Is it yours?", offer });
    await meanwhile(seen.clock, 50, 3_000);
    assert.equal(seen.launches, 1);
    // The person agrees, and the offer is what runs now.
    seen.client.start(started);
    await seen.live();
  });

  test("CLIENT-09 a real `keraia stop` with two open clients: half a minute later there is no server and no lock", PATIENT, async () => {
    const root = canonical(newProject());
    const clients = [follow(root, { launch: () => launch(root) }), follow(root, { launch: () => launch(root) })];
    for (const seen of clients) await seen.live();
    assert.equal(clients[0]!.client.instance, clients[1]!.client.instance);
    const { pid } = serverOf(root)!;
    const counts = clients.map(({ launches }) => launches);
    const { code, errors } = await stop(root);
    assert.equal(code, 0, errors);
    for (const seen of clients) await seen.until("the end", () => seen.client.phase === "failed");
    for (const seen of clients) await meanwhile(seen.clock, 300, 200);
    assert.deepEqual(clients.map(({ client, launches }) => [client.problem!.code, launches]), counts.map((count) => ["stopped", count]));
    assert.deepEqual([serverOf(root), existsSync(lockFile(root))], [undefined, false]);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  });
});
