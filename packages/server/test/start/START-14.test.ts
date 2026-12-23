// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { userTempDir } from "../../src/start/darwin.ts";
import { privateFolders } from "../../src/start/place.ts";
import { type Volume, fromMount } from "../../src/start/volume.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { ON_MAC, PATIENT, begin, canonical, clientOf, launch, listing, onVolume, refusal, runFile, scratch, stop, told, usedProject } from "./support.ts";

const HEALTH = "http://localhost/v1/health";
const PYTHON = `
import http.client, json, socket, sys
class Unix(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX); self.sock.connect(sys.argv[1])
c = Unix("localhost"); c.request("GET", "/v1/health", headers={"X-Keraia-Client": "python/3"})
print(json.load(c.getresponse())["instance"])`;

const publishedIn = (root: string) => JSON.parse(readFileSync(runFile(root, "server.json"), "utf8")) as { instance: string; endpoints: { path: string }[] };

/** Clients that use the system call with its limit of 103 bytes. Bun alone would not notice. */
async function assertReachable(root: string): Promise<string> {
  const { instance, endpoints: [{ path } = { path: "" }] } = publishedIn(root);
  const curl = await told(["curl", "-s", "--unix-socket", path, "-H", "X-Keraia-Client: curl/8", HEALTH], "/");
  assert.equal((JSON.parse(curl.output) as { instance: string }).instance, instance);
  const python = await told(["python3", "-I", "-c", PYTHON, path], "/");
  assert.equal(python.output.trim(), instance, python.errors);
  return path;
}

/** A copy of a project at a path of this many bytes. */
function deepProject(root: string, bytes: number): string {
  const base = scratch();
  const deep = join(base, "d".repeat(bytes - base.length - 1));
  cpSync(root, deep, { recursive: true });
  knowLedger(deep);
  return deep;
}

const volume = (change: Partial<Volume>) => (): Volume => ({ shared: false, owners: true, ...change });

describe("START-14 the place cannot hold or protect a socket", () => {
  test("START-14 (a) a path of 150 bytes: curl and Python reach the server through the path in server.json", PATIENT, async () => {
    const root = deepProject(await usedProject(), 150);
    assert.ok((await launch(root)).ok);
    const path = await assertReachable(root);
    assert.ok(!path.startsWith(root) && Buffer.byteLength(path) <= 103);
    assert.deepEqual(listing(runFile(root)).map((name) => name.split(" ")[0]), ["server.json"]);
    await stop(root);
    assert.ok(!existsSync(dirname(path)));
  });

  test("START-14 the limit is 103 bytes: one more, and the socket goes elsewhere", PATIENT, async () => {
    const project = await usedProject();
    const own = "/.keraia/run/server.sock".length;
    for (const [bytes, isInside] of [[103 - own, true], [104 - own, false]] as const) {
      const root = deepProject(project, bytes);
      const server = await begin(root);
      assert.equal(server.socket === runFile(root, "server.sock"), isInside);
      await assertReachable(root);
      await server.stop();
    }
  });

  test("START-14 (b) exFAT has no sockets and no owners: it is served from a private folder, and health warns", ON_MAC, async () => {
    const root = await usedProject();
    await onVolume("ExFAT", {}, async (mount) => {
      const project = join(mount, "p");
      cpSync(root, project, { recursive: true });
      knowLedger(project);
      const server = await begin(project, { limits: { diskFullBytes: 1024 * 1024 } });
      assert.ok(!(await assertReachable(project)).startsWith(mount));
      const { warnings } = (await clientOf(server).call("getHealth")).ok().status;
      assert.ok(warnings.some(({ code }) => code === "folder_not_private"));
      (await clientOf(server).call("changeGlossary", { body: { add: ["fat"] } })).ok();
      await server.stop();
    });
  });

  test("START-14 (c) a volume that does not know owners: the socket is elsewhere, and health warns", async () => {
    const root = canonical(newProject());
    const folder = scratch();
    const server = await begin(root, { machine: { volumeOf: volume({ owners: false }), privateFolders: () => [folder] } });
    assert.ok(server.socket.startsWith(`${folder}/keraia-`));
    assert.deepEqual((await clientOf(server).call("getHealth")).ok().status.warnings.map(({ code }) => code).filter((code) => code === "folder_not_private"), ["folder_not_private"]);
    await server.stop();
    assert.deepEqual(listing(folder), []);
    const healthy = await begin(root);
    assert.ok((await clientOf(healthy).call("getHealth")).ok().status.warnings.every(({ code }) => code !== "folder_not_private"));
  });

  test("START-14 what the system says about a volume decides, and FAT has no owners whatever it says", () => {
    const mount = (type: string, owners = true, local = true) => fromMount({ type, owners, local });
    assert.deepEqual(mount("apfs"), { shared: false, owners: true });
    assert.deepEqual([mount("apfs", false).owners, mount("exfat").owners, mount("msdos").owners], [false, false, false]);
    assert.equal(mount("smbfs", true, false).shared, true);
  });

  test("START-14 a link planted where the private folder would be is refused, and what it leads to stays", async () => {
    const root = canonical(newProject());
    const [folder, target] = [scratch(), scratch()];
    const machine = { volumeOf: volume({ owners: false }), privateFolders: () => [folder] };
    const server = await begin(root, { machine });
    await server.stop();
    writeFileSync(join(target, "marker"), "untouched");
    symlinkSync(target, dirname(server.socket));
    const before = listing(target);
    const { code, details } = await refusal(root, { machine });
    assert.deepEqual([code, details], ["unsafe_runtime_dir", { path: dirname(server.socket) }]);
    assert.deepEqual(listing(target), before);
  });

  test("START-14 without a private folder there is no socket at all, and none that others could reach is used", async () => {
    const root = canonical(newProject());
    const open = scratch();
    chmodSync(open, 0o755);
    mkdirSync(join(open, "x"));
    for (const folders of [[], ["/tmp"], [open], [join(open, "nowhere")]]) {
      const { code } = await refusal(root, { machine: { volumeOf: volume({ owners: false }), privateFolders: () => folders } });
      assert.equal(code, "no_socket_location", folders.join());
    }
    assert.deepEqual(listing(open).map((name) => name.split(" ")[0]), ["x/"]);
  });

  test("START-14 the private folder comes from XDG_RUNTIME_DIR or from the system, never from TMPDIR", { skip: process.platform === "darwin" ? false : "asks macOS" }, async () => {
    const { output } = await told(["getconf", "DARWIN_USER_TEMP_DIR"], "/");
    assert.equal(join(userTempDir(), "/"), join(output.trim(), "/"));
    assert.deepEqual(privateFolders({ TMPDIR: "/tmp/planted" }), [userTempDir()]);
    assert.deepEqual(privateFolders({ XDG_RUNTIME_DIR: "/run/user/1" }), ["/run/user/1"]);
    assert.deepEqual(privateFolders({ XDG_RUNTIME_DIR: "relative" }), [userTempDir()]);
  });
});
