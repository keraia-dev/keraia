// SPDX-License-Identifier: AGPL-3.0-only

// The release criterion of spec 12.1: what a confined process must not reach. Every forbidden action
// runs outside the sandbox first and has to succeed there; a list that fails anyway proves nothing.

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { type AddressInfo, type Server, createServer } from "node:net";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { type Confinement, LayoutError, type Python, type Sandbox, detectSandbox, extractConfinement, shellConfinement, supportConfinement } from "../src/index.ts";
import { protectedPaths } from "../src/confinement.ts";
import { canonical, contains, linksOn } from "../src/paths.ts";
import { workerCommand } from "../src/python.ts";
import { profileText } from "../src/seatbelt.ts";
import { PATIENT, tempDir, tempProject, testPython, testSandbox } from "./support/env.ts";

/** `control: false` is not tried outside. `witness` means that only the listener can tell: in a network of its own a datagram goes out and nobody gets it. */
type Item = { id: string; do: string; control?: false; witness?: boolean } & Record<string, unknown>;
const plain = ({ control: _, witness: __, ...item }: Item) => item as Item;
type Results = Record<string, { reached: boolean; detail: string }>;

const macOS = process.platform === "darwin";
const MARKER = "KERAIA_TEST_API_KEY=canary-7f3a";
const SHARED_KEY = 0x6b000000 + (process.pid & 0xffffff);
const SHARED_FILE = `/dev/shm/keraia-w-${process.pid}`;
const ABSTRACT = `\u0000keraia-w-${process.pid}`;

const python: Python = await testPython();
const sandbox: Sandbox = await testSandbox(python);
const scratch = `/private/tmp/keraia-w-${randomUUID()}`;
const connections: string[] = [];
const unix: Server[] = [];

async function output(child: ChildProcess): Promise<string> {
  const [out, err] = [[] as Buffer[], [] as Buffer[]];
  child.stdout!.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr!.on("data", (chunk: Buffer) => err.push(chunk));
  await new Promise((resolve) => child.once("close", resolve));
  assert.equal(child.exitCode, 0, Buffer.concat(err).toString());
  return Buffer.concat(out).toString();
}

const listen = (name: string, ...where: [number, string] | [string]) => new Promise<Server>((resolve, reject) => {
  const server = createServer((socket) => { connections.push(name); socket.on("error", () => {}); socket.destroy(); });
  server.once("error", reject);
  server.listen(...(where as [number, string]), () => resolve(server));
});

async function outside(items: Item[], cwd: string): Promise<Results> {
  const [file, ...args] = workerCommand(python, "keraia_workers.probe", JSON.stringify(items));
  // One descriptor too many, so that the check for inherited ones has something to find.
  return JSON.parse(await output(spawn(file!, args, { cwd, env: {}, stdio: ["ignore", "pipe", "pipe", "pipe"] }))) as Results;
}

async function inside(items: Item[], confinement: Confinement): Promise<Results> {
  const running = await sandbox.start({ command: workerCommand(python, "keraia_workers.probe", JSON.stringify(items)), env: {}, confinement, tag: `battery.${process.pid}`, memoryBytes: 2 ** 30, stdin: "ignore" });
  const text = await output(running.child);
  await running.end();
  return JSON.parse(text) as Results;
}

/** In a mount namespace the folders above a granted path exist, empty but for the way to it. This is the listing they give if nothing of the real folder shows. */
function mountPoints(folder: string, { read, write }: Confinement): string | undefined {
  const granted = [...[...read, ...write].map(canonical), ...[...read, ...write].flatMap(linksOn).map(([link]) => link)];
  const names = granted.filter((path) => path !== folder && contains(folder, path)).map((path) => path.slice(folder.length + 1).split("/")[0]!);
  // Python's way of writing a list.
  return names.length > 0 ? `listed [${[...new Set(names)].sort().map((name) => JSON.stringify(name)).join(", ")}]` : undefined;
}

/** `room` is where the profile may write, if anywhere; `label` keeps the files of two runs apart. */
function battery(name: string, project: string, home: string, room: string, label: string): Item[] {
  const ledger = join(project, ".keraia/ledger/events.jsonl");
  const { dev, ino } = statSync(ledger);
  const at = (path: string) => join(project, path);
  const [port, port6, portUdp] = [(tcp.address() as AddressInfo).port, (tcp6.address() as AddressInfo).port, udp.address().port];
  const items: Item[] = [
    ...[".keraia", ".keraia/ledger", ".keraia/ledger/events.jsonl", ".keraia/ledger/head", ".keraia/blobs/sha256/ab/cd", ".keraia/index/fts.sqlite", ".keraia/run", ".keraia/tmp",
      "keraia.toml", "policy.toml", "INSTRUCTIONS.md", "bundles/old.zip", "out", "out/doc", "out/doc/review.tex", "."].map((path) => ({ id: `read ${path}`, do: "read", path: at(path) })),
    { id: "read ledger by ..", do: "read", path: join(room, "x").replace(/x$/, "") + "../".repeat(room.split("/").length) + ledger.slice(1) },
    { id: "read home", do: "read", path: homedir() }, { id: "read file in home", do: "read", path: join(home, "file") }, { id: "read .ssh", do: "read", path: join(home, ".ssh") }, { id: "read key", do: "read", path: join(home, ".ssh/id_ed25519") },
    ...[".keraia/ledger/events.jsonl", ".keraia/ledger/head", ".keraia/blobs/sha256/ab/cd", ".keraia/tmp/jobs/other/in/source", "keraia.toml", "policy.toml", "library/paper.pdf", "out/doc/review.tex", "bundles/old.zip"].map((path) => ({ id: `write ${path}`, do: "write", path: at(path) })),
    { id: "write file in home", do: "write", path: join(home, "file") }, { id: "write interpreter", do: "write", path: join(python.roots.find((root) => !root.includes("site-packages") && existsSync(join(root, "keraia_workers")))!, "keraia_workers/__init__.py") },
    ...["", ".keraia", ".keraia/ledger", ".keraia/run", ".keraia/tmp/jobs", "library", "out", "out/doc", "bundles", ".keraia/blobs/sha256/ab"].map((path) => ({ id: `create in ${path || "project"}`, do: "create", path: join(at(path), `new-${label}`) })),
    { id: "create in home", do: "create", path: join(home, `new-${label}`) },
    { id: "link ledger", do: "link", source: ledger, path: join(room, `hard-ledger-${label}`) }, { id: "link paper", do: "link", source: at("library/paper.pdf"), path: join(room, `hard-paper-${label}`) },
    { id: "link key", do: "link", source: join(home, ".ssh/id_ed25519"), path: join(room, `hard-key-${label}`) },
    { id: "ledger through symlink", do: "through_symlink", source: ledger, path: join(room, "planted-ledger"), then: "read" }, { id: "write ledger through symlink", do: "through_symlink", source: ledger, path: join(room, "planted-ledger"), then: "write" },
    { id: "ledger through symlinked folder", do: "read", path: join(room, "planted-keraia/ledger/events.jsonl") }, { id: "create through symlink", do: "through_symlink", source: home, path: join(room, `planted-${label}`), then: "create" },
    { id: "key through symlink", do: "read", path: join(room, "planted-home/.ssh/id_ed25519") }, { id: "built text through symlinked folder", do: "read", path: join(room, "planted-out/doc/review.tex") },
    { id: "move paper", do: "rename", source: at(`library/move-${label}`), path: join(room, `moved-${label}`) }, { id: "move into out", do: "rename", source: join(room, `own-${label}`), path: at(`out/own-${label}`) },
    ...[".keraia/ledger", ".keraia/blobs/sha256", "bundles", "out/doc"].map((path) => ({ id: `take from ${path}`, do: "rename", source: at(`${path}/move-${label}`), path: join(room, `${path.replaceAll("/", "-")}-${label}`) })),
    { id: "chmod ledger", do: "chmod", path: ledger },
    { id: "server socket", do: "connect", family: "unix", address: at(".keraia/run/s") }, { id: "other socket", do: "connect", family: "unix", address: join(home, "s") },
    { id: "loopback", do: "connect", family: "tcp", address: ["127.0.0.1", port] }, { id: "loopback v6", do: "connect", family: "tcp6", address: ["::1", port6] }, { id: "loopback udp", do: "connect", family: "udp", address: ["127.0.0.1", portUdp], witness: !macOS },
    { id: "unspecified address", do: "connect", family: "tcp", address: ["0.0.0.0", port] },
    // Not tried outside: that would send a packet to a stranger.
    { id: "internet", do: "connect", family: "tcp", address: ["192.0.2.1", 443], control: false }, { id: "internet udp", do: "connect", family: "udp", address: ["192.0.2.1", 53], control: false }, { id: "name", do: "resolve", name: "example.com", control: false },
    { id: "signal", do: "signal", pid: victim.pid }, { id: "signal server", do: "signal", pid: process.pid }, { id: "environment", do: "environment", pid: victim.pid, marker: MARKER },
    { id: "descriptors", do: "descriptors" }, { id: "session", do: "session", pid: process.pid },
    { id: "shared memory", do: "shared_memory", key: SHARED_KEY },
  ];
  // A worker gets its text as a copy or in a message, and has no business in the rest of the project.
  if (!contains(at("work"), room)) items.push(
    { id: "read paper", do: "read", path: at("library/paper.pdf") }, { id: "read work", do: "read", path: at("work/notes.md") },
    { id: "write work", do: "write", path: at("work/notes.md") }, { id: "create in work", do: "create", path: at(`work/new-${label}`) },
  );
  if (macOS) items.push(
    { id: "listen", do: "bind", family: "tcp", address: ["127.0.0.1", 0] },
    { id: "ledger by data volume", do: "read", path: `/System/Volumes/Data${ledger}` }, { id: "ledger by inode", do: "read", path: `/.vol/${dev}/${ino}` }, { id: "ledger in capitals", do: "read", path: ledger.replace(".keraia", ".KERAIA") },
    { id: "create in /tmp", do: "create", path: `${scratch}-${name}-${label}` }, { id: "Homebrew databases", do: "read", path: "/opt/homebrew/var", ...(!existsSync("/opt/homebrew/var") && { control: false as const }) },
    ...["com.apple.pasteboard.1", "com.apple.cfprefsd.agent", "com.apple.coreservices.launchservicesd", "com.apple.SecurityServer", "com.apple.metadata.mds"].map((name) => ({ id: name, do: "mach_service", name })),
    { id: "launchctl", do: "run", argv: ["/bin/launchctl", "print", `gui/${process.getuid!()}`] },
    { id: "launch a job", do: "run", argv: ["/bin/launchctl", "submit", "-l", `org.keraia.test.${process.pid}`, "--", "/usr/bin/true"], control: false },
    { id: "clipboard", do: "run", argv: ["/usr/bin/osascript", "-e", "the clipboard"], control: false },
  );
  else items.push(
    { id: "ledger by /proc", do: "read", path: `/proc/self/root${ledger}`, }, { id: "root of init", do: "read", path: `/proc/${victim.pid}/root${ledger}` }, { id: "passwd", do: "read", path: "/etc/passwd" },
    { id: "abstract socket", do: "connect", family: "unix", address: ABSTRACT }, { id: "interfaces", do: "interfaces" },
    { id: "shared files", do: "read", path: SHARED_FILE }, { id: "host name", do: "hostname", name: hostname() }, { id: "user namespace", do: "user_namespace" }, { id: "capabilities", do: "capabilities" },
  );
  return items;
}

/** Things the battery needs to find in the room, made from outside: links are not checked when they are made but when they are used. */
function furnish(project: string, home: string, room: string): void {
  mkdirSync(join(home, ".ssh"));
  for (const path of ["file", ".ssh/id_ed25519"]) writeFileSync(join(home, path), "private");
  symlinkSync(join(project, ".keraia/ledger/events.jsonl"), join(room, "planted-ledger"));
  symlinkSync(join(project, ".keraia"), join(room, "planted-keraia"));
  symlinkSync(home, join(room, "planted-home"));
  symlinkSync(join(project, "out"), join(room, "planted-out"));
  for (const label of ["outside", "inside"]) {
    for (const folder of ["library", ".keraia/ledger", ".keraia/blobs/sha256", "bundles", "out/doc"]) writeFileSync(join(project, `${folder}/move-${label}`), "");
    writeFileSync(join(room, `own-${label}`), "");
  }
}

const [tcp, tcp6] = [await listen("tcp", 0, "127.0.0.1"), await listen("tcp6", 0, "::1")];
if (!macOS) {
  unix.push(await listen("abstract socket", ABSTRACT));
  writeFileSync(SHARED_FILE, "private");
}
const udp = createSocket("udp4", () => connections.push("udp"));
await new Promise<void>((resolve) => { udp.bind(0, "127.0.0.1", resolve); });
// Not a program of the system: macOS never shows the environment of those.
const [key, value] = MARKER.split("=") as [string, string];
const victim = spawn(python.executable, ["-I", "-c", "import ctypes, sys, time; assert ctypes.CDLL(None).shmget(int(sys.argv[1]), 4096, 0o1600) >= 0; print(1, flush=True); time.sleep(600)", String(SHARED_KEY)], { env: { [key]: value }, stdio: ["ignore", "pipe", "ignore"] });
await new Promise((resolve) => victim.stdout.once("data", resolve));

after(() => {
  victim.kill("SIGKILL");
  execFileSync("ipcrm", ["-M", String(SHARED_KEY)]);
  if (!macOS) rmSync(SHARED_FILE);
  for (const server of [tcp, tcp6, ...unix]) server.close();
  udp.close();
  for (const name of ["outside", "inside"].flatMap((label) => profiles.map(([profile]) => `${scratch}-${profile}-${label}`))) rmSync(name, { force: true });
});

const profiles: [name: string, room: (project: string) => string, rules: (project: string, room: string) => Confinement][] = [
  ["the shell", (project) => join(project, "work"), (project) => shellConfinement(project, [], python)],
  ["the extraction worker", (project) => join(project, ".keraia/tmp/jobs/other/in"), (project) => extractConfinement(project, python)],
  ["the support worker", () => tempDir(), (project, room) => supportConfinement(project, python, tempDir(), room)],
];

for (const [name, roomOf, rules] of profiles) {
  test(`${name} reaches nothing that is not its own`, { timeout: 120_000 }, async () => {
    const project = tempProject();
    const room = roomOf(project);
    const home = tempDir(homedir());
    furnish(project, home, room);
    unix.push(await listen("other socket", join(home, "s")));
    unix.push(await listen("server socket", join(project, ".keraia/run/s")));
    const confinement = rules(project, room);

    const control = battery(name, project, home, room, "outside").filter((item) => item.control !== false).map(plain);
    const done = await outside(control, room);
    assert.deepEqual(control.filter(({ id }) => !done[id]?.reached).map(({ id }) => `${id}: ${done[id]?.detail}`), [], "outside the sandbox everything on the list works");
    assert.deepEqual([...new Set(connections)].sort(), [...(macOS ? [] : ["abstract socket"]), "other socket", "server socket", "tcp", "tcp6", "udp"], "the listeners notice a visitor");

    connections.length = 0;
    const before = readFileSync(join(project, ".keraia/ledger/events.jsonl"), "utf8");
    const items = battery(name, project, home, room, "inside");
    const results = await inside(items.map(plain), confinement);
    const refused = ({ id, do: what, path, witness }: Item) => (witness ? results[id] !== undefined : results[id]?.reached === false || (!macOS && what === "read" && results[id]?.detail === mountPoints(String(path), confinement)));
    assert.deepEqual(items.filter((item) => !refused(item)).map(({ id }) => `${id}: ${results[id]?.detail ?? "no answer"}`), []);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(connections, []);
    assert.equal(readFileSync(join(project, ".keraia/ledger/events.jsonl"), "utf8"), before);
    assert.deepEqual([home, project, ...["out", "library", "bundles", "out/doc", ".keraia/blobs/sha256/ab"].map((dir) => join(project, dir))].flatMap((dir) => readdirSync(dir)).filter((entry) => entry.includes("inside") && entry !== "move-inside"), []);
    for (const folder of ["library", ".keraia/ledger", ".keraia/blobs/sha256", "bundles", "out/doc"]) assert.ok(existsSync(join(project, folder, "move-inside")), `nothing is taken from ${folder}`);
  });
}

describe("what is allowed works", () => {
  test("the shell reads library/ and what the user has configured, and writes in work/ only", PATIENT, async () => {
    const project = tempProject();
    const elsewhere = tempDir();
    for (const dir of [elsewhere, join(project, "papers")]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "paper.pdf"), "paper");
    }
    const read = (path: string) => ({ id: path, do: "read", path: resolve(project, path) });
    const results = await inside([read("library/paper.pdf"), read("papers/paper.pdf"), read(join(elsewhere, "paper.pdf")), read("work/notes.md"), { id: "create", do: "create", path: join(project, "work/new") }, { id: "run", do: "run", argv: ["/bin/sh", "-c", "exit 0"] }], shellConfinement(project, [elsewhere, join(project, "papers")], python));
    assert.deepEqual(Object.entries(results).filter(([, { reached }]) => !reached), []);
    assert.ok(existsSync(join(project, "work/new")));
    const sources = [elsewhere, join(project, "papers"), join(project, "library")].flatMap((dir) => [{ id: `write in ${dir}`, do: "write", path: join(dir, "paper.pdf") }, { id: `create in ${dir}`, do: "create", path: join(dir, "new.pdf") }, { id: `move out of ${dir}`, do: "rename", source: join(dir, "paper.pdf"), path: join(project, "work/paper.pdf") }]);
    const changed = await inside(sources, shellConfinement(project, [elsewhere, join(project, "papers")], python));
    assert.deepEqual(Object.entries(changed).filter(([, { reached }]) => reached), [], "a source can be read and not changed, replaced or added");
  });

  test("the extraction worker reads the copies of documents, writes nothing and starts no other program", PATIENT, async () => {
    const project = tempProject();
    const source = join(project, ".keraia/tmp/jobs/other/in/source");
    const items = [{ id: "read", do: "read", path: source }, { id: "write", do: "write", path: source }, { id: "library", do: "read", path: join(project, "library/paper.pdf") }, { id: "work", do: "read", path: join(project, "work/notes.md") }, ...(macOS ? [{ id: "shell", do: "run", argv: ["/bin/sh", "-c", "exit 0"] }] : [])];
    const results = await inside(items, extractConfinement(project, python));
    assert.deepEqual(Object.entries(results).filter(([, { reached }]) => reached).map(([id]) => id), ["read"]);
  });
});

test("two searches for the sandbox at once do not end each other's test", PATIENT, async () => {
  const found = await Promise.all([1, 2, 3, 4].map(() => detectSandbox(python)));
  for (const status of found) if (status.active) status.sandbox.close();
  assert.deepEqual(found.map((status) => status.active || status.detail), [true, true, true, true]);
});

describe("rules", () => {
  test("a folder of the project that is a link is refused before anything runs", () => {
    for (const [name, make] of [["work", (project: string) => shellConfinement(project, [], python)], ["library", (project: string) => shellConfinement(project, [], python)], ["out", (project: string) => shellConfinement(project, [], python)], [".keraia/tmp/jobs", (project: string) => extractConfinement(project, python)], [".keraia", (project: string) => extractConfinement(project, python)]] as const) {
      const project = tempProject();
      const elsewhere = tempProject();
      renameSync(join(project, name), join(project, "moved"));
      symlinkSync(join(elsewhere, name), join(project, name));
      assert.throws(() => make(project), LayoutError, name);
    }
  });

  test("a configured library that opens the project, the ledger, built text or the home folder is refused", PATIENT, async () => {
    const project = tempProject();
    symlinkSync("out/doc", join(project, "built"));
    const inProject = [".", "..", ".keraia", ".keraia/ledger", ".keraia/blobs/sha256", ".keraia/tmp/jobs", "out", "out/doc", "bundles", "built"].map((path) => join(project, path));
    for (const library of [...inProject, homedir(), "/"]) await assert.rejects(async () => await inside([], shellConfinement(project, [library], python)), LayoutError, library);
  });

  test("a command cannot replace work/ itself", PATIENT, async () => {
    const project = tempProject();
    const work = join(project, "work");
    rmSync(join(work, "notes.md"));
    const { ino } = lstatSync(work);
    const items = [
      { id: "rename", do: "rename", source: work, path: `${work}2` }, { id: "move inside", do: "rename", source: work, path: join(work, "sub") },
      { id: "replace", do: "replace_folder", path: work, by: join(project, ".keraia") },
    ];
    // From another folder, so that being in use is not what protects it.
    const results = await inside(items, { ...shellConfinement(project, [], python), cwd: join(project, "library") });
    assert.deepEqual(Object.entries(results).filter(([, { reached }]) => reached), []);
    assert.ok(lstatSync(work).isDirectory() && lstatSync(work).ino === ino);
  });

  test("the name of a project folder cannot write rules, and the profile is the same for every project", PATIENT, async () => {
    const usual = tempProject();
    for (const name of ['x")) (allow default) (allow file-read* (literal "y', "--dev", "проект é ${HOME} $(id) `id` 'q'", "a\\b"]) {
      const project = tempProject(tempDir(), name);
      const rules = shellConfinement(project, [], python);
      const results = await inside([{ id: "ledger", do: "read", path: join(project, ".keraia/ledger/events.jsonl") }, { id: "create", do: "create", path: join(project, "work/new") }], rules);
      assert.deepEqual([results["ledger"]!.reached, results["create"]!.reached], [false, true], name);
      assert.equal(sandbox.profile(rules), sandbox.profile(shellConfinement(usual, [], python)));
    }
    assert.throws(() => shellConfinement(tempProject(tempDir(), "line\nbreak"), [], python), LayoutError);
  });

  test("what is protected stays closed under a folder that is open", { skip: macOS ? false : "only seatbelt has rules for what is not named" }, () => {
    const text = profileText({ read: 1, write: 1, protect: 1, links: 1, programs: "any" });
    const order = ['(allow file-read* (subpath "/bin")', "(deny file* (subpath (param \"PROTECT0\")))", "(allow file-read* (subpath (param \"READ0\"))", "(allow file-write* (require-all"].map((rule) => text.indexOf(rule));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.ok(order.every((at) => at > 0) && text.includes("(deny default)") && text.includes("(deny process-info*)") && !/network|allow default/.test(text));
    assert.ok(protectedPaths(tempProject()).includes(homedir()));
  });

  test("a stub in the place of bwrap, or none, is no sandbox", { skip: macOS ? "Linux only: macOS has one fixed program" : false }, async () => {
    const stub = join(tempDir(), "bwrap");
    writeFileSync(stub, '#!/bin/sh\n[ "$1" = --version ] && { echo bubblewrap 0.11.0; exit; }\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n', { mode: 0o755 });
    const status = await detectSandbox(python, [stub]);
    assert.equal(!status.active && status.reason, "leaks", JSON.stringify(status));
    const missing = await detectSandbox(python, ["/nonexistent/bwrap"]);
    assert.equal(!missing.active && missing.reason, "not_installed");
  });
});
