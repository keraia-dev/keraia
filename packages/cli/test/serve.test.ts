// SPDX-License-Identifier: AGPL-3.0-only

// The launcher as a program. What it says about each reason a start can fail for is in packages/server/test/start.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { Ledger } from "@keraia/kernel/core";
import { publishedServer } from "@keraia/server/client";
import { KERAIA, PATIENT, canonical, eventsIn, launch, runFile, scratch, stop, told } from "../../server/test/start/support.ts";
import { TestClient } from "../../server/test/support/client.ts";
import { newProject } from "../../server/test/support/project.ts";
import { parseServe, portArguments } from "../src/serve/arguments.ts";
import { offerFor } from "../src/serve/offers.ts";
import { follow } from "../src/serve/watch.ts";

const isAlive = (pid: number): boolean => {
  try { return process.kill(pid, 0); } catch { return false; }
};

describe("keraia serve", () => {
  test("the options are checked before anything starts", async () => {
    assert.deepEqual(parseServe(["--detach", "--tcp", "8080", "--allow-origin", "http://a", "--allow-origin", "http://b"]), { detach: true, restart: false, port: 8080, origins: ["http://a", "http://b"] });
    // What a browser never sends as an origin would be allowed in vain, and the server does not start with it.
    const origins = ["https://client.example/", "client.example", "HTTPS://Client.example", "https://client.example:443", "https://*.example", "*", "null", "file:///x", ""];
    for (const wrong of [["--restart"], ["--allow-origin", "http://a"], ["--tcp", "0"], ["--tcp", "65536"], ["--tcp", "0.0.0.0:80"], ["--host", "0.0.0.0"], ["folder"], ...origins.map((origin) => ["--tcp", "8080", "--allow-origin", origin])]) {
      assert.throws(() => parseServe(wrong), Error, wrong.join(" "));
    }
    const root = canonical(newProject());
    const { code, output, errors } = await told([KERAIA, "serve", "--detach", "--host", "0.0.0.0"], root);
    assert.deepEqual([code, output, errors.includes("usage: keraia serve")], [2, "", true]);
    assert.equal((await told([KERAIA, "constructor"], root)).code, 2);
    assert.equal(existsSync(runFile(root)), false);
  });

  test("an offer repeats the options about the port, and only these", () => {
    const options = parseServe(["--detach", "--restart", "--tcp", "8080", "--allow-origin", "http://a", "--trust", "sha256:old"]);
    assert.deepEqual(portArguments(options), ["--tcp", "8080", "--allow-origin", "http://a"]);
    const offer = offerFor({ code: "ledger_not_accepted", message: "", details: { origin: "elsewhere", last: "3.0123456789abcdef" } }, options);
    assert.deepEqual(offer?.run, ["keraia", "serve", "--detach", "--tcp", "8080", "--allow-origin", "http://a", "--accept-ledger", "3.0123456789abcdef"]);
    for (const code of ["ledger_corrupt", "locked", "toString", "something new"]) assert.equal(offerFor({ code, message: "", details: {} }, options), undefined);
  });

  test("--restart ends the server in good order, tells its streams so, and starts another one", PATIENT, async () => {
    const root = canonical(newProject());
    const first = await launch(root);
    const { socket, pid } = publishedServer(root)!;
    const stream = await new TestClient(socket, "start").stream();
    await stream.until("status");
    const second = await launch(root, "--restart");
    assert.ok(first.ok && second.ok && first.instance !== second.instance);
    assert.equal((await stream.until("bye")).data.reason, "restarting");
    assert.equal(isAlive(pid), false);
    assert.equal(eventsIn(root).some(({ type }) => type === "ledger.lock_recovered"), false);
    const third = await launch(canonical(newProject()), "--restart");
    assert.ok(third.ok, "without a server it is an ordinary start");
  });

  test("in the foreground the process itself is the server, and SIGINT ends it", PATIENT, async () => {
    const root = canonical(newProject());
    const child = Bun.spawn([KERAIA, "serve"], { cwd: root, env: process.env, stdout: "pipe", stderr: "ignore" });
    after(() => { child.kill("SIGKILL"); });
    const { value } = await child.stdout.getReader().read();
    assert.equal((JSON.parse(new TextDecoder().decode(value)) as { ok: boolean }).ok, true);
    assert.equal(publishedServer(root)!.pid, child.pid);
    assert.match((await told(["lsof", "-a", "-p", String(child.pid), "-d", "cwd", "-Fn"], "/")).output, /^n\/$/m, "it does not keep the folder busy, and Bun looks for its files elsewhere");
    child.kill("SIGINT");
    assert.equal(await child.exited, 0);
    assert.equal(publishedServer(root), undefined);
  });

  test("the launcher waits as long as the check makes progress, and gives up when it does not", PATIENT, async () => {
    const root = canonical(newProject());
    const folder = scratch();
    const socket = join(folder, "s");
    let done = 0;
    let grows = true;
    let state = "starting";
    const server = createServer((_, response) => {
      if (grows) done++;
      response.setHeader("Content-Type", "application/json").end(JSON.stringify({ pid: 1, instance: "i", status: { state, progress: { done, total: 100 } }, ...(state === "ready" && { project: { root } }) }));
    }).listen(socket);
    after(() => { server.closeAllConnections(); server.close(); });
    await new Promise((resolve) => { server.once("listening", resolve); });
    mkdirSync(runFile(root), { mode: 0o700 });
    writeFileSync(runFile(root, "server.json"), JSON.stringify({ pid: 1, instance: "i", endpoints: [{ transport: "unix", path: socket }] }));

    const STALL = 1_000;
    const begun = performance.now();
    setTimeout(() => { state = "ready"; }, 2.5 * STALL);
    assert.deepEqual(await follow(root, 1, () => false, STALL), { instance: "i" });
    assert.ok(performance.now() - begun > 2 * STALL, "it waited longer than a check without progress may take");
    [state, grows] = ["starting", false];
    assert.equal(await follow(root, 1, () => false, STALL), "silent");
    assert.equal(await follow(root, 1, () => true, STALL), "gone");
  });
});

describe("keraia stop", () => {
  test("ends the server in good order, and a second time it is no error", PATIENT, async () => {
    const root = canonical(newProject());
    await launch(root);
    const { pid } = publishedServer(root)!;
    const first = await stop(root);
    // It has given everything back. Its number goes when the system has noticed, which on Linux may take a moment.
    for (let left = 100; isAlive(pid) && left > 0; left--) await new Promise((resolve) => { setTimeout(resolve, 50); });
    assert.deepEqual([first.code, first.output, isAlive(pid)], [0, "The server has ended.\n", false]);
    assert.deepEqual([existsSync(runFile(root, "server.sock")), existsSync(runFile(root, "server.json")), existsSync(join(root, ".keraia/ledger/ledger.lock"))], [false, false, false]);
    const second = await stop(root);
    assert.deepEqual([second.code, second.output], [0, "No server runs for this folder.\n"]);
  });

  test("it waits for the end of the process, which comes a moment after the end of the lock", PATIENT, async () => {
    const root = canonical(newProject());
    // Something that holds the lock like a server and is slow to leave.
    const slow = `
      import { Ledger, systemRuntime } from "@keraia/kernel/core";
      import { STOP_SIGNAL } from "@keraia/server/ports";
      import { SERVER_PROGRAM, hostOf } from "@keraia/server/start";
      const ledger = Ledger.open(${JSON.stringify(join(root, ".keraia/ledger"))}, { runtime: { ...systemRuntime, host: hostOf(SERVER_PROGRAM) } });
      process.on(STOP_SIGNAL, () => { ledger.close(); setTimeout(() => process.exit(0), 1_000); });
      setInterval(() => {}, 1_000);
      console.log("ready");`;
    const child = Bun.spawn([process.execPath, "-e", slow], { cwd: import.meta.dirname, stdout: "pipe", stderr: "inherit" });
    after(() => { child.kill("SIGKILL"); });
    await child.stdout.getReader().read();
    const { code, output } = await stop(root);
    assert.deepEqual([code, output, isAlive(child.pid)], [0, "The server has ended.\n", false]);
    assert.deepEqual([await child.exited, child.signalCode], [0, null], "and nobody has killed it");
  });

  test("a server that does not react any more is killed in the end, and the next start says that it was", PATIENT, async () => {
    const root = canonical(newProject());
    await launch(root);
    const { pid } = publishedServer(root)!;
    process.kill(pid, "SIGSTOP");
    const { code, output } = await stop(root);
    assert.deepEqual([code, output, isAlive(pid)], [0, "The server did not react and was killed.\n", false]);
    assert.ok((await launch(root)).ok);
    assert.equal(eventsIn(root).filter(({ type }) => type === "ledger.lock_recovered").length, 1);
  });

  test("it signals nobody but the server that the lock proves: not a tool of the kernel, not a number from server.json", PATIENT, async () => {
    const root = canonical(newProject());
    const ledger = Ledger.open(join(root, ".keraia/ledger"));
    mkdirSync(runFile(root), { mode: 0o700 });
    writeFileSync(runFile(root, "server.json"), JSON.stringify({ pid: process.pid, instance: "i", endpoints: [{ transport: "unix", path: "/x" }] }));
    let signals = 0;
    const count = () => { signals++; };
    process.on("SIGTERM", count);
    after(() => { process.off("SIGTERM", count); });
    const { code, output } = await stop(root);
    ledger.close();
    assert.deepEqual([code, output, signals], [0, "No server runs for this folder.\n", 0]);
  });
});
