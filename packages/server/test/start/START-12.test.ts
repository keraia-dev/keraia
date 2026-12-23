// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { createHttp } from "../../src/http/index.ts";
import { freePort } from "../http/wire.ts";
import { startProcess } from "../support/process.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { PATIENT, begin, canonical, clientOf, listing, lockFile, refusal, runFile, scratch } from "./support.ts";

const modeOf = (path: string) => lstatSync(path).mode & 0o777;
const makeRun = (root: string, mode = 0o700) => { mkdirSync(runFile(root)); chmodSync(runFile(root), mode); };

/** A socket that somebody else listens on, outside of the project. */
async function strangersSocket(): Promise<string> {
  const path = join(scratch(), "s");
  const server = createServer().listen(path);
  after(() => server.close());
  await new Promise((resolve) => { server.once("listening", resolve); });
  return path;
}

describe("START-12 the runtime path is already something else", () => {
  const refused: [string, (root: string, elsewhere: string) => Promise<void> | void, code: string, path: string][] = [
    ["the folder is a link", (root, elsewhere) => symlinkSync(elsewhere, join(root, ".keraia/run")), "unsafe_runtime_dir", ".keraia/run"],
    ["the folder is a file", (root) => writeFileSync(join(root, ".keraia/run"), "mine"), "unsafe_runtime_dir", ".keraia/run"],
    ["the socket is a link to the socket of somebody else", async (root) => { makeRun(root); symlinkSync(await strangersSocket(), runFile(root, "server.sock")); }, "socket_path_occupied", ".keraia/run/server.sock"],
    ["the socket is a link to nothing", (root, elsewhere) => { makeRun(root); symlinkSync(join(elsewhere, "new"), runFile(root, "server.sock")); }, "socket_path_occupied", ".keraia/run/server.sock"],
    ["the socket is a file", (root) => { makeRun(root); writeFileSync(runFile(root, "server.sock"), "mine"); }, "socket_path_occupied", ".keraia/run/server.sock"],
    ["the socket is a folder", (root) => { makeRun(root); mkdirSync(runFile(root, "server.sock")); }, "socket_path_occupied", ".keraia/run/server.sock"],
    ["server.json is a folder", (root) => { makeRun(root); mkdirSync(runFile(root, "server.json")); }, "socket_path_occupied", ".keraia/run/server.json"],
  ];
  for (const [what, make, code, path] of refused) {
    test(`START-12 ${what}: refused with its path, and nothing is removed or made`, async () => {
      const root = canonical(newProject());
      const elsewhere = scratch();
      writeFileSync(join(elsewhere, "marker"), "untouched");
      await make(root, elsewhere);
      const before = [listing(root), listing(elsewhere)];
      const error = await refusal(root);
      assert.deepEqual([error.code, error.details], [code, { path: join(root, path) }]);
      assert.deepEqual([listing(root), listing(elsewhere)], before);
    });
  }

  test("START-12 on a volume that knows no owners a link is refused as well", async () => {
    const root = canonical(newProject());
    const [sockets, elsewhere] = [scratch(), scratch()];
    symlinkSync(elsewhere, join(root, ".keraia/run"));
    const error = await refusal(root, { machine: { volumeOf: () => ({ shared: false, owners: false }), privateFolders: () => [sockets] } });
    assert.deepEqual([error.code, error.details], ["unsafe_runtime_dir", { path: join(root, ".keraia/run") }]);
    assert.deepEqual([listing(sockets), listing(elsewhere)], [[], []]);
  });

  test("START-12 our own folder that is open to everybody is closed, and the socket a dead server left is replaced", PATIENT, async () => {
    const root = canonical(newProject());
    const died = await startProcess(root);
    died.signal("SIGKILL");
    await died.exited;
    assert.ok(lstatSync(runFile(root, "server.sock")).isSocket());
    chmodSync(runFile(root), 0o777);
    chmodSync(join(root, ".keraia"), 0o755);
    const server = await begin(root);
    assert.deepEqual([modeOf(runFile(root)), modeOf(join(root, ".keraia"))], [0o700, 0o700]);
    (await clientOf(server).call("getHealth")).ok();
  });

  test("START-12 a link with the name of server.json is replaced, not followed", async () => {
    const root = canonical(newProject());
    const other = join(scratch(), "theirs");
    writeFileSync(other, "untouched");
    makeRun(root);
    symlinkSync(other, runFile(root, "server.json"));
    await begin(root);
    assert.equal(readFileSync(other, "utf8"), "untouched");
    assert.ok(lstatSync(runFile(root, "server.json")).isFile());
  });

  test("START-12 an old server that ends late does not take the socket of its successor with it", async () => {
    const root = canonical(newProject());
    const seams = testSeams("old");
    const old = await begin(root, { seams });
    const hold = seams.steps.hold("stop.listener");
    const ending = old.stop();
    await hold.reached;
    // As if the lock had been taken away from it: its listener is still open, and the successor puts its own socket there.
    rmSync(lockFile(root));
    knowLedger(root);
    const successor = await begin(root);
    const inode = lstatSync(runFile(root, "server.sock")).ino;
    const published = readFileSync(runFile(root, "server.json"), "utf8");
    hold.release();
    await ending.catch(() => {});
    assert.deepEqual([lstatSync(runFile(root, "server.sock")).ino, readFileSync(runFile(root, "server.json"), "utf8")], [inode, published]);
    assert.equal((await clientOf(successor).call("getHealth")).ok().instance, successor.about.instance);
    // Nor does it note its own end over what the successor has noted: the ledger would seem to be the work of a stranger.
    (await clientOf(successor).call("changeGlossary", { body: { add: ["by the successor"] } })).ok();
    assert.equal((await refusal(root)).code, "locked");
  });

  test("START-12 server.json comes last: whoever finds it finds the socket and the token that it names", async () => {
    const root = canonical(newProject());
    const seams = testSeams();
    const { sync } = seams.sync;
    const found: boolean[] = [];
    // Its folder is synced right after the file has got its name.
    const looking = Object.assign(Object.create(seams.sync), { sync() { sync(); if (existsSync(runFile(root, "server.json"))) found.push(["server.sock", "token"].every((name) => existsSync(runFile(root, name)))); } });
    await startTestServer({ root, seams: { ...seams, sync: looking }, tcp: { port: await freePort() } });
    assert.deepEqual([found.length > 0, found.includes(false)], [true, false]);
  });

  test("START-12 the socket has no other name while nobody can see it yet, and none after the server ended", async () => {
    const root = canonical(newProject());
    const server = await begin(root);
    assert.deepEqual(listing(runFile(root)).map((name) => name.split(" ")[0]), ["server.json", "server.sock"]);
    await server.stop();
    assert.deepEqual(listing(runFile(root)), []);
  });
});

describe("START-13 folders and socket are private whatever the umask", () => {
  for (const umask of ["000", "022"]) {
    test(`START-13 started under umask ${umask}, everything below .keraia is closed to others`, PATIENT, async () => {
      const root = canonical(newProject());
      const server = await startProcess(root, undefined, (command) => ["/bin/sh", "-c", `umask ${umask}; exec "$0" "$@"`, ...command]);
      (await server.client.call("changeGlossary", { body: { add: ["x"] } })).ok();
      const open = listing(join(root, ".keraia")).filter((entry) => !/(\/ 700$)|( 600 )/.test(entry));
      assert.deepEqual(open, []);
      assert.ok(existsSync(runFile(root, "server.sock")));
    });
  }

  test("START-13 the mask is set before the first file is made, and no socket is ever there with other modes", async () => {
    const root = canonical(newProject());
    const seams = testSeams();
    const masks: number[] = [];
    for (const step of ["start.inspect", "start.lock", "lock.acquired", "start.room"]) seams.steps.at(step, () => { masks.push(process.umask()); });
    await begin(root, { seams });
    assert.deepEqual(masks, [0o077, 0o077, 0o077, 0o077]);
  });

  test("START-13 the modes are read back after the socket was bound: if its folder is open then, the start fails", async () => {
    const root = canonical(newProject());
    const error = await refusal(root, {
      parts: {
        createHttp(deps) {
          const http = createHttp(deps);
          return { ...http, listen: (...args) => http.listen(...args).finally(() => chmodSync(runFile(root), 0o755)) };
        },
      },
    });
    assert.deepEqual([error.code, error.details], ["unsafe_runtime_dir", { path: join(root, ".keraia/run") }]);
    assert.deepEqual([existsSync(runFile(root, "server.json")), existsSync(runFile(root, "server.sock")), existsSync(lockFile(root))], [false, false, false]);
  });
});
