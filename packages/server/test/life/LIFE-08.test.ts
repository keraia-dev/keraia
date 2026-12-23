// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { WATCH_MS } from "../../src/life/index.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { endpointOf, startOnPort } from "../http/support.ts";
import { TestClient } from "../support/client.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { PATIENT, eventually, inodeOf, recoveriesOf, typesOf, withFaults } from "./support.ts";

const add = { body: { add: ["GPT-4"] } };
const run = (root: string, name = "") => join(root, ".keraia/run", name);

/** Lets the server look around once. */
async function watch({ seams }: Pick<TestServer, "seams">): Promise<void> {
  seams.clock.advance(WATCH_MS);
  for (let turns = 0; turns < 3; turns++) await seams.clock.turn();
}

const newClient = ({ socket, records }: TestServer) => new TestClient(socket, cursorOf(records.history.head));

describe("LIFE-08 a live server refuses connections or cannot be reached", () => {
  test("LIFE-08 (a) while the loop is blocked a second server ends without touching a file, and everybody is served afterwards", PATIENT, async () => {
    const root = newProject();
    writeFileSync(join(root, "fault"), "block");
    const server = await withFaults(root);
    const { client } = server;
    const files = () => ["server.sock", "server.json"].map((name) => inodeOf(run(root, name)));
    const before = files();
    server.signal("SIGUSR1");
    await new Promise((resolve) => { setTimeout(resolve, 100); });

    const outcomes = await Promise.all(Array.from({ length: 300 }, () => new Promise<string>((resolve) => {
      const socket = connect(client.socket);
      after(() => { socket.destroy(); });
      socket.once("connect", () => resolve("connected"));
      socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code!));
    })));
    // Otherwise the server was not blocked, and this test shows nothing. Linux makes the others wait instead.
    if (process.platform === "darwin") assert.ok(outcomes.includes("ECONNREFUSED"));
    for (let launches = 0; launches < 2; launches++) {
      const second = await startProcess(root);
      assert.equal(second.line?.ok === false && second.line.error.code, "locked");
      assert.deepEqual(await second.exited, { code: 1, signal: null });
    }
    await eventually("the server answers again", () => client.call("getHealth").then((answer) => answer.ok().pid === server.pid, () => false));
    assert.deepEqual(files(), before);
    assert.equal(recoveriesOf(ledgerOf(root)), 0);
  });

  test("LIFE-08 (c) a server under SIGSTOP keeps its lock and goes on afterwards", PATIENT, async () => {
    const root = newProject();
    const server = await startProcess(root);
    const stream = await server.client.stream();
    await stream.until("status");
    server.signal("SIGSTOP");
    const second = await startProcess(root);
    assert.equal(second.line?.ok === false && second.line.error.code, "locked");
    const waiting = server.client.call("changeGlossary", add);
    server.signal("SIGCONT");
    (await waiting).ok();
    assert.equal((await stream.until("ledger")).data.type, "glossary.updated");
    assert.equal(recoveriesOf(ledgerOf(root)), 0);
  });

  for (const [what, remove] of [
    ["the socket", (root: string) => rmSync(run(root, "server.sock"))],
    ["server.json", (root: string) => rmSync(run(root, "server.json"))],
    ["the folder of both", (root: string) => rmSync(run(root), { recursive: true })],
  ] as const) {
    test(`LIFE-08 (b) ${what} was deleted: the same server makes it again, and open streams go on`, PATIENT, async () => {
      const server = await startTestServer();
      const { about, client, root } = server;
      const stream = await client.stream();
      await stream.until("status");
      const published = readFileSync(run(root, "server.json"), "utf8");
      remove(root);
      await watch(server);

      assert.equal(readFileSync(run(root, "server.json"), "utf8"), published);
      assert.deepEqual([run(root), server.socket, run(root, "server.json")].map((path) => statSync(path).mode & 0o777), [0o700, 0o600, 0o600]);
      // A new client on the new socket: its connection cannot be one from before.
      const late = newClient(server);
      assert.equal((await late.call("getHealth")).ok().instance, about.instance);
      (await late.call("changeGlossary", add)).ok();
      assert.equal((await stream.until("ledger")).data.type, "glossary.updated");

      // Nothing is made twice, and the stop ends both listeners.
      const inode = inodeOf(server.socket);
      await watch(server);
      assert.equal(inodeOf(server.socket), inode);
      const over = server.stop();
      assert.equal((await stream.rest()).at(-1)?.event, "bye");
      await over;
      assert.equal(existsSync(server.socket), false);
    });
  }

  test("LIFE-08 (b) an occupied place is tried again until it is free", PATIENT, async () => {
    const server = await startTestServer();
    rmSync(server.socket);
    writeFileSync(server.socket, "somebody else's");
    await watch(server);
    assert.equal(readFileSync(server.socket, "utf8"), "somebody else's");
    assert.deepEqual(server.seams.log.entries.map(({ code }) => code), ["watch_failed"]);
    rmSync(server.socket);
    await watch(server);
    (await newClient(server).call("getHealth")).ok();
  });

  test("LIFE-08 (b) the token was deleted: a new client of the port finds the same one again, and nobody else can read it", PATIENT, async () => {
    const server = await startOnPort();
    const { tokenFile } = endpointOf(server.root)!;
    rmSync(tokenFile);
    await watch(server);
    assert.equal(readFileSync(tokenFile, "utf8"), server.token);
    assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
  });

  test("LIFE-08 (b) a folder in the place of server.json does not cost the socket, and goes on being a reason to try again", PATIENT, async () => {
    const server = await startTestServer();
    const file = run(server.root, "server.json");
    rmSync(file);
    mkdirSync(file);
    await watch(server);
    assert.equal((await newClient(server).call("getHealth")).ok().instance, server.about.instance);
    rmSync(file, { recursive: true });
    await watch(server);
    assert.equal((JSON.parse(readFileSync(file, "utf8")) as { instance: string }).instance, server.about.instance);
    (await newClient(server).call("getHealth")).ok();
  });

  for (const [why, take] of [
    ["project_moved", (root: string) => { renameSync(root, `${root}-moved`); after(() => rmSync(`${root}-moved`, { recursive: true, force: true })); }],
    ["project_gone", (root: string) => rmSync(root, { recursive: true })],
  ] as const) {
    test(`LIFE-08 (d) ${why}: the server says so, makes nothing at the old path, and ends`, PATIENT, async () => {
      const server = await startTestServer();
      const { client, life, root } = server;
      const stream = await client.stream();
      await stream.until("status");
      take(root);
      await watch(server);
      assert.equal((await stream.until("status")).data.reason, why);
      assert.equal((await stream.rest()).at(-1)?.event, "bye");
      await life.stop("stopping");
      assert.equal(existsSync(root), false);
    });
  }

  test("LIFE-08 (d) the process of a project that was moved exits, and a start at the new place works", PATIENT, async () => {
    const root = newProject();
    const server = await startProcess(root);
    (await server.client.call("changeGlossary", add)).ok();
    const moved = `${root}-moved`;
    renameSync(root, moved);
    after(() => rmSync(moved, { recursive: true, force: true }));
    await eventually("the server has gone", () => { try { process.kill(server.pid, 0); return false; } catch { return true; } });
    assert.equal(existsSync(root), false);
    const next = await startProcess(moved);
    assert.equal(next.line?.ok, true);
    assert.ok(typesOf(ledgerOf(moved)).includes("glossary.updated"));
  });
});
